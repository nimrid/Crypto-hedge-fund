import { AGENT_CATALOG } from '../../src/data/agents.ts';
import type {
  AgentId,
  AllocatedWeight,
  AllocationPolicySpec,
  AllocationRecord,
  AnalystScore,
  FundMandateSpec,
  FundScorecard,
  SessionRecord,
  StrategyScore,
} from '../../src/types/hedgeFund.ts';

function computeMean(arr: number[]): number {
  return arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
}

function computeStd(arr: number[]): number {
  if (arr.length < 2) return 0;
  const mean = computeMean(arr);
  const variance = arr.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (arr.length - 1);
  return Math.sqrt(variance);
}

function pearsonCorrelation(xs: number[], ys: number[]): number | null {
  if (xs.length < 2 || xs.length !== ys.length) return null;
  const mx = computeMean(xs);
  const my = computeMean(ys);
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < xs.length; i++) {
    const a = xs[i] - mx;
    const b = ys[i] - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  const denom = Math.sqrt(dx * dy);
  if (denom <= 1e-12) return null;
  return num / denom;
}

/**
 * Exact virattt/ai-hedge-fund allocation multiplier:
 *   weight = mandateWeight * clip(1 + slope * tStat, floor, cap)
 * Inactive (multiplier = 1.0) while nEvidence < minEvidence.
 */
function computeAllocatedWeight(
  policy: AllocationPolicySpec,
  mandateWeight: number,
  tStat: number | null,
  nEvidence: number,
): AllocatedWeight {
  if (!policy.enabled || tStat === null || nEvidence < policy.minEvidence) {
    return {
      mandateWeight,
      allocatedWeight: mandateWeight,
      multiplier: 1.0,
      tStat,
      nEvidence,
      active: false,
    };
  }
  const rawMult = 1 + policy.slope * tStat;
  const multiplier = Number(Math.max(policy.floor, Math.min(policy.cap, rawMult)).toFixed(3));
  return {
    mandateWeight,
    allocatedWeight: Number((mandateWeight * multiplier).toFixed(4)),
    multiplier,
    tStat: Number(tStat.toFixed(2)),
    nEvidence,
    active: true,
  };
}

/**
 * Grades every Strategy Pod and Analyst across consecutive completed SessionRecords,
 * computing Pod period returns, Sharpe, t-stat, Analyst hit rate, IC, ic_t_stat,
 * and live dynamically allocated weights.
 */
