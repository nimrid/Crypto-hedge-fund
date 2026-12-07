import type { PricePoint, QuantIndicators } from '../src/types/hedgeFund.ts';

function computeEMA(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const ema: number[] = [values[0]];
  for (let i = 1; i < values.length; i++) {
    ema.push(values[i] * k + ema[i - 1] * (1 - k));
  }
  return ema;
}

function computeSMA(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  return slice.reduce((acc, v) => acc + v, 0) / period;
}

function computeRSI(values: number[], period = 14): number | null {
  if (values.length < period + 1) return null;
  let gains = 0;
  let losses = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  const avgGain = gains / period;
  const avgLoss = losses / period;
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return Number((100 - 100 / (1 + rs)).toFixed(2));
}

export function computeQuantIndicators(
  coinId: string,
  points: PricePoint[],
  windowDays: number,
): QuantIndicators {
  const prices = points.map((p) => p.price);
  const volumes = points.map((p) => p.volume);
  const n = prices.length;

  const rsi14 = computeRSI(prices, 14);
  const ema12Arr = computeEMA(prices, 12);
  const ema26Arr = computeEMA(prices, 26);
  const ema12 = n > 0 ? ema12Arr[n - 1] : null;
  const ema26 = n > 0 ? ema26Arr[n - 1] : null;

  const macdSeries = ema12Arr.map((v, idx) => v - (ema26Arr[idx] ?? v));
  const signalArr = computeEMA(macdSeries, 9);
  const macdLine = macdSeries.length > 0 ? macdSeries[macdSeries.length - 1] : null;
  const macdSignal = signalArr.length > 0 ? signalArr[signalArr.length - 1] : null;
  const macdHistogram =
    macdLine !== null && macdSignal !== null ? macdLine - macdSignal : null;

  const sma20 = computeSMA(prices, Math.min(20, n));
  const sma50 = computeSMA(prices, 50);

  let bollingerPosition: number | null = null;
  if (n >= 10) {
    const lookback = Math.min(20, n);
    const slice = prices.slice(-lookback);
    const mean = slice.reduce((a, b) => a + b, 0) / lookback;
    const variance = slice.reduce((a, b) => a + (b - mean) ** 2, 0) / lookback;
    const std = Math.sqrt(variance);
    const upper = mean + 2 * std;
    const lower = mean - 2 * std;
    if (upper > lower) {
      bollingerPosition = Number(((prices[n - 1] - lower) / (upper - lower)).toFixed(3));
    }
  }

  const returns: number[] = [];
  for (let i = 1; i < n; i++) {
    if (prices[i - 1] > 0 && prices[i] > 0) {
      returns.push(Math.log(prices[i] / prices[i - 1]));
    }
  }

  let dailyVolatility = 0.035;
  let annualizedVolatility = 0.65;
  let sharpeWindow = 0;
  if (returns.length >= 2) {
    const meanRet = returns.reduce((a, b) => a + b, 0) / returns.length;
    const varRet =
      returns.reduce((a, b) => a + (b - meanRet) ** 2, 0) / (returns.length - 1);
    dailyVolatility = Number(Math.sqrt(varRet).toFixed(5));
    annualizedVolatility = Number((dailyVolatility * Math.sqrt(365)).toFixed(4));
    sharpeWindow =
      dailyVolatility > 0 ? Number(((meanRet / dailyVolatility) * Math.sqrt(365)).toFixed(2)) : 0;
  }

  // 20-day Average Daily Dollar Volume (ADV) for Almgren-Chriss impact & max_adv_pct
  const advSlice = volumes.slice(-Math.min(20, volumes.length)).filter((v) => v > 0);
  const adv20Usd =
    advSlice.length > 0
      ? Math.round(advSlice.reduce((a, b) => a + b, 0) / advSlice.length)
      : 0;

  let peak = prices[0] ?? 0;
  let maxDrawdown = 0;
  for (const p of prices) {
    if (p > peak) peak = p;
    if (peak > 0) {
      const dd = (p - peak) / peak;
      if (dd < maxDrawdown) maxDrawdown = dd;
    }
  }

  const momentum7d =
    n >= 8 && prices[n - 8] > 0
      ? Number((((prices[n - 1] - prices[n - 8]) / prices[n - 8]) * 100).toFixed(2))
      : null;

  const momentum30d =
    n >= 31 && prices[n - 31] > 0
      ? Number((((prices[n - 1] - prices[n - 31]) / prices[n - 31]) * 100).toFixed(2))
      : null;

  let volumeZScore: number | null = null;
  if (volumes.length >= 10) {
    const slice = volumes.slice(-Math.min(20, volumes.length));
    const meanV = slice.reduce((a, b) => a + b, 0) / slice.length;
    const stdV = Math.sqrt(
      slice.reduce((a, b) => a + (b - meanV) ** 2, 0) / slice.length,
    );
    if (stdV > 0) {
      volumeZScore = Number(((volumes[volumes.length - 1] - meanV) / stdV).toFixed(2));
    }
  }

  let trendRegime: 'uptrend' | 'downtrend' | 'sideways' = 'sideways';
  if (ema12 !== null && ema26 !== null && sma20 !== null) {
    const latest = prices[n - 1];
    if (ema12 > ema26 && latest > sma20) trendRegime = 'uptrend';
    else if (ema12 < ema26 && latest < sma20) trendRegime = 'downtrend';
  }

  return {
    coinId,
    windowDays,
    dataPoints: n,
    rsi14,
    ema12,
    ema26,
    macdLine,
    macdSignal,
    macdHistogram,
    sma20,
    sma50,
    bollingerPosition,
    annualizedVolatility,
    dailyVolatility,
    adv20Usd,
    sharpeWindow,
    maxDrawdownWindow: Number(maxDrawdown.toFixed(4)),
    momentum7d,
    momentum30d,
    volumeZScore,
    trendRegime,
    priceHistory: points,
  };
}
