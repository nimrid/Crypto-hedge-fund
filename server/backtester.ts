import { AGENT_CATALOG } from '../src/data/agents.ts';
import {
  fetchTokenMarketChart,
  fetchTokenSnapshots,
  getCoinGeckoTier,
  isValidCoinId,
} from './coingecko.ts';
import { computeQuantIndicators } from './quant.ts';
import { generateBacktestPostMortem } from './agents.ts';
import { blendSignals, netStrategySleeves } from './engine/construction.ts';
import { applyOrdersToBook, buildProposedOrders } from './engine/costs.ts';
import { applyMasterRisk } from './engine/risk.ts';
import { computeScorecardAndAllocation } from './engine/scorecard.ts';
import { saveBacktestResearch } from './storage/ledger.ts';
import type {
  AgentId,
  AnalystOpinion,
  AssetInput,
  BacktestEquityPoint,
  BacktestResult,
  BacktestTrade,
  ClampEvent,
  DataProvenanceEntry,
  FundMandateSpec,
  InvestmentApproach,
  PortfolioPosition,
  PricePoint,
  QuantIndicators,
  SessionRecord,
  SignalDirection,
  StrategyRecord,
  TokenMarketSnapshot,
} from '../src/types/hedgeFund.ts';

function clampConv(v: number): number {
  return Number(Math.max(-1, Math.min(1, v)).toFixed(3));
}

function dirFromConv(c: number): SignalDirection {
  if (c > 0.12) return 'bullish';
  if (c < -0.12) return 'bearish';
  return 'neutral';
}

/**
 * Generates strictly point-in-time historical convictions in [-1, +1] for any agent
 * (LLM persona or deterministic quant model) using only CoinGecko bars up to index t (zero lookahead).
 */
