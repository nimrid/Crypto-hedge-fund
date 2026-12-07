import React, { useState } from 'react';
import { Award, Scale, TrendingUp } from 'lucide-react';
import { formatModeLabel, formatPct } from '../lib/format.ts';
import type { BacktestResult, FundScorecard, ReplayedFundState } from '../types/hedgeFund.ts';
import InfoTip from './InfoTip.tsx';

interface ScorecardViewProps {
  activeFund: ReplayedFundState | null;
  latestBacktest: BacktestResult | null;
  onNavigateBacktester: () => void;
}

export default function ScorecardView({
  activeFund,
  latestBacktest,
  onNavigateBacktester,
}: ScorecardViewProps) {
  const [source, setSource] = useState<'paper' | 'backtest'>(
    activeFund && activeFund.scorecard.completedSessions >= 2
      ? 'paper'
      : latestBacktest
        ? 'backtest'
        : 'paper',
  );

  const activeScorecard: FundScorecard | null =
    source === 'backtest' ? latestBacktest?.scorecard ?? null : activeFund?.scorecard ?? null;

  const allocPolicy = activeFund?.manifest.mandate.allocation;

  return (
    <div className="mx-auto max-w-[1380px] px-6 py-7 space-y-6">
      {/* Header */}
      <section className="flex flex-col justify-between gap-4 border-b border-slate-800 pb-5 md:flex-row md:items-end">
        <div>
          <h1 className="font-display text-xl font-semibold text-slate-100">
            Scorecard & Dynamic t-Stat Allocation
          </h1>
          <p className="mt-1 text-xs text-slate-400">
            Performance attribution across Strategy Pods & Staffed Analysts · Capital weights
            adjust strictly from historical t-statistics once minimum evidence is reached
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex rounded-md border border-slate-800 bg-[#0F1623] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setSource('paper')}
              className={`rounded px-3 py-1.5 font-medium transition-colors whitespace-nowrap ${
                source === 'paper'
                  ? 'bg-slate-800 text-teal-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Active Paper Fund ({activeFund?.sessionCount ?? 0} runs)
            </button>
            <button
              type="button"
              onClick={() => setSource('backtest')}
              disabled={!latestBacktest}
              className={`rounded px-3 py-1.5 font-medium transition-colors whitespace-nowrap disabled:opacity-40 ${
                source === 'backtest'
                  ? 'bg-slate-800 text-teal-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Latest Backtest {latestBacktest ? `(${latestBacktest.summary.days}d)` : '(None)'}
            </button>
          </div>
        </div>
      </section>

      {/* Formula & Evidence Warm-up Banner */}
      <section className="rounded-lg border border-slate-800 bg-[#0F1623] p-4 flex flex-col justify-between gap-3 md:flex-row md:items-center text-xs">
        <div className="flex items-start gap-3">
          <Scale className="mt-0.5 h-4 w-4 shrink-0 text-teal-400" />
          <div>
            <div className="font-mono text-slate-100">
              allocated_weight = mandate_weight × clip(1 + slope × t_stat, floor, cap)
            </div>
            <div className="mt-0.5 text-slate-400">
              {allocPolicy
                ? `Active Mandate Policy: slope=${allocPolicy.slope} · floor=${allocPolicy.floor}x · cap=${allocPolicy.cap}x · min_evidence=${allocPolicy.minEvidence} graded dates`
                : 'Dynamic allocator holds mandate weights at 1.00x until minimum graded evidence is met.'}
            </div>
          </div>
        </div>

        {activeScorecard && (
          <div className="shrink-0 font-mono text-xs tabular-nums text-slate-300">
            Graded Sessions:{' '}
            <span
              className={
                activeScorecard.completedSessions >= activeScorecard.minEvidence
                  ? 'text-emerald-400 font-semibold'
                  : 'text-amber-300 font-semibold'
              }
            >
              {activeScorecard.completedSessions} / {activeScorecard.minEvidence}
            </span>
          </div>
        )}
      </section>

      {!activeScorecard ? (
        <div className="rounded-lg border border-slate-800 bg-[#0F1623] p-12 text-center text-xs text-slate-400 space-y-3">
          <div>No scorecard data available for the selected source yet.</div>
          <button
            type="button"
            onClick={onNavigateBacktester}
            className="rounded-md bg-teal-500 px-3.5 py-2 font-semibold text-slate-950 hover:bg-teal-400"
          >
            Run a Multi-Pod Backtest to Grade Pods & Analysts
          </button>
        </div>
      ) : (
        <>
          {/* Strategy Pod Attribution Table */}
          <section className="rounded-lg border border-slate-800 bg-[#0F1623] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-teal-400" />
                <h2 className="font-display text-sm font-semibold text-slate-100">
                  Strategy Pod Attribution & Capital Allocation
                </h2>
              </div>
              <span className="font-mono text-[11px] text-slate-400">
                As of {new Date(activeScorecard.asOf).toLocaleString()}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="py-2.5 pr-3 font-medium">Strategy Pod</th>
                    <th className="py-2.5 px-2 font-medium">Mode</th>
                    <th className="py-2.5 px-2 text-right font-medium">Periods</th>
                    <th className="py-2.5 px-2 text-right font-medium">Cum. Return</th>
                    <th className="py-2.5 px-2 text-right font-medium">Mean / Period</th>
                    <th className="py-2.5 px-2 text-right font-medium">
                      <InfoTip label="Sharpe" text="Risk-adjusted return per unit of volatility. Higher means steadier returns." />
                    </th>
                    <th className="py-2.5 px-2 text-right font-medium">
                      <InfoTip label="t-Stat" text="Statistical confidence that a pod's returns are real skill rather than luck. Drives dynamic capital scaling." />
                    </th>
                    <th className="py-2.5 px-2 text-right font-medium">Mandate Slice</th>
                    <th className="py-2.5 pl-2 text-right font-medium">Allocated Slice (Mult)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {activeScorecard.strategies.map((st) => (
                    <tr key={st.podId} className="hover:bg-slate-800/30">
                      <td className="py-2.5 pr-3 font-semibold text-slate-100 whitespace-nowrap">
                        {st.podName}
                      </td>
                      <td className="py-2.5 px-2 text-slate-400 whitespace-nowrap">
                        {formatModeLabel(st.mode)}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                        {st.nPeriods}
                      </td>
                      <td
                        className={`py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
                          st.cumulativeReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {formatPct(st.cumulativeReturnPct)}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                        {st.meanPeriodReturnPct !== null
                          ? formatPct(st.meanPeriodReturnPct, 2)
                          : '—'}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-200 whitespace-nowrap">
                        {st.sharpe !== null ? st.sharpe.toFixed(2) : '—'}
                      </td>
                      <td
                        className={`py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
                          st.tStat !== null
                            ? st.tStat >= 0
                              ? 'text-emerald-400'
                              : 'text-rose-400'
                            : 'text-slate-500'
                        }`}
                      >
                        {st.tStat !== null ? `${st.tStat >= 0 ? '+' : ''}${st.tStat.toFixed(2)}` : '—'}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                        {(st.mandateSliceWeight * 100).toFixed(1)}%
                      </td>
                      <td className="py-2.5 pl-2 text-right font-mono tabular-nums whitespace-nowrap">
                        <span className="font-semibold text-teal-300">
                          {(st.allocatedSliceWeight * 100).toFixed(1)}%
                        </span>{' '}
                        <span className="text-slate-400">
                          ({st.allocatedMultiplier.toFixed(2)}x
                          {st.activeInAllocator ? '' : ' warm-up'})
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Analyst Leaderboard Table */}
          <section className="rounded-lg border border-slate-800 bg-[#0F1623] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Award className="h-4 w-4 text-teal-400" />
                <h2 className="font-display text-sm font-semibold text-slate-100">
                  Analyst Skill Leaderboard (Hit Rate & Cross-Sectional IC)
                </h2>
              </div>
              <span className="text-[11px] text-slate-400">
                Sorted by Information Coefficient t-statistic
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="py-2.5 pr-3 font-medium">Analyst</th>
                    <th className="py-2.5 px-2 font-medium">Type</th>
                    <th className="py-2.5 px-2 text-right font-medium">Dates / Calls</th>
                    <th className="py-2.5 px-2 text-right font-medium">Hit Rate</th>
                    <th className="py-2.5 px-2 text-right font-medium">Mean Signed Ret</th>
                    <th className="py-2.5 px-2 text-right font-medium">
                      <InfoTip label="Mean IC" text="Information Coefficient: how accurately an analyst's bullish/bearish conviction ranks future winners vs losers." />
                    </th>
                    <th className="py-2.5 px-2 text-right font-medium">
                      <InfoTip label="IC t-Stat" text="Consistency of an analyst's ranking skill across sessions. Higher t-Stat increases their vote weight." />
                    </th>
                    <th className="py-2.5 pl-2 text-right font-medium">Live Multiplier</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {activeScorecard.analysts.map((an) => (
                    <tr key={an.agentId} className="hover:bg-slate-800/30">
                      <td className="py-2.5 pr-3 whitespace-nowrap">
                        <div className="font-semibold text-slate-100">{an.agentName}</div>
                      </td>
                      <td className="py-2.5 px-2 text-slate-400 whitespace-nowrap">
                        {an.flavor === 'quant_model' ? 'Quant' : 'LLM'} ·{' '}
                        {an.investmentApproach === 'long_short' ? 'L/S' : 'L/O'}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                        {an.nDates} / {an.nPredictions}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-200 whitespace-nowrap">
                        {an.hitRatePct !== null ? `${an.hitRatePct.toFixed(1)}%` : '—'}
                      </td>
                      <td
                        className={`py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
                          (an.meanSignedReturnPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {an.meanSignedReturnPct !== null
                          ? formatPct(an.meanSignedReturnPct, 2)
                          : '—'}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-200 whitespace-nowrap">
                        {an.meanIc !== null ? an.meanIc.toFixed(3) : '—'}
                      </td>
                      <td
                        className={`py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
                          an.icTStat !== null
                            ? an.icTStat >= 0
                              ? 'text-emerald-400'
                              : 'text-rose-400'
                            : 'text-slate-500'
                        }`}
                      >
                        {an.icTStat !== null
                          ? `${an.icTStat >= 0 ? '+' : ''}${an.icTStat.toFixed(2)}`
                          : '—'}
                      </td>
                      <td className="py-2.5 pl-2 text-right font-mono tabular-nums whitespace-nowrap">
                        <span
                          className={
                            an.activeInAllocator
                              ? an.allocatedMultiplier >= 1
                                ? 'text-teal-300 font-semibold'
                                : 'text-amber-300 font-semibold'
                              : 'text-slate-400'
                          }
                        >
                          {an.allocatedMultiplier.toFixed(2)}x
                        </span>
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
