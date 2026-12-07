import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Loader2,
  PauseCircle,
  Play,
  PlayCircle,
  Plus,
  Radio,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AGENT_CATALOG } from '../data/agents.ts';
import type { TickDirection } from '../hooks/useLiveQuotes.ts';
import { formatCompactUsd, formatPct, formatPrice, formatUsd } from '../lib/format.ts';
import type {
  AgentId,
  AssetInput,
  AutonomyCadence,
  AutonomyMode,
  FundAutonomyConfig,
  FundMandateSpec,
  LiveQuoteTick,
  QuoteFeedSource,
  ReplayedFundState,
  SessionRecord,
} from '../types/hedgeFund.ts';
import ErrorBoundary from './ErrorBoundary.tsx';
import InfoTip from './InfoTip.tsx';
import LaunchFundWizard from './LaunchFundWizard.tsx';

export interface FundSummaryItem {
  fundId: string;
  name: string;
  mandateSlug: string;
  mandateName: string;
  rebalance: string;
  universe: AssetInput[];
  nav: number;
  initialCapital: number;
  cumulativeReturnPct: number;
  drawdownPct: number;
  halted: boolean;
  chainVerified: boolean;
  sessionCount: number;
  hasPendingDecision: boolean;
  autonomy?: FundAutonomyConfig;
}

interface PaperDeskViewProps {
  funds: FundSummaryItem[];
  activeFund: ReplayedFundState | null;
  loadingFund: boolean;
  mandates: FundMandateSpec[];
  windowDays: number;
  onChangeWindowDays: (days: number) => void;
  assessing: boolean;
  assessStatus: string;
  activeAgentIds: AgentId[];
  completedAgentIds: AgentId[];
  assessError: string | null;
  liveQuotes: Record<string, LiveQuoteTick>;
  tickDirections: Record<string, TickDirection>;
  feedSource: QuoteFeedSource;
  wsConnected: boolean;
  countdownLabel: string | null;
  scheduleOverdue: boolean;
  onSelectFund: (fundId: string) => void;
  onAssessSession: () => void;
  onApproveDecision: () => Promise<void>;
  onDiscardDecision: () => Promise<void>;
  onToggleHalt: (halted: boolean, reason?: string) => Promise<void>;
  onUpdateAutonomy: (patch: Partial<FundAutonomyConfig>) => Promise<void>;
  onDeployFund: (payload: {
    name: string;
    mandate: FundMandateSpec;
    universe: AssetInput[];
    autonomy: Partial<FundAutonomyConfig>;
  }) => Promise<void>;
  onRemoveUniverseToken: (coinId: string) => Promise<void>;
  onNavigateTab: (tab: 'desk' | 'mandates' | 'scorecard' | 'backtester' | 'markets') => void;
}

const CADENCE_CHOICES: Array<{ id: AutonomyCadence; label: string }> = [
  { id: 'off', label: 'Off' },
  { id: '2m', label: '2m Demo' },
  { id: '15m', label: '15m' },
  { id: '1h', label: '1h' },
  { id: '6h', label: '6h' },
  { id: '24h', label: '24h' },
];

