import type {
  EstimatedOrder,
  FillRecord,
  PortfolioPosition,
  QuantIndicators,
  TokenMarketSnapshot,
  TradingCostsSpec,
} from '../../src/types/hedgeFund.ts';

/**
 * Faithful port of virattt/ai-hedge-fund `hedge_fund/brokers/costs.py`:
 *   - Half-spread: spreadBps / 10_000 per side
 *   - Fee: feeBps / 10_000 per side
 *   - Square-root market impact (Almgren-Chriss): impactCoefficient * dailyVol * sqrt(orderUsd / advUsd)
 *   - No-trade band: adds below `minTradePct` of equity wait; trims & closes always execute.
 */
export function estimateOrderCosts(params: {
  side: 'buy' | 'sell';
  markPrice: number;
  notionalUsd: number;
  advUsd: number;
  dailyVolatility: number;
  costs: TradingCostsSpec;
}): {
  fillPrice: number;
  spreadCostUsd: number;
  feeCostUsd: number;
  impactCostUsd: number;
  totalCostUsd: number;
  costBps: number;
} {
  const { side, markPrice, notionalUsd, advUsd, dailyVolatility, costs } = params;
  const spreadFrac = costs.spreadBps / 10_000;
  const feeFrac = costs.feeBps / 10_000;
  const participation = advUsd > 0 ? Math.min(1, notionalUsd / advUsd) : 0.01;
  const impactFrac = costs.impactCoefficient * Math.max(0.01, dailyVolatility) * Math.sqrt(participation);

  const slipFrac = spreadFrac + impactFrac;
  const fillPrice =
    side === 'buy' ? markPrice * (1 + slipFrac) : Math.max(0.0000001, markPrice * (1 - slipFrac));

  const spreadCostUsd = notionalUsd * spreadFrac;
  const feeCostUsd = notionalUsd * feeFrac;
  const impactCostUsd = notionalUsd * impactFrac;
  const totalCostUsd = spreadCostUsd + feeCostUsd + impactCostUsd;
  const costBps = notionalUsd > 0 ? Number(((totalCostUsd / notionalUsd) * 10_000).toFixed(1)) : 0;

  return {
    fillPrice: Number(fillPrice.toFixed(markPrice < 1 ? 6 : 4)),
    spreadCostUsd: Number(spreadCostUsd.toFixed(2)),
    feeCostUsd: Number(feeCostUsd.toFixed(2)),
    impactCostUsd: Number(impactCostUsd.toFixed(2)),
    totalCostUsd: Number(totalCostUsd.toFixed(2)),
    costBps,
  };
}

export function buildProposedOrders(params: {
  currentPositions: Record<string, PortfolioPosition>;
  finalTargets: Record<string, number>;
  nav: number;
  marks: Record<string, number>;
  snapshots: Record<string, TokenMarketSnapshot>;
  indicators: Record<string, QuantIndicators>;
  costs: TradingCostsSpec;
}): { orders: EstimatedOrder[]; totalEstimatedCostUsd: number } {
  const { currentPositions, finalTargets, nav, marks, snapshots, indicators, costs } = params;

  const allIds = new Set([...Object.keys(currentPositions), ...Object.keys(finalTargets)]);
  const orders: EstimatedOrder[] = [];
  let totalEstimatedCostUsd = 0;

  for (const coinId of allIds) {
    const markPrice = marks[coinId] ?? snapshots[coinId]?.currentPrice ?? currentPositions[coinId]?.avgPrice ?? 0;
    if (markPrice <= 0 || nav <= 0) continue;

    const currentQty = currentPositions[coinId]?.qty ?? 0;
    const currentWeight = (currentQty * markPrice) / nav;
    const targetWeight = finalTargets[coinId] ?? 0;
    const deltaWeight = targetWeight - currentWeight;

    if (Math.abs(deltaWeight) < 1e-4) continue;

    const isTrimOrClose =
      Math.abs(targetWeight) < Math.abs(currentWeight) ||
      Math.sign(targetWeight) !== Math.sign(currentWeight);

    const skippedBelowBand = !isTrimOrClose && Math.abs(deltaWeight) < costs.minTradePct;
    const side: 'buy' | 'sell' = deltaWeight > 0 ? 'buy' : 'sell';
    const notionalUsd = Math.abs(deltaWeight) * nav;
    const qty = notionalUsd / markPrice;

    const advUsd = Math.max(
      indicators[coinId]?.adv20Usd ?? 0,
      snapshots[coinId]?.volume24h ?? 0,
      1_000_000,
    );
    const dailyVol = indicators[coinId]?.dailyVolatility ?? 0.04;

    const costBreakdown = estimateOrderCosts({
      side,
      markPrice,
      notionalUsd,
      advUsd,
      dailyVolatility: dailyVol,
      costs,
    });

    if (!skippedBelowBand) {
      totalEstimatedCostUsd += costBreakdown.totalCostUsd;
    }

    const ticker = snapshots[coinId]?.symbol ?? currentPositions[coinId]?.ticker ?? coinId.toUpperCase();
    const reason = skippedBelowBand
      ? `Add ${(Math.abs(deltaWeight) * 100).toFixed(2)}% below ${(costs.minTradePct * 100).toFixed(2)}% no-trade band`
      : isTrimOrClose
        ? targetWeight === 0
          ? 'Close position to flat'
          : 'Trim / risk rebalance'
        : targetWeight > 0
          ? 'Increase long allocation'
          : 'Increase short allocation';

    orders.push({
      coinId,
      ticker,
      side,
      currentWeight: Number(currentWeight.toFixed(4)),
      targetWeight: Number(targetWeight.toFixed(4)),
      deltaWeight: Number(deltaWeight.toFixed(4)),
      quantity: Number(qty.toFixed(qty >= 100 ? 2 : 4)),
      markPrice,
      estFillPrice: costBreakdown.fillPrice,
      notionalUsd: Number(notionalUsd.toFixed(2)),
      spreadCostUsd: costBreakdown.spreadCostUsd,
      feeCostUsd: costBreakdown.feeCostUsd,
      impactCostUsd: costBreakdown.impactCostUsd,
      totalCostUsd: costBreakdown.totalCostUsd,
      costBps: costBreakdown.costBps,
      skippedBelowBand,
      isTrimOrClose,
      reason,
    });
  }

  return {
    orders: orders.sort((a, b) => b.notionalUsd - a.notionalUsd),
    totalEstimatedCostUsd: Number(totalEstimatedCostUsd.toFixed(2)),
  };
}

