import { AGENT_CATALOG } from '../../src/data/agents.ts';
import {
  fetchTokenMarketChart,
  fetchTokenSnapshots,
  getCoinGeckoTier,
} from '../coingecko.ts';
import { getActiveLlmInfo, runLlmInvestorAgent } from '../agents.ts';
import { computeQuantIndicators } from '../quant.ts';
import {
  CADENCE_MS,
  appendSessionRecord,
  getFundAutonomy,
  getFundControl,
  getPendingDecision,
  readLedgerSessions,
  replayFund,
  savePendingDecision,
  setFundAutonomy,
  setFundControl,
} from '../storage/ledger.ts';
import { blendSignals, netStrategySleeves } from './construction.ts';
import { applyOrdersToBook, buildProposedOrders } from './costs.ts';
import { isDeterministicQuantModel, runDeterministicQuantModel } from './quantSignals.ts';
import { applyMasterRisk } from './risk.ts';
import type {
  AgentId,
  AnalystOpinion,
  AutopilotEvaluation,
  ClampEvent,
  DataProvenanceEntry,
  DecisionRecord,
  EstimatedOrder,
  ExecutionMode,
  FundAutonomyConfig,
  InvestmentApproach,
  QuantIndicators,
  ReplayedFundState,
  StrategyRecord,
  StreamProgressEvent,
} from '../../src/types/hedgeFund.ts';

export function evaluateAutopilotBounds(params: {
  autonomy: FundAutonomyConfig;
  nav: number;
  orders: EstimatedOrder[];
  clamps: ClampEvent[];
  drawdownHalved: boolean;
  drawdownStopped: boolean;
}): AutopilotEvaluation {
  const { autonomy, nav, orders, clamps, drawdownHalved, drawdownStopped } = params;
  const activeOrders = orders.filter((o) => !o.skippedBelowBand && o.notionalUsd > 0);
  const totalNotional = activeOrders.reduce((acc, o) => acc + o.notionalUsd, 0);
  const maxOrderNotional = activeOrders.reduce((acc, o) => Math.max(acc, o.notionalUsd), 0);

  const turnoverPct = nav > 0 ? Number(((totalNotional / nav) * 100).toFixed(2)) : 0;
  const maxSingleOrderPct = nav > 0 ? Number(((maxOrderNotional / nav) * 100).toFixed(2)) : 0;
  const blockReasons: string[] = [];

  if (drawdownStopped) {
    blockReasons.push('Drawdown reached stop-out threshold (human review required).');
  }
  if (drawdownHalved) {
    blockReasons.push('Drawdown halve tier active (autopilot paused until peak recovery).');
  }
  if (autonomy.pauseOnRiskClamp && clamps.length > 0) {
    blockReasons.push(`Master Risk applied ${clamps.length} clamp(s) — downgraded to manual approval.`);
  }
  if (turnoverPct > autonomy.maxTurnoverPct) {
    blockReasons.push(
      `Rebalance turnover ${turnoverPct.toFixed(1)}% exceeds autopilot cap (${autonomy.maxTurnoverPct}%).`,
    );
  }
  if (maxSingleOrderPct > autonomy.maxSingleOrderPct) {
    blockReasons.push(
      `Largest trade ${maxSingleOrderPct.toFixed(1)}% exceeds single-order autopilot cap (${autonomy.maxSingleOrderPct}%).`,
    );
  }

  return {
    eligible: blockReasons.length === 0,
    turnoverPct,
    maxSingleOrderPct,
    blockReasons,
  };
}

/**
 * Stage 1 of the two-stage pipeline (`assess_fund`):
 * Fetches live CoinGecko data, runs dynamic CIO scorecard allocation, evaluates every
 * Strategy Pod's analysts (LLM + deterministic quant), blends target weights, applies
 * Master Risk (including Drawdown, Whale/Authority, and Perp Shortability Gate),
 * estimates Almgren-Chriss execution costs, evaluates Bounded Autopilot guardrails,
 * and stores a pending DecisionRecord.
 */