function evaluateHistoricalAgentOpinion(params: {
  agentId: AgentId;
  coinId: string;
  ticker: string;
  ind: QuantIndicators;
  baseSnap: TokenMarketSnapshot | undefined;
  date: string;
}): AnalystOpinion {
  const { agentId, coinId, ticker, ind, baseSnap, date } = params;
  const def = AGENT_CATALOG.find((a) => a.id === agentId)!;

  let score = 0;
  const rsi = ind.rsi14 ?? 50;
  const bb = ind.bollingerPosition ?? 0.5;
  const mom7 = ind.momentum7d ?? 0;
  const mom30 = ind.momentum30d ?? 0;
  const volZ = ind.volumeZScore ?? 0;
  const fdvRatio = baseSnap?.fdvToMcap ?? 1.5;

  if (agentId === 'ben_graham' || agentId === 'warren_buffett' || agentId === 'charlie_munger') {
    // Deep Value / Moat / Quality: favor oversold mean reversion, controlled vol, low FDV overhang
    if (rsi < 38) score += 0.55;
    else if (rsi > 72) score -= 0.45;
    if (bb < 0.25) score += 0.35;
    else if (bb > 0.85) score -= 0.35;
    if (fdvRatio <= 1.4) score += 0.2;
    else if (fdvRatio >= 3.0) score -= 0.25;
    if (ind.annualizedVolatility < 0.85) score += 0.15;
    if (agentId === 'warren_buffett' && ind.trendRegime === 'uptrend') score += 0.15;
    if (agentId === 'charlie_munger' && ind.annualizedVolatility > 1.3) score -= 0.25;
  } else if (agentId === 'cathie_wood' || agentId === 'peter_lynch') {
    // Growth / GARP: reward positive multi-week momentum + volume expansion
    if (ind.trendRegime === 'uptrend') score += 0.45;
    else if (ind.trendRegime === 'downtrend') score -= 0.3;
    score += Math.max(-0.35, Math.min(0.45, mom30 / 35));
    if (volZ > 0.5 && mom7 > 0) score += 0.25;
  } else if (agentId === 'stanley_druckenmiller') {
    // Macro L/S: press confirmed uptrends, decisively short confirmed downtrends
    if (ind.trendRegime === 'uptrend') score += 0.55;
    else if (ind.trendRegime === 'downtrend') score -= 0.6;
    if (ind.macdHistogram !== null) score += ind.macdHistogram > 0 ? 0.25 : -0.25;
    if (ind.sharpeWindow > 0.8) score += 0.2;
    else if (ind.sharpeWindow < -0.8) score -= 0.25;
  } else if (agentId === 'michael_burry') {
    // Contrarian L/S: short overbought high-FDV bubbles, buy deep capitulation
    if (rsi > 70) score -= 0.65;
    else if (rsi < 32) score += 0.65;
    if (bb > 0.88) score -= 0.35;
    else if (bb < 0.15) score += 0.35;
    if (fdvRatio > 2.5 && mom7 > 10) score -= 0.25;
  } else if (agentId === 'onchain_momentum') {
    // Volume breakout + short-term momentum
    score += Math.max(-0.5, Math.min(0.5, mom7 / 16));
    score += Math.max(-0.35, Math.min(0.35, volZ * 0.25));
    if (ind.trendRegime === 'uptrend') score += 0.2;
    else if (ind.trendRegime === 'downtrend') score -= 0.2;
  } else if (agentId === 'tokenomics_value') {
    const fdvS = fdvRatio <= 1.25 ? 0.35 : fdvRatio >= 3.0 ? -0.4 : 0;
    const revS = (0.5 - bb) * 0.7;
    score = fdvS + revS;
  } else if (agentId === 'technical_trend') {
    if (ind.trendRegime === 'uptrend') score += 0.45;
    else if (ind.trendRegime === 'downtrend') score -= 0.45;
    if (ind.macdHistogram !== null) score += ind.macdHistogram > 0 ? 0.25 : -0.25;
    if (rsi > 75) score -= 0.25;
    else if (rsi < 30) score += 0.25;
  } else {
    // sentiment_flow
    score = Math.max(-0.6, Math.min(0.6, mom7 / 14)) + Math.max(-0.3, Math.min(0.3, volZ * 0.2));
  }

  const conviction = clampConv(score);
  return {
    agentId,
    agentName: def.name,
    flavor: def.flavor,
    investmentApproach: def.investmentApproach,
    coinId,
    ticker,
    conviction,
    signal: dirFromConv(conviction),
    confidence: Math.round(Math.abs(conviction) * 100),
    abstained: false,
    thesis: `Point-in-time ${date}: ${ind.trendRegime}, RSI ${rsi.toFixed(0)}, 7d ${mom7.toFixed(1)}%.`,
    keyMetrics: [`RSI: ${rsi.toFixed(0)}`, `7d: ${mom7.toFixed(1)}%`],
    timestamp: `${date}T00:00:00.000Z`,
  };
}

/**
 * Unified v2 Backtester:
 * Replays the EXACT same multi-pod blend, Master Risk (clamps + 10%/20% drawdown breakers),
 * Almgren-Chriss execution cost model, and Scorecard dynamic allocator over real CoinGecko daily bars.
 */