export default function PaperDeskView(props: PaperDeskViewProps) {
  const {
    funds,
    activeFund,
    loadingFund,
    mandates,
    windowDays,
    onChangeWindowDays,
    assessing,
    assessStatus,
    activeAgentIds,
    completedAgentIds,
    assessError,
    liveQuotes,
    tickDirections,
    feedSource,
    wsConnected,
    countdownLabel,
    scheduleOverdue,
    onSelectFund,
    onAssessSession,
    onApproveDecision,
    onDiscardDecision,
    onToggleHalt,
    onUpdateAutonomy,
    onDeployFund,
    onRemoveUniverseToken,
    onNavigateTab,
  } = props;

  const [wizardOpen, setWizardOpen] = useState(false);
  const [approving, setApproving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showBoundsEditor, setShowBoundsEditor] = useState(false);
  const [showQuantDeepDive, setShowQuantDeepDive] = useState(false);
  const [selectedHoldingId, setSelectedHoldingId] = useState<string | null>(null);
  const [selectedSession, setSelectedSession] = useState<SessionRecord | null>(null);

  const agentNameMap = useMemo(() => {
    const m: Record<string, string> = {};
    for (const a of AGENT_CATALOG) m[a.id] = a.shortName;
    return m;
  }, []);

  const holdingsRows = useMemo(() => {
    if (!activeFund) return [];
    const nav = activeFund.nav || 1;
    const seen = new Set<string>();
    const rows: Array<{
      coinId: string;
      symbol: string;
      name: string;
      qty: number;
      avgPrice: number;
      markPrice: number;
      marketValue: number;
      weightPct: number;
      unrealizedPnl: number;
      unrealizedPct: number;
      change24hPct: number | null;
      tickDir: TickDirection;
      inUniverse: boolean;
      solanaMint?: string;
    }> = [];

    for (const asset of activeFund.manifest.universe) {
      seen.add(asset.id);
      const pos = activeFund.positions[asset.id];
      const liveQ = liveQuotes[asset.id];
      const mark = liveQ?.priceUsd ?? activeFund.latestMarks[asset.id] ?? pos?.avgPrice ?? 0;
      const qty = pos?.qty ?? 0;
      const avg = pos?.avgPrice ?? 0;
      const mv = qty * mark;
      const unrealized = Math.abs(qty) > 1e-8 && avg > 0 ? qty * (mark - avg) : 0;
      const costBasis = Math.abs(qty * avg);
      rows.push({
        coinId: asset.id,
        symbol: asset.symbol,
        name: asset.name,
        qty,
        avgPrice: avg,
        markPrice: mark,
        marketValue: mv,
        weightPct: nav > 0 ? (mv / nav) * 100 : 0,
        unrealizedPnl: unrealized,
        unrealizedPct: costBasis > 0 ? (unrealized / costBasis) * 100 : 0,
        change24hPct: liveQ?.change24hPct ?? null,
        tickDir: tickDirections[asset.id] ?? 'flat',
        inUniverse: true,
        solanaMint: asset.solanaMint,
      });
    }

    for (const pos of Object.values(activeFund.positions)) {
      if (seen.has(pos.coinId) || Math.abs(pos.qty) <= 1e-8) continue;
      const liveQ = liveQuotes[pos.coinId];
      const mark = liveQ?.priceUsd ?? activeFund.latestMarks[pos.coinId] ?? pos.avgPrice;
      const mv = pos.qty * mark;
      const unrealized = pos.qty * (mark - pos.avgPrice);
      const costBasis = Math.abs(pos.qty * pos.avgPrice);
      rows.push({
        coinId: pos.coinId,
        symbol: pos.ticker,
        name: pos.name,
        qty: pos.qty,
        avgPrice: pos.avgPrice,
        markPrice: mark,
        marketValue: mv,
        weightPct: nav > 0 ? (mv / nav) * 100 : 0,
        unrealizedPnl: unrealized,
        unrealizedPct: costBasis > 0 ? (unrealized / costBasis) * 100 : 0,
        change24hPct: liveQ?.change24hPct ?? null,
        tickDir: tickDirections[pos.coinId] ?? 'flat',
        inUniverse: false,
      });
    }

    return rows.sort((a, b) => Math.abs(b.marketValue) - Math.abs(a.marketValue));
  }, [activeFund, liveQuotes, tickDirections]);

  const selectedHolding = useMemo(
    () => holdingsRows.find((r) => r.coinId === selectedHoldingId) ?? null,
    [holdingsRows, selectedHoldingId],
  );

  const handleApproveClick = async () => {
    setApproving(true);
    setActionError(null);
    try {
      await onApproveDecision();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Approval failed');
    } finally {
      setApproving(false);
    }
  };

  const handleDiscardClick = async () => {
    setActionError(null);
    try {
      await onDiscardDecision();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Discard failed');
    }
  };

  const handleModeChange = async (mode: AutonomyMode) => {
    setActionError(null);
    try {
      const patch: Partial<FundAutonomyConfig> = { mode };
      if (mode === 'bounded_autopilot' && activeFund?.autonomy.cadence === 'off') {
        patch.cadence = '15m';
      }
      await onUpdateAutonomy(patch);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update autonomy mode');
    }
  };

  const handleCadenceChange = async (cadence: AutonomyCadence) => {
    setActionError(null);
    try {
      await onUpdateAutonomy({ cadence });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update schedule');
    }
  };

  const investedUsd = activeFund ? Math.max(0, activeFund.nav - activeFund.cash) : 0;
  const feedLabel =
    !wsConnected
      ? 'Reconnecting quotes...'
      : feedSource === 'coingecko_ws'
        ? 'CoinGecko WS Live'
        : feedSource === 'coingecko_rest'
          ? 'CoinGecko Live Feed'
          : 'Connecting quotes...';

  return (
    <div className="mx-auto max-w-[1440px] px-4 pt-4 pb-24 md:px-6 md:py-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left Rail on Desktop / Compact Horizontal Fund Switcher on Mobile */}
        <aside className="lg:col-span-3">
          <div className="flex items-center justify-between gap-2 pb-2.5">
            <h2 className="font-display text-xs font-semibold text-slate-400">Your Funds</h2>
            <button
              type="button"
              onClick={() => setWizardOpen(true)}
              className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-800 bg-[#0F1623] px-3 text-xs font-medium text-teal-300 transition-colors hover:border-teal-500/50 hover:bg-slate-900 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" /> New Fund
            </button>
          </div>

          <div className="flex gap-2.5 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0">
            {funds.map((f) => {
              const selected = activeFund?.manifest.fundId === f.fundId;
              const isAuto = f.autonomy?.mode === 'bounded_autopilot' && f.autonomy.cadence !== 'off';
              return (
                <button
                  key={f.fundId}
                  type="button"
                  onClick={() => onSelectFund(f.fundId)}
                  className={`min-w-[220px] shrink-0 rounded-xl border p-3.5 text-left transition-colors lg:min-w-0 lg:w-full ${
                    selected
                      ? 'border-teal-500/60 bg-[#0F1623]'
                      : 'border-slate-800/80 bg-[#0F1623]/55 hover:border-slate-700 hover:bg-[#0F1623]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-display text-sm font-semibold text-slate-100">
                        {f.name}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-400">
                        <span>{f.universe.length} tokens</span>
                        <span aria-hidden="true">·</span>
                        <span>{isAuto ? `Autopilot ${f.autonomy?.cadence}` : 'Copilot'}</span>
                      </div>
                    </div>
                    {f.halted && (
                      <span className="shrink-0 font-mono text-[10px] font-semibold text-rose-400">
                        HALTED
                      </span>
                    )}
                    {!f.halted && f.hasPendingDecision && (
                      <span className="shrink-0 font-mono text-[10px] font-semibold text-amber-400">
                        REVIEW
                      </span>
                    )}
                  </div>
                  <div className="mt-3 flex items-baseline justify-between gap-2">
                    <span className="font-mono text-sm font-semibold text-slate-100 tabular-nums">
                      {formatUsd(f.nav)}
                    </span>
                    <span
                      className={`font-mono text-xs font-medium tabular-nums ${
                        f.cumulativeReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {formatPct(f.cumulativeReturnPct)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Main Workspace Canvas */}
        <section className="space-y-5 lg:col-span-9">
          {loadingFund && !activeFund ? (
            <div className="space-y-4">
              <div className="h-44 animate-pulse rounded-2xl border border-slate-800 bg-[#0F1623]" />
              <div className="h-64 animate-pulse rounded-2xl border border-slate-800 bg-[#0F1623]" />
            </div>
          ) : !activeFund ? (
            <div className="rounded-2xl border border-slate-800 bg-[#0F1623] p-8 text-center">
              <h2 className="font-display text-lg font-semibold text-slate-100">
                Launch Your First AI Solana Fund
              </h2>
              <p className="mx-auto mt-1.5 max-w-md text-xs text-slate-400">
                Pick a strategy, add up to 12 Solana core or DEX tokens, and stream live CoinGecko Pro WebSocket prices immediately.
              </p>
              <button
                type="button"
                onClick={() => setWizardOpen(true)}
                className="mt-5 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-teal-500 px-5 text-xs font-semibold text-slate-950 hover:bg-teal-400"
              >
                <Plus className="h-4 w-4" /> Launch Paper Fund
              </button>
            </div>
          ) : (
            <>
              {/* Hero Portfolio Value & Live WebSocket Feed Card */}
              <div className="rounded-2xl border border-slate-800 bg-[#0F1623] p-5">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                      <span>{activeFund.manifest.mandate.name}</span>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-slate-300">
                        <Radio
                          className={`h-3 w-3 ${
                            wsConnected ? 'text-teal-400' : 'text-amber-400'
                          }`}
                        />
                        {feedLabel}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1">
                        {activeFund.chainVerified ? (
                          <span className="text-emerald-400">SHA-256 Verified</span>
                        ) : (
                          <span className="text-rose-400">Chain Mismatch</span>
                        )}
                        <InfoTip text="Every executed rebalance is cryptographically linked to the previous session hash so the paper performance record cannot be altered retroactively." />
                      </span>
                    </div>

                    <h1 className="mt-1.5 font-display text-xl font-bold tracking-tight text-slate-100 sm:text-2xl">
                      {activeFund.manifest.name}
                    </h1>

                    <div className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1">
                      <span className="font-mono text-3xl font-bold tracking-tight text-white tabular-nums sm:text-4xl">
                        {formatUsd(activeFund.nav)}
                      </span>
                      <span
                        className={`font-mono text-sm font-semibold tabular-nums ${
                          activeFund.cumulativeReturnPct >= 0
                            ? 'text-emerald-400'
                            : 'text-rose-400'
                        }`}
                      >
                        {formatPct(activeFund.cumulativeReturnPct)} all-time
                      </span>
                    </div>
                  </div>

                  {/* Quick Primary Actions */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <select
                      aria-label="Lookback window"
                      value={windowDays}
                      onChange={(e) => onChangeWindowDays(Number(e.target.value))}
                      className="min-h-[44px] rounded-xl border border-slate-800 bg-[#090D16] px-3 font-mono text-xs text-slate-300 focus:border-teal-500 focus:outline-none"
                    >
                      <option value={30}>30d window</option>
                      <option value={90}>90d window</option>
                      <option value={180}>180d window</option>
                    </select>

                    <button
                      type="button"
                      onClick={() =>
                        void onToggleHalt(
                          !activeFund.control.halted,
                          activeFund.control.halted ? undefined : 'Paused from Paper Desk',
                        )
                      }
                      className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border px-3.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        activeFund.control.halted
                          ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                          : 'border-slate-800 bg-[#090D16] text-slate-300 hover:border-rose-500/40 hover:text-rose-300'
                      }`}
                    >
                      {activeFund.control.halted ? (
                        <>
                          <PlayCircle className="h-4 w-4" /> Resume
                        </>
                      ) : (
                        <>
                          <PauseCircle className="h-4 w-4" /> Kill Switch
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={onAssessSession}
                      disabled={assessing || activeFund.control.halted}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-teal-500 px-4 text-xs font-semibold text-slate-950 transition-colors hover:bg-teal-400 disabled:opacity-45 whitespace-nowrap shrink-0"
                    >
                      {assessing ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" /> Running...
                        </>
                      ) : (
                        <>
                          <Play className="h-3.5 w-3.5" /> Run Session
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* 4-Column Flat KPI Strip */}
                <div className="mt-5 grid grid-cols-2 gap-4 border-t border-slate-800/80 pt-4 sm:grid-cols-4">
                  <div>
                    <div className="text-[11px] text-slate-400">Cash Available</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold text-slate-100 tabular-nums">
                      {formatUsd(activeFund.cash)}
                    </div>
                    <div className="text-[11px] text-slate-500 tabular-nums">
                      Invested {formatCompactUsd(investedUsd)}
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center gap-1 text-[11px] text-slate-400">
                      <InfoTip
                        label="Drawdown"
                        text={`Loss from peak NAV. Hits 0.5x size at ${(activeFund.manifest.mandate.risk.halveDrawdownPct * 100).toFixed(0)}% and auto-halts to cash at ${(activeFund.manifest.mandate.risk.maxDrawdownPct * 100).toFixed(0)}%.`}
                      />
                    </div>
                    <div
                      className={`mt-0.5 font-mono text-sm font-semibold tabular-nums ${
                        activeFund.drawdownPct >= activeFund.manifest.mandate.risk.halveDrawdownPct
                          ? 'text-amber-400'
                          : 'text-slate-100'
                      }`}
                    >
                      -{(activeFund.drawdownPct * 100).toFixed(2)}%
                    </div>
                    <div className="text-[11px] text-slate-500 tabular-nums">
                      Peak {formatCompactUsd(activeFund.peakNav)}
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center gap-1 text-[11px] text-slate-400">
                      <InfoTip
                        label="Exposure (G / N)"
                        text="Gross exposure is total long + short size as % of NAV. Net exposure is long minus short market direction."
                      />
                    </div>
                    <div className="mt-0.5 font-mono text-sm font-semibold text-slate-100 tabular-nums">
                      {(activeFund.grossExposure * 100).toFixed(0)}% /{' '}
                      {(activeFund.netExposure * 100).toFixed(0)}%
                    </div>
                    <div className="text-[11px] text-slate-500 tabular-nums">
                      Cap {(activeFund.manifest.mandate.risk.maxGrossExposure * 100).toFixed(0)}% gross
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center gap-1 text-[11px] text-slate-400">
                      <InfoTip
                        label="Sessions & Costs"
                        text="Total committed rebalances and cumulative Almgren-Chriss spread + fee + market impact costs paid."
                      />
                    </div>
                    <div className="mt-0.5 font-mono text-sm font-semibold text-slate-100 tabular-nums">
                      {activeFund.sessionCount} cycles
                    </div>
                    <div className="text-[11px] text-slate-500 tabular-nums">
                      {formatUsd(activeFund.totalCostsPaidUsd)} friction
                    </div>
                  </div>
                </div>
              </div>

              {/* Halted Warning Banner */}
              {activeFund.control.halted && (
                <div className="flex flex-col gap-3 rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-start gap-2.5">
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                    <div>
                      <div className="text-xs font-semibold text-rose-200">
                        Kill Switch Active — Trading & Autopilot Halted
                      </div>
                      <div className="mt-0.5 text-xs text-rose-300/80">
                        {activeFund.control.haltReason ?? 'Manual halt activated.'}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void onToggleHalt(false)}
                    className="min-h-[40px] shrink-0 rounded-lg border border-rose-400/40 bg-rose-500/20 px-3.5 text-xs font-semibold text-rose-100 hover:bg-rose-500/30"
                  >
                    Resume Fund
                  </button>
                </div>
              )}

              {/* Autonomy & Scheduler Control Bar */}
              <div className="rounded-2xl border border-slate-800 bg-[#0F1623] p-4">
                <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="flex rounded-xl border border-slate-800 bg-[#090D16] p-1">
                      <button
                        type="button"
                        onClick={() => void handleModeChange('copilot')}
                        className={`min-h-[36px] rounded-lg px-3 text-xs font-medium transition-colors whitespace-nowrap ${
                          activeFund.autonomy.mode === 'copilot'
                            ? 'bg-slate-800 text-slate-100'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        Copilot
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleModeChange('bounded_autopilot')}
                        className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors whitespace-nowrap ${
                          activeFund.autonomy.mode === 'bounded_autopilot'
                            ? 'bg-teal-500/15 text-teal-300'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <Bot className="h-3.5 w-3.5" />
                        Bounded Autopilot
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-1">
                      {CADENCE_CHOICES.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => void handleCadenceChange(c.id)}
                          className={`min-h-[36px] rounded-lg px-2.5 font-mono text-[11px] font-medium transition-colors whitespace-nowrap ${
                            activeFund.autonomy.cadence === c.id
                              ? 'bg-slate-800 text-teal-300'
                              : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
                          }`}
                        >
                          {c.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    {countdownLabel && activeFund.autonomy.cadence !== 'off' && !activeFund.control.halted && (
                      <div className="inline-flex items-center gap-1.5 font-mono text-xs text-slate-300 tabular-nums">
                        <Clock className="h-3.5 w-3.5 text-teal-400" />
                        <span>Next: {countdownLabel}</span>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() => setShowBoundsEditor((v) => !v)}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-800 bg-[#090D16] px-3 text-xs font-medium text-slate-300 hover:border-slate-700 hover:text-white whitespace-nowrap"
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                      Guardrails
                      {showBoundsEditor ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                {/* Overdue Catch-Up Prompt */}
                {scheduleOverdue && !assessing && !activeFund.control.halted && !activeFund.pendingDecision && (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3 text-xs">
                    <span className="text-amber-300">
                      A scheduled session is due now.
                    </span>
                    <button
                      type="button"
                      onClick={onAssessSession}
                      className="rounded-lg bg-teal-500/15 px-3 py-1.5 text-xs font-semibold text-teal-300 hover:bg-teal-500/25"
                    >
                      Run Scheduled Catch-Up
                    </button>
                  </div>
                )}

                {/* Expandable Bounded Autopilot Guardrails Editor */}
                {showBoundsEditor && (
                  <div className="mt-4 grid grid-cols-1 gap-4 border-t border-slate-800/80 pt-4 sm:grid-cols-3">
                    <div>
                      <div className="flex justify-between text-xs text-slate-400">
                        <InfoTip
                          label="Max Turnover"
                          text="Maximum % of NAV allowed to trade automatically in one autopilot cycle before requiring human review."
                        />
                        <span className="font-mono text-slate-200 tabular-nums">
                          {activeFund.autonomy.maxTurnoverPct}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={10}
                        max={80}
                        step={5}
                        value={activeFund.autonomy.maxTurnoverPct}
                        onChange={(e) =>
                          void onUpdateAutonomy({ maxTurnoverPct: Number(e.target.value) })
                        }
                        className="mt-2 w-full accent-teal-400"
                      />
                    </div>

                    <div>
                      <div className="flex justify-between text-xs text-slate-400">
                        <InfoTip
                          label="Max Single Order"
                          text="Maximum % of NAV allowed on any single asset trade during autonomous execution."
                        />
                        <span className="font-mono text-slate-200 tabular-nums">
                          {activeFund.autonomy.maxSingleOrderPct}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={5}
                        max={50}
                        step={5}
                        value={activeFund.autonomy.maxSingleOrderPct}
                        onChange={(e) =>
                          void onUpdateAutonomy({ maxSingleOrderPct: Number(e.target.value) })
                        }
                        className="mt-2 w-full accent-teal-400"
                      />
                    </div>

                    <div className="flex items-center">
                      <label className="flex cursor-pointer items-start gap-2.5 text-xs text-slate-300">
                        <input
                          type="checkbox"
                          checked={activeFund.autonomy.pauseOnRiskClamp}
                          onChange={(e) =>
                            void onUpdateAutonomy({ pauseOnRiskClamp: e.target.checked })
                          }
                          className="mt-0.5 h-4 w-4 rounded border-slate-700 accent-teal-400"
                        />
                        <span>
                          Downgrade to manual approval if Master Risk clamps fire (whale cap, drawdown tier, or shortability block)
                        </span>
                      </label>
                    </div>
                  </div>
                )}
              </div>

              {/* Live Assessment Progress Stream */}
              {(assessing || assessError || actionError) && (
                <div className="rounded-2xl border border-slate-800 bg-[#0F1623] p-4">
                  {assessing && (
                    <div className="space-y-2.5">
                      <div className="flex items-center gap-2 text-xs font-medium text-teal-300">
                        <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                        <span>{assessStatus || 'Evaluating strategy pods...'}</span>
                      </div>
                      {(activeAgentIds.length > 0 || completedAgentIds.length > 0) && (
                        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-400">
                          {completedAgentIds.map((id) => (
                            <span key={id} className="inline-flex items-center gap-1 text-emerald-400">
                              <Check className="h-3 w-3" /> {agentNameMap[id] ?? id}
                            </span>
                          ))}
                          {activeAgentIds.map((id) => (
                            <span key={id} className="inline-flex items-center gap-1 text-teal-300">
                              <Loader2 className="h-3 w-3 animate-spin" /> {agentNameMap[id] ?? id}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  {(assessError || actionError) && (
                    <div className="flex items-start gap-2 text-xs text-rose-300">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                      <span>{assessError || actionError}</span>
                    </div>
                  )}
                </div>
              )}

              {/* Stage 2 Trade Proposal Card (Pending Decision) */}
              {activeFund.pendingDecision && (
                <div className="rounded-2xl border border-teal-500/40 bg-[#0F1623] p-5">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-teal-300">
                        <span className="font-semibold">Trade Proposal Ready</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-[11px] text-slate-400">
                          {activeFund.pendingDecision.llmModel} · CoinGecko{' '}
                          {activeFund.pendingDecision.dataTier === 'pro' ? 'Pro' : 'API'}
                        </span>
                        {activeFund.pendingDecision.macro && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-slate-300">
                              Macro:{' '}
                              {activeFund.pendingDecision.macro.regime.replace('_', ' ')}
                            </span>
                          </>
                        )}
                      </div>
                      <h3 className="mt-1 font-display text-base font-semibold text-slate-100">
                        {activeFund.pendingDecision.proposedOrders.filter((o) => !o.skippedBelowBand).length}{' '}
                        proposed trade(s) · Est. friction{' '}
                        <span className="font-mono tabular-nums">
                          {formatUsd(activeFund.pendingDecision.totalEstimatedCostUsd)}
                        </span>
                      </h3>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleDiscardClick()}
                        className="min-h-[44px] rounded-xl border border-slate-800 bg-[#090D16] px-4 text-xs font-medium text-slate-300 hover:border-slate-700 hover:text-white"
                      >
                        Discard
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleApproveClick()}
                        disabled={approving}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-teal-500 px-5 text-xs font-semibold text-slate-950 hover:bg-teal-400 disabled:opacity-50"
                      >
                        {approving ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" /> Executing...
                          </>
                        ) : (
                          'Approve & Execute'
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Autopilot Downgrade Notice if any guardrail blocked auto-execution */}
                  {activeFund.pendingDecision.autopilotEvaluation &&
                    !activeFund.pendingDecision.autopilotEvaluation.eligible && (
                      <div className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                        <div className="font-semibold text-amber-300">
                          Autopilot Guardrail Review Required
                        </div>
                        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-amber-200/90">
                          {activeFund.pendingDecision.autopilotEvaluation.blockReasons.map(
                            (reason, i) => (
                              <li key={i}>{reason}</li>
                            ),
                          )}
                        </ul>
                      </div>
                    )}

                  {/* Proposed Orders List (Mobile Cards + Clean Rows) */}
                  <div className="mt-4 divide-y divide-slate-800/80 border-t border-slate-800/80">
                    {activeFund.pendingDecision.proposedOrders.map((ord) => (
                      <div
                        key={ord.coinId}
                        className="flex flex-col gap-1.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="flex items-center gap-3">
                          <span
                            className={`font-mono text-xs font-semibold uppercase ${
                              ord.skippedBelowBand
                                ? 'text-slate-500'
                                : ord.side === 'buy'
                                  ? 'text-emerald-400'
                                  : 'text-rose-400'
                            }`}
                          >
                            {ord.skippedBelowBand ? 'HOLD' : ord.side}
                          </span>
                          <div>
                            <div className="text-sm font-semibold text-slate-100">
                              {ord.ticker}{' '}
                              <span className="font-mono text-xs font-normal text-slate-400 tabular-nums">
                                {(ord.currentWeight * 100).toFixed(1)}% →{' '}
                                {(ord.targetWeight * 100).toFixed(1)}%
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-400">{ord.reason}</div>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-4 font-mono text-xs tabular-nums sm:justify-end">
                          <span className="text-slate-200">{formatUsd(ord.notionalUsd)}</span>
                          <span className="text-slate-400">
                            {ord.skippedBelowBand ? '0 bps' : `${ord.costBps.toFixed(1)} bps cost`}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Master Risk Clamps Summary */}
                  {activeFund.pendingDecision.clamps.length > 0 && (
                    <div className="mt-3 rounded-xl border border-slate-800 bg-[#090D16] p-3">
                      <div className="text-xs font-semibold text-amber-300">
                        Master Risk Protections Applied ({activeFund.pendingDecision.clamps.length})
                      </div>
                      <ul className="mt-1.5 space-y-1 text-[11px] text-slate-300">
                        {activeFund.pendingDecision.clamps.map((c, idx) => (
                          <li key={idx}>
                            <span className="font-mono text-amber-400">{c.rule}</span> — {c.reason}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Expandable Quant Deep-Dive (Pods + Analyst Theses) */}
                  <button
                    type="button"
                    onClick={() => setShowQuantDeepDive((v) => !v)}
                    className="mt-4 inline-flex min-h-[36px] items-center gap-1.5 text-xs font-medium text-teal-400 hover:text-teal-300"
                  >
                    {showQuantDeepDive ? (
                      <>
                        <ChevronUp className="h-3.5 w-3.5" /> Hide Strategy Pod & Analyst Theses
                      </>
                    ) : (
                      <>
                        <ChevronDown className="h-3.5 w-3.5" /> Inspect Strategy Pods & Analyst Reasoning ({activeFund.pendingDecision.strategies.length} pods)
                      </>
                    )}
                  </button>

                  {showQuantDeepDive && (
                    <div className="mt-3 space-y-3 border-t border-slate-800/80 pt-3">
                      {activeFund.pendingDecision.strategies.map((pod) => (
                        <div key={pod.podId} className="rounded-xl border border-slate-800 bg-[#090D16] p-3.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-display text-xs font-semibold text-slate-100">
                              {pod.podName}
                            </span>
                            <span className="font-mono text-[11px] text-slate-400">
                              {pod.mode} · Slice {(pod.effectiveSliceWeight * 100).toFixed(0)}%
                            </span>
                          </div>
                          <div className="mt-2.5 space-y-2">
                            {pod.opinions.slice(0, 8).map((op, idx) => (
                              <div
                                key={`${op.agentId}-${op.coinId}-${idx}`}
                                className="flex flex-col gap-0.5 border-t border-slate-800/60 pt-2 text-xs first:border-t-0 first:pt-0"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-medium text-slate-200">
                                    {op.agentName} · <span className="font-mono">{op.ticker}</span>
                                  </span>
                                  <span
                                    className={`font-mono text-[11px] font-semibold tabular-nums ${
                                      op.signal === 'bullish'
                                        ? 'text-emerald-400'
                                        : op.signal === 'bearish'
                                          ? 'text-rose-400'
                                          : 'text-slate-400'
                                    }`}
                                  >
                                    {op.signal} ({op.conviction >= 0 ? '+' : ''}
                                    {op.conviction.toFixed(2)})
                                  </span>
                                </div>
                                <p className="text-[11px] leading-relaxed text-slate-400">
                                  {op.thesis}
                                </p>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Live Holdings & Streaming Quotes (Mobile Cards + Desktop Table) */}
              <div className="rounded-2xl border border-slate-800 bg-[#0F1623] p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-base font-semibold text-slate-100">
                      Live Portfolio & Watched Tokens
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-400">
                      {activeFund.manifest.universe.length}/12 Solana tokens · Real-time quotes via WebSocket
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigateTab('markets')}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-800 bg-[#090D16] px-3 text-xs font-medium text-teal-300 hover:border-teal-500/40 whitespace-nowrap"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add Solana Token
                  </button>
                </div>

                {/* Desktop Table */}
                <div className="mt-4 hidden overflow-x-auto md:block">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-[11px] text-slate-400">
                        <th className="pb-2.5 font-medium">Token</th>
                        <th className="pb-2.5 text-right font-medium">Live Quote</th>
                        <th className="pb-2.5 text-right font-medium">Position</th>
                        <th className="pb-2.5 text-right font-medium">Weight</th>
                        <th className="pb-2.5 text-right font-medium">Value</th>
                        <th className="pb-2.5 text-right font-medium">Unrealized PnL</th>
                        <th className="pb-2.5 text-right font-medium" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {holdingsRows.map((row) => (
                        <tr
                          key={row.coinId}
                          onClick={() => setSelectedHoldingId(row.coinId)}
                          className="cursor-pointer transition-colors hover:bg-slate-900/60"
                        >
                          <td className="py-3 pr-3">
                            <div className="font-mono font-semibold text-slate-100">
                              {row.symbol}
                            </div>
                            <div className="max-w-[160px] truncate text-[11px] text-slate-400">
                              {row.name}
                            </div>
                          </td>
                          <td className="py-3 text-right font-mono tabular-nums">
                            <span
                              className={`rounded px-1.5 py-0.5 transition-colors duration-200 ${
                                row.tickDir === 'up'
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : row.tickDir === 'down'
                                    ? 'bg-rose-500/15 text-rose-300'
                                    : 'text-slate-100'
                              }`}
                            >
                              {row.markPrice > 0 ? formatPrice(row.markPrice) : '—'}
                            </span>
                            {row.change24hPct !== null && (
                              <div
                                className={`mt-0.5 text-[10px] ${
                                  row.change24hPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                }`}
                              >
                                {formatPct(row.change24hPct)} 24h
                              </div>
                            )}
                          </td>
                          <td className="py-3 text-right font-mono text-slate-300 tabular-nums">
                            {Math.abs(row.qty) > 1e-8 ? row.qty.toFixed(3) : '0'}
                          </td>
                          <td className="py-3 text-right font-mono text-slate-300 tabular-nums">
                            {row.weightPct.toFixed(1)}%
                          </td>
                          <td className="py-3 text-right font-mono text-slate-100 tabular-nums">
                            {formatUsd(row.marketValue)}
                          </td>
                          <td
                            className={`py-3 text-right font-mono tabular-nums ${
                              row.unrealizedPnl > 0
                                ? 'text-emerald-400'
                                : row.unrealizedPnl < 0
                                  ? 'text-rose-400'
                                  : 'text-slate-500'
                            }`}
                          >
                            {Math.abs(row.qty) > 1e-8
                              ? `${row.unrealizedPnl >= 0 ? '+' : ''}${formatUsd(row.unrealizedPnl)}`
                              : 'Flat'}
                          </td>
                          <td className="py-3 pl-2 text-right">
                            {row.inUniverse && activeFund.manifest.universe.length > 1 && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void onRemoveUniverseToken(row.coinId);
                                }}
                                aria-label={`Remove ${row.symbol}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Interactive Tap Cards */}
                <div className="mt-3 divide-y divide-slate-800/80 md:hidden">
                  {holdingsRows.map((row) => (
                    <button
                      key={row.coinId}
                      type="button"
                      onClick={() => setSelectedHoldingId(row.coinId)}
                      className="flex min-h-[64px] w-full items-center justify-between gap-3 py-3 text-left active:bg-slate-900/70"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-sm font-semibold text-slate-100">
                            {row.symbol}
                          </span>
                          <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                            {row.weightPct.toFixed(1)}%
                          </span>
                        </div>
                        <div className="truncate text-xs text-slate-400">{row.name}</div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <div className="text-right font-mono tabular-nums">
                          <div
                            className={`text-sm font-semibold transition-colors duration-200 ${
                              row.tickDir === 'up'
                                ? 'text-emerald-300'
                                : row.tickDir === 'down'
                                  ? 'text-rose-300'
                                  : 'text-slate-100'
                            }`}
                          >
                            {row.markPrice > 0 ? formatPrice(row.markPrice) : '—'}
                          </div>
                          <div
                            className={`text-[11px] ${
                              row.unrealizedPnl > 0
                                ? 'text-emerald-400'
                                : row.unrealizedPnl < 0
                                  ? 'text-rose-400'
                                  : 'text-slate-500'
                            }`}
                          >
                            {Math.abs(row.qty) > 1e-8
                              ? `${formatUsd(row.marketValue)} (${row.unrealizedPnl >= 0 ? '+' : ''}${formatUsd(row.unrealizedPnl)})`
                              : 'Watching'}
                          </div>
                        </div>
                        <ChevronRight className="h-4 w-4 text-slate-600" />
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Equity Curve + SHA-256 Session Ledger */}
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
                <div className="min-w-0 rounded-2xl border border-slate-800 bg-[#0F1623] p-5 xl:col-span-7">
                  <div className="flex items-center justify-between">
                    <h2 className="font-display text-sm font-semibold text-slate-100">
                      NAV Performance Curve
                    </h2>
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                      Start {formatCompactUsd(activeFund.manifest.mandate.capital)}
                    </span>
                  </div>
                  <div className="mt-4 h-56 w-full min-w-0">
                    <ErrorBoundary sectionName="NAV Chart">
                      <ResponsiveContainer width="100%" height="100%" minWidth={0} debounce={60}>
                        <AreaChart data={activeFund.equityHistory}>
                          <defs>
                            <linearGradient id="navFill" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="5%" stopColor="#14B8A6" stopOpacity={0.28} />
                              <stop offset="95%" stopColor="#14B8A6" stopOpacity={0} />
                            </linearGradient>
                          </defs>
                          <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" vertical={false} />
                          <XAxis
                            dataKey="date"
                            stroke="#64748B"
                            fontSize={11}
                            tickLine={false}
                            axisLine={false}
                          />
                          <YAxis
                            stroke="#64748B"
                            fontSize={11}
                            tickLine={false}
                            axisLine={false}
                            tickFormatter={(v) => `$${(Number(v) / 1000).toFixed(0)}k`}
                            width={48}
                          />
                          <Tooltip
                            contentStyle={{
                              backgroundColor: '#090D16',
                              border: '1px solid #1E293B',
                              borderRadius: '10px',
                              fontSize: '12px',
                            }}
                            formatter={(value: unknown) => [formatUsd(Number(value)), 'NAV']}
                          />
                          <Area
                            type="monotone"
                            dataKey="nav"
                            stroke="#14B8A6"
                            strokeWidth={2}
                            fill="url(#navFill)"
                          />
                        </AreaChart>
                      </ResponsiveContainer>
                    </ErrorBoundary>
                  </div>
                </div>

                <div className="rounded-2xl border border-slate-800 bg-[#0F1623] p-5 xl:col-span-5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      <h2 className="font-display text-sm font-semibold text-slate-100">
                        Verified Session Ledger
                      </h2>
                      <InfoTip text="Append-only SHA-256 hash chain recording every approved manual or autopilot rebalance." />
                    </div>
                    <span className="font-mono text-[11px] text-slate-400">
                      {activeFund.sessions.length} entries
                    </span>
                  </div>

                  {activeFund.sessions.length === 0 ? (
                    <div className="mt-6 rounded-xl border border-dashed border-slate-800 p-5 text-center">
                      <p className="text-xs text-slate-400">
                        No rebalances committed yet. Click <span className="text-slate-200">Run Session</span> or enable <span className="text-teal-300">2m Demo Autopilot</span> to record your first SHA-256 ledger block.
                      </p>
                    </div>
                  ) : (
                    <div className="mt-3 max-h-56 divide-y divide-slate-800/70 overflow-y-auto">
                      {activeFund.sessions.map((s) => (
                        <button
                          key={s.sessionId}
                          type="button"
                          onClick={() => setSelectedSession(s)}
                          className="flex min-h-[56px] w-full items-center justify-between gap-2 py-2.5 text-left transition-colors hover:bg-slate-900/50"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 text-xs font-medium text-slate-100">
                              <span className="font-mono">#{s.index}</span>
                              <span>
                                {s.cycle.executionMode === 'autopilot' ? 'Autopilot' : 'Manual'}
                              </span>
                              <span className="text-slate-500">·</span>
                              <span className="text-slate-400">
                                {s.cycle.fills.length} fills
                              </span>
                            </div>
                            <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                              {s.timestamp.slice(0, 16).replace('T', ' ')} · {s.recordHash.slice(0, 10)}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0 font-mono text-xs text-slate-100 tabular-nums">
                            {formatUsd(s.navAfter)}
                            <ChevronRight className="h-3.5 w-3.5 text-slate-600" />
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </section>
      </div>

      {/* 30-Second Fund Launch Wizard */}
      <LaunchFundWizard
        open={wizardOpen}
        mandates={mandates}
        onClose={() => setWizardOpen(false)}
        onDeploy={onDeployFund}
      />

      {/* Slide-Up Bottom Sheet: Holding Detail */}
      {selectedHolding && activeFund && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-sm md:items-center md:p-4"
          onClick={() => setSelectedHoldingId(null)}
        >
          <div
            className="w-full rounded-t-3xl border border-slate-800 bg-[#0F1623] p-5 md:max-w-md md:rounded-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-slate-700 md:hidden" />
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-mono text-xs text-teal-400">{selectedHolding.symbol}</div>
                <h3 className="font-display text-lg font-semibold text-slate-100">
                  {selectedHolding.name}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedHoldingId(null)}
                className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 rounded-xl border border-slate-800 bg-[#090D16] p-3.5 font-mono text-xs tabular-nums">
              <div>
                <div className="font-sans text-[11px] text-slate-400">Live WS Price</div>
                <div className="mt-0.5 text-sm font-semibold text-slate-100">
                  {selectedHolding.markPrice > 0 ? formatPrice(selectedHolding.markPrice) : '—'}
                </div>
              </div>
              <div>
                <div className="font-sans text-[11px] text-slate-400">Portfolio Weight</div>
                <div className="mt-0.5 text-sm font-semibold text-slate-100">
                  {selectedHolding.weightPct.toFixed(2)}%
                </div>
              </div>
              <div>
                <div className="font-sans text-[11px] text-slate-400">Quantity / Entry</div>
                <div className="mt-0.5 text-slate-200">
                  {selectedHolding.qty.toFixed(4)} @{' '}
                  {selectedHolding.avgPrice > 0 ? formatPrice(selectedHolding.avgPrice) : '—'}
                </div>
              </div>
              <div>
                <div className="font-sans text-[11px] text-slate-400">Unrealized PnL</div>
                <div
                  className={`mt-0.5 font-semibold ${
                    selectedHolding.unrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {selectedHolding.unrealizedPnl >= 0 ? '+' : ''}
                  {formatUsd(selectedHolding.unrealizedPnl)}
                </div>
              </div>
            </div>

            {selectedHolding.solanaMint && (
              <div className="mt-3 rounded-lg border border-slate-800 bg-[#090D16] px-3 py-2 font-mono text-[11px] text-slate-400 break-all">
                SPL Mint: {selectedHolding.solanaMint}
              </div>
            )}

            <div className="mt-5 flex items-center justify-end gap-2">
              {selectedHolding.inUniverse && activeFund.manifest.universe.length > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    const id = selectedHolding.coinId;
                    setSelectedHoldingId(null);
                    void onRemoveUniverseToken(id);
                  }}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Remove from Fund
                </button>
              )}
              <button
                type="button"
                onClick={() => setSelectedHoldingId(null)}
                className="min-h-[44px] rounded-xl bg-slate-800 px-5 text-xs font-semibold text-slate-100 hover:bg-slate-700"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Slide-Up Bottom Sheet: Committed Session Audit */}
      {selectedSession && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-sm md:items-center md:p-4"
          onClick={() => setSelectedSession(null)}
        >
          <div
            className="flex max-h-[85vh] w-full flex-col rounded-t-3xl border border-slate-800 bg-[#0F1623] md:max-w-lg md:rounded-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto mt-3 h-1.5 w-10 rounded-full bg-slate-700 md:hidden" />
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-100">
                  Session #{selectedSession.index} ·{' '}
                  {selectedSession.cycle.executionMode === 'autopilot' ? 'Autopilot' : 'Manual'}
                </h3>
                <p className="font-mono text-[11px] text-slate-400">
                  {selectedSession.timestamp.replace('T', ' ').slice(0, 19)} UTC
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedSession(null)}
                className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
              <div className="grid grid-cols-3 gap-3 rounded-xl border border-slate-800 bg-[#090D16] p-3 font-mono text-xs tabular-nums">
                <div>
                  <div className="font-sans text-[11px] text-slate-400">NAV After</div>
                  <div className="mt-0.5 font-semibold text-slate-100">
                    {formatUsd(selectedSession.navAfter)}
                  </div>
                </div>
                <div>
                  <div className="font-sans text-[11px] text-slate-400">Turnover</div>
                  <div className="mt-0.5 text-slate-200">
                    {formatUsd(selectedSession.cycle.turnoverUsd)}
                  </div>
                </div>
                <div>
                  <div className="font-sans text-[11px] text-slate-400">Friction</div>
                  <div className="mt-0.5 text-slate-200">
                    {formatUsd(selectedSession.cycle.totalCostUsd)}
                  </div>
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold text-slate-200">
                  Executed Fills ({selectedSession.cycle.fills.length})
                </div>
                <div className="mt-2 divide-y divide-slate-800/80 rounded-xl border border-slate-800 bg-[#090D16] px-3">
                  {selectedSession.cycle.fills.length === 0 ? (
                    <div className="py-3 text-xs text-slate-400">
                      No fills required (positions within no-trade band).
                    </div>
                  ) : (
                    selectedSession.cycle.fills.map((fill, idx) => (
                      <div
                        key={idx}
                        className="flex items-center justify-between py-2.5 font-mono text-xs tabular-nums"
                      >
                        <div>
                          <span
                            className={
                              fill.side === 'buy' ? 'text-emerald-400' : 'text-rose-400'
                            }
                          >
                            {fill.side.toUpperCase()}
                          </span>{' '}
                          <span className="text-slate-100">{fill.ticker}</span>{' '}
                          <span className="text-slate-400">× {fill.quantity.toFixed(4)}</span>
                        </div>
                        <div className="text-right">
                          <div className="text-slate-100">{formatUsd(fill.notionalUsd)}</div>
                          <div className="text-[10px] text-slate-500">
                            Fill {formatPrice(fill.fillPrice)}
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-[#090D16] p-3 font-mono text-[10px] text-slate-400 space-y-1 break-all">
                <div className="flex items-center gap-1.5 font-sans text-xs font-semibold text-emerald-400">
                  <ShieldCheck className="h-3.5 w-3.5" /> SHA-256 Chain Proof
                </div>
                <div>Prev: {selectedSession.prevHash}</div>
                <div>Hash: {selectedSession.recordHash}</div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