export async function assessFundSession(params: {
  fundId: string;
  workspaceId?: string | null;
  windowDays?: number;
  onEvent: (evt: StreamProgressEvent) => void;
}): Promise<DecisionRecord> {
  const { fundId, workspaceId, onEvent } = params;
  const windowDays = [7, 30, 90, 180, 365].includes(Number(params.windowDays))
    ? Number(params.windowDays)
    : 90;

  const state = replayFund(fundId, workspaceId);
  if (state.control.halted) {
    throw new Error(
      `Fund "${state.manifest.name}" is currently HALTED (${state.control.haltReason ?? 'Kill switch active'}). Resume it before assessing a new session.`,
    );
  }
  if (!state.chainVerified) {
    throw new Error(
      `Ledger integrity verification failed: ${state.chainError ?? 'corrupted hash chain'}. Refusing to assess.`,
    );
  }

  const { mandate, universe } = state.manifest;
  if (universe.length === 0) {
    throw new Error('Fund universe is empty. Add at least 1 token.');
  }

  const llmInfo = getActiveLlmInfo();
  onEvent({
    type: 'status',
    message: `Fetching CoinGecko ${getCoinGeckoTier() === 'pro' ? 'Pro' : 'API'} market & Solana DEX data for ${universe.map((a) => a.symbol).join(', ')}...`,
  });

  const solanaMints: Record<string, string | undefined> = {};
  for (const a of universe) {
    if (a.solanaMint) solanaMints[a.id] = a.solanaMint;
  }

  const [{ snapshots, macro, provenance: snapProv }, ...chartResults] = await Promise.all([
    fetchTokenSnapshots(
      universe.map((a) => a.id),
      solanaMints,
    ),
    ...universe.map((a) =>
      fetchTokenMarketChart(a.id, windowDays, a.poolAddress).then((r) => ({ coinId: a.id, ...r })),
    ),
  ]);

  const provenance: DataProvenanceEntry[] = [...snapProv];
  const indicators: Record<string, QuantIndicators> = {};
  for (const chart of chartResults) {
    provenance.push(chart.provenance);
    indicators[chart.coinId] = computeQuantIndicators(chart.coinId, chart.points, windowDays);
  }

  const validCoinIds = Object.keys(snapshots);
  if (validCoinIds.length === 0) {
    throw new Error('CoinGecko returned no market data for the configured universe.');
  }

  const marks: Record<string, number> = {};
  for (const snap of Object.values(snapshots)) {
    marks[snap.coinId] = snap.currentPrice;
  }

  let holdingsVal = 0;
  for (const pos of Object.values(state.positions)) {
    holdingsVal += pos.qty * (marks[pos.coinId] ?? pos.avgPrice);
  }
  const navAtAssessment = Number(Math.max(1, state.cash + holdingsVal).toFixed(2));
  const livePeakNav = Math.max(state.peakNav, navAtAssessment);
  const drawdownAtAssessment =
    livePeakNav > 0
      ? Number(Math.max(0, (livePeakNav - navAtAssessment) / livePeakNav).toFixed(4))
      : 0;

  onEvent({
    type: 'market_data_ready',
    message: `Loaded ${provenance.length} CoinGecko endpoints (Live NAV $${navAtAssessment.toLocaleString()}). Evaluating ${mandate.strategies.length} pods via ${llmInfo.provider === 'meta' ? `Meta ${llmInfo.model}` : llmInfo.model}...`,
  });

  const uniqueAgents = new Set<AgentId>();
  for (const pod of mandate.strategies) {
    for (const m of pod.models) uniqueAgents.add(m.agentId);
  }

  const quantAgents = Array.from(uniqueAgents).filter(isDeterministicQuantModel);
  const llmAgents = Array.from(uniqueAgents).filter((id) => !isDeterministicQuantModel(id));

  const opinionsByAgent = new Map<AgentId, AnalystOpinion[]>();

  for (const agentId of quantAgents) {
    onEvent({ type: 'analyst_start', agentId });
    const ops = runDeterministicQuantModel(agentId, snapshots, indicators, macro);
    opinionsByAgent.set(agentId, ops);
    onEvent({ type: 'analyst_complete', agentId, opinions: ops });
  }

  const batchSize = llmInfo.provider === 'meta' ? 2 : 1;
  for (let i = 0; i < llmAgents.length; i += batchSize) {
    const batch = llmAgents.slice(i, i + batchSize);
    for (const agentId of batch) {
      onEvent({ type: 'analyst_start', agentId });
    }
    const batchOut = await Promise.all(
      batch.map(async (agentId) => {
        const ops = await runLlmInvestorAgent(agentId, snapshots, indicators, macro);
        opinionsByAgent.set(agentId, ops);
        onEvent({ type: 'analyst_complete', agentId, opinions: ops });
        return ops;
      }),
    );
    void batchOut;
  }

  const allocation = state.currentAllocation;
  const approachMap: Record<string, InvestmentApproach> = {};
  for (const def of AGENT_CATALOG) approachMap[def.id] = def.investmentApproach;

  const strategyRecords: StrategyRecord[] = [];
  for (const pod of mandate.strategies) {
    onEvent({ type: 'pod_start', podId: pod.id, message: `Blending ${pod.name} (${pod.mode})...` });
    const podOpinions: AnalystOpinion[] = [];
    const effectiveModelWeights: Record<string, number> = {};

    for (const m of pod.models) {
      const analystAlloc = allocation.analysts[m.agentId];
      const mult = analystAlloc ? analystAlloc.multiplier : 1.0;
      effectiveModelWeights[m.agentId] = Number((m.weight * mult).toFixed(4));
      podOpinions.push(...(opinionsByAgent.get(m.agentId) ?? []));
    }

    const blend = blendSignals({
      opinions: podOpinions,
      modelWeights: effectiveModelWeights,
      investmentApproaches: approachMap,
      grossTarget: pod.grossTarget,
      mode: pod.mode,
    });

    const stratAlloc = allocation.strategies[pod.id];
    const effectiveSliceWeight = stratAlloc ? stratAlloc.allocatedWeight : pod.weight;

    strategyRecords.push({
      podId: pod.id,
      podName: pod.name,
      mode: pod.mode,
      mandateSliceWeight: pod.weight,
      effectiveSliceWeight,
      grossTarget: pod.grossTarget,
      modelWeights: effectiveModelWeights,
      opinions: podOpinions,
      blend,
    });
    onEvent({ type: 'pod_complete', podId: pod.id });
  }

  const preRiskTargets = netStrategySleeves(strategyRecords, validCoinIds);

  const currentWeights: Record<string, number> = {};
  for (const coinId of validCoinIds) {
    const qty = state.positions[coinId]?.qty ?? 0;
    currentWeights[coinId] = (qty * (marks[coinId] ?? 0)) / navAtAssessment;
  }

  const riskResult = applyMasterRisk({
    preRiskTargets,
    currentWeights,
    nav: navAtAssessment,
    drawdownPct: drawdownAtAssessment,
    risk: mandate.risk,
    snapshots,
    indicators,
  });

  onEvent({
    type: 'risk_complete',
    clamps: riskResult.clamps,
    message:
      riskResult.clamps.length > 0
        ? `Master Risk applied ${riskResult.clamps.length} clamp(s). Estimating Almgren-Chriss execution costs...`
        : 'Master Risk cleared all targets with zero clamps. Estimating execution costs...',
  });

  const { orders, totalEstimatedCostUsd } = buildProposedOrders({
    currentPositions: state.positions,
    finalTargets: riskResult.finalTargets,
    nav: navAtAssessment,
    marks,
    snapshots,
    indicators,
    costs: mandate.costs,
  });

  const autonomy = getFundAutonomy(fundId, workspaceId);
  const autopilotEvaluation = evaluateAutopilotBounds({
    autonomy,
    nav: navAtAssessment,
    orders,
    clamps: riskResult.clamps,
    drawdownHalved: riskResult.drawdownHalved,
    drawdownStopped: riskResult.drawdownStopped,
  });

  const decision: DecisionRecord = {
    decisionId: `dec_${Date.now().toString(36)}`,
    asOf: new Date().toISOString(),
    dataTier: getCoinGeckoTier(),
    llmProvider: llmAgents.length === 0 ? 'quant' : llmInfo.provider === 'meta' ? 'meta' : 'gemini',
    llmModel: llmAgents.length === 0 ? 'deterministic-quant' : llmInfo.model,
    windowDays,
    navAtAssessment,
    drawdownAtAssessment,
    drawdownHalved: riskResult.drawdownHalved,
    drawdownStopped: riskResult.drawdownStopped,
    marks,
    macro,
    snapshots,
    indicators,
    allocation,
    strategies: strategyRecords,
    preRiskTargets,
    finalTargets: riskResult.finalTargets,
    grossExposure: riskResult.grossExposure,
    netExposure: riskResult.netExposure,
    clamps: riskResult.clamps,
    proposedOrders: orders,
    totalEstimatedCostUsd,
    autopilotEvaluation,
    provenance,
  };

  savePendingDecision(fundId, decision, workspaceId);
  onEvent({ type: 'decision_ready', decision });
  return decision;
}

