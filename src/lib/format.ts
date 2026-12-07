import type { SignalDirection } from '../types/hedgeFund.ts';

export function formatUsd(value: number | null | undefined, compact = false): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (compact) {
    if (abs >= 1e12) return `${value < 0 ? '-' : ''}$${(abs / 1e12).toFixed(2)}T`;
    if (abs >= 1e9) return `${value < 0 ? '-' : ''}$${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${value < 0 ? '-' : ''}$${(abs / 1e6).toFixed(2)}M`;
    if (abs >= 1e3) return `${value < 0 ? '-' : ''}$${(abs / 1e3).toFixed(1)}K`;
  }
  if (abs > 0 && abs < 0.01) {
    return `${value < 0 ? '-' : ''}$${abs.toFixed(6)}`;
  }
  if (abs > 0 && abs < 1) {
    return `${value < 0 ? '-' : ''}$${abs.toFixed(4)}`;
  }
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

export function formatCompactUsd(value: number | null | undefined): string {
  return formatUsd(value, true);
}

export function formatPrice(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs === 0) return '$0.00';
  if (abs < 0.0001) return `$${value.toFixed(7)}`;
  if (abs < 0.01) return `$${value.toFixed(6)}`;
  if (abs < 1) return `$${value.toFixed(4)}`;
  if (abs < 100) return `$${value.toFixed(2)}`;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

export function formatPct(value: number | null | undefined, digits = 2, showSign = true): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = showSign && value > 0 ? '+' : '';
  return `${sign}${value.toFixed(digits)}%`;
}

export function formatWeight(weight: number | null | undefined, digits = 1): string {
  if (weight === null || weight === undefined || !Number.isFinite(weight)) return '—';
  const pct = weight * 100;
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(digits)}%`;
}

export function formatConviction(conviction: number | null | undefined): string {
  if (conviction === null || conviction === undefined || !Number.isFinite(conviction)) return '—';
  const sign = conviction > 0 ? '+' : '';
  return `${sign}${conviction.toFixed(2)}`;
}

export function formatBps(bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return '—';
  return `${bps.toFixed(1)} bps`;
}

export function formatQty(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs >= 10_000) return value.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (abs >= 100) return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (abs >= 1) return value.toLocaleString('en-US', { maximumFractionDigits: 4 });
  return value.toLocaleString('en-US', { maximumFractionDigits: 6 });
}

export function shortHash(hash: string | null | undefined): string {
  if (!hash) return '—';
  if (hash === 'GENESIS') return 'GENESIS';
  if (hash.length <= 12) return hash;
  return `${hash.slice(0, 8)}…${hash.slice(-4)}`;
}

export function signalTextColor(signal: SignalDirection): string {
  if (signal === 'bullish') return 'text-emerald-400';
  if (signal === 'bearish') return 'text-rose-400';
  return 'text-slate-400';
}

export function convictionTextColor(conviction: number): string {
  if (conviction > 0.05) return 'text-emerald-400';
  if (conviction < -0.05) return 'text-rose-400';
  return 'text-slate-400';
}

export function formatModeLabel(mode: 'long_only' | 'long_short' | 'dollar_neutral'): string {
  if (mode === 'long_only') return 'Long Only';
  if (mode === 'dollar_neutral') return 'Dollar Neutral';
  return 'Long / Short';
}

export function formatRuleLabel(rule: string): string {
  const map: Record<string, string> = {
    max_position_pct: 'Position Cap',
    max_gross_exposure: 'Gross Exposure Cap',
    max_net_exposure: 'Net Exposure Band',
    max_adv_pct: 'ADV / DEX Liquidity Cap',
    max_category_pct: 'Category Cap',
    whale_concentration_cap: 'Whale / Authority Risk Cap',
    no_perp_short_blocked: 'Perp Shortability Gate',
    halve_drawdown_pct: 'Drawdown Halve (10%)',
    max_drawdown_pct: 'Drawdown Stop-Out (20%)',
  };
  return map[rule] ?? rule;
}