export function computeScorecardAndAllocation(
  mandate: FundMandateSpec,
  sessions: SessionRecord[],
  asOf = new Date().toISOString(),
): { scorecard: FundScorecard; allocation: AllocationRecord } {
  // Collect period returns per strategy pod across consecutive sessions [t -> t+1]
  const podReturns: Record<string, number[]> = {};
  for (const s of mandate.strategies) podReturns[s.id] = [];

  // Collect per-analyst cross-sectional IC per date + hit rates
  const analystDateIcs: Record<string, number[]> = {};
  const analystSignedReturns: Record<string, number[]> = {};
  const analystHits: Record<string, { hits: number; total: number }> = {};

  for (let i = 0; i < sessions.length - 1; i++) {
    const prev = sessions[i];
    const next = sessions[i + 1];

    // Forward simple return per coin from session i marks to session i+1 marks
    const fwdReturns: Record<string, number> = {};
    for (const [coinId, prevMark] of Object.entries(prev.marks)) {
      const nextMark = next.marks[coinId];
      if (prevMark > 0 && nextMark > 0) {
        fwdReturns[coinId] = (nextMark - prevMark) / prevMark;
      }
    }

    // 1. Score each strategy pod's sleeve return
    for (const stratRec of prev.decision.strategies) {
      let sleeveRet = 0;
      let hasActive = false;
      for (const [coinId, w] of Object.entries(stratRec.blend.weights)) {
        const r = fwdReturns[coinId];
        if (r !== undefined && Math.abs(w) > 1e-6) {
          sleeveRet += w * r;
          hasActive = true;
        }
      }
      if (hasActive) {
        podReturns[stratRec.podId] = podReturns[stratRec.podId] ?? [];
        podReturns[stratRec.podId].push(sleeveRet);
      }
    }

    // 2. Score each unique analyst fund-wide across this session
    const seenAnalystBySession = new Map<string, Map<string, number>>();
    for (const stratRec of prev.decision.strategies) {
      for (const op of stratRec.opinions) {
        if (op.abstained) continue;
        const perCoin = seenAnalystBySession.get(op.agentId) ?? new Map<string, number>();
        perCoin.set(op.coinId, op.conviction);
        seenAnalystBySession.set(op.agentId, perCoin);
      }
    }

    for (const [agentId, convMap] of seenAnalystBySession.entries()) {
      const convs: number[] = [];
      const rets: number[] = [];
      const hitBucket = analystHits[agentId] ?? { hits: 0, total: 0 };
      const signedArr = analystSignedReturns[agentId] ?? [];

      for (const [coinId, conv] of convMap.entries()) {
        const r = fwdReturns[coinId];
        if (r === undefined) continue;
        convs.push(conv);
        rets.push(r);

        if (Math.abs(conv) >= 0.1) {
          hitBucket.total += 1;
          if ((conv > 0 && r > 0) || (conv < 0 && r < 0)) {
            hitBucket.hits += 1;
          }
          signedArr.push(Math.sign(conv) * r);
        }
      }

      analystHits[agentId] = hitBucket;
      analystSignedReturns[agentId] = signedArr;

      const ic = pearsonCorrelation(convs, rets);
      if (ic !== null) {
        analystDateIcs[agentId] = analystDateIcs[agentId] ?? [];
        analystDateIcs[agentId].push(ic);
      } else if (convs.length === 1 && Math.abs(convs[0]) >= 0.1) {
        // Single-asset fallback directional alignment
        analystDateIcs[agentId] = analystDateIcs[agentId] ?? [];
        analystDateIcs[agentId].push(Math.sign(convs[0]) * Math.sign(rets[0]));
      }
    }
  }

  // Build strategy scores & allocations
  const allocStrategies: Record<string, AllocatedWeight> = {};
  const strategyScores: StrategyScore[] = mandate.strategies.map((pod) => {
    const rets = podReturns[pod.id] ?? [];
    const nPeriods = rets.length;
    const meanRet = nPeriods > 0 ? computeMean(rets) : null;
    const stdRet = nPeriods > 1 ? computeStd(rets) : 0;
    const tStat =
      meanRet !== null && stdRet > 1e-9 && nPeriods >= 2
        ? Number(((meanRet / stdRet) * Math.sqrt(nPeriods)).toFixed(2))
        : null;
    const periodsPerYear =
      mandate.rebalance === 'daily' ? 365 : mandate.rebalance === 'weekly' ? 52 : 12;
    const sharpe =
      meanRet !== null && stdRet > 1e-9
        ? Number(((meanRet / stdRet) * Math.sqrt(periodsPerYear)).toFixed(2))
        : null;
    const cumulativeReturnPct = Number(
      ((rets.reduce((acc, r) => acc * (1 + r), 1) - 1) * 100).toFixed(2),
    );

    const alloc = computeAllocatedWeight(mandate.allocation, pod.weight, tStat, nPeriods);
    allocStrategies[pod.id] = alloc;

    return {
      podId: pod.id,
      podName: pod.name,
      mode: pod.mode,
      nPeriods,
      cumulativeReturnPct,
      meanPeriodReturnPct: meanRet !== null ? Number((meanRet * 100).toFixed(2)) : null,
      sharpe,
      tStat,
      mandateSliceWeight: pod.weight,
      allocatedSliceWeight: alloc.allocatedWeight,
      allocatedMultiplier: alloc.multiplier,
      activeInAllocator: alloc.active,
    };
  });

  // Collect all unique analysts configured in mandate
  const mandateAnalystWeights = new Map<AgentId, number>();
  for (const pod of mandate.strategies) {
    for (const m of pod.models) {
      if (!mandateAnalystWeights.has(m.agentId)) {
        mandateAnalystWeights.set(m.agentId, m.weight);
      }
    }
  }

  const allocAnalysts: Record<string, AllocatedWeight> = {};
  const analystScores: AnalystScore[] = Array.from(mandateAnalystWeights.entries()).map(
    ([agentId, baseWeight]) => {
      const def = AGENT_CATALOG.find((a) => a.id === agentId);
      const ics = analystDateIcs[agentId] ?? [];
      const nDates = ics.length;
      const meanIc = nDates > 0 ? Number(computeMean(ics).toFixed(3)) : null;
      const stdIc = nDates > 1 ? computeStd(ics) : 0;
      const icTStat =
        meanIc !== null && stdIc > 1e-9 && nDates >= 2
          ? Number(((meanIc / stdIc) * Math.sqrt(nDates)).toFixed(2))
          : null;

      const hits = analystHits[agentId] ?? { hits: 0, total: 0 };
      const hitRatePct =
        hits.total > 0 ? Number(((hits.hits / hits.total) * 100).toFixed(1)) : null;
      const signedArr = analystSignedReturns[agentId] ?? [];
      const meanSignedReturnPct =
        signedArr.length > 0 ? Number((computeMean(signedArr) * 100).toFixed(2)) : null;

      const alloc = computeAllocatedWeight(mandate.allocation, baseWeight, icTStat, nDates);
      allocAnalysts[agentId] = alloc;

      return {
        agentId,
        agentName: def?.name ?? agentId,
        flavor: def?.flavor ?? 'llm_investor',
        investmentApproach: def?.investmentApproach ?? 'long_only',
        nDates,
        nPredictions: hits.total,
        hitRatePct,
        meanSignedReturnPct,
        meanIc,
        icTStat,
        mandateWeight: baseWeight,
        allocatedMultiplier: alloc.multiplier,
        activeInAllocator: alloc.active,
      };
    },
  );

  return {
    scorecard: {
      asOf,
      completedSessions: sessions.length,
      minEvidence: mandate.allocation.minEvidence,
      strategies: strategyScores,
      analysts: analystScores.sort((a, b) => (b.icTStat ?? -99) - (a.icTStat ?? -99)),
    },
    allocation: {
      asOf,
      strategies: allocStrategies,
      analysts: allocAnalysts,
    },
  };
}
