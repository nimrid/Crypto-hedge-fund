import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Check,
  ChevronLeft,
  ChevronRight,
  Filter,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Users,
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
import type {
  AssetInput,
  DataProvenanceEntry,
  OnchainPoolMetrics,
  SolanaMarketCoin,
  SolanaPoolDetail,
  SolanaTrendingPool,
} from '../types/hedgeFund.ts';
import { formatPct, formatUsd } from '../lib/format.ts';
import { apiFetch } from '../lib/workspace.ts';

type MarketFeedTab = 'megafilter' | 'trending' | 'new_pools' | 'top_pools' | 'ecosystem';

interface SolanaMarketsViewProps {
  activeFundName: string;
  assets: AssetInput[];
  onAddAsset: (asset: AssetInput) => void;
}

function formatAgeShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const diffMs = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diffMs) || diffMs < 0) return '—';
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 60) return `${days}d`;
  return `${Math.floor(days / 30)}mo`;
}

export default function SolanaMarketsView({
  activeFundName,
  assets,
  onAddAsset,
}: SolanaMarketsViewProps) {
  const [feedTab, setFeedTab] = useState<MarketFeedTab>('megafilter');
  const [page, setPage] = useState<number>(1);
  const [hasMore, setHasMore] = useState<boolean>(true);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [tier, setTier] = useState<'pro' | 'public'>('pro');
  const [usedFallback, setUsedFallback] = useState<boolean>(false);

  const [pools, setPools] = useState<SolanaTrendingPool[]>([]);
  const [coins, setCoins] = useState<SolanaMarketCoin[]>([]);
  const [provenance, setProvenance] = useState<DataProvenanceEntry[]>([]);
  const [filterText, setFilterText] = useState('');

  // Ecosystem Controls
  const [category, setCategory] = useState('solana-ecosystem');
  const [perPage, setPerPage] = useState(100);
  const [marketOrder, setMarketOrder] = useState('market_cap_desc');

  // Top Pools / Megafilter Controls
  const [poolSort, setPoolSort] = useState('h24_volume_usd_desc');
  const [dexFilter, setDexFilter] = useState('');
  const [minReserveUsd, setMinReserveUsd] = useState('50000');
  const [minFdvUsd, setMinFdvUsd] = useState('');
  const [maxFdvUsd, setMaxFdvUsd] = useState('');
  const [minVol24hUsd, setMinVol24hUsd] = useState('25000');
  const [maxPoolAgeHours, setMaxPoolAgeHours] = useState('');
  const [noHoneypot, setNoHoneypot] = useState(false);

  // Solana SPL Mint Direct Lookup
  const [mintInput, setMintInput] = useState('');
  const [mintLoading, setMintLoading] = useState(false);
  const [mintError, setMintError] = useState<string | null>(null);

  // Deep Pool Inspector (OHLCV + Top Whale Holders + Recent Swaps)
  const [inspectedTarget, setInspectedTarget] = useState<{
    poolAddress: string;
    mintAddress: string | null;
    symbol: string;
    name: string;
    coingeckoCoinId: string | null;
    poolSnapshot?: SolanaTrendingPool | OnchainPoolMetrics | null;
  } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [poolDetail, setPoolDetail] = useState<SolanaPoolDetail | null>(null);

  const loadFeed = useCallback(
    async (targetTab: MarketFeedTab, targetPage: number) => {
      setLoading(true);
      setError(null);
      setUsedFallback(false);
      try {
        let url = '';
        if (targetTab === 'megafilter') {
          const qs = new URLSearchParams();
          qs.set('page', String(targetPage));
          qs.set('sort', poolSort);
          if (dexFilter) qs.set('dex', dexFilter);
          if (minReserveUsd.trim()) qs.set('minReserveUsd', minReserveUsd.trim());
          if (minFdvUsd.trim()) qs.set('minFdvUsd', minFdvUsd.trim());
          if (maxFdvUsd.trim()) qs.set('maxFdvUsd', maxFdvUsd.trim());
          if (minVol24hUsd.trim()) qs.set('minVol24hUsd', minVol24hUsd.trim());
          if (maxPoolAgeHours.trim()) qs.set('maxPoolAgeHours', maxPoolAgeHours.trim());
          if (noHoneypot) qs.set('noHoneypot', 'true');
          url = `/api/markets/solana/megafilter?${qs.toString()}`;
        } else if (targetTab === 'ecosystem') {
          const qs = new URLSearchParams({
            feed: 'ecosystem',
            page: String(targetPage),
            perPage: String(perPage),
            category,
            order: marketOrder,
          });
          url = `/api/markets/solana?${qs.toString()}`;
        } else {
          const qs = new URLSearchParams({
            feed: targetTab,
            page: String(targetPage),
            sort: poolSort,
          });
          url = `/api/markets/solana?${qs.toString()}`;
        }

        const res = await apiFetch(url);
        const data = (await res.json()) as {
          tier?: 'pro' | 'public';
          hasMore?: boolean;
          usedFallback?: boolean;
          pools?: SolanaTrendingPool[];
          coins?: SolanaMarketCoin[];
          provenance?: DataProvenanceEntry[];
          error?: string;
        };
        if (!res.ok || data.error) {
          throw new Error(data.error || 'Failed to load CoinGecko Pro Solana data');
        }
        setTier(data.tier ?? 'pro');
        setHasMore(Boolean(data.hasMore));
        setUsedFallback(Boolean(data.usedFallback));
        setProvenance(data.provenance ?? []);
        if (targetTab === 'ecosystem') {
          setCoins(data.coins ?? []);
        } else {
          setPools(data.pools ?? []);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load Solana market data');
      } finally {
        setLoading(false);
      }
    },
    [
      category,
      dexFilter,
      marketOrder,
      maxFdvUsd,
      maxPoolAgeHours,
      minFdvUsd,
      minReserveUsd,
      minVol24hUsd,
      noHoneypot,
      perPage,
      poolSort,
    ],
  );

  useEffect(() => {
    void loadFeed(feedTab, page);
  }, [feedTab, page, category, perPage, marketOrder, loadFeed]);

  const handleInspectPool = async (target: {
    poolAddress: string;
    mintAddress: string | null;
    symbol: string;
    name: string;
    coingeckoCoinId: string | null;
    poolSnapshot?: SolanaTrendingPool | OnchainPoolMetrics | null;
  }) => {
    setInspectedTarget(target);
    setDetailLoading(true);
    setDetailError(null);
    setPoolDetail(null);
    try {
      const qs = target.mintAddress ? `?mint=${encodeURIComponent(target.mintAddress)}` : '';
      const res = await apiFetch(
        `/api/markets/solana/pool/${encodeURIComponent(target.poolAddress)}${qs}`,
      );
      const data = (await res.json()) as SolanaPoolDetail & { error?: string };
      if (!res.ok || data.error) {
        throw new Error(data.error || 'Failed to inspect pool');
      }
      setPoolDetail(data);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Pool inspection failed');
    } finally {
      setDetailLoading(false);
    }
  };

  const handleInspectMint = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = mintInput.trim();
    if (!trimmed) return;
    setMintLoading(true);
    setMintError(null);
    try {
      const res = await apiFetch(`/api/markets/solana-token/${encodeURIComponent(trimmed)}`);
      const data = (await res.json()) as {
        pool: OnchainPoolMetrics | null;
        tokenMeta?: { symbol: string; name: string; coingeckoCoinId?: string | null };
        error?: string;
      };
      if (!res.ok || data.error) {
        throw new Error(data.error || 'Could not inspect SPL address');
      }
      if (!data.pool) {
        setMintError('No active Solana DEX pool found for this SPL address.');
      } else {
        await handleInspectPool({
          poolAddress: data.pool.poolAddress,
          mintAddress: trimmed,
          symbol: data.tokenMeta?.symbol ?? data.pool.poolName.split('/')[0] ?? 'SPL',
          name: data.tokenMeta?.name ?? data.pool.poolName,
          coingeckoCoinId: data.tokenMeta?.coingeckoCoinId ?? null,
          poolSnapshot: data.pool,
        });
      }
    } catch (err) {
      setMintError(err instanceof Error ? err.message : 'Lookup failed');
    } finally {
      setMintLoading(false);
    }
  };

  const resolvePoolAssetId = (pool: {
    coingeckoCoinId: string | null;
    baseTokenAddress: string;
  }): string | null => {
    if (pool.coingeckoCoinId) return pool.coingeckoCoinId;
    if (pool.baseTokenAddress) return `spl:${pool.baseTokenAddress}`;
    return null;
  };

  const queryLower = filterText.trim().toLowerCase();
  const filteredPools = pools.filter(
    (p) =>
      !queryLower ||
      p.poolName.toLowerCase().includes(queryLower) ||
      p.baseTokenSymbol.toLowerCase().includes(queryLower) ||
      p.dexName.toLowerCase().includes(queryLower) ||
      p.baseTokenAddress.toLowerCase().includes(queryLower),
  );
  const filteredCoins = coins.filter(
    (c) =>
      !queryLower ||
      c.symbol.toLowerCase().includes(queryLower) ||
      c.name.toLowerCase().includes(queryLower),
  );

  const switchFeedTab = (tab: MarketFeedTab) => {
    setFeedTab(tab);
    setPage(1);
    setFilterText('');
  };

  return (
    <div className="mx-auto max-w-[1440px] px-5 py-6 space-y-5">
      {/* Header & Feed Tabs */}
      <section className="flex flex-col justify-between gap-4 border-b border-slate-800 pb-5 xl:flex-row xl:items-end">
        <div>
          <h1 className="font-display text-xl font-semibold text-slate-100">
            Solana Full Market & Long-Tail On-Chain Terminal
          </h1>
          <p className="mt-1 text-xs text-slate-400">
            CoinGecko {tier === 'pro' ? 'Pro' : 'API'} paginated ecosystem + Megafilter screener +
            OHLCV & whale holder analytics · Adding to{' '}
            <span className="text-slate-200">{activeFundName}</span> ({assets.length}/12 active —
            supports both CoinGecko IDs & DEX-only SPL tokens)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap rounded-md border border-slate-800 bg-[#0F1623] p-0.5 text-xs">
            {(
              [
                ['megafilter', 'Megafilter Screener'],
                ['trending', 'Trending Pools'],
                ['new_pools', 'New Pools'],
                ['top_pools', 'Top Pools'],
                ['ecosystem', 'Ecosystem (250/pg)'],
              ] as Array<[MarketFeedTab, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => switchFeedTab(id)}
                className={`rounded px-2.5 py-1.5 font-medium transition-colors whitespace-nowrap ${
                  feedTab === id
                    ? 'bg-slate-800 text-teal-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void loadFeed(feedTab, page)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-800 bg-[#0F1623] px-3 py-1.5 text-xs text-slate-300 transition-colors hover:border-slate-600 hover:text-white whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </section>

      {/* Direct Solana SPL Contract Lookup */}
      <section className="rounded-lg border border-slate-800 bg-[#0F1623] p-4">
        <form onSubmit={handleInspectMint} className="flex flex-col gap-3 md:flex-row md:items-center">
          <div className="shrink-0 text-xs font-medium text-slate-300">
            SPL Mint Deep Inspector
          </div>
          <input
            type="text"
            value={mintInput}
            onChange={(e) => setMintInput(e.target.value)}
            placeholder="Paste any Solana SPL mint address to load OHLCV candles, whale holders & swaps..."
            className="flex-1 rounded-md border border-slate-800 bg-[#090D16] px-3 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-teal-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={mintLoading || !mintInput.trim()}
            className="inline-flex items-center justify-center gap-1.5 rounded-md bg-slate-800 px-3.5 py-1.5 text-xs font-medium text-slate-100 transition-colors hover:bg-slate-700 disabled:opacity-45 whitespace-nowrap"
          >
            {mintLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            Inspect Mint
          </button>
        </form>
        {mintError && <div className="mt-2 text-xs text-rose-400">{mintError}</div>}
      </section>

      {/* Deep Pool & Whale Holder Inspector Drawer */}
      {inspectedTarget && (
        <section className="rounded-lg border border-teal-500/45 bg-[#0F1623] p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-3.5">
            <div>
              <div className="flex items-center gap-2.5">
                <h2 className="font-display text-base font-semibold text-slate-100">
                  {inspectedTarget.symbol} — {inspectedTarget.name}
                </h2>
                <span className="font-mono text-[11px] text-teal-300">
                  {inspectedTarget.coingeckoCoinId
                    ? `CoinGecko ID: ${inspectedTarget.coingeckoCoinId}`
                    : 'DEX-Only Solana SPL'}
                </span>
              </div>
              <div className="mt-1 font-mono text-[11px] text-slate-400">
                Pool {inspectedTarget.poolAddress.slice(0, 10)}…
                {inspectedTarget.poolAddress.slice(-6)}
                {inspectedTarget.mintAddress
                  ? ` · Mint ${inspectedTarget.mintAddress.slice(0, 10)}…${inspectedTarget.mintAddress.slice(-6)}`
                  : ''}
                {poolDetail?.top10HolderPct !== null && poolDetail?.top10HolderPct !== undefined ? (
                  <span
                    className={`ml-2 ${
                      poolDetail.top10HolderPct > 50 ? 'text-rose-400' : 'text-emerald-400'
                    }`}
                  >
                    · Top-10 Whales: {poolDetail.top10HolderPct.toFixed(1)}%
                  </span>
                ) : null}
                {poolDetail?.gtScore !== null && poolDetail?.gtScore !== undefined ? (
                  <span className="ml-2 text-slate-300">
                    · GT Score: {poolDetail.gtScore.toFixed(0)}/100
                  </span>
                ) : null}
                {poolDetail?.holderCount ? (
                  <span className="ml-2 text-slate-400">
                    · {poolDetail.holderCount.toLocaleString()} holders
                  </span>
                ) : null}
                {(poolDetail?.mintAuthority === 'yes' || poolDetail?.freezeAuthority === 'yes') && (
                  <span className="ml-2 text-rose-400">· Active Mint/Freeze Authority</span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2">
              {(() => {
                const assetId =
                  inspectedTarget.coingeckoCoinId ||
                  (inspectedTarget.mintAddress ? `spl:${inspectedTarget.mintAddress}` : null);
                const inFund = assetId ? assets.some((a) => a.id === assetId) : false;
                return assetId ? (
                  <button
                    type="button"
                    disabled={inFund || assets.length >= 12}
                    onClick={() =>
                      onAddAsset({
                        id: assetId,
                        symbol: inspectedTarget.symbol,
                        name: inspectedTarget.name,
                        solanaMint: inspectedTarget.mintAddress ?? undefined,
                        poolAddress: inspectedTarget.poolAddress,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-md bg-teal-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-teal-400 disabled:opacity-45 whitespace-nowrap"
                  >
                    {inFund ? (
                      <>
                        <Check className="h-3.5 w-3.5" /> In {activeFundName}
                      </>
                    ) : (
                      <>
                        <Plus className="h-3.5 w-3.5" /> Add to {activeFundName}
                      </>
                    )}
                  </button>
                ) : null;
              })()}
              <button
                type="button"
                onClick={() => {
                  setInspectedTarget(null);
                  setPoolDetail(null);
                }}
                className="rounded-md border border-slate-700 p-1.5 text-slate-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {detailLoading ? (
            <div className="py-8 text-center text-xs text-slate-400">
              <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin text-teal-400" />
              Loading on-chain OHLCV candles, top whale holders & recent DEX trades...
            </div>
          ) : detailError ? (
            <div className="text-xs text-rose-400">{detailError}</div>
          ) : poolDetail ? (
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
              {/* OHLCV Chart */}
              <div className="rounded-md border border-slate-800 bg-[#090D16] p-4 xl:col-span-5">
                <div className="mb-2 flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-200">
                    On-Chain OHLCV Close ({poolDetail.ohlcvTimeframe === 'day' ? 'Daily' : 'Hourly'})
                  </span>
                  <span className="font-mono text-[11px] text-slate-400">
                    {poolDetail.ohlcv.length} bars
                  </span>
                </div>
                {poolDetail.ohlcv.length < 2 ? (
                  <div className="flex h-48 items-center justify-center text-xs text-slate-500">
                    Insufficient OHLCV history yet for this pool.
                  </div>
                ) : (
                  <div className="h-48 w-full min-w-0">
                    <ResponsiveContainer width="100%" height="100%" minWidth={0} debounce={60}>
                      <AreaChart data={poolDetail.ohlcv}>
                        <defs>
                          <linearGradient id="poolOhlcvFill" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="#14B8A6" stopOpacity={0.28} />
                            <stop offset="100%" stopColor="#14B8A6" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid stroke="#1E293B" strokeDasharray="3 3" vertical={false} />
                        <XAxis
                          dataKey="date"
                          tick={{ fill: '#94A3B8', fontSize: 10 }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <YAxis
                          domain={['auto', 'auto']}
                          tick={{ fill: '#94A3B8', fontSize: 10 }}
                          axisLine={false}
                          tickLine={false}
                          tickFormatter={(v) => formatUsd(Number(v))}
                          width={64}
                        />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: '#0F1623',
                            borderColor: '#1E293B',
                            fontSize: 11,
                          }}
                          formatter={(val) => [formatUsd(Number(val)), 'Close']}
                        />
                        <Area
                          type="monotone"
                          dataKey="close"
                          stroke="#14B8A6"
                          strokeWidth={1.8}
                          fill="url(#poolOhlcvFill)"
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>

              {/* Top Whale Holders */}
              <div className="rounded-md border border-slate-800 bg-[#090D16] p-4 xl:col-span-4">
                <div className="mb-2 flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200">
                    <Users className="h-3.5 w-3.5 text-teal-400" />
                    Top Whale Holders
                  </span>
                  <span className="font-mono text-[11px] text-slate-400">
                    {poolDetail.top10HolderPct !== null
                      ? `Top 10 = ${poolDetail.top10HolderPct.toFixed(1)}%`
                      : 'N/A'}
                  </span>
                </div>
                {poolDetail.topHolders.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-500">
                    Top holder data unavailable for this token.
                  </div>
                ) : (
                  <div className="max-h-48 overflow-y-auto">
                    <table className="w-full text-left font-mono text-[11px]">
                      <thead>
                        <tr className="border-b border-slate-800 text-slate-500">
                          <th className="py-1 pr-2">#</th>
                          <th className="py-1 px-1">Wallet / Label</th>
                          <th className="py-1 px-1 text-right">Share</th>
                          <th className="py-1 pl-1 text-right">Value</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {poolDetail.topHolders.slice(0, 10).map((h) => (
                          <tr key={`${h.rank}-${h.address}`}>
                            <td className="py-1.5 pr-2 text-slate-500">{h.rank}</td>
                            <td className="py-1.5 px-1 text-slate-300 truncate max-w-[140px]">
                              {h.label ? h.label : `${h.address.slice(0, 5)}…${h.address.slice(-4)}`}
                            </td>
                            <td
                              className={`py-1.5 px-1 text-right tabular-nums ${
                                h.percentage >= 15 ? 'text-amber-300' : 'text-slate-200'
                              }`}
                            >
                              {h.percentage.toFixed(2)}%
                            </td>
                            <td className="py-1.5 pl-1 text-right tabular-nums text-slate-400">
                              {formatUsd(h.valueUsd, true)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Recent On-Chain Swaps */}
              <div className="rounded-md border border-slate-800 bg-[#090D16] p-4 xl:col-span-3">
                <div className="mb-2 flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200">
                    <Activity className="h-3.5 w-3.5 text-teal-400" />
                    Recent DEX Swaps
                  </span>
                  <span className="font-mono text-[11px] text-slate-400">
                    {poolDetail.recentTrades.length} fills
                  </span>
                </div>
                {poolDetail.recentTrades.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-500">
                    No recent swaps (&gt;$50) returned.
                  </div>
                ) : (
                  <div className="max-h-48 overflow-y-auto">
                    <table className="w-full text-left font-mono text-[11px]">
                      <thead>
                        <tr className="border-b border-slate-800 text-slate-500">
                          <th className="py-1 pr-2">Side</th>
                          <th className="py-1 px-1 text-right">Size</th>
                          <th className="py-1 pl-1 text-right">Price</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {poolDetail.recentTrades.slice(0, 15).map((tr, i) => (
                          <tr key={`${tr.txHash}-${i}`}>
                            <td
                              className={`py-1.5 pr-2 uppercase ${
                                tr.kind === 'buy' ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {tr.kind}
                            </td>
                            <td className="py-1.5 px-1 text-right tabular-nums text-slate-200">
                              {formatUsd(tr.volumeUsd, true)}
                            </td>
                            <td className="py-1.5 pl-1 text-right tabular-nums text-slate-400">
                              {formatUsd(tr.priceUsd)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : null}
        </section>
      )}

      {/* Feed-Specific Filter Toolbar */}
      <section className="rounded-lg border border-slate-800 bg-[#0F1623] p-4 space-y-3 text-xs">
        {feedTab === 'megafilter' ? (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8 items-end">
            <div>
              <label className="text-[11px] text-slate-400">Sort By</label>
              <select
                value={poolSort}
                onChange={(e) => setPoolSort(e.target.value)}
                className="mt-1 w-full rounded border border-slate-700 bg-[#090D16] px-2 py-1.5 text-slate-100"
              >
                <option value="h24_volume_usd_desc">24h Volume</option>
                <option value="h24_tx_count_desc">24h Swaps</option>
                <option value="reserve_in_usd_desc">Liquidity</option>
                <option value="pool_created_at_desc">Newest Pools</option>
              </select>
            </div>
            <div>
              <label className="text-[11px] text-slate-400">Solana DEX</label>
              <select
                value={dexFilter}
                onChange={(e) => setDexFilter(e.target.value)}
                className="mt-1 w-full rounded border border-slate-700 bg-[#090D16] px-2 py-1.5 text-slate-100"
              >
                <option value="">All Solana DEXes</option>
                <option value="raydium">Raydium</option>
                <option value="raydium-clmm">Raydium CLMM</option>
                <option value="orca">Orca</option>
                <option value="meteora">Meteora</option>
                <option value="pumpswap">PumpSwap</option>
              </select>
            </div>
            <div>
              <label className="text-[11px] text-slate-400">Min Liquidity ($)</label>
              <input
                type="number"
                value={minReserveUsd}
                onChange={(e) => setMinReserveUsd(e.target.value)}
                placeholder="50000"
                className="mt-1 w-full rounded border border-slate-700 bg-[#090D16] px-2 py-1.5 font-mono text-slate-100"
              />
            </div>
            <div>
              <label className="text-[11px] text-slate-400">Min 24h Vol ($)</label>
              <input
                type="number"
                value={minVol24hUsd}
                onChange={(e) => setMinVol24hUsd(e.target.value)}
                placeholder="25000"
                className="mt-1 w-full rounded border border-slate-700 bg-[#090D16] px-2 py-1.5 font-mono text-slate-100"
              />
            </div>
            <div>
              <label className="text-[11px] text-slate-400">Min FDV ($)</label>
              <input
                type="number"
                value={minFdvUsd}
                onChange={(e) => setMinFdvUsd(e.target.value)}
                placeholder="Any"
                className="mt-1 w-full rounded border border-slate-700 bg-[#090D16] px-2 py-1.5 font-mono text-slate-100"
              />
            </div>
            <div>
              <label className="text-[11px] text-slate-400">Max FDV ($)</label>
              <input
                type="number"
                value={maxFdvUsd}
                onChange={(e) => setMaxFdvUsd(e.target.value)}
                placeholder="Any"
                className="mt-1 w-full rounded border border-slate-700 bg-[#090D16] px-2 py-1.5 font-mono text-slate-100"
              />
            </div>
            <div>
              <label className="text-[11px] text-slate-400">Max Age (hrs)</label>
              <input
                type="number"
                value={maxPoolAgeHours}
                onChange={(e) => setMaxPoolAgeHours(e.target.value)}
                placeholder="Any"
                className="mt-1 w-full rounded border border-slate-700 bg-[#090D16] px-2 py-1.5 font-mono text-slate-100"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                <input
                  type="checkbox"
                  checked={noHoneypot}
                  onChange={(e) => setNoHoneypot(e.target.checked)}
                  className="accent-teal-500"
                />
                Good GT Score
              </label>
              <button
                type="button"
                onClick={() => {
                  setPage(1);
                  void loadFeed('megafilter', 1);
                }}
                className="inline-flex items-center justify-center gap-1.5 rounded bg-teal-500 px-3 py-1.5 font-semibold text-slate-950 hover:bg-teal-400 whitespace-nowrap"
              >
                <Filter className="h-3.5 w-3.5" />
                Screen Solana
              </button>
            </div>
          </div>
        ) : feedTab === 'ecosystem' ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <select
                value={category}
                onChange={(e) => {
                  setCategory(e.target.value);
                  setPage(1);
                }}
                className="rounded border border-slate-700 bg-[#090D16] px-2.5 py-1.5 text-slate-100"
              >
                <option value="solana-ecosystem">Solana Ecosystem (Full)</option>
                <option value="solana-meme-coins">Solana Meme Coins</option>
                <option value="depin">DePIN</option>
                <option value="artificial-intelligence">AI & Agents</option>
                <option value="decentralized-finance-defi">DeFi</option>
              </select>

              <select
                value={marketOrder}
                onChange={(e) => {
                  setMarketOrder(e.target.value);
                  setPage(1);
                }}
                className="rounded border border-slate-700 bg-[#090D16] px-2.5 py-1.5 text-slate-100"
              >
                <option value="market_cap_desc">Order: Market Cap</option>
                <option value="volume_desc">Order: 24h Volume</option>
              </select>

              <select
                value={perPage}
                onChange={(e) => {
                  setPerPage(Number(e.target.value));
                  setPage(1);
                }}
                className="rounded border border-slate-700 bg-[#090D16] px-2.5 py-1.5 font-mono text-slate-100"
              >
                <option value={50}>50 / page</option>
                <option value={100}>100 / page</option>
                <option value={250}>250 / page (Max)</option>
              </select>
            </div>

            <div className="relative w-full md:w-60">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
              <input
                type="text"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder="Filter current page..."
                className="w-full rounded border border-slate-700 bg-[#090D16] py-1.5 pl-8 pr-3 text-slate-100 placeholder:text-slate-500 focus:border-teal-500 focus:outline-none"
              />
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-slate-300">
              {feedTab === 'top_pools' && (
                <select
                  value={poolSort}
                  onChange={(e) => {
                    setPoolSort(e.target.value);
                    setPage(1);
                  }}
                  className="rounded border border-slate-700 bg-[#090D16] px-2.5 py-1.5 text-slate-100"
                >
                  <option value="h24_volume_usd_desc">Sort: 24h Volume</option>
                  <option value="h24_tx_count_desc">Sort: 24h Transactions</option>
                  <option value="reserve_in_usd_desc">Sort: Reserve Liquidity</option>
                </select>
              )}
              <span className="text-slate-400">
                Showing {filteredPools.length} Solana on-chain pools · Click{' '}
                <span className="text-slate-200">Inspect</span> for OHLCV, whale holders & swaps
              </span>
            </div>
            <div className="relative w-full md:w-60">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
              <input
                type="text"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder="Filter pool, ticker, DEX, mint..."
                className="w-full rounded border border-slate-700 bg-[#090D16] py-1.5 pl-8 pr-3 text-slate-100 placeholder:text-slate-500 focus:border-teal-500 focus:outline-none"
              />
            </div>
          </div>
        )}
      </section>

      {usedFallback && (
        <div className="rounded-lg border border-amber-500/35 bg-amber-950/20 px-4 py-2.5 text-xs text-amber-200">
          Megafilter fell back to filtered Solana Top Pools for this query.
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Main Data Table */}
      {loading ? (
        <div className="rounded-lg border border-slate-800 bg-[#0F1623] p-12 text-center text-xs text-slate-400">
          <Loader2 className="mx-auto mb-2.5 h-5 w-5 animate-spin text-teal-400" />
          Loading live CoinGecko {tier === 'pro' ? 'Pro' : 'API'} Solana data (page {page})...
        </div>
      ) : feedTab !== 'ecosystem' ? (
        <div className="overflow-x-auto rounded-lg border border-slate-800 bg-[#0F1623]">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="px-4 py-3 font-medium">Pool / DEX / Age</th>
                <th className="px-3 py-3 text-right font-medium">Price</th>
                <th className="px-3 py-3 text-right font-medium">1h</th>
                <th className="px-3 py-3 text-right font-medium">24h</th>
                <th className="px-3 py-3 text-right font-medium">24h Volume</th>
                <th className="px-3 py-3 text-right font-medium">Liquidity</th>
                <th className="px-3 py-3 text-right font-medium">FDV</th>
                <th className="px-3 py-3 text-right font-medium">Buy / Sell</th>
                <th className="px-4 py-3 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {filteredPools.map((pool) => {
                const assetId = resolvePoolAssetId(pool);
                const inFund = assetId ? assets.some((a) => a.id === assetId) : false;
                const canAdd = Boolean(assetId) && !inFund && assets.length < 6;
                return (
                  <tr key={pool.poolAddress} className="hover:bg-slate-800/30">
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <div className="font-mono font-semibold text-slate-100">{pool.poolName}</div>
                      <div className="text-[11px] text-slate-400">
                        {pool.dexName} · Age {formatAgeShort(pool.poolCreatedAt)} ·{' '}
                        {pool.coingeckoCoinId ? 'CG Listed' : 'DEX-Only SPL'}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-200 whitespace-nowrap">
                      {formatUsd(pool.priceUsd)}
                    </td>
                    <td
                      className={`px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap ${
                        (pool.priceChange1hPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {formatPct(pool.priceChange1hPct)}
                    </td>
                    <td
                      className={`px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap ${
                        pool.priceChange24hPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {formatPct(pool.priceChange24hPct)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-200 whitespace-nowrap">
                      {formatUsd(pool.volume24hUsd, true)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-200 whitespace-nowrap">
                      {formatUsd(pool.reserveUsd, true)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                      {formatUsd(pool.fdvUsd, true)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                      <span className={pool.buySellRatio >= 1 ? 'text-emerald-400' : 'text-rose-400'}>
                        {pool.buySellRatio}x
                      </span>
                      <div className="text-[10px] text-slate-500">
                        {pool.buys24h.toLocaleString()}B/{pool.sells24h.toLocaleString()}S
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            void handleInspectPool({
                              poolAddress: pool.poolAddress,
                              mintAddress: pool.baseTokenAddress || null,
                              symbol: pool.baseTokenSymbol,
                              name: pool.baseTokenName,
                              coingeckoCoinId: pool.coingeckoCoinId,
                              poolSnapshot: pool,
                            })
                          }
                          className="rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:border-slate-500 hover:text-white"
                        >
                          Inspect
                        </button>
                        <button
                          type="button"
                          disabled={!canAdd}
                          onClick={() => {
                            if (!assetId) return;
                            onAddAsset({
                              id: assetId,
                              symbol: pool.baseTokenSymbol,
                              name: pool.baseTokenName,
                              solanaMint: pool.baseTokenAddress || undefined,
                              poolAddress: pool.poolAddress,
                            });
                          }}
                          className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] transition-colors ${
                            inFund
                              ? 'border-teal-500/40 text-teal-300'
                              : 'border-slate-700 text-slate-200 hover:border-teal-500 hover:text-white disabled:opacity-40'
                          }`}
                        >
                          {inFund ? (
                            <>
                              <Check className="h-3 w-3" /> Added
                            </>
                          ) : (
                            <>
                              <Plus className="h-3 w-3" /> {pool.coingeckoCoinId ? 'Add' : 'Add SPL'}
                            </>
                          )}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-800 bg-[#0F1623]">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="px-4 py-3 font-medium">Token</th>
                <th className="px-3 py-3 text-right font-medium">Price</th>
                <th className="px-3 py-3 text-right font-medium">1h</th>
                <th className="px-3 py-3 text-right font-medium">24h</th>
                <th className="px-3 py-3 text-right font-medium">7d</th>
                <th className="px-3 py-3 text-right font-medium">30d</th>
                <th className="px-3 py-3 text-right font-medium">Market Cap</th>
                <th className="px-3 py-3 text-right font-medium">FDV / MCap</th>
                <th className="px-3 py-3 text-right font-medium">24h Volume</th>
                <th className="px-4 py-3 text-right font-medium">Fund Universe</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {filteredCoins.map((coin) => {
                const inFund = assets.some((a) => a.id === coin.id);
                const fdvRatio =
                  coin.fdv && coin.marketCap > 0 ? (coin.fdv / coin.marketCap).toFixed(2) : null;
                return (
                  <tr key={coin.id} className="hover:bg-slate-800/30">
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <div className="flex items-center gap-2.5">
                        {coin.image ? (
                          <img
                            src={coin.image}
                            alt={coin.name}
                            referrerPolicy="no-referrer"
                            className="h-5 w-5 rounded-full bg-slate-800 object-cover"
                          />
                        ) : (
                          <div className="flex h-5 w-5 items-center justify-center rounded-full bg-slate-800 font-mono text-[10px] text-slate-300">
                            {coin.symbol.slice(0, 2)}
                          </div>
                        )}
                        <div>
                          <span className="font-mono font-semibold text-slate-100">
                            {coin.symbol}
                          </span>
                          <span className="ml-2 text-slate-400">{coin.name}</span>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-200 whitespace-nowrap">
                      {formatUsd(coin.currentPrice)}
                    </td>
                    <td
                      className={`px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap ${
                        (coin.priceChange1hPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {formatPct(coin.priceChange1hPct)}
                    </td>
                    <td
                      className={`px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap ${
                        coin.priceChange24hPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {formatPct(coin.priceChange24hPct)}
                    </td>
                    <td
                      className={`px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap ${
                        (coin.priceChange7dPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {formatPct(coin.priceChange7dPct)}
                    </td>
                    <td
                      className={`px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap ${
                        (coin.priceChange30dPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {formatPct(coin.priceChange30dPct)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-200 whitespace-nowrap">
                      {formatUsd(coin.marketCap, true)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                      {fdvRatio ? `${fdvRatio}x` : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                      {formatUsd(coin.volume24h, true)}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      <button
                        type="button"
                        disabled={inFund || assets.length >= 12}
                        onClick={() =>
                          onAddAsset({
                            id: coin.id,
                            symbol: coin.symbol,
                            name: coin.name,
                            image: coin.image,
                          })
                        }
                        className={`inline-flex items-center gap-1 rounded border px-2.5 py-1 text-xs transition-colors ${
                          inFund
                            ? 'border-teal-500/40 text-teal-300'
                            : 'border-slate-700 text-slate-200 hover:border-teal-500 hover:text-white disabled:opacity-40'
                        }`}
                      >
                        {inFund ? (
                          <>
                            <Check className="h-3 w-3" /> Added
                          </>
                        ) : (
                          <>
                            <Plus className="h-3 w-3" /> Add
                          </>
                        )}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Pagination & Provenance Footer */}
      <div className="flex flex-col justify-between gap-3 border-t border-slate-800 pt-3 sm:flex-row sm:items-center">
        <div className="font-mono text-[11px] text-slate-500 truncate">
          {provenance.length > 0
            ? `Sources: ${provenance.map((p) => p.endpoint).join(' · ')}`
            : ''}
        </div>

        <div className="flex items-center gap-2 shrink-0 text-xs">
          <button
            type="button"
            disabled={page <= 1 || loading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="inline-flex items-center gap-1 rounded border border-slate-800 bg-[#0F1623] px-2.5 py-1.5 text-slate-300 hover:border-slate-600 hover:text-white disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            Prev
          </button>
          <span className="font-mono text-slate-400">Page {page}</span>
          <button
            type="button"
            disabled={!hasMore || loading}
            onClick={() => setPage((p) => p + 1)}
            className="inline-flex items-center gap-1 rounded border border-slate-800 bg-[#0F1623] px-2.5 py-1.5 text-slate-300 hover:border-slate-600 hover:text-white disabled:opacity-40"
          >
            Next
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
