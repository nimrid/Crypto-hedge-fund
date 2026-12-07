import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  Loader2,
  Plus,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  DEFAULT_UNIVERSE_LONGTAIL,
  DEFAULT_UNIVERSE_SOLANA_CORE,
} from '../data/agents.ts';
import { apiFetch } from '../lib/workspace.ts';
import type {
  AssetInput,
  AutonomyCadence,
  AutonomyMode,
  FundAutonomyConfig,
  FundMandateSpec,
} from '../types/hedgeFund.ts';

interface LaunchFundWizardProps {
  open: boolean;
  mandates: FundMandateSpec[];
  onClose: () => void;
  onDeploy: (payload: {
    name: string;
    mandate: FundMandateSpec;
    universe: AssetInput[];
    autonomy: Partial<FundAutonomyConfig>;
  }) => Promise<void>;
}

const CAPITAL_PRESETS = [10_000, 50_000, 100_000, 250_000];

const CADENCE_OPTIONS: Array<{ value: AutonomyCadence; label: string; hint: string }> = [
  { value: '2m', label: 'Every 2 min', hint: 'Live hackathon demo pace' },
  { value: '15m', label: 'Every 15 min', hint: 'Active intraday desk' },
  { value: '1h', label: 'Hourly', hint: 'Balanced Solana cadence' },
  { value: '6h', label: 'Every 6 hours', hint: 'Swing rebalance' },
  { value: '24h', label: 'Daily', hint: 'End-of-day institutional' },
  { value: 'off', label: 'Manual only', hint: 'Run on demand' },
];