/**
 * Stage 2 (`execute_decision`):
 * Approves & executes the pending DecisionRecord against the paper broker, appends a new
 * SHA-256 hash-chained SessionRecord, tags manual vs autopilot execution, and advances
 * the scheduled autonomy timer.
 */
export function executePendingDecision(
  fundId: string,
  workspaceId?: string | null,
  executionMode: ExecutionMode = 'manual',
): ReplayedFundState {
  const control = getFundControl(fundId, workspaceId);
  if (control.halted) {
    throw new Error('Cannot execute while kill switch is HALTED. Resume fund first.');
  }

  const state = replayFund(fundId, workspaceId);
  if (!state.chainVerified) {
    throw new Error(`Refusing to execute on unverified ledger: ${state.chainError}`);
  }

  const pending = getPendingDecision(fundId, workspaceId);
  if (!pending) {
    throw new Error('No pending decision to approve. Run Assess Next Session first.');
  }

  // Server-side enforcement: autopilot cannot bypass autopilotEvaluation bounds
  if (executionMode === 'autopilot') {
    const evalResult =
      pending.autopilotEvaluation ??
      evaluateAutopilotBounds({
        autonomy: state.autonomy,
        nav: pending.navAtAssessment,
        orders: pending.proposedOrders,
        clamps: pending.clamps,
        drawdownHalved: pending.drawdownHalved,
        drawdownStopped: pending.drawdownStopped,
      });
    if (!evalResult.eligible) {
      throw new Error(
        `Bounded Autopilot blocked auto-execution: ${evalResult.blockReasons.join(' ')}`,
      );
    }
  }

  const namesByCoinId: Record<string, string> = {};
  for (const a of state.manifest.universe) namesByCoinId[a.id] = a.name;

  const applied = applyOrdersToBook({
    cash: state.cash,
    positions: state.positions,
    orders: pending.proposedOrders,
    namesByCoinId,
  });

  const marks = { ...state.latestMarks, ...pending.marks };
  let holdingsVal = 0;
  let grossNotional = 0;
  let netNotional = 0;
  for (const pos of Object.values(applied.positionsAfter)) {
    const m = marks[pos.coinId] ?? pos.avgPrice;
    const val = pos.qty * m;
    holdingsVal += val;
    grossNotional += Math.abs(val);
    netNotional += val;
  }

  const navAfter = Number(Math.max(0, applied.cashAfter + holdingsVal).toFixed(2));
  const peakNavAfter = Math.max(state.peakNav, navAfter);
  const drawdownAfter =
    peakNavAfter > 0
      ? Number(Math.max(0, (peakNavAfter - navAfter) / peakNavAfter).toFixed(4))
      : 0;

  const existingSessions = readLedgerSessions(fundId, workspaceId);
  const prevHash =
    existingSessions.length > 0
      ? existingSessions[existingSessions.length - 1].recordHash
      : 'GENESIS';

  const now = new Date().toISOString();
  const sessionId = `s${Date.now().toString(36)}`;

  appendSessionRecord(
    fundId,
    {
      index: existingSessions.length + 1,
      sessionId,
      timestamp: now,
      prevHash,
      marks,
      decision: pending,
      cycle: {
        executedAt: now,
        executionMode,
        fills: applied.fills,
        totalCostUsd: applied.totalCostUsd,
        realizedPnlUsd: applied.realizedPnlUsd,
        turnoverUsd: applied.turnoverUsd,
      },
      navAfter,
      cashAfter: applied.cashAfter,
      peakNavAfter,
      drawdownAfter,
      grossExposureAfter: navAfter > 0 ? Number((grossNotional / navAfter).toFixed(4)) : 0,
      netExposureAfter: navAfter > 0 ? Number((netNotional / navAfter).toFixed(4)) : 0,
    },
    workspaceId,
  );

  savePendingDecision(fundId, null, workspaceId);

  // Advance autonomy schedule cleanly
  const currentAutonomy = getFundAutonomy(fundId, workspaceId);
  if (currentAutonomy.cadence !== 'off') {
    setFundAutonomy(
      fundId,
      {
        lastAutoRunAt: executionMode === 'autopilot' ? now : currentAutonomy.lastAutoRunAt,
        nextRunAt: new Date(Date.now() + CADENCE_MS[currentAutonomy.cadence]).toISOString(),
      },
      workspaceId,
    );
  }

  if (pending.drawdownStopped) {
    setFundControl(
      fundId,
      true,
      `Automatic stop-out: drawdown ${(pending.drawdownAtAssessment * 100).toFixed(1)}% reached max_drawdown_pct limit`,
      workspaceId,
    );
  }

  return replayFund(fundId, workspaceId);
}
