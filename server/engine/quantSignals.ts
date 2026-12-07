import { AGENT_CATALOG } from '../../src/data/agents.ts';
import type {
  AgentId,
  AnalystOpinion,
  GlobalMacroSnapshot,
  QuantIndicators,
  SignalDirection,
  TokenMarketSnapshot,
} from '../../src/types/hedgeFund.ts';

function clampConviction(v: number): number {
  return Number(Math.max(-1, Math.min(1, v)).toFixed(3));
}

function directionFromConviction(c: number): SignalDirection {
  if (c > 0.12) return 'bullish';
  if (c < -0.12) return 'bearish';
  return 'neutral';
}

export function isDeterministicQuantModel(agentId: AgentId): boolean {
  const def = AGENT_CATALOG.find((a) => a.id === agentId);
  return def?.flavor === 'quant_model';
}

/**
 * Pure deterministic quantitative models adapted from virattt/ai-hedge-fund's quant signals
 * to CoinGecko Pro & Solana On-Chain DEX features (order flow, GT score, whale concentration,
 * tokenomics, technicals, perpetual funding crowding, and global macro regime).
 * Emits unified AnalystOpinion with conviction in [-1.0, +1.0].
 */
export function runDeterministicQuantModel(
  agentId: AgentId,
  snapshots: Record<string, TokenMarketSnapshot>,
  indicators: Record<string, QuantIndicators>,
  macro: GlobalMacroSnapshot | null = null,
): AnalystOpinion[] {
  const def = AGENT_CATALOG.find((a) => a.id === agentId);
  if (!def) throw new Error(`Unknown quant model: ${agentId}`);
  const now = new Date().toISOString();

  return Object.values(snapshots).map((snap) => {
    const ind = indicators[snap.coinId];
    let score = 0;
    const metrics: string[] = [];
    let thesis = '';

    if (agentId === 'onchain_momentum') {
      const pool = snap.onchainPool;
      if (pool) {
        const flowSignal = Math.max(-0.55, Math.min(0.55, (pool.buySellRatio - 1.0) * 1.05));
        const liqBonus = pool.reserveUsd >= 1_000_000 ? 0.15 : pool.reserveUsd < 200_000 ? -0.2 : 0;
        const volSignal = ind?.volumeZScore ? Math.max(-0.3, Math.min(0.3, ind.volumeZScore * 0.2)) : 0;
        const whalePenalty =
          pool.top10HolderPct !== null && pool.top10HolderPct !== undefined
            ? pool.top10HolderPct >= 75
              ? -0.28
              : pool.top10HolderPct >= 55
                ? -0.12
                : pool.top10HolderPct <= 30
                  ? 0.08
                  : 0
            : 0;
        const gtAdjust =
          pool.gtScore !== null && pool.gtScore !== undefined
            ? pool.gtScore >= 70
              ? 0.1
              : pool.gtScore < 35
                ? -0.2
                : 0
            : 0;
        const authPenalty =
          pool.mintAuthority === 'yes' || pool.freezeAuthority === 'yes' ? -0.25 : 0;

        score = clampConviction(
          flowSignal + liqBonus + volSignal + whalePenalty + gtAdjust + authPenalty,
        );
        metrics.push(
          `DEX Buy/Sell: ${pool.buySellRatio}x`,
          `Pool Liq: $${Math.round(pool.reserveUsd).toLocaleString()}`,
          ...(pool.top10HolderPct !== null && pool.top10HolderPct !== undefined
            ? [`Top10 Whales: ${pool.top10HolderPct.toFixed(1)}%`]
            : []),
          ...(pool.gtScore !== null && pool.gtScore !== undefined
            ? [`GT Score: ${pool.gtScore.toFixed(0)}`]
            : []),
        );
        thesis = `Solana ${pool.dexName} pool (${pool.poolName}) shows ${pool.buys24h.toLocaleString()}B/${pool.sells24h.toLocaleString()}S (${pool.buySellRatio}x) on $${Math.round(pool.reserveUsd).toLocaleString()} depth${pool.top10HolderPct !== null && pool.top10HolderPct !== undefined ? `, top-10 whales ${pool.top10HolderPct.toFixed(1)}%` : ''}${pool.gtScore !== null && pool.gtScore !== undefined ? `, GT Score ${pool.gtScore.toFixed(0)}` : ''}.`;
      } else {
        const turn = snap.volumeToMcap ?? 0;
        const turnSignal = turn > 0.12 ? 0.35 : turn < 0.02 ? -0.2 : 0.05;
        const momSignal = ind?.momentum7d ? Math.max(-0.5, Math.min(0.5, ind.momentum7d / 20)) : 0;
        const volSignal = ind?.volumeZScore ? Math.max(-0.25, Math.min(0.25, ind.volumeZScore * 0.15)) : 0;
        score = clampConviction(turnSignal + momSignal + volSignal);
        metrics.push(
          `Vol/MCap: ${(turn * 100).toFixed(1)}%`,
          `7d Mom: ${ind?.momentum7d !== null && ind?.momentum7d !== undefined ? `${ind.momentum7d}%` : 'n/a'}`,
          `Vol Z: ${ind?.volumeZScore ?? 'n/a'}`,
        );
        thesis = `No Solana SPL pool attached; scored via global CoinGecko turnover (${(turn * 100).toFixed(1)}% Vol/MCap) and 7-day flow momentum (${ind?.momentum7d ?? 0}%).`;
      }
    } else if (agentId === 'tokenomics_value') {
      const fdvRatio = snap.fdvToMcap ?? 1.5;
      const circ = snap.circulatingRatio ?? 0.65;
      const turn = snap.volumeToMcap ?? 0.05;
      const athDd = snap.athChangePct ?? -30;

      const fdvScore = fdvRatio <= 1.2 ? 0.45 : fdvRatio <= 1.8 ? 0.15 : fdvRatio >= 3.5 ? -0.55 : -0.2;
      const circScore = (circ - 0.5) * 0.5;
      const turnScore = turn >= 0.08 ? 0.25 : turn < 0.015 ? -0.25 : 0;
      const discountScore = athDd < -65 && turn >= 0.05 ? 0.2 : athDd > -5 ? -0.15 : 0;
      const whalePenalty =
        snap.onchainPool?.top10HolderPct && snap.onchainPool.top10HolderPct >= 70 ? -0.2 : 0;

      score = clampConviction(fdvScore + circScore + turnScore + discountScore + whalePenalty);
      metrics.push(
        `FDV/MCap: ${snap.fdvToMcap ? `${snap.fdvToMcap}x` : 'n/a'}`,
        `Circulating: ${snap.circulatingRatio ? `${(snap.circulatingRatio * 100).toFixed(1)}%` : 'n/a'}`,
        `ATH DD: ${snap.athChangePct !== null ? `${snap.athChangePct.toFixed(1)}%` : 'n/a'}`,
      );
      thesis = `Tokenomics factor evaluates FDV/MCap ${snap.fdvToMcap ?? 'n/a'}x, circulating ratio ${snap.circulatingRatio ? `${(snap.circulatingRatio * 100).toFixed(1)}%` : 'n/a'}, and ${(turn * 100).toFixed(1)}% daily turnover at ${athDd.toFixed(1)}% off ATH.`;
    } else if (agentId === 'technical_trend') {
      if (ind) {
        let s = 0;
        if (ind.trendRegime === 'uptrend') s += 0.45;
        else if (ind.trendRegime === 'downtrend') s -= 0.45;

        if (ind.macdHistogram !== null) {
          s += ind.macdHistogram > 0 ? 0.2 : -0.2;
        }
        if (ind.rsi14 !== null) {
          if (ind.rsi14 > 74) s -= 0.3;
          else if (ind.rsi14 < 30) s += 0.3;
        }
        if (ind.bollingerPosition !== null) {
          if (ind.bollingerPosition > 0.92) s -= 0.15;
          else if (ind.bollingerPosition < 0.12) s += 0.15;
        }
        score = clampConviction(s);
        metrics.push(
          `Regime: ${ind.trendRegime}`,
          `RSI(14): ${ind.rsi14 ?? 'n/a'}`,
          `Ann Vol: ${(ind.annualizedVolatility * 100).toFixed(0)}%`,
        );
        thesis = `Technical model reads a ${ind.trendRegime} structure (RSI(14) ${ind.rsi14 ?? 'n/a'}, Bollinger %B ${ind.bollingerPosition !== null ? `${(ind.bollingerPosition * 100).toFixed(0)}%` : 'n/a'}) with ${(ind.annualizedVolatility * 100).toFixed(1)}% annualized volatility.`;
      } else {
        score = 0;
        thesis = 'Insufficient daily bars to compute technical trend indicators.';
      }
    } else if (agentId === 'sentiment_flow') {
      const sentUp = snap.sentimentUpPct ?? 55;
      const sentScore = ((sentUp - 50) / 50) * 0.38;
      const trendBonus = snap.isTrending ? 0.18 : 0;
      const velScore = Math.max(-0.35, Math.min(0.35, snap.priceChange24hPct / 18));

      // Contrarian perpetual funding crowding adjustment from CoinGecko /derivatives
      const deriv = snap.derivatives;
      const fundingAdj = deriv
        ? deriv.crowdingBias === 'long_crowded'
          ? -0.18
          : deriv.crowdingBias === 'short_crowded'
            ? 0.18
            : 0
        : 0;
      const macroAdj =
        macro?.regime === 'risk_on' ? 0.1 : macro?.regime === 'risk_off' ? -0.12 : 0;

      score = clampConviction(sentScore + trendBonus + velScore + fundingAdj + macroAdj);
      metrics.push(
        `Sentiment: ${snap.sentimentUpPct !== null ? `${snap.sentimentUpPct.toFixed(0)}%` : 'n/a'}`,
        ...(deriv ? [`Perp Funding: ${deriv.fundingRatePct >= 0 ? '+' : ''}${deriv.fundingRatePct.toFixed(4)}%`] : []),
        ...(macro ? [`Macro: ${macro.regime} (BTC.D ${macro.btcDominancePct}%)`] : []),
      );
      thesis = `Attention & crowding model combines sentiment (${snap.sentimentUpPct !== null ? `${snap.sentimentUpPct.toFixed(1)}% bullish` : 'neutral prior'}), 24h velocity (${snap.priceChange24hPct.toFixed(2)}%)${deriv ? `, perp funding ${deriv.fundingRatePct >= 0 ? '+' : ''}${deriv.fundingRatePct.toFixed(4)}% (${deriv.crowdingBias})` : ''}${macro ? `, and ${macro.regime} global regime` : ''}.`;
    }

    return {
      agentId,
      agentName: def.name,
      flavor: def.flavor,
      investmentApproach: def.investmentApproach,
      coinId: snap.coinId,
      ticker: snap.symbol,
      conviction: score,
      signal: directionFromConviction(score),
      confidence: Math.round(Math.min(100, Math.abs(score) * 100)),
      abstained: false,
      thesis,
      keyMetrics: metrics,
      timestamp: now,
    };
  });
}
