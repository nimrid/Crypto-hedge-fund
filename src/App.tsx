/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Award,
  Compass,
  GitBranch,
  History,
  Loader2,
  Play,
} from 'lucide-react';
import BacktesterView from './components/BacktesterView.tsx';
import ErrorBoundary from './components/ErrorBoundary.tsx';
import MandateFlowView from './components/MandateFlowView.tsx';
import PaperDeskView, { type FundSummaryItem } from './components/PaperDeskView.tsx';
import ScorecardView from './components/ScorecardView.tsx';
import SolanaMarketsView from './components/SolanaMarketsView.tsx';
import ToastStack, { type ToastItem } from './components/ToastStack.tsx';
import { DEFAULT_MANDATES, DEFAULT_UNIVERSE_SOLANA_CORE } from './data/agents.ts';
import { applyLiveQuotesToFund, useLiveQuotes } from './hooks/useLiveQuotes.ts';
import { apiFetch } from './lib/workspace.ts';
import type {
  AgentId,
  AssetInput,
  BacktestResult,
  DecisionRecord,
  FundAutonomyConfig,
  FundMandateSpec,
  ReplayedFundState,
  StreamProgressEvent,
} from './types/hedgeFund.ts';

type AppTab = 'desk' | 'mandates' | 'scorecard' | 'backtester' | 'markets';

const NAV_TABS: Array<{
  id: AppTab;
  label: string;
  mobileLabel: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'desk', label: 'Paper Desk', mobileLabel: 'Desk', Icon: Activity },
  { id: 'mandates', label: 'Strategy', mobileLabel: 'Strategy', Icon: GitBranch },
  { id: 'scorecard', label: 'Scorecard', mobileLabel: 'Score', Icon: Award },
  { id: 'backtester', label: 'Backtester', mobileLabel: 'Backtest', Icon: History },
  { id: 'markets', label: 'Markets', mobileLabel: 'Markets', Icon: Compass },
];