export default function LaunchFundWizard({
  open,
  mandates,
  onClose,
  onDeploy,
}: LaunchFundWizardProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [fundName, setFundName] = useState('Solana AI Alpha');
  const [selectedMandateSlug, setSelectedMandateSlug] = useState<string>(mandates[0]?.slug ?? '');
  const [capital, setCapital] = useState<number>(100_000);
  const [universe, setUniverse] = useState<AssetInput[]>(DEFAULT_UNIVERSE_SOLANA_CORE);

  // Token search state
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<AssetInput[]>([]);

  // Step 3 Autonomy state
  const [autonomyMode, setAutonomyMode] = useState<AutonomyMode>('bounded_autopilot');
  const [cadence, setCadence] = useState<AutonomyCadence>('15m');
  const [maxTurnoverPct, setMaxTurnoverPct] = useState<number>(35);
  const [maxSingleOrderPct, setMaxSingleOrderPct] = useState<number>(20);
  const [pauseOnRiskClamp, setPauseOnRiskClamp] = useState<boolean>(true);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setStep(1);
      setError(null);
      if (!selectedMandateSlug && mandates[0]?.slug) {
        setSelectedMandateSlug(mandates[0].slug);
      }
    }
  }, [open, mandates, selectedMandateSlug]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!open || trimmed.length < 2) {
      setSearchResults([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await apiFetch(`/api/markets/search?q=${encodeURIComponent(trimmed)}`);
        if (!res.ok) return;
        const data = (await res.json()) as {
          coins?: Array<{
            id: string;
            symbol: string;
            name: string;
            thumb?: string;
            solanaMint?: string;
            poolAddress?: string;
          }>;
        };
        setSearchResults(
          (data.coins ?? []).slice(0, 8).map((c) => ({
            id: c.id,
            symbol: c.symbol.toUpperCase(),
            name: c.name,
            image: c.thumb,
            solanaMint: c.solanaMint,
            poolAddress: c.poolAddress,
          })),
        );
      } catch {
        // non-fatal
      } finally {
        setSearching(false);
      }
    }, 260);
    return () => window.clearTimeout(timer);
  }, [query, open]);

  if (!open) return null;

  const selectedMandate =
    mandates.find((m) => m.slug === selectedMandateSlug) ?? mandates[0];

  const toggleAsset = (asset: AssetInput) => {
    setUniverse((prev) => {
      if (prev.some((a) => a.id === asset.id)) {
        return prev.length > 1 ? prev.filter((a) => a.id !== asset.id) : prev;
      }
      if (prev.length >= 12) return prev;
      return [...prev, asset];
    });
  };

  const handleLaunch = async () => {
    if (!selectedMandate || universe.length === 0 || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const mandateWithCap: FundMandateSpec = {
        ...selectedMandate,
        capital,
      };
      await onDeploy({
        name: fundName.trim() || selectedMandate.name,
        mandate: mandateWithCap,
        universe,
        autonomy: {
          mode: autonomyMode,
          cadence: autonomyMode === 'copilot' && cadence === 'off' ? 'off' : cadence,
          maxTurnoverPct,
          maxSingleOrderPct,
          pauseOnRiskClamp,
        },
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to launch fund');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-sm md:items-center md:p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full flex-col rounded-t-3xl border border-slate-800 bg-[#0F1623] md:max-w-2xl md:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Mobile grab handle */}
        <div className="mx-auto mt-3 h-1.5 w-10 rounded-full bg-slate-700 md:hidden" />

        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-100">
              Launch Paper Fund
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Step {step} of 3 · {step === 1 ? 'Strategy & Paper Capital' : step === 2 ? 'Solana Token Basket' : 'Autonomy & Safety Bounds'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close wizard"
            className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Step Indicator */}
        <div className="grid grid-cols-3 gap-2 border-b border-slate-800/80 px-5 py-2.5">
          {[
            { num: 1 as const, title: '1. Strategy' },
            { num: 2 as const, title: '2. Tokens' },
            { num: 3 as const, title: '3. Autopilot' },
          ].map((s) => (
            <button
              key={s.num}
              type="button"
              onClick={() => setStep(s.num)}
              className={`rounded-lg py-1.5 text-xs font-medium transition-colors ${
                step === s.num
                  ? 'bg-teal-500/15 text-teal-300'
                  : s.num < step
                    ? 'text-slate-200 hover:bg-slate-800/60'
                    : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              {s.title}
            </button>
          ))}
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {step === 1 && (
            <>
              <div>
                <label className="block text-xs font-medium text-slate-300">Fund Name</label>
                <input
                  type="text"
                  value={fundName}
                  onChange={(e) => setFundName(e.target.value)}
                  maxLength={60}
                  placeholder="e.g. Solana Long-Tail Momentum"
                  className="mt-1.5 w-full rounded-xl border border-slate-800 bg-[#090D16] px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-600 focus:border-teal-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300">
                  Starting Paper Capital
                </label>
                <div className="mt-2 grid grid-cols-4 gap-2">
                  {CAPITAL_PRESETS.map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setCapital(amt)}
                      className={`min-h-[44px] rounded-xl border font-mono text-xs font-medium tabular-nums transition-colors ${
                        capital === amt
                          ? 'border-teal-500 bg-teal-500/10 text-teal-300'
                          : 'border-slate-800 bg-[#090D16] text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      ${(amt / 1000).toFixed(0)}K
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300">
                  Choose Investment Strategy
                </label>
                <div className="mt-2 space-y-2.5">
                  {mandates.map((m) => {
                    const active = m.slug === selectedMandate?.slug;
                    return (
                      <button
                        key={m.slug}
                        type="button"
                        onClick={() => setSelectedMandateSlug(m.slug)}
                        className={`w-full rounded-xl border p-3.5 text-left transition-colors ${
                          active
                            ? 'border-teal-500/70 bg-teal-500/5'
                            : 'border-slate-800 bg-[#090D16] hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-display text-sm font-semibold text-slate-100">
                            {m.name}
                          </span>
                          <span className="font-mono text-[11px] text-slate-400">
                            {m.strategies.length} pods · Max {(m.risk.maxPositionPct * 100).toFixed(0)}% / coin
                          </span>
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-slate-400">
                          {m.description}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-medium text-slate-300">
                    Active Basket ({universe.length}/12 tokens)
                  </div>
                  <div className="text-[11px] text-slate-500">
                    All prices stream live over WebSocket via CoinGecko Pro
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setUniverse(DEFAULT_UNIVERSE_SOLANA_CORE)}
                    className="rounded-lg border border-slate-800 bg-[#090D16] px-2.5 py-1.5 text-xs text-slate-300 hover:border-slate-700 hover:text-white"
                  >
                    Solana Core
                  </button>
                  <button
                    type="button"
                    onClick={() => setUniverse(DEFAULT_UNIVERSE_LONGTAIL)}
                    className="rounded-lg border border-slate-800 bg-[#090D16] px-2.5 py-1.5 text-xs text-slate-300 hover:border-slate-700 hover:text-white"
                  >
                    Long-Tail Alpha
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {universe.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => toggleAsset(a)}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-700 bg-[#090D16] px-3 py-1.5 text-xs font-medium text-slate-100 hover:border-rose-500/50"
                  >
                    <span className="font-mono">{a.symbol}</span>
                    <span className="text-slate-500">·</span>
                    <span className="max-w-[96px] truncate text-slate-400">{a.name}</span>
                    {universe.length > 1 && <X className="h-3 w-3 text-slate-500" />}
                  </button>
                ))}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300">
                  Add Any CoinGecko or Solana DEX Token
                </label>
                <div className="relative mt-1.5">
                  <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-500" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search SOL, JUP, BONK, WIF, RENDER, or paste ticker..."
                    className="w-full rounded-xl border border-slate-800 bg-[#090D16] py-2.5 pr-9 pl-9 text-sm text-slate-100 placeholder:text-slate-600 focus:border-teal-500 focus:outline-none"
                  />
                  {searching && (
                    <Loader2 className="absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 animate-spin text-teal-400" />
                  )}
                </div>

                {searchResults.length > 0 && (
                  <div className="mt-2 divide-y divide-slate-800/80 rounded-xl border border-slate-800 bg-[#090D16]">
                    {searchResults.map((coin) => {
                      const added = universe.some((u) => u.id === coin.id);
                      return (
                        <button
                          key={coin.id}
                          type="button"
                          onClick={() => toggleAsset(coin)}
                          className="flex min-h-[48px] w-full items-center justify-between px-3.5 py-2 text-left transition-colors hover:bg-slate-900"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 text-xs font-medium text-slate-100">
                              <span className="font-mono">{coin.symbol}</span>
                              <span className="truncate text-slate-400">{coin.name}</span>
                            </div>
                          </div>
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-teal-400">
                            {added ? (
                              <>
                                <Check className="h-3.5 w-3.5" /> Added
                              </>
                            ) : (
                              <>
                                <Plus className="h-3.5 w-3.5" /> Add
                              </>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}

          {step === 3 && (
            <>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setAutonomyMode('bounded_autopilot')}
                  className={`rounded-xl border p-3.5 text-left transition-colors ${
                    autonomyMode === 'bounded_autopilot'
                      ? 'border-teal-500/70 bg-teal-500/5'
                      : 'border-slate-800 bg-[#090D16] hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                    <Bot className="h-4 w-4 text-teal-400" />
                    Bounded Autopilot
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">
                    Runs on schedule and auto-executes only if every risk & turnover guardrail passes.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setAutonomyMode('copilot')}
                  className={`rounded-xl border p-3.5 text-left transition-colors ${
                    autonomyMode === 'copilot'
                      ? 'border-teal-500/70 bg-teal-500/5'
                      : 'border-slate-800 bg-[#090D16] hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                    <ShieldCheck className="h-4 w-4 text-slate-300" />
                    Copilot Approval
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">
                    Agents research and propose orders, waiting for your tap to execute.
                  </p>
                </button>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300">
                  Autonomous Session Schedule
                </label>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {CADENCE_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setCadence(opt.value)}
                      className={`min-h-[48px] rounded-xl border px-3 py-2 text-left transition-colors ${
                        cadence === opt.value
                          ? 'border-teal-500 bg-teal-500/10 text-teal-300'
                          : 'border-slate-800 bg-[#090D16] text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="text-xs font-semibold">{opt.label}</div>
                      <div className="text-[10px] text-slate-500">{opt.hint}</div>
                    </button>
                  ))}
                </div>
              </div>

              {autonomyMode === 'bounded_autopilot' && (
                <div className="space-y-3 rounded-xl border border-slate-800 bg-[#090D16] p-4">
                  <div className="text-xs font-semibold text-slate-200">
                    Autopilot Safety Bounds
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <div className="flex justify-between text-xs text-slate-400">
                        <span>Max Turnover / Cycle</span>
                        <span className="font-mono text-slate-200 tabular-nums">
                          {maxTurnoverPct}% NAV
                        </span>
                      </div>
                      <input
                        type="range"
                        min={10}
                        max={80}
                        step={5}
                        value={maxTurnoverPct}
                        onChange={(e) => setMaxTurnoverPct(Number(e.target.value))}
                        className="mt-1.5 w-full accent-teal-400"
                      />
                    </div>
                    <div>
                      <div className="flex justify-between text-xs text-slate-400">
                        <span>Max Single Order</span>
                        <span className="font-mono text-slate-200 tabular-nums">
                          {maxSingleOrderPct}% NAV
                        </span>
                      </div>
                      <input
                        type="range"
                        min={5}
                        max={50}
                        step={5}
                        value={maxSingleOrderPct}
                        onChange={(e) => setMaxSingleOrderPct(Number(e.target.value))}
                        className="mt-1.5 w-full accent-teal-400"
                      />
                    </div>
                  </div>
                  <label className="flex cursor-pointer items-center gap-2.5 text-xs text-slate-300">
                    <input
                      type="checkbox"
                      checked={pauseOnRiskClamp}
                      onChange={(e) => setPauseOnRiskClamp(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-700 accent-teal-400"
                    />
                    Downgrade to manual approval whenever Master Risk clamps fire
                  </label>
                </div>
              )}
            </>
          )}

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}
        </div>

        {/* Sticky Footer Actions */}
        <div className="flex items-center justify-between gap-3 border-t border-slate-800 px-5 py-3.5">
          {step > 1 ? (
            <button
              type="button"
              onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-800 bg-[#090D16] px-4 text-xs font-medium text-slate-300 hover:border-slate-700 hover:text-white"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Back
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-xl px-4 text-xs font-medium text-slate-400 hover:text-slate-200"
            >
              Cancel
            </button>
          )}

          {step < 3 ? (
            <button
              type="button"
              onClick={() => setStep((s) => (s === 1 ? 2 : 3))}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-teal-500 px-5 text-xs font-semibold text-slate-950 transition-colors hover:bg-teal-400"
            >
              Continue <ArrowRight className="h-3.5 w-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleLaunch()}
              disabled={submitting || universe.length === 0}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-teal-500 px-5 text-xs font-semibold text-slate-950 transition-colors hover:bg-teal-400 disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" /> Launching...
                </>
              ) : (
                'Launch Paper Fund'
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
