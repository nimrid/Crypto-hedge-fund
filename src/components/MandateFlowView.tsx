import React, { useMemo, useState } from 'react';
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Check, Code2, Copy, Loader2, Plus, Rocket, Save, Trash2 } from 'lucide-react';
import {
  AGENT_CATALOG,
  DEFAULT_UNIVERSE_SOLANA_CORE,
  STRATEGY_POD_LIBRARY,
  mandateToYaml,
} from '../data/agents.ts';
import {
  convictionTextColor,
  formatConviction,
  formatModeLabel,
  formatWeight,
  shortHash,
} from '../lib/format.ts';
import type {
  AgentId,
  AssetInput,
  DecisionRecord,
  FundMandateSpec,
  PortfolioMode,
  RebalanceCadence,
  ReplayedFundState,
  StrategyPodSpec,
} from '../types/hedgeFund.ts';

interface FlowCardData extends Record<string, unknown> {
  tierLabel: string;
  title: string;
  subtitle: string;
  metric?: string;
  metricTone?: 'teal' | 'emerald' | 'rose' | 'amber' | 'slate';
  state?: 'idle' | 'running' | 'complete' | 'halted';
  inspectType: 'mandate' | 'allocator' | 'pod' | 'analyst' | 'risk' | 'ledger';
  inspectId: string;
}

function TopologyCardNode({ data, selected }: NodeProps<Node<FlowCardData>>) {
  const borderClass =
    data.state === 'running'
      ? 'border-teal-400 shadow-[0_0_0_1px_rgba(45,212,191,0.5)]'
      : data.state === 'halted'
        ? 'border-rose-500/80'
        : selected
          ? 'border-teal-500'
          : 'border-slate-700/90 hover:border-slate-500';

  const metricColor =
    data.metricTone === 'emerald'
      ? 'text-emerald-400'
      : data.metricTone === 'rose'
        ? 'text-rose-400'
        : data.metricTone === 'amber'
          ? 'text-amber-300'
          : data.metricTone === 'teal'
            ? 'text-teal-300'
            : 'text-slate-300';

  return (
    <div className={`w-[218px] rounded-md border bg-[#0F1623] px-3 py-2.5 text-left ${borderClass}`}>
      <Handle type="target" position={Position.Top} className="!h-2 !w-2 !bg-slate-600" />
      <div className="flex items-center justify-between gap-2 text-[10px] font-mono uppercase tracking-wider text-slate-400">
        <span>{data.tierLabel}</span>
        {data.state === 'running' && <span className="text-teal-400">RUNNING</span>}
        {data.state === 'complete' && <span className="text-emerald-400">DONE</span>}
        {data.state === 'halted' && <span className="text-rose-400">HALTED</span>}
      </div>
      <div className="mt-0.5 truncate font-display text-xs font-semibold text-slate-100">
        {data.title}
      </div>
      <div className="mt-0.5 truncate text-[11px] text-slate-400">{data.subtitle}</div>
      {data.metric && (
        <div className={`mt-1.5 border-t border-slate-800 pt-1.5 font-mono text-[11px] tabular-nums ${metricColor}`}>
          {data.metric}
        </div>
      )}
      <Handle type="source" position={Position.Bottom} className="!h-2 !w-2 !bg-slate-600" />
    </div>
  );
}

const NODE_TYPES = { topologyCard: TopologyCardNode };

interface MandateFlowViewProps {
  mandates: FundMandateSpec[];
  activeFund: ReplayedFundState | null;
  assessing: boolean;
  activeAgentIds: AgentId[];
  completedAgentIds: AgentId[];
  onSaveMandate: (spec: FundMandateSpec) => Promise<FundMandateSpec>;
  onDeployFund: (payload: {
    name: string;
    mandate: FundMandateSpec;
    universe: AssetInput[];
  }) => Promise<void>;
}