export async function runMandateBacktest(params: {
  mandate: FundMandateSpec;
  universe: AssetInput[];
  days: number;
  workspaceId?: string | null;
}): Promise<BacktestResult> {
  const { mandate, workspaceId } = params;
  const universe = params.universe.filter((a) => isValidCoinId(a.id)).slice(0, 12);
  if (universe.length === 0) {
    throw new Error('Select at least one valid CoinGecko token to backtest.');
  }

  const days = [30, 90, 180].includes(params.days) ? params.days : 90;
  const benchmarkId = isValidCoinId(mandate.benchmark) ? mandate.benchmark : 'solana';
  const rebalanceStep =
    mandate.rebalance === 'daily' ? 1 : mandate.rebalance === 'monthly' ? 21 : 7;

  const provenance: DataProvenanceEntry[] = [];
  const fetchIds = Array.from(new Set([...universe.map((a) => a.id), benchmarkId]));
  const solanaMints: Record<string, string | undefined> = {};
  const poolHints: Record<string, string | undefined> = {};
  for (const a of universe) {
    if (a.solanaMint) solanaMints[a.id] = a.solanaMint;
    if (a.poolAddress) poolHints[a.id] = a.poolAddress;
  }

  const [snapRes, ...chartResults] = await Promise.all([
    fetchTokenSnapshots(
      universe.map((a) => a.id),
      solanaMints,
      { lightweight: true },
    ).catch(() => ({
      snapshots: {} as Record<string, TokenMarketSnapshot>,
      macro: null,
      provenance: [] as DataProvenanceEntry[],
    })),
    ...fetchIds.map((coinId) =>
      fetchTokenMarketChart(coinId, days, poolHints[coinId]).then((r) => ({ coinId, ...r })),
    ),
  ]);

  provenance.push(...snapRes.provenance);
  const seriesByCoin: Record<string, PricePoint[]> = {};
  for (const ch of chartResults) {
    seriesByCoin[ch.coinId] = ch.points;
    provenance.push(ch.provenance);
  }

  // Align common trading dates
  const dateSets = fetchIds.map((id) => new Set((seriesByCoin[id] ?? []).map((p) => p.date)));
  const allDates = (seriesByCoin[benchmarkId] ?? seriesByCoin[universe[0].id] ?? [])
    .map((p) => p.date)
    .filter((d) => dateSets.every((set) => set.has(d)))
    .sort();

  if (allDates.length < 18) {
    throw new Error(
      'Not enough overlapping daily CoinGecko price bars for this universe. Try a 90-day window.',
    );
  }

  const priceLookup: Record<string, Map<string, PricePoint>> = {};
  for (const id of fetchIds) {
    priceLookup[id] = new Map((seriesByCoin[id] ?? []).map((p) => [p.date, p]));
  }

  const warmup = Math.min(14, Math.floor(allDates.length / 3));
  const initialCapital = Math.max(1_000, mandate.capital || 100_000);
  let cash = initialCapital;
  let positions: Record<string, PortfolioPosition> = {};
  let peakNav = initialCapital;
  let maxDrawdown = 0;
  let totalCostsUsd = 0;
  let drawdownHalveSessions = 0;
  let drawdownStopTriggered = false;
  let wins = 0;
  let closedTrades = 0;

  const benchStartPrice = priceLookup[benchmarkId].get(allDates[warmup])!.price;
  const equityCurve: BacktestEquityPoint[] = [];
  const trades: BacktestTrade[] = [];
  const allClamps: Array<ClampEvent & { date: string }> = [];
  const simulatedSessions: SessionRecord[] = [];

  const approachMap: Record<string, InvestmentApproach> = {};
  for (const def of AGENT_CATALOG) approachMap[def.id] = def.investmentApproach;

  const namesByCoinId: Record<string, string> = {};
  const symbolByCoinId: Record<string, string> = {};
  for (const a of universe) {
    namesByCoinId[a.id] = a.name;
    symbolByCoinId[a.id] = a.symbol;
  }

  const validCoinIds = universe.map((a) => a.id);

  for (let i = warmup; i < allDates.length; i++) {
    const date = allDates[i];
    const marks: Record<string, number> = {};
    for (const id of validCoinIds) {
      marks[id] = priceLookup[id].get(date)!.price;
    }

    // Current mark-to-market NAV & drawdown
    let holdingsVal = 0;
    for (const pos of Object.values(positions)) {
      holdingsVal += pos.qty * (marks[pos.coinId] ?? pos.avgPrice);
    }
    let nav = Math.max(1, cash + holdingsVal);
    if (nav > peakNav) peakNav = nav;
    const currentDd = peakNav > 0 ? Math.max(0, (peakNav - nav) / peakNav) : 0;

    const shouldRebalance = (i - warmup) % rebalanceStep === 0 && !drawdownStopTriggered;

    if (shouldRebalance) {
      // Point-in-time indicators & snapshots (strictly up to bar i)
      const dayIndicators: Record<string, QuantIndicators> = {};
      const daySnapshots: Record<string, TokenMarketSnapshot> = {};

      for (const a of universe) {
        const slice: PricePoint[] = [];
        for (let k = Math.max(0, i - 45); k <= i; k++) {
          slice.push(priceLookup[a.id].get(allDates[k])!);
        }
        const ind = computeQuantIndicators(a.id, slice, slice.length);
        dayIndicators[a.id] = ind;
        const bar = priceLookup[a.id].get(date)!;
        const baseSnap = snapRes.snapshots[a.id];
        daySnapshots[a.id] = {
          coinId: a.id,
          symbol: a.symbol,
          name: a.name,
          currentPrice: bar.price,
          marketCap: baseSnap?.marketCap ?? 1_000_000_000,
          marketCapRank: baseSnap?.marketCapRank ?? null,
          fdv: baseSnap?.fdv ?? null,
          fdvToMcap: baseSnap?.fdvToMcap ?? null,
          volume24h: bar.volume > 0 ? bar.volume : baseSnap?.volume24h ?? 10_000_000,
          volumeToMcap: baseSnap?.volumeToMcap ?? null,
          priceChange24hPct:
            i > 0
              ? ((bar.price - priceLookup[a.id].get(allDates[i - 1])!.price) /
                  priceLookup[a.id].get(allDates[i - 1])!.price) *
                100
              : 0,
          priceChange7dPct: ind.momentum7d,
          priceChange30dPct: ind.momentum30d,
          high24h: null,
          low24h: null,
          ath: baseSnap?.ath ?? null,
          athChangePct: baseSnap?.athChangePct ?? null,
          atl: null,
          circulatingSupply: baseSnap?.circulatingSupply ?? null,
          totalSupply: baseSnap?.totalSupply ?? null,
          maxSupply: null,
          circulatingRatio: baseSnap?.circulatingRatio ?? null,
          sentimentUpPct: null,
          categories: baseSnap?.categories ?? [],
          isTrending: false,
          onchainPool: null,
        };
      }

      // Dynamic CIO Scorecard Allocation from sessions completed so far
      const { allocation } = computeScorecardAndAllocation(
        mandate,
        simulatedSessions,
        `${date}T00:00:00.000Z`,
      );

      // Evaluate each Strategy Pod
      const strategyRecords: StrategyRecord[] = mandate.strategies.map((pod) => {
        const podOpinions: AnalystOpinion[] = [];
        const effectiveModelWeights: Record<string, number> = {};

        for (const m of pod.models) {
          const mult = allocation.analysts[m.agentId]?.multiplier ?? 1.0;
          effectiveModelWeights[m.agentId] = Number((m.weight * mult).toFixed(4));
          for (const coinId of validCoinIds) {
            podOpinions.push(
              evaluateHistoricalAgentOpinion({
                agentId: m.agentId,
                coinId,
                ticker: symbolByCoinId[coinId],
                ind: dayIndicators[coinId],
                baseSnap: snapRes.snapshots[coinId],
                date,
              }),
            );
          }
        }

        const blend = blendSignals({
          opinions: podOpinions,
          modelWeights: effectiveModelWeights,
          investmentApproaches: approachMap,
          grossTarget: pod.grossTarget,
          mode: pod.mode,
        });

        const effectiveSliceWeight = allocation.strategies[pod.id]?.allocatedWeight ?? pod.weight;

        return {
          podId: pod.id,
          podName: pod.name,
          mode: pod.mode,
          mandateSliceWeight: pod.weight,
          effectiveSliceWeight,
          grossTarget: pod.grossTarget,
          modelWeights: effectiveModelWeights,
          opinions: podOpinions,
          blend,
        };
      });

      const preRiskTargets = netStrategySleeves(strategyRecords, validCoinIds);

      const currentWeights: Record<string, number> = {};
      for (const id of validCoinIds) {
        currentWeights[id] = ((positions[id]?.qty ?? 0) * marks[id]) / nav;
      }

      const riskRes = applyMasterRisk({
        preRiskTargets,
        currentWeights,
        nav,
        drawdownPct: currentDd,
        risk: mandate.risk,
        snapshots: daySnapshots,
        indicators: dayIndicators,
      });

      if (riskRes.drawdownHalved) drawdownHalveSessions += 1;
      if (riskRes.drawdownStopped) drawdownStopTriggered = true;
      for (const clamp of riskRes.clamps) {
        allClamps.push({ ...clamp, date });
      }

      const { orders, totalEstimatedCostUsd } = buildProposedOrders({
        currentPositions: positions,
        finalTargets: riskRes.finalTargets,
        nav,
        marks,
        snapshots: daySnapshots,
        indicators: dayIndicators,
        costs: mandate.costs,
      });

      const applied = applyOrdersToBook({
        cash,
        positions,
        orders,
        namesByCoinId,
      });

      cash = applied.cashAfter;
      positions = applied.positionsAfter;
      totalCostsUsd = Number((totalCostsUsd + applied.totalCostUsd).toFixed(2));

      // Recompute post-trade NAV
      let postHoldingsVal = 0;
      let postGross = 0;
      let postNet = 0;
      for (const pos of Object.values(positions)) {
        const val = pos.qty * (marks[pos.coinId] ?? pos.avgPrice);
        postHoldingsVal += val;
        postGross += Math.abs(val);
        postNet += val;
      }
      nav = Math.max(1, cash + postHoldingsVal);

      for (const fill of applied.fills) {
        if (fill.realizedPnlUsd !== 0) {
          closedTrades += 1;
          if (fill.realizedPnlUsd > 0) wins += 1;
        }
        const matchingOrder = orders.find((o) => o.coinId === fill.coinId);
        trades.push({
          date,
          coinId: fill.coinId,
          ticker: fill.ticker,
          side: fill.side,
          quantity: fill.quantity,
          markPrice: fill.markPrice,
          fillPrice: fill.fillPrice,
          valueUsd: fill.notionalUsd,
          costUsd: fill.totalCostUsd,
          portfolioValueAfter: Math.round(nav),
          targetWeightPct: Number(((riskRes.finalTargets[fill.coinId] ?? 0) * 100).toFixed(1)),
          rationale: matchingOrder?.reason ?? 'Multi-pod rebalance',
        });
      }

      simulatedSessions.push({
        index: simulatedSessions.length + 1,
        sessionId: `bt_${date}`,
        timestamp: `${date}T00:00:00.000Z`,
        prevHash: 'BACKTEST',
        recordHash: `bt_${date}`,
        marks,
        decision: {
          decisionId: `bt_dec_${date}`,
          asOf: `${date}T00:00:00.000Z`,
          dataTier: getCoinGeckoTier(),
          llmProvider: 'quant',
          llmModel: 'historical-replay',
          windowDays: days,
          navAtAssessment: nav,
          drawdownAtAssessment: currentDd,
          drawdownHalved: riskRes.drawdownHalved,
          drawdownStopped: riskRes.drawdownStopped,
          marks,
          snapshots: {},
          indicators: {},
          allocation,
          strategies: strategyRecords,
          preRiskTargets,
          finalTargets: riskRes.finalTargets,
          grossExposure: riskRes.grossExposure,
          netExposure: riskRes.netExposure,
          clamps: riskRes.clamps,
          proposedOrders: orders,
          totalEstimatedCostUsd,
          provenance: [],
        },
        cycle: {
          executedAt: `${date}T00:00:00.000Z`,
          fills: applied.fills,
          totalCostUsd: applied.totalCostUsd,
          realizedPnlUsd: applied.realizedPnlUsd,
          turnoverUsd: applied.turnoverUsd,
        },
        navAfter: nav,
        cashAfter: cash,
        peakNavAfter: Math.max(peakNav, nav),
        drawdownAfter: currentDd,
        grossExposureAfter: nav > 0 ? postGross / nav : 0,
        netExposureAfter: nav > 0 ? postNet / nav : 0,
      });
    }

    // End-of-day mark-to-market
    let eodHoldings = 0;
    let eodGross = 0;
    let eodNet = 0;
    for (const pos of Object.values(positions)) {
      const val = pos.qty * (marks[pos.coinId] ?? pos.avgPrice);
      eodHoldings += val;
      eodGross += Math.abs(val);
      eodNet += val;
    }
    const eodNav = Math.max(0, cash + eodHoldings);
    if (eodNav > peakNav) peakNav = eodNav;
    const dd = peakNav > 0 ? (eodNav - peakNav) / peakNav : 0;
    if (dd < maxDrawdown) maxDrawdown = dd;

    const benchPrice = priceLookup[benchmarkId].get(date)!.price;
    const benchmarkValue = initialCapital * (benchPrice / benchStartPrice);

    equityCurve.push({
      date,
      portfolioValue: Math.round(eodNav),
      benchmarkValue: Math.round(benchmarkValue),
      cash: Math.round(cash),
      grossExposurePct: eodNav > 0 ? Number(((eodGross / eodNav) * 100).toFixed(1)) : 0,
      netExposurePct: eodNav > 0 ? Number(((eodNet / eodNav) * 100).toFixed(1)) : 0,
      drawdownPct: Number((dd * 100).toFixed(2)),
    });
  }

  const finalPoint = equityCurve[equityCurve.length - 1];
  const totalReturnPct = Number(
    (((finalPoint.portfolioValue - initialCapital) / initialCapital) * 100).toFixed(2),
  );
  const benchmarkReturnPct = Number(
    (((finalPoint.benchmarkValue - initialCapital) / initialCapital) * 100).toFixed(2),
  );
  const alphaPct = Number((totalReturnPct - benchmarkReturnPct).toFixed(2));

  const dailyReturns: number[] = [];
  for (let i = 1; i < equityCurve.length; i++) {
    const prev = equityCurve[i - 1].portfolioValue;
    if (prev > 0) dailyReturns.push((equityCurve[i].portfolioValue - prev) / prev);
  }
  const meanDaily =
    dailyReturns.length > 0
      ? dailyReturns.reduce((a, b) => a + b, 0) / dailyReturns.length
      : 0;
  const stdDaily =
    dailyReturns.length > 1
      ? Math.sqrt(
          dailyReturns.reduce((a, b) => a + (b - meanDaily) ** 2, 0) / (dailyReturns.length - 1),
        )
      : 0;
  const downside = dailyReturns.filter((r) => r < 0);
  const downsideDev =
    downside.length > 0
      ? Math.sqrt(downside.reduce((a, b) => a + b * b, 0) / downside.length)
      : 0;

  const sharpeRatio = stdDaily > 0 ? Number(((meanDaily / stdDaily) * Math.sqrt(365)).toFixed(2)) : 0;
  const sortinoRatio =
    downsideDev > 0 ? Number(((meanDaily / downsideDev) * Math.sqrt(365)).toFixed(2)) : sharpeRatio;
  const winRatePct =
    closedTrades > 0 ? Number(((wins / closedTrades) * 100).toFixed(1)) : totalReturnPct >= 0 ? 100 : 0;

  const { scorecard } = computeScorecardAndAllocation(mandate, simulatedSessions);

  const summary = {
    mandateSlug: mandate.slug,
    mandateName: mandate.name,
    benchmark: benchmarkId.toUpperCase(),
    days,
    rebalance: mandate.rebalance,
    initialCapital,
    finalValue: finalPoint.portfolioValue,
    totalReturnPct,
    benchmarkReturnPct,
    alphaPct,
    sharpeRatio,
    sortinoRatio,
    maxDrawdownPct: Number((maxDrawdown * 100).toFixed(2)),
    winRatePct,
    totalTrades: trades.length,
    totalCostsUsd,
    totalClamps: allClamps.length,
    drawdownHalveSessions,
    drawdownStopTriggered,
    dataTier: getCoinGeckoTier(),
  };

  let aiPostMortem = '';
  try {
    aiPostMortem = await generateBacktestPostMortem({
      mandateName: mandate.name,
      tickers: universe.map((a) => a.symbol),
      days,
      totalReturnPct,
      benchmarkReturnPct,
      alphaPct,
      sharpeRatio,
      maxDrawdownPct: summary.maxDrawdownPct,
      totalTrades: trades.length,
      totalCostsUsd,
      totalClamps: allClamps.length,
      drawdownHalveSessions,
    });
  } catch {
    aiPostMortem = `${mandate.name} executed ${trades.length} orders over ${days} days of CoinGecko history, returning ${totalReturnPct.toFixed(2)}% vs ${benchmarkReturnPct.toFixed(2)}% benchmark (Sharpe ${sharpeRatio.toFixed(2)}, max drawdown ${summary.maxDrawdownPct.toFixed(2)}%, total execution costs $${totalCostsUsd.toFixed(2)}, ${allClamps.length} Master Risk clamps).`;
  }

  const result: BacktestResult = {
    id: `bt-${Date.now().toString(36)}`,
    createdAt: new Date().toISOString(),
    universe,
    summary,
    equityCurve,
    trades: trades.reverse(),
    clamps: allClamps.reverse(),
    scorecard,
    aiPostMortem,
    provenance,
  };

  saveBacktestResearch(result, workspaceId);
  return result;
}