function formatCountdown(msRemaining: number): string {
  if (msRemaining <= 0) return 'Due now';
  const totalSec = Math.ceil(msRemaining / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) return `${hours}h ${String(mins).padStart(2, '0')}m`;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('desk');
  const [mandates, setMandates] = useState<FundMandateSpec[]>(DEFAULT_MANDATES);
  const [funds, setFunds] = useState<FundSummaryItem[]>([]);
  const [activeFundId, setActiveFundId] = useState<string>('');
  const [rawActiveFund, setRawActiveFund] = useState<ReplayedFundState | null>(null);
  const [loadingFund, setLoadingFund] = useState<boolean>(true);
  const [windowDays, setWindowDays] = useState<number>(90);

  // Live SSE assessment state
  const [assessing, setAssessing] = useState(false);
  const [assessStatus, setAssessStatus] = useState('');
  const [activeAgentIds, setActiveAgentIds] = useState<AgentId[]>([]);
  const [completedAgentIds, setCompletedAgentIds] = useState<AgentId[]>([]);
  const [assessError, setAssessError] = useState<string | null>(null);

  // Latest backtest result
  const [latestBacktest, setLatestBacktest] = useState<BacktestResult | null>(null);

  // Toast notifications
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // Live countdown ticker for scheduled autonomy
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const autoRunTriggeredForRef = useRef<string | null>(null);

  const pushToast = useCallback(
    (tone: ToastItem['tone'], title: string, detail?: string) => {
      const id = `t_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev.slice(-3), { id, tone, title, detail }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4500);
    },
    [],
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Real-time WebSocket live quotes subscribed to active fund's universe + open positions
  const watchedAssets = useMemo<AssetInput[]>(() => {
    if (!rawActiveFund) return DEFAULT_UNIVERSE_SOLANA_CORE;
    const map = new Map<string, AssetInput>();
    for (const a of rawActiveFund.manifest.universe) map.set(a.id, a);
    for (const pos of Object.values(rawActiveFund.positions)) {
      if (!map.has(pos.coinId) && Math.abs(pos.qty) > 1e-8) {
        map.set(pos.coinId, { id: pos.coinId, symbol: pos.ticker, name: pos.name });
      }
    }
    return Array.from(map.values());
  }, [rawActiveFund]);

  const { quotes, directions, feedSource, wsConnected } = useLiveQuotes(watchedAssets);

  // Overlay live WebSocket prices directly into active fund NAV & holdings in memory
  const activeFund = useMemo(
    () => applyLiveQuotesToFund(rawActiveFund, quotes),
    [rawActiveFund, quotes],
  );

  const loadFundDetail = useCallback(async (fundId: string) => {
    setLoadingFund(true);
    try {
      const res = await apiFetch(`/api/funds/${encodeURIComponent(fundId)}`);
      if (!res.ok) return;
      const data = (await res.json()) as { fund: ReplayedFundState };
      setRawActiveFund(data.fund);
      setActiveFundId(fundId);
    } finally {
      setLoadingFund(false);
    }
  }, []);

  const refreshFundsList = useCallback(
    async (selectId?: string) => {
      const res = await apiFetch('/api/funds');
      if (!res.ok) return;
      const data = (await res.json()) as { funds: FundSummaryItem[] };
      const list = data.funds ?? [];
      setFunds(list);
      const targetId = selectId || activeFundId || list[0]?.fundId;
      if (targetId) {
        await loadFundDetail(targetId);
      } else {
        setLoadingFund(false);
      }
    },
    [activeFundId, loadFundDetail],
  );

  const refreshMandates = useCallback(async () => {
    const res = await apiFetch('/api/mandates');
    if (!res.ok) return;
    const data = (await res.json()) as { mandates: FundMandateSpec[] };
    if (data.mandates && data.mandates.length > 0) {
      setMandates(data.mandates);
    }
  }, []);

  useEffect(() => {
    void refreshMandates();
    void refreshFundsList();
    void (async () => {
      try {
        const res = await apiFetch('/api/research');
        if (!res.ok) return;
        const data = (await res.json()) as { runs?: Array<{ id: string }> };
        const firstId = data.runs?.[0]?.id;
        if (firstId) {
          const detail = await apiFetch(`/api/research/${encodeURIComponent(firstId)}`);
          if (detail.ok) {
            const payload = (await detail.json()) as { result?: BacktestResult };
            if (payload.result) setLatestBacktest(payload.result);
          }
        }
      } catch {
        // non-fatal
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleApproveDecision = useCallback(
    async (executionMode: 'manual' | 'autopilot' = 'manual') => {
      if (!activeFundId) return;
      const res = await apiFetch(`/api/funds/${encodeURIComponent(activeFundId)}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ executionMode }),
      });
      const data = (await res.json()) as { fund?: ReplayedFundState; error?: string };
      if (!res.ok || !data.fund) {
        throw new Error(data.error || 'Approval execution failed');
      }
      setRawActiveFund(data.fund);
      await refreshFundsList(activeFundId);
      pushToast(
        'success',
        executionMode === 'autopilot'
          ? 'Bounded Autopilot executed rebalance'
          : 'Rebalance committed to SHA-256 ledger',
        `Updated NAV: $${data.fund.nav.toLocaleString(undefined, { maximumFractionDigits: 2 })}`,
      );
    },
    [activeFundId, pushToast, refreshFundsList],
  );

  const handleAssessSession = useCallback(
    async (opts?: { autoTrigger?: boolean }) => {
      if (!activeFundId || assessing || rawActiveFund?.control.halted) return;
      const isAutoTrigger = Boolean(opts?.autoTrigger);
      setAssessing(true);
      setAssessError(null);
      setAssessStatus(
        isAutoTrigger
          ? 'Scheduled autonomy triggered — fetching live CoinGecko Pro data...'
          : 'Connecting to CoinGecko Pro & strategy pods...',
      );
      setActiveAgentIds([]);
      setCompletedAgentIds([]);

      let readyDecision: DecisionRecord | null = null;

      try {
        const res = await apiFetch(`/api/funds/${encodeURIComponent(activeFundId)}/assess`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ windowDays }),
        });

        if (!res.ok || !res.body) {
          const text = await res.text();
          throw new Error(text || 'Assessment stream failed to start');
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const chunks = buffer.split('\n\n');
          buffer = chunks.pop() ?? '';

          for (const chunk of chunks) {
            const line = chunk.trim();
            if (!line.startsWith('data:')) continue;
            const jsonStr = line.slice(5).trim();
            if (!jsonStr) continue;
            const evt = JSON.parse(jsonStr) as StreamProgressEvent;

            if (evt.type === 'status' && evt.message) {
              setAssessStatus(evt.message);
            } else if (evt.type === 'market_data_ready' && evt.message) {
              setAssessStatus(evt.message);
            } else if (evt.type === 'pod_start' && evt.message) {
              setAssessStatus(evt.message);
            } else if (evt.type === 'analyst_start' && evt.agentId) {
              const id = evt.agentId;
              setActiveAgentIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
              if (evt.message) setAssessStatus(evt.message);
            } else if (evt.type === 'analyst_complete' && evt.agentId) {
              const id = evt.agentId;
              setActiveAgentIds((prev) => prev.filter((x) => x !== id));
              setCompletedAgentIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
            } else if (evt.type === 'risk_complete' && evt.message) {
              setAssessStatus(evt.message);
            } else if (evt.type === 'decision_ready' && evt.decision) {
              readyDecision = evt.decision;
              setAssessStatus('Decision ready — evaluating autopilot bounds...');
            } else if (evt.type === 'error') {
              throw new Error(evt.error || 'Assessment failed');
            }
          }
        }

        await refreshFundsList(activeFundId);

        // Bounded Autopilot auto-execution check
        if (readyDecision && rawActiveFund?.autonomy.mode === 'bounded_autopilot') {
          if (readyDecision.autopilotEvaluation?.eligible) {
            setAssessStatus('All Bounded Autopilot guardrails passed — committing rebalance...');
            await handleApproveDecision('autopilot');
          } else {
            const reason =
              readyDecision.autopilotEvaluation?.blockReasons[0] ??
              'Safety guardrail triggered';
            pushToast(
              'warning',
              'Autopilot downgraded to human approval',
              reason,
            );
          }
        } else if (readyDecision) {
          pushToast(
            'info',
            'Trade proposal ready for review',
            `${readyDecision.proposedOrders.filter((o) => !o.skippedBelowBand).length} order(s) proposed.`,
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Session assessment failed';
        setAssessError(msg);
        pushToast('error', 'Session assessment failed', msg);
      } finally {
        setAssessing(false);
        setActiveAgentIds([]);
      }
    },
    [
      activeFundId,
      assessing,
      handleApproveDecision,
      pushToast,
      rawActiveFund?.autonomy.mode,
      rawActiveFund?.control.halted,
      refreshFundsList,
      windowDays,
    ],
  );

  // 1-second autonomy countdown clock + live scheduled trigger
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  const nextRunMs = rawActiveFund?.autonomy.nextRunAt
    ? Date.parse(rawActiveFund.autonomy.nextRunAt)
    : null;
  const msRemaining = nextRunMs !== null && Number.isFinite(nextRunMs) ? nextRunMs - nowMs : null;
  const countdownLabel =
    msRemaining !== null && rawActiveFund?.autonomy.cadence !== 'off'
      ? formatCountdown(msRemaining)
      : null;
  const scheduleOverdue = Boolean(
    msRemaining !== null &&
      msRemaining <= 0 &&
      rawActiveFund?.autonomy.cadence !== 'off' &&
      !rawActiveFund?.control.halted,
  );

  useEffect(() => {
    if (!rawActiveFund || assessing) return;
    if (rawActiveFund.control.halted) return;
    if (rawActiveFund.autonomy.cadence === 'off') return;
    if (!rawActiveFund.autonomy.nextRunAt) return;
    if (rawActiveFund.pendingDecision) return;

    const targetMs = Date.parse(rawActiveFund.autonomy.nextRunAt);
    if (!Number.isFinite(targetMs)) return;

    const diff = targetMs - nowMs;
    const triggerKey = `${rawActiveFund.manifest.fundId}:${rawActiveFund.autonomy.nextRunAt}`;

    // Auto-fire if countdown just hit zero (within 90s grace window so stale sessions from yesterday show catch-up prompt instead of surprise firing)
    if (diff <= 0 && diff > -90_000 && autoRunTriggeredForRef.current !== triggerKey) {
      autoRunTriggeredForRef.current = triggerKey;
      void handleAssessSession({ autoTrigger: true });
    }
  }, [rawActiveFund, assessing, nowMs, handleAssessSession]);

  const handleDiscardDecision = async () => {
    if (!activeFundId) return;
    const res = await apiFetch(`/api/funds/${encodeURIComponent(activeFundId)}/discard`, {
      method: 'POST',
    });
    const data = (await res.json()) as { fund?: ReplayedFundState; error?: string };
    if (!res.ok || !data.fund) {
      throw new Error(data.error || 'Failed to discard decision');
    }
    setRawActiveFund(data.fund);
    await refreshFundsList(activeFundId);
    pushToast('info', 'Pending proposal discarded');
  };

  const handleToggleHalt = async (halted: boolean, reason?: string) => {
    if (!activeFundId) return;
    const res = await apiFetch(`/api/funds/${encodeURIComponent(activeFundId)}/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ halted, reason }),
    });
    const data = (await res.json()) as { fund?: ReplayedFundState; error?: string };
    if (!res.ok || !data.fund) {
      throw new Error(data.error || 'Failed to update kill switch');
    }
    setRawActiveFund(data.fund);
    await refreshFundsList(activeFundId);
    pushToast(
      halted ? 'warning' : 'success',
      halted ? 'Kill switch engaged' : 'Fund resumed',
      halted ? 'All manual and autopilot trading paused.' : 'Live assessments and schedule active.',
    );
  };

  const handleUpdateAutonomy = async (patch: Partial<FundAutonomyConfig>) => {
    if (!activeFundId) return;
    const res = await apiFetch(`/api/funds/${encodeURIComponent(activeFundId)}/autonomy`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = (await res.json()) as { fund?: ReplayedFundState; error?: string };
    if (!res.ok || !data.fund) {
      throw new Error(data.error || 'Failed to update autonomy settings');
    }
    setRawActiveFund(data.fund);
    setFunds((prev) =>
      prev.map((f) =>
        f.fundId === activeFundId ? { ...f, autonomy: data.fund!.autonomy } : f,
      ),
    );
    if (patch.mode || patch.cadence) {
      pushToast(
        'info',
        data.fund.autonomy.mode === 'bounded_autopilot'
          ? `Bounded Autopilot (${data.fund.autonomy.cadence})`
          : `Copilot Mode (${data.fund.autonomy.cadence})`,
      );
    }
  };

  const handleSaveMandate = async (spec: FundMandateSpec): Promise<FundMandateSpec> => {
    const res = await apiFetch('/api/mandates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(spec),
    });
    const data = (await res.json()) as { mandate?: FundMandateSpec; error?: string };
    if (!res.ok || !data.mandate) {
      throw new Error(data.error || 'Failed to save mandate');
    }
    await refreshMandates();
    pushToast('success', 'Strategy mandate saved', data.mandate.name);
    return data.mandate;
  };

  const handleDeployFund = async (payload: {
    name: string;
    mandateSlug?: string;
    mandate?: FundMandateSpec;
    universe: AssetInput[];
    autonomy?: Partial<FundAutonomyConfig>;
  }) => {
    const res = await apiFetch('/api/funds', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as { fund?: ReplayedFundState; error?: string };
    if (!res.ok || !data.fund) {
      throw new Error(data.error || 'Failed to deploy fund');
    }
    setRawActiveFund(data.fund);
    setActiveFundId(data.fund.manifest.fundId);
    await refreshFundsList(data.fund.manifest.fundId);
    setActiveTab('desk');
    pushToast(
      'success',
      `Launched ${data.fund.manifest.name}`,
      `Streaming live CoinGecko WebSocket quotes for ${data.fund.manifest.universe.length} tokens.`,
    );
  };

  const handleUpdateUniverse = async (nextUniverse: AssetInput[], toastTitle?: string) => {
    if (!activeFundId) return;
    const res = await apiFetch(`/api/funds/${encodeURIComponent(activeFundId)}/universe`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ universe: nextUniverse }),
    });
    const data = (await res.json()) as { fund?: ReplayedFundState; error?: string };
    if (!res.ok || !data.fund) return;
    setRawActiveFund(data.fund);
    await refreshFundsList(activeFundId);
    if (toastTitle) pushToast('success', toastTitle);
  };

  const handleAddUniverseToken = (asset: AssetInput) => {
    if (!rawActiveFund) return;
    const cur = rawActiveFund.manifest.universe;
    if (cur.some((a) => a.id === asset.id)) {
      pushToast('info', `${asset.symbol} is already in ${rawActiveFund.manifest.name}`);
      return;
    }
    if (cur.length >= 12) {
      pushToast('warning', 'Universe limit reached', 'Maximum 12 tokens per paper fund.');
      return;
    }
    void handleUpdateUniverse(
      [...cur, asset],
      `Added ${asset.symbol} to ${rawActiveFund.manifest.name}`,
    );
  };

  const handleRemoveUniverseToken = async (coinId: string) => {
    if (!rawActiveFund) return;
    const target = rawActiveFund.manifest.universe.find((a) => a.id === coinId);
    const next = rawActiveFund.manifest.universe.filter((a) => a.id !== coinId);
    if (next.length === 0) return;
    await handleUpdateUniverse(next, target ? `Removed ${target.symbol}` : undefined);
  };

  return (
    <div className="min-h-screen bg-[#090D16] text-slate-100">
      {/* Clean 3-Zone Top Bar (Desktop) & Compact Top Header (Mobile) */}
      <header className="sticky top-0 z-30 border-b border-slate-800 bg-[#090D16]/95 backdrop-blur-sm">
        <div className="mx-auto flex h-13 max-w-[1440px] items-center justify-between gap-6 px-4 md:h-14 md:gap-8 md:px-6">
          {/* Zone 1: Single-line Brand Wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('desk')}
            className="font-display text-base font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0"
          >
            LongTail Fund
          </button>

          {/* Zone 2: Single-line Desktop Navigation Links */}
          <nav className="hidden items-center gap-6 md:flex">
            {NAV_TABS.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`border-b-2 py-4 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'border-teal-400 text-teal-300'
                      : 'border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Single Primary Action */}
          <div className="shrink-0">
            <button
              type="button"
              onClick={() => {
                if (activeTab !== 'desk' && activeTab !== 'mandates') {
                  setActiveTab('desk');
                }
                void handleAssessSession();
              }}
              disabled={assessing || !activeFund || activeFund.control.halted}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-teal-500 px-3.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-teal-400 disabled:opacity-45 whitespace-nowrap shrink-0"
            >
              {assessing ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Assessing
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5" /> Assess
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Active Workspace View */}
      <main>
        <ErrorBoundary sectionName={NAV_TABS.find((t) => t.id === activeTab)?.label}>
          {activeTab === 'desk' && (
            <PaperDeskView
              funds={funds}
              activeFund={activeFund}
              loadingFund={loadingFund}
              mandates={mandates}
              windowDays={windowDays}
              onChangeWindowDays={setWindowDays}
              assessing={assessing}
              assessStatus={assessStatus}
              activeAgentIds={activeAgentIds}
              completedAgentIds={completedAgentIds}
              assessError={assessError}
              liveQuotes={quotes}
              tickDirections={directions}
              feedSource={feedSource}
              wsConnected={wsConnected}
              countdownLabel={countdownLabel}
              scheduleOverdue={scheduleOverdue}
              onSelectFund={(id) => void loadFundDetail(id)}
              onAssessSession={() => void handleAssessSession()}
              onApproveDecision={() => handleApproveDecision('manual')}
              onDiscardDecision={handleDiscardDecision}
              onToggleHalt={handleToggleHalt}
              onUpdateAutonomy={handleUpdateAutonomy}
              onDeployFund={handleDeployFund}
              onRemoveUniverseToken={handleRemoveUniverseToken}
              onNavigateTab={(t) => setActiveTab(t)}
            />
          )}

          {activeTab === 'mandates' && (
            <div className="pb-20 md:pb-0">
              <MandateFlowView
                mandates={mandates}
                activeFund={activeFund}
                assessing={assessing}
                activeAgentIds={activeAgentIds}
                completedAgentIds={completedAgentIds}
                onSaveMandate={handleSaveMandate}
                onDeployFund={handleDeployFund}
              />
            </div>
          )}

          {activeTab === 'scorecard' && (
            <div className="pb-20 md:pb-0">
              <ScorecardView
                activeFund={activeFund}
                latestBacktest={latestBacktest}
                onNavigateBacktester={() => setActiveTab('backtester')}
              />
            </div>
          )}

          {activeTab === 'backtester' && (
            <div className="pb-20 md:pb-0">
              <BacktesterView
                mandates={mandates}
                defaultMandateSlug={activeFund?.manifest.mandate.slug ?? mandates[0]?.slug ?? ''}
                defaultUniverse={activeFund?.manifest.universe ?? DEFAULT_UNIVERSE_SOLANA_CORE}
                latestResult={latestBacktest}
                onResultReady={(res) => setLatestBacktest(res)}
                onOpenScorecard={() => setActiveTab('scorecard')}
              />
            </div>
          )}

          {activeTab === 'markets' && (
            <div className="pb-20 md:pb-0">
              <SolanaMarketsView
                activeFundName={activeFund?.manifest.name ?? 'Active Fund'}
                assets={activeFund?.manifest.universe ?? DEFAULT_UNIVERSE_SOLANA_CORE}
                onAddAsset={handleAddUniverseToken}
              />
            </div>
          )}
        </ErrorBoundary>
      </main>

      {/* Fixed Thumb-Zone Mobile Bottom Tab Bar (<15% combined sticky height cap) */}
      <nav
        aria-label="Mobile Navigation"
        className="fixed right-0 bottom-0 left-0 z-40 grid h-15 grid-cols-5 items-center border-t border-slate-800 bg-[#090D16]/95 backdrop-blur-md md:hidden"
      >
        {NAV_TABS.map(({ id, mobileLabel, Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`flex min-h-[48px] flex-col items-center justify-center gap-0.5 transition-colors ${
                active ? 'text-teal-400' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="h-5 w-5" />
              <span className="text-[10px] font-medium tracking-tight">{mobileLabel}</span>
            </button>
          );
        })}
      </nav>

      {/* Non-intrusive Toast Stack */}
      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
