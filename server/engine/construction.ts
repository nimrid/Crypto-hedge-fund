import type {
  AnalystOpinion,
  BlendResult,
  FlatReason,
  InvestmentApproach,
  PortfolioMode,
  StrategyRecord,
} from '../../src/types/hedgeFund.ts';

export const WEIGHT_TOLERANCE = 1e-9;

/**
 * Faithful TypeScript port of virattt/ai-hedge-fund `hedge_fund/portfolio/construction.py:blend_signals`.
 *
 * Rules:
 * - Abstentions are excluded from averages; neutral opinions (0) still vote.
 * - All opinions contribute to long ownership (`weightedSum`).
 * - Only `long_short` analysts' negative opinions contribute to short evidence (`shortSum`);
 *   `long_only` analysts' bearishness reduces ownership without creating or strengthening shorts.
 * - Eligible scores normalize to `grossTarget`.
 * - `dollar_neutral` allocates half of `grossTarget` to longs and half to shorts, targeting flat
 *   (all 0s) with an explicit `flatReason` if either side is missing.
 */
export function blendSignals(params: {
  opinions: AnalystOpinion[];
  modelWeights: Record<string, number>;
  investmentApproaches: Record<string, InvestmentApproach>;
  grossTarget: number;
  mode: PortfolioMode;
}): BlendResult {
  const { opinions, modelWeights, investmentApproaches, grossTarget, mode } = params;

  const weightedSum: Record<string, number> = {};
  const shortSum: Record<string, number> = {};
  const weightTotal: Record<string, number> = {};
  const allCoinIds = new Set<string>();

  for (const op of opinions) {
    allCoinIds.add(op.coinId);
    if (op.abstained) continue;
    const w = modelWeights[op.agentId];
    if (!Number.isFinite(w) || w <= 0) continue;

    const approach = investmentApproaches[op.agentId] ?? op.investmentApproach;
    const val = Math.max(-1, Math.min(1, op.conviction));
    const shortVal = approach === 'long_short' ? val : Math.max(val, 0);

    weightedSum[op.coinId] = (weightedSum[op.coinId] ?? 0) + w * val;
    shortSum[op.coinId] = (shortSum[op.coinId] ?? 0) + w * shortVal;
    weightTotal[op.coinId] = (weightTotal[op.coinId] ?? 0) + w;
  }

  const convictions: Record<string, number> = {};
  const eligibleScores: Record<string, number> = {};
  const weights: Record<string, number> = {};

  for (const coinId of allCoinIds) {
    const wt = weightTotal[coinId] ?? 0;
    const rawConviction = wt > WEIGHT_TOLERANCE ? weightedSum[coinId] / wt : 0;
    const shortConviction = wt > WEIGHT_TOLERANCE ? shortSum[coinId] / wt : 0;

    convictions[coinId] = Number(rawConviction.toFixed(4));
    weights[coinId] = 0;

    if (mode === 'long_only') {
      eligibleScores[coinId] = rawConviction > 0.05 ? rawConviction : 0;
    } else {
      // long_short or dollar_neutral
      if (rawConviction > 0.05) {
        eligibleScores[coinId] = rawConviction;
      } else if (rawConviction < -0.05 && shortConviction < -0.05) {
        // Short evidence must come from short-capable analysts
        eligibleScores[coinId] = Math.max(rawConviction, shortConviction);
      } else {
        eligibleScores[coinId] = 0;
      }
    }
  }

  const longs = Object.entries(eligibleScores).filter(([, s]) => s > WEIGHT_TOLERANCE);
  const shorts = Object.entries(eligibleScores).filter(([, s]) => s < -WEIGHT_TOLERANCE);

  let flatReason: FlatReason | null = null;

  if (mode === 'dollar_neutral') {
    if (longs.length === 0 && shorts.length === 0) {
      flatReason = 'no_eligible_positions';
    } else if (longs.length === 0) {
      flatReason = 'missing_long_side';
    } else if (shorts.length === 0) {
      flatReason = 'missing_short_side';
    } else {
      const longSum = longs.reduce((acc, [, s]) => acc + s, 0);
      const shortAbsSum = shorts.reduce((acc, [, s]) => acc + Math.abs(s), 0);
      const halfGross = grossTarget / 2;
      for (const [coinId, s] of longs) {
        weights[coinId] = Number(((s / longSum) * halfGross).toFixed(5));
      }
      for (const [coinId, s] of shorts) {
        weights[coinId] = Number(((-Math.abs(s) / shortAbsSum) * halfGross).toFixed(5));
      }
    }
  } else {
    const active = [...longs, ...shorts];
    if (active.length === 0) {
      flatReason = 'no_eligible_positions';
    } else {
      const absSum = active.reduce((acc, [, s]) => acc + Math.abs(s), 0);
      for (const [coinId, s] of active) {
        weights[coinId] = Number(((s / absSum) * grossTarget).toFixed(5));
      }
    }
  }

  return { convictions, eligibleScores, weights, flatReason };
}

/**
 * Nets all strategy pods together weighted by each pod's effective capital slice
 * (normalized so sibling pods sum to 1.0 of fund capital).
 */
export function netStrategySleeves(
  strategies: StrategyRecord[],
  coinIds: string[],
): Record<string, number> {
  const totalSlice = strategies.reduce((acc, s) => acc + Math.max(0, s.effectiveSliceWeight), 0);
  const netted: Record<string, number> = {};
  for (const id of coinIds) netted[id] = 0;

  if (totalSlice <= WEIGHT_TOLERANCE) return netted;

  for (const strat of strategies) {
    const share = Math.max(0, strat.effectiveSliceWeight) / totalSlice;
    for (const coinId of coinIds) {
      const podW = strat.blend.weights[coinId] ?? 0;
      netted[coinId] = Number((netted[coinId] + podW * share).toFixed(5));
    }
  }

  return netted;
}