/**
 * Applies approved orders to a cloned cash + position book, deducting spread, fee, and impact costs.
 */
export function applyOrdersToBook(params: {
  cash: number;
  positions: Record<string, PortfolioPosition>;
  orders: EstimatedOrder[];
  namesByCoinId: Record<string, string>;
}): {
  cashAfter: number;
  positionsAfter: Record<string, PortfolioPosition>;
  fills: FillRecord[];
  totalCostUsd: number;
  realizedPnlUsd: number;
  turnoverUsd: number;
} {
  let cash = params.cash;
  const positions: Record<string, PortfolioPosition> = Object.fromEntries(
    Object.entries(params.positions).map(([k, v]) => [k, { ...v }]),
  );

  const fills: FillRecord[] = [];
  let totalCostUsd = 0;
  let realizedPnlUsd = 0;
  let turnoverUsd = 0;

  for (const order of params.orders) {
    if (order.skippedBelowBand || order.quantity <= 0) continue;

    const signedQty = order.side === 'buy' ? order.quantity : -order.quantity;
    const fillPrice = order.estFillPrice;
    const existing = positions[order.coinId] ?? {
      coinId: order.coinId,
      ticker: order.ticker,
      name: params.namesByCoinId[order.coinId] ?? order.ticker,
      qty: 0,
      avgPrice: fillPrice,
    };

    let fillRealizedPnl = 0;
    const prevQty = existing.qty;
    const nextQty = prevQty + signedQty;

    if (prevQty === 0 || Math.sign(prevQty) === Math.sign(signedQty)) {
      // Adding to same side (long or short)
      const prevNotional = Math.abs(prevQty) * existing.avgPrice;
      const addNotional = Math.abs(signedQty) * fillPrice;
      existing.avgPrice =
        Math.abs(nextQty) > 0 ? (prevNotional + addNotional) / Math.abs(nextQty) : fillPrice;
      existing.qty = Number(nextQty.toFixed(6));
    } else {
      // Reducing, closing, or flipping side
      const closedQty = Math.min(Math.abs(prevQty), Math.abs(signedQty));
      if (prevQty > 0) {
        fillRealizedPnl = closedQty * (fillPrice - existing.avgPrice);
      } else {
        fillRealizedPnl = closedQty * (existing.avgPrice - fillPrice);
      }
      if (Math.abs(nextQty) < 1e-6) {
        existing.qty = 0;
        existing.avgPrice = 0;
      } else if (Math.sign(nextQty) !== Math.sign(prevQty)) {
        existing.qty = Number(nextQty.toFixed(6));
        existing.avgPrice = fillPrice;
      } else {
        existing.qty = Number(nextQty.toFixed(6));
      }
    }

    // Cash accounting: buys spend cash, sells credit cash (short proceeds remain in cash while mark-to-market liability offsets NAV), minus fees
    cash -= signedQty * fillPrice;
    cash -= order.feeCostUsd;

    if (existing.qty === 0) {
      delete positions[order.coinId];
    } else {
      positions[order.coinId] = existing;
    }

    totalCostUsd += order.totalCostUsd;
    realizedPnlUsd += fillRealizedPnl;
    turnoverUsd += order.notionalUsd;

    fills.push({
      coinId: order.coinId,
      ticker: order.ticker,
      side: order.side,
      quantity: order.quantity,
      markPrice: order.markPrice,
      fillPrice,
      notionalUsd: order.notionalUsd,
      spreadCostUsd: order.spreadCostUsd,
      feeCostUsd: order.feeCostUsd,
      impactCostUsd: order.impactCostUsd,
      totalCostUsd: order.totalCostUsd,
      realizedPnlUsd: Number(fillRealizedPnl.toFixed(2)),
    });
  }

  return {
    cashAfter: Number(cash.toFixed(2)),
    positionsAfter: positions,
    fills,
    totalCostUsd: Number(totalCostUsd.toFixed(2)),
    realizedPnlUsd: Number(realizedPnlUsd.toFixed(2)),
    turnoverUsd: Number(turnoverUsd.toFixed(2)),
  };
}
