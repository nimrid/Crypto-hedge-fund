import type {
  ClampEvent,
  QuantIndicators,
  RiskLimitsSpec,
  TokenMarketSnapshot,
} from '../../src/types/hedgeFund.ts';

export interface MasterRiskResult {
  finalTargets: Record<string, number>;
  clamps: ClampEvent[];
  grossExposure: number;
  netExposure: number;
  drawdownHalved: boolean;
  drawdownStopped: boolean;
}

/**
 * Faithful TypeScript port of virattt/ai-hedge-fund Master Risk (`hedge_fund/risk/limits.py`):
 * Enforces drawdown stop/halve tiers, single-name caps, ADV / Solana DEX liquidity caps,
 * CoinGecko category exposure caps, net exposure band, and gross exposure ceiling.
 * Every intervention emits an auditable ClampEvent.
 */
export function applyMasterRisk(params: {
  preRiskTargets: Record<string, number>;
  currentWeights: Record<string, number>;
  nav: number;
  drawdownPct: number; // positive fraction e.g. 0.12 = 12% below NAV peak
  risk: RiskLimitsSpec;
  snapshots: Record<string, TokenMarketSnapshot>;
  indicators: Record<string, QuantIndicators>;
}): MasterRiskResult {
  const { preRiskTargets, currentWeights, nav, drawdownPct, risk, snapshots, indicators } = params;
  const targets: Record<string, number> = { ...preRiskTargets };
  const clamps: ClampEvent[] = [];
  const coinIds = Object.keys(targets);

  let drawdownStopped = false;
  let drawdownHalved = false;

  // 1. Tier-2 Drawdown Kill Switch (maxDrawdownPct): liquidate entire book to cash
  if (risk.maxDrawdownPct > 0 && drawdownPct >= risk.maxDrawdownPct) {
    drawdownStopped = true;
    const prevGross = coinIds.reduce((acc, id) => acc + Math.abs(targets[id] ?? 0), 0);
    for (const id of coinIds) targets[id] = 0;
    clamps.push({
      rule: 'max_drawdown_pct',
      beforeValue: Number(prevGross.toFixed(4)),
      afterValue: 0,
      reason: `NAV drawdown ${(drawdownPct * 100).toFixed(1)}% breached ${(risk.maxDrawdownPct * 100).toFixed(0)}% stop-out limit; liquidating book to cash.`,
    });
    return {
      finalTargets: targets,
      clamps,
      grossExposure: 0,
      netExposure: 0,
      drawdownHalved: false,
      drawdownStopped: true,
    };
  }

  // 2. Tier-1 Drawdown Halving (halveDrawdownPct): run book at 0.5x until recovery
  if (risk.halveDrawdownPct > 0 && drawdownPct >= risk.halveDrawdownPct) {
    drawdownHalved = true;
    const prevGross = coinIds.reduce((acc, id) => acc + Math.abs(targets[id] ?? 0), 0);
    for (const id of coinIds) {
      targets[id] = Number(((targets[id] ?? 0) * 0.5).toFixed(5));
    }
    const nextGross = coinIds.reduce((acc, id) => acc + Math.abs(targets[id] ?? 0), 0);
    if (prevGross > 0) {
      clamps.push({
        rule: 'halve_drawdown_pct',
        beforeValue: Number(prevGross.toFixed(4)),
        afterValue: Number(nextGross.toFixed(4)),
        reason: `NAV drawdown ${(drawdownPct * 100).toFixed(1)}% exceeded ${(risk.halveDrawdownPct * 100).toFixed(0)}% tier; scaled all target weights by 0.5x until peak recovery.`,
      });
    }
  }

  // 3. Single-name position cap (maxPositionPct)
  for (const id of coinIds) {
    const w = targets[id] ?? 0;
    if (Math.abs(w) > risk.maxPositionPct) {
      const clamped = Math.sign(w) * risk.maxPositionPct;
      clamps.push({
        rule: 'max_position_pct',
        coinId: id,
        ticker: snapshots[id]?.symbol ?? id.toUpperCase(),
        beforeValue: Number(w.toFixed(4)),
        afterValue: Number(clamped.toFixed(4)),
        reason: `Clamped ${snapshots[id]?.symbol ?? id} from ${(w * 100).toFixed(1)}% to ${(clamped * 100).toFixed(1)}% single-name limit.`,
      });
      targets[id] = Number(clamped.toFixed(5));
    }
  }

  // 4. ADV / Solana DEX Liquidity cap (maxAdvPct) on incremental order size
  if (risk.maxAdvPct > 0 && nav > 0) {
    for (const id of coinIds) {
      const snap = snapshots[id];
      const ind = indicators[id];
      const adv = Math.max(ind?.adv20Usd ?? 0, snap?.volume24h ?? 0);
      const dexCap =
        snap?.onchainPool && snap.onchainPool.reserveUsd > 0
          ? snap.onchainPool.reserveUsd * 0.15
          : Number.POSITIVE_INFINITY;
      const maxOrderUsd = Math.min(adv > 0 ? adv * risk.maxAdvPct : nav, dexCap);

      const curW = currentWeights[id] ?? 0;
      const tgtW = targets[id] ?? 0;
      const deltaW = tgtW - curW;
      const orderUsd = Math.abs(deltaW) * nav;

      if (orderUsd > maxOrderUsd && maxOrderUsd > 0) {
        const maxDeltaW = maxOrderUsd / nav;
        const clamped = curW + Math.sign(deltaW) * maxDeltaW;
        clamps.push({
          rule: 'max_adv_pct',
          coinId: id,
          ticker: snap?.symbol ?? id.toUpperCase(),
          beforeValue: Number(tgtW.toFixed(4)),
          afterValue: Number(clamped.toFixed(4)),
          reason: `Order ($${Math.round(orderUsd).toLocaleString()}) capped to $${Math.round(maxOrderUsd).toLocaleString()} (${(risk.maxAdvPct * 100).toFixed(1)}% ADV / DEX depth guard).`,
        });
        targets[id] = Number(clamped.toFixed(5));
      }
    }
  }

  // 4b. Solana On-Chain Whale Concentration & Contract Authority Cap (deterministic rug guard)
  for (const id of coinIds) {
    const pool = snapshots[id]?.onchainPool;
    if (!pool) continue;
    const w = targets[id] ?? 0;
    if (Math.abs(w) <= 1e-6) continue;

    const extremeWhales = pool.top10HolderPct !== null && pool.top10HolderPct !== undefined && pool.top10HolderPct >= 75;
    const unsafeAuthority = pool.mintAuthority === 'yes' || pool.freezeAuthority === 'yes';
    const lowGtScore = pool.gtScore !== null && pool.gtScore !== undefined && pool.gtScore < 30;

    if (extremeWhales || unsafeAuthority || lowGtScore) {
      const cap = Math.min(risk.maxPositionPct, unsafeAuthority ? 0.05 : 0.10);
      if (Math.abs(w) > cap) {
        const clamped = Math.sign(w) * cap;
        const reasons: string[] = [];
        if (extremeWhales) reasons.push(`top-10 holders ${pool.top10HolderPct!.toFixed(1)}%`);
        if (unsafeAuthority) reasons.push('active mint/freeze authority');
        if (lowGtScore) reasons.push(`low GT Score ${pool.gtScore!.toFixed(0)}`);
        clamps.push({
          rule: 'whale_concentration_cap',
          coinId: id,
          ticker: snapshots[id]?.symbol ?? id.toUpperCase(),
          beforeValue: Number(w.toFixed(4)),
          afterValue: Number(clamped.toFixed(4)),
          reason: `Capped ${snapshots[id]?.symbol ?? id} to ${(cap * 100).toFixed(0)}% due to on-chain risk (${reasons.join(', ')}).`,
        });
        targets[id] = Number(clamped.toFixed(5));
      }
    }
  }

  // 4c. CoinGecko Perp Shortability Gate: block shorting DEX-only SPL tokens with no active perp market
  const TIER1_PERP_IDS = new Set(['solana', 'bitcoin', 'ethereum']);
  for (const id of coinIds) {
    const w = targets[id] ?? 0;
    if (w >= -1e-6) continue; // only applies to short targets
    const snap = snapshots[id];
    const hasPerp =
      TIER1_PERP_IDS.has(id) ||
      Boolean(snap?.derivatives && snap.derivatives.contractsCount > 0);
    if (!hasPerp) {
      clamps.push({
        rule: 'no_perp_short_blocked',
        coinId: id,
        ticker: snap?.symbol ?? id.toUpperCase(),
        beforeValue: Number(w.toFixed(4)),
        afterValue: 0,
        reason: `Blocked ${(w * 100).toFixed(1)}% short on ${snap?.symbol ?? id}: no active perpetual futures market found on CoinGecko Derivatives.`,
      });
      targets[id] = 0;
    }
  }

  // 5. Category / Sector net exposure cap (maxCategoryPct) using primary CoinGecko category
  if (risk.maxCategoryPct !== null && risk.maxCategoryPct > 0) {
    const byCategory = new Map<string, string[]>();
    for (const id of coinIds) {
      const cat = snapshots[id]?.categories?.[0];
      if (!cat) continue;
      const list = byCategory.get(cat) ?? [];
      list.push(id);
      byCategory.set(cat, list);
    }
    for (const [cat, ids] of byCategory.entries()) {
      if (ids.length < 2) continue;
      const catNet = ids.reduce((acc, id) => acc + (targets[id] ?? 0), 0);
      if (Math.abs(catNet) > risk.maxCategoryPct) {
        const scale = risk.maxCategoryPct / Math.abs(catNet);
        for (const id of ids) {
          targets[id] = Number(((targets[id] ?? 0) * scale).toFixed(5));
        }
        clamps.push({
          rule: 'max_category_pct',
          beforeValue: Number(catNet.toFixed(4)),
          afterValue: Number((Math.sign(catNet) * risk.maxCategoryPct).toFixed(4)),
          reason: `Category "${cat}" net exposure ${(catNet * 100).toFixed(1)}% scaled to ${(risk.maxCategoryPct * 100).toFixed(0)}% cap.`,
        });
      }
    }
  }

  // 6. Net exposure band (maxNetExposure)
  if (risk.maxNetExposure !== null && risk.maxNetExposure >= 0) {
    const net = coinIds.reduce((acc, id) => acc + (targets[id] ?? 0), 0);
    if (Math.abs(net) > risk.maxNetExposure) {
      const excess = Math.abs(net) - risk.maxNetExposure;
      const dominantSign = Math.sign(net);
      const dominantIds = coinIds.filter((id) => Math.sign(targets[id] ?? 0) === dominantSign);
      const domSum = dominantIds.reduce((acc, id) => acc + Math.abs(targets[id] ?? 0), 0);
      if (domSum > 0) {
        const scale = Math.max(0, (domSum - excess) / domSum);
        for (const id of dominantIds) {
          targets[id] = Number(((targets[id] ?? 0) * scale).toFixed(5));
        }
        const nextNet = coinIds.reduce((acc, id) => acc + (targets[id] ?? 0), 0);
        clamps.push({
          rule: 'max_net_exposure',
          beforeValue: Number(net.toFixed(4)),
          afterValue: Number(nextNet.toFixed(4)),
          reason: `Net exposure ${(net * 100).toFixed(1)}% exceeded ±${(risk.maxNetExposure * 100).toFixed(0)}% band; trimmed dominant side.`,
        });
      }
    }
  }

  // 7. Gross exposure ceiling (maxGrossExposure)
  const grossBefore = coinIds.reduce((acc, id) => acc + Math.abs(targets[id] ?? 0), 0);
  if (grossBefore > risk.maxGrossExposure && grossBefore > 0) {
    const scale = risk.maxGrossExposure / grossBefore;
    for (const id of coinIds) {
      targets[id] = Number(((targets[id] ?? 0) * scale).toFixed(5));
    }
    clamps.push({
      rule: 'max_gross_exposure',
      beforeValue: Number(grossBefore.toFixed(4)),
      afterValue: Number(risk.maxGrossExposure.toFixed(4)),
      reason: `Gross exposure ${(grossBefore * 100).toFixed(1)}% scaled proportionally to ${(risk.maxGrossExposure * 100).toFixed(0)}% ceiling.`,
    });
  }

  const grossExposure = Number(
    coinIds.reduce((acc, id) => acc + Math.abs(targets[id] ?? 0), 0).toFixed(4),
  );
  const netExposure = Number(
    coinIds.reduce((acc, id) => acc + (targets[id] ?? 0), 0).toFixed(4),
  );

  return {
    finalTargets: targets,
    clamps,
    grossExposure,
    netExposure,
    drawdownHalved,
    drawdownStopped,
  };
}
