import React, { useEffect, useState } from 'react';
import { History, Loader2, Play, Search, ShieldAlert, X } from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { DEFAULT_UNIVERSE_SOLANA_CORE, PRESET_UNIVERSES } from '../data/agents.ts';
import {
  formatPct,
  formatQty,
  formatRuleLabel,
  formatUsd,
} from '../lib/format.ts';
import { apiFetch } from '../lib/workspace.ts';
import type {
  AssetInput,
  BacktestResult,
  FundMandateSpec,
} from '../types/hedgeFund.ts';

interface ResearchRunSummary {
  id: string;
  createdAt: string;
  mandateName: string;
  tickers: string[];
  days: number;
  totalReturnPct: number;
  alphaPct: number;
  sharpeRatio: number;
}

interface BacktesterViewProps {
  mandates: FundMandateSpec[];
  defaultMandateSlug: string;
  defaultUniverse: AssetInput[];
  latestResult: BacktestResult | null;
  onResultReady: (res: BacktestResult) => void;
  onOpenScorecard: () => void;
}

export default function BacktesterView({
  mandates,
  defaultMandateSlug,
  defaultUniverse,
  latestResult,
  onResultReady,
  onOpenScorecard,
}: BacktesterViewProps) {
  const [mandateSlug, setMandateSlug] = useState(defaultMandateSlug || mandates[0]?.slug || '');
  const [universe, setUniverse] = useState<AssetInput[]>(
    defaultUniverse.length > 0 ? defaultUniverse : DEFAULT_UNIVERSE_SOLANA_CORE,
  );
  const [days, setDays] = useState<number>(90);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BacktestResult | null>(latestResult);

  // Saved research history
  const [savedRuns, setSavedRuns] = useState<ResearchRunSummary[]>([]);
  const [loadingRunId, setLoadingRunId] = useState<string | null>(null);

  // CoinGecko search for custom universe tokens
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<
    Array<{
      id: string;
      symbol: string;
      name: string;
      thumb: string;
      solanaMint?: string;
      poolAddress?: string;
      source?: 'coingecko' | 'solana_dex';
    }>
  >([]);
  const [searching, setSearching] = useState(false);

  const loadResearchList = async () => {
    try {
      const res = await apiFetch('/api/research');
      if (!res.ok) return;
      const data = (await res.json()) as { runs?: ResearchRunSummary[] };
      setSavedRuns(data.runs ?? []);
    } catch {
      // non-fatal
    }
  };

  useEffect(() => {
    void loadResearchList();
  }, []);

  useEffect(() => {
    if (latestResult && !result) {
      setResult(latestResult);
    }
  }, [latestResult, result]);

  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 2) {
      setSearchResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await apiFetch(`/api/markets/search?q=${encodeURIComponent(q)}`);
        if (res.ok) {
          const data = (await res.json()) as {
            coins: Array<{
              id: string;
              symbol: string;
              name: string;
              thumb: string;
              solanaMint?: string;
              poolAddress?: string;
              source?: 'coingecko' | 'solana_dex';
            }>;
          };
          setSearchResults(data.coins ?? []);
        }
      } catch {
        // ignore search failure
      } finally {
        setSearching(false);
      }
    }, 280);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const addToken = (token: AssetInput) => {
    if (universe.some((u) => u.id === token.id) || universe.length >= 12) return;
    setUniverse((prev) => [...prev, token]);
    setSearchQuery('');
    setSearchResults([]);
  };

  const removeToken = (coinId: string) => {
    if (universe.length <= 1) return;
    setUniverse((prev) => prev.filter((u) => u.id !== coinId));
  };

  const handleRunBacktest = async () => {
    setRunning(true);
    setError(null);
    try {
      const res = await apiFetch('/api/backtest/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mandateSlug,
          universe,
          days,
        }),
      });
      const data = (await res.json()) as BacktestResult & { error?: string };
      if (!res.ok || data.error) {
        throw new Error(data.error || 'Backtest failed');
      }
      setResult(data);
      onResultReady(data);
      void loadResearchList();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backtest execution failed');
    } finally {
      setRunning(false);
    }
  };

  const handleLoadSavedRun = async (id: string) => {
    setLoadingRunId(id);
    setError(null);
    try {
      const res = await apiFetch(`/api/research/${encodeURIComponent(id)}`);
      const data = (await res.json()) as { result?: BacktestResult; error?: string };
      if (!res.ok || !data.result) {
        throw new Error(data.error || 'Failed to load saved research run');
      }
      setResult(data.result);
      onResultReady(data.result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load research run');
    } finally {
      setLoadingRunId(null);
    }
  };

  return (
    <div className="mx-auto max-w-[1400px] px-6 py-7 space-y-6">
      {/* Configuration Header */}
      <section className="rounded-lg border border-slate-800 bg-[#0F1623] p-5 space-y-4">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
          <div>
            <h1 className="font-display text-xl font-semibold text-slate-100">
              Unified Multi-Pod Backtester
            </h1>
            <p className="mt-1 text-xs text-slate-400">
              Replays the exact v2 Strategy Pod blends, Master Risk clamps, Almgren-Chriss
              execution costs, and Scorecard t-stat allocator over CoinGecko daily bars
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Mandate to backtest"
              value={mandateSlug}
              onChange={(e) => setMandateSlug(e.target.value)}
              disabled={running}
              className="rounded-md border border-slate-700 bg-[#090D16] px-3 py-2 text-xs text-slate-100 focus:border-teal-500 focus:outline-none"
            >
              {mandates.map((m) => (
                <option key={m.slug} value={m.slug}>
                  {m.name} ({m.rebalance} · {m.strategies.length} pods)
                </option>
              ))}
            </select>

            <select
              aria-label="Backtest window"
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              disabled={running}
              className="rounded-md border border-slate-700 bg-[#090D16] px-3 py-2 text-xs text-slate-100 focus:border-teal-500 focus:outline-none"
            >
              <option value={30}>30 Days</option>
              <option value={90}>90 Days</option>
              <option value={180}>180 Days</option>
            </select>

            <button
              type="button"
              onClick={() => void handleRunBacktest()}
              disabled={running || universe.length === 0}
              className="inline-flex items-center gap-1.5 rounded-md bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-teal-400 disabled:opacity-45 whitespace-nowrap"
            >
              {running ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Simulating...
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5" /> Run Backtest
                </>
              )}
            </button>
          </div>
        </div>

        {/* Universe Editor + Presets */}
        <div className="flex flex-col gap-3 border-t border-slate-800 pt-4 md:flex-row md:items-center md:justify-between">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-400">Universe ({universe.length}/12):</span>
            {universe.map((asset) => (
              <span
                key={asset.id}
                className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-[#090D16] px-2 py-0.5 font-mono text-slate-200"
              >
                {asset.symbol}
                {universe.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeToken(asset.id)}
                    className="text-slate-500 hover:text-rose-400"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </span>
            ))}
            <span className="text-slate-600">·</span>
            {PRESET_UNIVERSES.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => setUniverse(preset.assets)}
                className="text-[11px] text-slate-400 hover:text-teal-300"
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="relative w-full md:w-64">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search CoinGecko or Solana DEX..."
              className="w-full rounded-md border border-slate-700 bg-[#090D16] py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-teal-500 focus:outline-none"
            />
            {searching && (
              <Loader2 className="absolute right-2.5 top-2.5 h-3.5 w-3.5 animate-spin text-teal-400" />
            )}
            {searchResults.length > 0 && (
              <div className="absolute right-0 z-20 mt-1 w-72 rounded-md border border-slate-700 bg-[#0F1623] shadow-xl">
                {searchResults.slice(0, 8).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() =>
                      addToken({
                        id: c.id,
                        symbol: c.symbol,
                        name: c.name,
                        image: c.thumb || undefined,
                        solanaMint: c.solanaMint,
                        poolAddress: c.poolAddress,
                      })
                    }
                    className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-slate-800"
                  >
                    <span className="font-mono font-semibold text-slate-100 shrink-0">
                      {c.symbol}
                    </span>
                    <span className="truncate text-slate-400 flex-1">{c.name}</span>
                    {c.source === 'solana_dex' && (
                      <span className="font-mono text-[10px] text-teal-300 shrink-0">SPL</span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Saved Research Switcher */}
        {savedRuns.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-800 pt-3 text-xs">
            <span className="inline-flex items-center gap-1 text-slate-400">
              <History className="h-3.5 w-3.5" /> Saved Research:
            </span>
            {savedRuns.slice(0, 5).map((run) => (
              <button
                key={run.id}
                type="button"
                onClick={() => void handleLoadSavedRun(run.id)}
                disabled={loadingRunId === run.id}
                className={`rounded border px-2 py-1 font-mono text-[11px] transition-colors ${
                  result?.id === run.id
                    ? 'border-teal-500/70 text-teal-300'
                    : 'border-slate-800 bg-[#090D16] text-slate-400 hover:border-slate-600 hover:text-slate-200'
                }`}
              >
                {run.mandateName} · {run.days}d ({formatPct(run.totalReturnPct, 1)})
              </button>
            ))}
          </div>
        )}
      </section>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/25 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {!result ? (
        <div className="rounded-lg border border-slate-800 bg-[#0F1623] p-14 text-center text-xs text-slate-400">
          Select a saved Schema v2 Mandate and universe above, then run{' '}
          <span className="text-slate-200">Run Backtest</span> to replay historical CoinGecko bars
          through the full multi-pod & Master Risk engine.
        </div>
      ) : (
        <>
          {/* 4-Column KPI Strip */}
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-lg border border-slate-800 bg-[#0F1623] p-4">
              <div className="text-xs text-slate-400">Final Equity & Total Return</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-100">
                {formatUsd(result.summary.finalValue)}
              </div>
              <div
                className={`mt-1.5 font-mono text-xs tabular-nums ${
                  result.summary.totalReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {formatPct(result.summary.totalReturnPct)} vs{' '}
                {formatUsd(result.summary.initialCapital, true)} start
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#0F1623] p-4">
              <div className="text-xs text-slate-400">
                Alpha vs {result.summary.benchmark.toUpperCase()}
              </div>
              <div
                className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
                  result.summary.alphaPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {formatPct(result.summary.alphaPct)}
              </div>
              <div className="mt-1.5 font-mono text-xs tabular-nums text-slate-400">
                Benchmark {formatPct(result.summary.benchmarkReturnPct)} · {result.summary.rebalance}{' '}
                rebalance
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#0F1623] p-4">
              <div className="text-xs text-slate-400">Sharpe / Sortino / Win Rate</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-100">
                {result.summary.sharpeRatio.toFixed(2)}
                <span className="ml-2 text-sm font-normal text-slate-400">
                  / {result.summary.sortinoRatio.toFixed(2)}
                </span>
              </div>
              <div className="mt-1.5 font-mono text-xs tabular-nums text-slate-400">
                Win Rate {result.summary.winRatePct.toFixed(1)}% · {result.summary.totalTrades} fills
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#0F1623] p-4">
              <div className="text-xs text-slate-400">Max Drawdown & Execution Costs</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-rose-400">
                -{result.summary.maxDrawdownPct.toFixed(2)}%
              </div>
              <div className="mt-1.5 font-mono text-xs tabular-nums text-slate-400">
                Costs {formatUsd(result.summary.totalCostsUsd)} · {result.summary.totalClamps} clamps
              </div>
            </div>
          </section>

          {/* Charts: Equity Curve vs Benchmark & Drawdown */}
          <section className="grid grid-cols-1 gap-5 xl:grid-cols-12">
            <div className="rounded-lg border border-slate-800 bg-[#0F1623] p-5 xl:col-span-8">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-slate-100">
                  Portfolio Equity vs {result.summary.benchmark.toUpperCase()} Buy & Hold
                </h2>
                <button
                  type="button"
                  onClick={onOpenScorecard}
                  className="text-xs text-teal-400 hover:text-teal-300"
                >
                  Inspect Backtest Scorecard →
                </button>
              </div>
              <div className="h-72 w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%" minWidth={0} debounce={60}>
                  <LineChart data={result.equityCurve}>
                    <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" vertical={false} />
                    <XAxis
                      dataKey="date"
                      tick={{ fill: '#94A3B8', fontSize: 10 }}
                      tickFormatter={(v) => String(v).slice(5)}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      domain={['auto', 'auto']}
                      tick={{ fill: '#94A3B8', fontSize: 10 }}
                      tickFormatter={(v) => `$${(Number(v) / 1000).toFixed(0)}k`}
                      axisLine={false}
                      tickLine={false}
                      width={52}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#090D16',
                        borderColor: '#1E293B',
                        fontSize: 12,
                      }}
                      formatter={(val, name) => [
                        formatUsd(Number(val)),
                        name === 'portfolioValue' ? 'LongTail Fund' : 'Benchmark',
                      ]}
                    />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Line
                      type="monotone"
                      dataKey="portfolioValue"
                      name="LongTail Fund"
                      stroke="#14B8A6"
                      strokeWidth={2}
                      dot={false}
                    />
                    <Line
                      type="monotone"
                      dataKey="benchmarkValue"
                      name={`${result.summary.benchmark.toUpperCase()} Benchmark`}
                      stroke="#64748B"
                      strokeWidth={1.5}
                      strokeDasharray="4 4"
                      dot={false}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="min-w-0 rounded-lg border border-slate-800 bg-[#0F1623] p-5 xl:col-span-4">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-slate-100">
                  Drawdown Profile (%)
                </h2>
                <span className="font-mono text-[11px] text-slate-400">
                  Halved {result.summary.drawdownHalveSessions}x · Stop{' '}
                  {result.summary.drawdownStopTriggered ? 'TRIGGERED' : 'No'}
                </span>
              </div>
              <div className="h-72 w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%" minWidth={0} debounce={60}>
                  <AreaChart data={result.equityCurve}>
                    <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" vertical={false} />
                    <XAxis
                      dataKey="date"
                      tick={{ fill: '#94A3B8', fontSize: 10 }}
                      tickFormatter={(v) => String(v).slice(5)}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      tick={{ fill: '#94A3B8', fontSize: 10 }}
                      tickFormatter={(v) => `-${Number(v).toFixed(0)}%`}
                      axisLine={false}
                      tickLine={false}
                      width={42}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#090D16',
                        borderColor: '#1E293B',
                        fontSize: 12,
                      }}
                      formatter={(val) => [`-${Number(val).toFixed(2)}%`, 'Drawdown']}
                    />
                    <Area
                      type="monotone"
                      dataKey="drawdownPct"
                      stroke="#F43F5E"
                      fill="#F43F5E"
                      fillOpacity={0.18}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
          </section>

          {/* CIO Post-Mortem & Risk Clamps */}
          <section className="grid grid-cols-1 gap-5 xl:grid-cols-12">
            <div className="rounded-lg border border-slate-800 bg-[#0F1623] p-5 xl:col-span-7 space-y-2">
              <h2 className="font-display text-sm font-semibold text-slate-100">
                CIO Post-Mortem Debrief
              </h2>
              <p className="whitespace-pre-line text-xs leading-relaxed text-slate-300">
                {result.aiPostMortem}
              </p>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#0F1623] p-5 xl:col-span-5 space-y-2.5">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-amber-300" />
                <h2 className="font-display text-sm font-semibold text-slate-100">
                  Master Risk Clamp Log ({result.clamps.length})
                </h2>
              </div>
              {result.clamps.length === 0 ? (
                <div className="text-xs text-slate-500">
                  No risk clamps were breached during this historical replay.
                </div>
              ) : (
                <div className="max-h-52 space-y-1.5 overflow-y-auto pr-1 text-xs">
                  {result.clamps.slice(0, 25).map((c, idx) => (
                    <div
                      key={`${c.date}-${c.rule}-${idx}`}
                      className="rounded border border-slate-800 bg-[#090D16] px-2.5 py-1.5"
                    >
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span className="text-amber-300">
                          {c.date} · {formatRuleLabel(c.rule)}
                          {c.ticker ? ` (${c.ticker})` : ''}
                        </span>
                        <span className="text-slate-400">
                          {(c.beforeValue * 100).toFixed(1)}% → {(c.afterValue * 100).toFixed(1)}%
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-400">{c.reason}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* Trade Ledger */}
          <section className="rounded-lg border border-slate-800 bg-[#0F1623] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold text-slate-100">
                Simulated Execution Ledger ({result.trades.length} fills)
              </h2>
              <span className="font-mono text-[11px] text-slate-400">
                Includes spread, fees, and Almgren-Chriss impact
              </span>
            </div>

            <div className="max-h-96 overflow-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-[#0F1623]">
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="py-2 pr-3 font-medium">Date</th>
                    <th className="py-2 px-2 font-medium">Ticker</th>
                    <th className="py-2 px-2 font-medium">Side</th>
                    <th className="py-2 px-2 text-right font-medium">Qty</th>
                    <th className="py-2 px-2 text-right font-medium">Mark → Fill</th>
                    <th className="py-2 px-2 text-right font-medium">Notional</th>
                    <th className="py-2 px-2 text-right font-medium">Cost</th>
                    <th className="py-2 px-2 text-right font-medium">Target Wt</th>
                    <th className="py-2 pl-2 font-medium">Rationale</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {result.trades.map((tr, idx) => (
                    <tr key={`${tr.date}-${tr.coinId}-${idx}`} className="hover:bg-slate-800/25">
                      <td className="py-2 pr-3 font-mono text-slate-400 whitespace-nowrap">
                        {tr.date}
                      </td>
                      <td className="py-2 px-2 font-mono font-semibold text-slate-100 whitespace-nowrap">
                        {tr.ticker}
                      </td>
                      <td
                        className={`py-2 px-2 font-mono uppercase whitespace-nowrap ${
                          tr.side === 'buy' ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {tr.side}
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-200 whitespace-nowrap">
                        {formatQty(tr.quantity)}
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                        {formatUsd(tr.markPrice)} → {formatUsd(tr.fillPrice)}
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-200 whitespace-nowrap">
                        {formatUsd(tr.valueUsd)}
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                        {formatUsd(tr.costUsd)}
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums text-teal-300 whitespace-nowrap">
                        {formatPct(tr.targetWeightPct, 1)}
                      </td>
                      <td className="py-2 pl-2 text-slate-400 max-w-[260px] truncate">
                        {tr.rationale}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