export default function MandateFlowView({
  mandates,
  activeFund,
  assessing,
  activeAgentIds,
  completedAgentIds,
  onSaveMandate,
  onDeployFund,
}: MandateFlowViewProps) {
  const [selectedSlug, setSelectedSlug] = useState<string>(
    activeFund?.manifest.mandate.slug ?? mandates[0]?.slug ?? 'solana-core-multipod',
  );
  const [draft, setDraft] = useState<FundMandateSpec>(() => {
    const initial =
      mandates.find((m) => m.slug === activeFund?.manifest.mandate.slug) ?? mandates[0];
    return structuredClone(initial);
  });
  const [showYaml, setShowYaml] = useState(false);
  const [copiedYaml, setCopiedYaml] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deploying, setDeploying] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [inspectedNode, setInspectedNode] = useState<{
    type: FlowCardData['inspectType'];
    id: string;
  } | null>(null);

  const handleSelectMandate = (slug: string) => {
    const found = mandates.find((m) => m.slug === slug);
    if (!found) return;
    setSelectedSlug(slug);
    setDraft(structuredClone(found));
    setFeedback(null);
  };

  const handleCreateNewMandate = () => {
    const clone = structuredClone(mandates[0]);
    clone.slug = `custom-desk-${Date.now().toString(36).slice(-4)}`;
    clone.name = 'Custom Multi-Pod Desk';
    clone.description = 'Custom schema v2 mandate built in LongTail Fund.';
    setSelectedSlug(clone.slug);
    setDraft(clone);
    setFeedback('Drafting new mandate — edit pods & limits, then click Save Mandate.');
  };

  const handleSave = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const saved = await onSaveMandate(draft);
      setDraft(structuredClone(saved));
      setSelectedSlug(saved.slug);
      setFeedback(`Saved mandate "${saved.name}" to .longtail-data/mandates/${saved.slug}.json`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Failed to save mandate');
    } finally {
      setSaving(false);
    }
  };

  const handleDeploy = async () => {
    setDeploying(true);
    setFeedback(null);
    try {
      await onDeployFund({
        name: `${draft.name} Paper`,
        mandate: draft,
        universe: activeFund?.manifest.universe ?? DEFAULT_UNIVERSE_SOLANA_CORE,
      });
      setFeedback(`Deployed new paper fund from "${draft.name}".`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Failed to deploy fund');
    } finally {
      setDeploying(false);
    }
  };

  const updatePod = (index: number, patch: Partial<StrategyPodSpec>) => {
    setDraft((prev) => {
      const next = structuredClone(prev);
      next.strategies[index] = { ...next.strategies[index], ...patch };
      return next;
    });
  };

  const toggleAnalystInPod = (podIndex: number, agentId: AgentId) => {
    setDraft((prev) => {
      const next = structuredClone(prev);
      const pod = next.strategies[podIndex];
      const existingIdx = pod.models.findIndex((m) => m.agentId === agentId);
      if (existingIdx >= 0) {
        if (pod.models.length > 1) pod.models.splice(existingIdx, 1);
      } else {
        pod.models.push({ agentId, weight: 1.0 });
      }
      return next;
    });
  };

  const updateAnalystWeight = (podIndex: number, agentId: AgentId, weight: number) => {
    setDraft((prev) => {
      const next = structuredClone(prev);
      const model = next.strategies[podIndex].models.find((m) => m.agentId === agentId);
      if (model) model.weight = Math.max(0.1, Math.min(5, weight));
      return next;
    });
  };

  const addPodFromLibrary = (podId: string) => {
    const template = STRATEGY_POD_LIBRARY.find((p) => p.id === podId);
    if (!template) return;
    setDraft((prev) => {
      const next = structuredClone(prev);
      const suffix = next.strategies.some((s) => s.id === template.id)
        ? `-${next.strategies.length + 1}`
        : '';
      next.strategies.push({
        ...structuredClone(template),
        id: `${template.id}${suffix}`,
        name: suffix ? `${template.name} ${next.strategies.length + 1}` : template.name,
      });
      return next;
    });
  };

  const removePod = (index: number) => {
    setDraft((prev) => {
      if (prev.strategies.length <= 1) return prev;
      const next = structuredClone(prev);
      next.strategies.splice(index, 1);
      return next;
    });
  };

  // Latest decision (pending or most recent executed) if activeFund matches draft slug
  const linkedDecision: DecisionRecord | null = useMemo(() => {
    if (!activeFund) return null;
    if (activeFund.pendingDecision) return activeFund.pendingDecision;
    if (activeFund.sessions.length > 0) {
      return activeFund.sessions[activeFund.sessions.length - 1].decision;
    }
    return null;
  }, [activeFund]);

  // Build React Flow Nodes & Edges reflecting exact v2 5-tier topology
  const { nodes, edges } = useMemo(() => {
    const outNodes: Node<FlowCardData>[] = [];
    const outEdges: Edge[] = [];

    const podCount = draft.strategies.length;
    const uniqueAnalysts: AgentId[] = [];
    const analystToPods = new Map<AgentId, string[]>();
    for (const pod of draft.strategies) {
      for (const m of pod.models) {
        if (!uniqueAnalysts.includes(m.agentId)) uniqueAnalysts.push(m.agentId);
        const list = analystToPods.get(m.agentId) ?? [];
        list.push(pod.id);
        analystToPods.set(m.agentId, list);
      }
    }

    const totalWidth = Math.max(podCount, uniqueAnalysts.length, 3) * 245;
    const centerX = totalWidth / 2 - 109;

    // Tier 1: Mandate & CoinGecko Pro Data Feed
    outNodes.push({
      id: 'tier-mandate',
      type: 'topologyCard',
      position: { x: centerX, y: 12 },
      data: {
        tierLabel: 'Tier 1 · Mandate v2',
        title: draft.name,
        subtitle: `CoinGecko Pro · ${draft.rebalance} · Bench ${draft.benchmark.toUpperCase()}`,
        metric: `$${draft.capital.toLocaleString()} · ${draft.strategies.length} Strategy Pods`,
        metricTone: 'teal',
        state: assessing ? 'running' : 'idle',
        inspectType: 'mandate',
        inspectId: draft.slug,
      },
    });

    // Tier 2: CIO Scorecard Allocator
    outNodes.push({
      id: 'tier-allocator',
      type: 'topologyCard',
      position: { x: centerX, y: 145 },
      data: {
        tierLabel: 'Tier 2 · CIO Allocator',
        title: draft.allocation.enabled ? 'Dynamic t-Stat Allocator' : 'Static Mandate Slices',
        subtitle: `min_evidence=${draft.allocation.minEvidence} · slope=${draft.allocation.slope}`,
        metric: `Bounds [${draft.allocation.floor}x, ${draft.allocation.cap}x]`,
        metricTone: 'slate',
        state: 'idle',
        inspectType: 'allocator',
        inspectId: 'allocator',
      },
    });
    outEdges.push({
      id: 'e-mandate-alloc',
      source: 'tier-mandate',
      target: 'tier-allocator',
      animated: assessing,
      style: { stroke: '#334155', strokeWidth: 1.5 },
    });

    // Tier 3: Strategy Pods
    const totalSlice = draft.strategies.reduce((s, p) => s + p.weight, 0) || 1;
    const podStartX = (totalWidth - podCount * 245) / 2 + 12;
    draft.strategies.forEach((pod, idx) => {
      const x = podStartX + idx * 245;
      const stratRec = linkedDecision?.strategies.find((s) => s.podId === pod.id);
      const podHasRunning = pod.models.some((m) => activeAgentIds.includes(m.agentId));
      const podAllDone =
        completedAgentIds.length > 0 &&
        pod.models.every((m) => completedAgentIds.includes(m.agentId));

      const slicePct = ((pod.weight / totalSlice) * 100).toFixed(0);
      const activeNames = stratRec
        ? Object.entries(stratRec.blend.weights)
            .filter(([, w]) => Math.abs(w) > 1e-4)
            .map(([cid, w]) => `${linkedDecision?.snapshots[cid]?.symbol ?? cid} ${formatWeight(w, 0)}`)
            .slice(0, 2)
            .join(' · ')
        : '';

      outNodes.push({
        id: `pod-${pod.id}`,
        type: 'topologyCard',
        position: { x, y: 285 },
        data: {
          tierLabel: `Tier 3 · ${formatModeLabel(pod.mode)}`,
          title: pod.name,
          subtitle: `Slice ${slicePct}% · Gross ${(pod.grossTarget * 100).toFixed(0)}% · ${pod.models.length} analysts`,
          metric: stratRec
            ? stratRec.blend.flatReason
              ? `Flat (${stratRec.blend.flatReason})`
              : activeNames || 'Blended'
            : `Weight ${pod.weight.toFixed(2)}`,
          metricTone: stratRec?.blend.flatReason ? 'amber' : 'teal',
          state: podHasRunning ? 'running' : podAllDone ? 'complete' : 'idle',
          inspectType: 'pod',
          inspectId: pod.id,
        },
      });

      outEdges.push({
        id: `e-alloc-pod-${pod.id}`,
        source: 'tier-allocator',
        target: `pod-${pod.id}`,
        animated: podHasRunning,
        style: { stroke: podHasRunning ? '#14B8A6' : '#334155', strokeWidth: 1.5 },
      });
    });

    // Tier 4: Staffed Analysts (deduplicated across pods)
    const analystStartX = (totalWidth - uniqueAnalysts.length * 240) / 2 + 10;
    uniqueAnalysts.forEach((agentId, idx) => {
      const def = AGENT_CATALOG.find((a) => a.id === agentId);
      const isRunning = activeAgentIds.includes(agentId);
      const isDone = completedAgentIds.includes(agentId);

      // Compute avg conviction across latest decision for this analyst
      const ops =
        linkedDecision?.strategies
          .flatMap((s) => s.opinions)
          .filter((o) => o.agentId === agentId) ?? [];
      const avgConv =
        ops.length > 0 ? ops.reduce((s, o) => s + o.conviction, 0) / ops.length : null;

      outNodes.push({
        id: `analyst-${agentId}`,
        type: 'topologyCard',
        position: { x: analystStartX + idx * 240, y: 435 },
        data: {
          tierLabel: def?.flavor === 'quant_model' ? 'Quant Model' : 'LLM Investor',
          title: def?.name ?? agentId,
          subtitle: `${def?.investmentApproach === 'long_short' ? 'Long / Short' : 'Long Only'} · ${def?.role ?? ''}`,
          metric:
            avgConv !== null
              ? `Avg Conviction ${formatConviction(avgConv)}`
              : def?.focusMetrics.slice(0, 2).join(' · '),
          metricTone:
            avgConv !== null
              ? avgConv > 0.05
                ? 'emerald'
                : avgConv < -0.05
                  ? 'rose'
                  : 'slate'
              : 'slate',
          state: isRunning ? 'running' : isDone ? 'complete' : 'idle',
          inspectType: 'analyst',
          inspectId: agentId,
        },
      });

      for (const podId of analystToPods.get(agentId) ?? []) {
        outEdges.push({
          id: `e-pod-${podId}-analyst-${agentId}`,
          source: `pod-${podId}`,
          target: `analyst-${agentId}`,
          animated: isRunning,
          style: { stroke: isRunning ? '#14B8A6' : '#334155', strokeWidth: 1.3 },
        });
      }

      outEdges.push({
        id: `e-analyst-${agentId}-risk`,
        source: `analyst-${agentId}`,
        target: 'tier-risk',
        animated: assessing && isDone,
        style: { stroke: '#334155', strokeWidth: 1.2 },
      });
    });

    // Tier 5: Master Risk & Execution Cost Gate
    outNodes.push({
      id: 'tier-risk',
      type: 'topologyCard',
      position: { x: centerX - 135, y: 590 },
      data: {
        tierLabel: 'Tier 5 · Master Risk',
        title: 'Deterministic Risk & Costs',
        subtitle: `Pos <= ${(draft.risk.maxPositionPct * 100).toFixed(0)}% · Gross <= ${(draft.risk.maxGrossExposure * 100).toFixed(0)}% · DD ${(draft.risk.halveDrawdownPct * 100).toFixed(0)}%/${(draft.risk.maxDrawdownPct * 100).toFixed(0)}%`,
        metric: linkedDecision
          ? `${linkedDecision.clamps.length} clamps · ${draft.costs.spreadBps + draft.costs.feeBps}bps + √impact`
          : `${draft.costs.spreadBps}bps spread · ${draft.costs.feeBps}bps fee`,
        metricTone: linkedDecision && linkedDecision.clamps.length > 0 ? 'amber' : 'teal',
        state: 'idle',
        inspectType: 'risk',
        inspectId: 'risk',
      },
    });

    // Tier 5b: Hash-Chained Paper Ledger
    const latestSess =
      activeFund && activeFund.sessions.length > 0
        ? activeFund.sessions[activeFund.sessions.length - 1]
        : null;
    outNodes.push({
      id: 'tier-ledger',
      type: 'topologyCard',
      position: { x: centerX + 135, y: 590 },
      data: {
        tierLabel: 'Tier 5 · Paper Ledger',
        title: activeFund ? activeFund.manifest.name : 'SHA-256 Session Ledger',
        subtitle: activeFund
          ? `${activeFund.sessionCount} sessions · ${activeFund.chainVerified ? 'Chain Verified' : 'Chain Err'}`
          : 'Two-stage Assess -> Approve -> Execute',
        metric: latestSess ? `Head ${shortHash(latestSess.recordHash)}` : 'GENESIS',
        metricTone: activeFund?.control.halted ? 'rose' : 'emerald',
        state: activeFund?.control.halted ? 'halted' : 'idle',
        inspectType: 'ledger',
        inspectId: 'ledger',
      },
    });

    outEdges.push({
      id: 'e-risk-ledger',
      source: 'tier-risk',
      target: 'tier-ledger',
      animated: Boolean(activeFund?.pendingDecision),
      style: { stroke: '#14B8A6', strokeWidth: 1.6 },
    });

    return { nodes: outNodes, edges: outEdges };
  }, [draft, activeFund, linkedDecision, assessing, activeAgentIds, completedAgentIds]);

  const yamlText = useMemo(() => mandateToYaml(draft), [draft]);

  const copyYaml = () => {
    void navigator.clipboard.writeText(yamlText);
    setCopiedYaml(true);
    setTimeout(() => setCopiedYaml(false), 1800);
  };

  return (
    <div className="mx-auto max-w-[1440px] px-5 py-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Mandate v2 Builder */}
        <section className="space-y-4 lg:col-span-5">
          <div className="rounded-lg border border-slate-800 bg-[#0F1623] p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <div>
                <h1 className="font-display text-base font-semibold text-slate-100">
                  Fund Mandate Spec (v2)
                </h1>
                <p className="text-[11px] text-slate-400">
                  Configure multi-pod blends, Master Risk limits, and execution costs
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowYaml((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded border px-2.5 py-1.5 text-xs transition-colors ${
                    showYaml
                      ? 'border-teal-500 text-teal-300'
                      : 'border-slate-700 text-slate-300 hover:text-white'
                  }`}
                >
                  <Code2 className="h-3.5 w-3.5" />
                  YAML
                </button>
                <button
                  type="button"
                  onClick={handleCreateNewMandate}
                  className="inline-flex items-center gap-1 rounded border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:border-slate-500 hover:text-white"
                >
                  <Plus className="h-3.5 w-3.5" />
                  New
                </button>
              </div>
            </div>

            {/* Saved Mandate Selector */}
            <div className="flex items-center gap-2">
              <select
                value={selectedSlug}
                onChange={(e) => handleSelectMandate(e.target.value)}
                className="flex-1 rounded-md border border-slate-700 bg-[#090D16] px-3 py-2 text-xs text-slate-100 focus:border-teal-500 focus:outline-none"
              >
                {mandates.map((m) => (
                  <option key={m.slug} value={m.slug}>
                    {m.name} ({m.slug})
                  </option>
                ))}
                {!mandates.some((m) => m.slug === selectedSlug) && (
                  <option value={selectedSlug}>{draft.name} (unsaved)</option>
                )}
              </select>

              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-md bg-slate-800 px-3 py-2 text-xs font-medium text-slate-100 hover:bg-slate-700 disabled:opacity-50 whitespace-nowrap"
              >
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                Save
              </button>

              <button
                type="button"
                onClick={() => void handleDeploy()}
                disabled={deploying}
                className="inline-flex items-center gap-1.5 rounded-md bg-teal-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-teal-400 disabled:opacity-50 whitespace-nowrap"
              >
                {deploying ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Rocket className="h-3.5 w-3.5" />
                )}
                Deploy
              </button>
            </div>

            {feedback && (
              <div className="rounded border border-teal-500/35 bg-teal-950/20 px-3 py-2 text-xs text-teal-200">
                {feedback}
              </div>
            )}

            {showYaml ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span>aihf schema_version: 2 YAML Export</span>
                  <button
                    type="button"
                    onClick={copyYaml}
                    className="inline-flex items-center gap-1 text-teal-400 hover:text-teal-300"
                  >
                    {copiedYaml ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedYaml ? 'Copied' : 'Copy YAML'}
                  </button>
                </div>
                <pre className="max-h-[600px] overflow-auto rounded-md border border-slate-800 bg-[#090D16] p-3.5 font-mono text-[11px] leading-relaxed text-slate-200">
                  {yamlText}
                </pre>
              </div>
            ) : (
              <div className="max-h-[680px] space-y-5 overflow-y-auto pr-1 text-xs">
                {/* Basics */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="col-span-2">
                    <label className="text-slate-400">Mandate Name</label>
                    <input
                      type="text"
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                      className="mt-1 w-full rounded border border-slate-700 bg-[#090D16] px-2.5 py-1.5 text-slate-100 focus:border-teal-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-slate-400">Initial Capital ($)</label>
                    <input
                      type="number"
                      min={1000}
                      step={5000}
                      value={draft.capital}
                      onChange={(e) =>
                        setDraft({ ...draft, capital: Number(e.target.value) || 100_000 })
                      }
                      className="mt-1 w-full rounded border border-slate-700 bg-[#090D16] px-2.5 py-1.5 font-mono text-slate-100 focus:border-teal-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-slate-400">Rebalance Cadence</label>
                    <select
                      value={draft.rebalance}
                      onChange={(e) =>
                        setDraft({ ...draft, rebalance: e.target.value as RebalanceCadence })
                      }
                      className="mt-1 w-full rounded border border-slate-700 bg-[#090D16] px-2.5 py-1.5 text-slate-100 focus:border-teal-500 focus:outline-none"
                    >
                      <option value="daily">Daily</option>
                      <option value="weekly">Weekly</option>
                      <option value="monthly">Monthly</option>
                    </select>
                  </div>
                </div>

                {/* Strategy Pods */}
                <div className="space-y-3 border-t border-slate-800 pt-4">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-200">
                      Strategy Pods ({draft.strategies.length})
                    </span>
                    <select
                      value=""
                      onChange={(e) => {
                        if (e.target.value) addPodFromLibrary(e.target.value);
                      }}
                      className="rounded border border-slate-700 bg-[#090D16] px-2 py-1 text-[11px] text-teal-300"
                    >
                      <option value="">+ Add Pod from Library...</option>
                      {STRATEGY_POD_LIBRARY.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({formatModeLabel(p.mode)})
                        </option>
                      ))}
                    </select>
                  </div>

                  {draft.strategies.map((pod, pIdx) => (
                    <div
                      key={`${pod.id}-${pIdx}`}
                      className="rounded-md border border-slate-800 bg-[#090D16] p-3 space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <input
                          type="text"
                          value={pod.name}
                          onChange={(e) => updatePod(pIdx, { name: e.target.value })}
                          className="flex-1 bg-transparent font-semibold text-slate-100 focus:outline-none"
                        />
                        {draft.strategies.length > 1 && (
                          <button
                            type="button"
                            onClick={() => removePod(pIdx)}
                            className="text-slate-500 hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>

                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <label className="text-[11px] text-slate-500">Mode</label>
                          <select
                            value={pod.mode}
                            onChange={(e) =>
                              updatePod(pIdx, { mode: e.target.value as PortfolioMode })
                            }
                            className="mt-0.5 w-full rounded border border-slate-700 bg-[#0F1623] px-2 py-1 text-[11px] text-slate-200"
                          >
                            <option value="long_only">Long Only</option>
                            <option value="long_short">Long / Short</option>
                            <option value="dollar_neutral">Dollar Neutral</option>
                          </select>
                        </div>
                        <div>
                          <label className="text-[11px] text-slate-500">Slice Weight</label>
                          <input
                            type="number"
                            step={0.05}
                            min={0.05}
                            max={5}
                            value={pod.weight}
                            onChange={(e) =>
                              updatePod(pIdx, { weight: Number(e.target.value) || 0.5 })
                            }
                            className="mt-0.5 w-full rounded border border-slate-700 bg-[#0F1623] px-2 py-1 font-mono text-[11px] text-slate-200"
                          />
                        </div>
                        <div>
                          <label className="text-[11px] text-slate-500">Gross Target</label>
                          <input
                            type="number"
                            step={0.1}
                            min={0.2}
                            max={2}
                            value={pod.grossTarget}
                            onChange={(e) =>
                              updatePod(pIdx, { grossTarget: Number(e.target.value) || 1.0 })
                            }
                            className="mt-0.5 w-full rounded border border-slate-700 bg-[#0F1623] px-2 py-1 font-mono text-[11px] text-slate-200"
                          />
                        </div>
                      </div>

                      {/* Analyst roster toggles */}
                      <div className="space-y-1 pt-1">
                        <div className="text-[11px] text-slate-500">
                          Staffed Analysts (L/S required to open shorts):
                        </div>
                        <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                          {AGENT_CATALOG.map((ag) => {
                            const staffed = pod.models.find((m) => m.agentId === ag.id);
                            return (
                              <div
                                key={ag.id}
                                className={`flex items-center justify-between rounded border px-2 py-1 text-[11px] ${
                                  staffed
                                    ? 'border-teal-500/45 bg-teal-950/20 text-slate-100'
                                    : 'border-slate-800 text-slate-500'
                                }`}
                              >
                                <label className="flex cursor-pointer items-center gap-1.5 truncate">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(staffed)}
                                    onChange={() => toggleAnalystInPod(pIdx, ag.id)}
                                    className="accent-teal-500"
                                  />
                                  <span className="truncate">{ag.shortName}</span>
                                  <span className="font-mono text-[10px] text-slate-500">
                                    {ag.investmentApproach === 'long_short' ? 'L/S' : 'L/O'}
                                  </span>
                                </label>
                                {staffed && (
                                  <input
                                    type="number"
                                    step={0.25}
                                    min={0.25}
                                    max={4}
                                    value={staffed.weight}
                                    onChange={(e) =>
                                      updateAnalystWeight(pIdx, ag.id, Number(e.target.value) || 1)
                                    }
                                    className="w-12 rounded border border-slate-700 bg-[#090D16] px-1 text-right font-mono text-[10px] text-teal-300"
                                  />
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Master Risk Limits */}
                <div className="space-y-2.5 border-t border-slate-800 pt-4">
                  <div className="font-semibold text-slate-200">Master Risk Limits (Deterministic)</div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="text-[11px] text-slate-500">Max Position (%)</label>
                      <input
                        type="number"
                        step={5}
                        value={Math.round(draft.risk.maxPositionPct * 100)}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            risk: { ...draft.risk, maxPositionPct: Number(e.target.value) / 100 },
                          })
                        }
                        className="mt-0.5 w-full rounded border border-slate-700 bg-[#090D16] px-2 py-1 font-mono text-slate-200"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-slate-500">Max Gross Exposure (%)</label>
                      <input
                        type="number"
                        step={10}
                        value={Math.round(draft.risk.maxGrossExposure * 100)}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            risk: { ...draft.risk, maxGrossExposure: Number(e.target.value) / 100 },
                          })
                        }
                        className="mt-0.5 w-full rounded border border-slate-700 bg-[#090D16] px-2 py-1 font-mono text-slate-200"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-slate-500">Max Net Band (%)</label>
                      <input
                        type="number"
                        step={5}
                        value={
                          draft.risk.maxNetExposure !== null
                            ? Math.round(draft.risk.maxNetExposure * 100)
                            : 100
                        }
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            risk: { ...draft.risk, maxNetExposure: Number(e.target.value) / 100 },
                          })
                        }
                        className="mt-0.5 w-full rounded border border-slate-700 bg-[#090D16] px-2 py-1 font-mono text-slate-200"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-slate-500">Max ADV / Liquidity (%)</label>
                      <input
                        type="number"
                        step={1}
                        value={Math.round(draft.risk.maxAdvPct * 100)}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            risk: { ...draft.risk, maxAdvPct: Number(e.target.value) / 100 },
                          })
                        }
                        className="mt-0.5 w-full rounded border border-slate-700 bg-[#090D16] px-2 py-1 font-mono text-slate-200"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-slate-500">Drawdown Halve (%)</label>
                      <input
                        type="number"
                        step={1}
                        value={Math.round(draft.risk.halveDrawdownPct * 100)}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            risk: { ...draft.risk, halveDrawdownPct: Number(e.target.value) / 100 },
                          })
                        }
                        className="mt-0.5 w-full rounded border border-slate-700 bg-[#090D16] px-2 py-1 font-mono text-slate-200"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-slate-500">Drawdown Stop-Out (%)</label>
                      <input
                        type="number"
                        step={1}
                        value={Math.round(draft.risk.maxDrawdownPct * 100)}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            risk: { ...draft.risk, maxDrawdownPct: Number(e.target.value) / 100 },
                          })
                        }
                        className="mt-0.5 w-full rounded border border-slate-700 bg-[#090D16] px-2 py-1 font-mono text-slate-200"
                      />
                    </div>
                  </div>
                </div>

                {/* Costs & Dynamic Allocation */}
                <div className="grid grid-cols-2 gap-4 border-t border-slate-800 pt-4">
                  <div className="space-y-2">
                    <div className="font-semibold text-slate-200">Execution Costs</div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[11px] text-slate-500">Spread (bps)</label>
                        <input
                          type="number"
                          value={draft.costs.spreadBps}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              costs: { ...draft.costs, spreadBps: Number(e.target.value) || 0 },
                            })
                          }
                          className="mt-0.5 w-full rounded border border-slate-700 bg-[#090D16] px-2 py-1 font-mono text-slate-200"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] text-slate-500">Fee (bps)</label>
                        <input
                          type="number"
                          value={draft.costs.feeBps}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              costs: { ...draft.costs, feeBps: Number(e.target.value) || 0 },
                            })
                          }
                          className="mt-0.5 w-full rounded border border-slate-700 bg-[#090D16] px-2 py-1 font-mono text-slate-200"
                        />
                      </div>
                    </div>
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between font-semibold text-slate-200">
                      <span>t-Stat Allocator</span>
                      <input
                        type="checkbox"
                        checked={draft.allocation.enabled}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            allocation: { ...draft.allocation, enabled: e.target.checked },
                          })
                        }
                        className="accent-teal-500"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[11px] text-slate-500">Min Evidence</label>
                        <input
                          type="number"
                          min={2}
                          value={draft.allocation.minEvidence}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              allocation: {
                                ...draft.allocation,
                                minEvidence: Number(e.target.value) || 5,
                              },
                            })
                          }
                          className="mt-0.5 w-full rounded border border-slate-700 bg-[#090D16] px-2 py-1 font-mono text-slate-200"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] text-slate-500">Slope</label>
                        <input
                          type="number"
                          step={0.05}
                          value={draft.allocation.slope}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              allocation: {
                                ...draft.allocation,
                                slope: Number(e.target.value) || 0.25,
                              },
                            })
                          }
                          className="mt-0.5 w-full rounded border border-slate-700 bg-[#090D16] px-2 py-1 font-mono text-slate-200"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Right: Interactive 5-Tier Flow Topology Canvas */}
        <section className="flex flex-col rounded-lg border border-slate-800 bg-[#0F1623] lg:col-span-7 overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-100">
                Multi-Pod Architecture Topology
              </h2>
              <div className="text-[11px] text-slate-400">
                Mandate → CIO Allocator → Strategy Pods → Staffed Analysts → Master Risk & Paper
                Ledger · Click any node to inspect
              </div>
            </div>
            <span className="font-mono text-[11px] text-slate-400">
              {nodes.length} nodes · {edges.length} links
            </span>
          </div>

          <div className="h-[540px] w-full bg-[#090D16]">
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={NODE_TYPES}
              fitView
              fitViewOptions={{ padding: 0.16 }}
              proOptions={{ hideAttribution: true }}
              onNodeClick={(_evt, node) => {
                const d = node.data as FlowCardData;
                setInspectedNode({ type: d.inspectType, id: d.inspectId });
              }}
            >
              <Background color="#1E293B" gap={20} size={1} />
              <Controls />
            </ReactFlow>
          </div>

          {/* Node Inspector Footer */}
          <div className="border-t border-slate-800 bg-[#0F1623] p-4 text-xs min-h-[120px]">
            {!inspectedNode ? (
              <div className="text-slate-400">
                Select any node in the topology canvas to inspect its live conviction weights,
                Master Risk rules, or SHA-256 ledger state.
              </div>
            ) : inspectedNode.type === 'pod' ? (
              (() => {
                const pod = draft.strategies.find((p) => p.id === inspectedNode.id);
                const stratRec = linkedDecision?.strategies.find((s) => s.podId === inspectedNode.id);
                if (!pod) return null;
                return (
                  <div className="space-y-1.5">
                    <div className="font-semibold text-slate-100">
                      {pod.name} — {formatModeLabel(pod.mode)} (Slice {pod.weight}, Gross{' '}
                      {(pod.grossTarget * 100).toFixed(0)}%)
                    </div>
                    <div className="text-slate-400">{pod.description}</div>
                    {stratRec && (
                      <div className="pt-1 font-mono text-[11px] text-teal-300">
                        Latest Blend:{' '}
                        {stratRec.blend.flatReason
                          ? `Flat (${stratRec.blend.flatReason})`
                          : Object.entries(stratRec.blend.weights)
                              .filter(([, w]) => Math.abs(w) > 1e-4)
                              .map(
                                ([cid, w]) =>
                                  `${linkedDecision?.snapshots[cid]?.symbol ?? cid} ${formatWeight(w, 1)}`,
                              )
                              .join(' · ')}
                      </div>
                    )}
                  </div>
                );
              })()
            ) : inspectedNode.type === 'analyst' ? (
              (() => {
                const def = AGENT_CATALOG.find((a) => a.id === inspectedNode.id);
                const ops =
                  linkedDecision?.strategies
                    .flatMap((s) => s.opinions)
                    .filter((o) => o.agentId === inspectedNode.id) ?? [];
                return (
                  <div className="space-y-1.5">
                    <div className="font-semibold text-slate-100">
                      {def?.name} · {def?.role} (
                      {def?.investmentApproach === 'long_short' ? 'Long / Short' : 'Long Only'})
                    </div>
                    <div className="text-slate-400">{def?.description}</div>
                    {ops.length > 0 && (
                      <div className="flex flex-wrap gap-3 pt-1 font-mono text-[11px]">
                        {ops.slice(0, 5).map((o, i) => (
                          <span key={`${o.coinId}-${i}`} className={convictionTextColor(o.conviction)}>
                            {o.ticker}: {o.abstained ? 'ABSTAIN' : formatConviction(o.conviction)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()
            ) : inspectedNode.type === 'risk' ? (
              <div className="space-y-1">
                <div className="font-semibold text-slate-100">
                  Master Risk Engine & Almgren-Chriss Cost Model
                </div>
                <div className="font-mono text-[11px] text-slate-300">
                  Max Pos {(draft.risk.maxPositionPct * 100).toFixed(0)}% · Max Gross{' '}
                  {(draft.risk.maxGrossExposure * 100).toFixed(0)}% · Max ADV{' '}
                  {(draft.risk.maxAdvPct * 100).toFixed(1)}% · Drawdown Halve{' '}
                  {(draft.risk.halveDrawdownPct * 100).toFixed(0)}% / Stop{' '}
                  {(draft.risk.maxDrawdownPct * 100).toFixed(0)}%
                </div>
                <div className="font-mono text-[11px] text-slate-400">
                  Costs: {draft.costs.spreadBps}bps half-spread + {draft.costs.feeBps}bps fee + Y=
                  {draft.costs.impactCoefficient} × σ_daily × √(Order/ADV) · No-trade band{' '}
                  {(draft.costs.minTradePct * 100).toFixed(2)}%
                </div>
              </div>
            ) : (
              <div className="space-y-1">
                <div className="font-semibold text-slate-100">
                  {draft.name} — Dynamic Allocation & Ledger Integrity
                </div>
                <div className="font-mono text-[11px] text-slate-400">
                  weight = mandate × clip(1 + {draft.allocation.slope} × t_stat,{' '}
                  {draft.allocation.floor}, {draft.allocation.cap}) once n ≥{' '}
                  {draft.allocation.minEvidence}
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
