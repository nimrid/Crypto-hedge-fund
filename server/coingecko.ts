import type {
  DataProvenanceEntry,
  DerivativesMetrics,
  GlobalMacroSnapshot,
  OnchainPoolMetrics,
  PricePoint,
  SolanaMarketCoin,
  SolanaOhlcvCandle,
  SolanaPoolDetail,
  SolanaPoolTrade,
  SolanaTopHolder,
  SolanaTrendingPool,
  TokenMarketSnapshot,
} from '../src/types/hedgeFund.ts';

const PRO_BASE_URL = 'https://pro-api.coingecko.com/api/v3';
const PUBLIC_BASE_URL = 'https://api.coingecko.com/api/v3';
const GECKOTERMINAL_PUBLIC_BASE = 'https://api.geckoterminal.com/api/v2';

const ALLOWED_HOSTS = new Set([
  'pro-api.coingecko.com',
  'api.coingecko.com',
  'api.geckoterminal.com',
]);

const STANDARD_COIN_ID_REGEX = /^[a-z0-9-]{1,64}$/;
const SOLANA_ADDRESS_REGEX = /^[1-9A-HJ-NP-Za-km-z]{32,48}$/;
const SPL_SYNTHETIC_ID_REGEX = /^spl:([1-9A-HJ-NP-Za-km-z]{32,48})$/;

const ALLOWED_SOLANA_CATEGORIES = new Set([
  'solana-ecosystem',
  'solana-meme-coins',
  'depin',
  'artificial-intelligence',
  'decentralized-finance-defi',
]);

const ALLOWED_MARKET_ORDERS = new Set(['market_cap_desc', 'volume_desc', 'market_cap_asc']);

const ALLOWED_POOL_SORTS = new Set([
  'h24_volume_usd_desc',
  'h24_tx_count_desc',
  'reserve_in_usd_desc',
  'pool_created_at_desc',
]);

const ALLOWED_SOLANA_DEXES = new Set([
  'raydium',
  'raydium-clmm',
  'orca',
  'meteora',
  'pumpswap',
  'pump-fun',
  'fluxbeam',
]);

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const responseCache = new Map<string, CacheEntry<unknown>>();

export function hasCoinGeckoProKey(): boolean {
  const key = process.env.COINGECKO_API_KEY?.trim();
  return Boolean(key && key.length > 8 && key !== 'MY_COINGECKO_PRO_API_KEY');
}

export function getCoinGeckoTier(): 'pro' | 'public' {
  return hasCoinGeckoProKey() ? 'pro' : 'public';
}

export function extractSplMintFromCoinId(id: string): string | null {
  const match = SPL_SYNTHETIC_ID_REGEX.exec(id);
  return match ? match[1] : null;
}

export function isValidCoinId(id: string): boolean {
  return STANDARD_COIN_ID_REGEX.test(id) || SPL_SYNTHETIC_ID_REGEX.test(id);
}

export function isValidSolanaAddress(address: string): boolean {
  return SOLANA_ADDRESS_REGEX.test(address);
}

function getCached<T>(key: string): T | null {
  const entry = responseCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    responseCache.delete(key);
    return null;
  }
  return entry.data as T;
}

function setCached<T>(key: string, data: T, ttlMs: number): void {
  if (responseCache.size > 400) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey) responseCache.delete(oldestKey);
  }
  responseCache.set(key, { data, expiresAt: Date.now() + ttlMs });
}

async function safeFetchJson<T>(
  urlStr: string,
  headers: Record<string, string>,
  ttlMs = 60_000,
): Promise<T> {
  const parsed = new URL(urlStr);
  if (parsed.protocol !== 'https:' || !ALLOWED_HOSTS.has(parsed.hostname)) {
    throw new Error(`Disallowed CoinGecko upstream host: ${parsed.hostname}`);
  }

  const cacheKey = `${parsed.hostname}${parsed.pathname}${parsed.search}`;
  const cached = getCached<T>(cacheKey);
  if (cached !== null) {
    return cached;
  }

  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 14_000);
      const res = await fetch(urlStr, {
        headers: {
          accept: 'application/json',
          ...headers,
        },
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (res.status === 429 && attempt < 2) {
        await new Promise((r) => setTimeout(r, 900 * (attempt + 1)));
        continue;
      }

      if (!res.ok) {
        const bodyText = await res.text().catch(() => '');
        throw new Error(
          `CoinGecko API HTTP ${res.status} on ${parsed.pathname}: ${bodyText.slice(0, 180)}`,
        );
      }

      const data = (await res.json()) as T;
      setCached(cacheKey, data, ttlMs);
      return data;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
      }
    }
  }

  throw lastError ?? new Error('Failed to fetch CoinGecko data');
}

function buildCoinGeckoRequest(pathAndQuery: string): {
  url: string;
  headers: Record<string, string>;
  tier: 'pro' | 'public';
  displayEndpoint: string;
} {
  if (hasCoinGeckoProKey()) {
    return {
      url: `${PRO_BASE_URL}${pathAndQuery}`,
      headers: { 'x-cg-pro-api-key': process.env.COINGECKO_API_KEY!.trim() },
      tier: 'pro',
      displayEndpoint: `GET /api/v3${pathAndQuery}`,
    };
  }
  return {
    url: `${PUBLIC_BASE_URL}${pathAndQuery}`,
    headers: {},
    tier: 'public',
    displayEndpoint: `GET /api/v3${pathAndQuery}`,
  };
}

function buildOnchainRequest(onchainPathAndQuery: string): {
  url: string;
  headers: Record<string, string>;
  tier: 'pro' | 'public';
  displayEndpoint: string;
} {
  if (hasCoinGeckoProKey()) {
    return {
      url: `${PRO_BASE_URL}/onchain${onchainPathAndQuery}`,
      headers: { 'x-cg-pro-api-key': process.env.COINGECKO_API_KEY!.trim() },
      tier: 'pro',
      displayEndpoint: `GET /api/v3/onchain${onchainPathAndQuery}`,
    };
  }
  return {
    url: `${GECKOTERMINAL_PUBLIC_BASE}${onchainPathAndQuery}`,
    headers: {},
    tier: 'public',
    displayEndpoint: `GET /onchain${onchainPathAndQuery}`,
  };
}

function toNum(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

// ---------- Live Batched Mark-to-Market Prices (/simple/price + /onchain/simple) ----------

export async function fetchLiveSimplePrices(
  coinIds: string[],
  solanaMints?: Record<string, string | undefined>,
): Promise<{
  prices: Record<string, number>;
  changes24h: Record<string, number>;
  fetchedAt: string;
}> {
  const valid = Array.from(new Set(coinIds.filter(isValidCoinId)));
  const prices: Record<string, number> = {};
  const changes24h: Record<string, number> = {};
  const fetchedAt = new Date().toISOString();
  if (valid.length === 0) return { prices, changes24h, fetchedAt };

  const standardIds = valid.filter((id) => !extractSplMintFromCoinId(id));
  const splEntries: Array<{ id: string; mint: string }> = [];
  for (const id of valid) {
    const splMint = extractSplMintFromCoinId(id);
    if (splMint) {
      splEntries.push({ id, mint: splMint });
    } else if (solanaMints?.[id] && isValidSolanaAddress(solanaMints[id]!)) {
      splEntries.push({ id, mint: solanaMints[id]! });
    }
  }

  await Promise.all([
    standardIds.length > 0
      ? (async () => {
          try {
            const path = `/simple/price?ids=${encodeURIComponent(standardIds.join(','))}&vs_currencies=usd&include_24hr_change=true`;
            const req = buildCoinGeckoRequest(path);
            const raw = await safeFetchJson<
              Record<string, { usd?: number; usd_24h_change?: number }>
            >(req.url, req.headers, 8_000);
            for (const id of standardIds) {
              const p = toNum(raw[id]?.usd);
              if (p && p > 0) prices[id] = p;
              const c = toNum(raw[id]?.usd_24h_change);
              if (c !== null) changes24h[id] = c;
            }
          } catch {
            // Non-fatal; caller falls back to last session marks
          }
        })()
      : Promise.resolve(),

    splEntries.length > 0
      ? (async () => {
          try {
            const mints = Array.from(new Set(splEntries.map((e) => e.mint))).slice(0, 30);
            const path = `/simple/networks/solana/token_price/${encodeURIComponent(mints.join(','))}?include_24hr_price_change=true`;
            const req = buildOnchainRequest(path);
            const raw = await safeFetchJson<{
              data?: {
                attributes?: {
                  token_prices?: Record<string, string | number>;
                  h24_price_change_percentage?: Record<string, string | number>;
                };
              };
            }>(req.url, req.headers, 8_000);
            const tokenPrices = raw.data?.attributes?.token_prices ?? {};
            const tokenChanges = raw.data?.attributes?.h24_price_change_percentage ?? {};
            for (const entry of splEntries) {
              const p = toNum(tokenPrices[entry.mint]);
              if (p && p > 0 && !prices[entry.id]) prices[entry.id] = p;
              const c = toNum(tokenChanges[entry.mint]);
              if (c !== null && changes24h[entry.id] === undefined) changes24h[entry.id] = c;
            }
          } catch {
            // Non-fatal
          }
        })()
      : Promise.resolve(),
  ]);

  return { prices, changes24h, fetchedAt };
}

// ---------- Global Crypto Macro Regime (/global) ----------

export async function fetchGlobalMacro(): Promise<{
  macro: GlobalMacroSnapshot | null;
  provenance: DataProvenanceEntry | null;
}> {
  const req = buildCoinGeckoRequest('/global');
  try {
    const raw = await safeFetchJson<{
      data?: {
        total_market_cap?: Record<string, number>;
        total_volume?: Record<string, number>;
        market_cap_percentage?: Record<string, number>;
        market_cap_change_percentage_24h_usd?: number;
      };
    }>(req.url, req.headers, 180_000);

    const d = raw.data;
    if (!d) return { macro: null, provenance: null };

    const change24h = toNum(d.market_cap_change_percentage_24h_usd) ?? 0;
    const regime: GlobalMacroSnapshot['regime'] =
      change24h >= 1.25 ? 'risk_on' : change24h <= -1.25 ? 'risk_off' : 'neutral';

    const macro: GlobalMacroSnapshot = {
      totalMarketCapUsd: toNum(d.total_market_cap?.usd) ?? 0,
      totalVolume24hUsd: toNum(d.total_volume?.usd) ?? 0,
      marketCapChange24hPct: Number(change24h.toFixed(2)),
      btcDominancePct: Number((toNum(d.market_cap_percentage?.btc) ?? 0).toFixed(2)),
      ethDominancePct: Number((toNum(d.market_cap_percentage?.eth) ?? 0).toFixed(2)),
      solDominancePct:
        d.market_cap_percentage?.sol !== undefined
          ? Number((toNum(d.market_cap_percentage.sol) ?? 0).toFixed(2))
          : null,
      regime,
      fetchedAt: new Date().toISOString(),
    };

    return {
      macro,
      provenance: {
        endpoint: req.displayEndpoint,
        tier: req.tier,
        fetchedAt: macro.fetchedAt,
        summary: `Global crypto cap $${(macro.totalMarketCapUsd / 1e12).toFixed(2)}T (${macro.marketCapChange24hPct >= 0 ? '+' : ''}${macro.marketCapChange24hPct}% 24h, BTC.D ${macro.btcDominancePct}%, ${macro.regime})`,
      },
    };
  } catch {
    return { macro: null, provenance: null };
  }
}

// ---------- Perpetual Derivatives Funding Rate & Open Interest (/derivatives) ----------

export async function fetchDerivativesMap(): Promise<{
  byCoinOrSymbol: Map<string, DerivativesMetrics>;
  provenance: DataProvenanceEntry | null;
}> {
  const req = buildCoinGeckoRequest('/derivatives');
  const byCoinOrSymbol = new Map<string, DerivativesMetrics>();
  try {
    const raw = await safeFetchJson<Array<Record<string, unknown>>>(req.url, req.headers, 180_000);
    const acc = new Map<
      string,
      {
        totalOi: number;
        weightedFundingSum: number;
        fundingWeightSum: number;
        totalVol: number;
        count: number;
      }
    >();

    for (const row of raw) {
      if (String(row.contract_type ?? '').toLowerCase() !== 'perpetual') continue;
      const oi = toNum(row.open_interest) ?? 0;
      const vol = toNum(row.volume_24h) ?? 0;
      const funding = toNum(row.funding_rate);
      if (oi <= 0 && vol <= 0) continue;

      const keys: string[] = [];
      if (typeof row.coin_id === 'string' && row.coin_id.trim()) {
        keys.push(row.coin_id.trim().toLowerCase());
      }
      if (typeof row.index_id === 'string' && row.index_id.trim()) {
        keys.push(`sym:${row.index_id.trim().toUpperCase()}`);
      }

      for (const k of keys) {
        const cur = acc.get(k) ?? {
          totalOi: 0,
          weightedFundingSum: 0,
          fundingWeightSum: 0,
          totalVol: 0,
          count: 0,
        };
        cur.totalOi += oi;
        cur.totalVol += vol;
        cur.count += 1;
        if (funding !== null && Math.abs(funding) < 10) {
          const w = oi > 0 ? oi : Math.max(1, vol);
          cur.weightedFundingSum += funding * w;
          cur.fundingWeightSum += w;
        }
        acc.set(k, cur);
      }
    }

    for (const [k, v] of acc.entries()) {
      const avgFundingPct =
        v.fundingWeightSum > 0 ? Number((v.weightedFundingSum / v.fundingWeightSum).toFixed(4)) : 0;
      const crowdingBias: DerivativesMetrics['crowdingBias'] =
        avgFundingPct >= 0.03
          ? 'long_crowded'
          : avgFundingPct <= -0.015
            ? 'short_crowded'
            : 'balanced';
      byCoinOrSymbol.set(k, {
        openInterestUsd: Math.round(v.totalOi),
        fundingRatePct: avgFundingPct,
        perpVolume24hUsd: Math.round(v.totalVol),
        contractsCount: v.count,
        crowdingBias,
      });
    }

    return {
      byCoinOrSymbol,
      provenance: {
        endpoint: req.displayEndpoint,
        tier: req.tier,
        fetchedAt: new Date().toISOString(),
        summary: `Aggregated perpetual funding rates & open interest across ${raw.length} derivative contracts`,
      },
    };
  } catch {
    return { byCoinOrSymbol, provenance: null };
  }
}

// ---------- Paginated Full Solana Ecosystem Markets ----------

export async function fetchSolanaEcosystemMarkets(options: {
  page?: number;
  perPage?: number;
  category?: string;
  order?: string;
} = {}): Promise<{
  coins: SolanaMarketCoin[];
  page: number;
  perPage: number;
  category: string;
  order: string;
  hasMore: boolean;
  provenance: DataProvenanceEntry;
}> {
  const page = Math.min(20, Math.max(1, Math.round(Number(options.page) || 1)));
  const perPage = Math.min(250, Math.max(10, Math.round(Number(options.perPage) || 100)));
  const category = ALLOWED_SOLANA_CATEGORIES.has(String(options.category))
    ? String(options.category)
    : 'solana-ecosystem';
  const order = ALLOWED_MARKET_ORDERS.has(String(options.order))
    ? String(options.order)
    : 'market_cap_desc';

  const path = `/coins/markets?vs_currency=usd&category=${encodeURIComponent(category)}&order=${encodeURIComponent(order)}&per_page=${perPage}&page=${page}&sparkline=false&price_change_percentage=1h,24h,7d,30d`;
  const req = buildCoinGeckoRequest(path);
  const raw = await safeFetchJson<Array<Record<string, unknown>>>(req.url, req.headers, 90_000);

  const coins: SolanaMarketCoin[] = raw.map((c) => ({
    id: String(c.id ?? ''),
    symbol: String(c.symbol ?? '').toUpperCase(),
    name: String(c.name ?? ''),
    image: typeof c.image === 'string' ? c.image : '',
    currentPrice: toNum(c.current_price) ?? 0,
    marketCap: toNum(c.market_cap) ?? 0,
    marketCapRank: toNum(c.market_cap_rank),
    fdv: toNum(c.fully_diluted_valuation),
    volume24h: toNum(c.total_volume) ?? 0,
    priceChange1hPct: toNum(c.price_change_percentage_1h_in_currency),
    priceChange24hPct: toNum(c.price_change_percentage_24h) ?? 0,
    priceChange7dPct: toNum(c.price_change_percentage_7d_in_currency),
    priceChange30dPct: toNum(c.price_change_percentage_30d_in_currency),
    circulatingSupply: toNum(c.circulating_supply),
    totalSupply: toNum(c.total_supply),
  }));

  return {
    coins,
    page,
    perPage,
    category,
    order,
    hasMore: coins.length >= perPage,
    provenance: {
      endpoint: req.displayEndpoint,
      tier: req.tier,
      fetchedAt: new Date().toISOString(),
      summary: `Fetched ${coins.length} ${category} tokens (page ${page}, ${perPage}/page)`,
    },
  };
}

// ---------- Shared On-Chain Solana Pool List Parser ----------

interface OnchainPoolRawResponse {
  data?: Array<{
    id: string;
    attributes: Record<string, unknown>;
    relationships?: Record<string, { data?: { id?: string } }>;
  }>;
  included?: Array<{
    id: string;
    type: string;
    attributes: Record<string, unknown>;
  }>;
}

function parseOnchainPoolsResponse(raw: OnchainPoolRawResponse): SolanaTrendingPool[] {
  const includedMap = new Map<string, Record<string, unknown>>();
  for (const item of raw.included ?? []) {
    includedMap.set(`${item.type}:${item.id}`, item.attributes);
  }

  return (raw.data ?? []).map((pool) => {
    const attrs = pool.attributes ?? {};
    const baseTokenId = pool.relationships?.base_token?.data?.id ?? '';
    const dexId = pool.relationships?.dex?.data?.id ?? '';
    const baseTokenAttrs = includedMap.get(`token:${baseTokenId}`) ?? {};
    const dexAttrs = includedMap.get(`dex:${dexId}`) ?? {};

    const txObj = (attrs.transactions as Record<string, { buys?: number; sells?: number }>) ?? {};
    const h24Tx = txObj.h24 ?? {};
    const buys24h = toNum(h24Tx.buys) ?? 0;
    const sells24h = toNum(h24Tx.sells) ?? 0;
    const volObj = (attrs.volume_usd as Record<string, unknown>) ?? {};
    const chgObj = (attrs.price_change_percentage as Record<string, unknown>) ?? {};

    const baseAddress =
      typeof baseTokenAttrs.address === 'string'
        ? baseTokenAttrs.address
        : baseTokenId.replace(/^solana_/, '');

    return {
      poolAddress: String(attrs.address ?? ''),
      poolName: String(attrs.name ?? 'SOL Pool'),
      dexName: String(dexAttrs.name ?? dexId ?? 'Solana DEX'),
      baseTokenSymbol: String(
        baseTokenAttrs.symbol ?? String(attrs.name ?? '').split('/')[0] ?? '',
      )
        .trim()
        .toUpperCase(),
      baseTokenName: String(baseTokenAttrs.name ?? attrs.name ?? 'Unknown SPL'),
      baseTokenAddress: baseAddress,
      coingeckoCoinId:
        typeof baseTokenAttrs.coingecko_coin_id === 'string' && baseTokenAttrs.coingecko_coin_id
          ? baseTokenAttrs.coingecko_coin_id
          : null,
      priceUsd: toNum(attrs.base_token_price_usd) ?? 0,
      priceChange1hPct: toNum(chgObj.h1),
      priceChange24hPct: toNum(chgObj.h24) ?? 0,
      volume24hUsd: toNum(volObj.h24) ?? 0,
      reserveUsd: toNum(attrs.reserve_in_usd) ?? 0,
      fdvUsd: toNum(attrs.fdv_usd),
      buys24h,
      sells24h,
      buySellRatio:
        sells24h > 0 ? Number((buys24h / sells24h).toFixed(2)) : buys24h > 0 ? buys24h : 1,
      txCount24h: buys24h + sells24h,
      poolCreatedAt:
        typeof attrs.pool_created_at === 'string' ? attrs.pool_created_at : null,
    };
  });
}

export async function fetchSolanaTrendingPools(page = 1): Promise<{
  pools: SolanaTrendingPool[];
  page: number;
  provenance: DataProvenanceEntry;
}> {
  const safePage = Math.min(10, Math.max(1, Math.round(page)));
  const path = `/networks/solana/trending_pools?include=base_token,quote_token,dex&page=${safePage}`;
  const req = buildOnchainRequest(path);
  const raw = await safeFetchJson<OnchainPoolRawResponse>(req.url, req.headers, 60_000);
  const pools = parseOnchainPoolsResponse(raw);
  return {
    pools,
    page: safePage,
    provenance: {
      endpoint: req.displayEndpoint,
      tier: req.tier,
      fetchedAt: new Date().toISOString(),
      summary: `Fetched ${pools.length} Solana trending DEX pools (page ${safePage})`,
    },
  };
}

export async function fetchSolanaNewPools(page = 1): Promise<{
  pools: SolanaTrendingPool[];
  page: number;
  provenance: DataProvenanceEntry;
}> {
  const safePage = Math.min(10, Math.max(1, Math.round(page)));
  const path = `/networks/solana/new_pools?include=base_token,quote_token,dex&page=${safePage}`;
  const req = buildOnchainRequest(path);
  const raw = await safeFetchJson<OnchainPoolRawResponse>(req.url, req.headers, 45_000);
  const pools = parseOnchainPoolsResponse(raw);
  return {
    pools,
    page: safePage,
    provenance: {
      endpoint: req.displayEndpoint,
      tier: req.tier,
      fetchedAt: new Date().toISOString(),
      summary: `Fetched ${pools.length} newly launched Solana DEX pools (page ${safePage})`,
    },
  };
}

export async function fetchSolanaTopPools(
  page = 1,
  sort = 'h24_volume_usd_desc',
): Promise<{
  pools: SolanaTrendingPool[];
  page: number;
  provenance: DataProvenanceEntry;
}> {
  const safePage = Math.min(10, Math.max(1, Math.round(page)));
  const safeSort = ALLOWED_POOL_SORTS.has(sort) ? sort : 'h24_volume_usd_desc';
  const path = `/networks/solana/pools?include=base_token,quote_token,dex&page=${safePage}&sort=${encodeURIComponent(safeSort)}`;
  const req = buildOnchainRequest(path);
  const raw = await safeFetchJson<OnchainPoolRawResponse>(req.url, req.headers, 60_000);
  const pools = parseOnchainPoolsResponse(raw);
  return {
    pools,
    page: safePage,
    provenance: {
      endpoint: req.displayEndpoint,
      tier: req.tier,
      fetchedAt: new Date().toISOString(),
      summary: `Fetched ${pools.length} Solana top DEX pools sorted by ${safeSort} (page ${safePage})`,
    },
  };
}

export interface SolanaMegafilterQuery {
  page?: number;
  sort?: string;
  dex?: string;
  minReserveUsd?: number | null;
  minFdvUsd?: number | null;
  maxFdvUsd?: number | null;
  minVol24hUsd?: number | null;
  minBuys24h?: number | null;
  maxPoolAgeHours?: number | null;
  noHoneypot?: boolean;
}

export async function fetchSolanaMegafilter(query: SolanaMegafilterQuery = {}): Promise<{
  pools: SolanaTrendingPool[];
  page: number;
  provenance: DataProvenanceEntry;
  usedFallback?: boolean;
}> {
  const safePage = Math.min(10, Math.max(1, Math.round(Number(query.page) || 1)));
  const safeSort = ALLOWED_POOL_SORTS.has(String(query.sort))
    ? String(query.sort)
    : 'h24_volume_usd_desc';

  const params = new URLSearchParams();
  params.set('networks', 'solana');
  params.set('include', 'base_token,quote_token,dex');
  params.set('sort', safeSort);
  params.set('page', String(safePage));

  if (query.dex && ALLOWED_SOLANA_DEXES.has(query.dex)) {
    params.set('dexes', query.dex);
  }
  if (query.minReserveUsd && query.minReserveUsd > 0) {
    params.set('reserve_in_usd_min', String(Math.round(query.minReserveUsd)));
  }
  if (query.minFdvUsd && query.minFdvUsd > 0) {
    params.set('fdv_usd_min', String(Math.round(query.minFdvUsd)));
  }
  if (query.maxFdvUsd && query.maxFdvUsd > 0) {
    params.set('fdv_usd_max', String(Math.round(query.maxFdvUsd)));
  }
  if (query.minVol24hUsd && query.minVol24hUsd > 0) {
    params.set('h24_volume_usd_min', String(Math.round(query.minVol24hUsd)));
  }
  if (query.minBuys24h && query.minBuys24h > 0) {
    params.set('buys_min', String(Math.round(query.minBuys24h)));
    params.set('buys_duration', '24h');
  }
  if (query.maxPoolAgeHours && query.maxPoolAgeHours > 0) {
    params.set('pool_created_hour_max', String(Math.round(query.maxPoolAgeHours)));
  }
  if (query.noHoneypot) {
    params.set('checks', 'good_gt_score');
  }

  const path = `/pools/megafilter?${params.toString()}`;
  const req = buildOnchainRequest(path);

  try {
    const raw = await safeFetchJson<OnchainPoolRawResponse>(req.url, req.headers, 45_000);
    const pools = parseOnchainPoolsResponse(raw);
    return {
      pools,
      page: safePage,
      provenance: {
        endpoint: req.displayEndpoint,
        tier: req.tier,
        fetchedAt: new Date().toISOString(),
        summary: `Megafilter matched ${pools.length} Solana long-tail pools (page ${safePage})`,
      },
    };
  } catch (err) {
    const topRes = await fetchSolanaTopPools(safePage, safeSort);
    const filtered = topRes.pools.filter((p) => {
      if (query.minReserveUsd && p.reserveUsd < query.minReserveUsd) return false;
      if (query.minFdvUsd && (p.fdvUsd ?? 0) < query.minFdvUsd) return false;
      if (query.maxFdvUsd && p.fdvUsd !== null && p.fdvUsd > query.maxFdvUsd) return false;
      if (query.minVol24hUsd && p.volume24hUsd < query.minVol24hUsd) return false;
      if (query.minBuys24h && p.buys24h < query.minBuys24h) return false;
      return true;
    });
    return {
      pools: filtered,
      page: safePage,
      usedFallback: true,
      provenance: {
        ...topRes.provenance,
        summary: `Filtered ${filtered.length} Solana pools (Megafilter fallback: ${err instanceof Error ? err.message.slice(0, 60) : 'tier'})`,
      },
    };
  }
}

// ---------- Batch On-Chain Solana Tokens (/tokens/multi) & Token Security Info (/info) ----------

export interface SolanaTokenInfoMeta {
  gtScore: number | null;
  holderCount: number | null;
  top10HolderPct: number | null;
  mintAuthority: string | null;
  freezeAuthority: string | null;
}

export async function fetchSolanaTokenInfo(mintAddress: string): Promise<{
  info: SolanaTokenInfoMeta | null;
  provenance: DataProvenanceEntry | null;
}> {
  if (!isValidSolanaAddress(mintAddress)) return { info: null, provenance: null };
  const path = `/networks/solana/tokens/${mintAddress}/info`;
  const req = buildOnchainRequest(path);
  try {
    const raw = await safeFetchJson<{
      data?: { attributes?: Record<string, unknown> };
    }>(req.url, req.headers, 180_000);
    const a = raw.data?.attributes;
    if (!a) return { info: null, provenance: null };
    const holdersObj = (a.holders as Record<string, unknown>) ?? {};
    const distObj = (holdersObj.distribution_percentage as Record<string, unknown>) ?? {};
    const gtScore = toNum(a.gt_score);
    const holderCount = toNum(holdersObj.count);
    const top10HolderPct = toNum(distObj.top_10);
    const mintAuthority = typeof a.mint_authority === 'string' ? a.mint_authority : null;
    const freezeAuthority = typeof a.freeze_authority === 'string' ? a.freeze_authority : null;

    return {
      info: {
        gtScore: gtScore !== null ? Number(gtScore.toFixed(1)) : null,
        holderCount,
        top10HolderPct: top10HolderPct !== null ? Number(top10HolderPct.toFixed(2)) : null,
        mintAuthority,
        freezeAuthority,
      },
      provenance: {
        endpoint: req.displayEndpoint,
        tier: req.tier,
        fetchedAt: new Date().toISOString(),
        summary: `Token security & GT Score (${gtScore !== null ? gtScore.toFixed(0) : 'n/a'}, ${holderCount ?? 'n/a'} holders, top10=${top10HolderPct !== null ? `${top10HolderPct.toFixed(1)}%` : 'n/a'})`,
      },
    };
  } catch {
    return { info: null, provenance: null };
  }
}

export async function fetchOnchainSolanaTokensMulti(mints: string[]): Promise<{
  byMint: Map<
    string,
    {
      pool: OnchainPoolMetrics | null;
      tokenMeta: { symbol: string; name: string; image?: string; coingeckoCoinId?: string | null };
    }
  >;
  provenance: DataProvenanceEntry | null;
}> {
  const validMints = Array.from(new Set(mints.filter(isValidSolanaAddress))).slice(0, 30);
  const byMint = new Map<
    string,
    {
      pool: OnchainPoolMetrics | null;
      tokenMeta: { symbol: string; name: string; image?: string; coingeckoCoinId?: string | null };
    }
  >();
  if (validMints.length === 0) return { byMint, provenance: null };

  const path = `/networks/solana/tokens/multi/${encodeURIComponent(validMints.join(','))}?include=top_pools`;
  const req = buildOnchainRequest(path);
  try {
    const raw = await safeFetchJson<{
      data?: Array<{
        id: string;
        attributes?: Record<string, unknown>;
        relationships?: { top_pools?: { data?: Array<{ id?: string }> } };
      }>;
      included?: Array<{
        id: string;
        type: string;
        attributes: Record<string, unknown>;
        relationships?: Record<string, { data?: { id?: string } }>;
      }>;
    }>(req.url, req.headers, 90_000);

    const poolMap = new Map<
      string,
      {
        attributes: Record<string, unknown>;
        relationships?: Record<string, { data?: { id?: string } }>;
      }
    >();
    for (const inc of raw.included ?? []) {
      if (inc.type === 'pool') {
        poolMap.set(inc.id, { attributes: inc.attributes ?? {}, relationships: inc.relationships });
      }
    }

    for (const tokenItem of raw.data ?? []) {
      const tAttrs = tokenItem.attributes ?? {};
      const mint =
        typeof tAttrs.address === 'string'
          ? tAttrs.address
          : tokenItem.id.replace(/^solana_/, '');
      const tokenMeta = {
        symbol: String(tAttrs.symbol ?? 'SPL').toUpperCase(),
        name: String(tAttrs.name ?? 'Solana Token'),
        image:
          typeof tAttrs.image_url === 'string' && tAttrs.image_url.startsWith('https://')
            ? tAttrs.image_url
            : undefined,
        coingeckoCoinId:
          typeof tAttrs.coingecko_coin_id === 'string' && tAttrs.coingecko_coin_id
            ? tAttrs.coingecko_coin_id
            : null,
      };

      const topPoolId = tokenItem.relationships?.top_pools?.data?.[0]?.id;
      const topPool = topPoolId ? poolMap.get(topPoolId) : undefined;
      if (!topPool) {
        byMint.set(mint, { pool: null, tokenMeta });
        continue;
      }

      const attrs = topPool.attributes;
      const txObj = (attrs.transactions as Record<string, { buys?: number; sells?: number }>) ?? {};
      const h24Tx = txObj.h24 ?? {};
      const buys24h = toNum(h24Tx.buys) ?? 0;
      const sells24h = toNum(h24Tx.sells) ?? 0;
      const volObj = (attrs.volume_usd as Record<string, unknown>) ?? {};
      const chgObj = (attrs.price_change_percentage as Record<string, unknown>) ?? {};
      const dexId = topPool.relationships?.dex?.data?.id ?? 'solana-dex';

      byMint.set(mint, {
        tokenMeta,
        pool: {
          poolAddress: String(attrs.address ?? ''),
          poolName: String(attrs.name ?? 'Top Solana Pool'),
          dexName: String(dexId).replace(/-/g, ' '),
          baseTokenAddress: mint,
          priceUsd: toNum(attrs.base_token_price_usd) ?? toNum(tAttrs.price_usd) ?? 0,
          fdvUsd: toNum(attrs.fdv_usd) ?? toNum(tAttrs.fdv_usd),
          reserveUsd: toNum(attrs.reserve_in_usd) ?? 0,
          volume24hUsd: toNum(volObj.h24) ?? 0,
          priceChange24hPct: toNum(chgObj.h24) ?? 0,
          buys24h,
          sells24h,
          buySellRatio:
            sells24h > 0 ? Number((buys24h / sells24h).toFixed(2)) : buys24h > 0 ? buys24h : 1,
          poolCreatedAt: typeof attrs.pool_created_at === 'string' ? attrs.pool_created_at : null,
        },
      });
    }

    return {
      byMint,
      provenance: {
        endpoint: req.displayEndpoint,
        tier: req.tier,
        fetchedAt: new Date().toISOString(),
        summary: `Batched on-chain DEX pool metrics for ${byMint.size} Solana SPL tokens in 1 request`,
      },
    };
  } catch {
    return { byMint, provenance: null };
  }
}

// ---------- Deep On-Chain Pool OHLCV, Top Holders, & Trades ----------

export async function fetchSolanaPoolOhlcv(
  poolAddress: string,
  days = 90,
): Promise<{
  candles: SolanaOhlcvCandle[];
  timeframe: 'day' | 'hour';
  provenance: DataProvenanceEntry;
}> {
  if (!isValidSolanaAddress(poolAddress)) {
    throw new Error('Invalid Solana pool address');
  }
  const limit = Math.min(365, Math.max(14, days));
  const dayPath = `/networks/solana/pools/${poolAddress}/ohlcv/day?aggregate=1&limit=${limit}&currency=usd`;
  const dayReq = buildOnchainRequest(dayPath);

  const rawDay = await safeFetchJson<{
    data?: { attributes?: { ohlcv_list?: Array<[number, number, number, number, number, number]> } };
  }>(dayReq.url, dayReq.headers, 120_000);

  let rawList = rawDay.data?.attributes?.ohlcv_list ?? [];
  let timeframe: 'day' | 'hour' = 'day';
  let usedEndpoint = dayReq.displayEndpoint;
  let usedTier = dayReq.tier;

  if (rawList.length < 5) {
    const hourPath = `/networks/solana/pools/${poolAddress}/ohlcv/hour?aggregate=1&limit=72&currency=usd`;
    const hourReq = buildOnchainRequest(hourPath);
    try {
      const rawHour = await safeFetchJson<{
        data?: { attributes?: { ohlcv_list?: Array<[number, number, number, number, number, number]> } };
      }>(hourReq.url, hourReq.headers, 90_000);
      const hourList = rawHour.data?.attributes?.ohlcv_list ?? [];
      if (hourList.length > rawList.length) {
        rawList = hourList;
        timeframe = 'hour';
        usedEndpoint = hourReq.displayEndpoint;
        usedTier = hourReq.tier;
      }
    } catch {
      // keep daily bars
    }
  }

  const candles: SolanaOhlcvCandle[] = rawList
    .map(([tsSec, o, h, l, c, v]) => {
      const tsMs = tsSec > 1e12 ? tsSec : tsSec * 1000;
      const iso = new Date(tsMs).toISOString();
      return {
        timestamp: tsMs,
        date: timeframe === 'day' ? iso.slice(0, 10) : iso.slice(5, 16).replace('T', ' '),
        open: Number(o),
        high: Number(h),
        low: Number(l),
        close: Number(c),
        volume: Number(v),
      };
    })
    .filter((c) => Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.timestamp - b.timestamp);

  return {
    candles,
    timeframe,
    provenance: {
      endpoint: usedEndpoint,
      tier: usedTier,
      fetchedAt: new Date().toISOString(),
      summary: `Loaded ${candles.length} Solana on-chain ${timeframe} OHLCV candles for pool ${poolAddress.slice(0, 8)}...`,
    },
  };
}

export async function fetchSolanaTokenTopHolders(
  mintAddress: string,
  limit = 15,
): Promise<{
  holders: SolanaTopHolder[];
  top10HolderPct: number | null;
  provenance: DataProvenanceEntry | null;
}> {
  if (!isValidSolanaAddress(mintAddress)) {
    return { holders: [], top10HolderPct: null, provenance: null };
  }
  const safeLimit = Math.min(40, Math.max(5, limit));
  const path = `/networks/solana/tokens/${mintAddress}/top_holders?holders=${safeLimit}`;
  const req = buildOnchainRequest(path);
  try {
    const raw = await safeFetchJson<{
      data?: {
        attributes?: {
          holders?: Array<Record<string, unknown>>;
        };
      };
    }>(req.url, req.headers, 180_000);

    const list = raw.data?.attributes?.holders ?? [];
    const holders: SolanaTopHolder[] = list.map((h, idx) => ({
      rank: toNum(h.rank) ?? idx + 1,
      address: String(h.address ?? ''),
      label: typeof h.label === 'string' && h.label.trim() ? h.label.trim() : null,
      amount: toNum(h.amount) ?? 0,
      percentage: toNum(h.percentage) ?? 0,
      valueUsd: toNum(h.value),
    }));

    const top10Pct =
      holders.length > 0
        ? Number(
            holders
              .slice(0, 10)
              .reduce((sum, h) => sum + h.percentage, 0)
              .toFixed(2),
          )
        : null;

    return {
      holders,
      top10HolderPct: top10Pct,
      provenance: {
        endpoint: req.displayEndpoint,
        tier: req.tier,
        fetchedAt: new Date().toISOString(),
        summary: `Fetched top ${holders.length} Solana whale holders (top 10 own ${top10Pct ?? 0}%)`,
      },
    };
  } catch {
    return { holders: [], top10HolderPct: null, provenance: null };
  }
}

export async function fetchSolanaPoolTrades(
  poolAddress: string,
  minUsd = 100,
): Promise<{
  trades: SolanaPoolTrade[];
  provenance: DataProvenanceEntry | null;
}> {
  if (!isValidSolanaAddress(poolAddress)) {
    return { trades: [], provenance: null };
  }
  const safeMin = Math.max(0, Math.round(minUsd));
  const path = `/networks/solana/pools/${poolAddress}/trades?trade_volume_in_usd_greater_than=${safeMin}`;
  const req = buildOnchainRequest(path);
  try {
    const raw = await safeFetchJson<{
      data?: Array<{ attributes?: Record<string, unknown> }>;
    }>(req.url, req.headers, 30_000);

    const trades: SolanaPoolTrade[] = (raw.data ?? []).slice(0, 25).map((item) => {
      const a = item.attributes ?? {};
      const kind: 'buy' | 'sell' = String(a.kind ?? 'buy').toLowerCase() === 'sell' ? 'sell' : 'buy';
      const priceUsd =
        kind === 'buy'
          ? toNum(a.price_to_in_usd) ?? toNum(a.price_from_in_usd) ?? 0
          : toNum(a.price_from_in_usd) ?? toNum(a.price_to_in_usd) ?? 0;
      return {
        timestamp: String(a.block_timestamp ?? new Date().toISOString()),
        kind,
        volumeUsd: toNum(a.volume_in_usd) ?? 0,
        priceUsd,
        txHash: String(a.tx_hash ?? ''),
      };
    });

    return {
      trades,
      provenance: {
        endpoint: req.displayEndpoint,
        tier: req.tier,
        fetchedAt: new Date().toISOString(),
        summary: `Fetched ${trades.length} recent on-chain DEX swaps (>=$${safeMin})`,
      },
    };
  } catch {
    return { trades: [], provenance: null };
  }
}

export async function fetchSolanaPoolDetail(
  poolAddress: string,
  mintAddress?: string | null,
): Promise<SolanaPoolDetail> {
  if (!isValidSolanaAddress(poolAddress)) {
    throw new Error('Invalid Solana pool address');
  }
  const validMint = mintAddress && isValidSolanaAddress(mintAddress) ? mintAddress : null;

  const [ohlcvRes, tradesRes, holdersRes, tokenRes, infoRes] = await Promise.all([
    fetchSolanaPoolOhlcv(poolAddress, 90).catch(() => ({
      candles: [] as SolanaOhlcvCandle[],
      timeframe: 'day' as const,
      provenance: null as DataProvenanceEntry | null,
    })),
    fetchSolanaPoolTrades(poolAddress, 50),
    validMint
      ? fetchSolanaTokenTopHolders(validMint, 15)
      : Promise.resolve({ holders: [], top10HolderPct: null, provenance: null }),
    validMint
      ? fetchOnchainSolanaToken(validMint)
      : Promise.resolve({ pool: null, provenance: null }),
    validMint
      ? fetchSolanaTokenInfo(validMint)
      : Promise.resolve({ info: null, provenance: null }),
  ]);

  const provenance: DataProvenanceEntry[] = [];
  if (ohlcvRes.provenance) provenance.push(ohlcvRes.provenance);
  if (tradesRes.provenance) provenance.push(tradesRes.provenance);
  if (holdersRes.provenance) provenance.push(holdersRes.provenance);
  if (infoRes.provenance) provenance.push(infoRes.provenance);
  if (tokenRes.provenance) provenance.push(tokenRes.provenance);

  const top10Pct = holdersRes.top10HolderPct ?? infoRes.info?.top10HolderPct ?? null;
  const pool = tokenRes.pool
    ? {
        ...tokenRes.pool,
        top10HolderPct: top10Pct,
        holderCount: infoRes.info?.holderCount ?? null,
        gtScore: infoRes.info?.gtScore ?? null,
        mintAuthority: infoRes.info?.mintAuthority ?? null,
        freezeAuthority: infoRes.info?.freezeAuthority ?? null,
      }
    : null;

  return {
    poolAddress,
    mintAddress: validMint,
    pool,
    ohlcv: ohlcvRes.candles,
    ohlcvTimeframe: ohlcvRes.timeframe,
    topHolders: holdersRes.holders,
    top10HolderPct: top10Pct,
    holderCount: infoRes.info?.holderCount ?? null,
    gtScore: infoRes.info?.gtScore ?? null,
    mintAuthority: infoRes.info?.mintAuthority ?? null,
    freezeAuthority: infoRes.info?.freezeAuthority ?? null,
    recentTrades: tradesRes.trades,
    provenance,
  };
}

// ---------- Unified Search (CoinGecko Listed + Solana On-Chain DEX Pools) ----------

export interface UnifiedCoinSearchResult {
  id: string;
  symbol: string;
  name: string;
  thumb: string;
  marketCapRank: number | null;
  solanaMint?: string;
  poolAddress?: string;
  source: 'coingecko' | 'solana_dex';
}

export async function searchCoinGeckoCoins(query: string): Promise<UnifiedCoinSearchResult[]> {
  const clean = query.trim().slice(0, 64);
  if (!clean) return [];

  const cgReq = buildCoinGeckoRequest(`/search?query=${encodeURIComponent(clean)}`);
  const dexReq = buildOnchainRequest(
    `/search/pools?query=${encodeURIComponent(clean)}&network=solana&include=base_token,dex&page=1`,
  );

  const [cgRes, dexRes] = await Promise.all([
    safeFetchJson<{
      coins?: Array<{
        id: string;
        symbol: string;
        name: string;
        thumb: string;
        market_cap_rank: number | null;
      }>;
    }>(cgReq.url, cgReq.headers, 120_000).catch(() => ({ coins: [] })),
    safeFetchJson<OnchainPoolRawResponse>(dexReq.url, dexReq.headers, 60_000).catch(() => ({
      data: [],
      included: [],
    })),
  ]);

  const seenIds = new Set<string>();
  const results: UnifiedCoinSearchResult[] = [];

  for (const c of (cgRes.coins ?? []).slice(0, 8)) {
    if (!isValidCoinId(c.id) || seenIds.has(c.id)) continue;
    seenIds.add(c.id);
    results.push({
      id: c.id,
      symbol: c.symbol.toUpperCase(),
      name: c.name,
      thumb: c.thumb,
      marketCapRank: c.market_cap_rank,
      source: 'coingecko',
    });
  }

  const parsedPools = parseOnchainPoolsResponse(dexRes);
  for (const p of parsedPools.slice(0, 8)) {
    const id = p.coingeckoCoinId || (p.baseTokenAddress ? `spl:${p.baseTokenAddress}` : '');
    if (!id || !isValidCoinId(id) || seenIds.has(id)) continue;
    seenIds.add(id);
    results.push({
      id,
      symbol: p.baseTokenSymbol,
      name: `${p.baseTokenName} (${p.dexName})`,
      thumb: '',
      marketCapRank: null,
      solanaMint: p.baseTokenAddress || undefined,
      poolAddress: p.poolAddress || undefined,
      source: p.coingeckoCoinId ? 'coingecko' : 'solana_dex',
    });
  }

  return results.slice(0, 14);
}

export async function fetchTrendingCoinIds(): Promise<{
  ids: Set<string>;
  provenance: DataProvenanceEntry;
}> {
  const req = buildCoinGeckoRequest('/search/trending');
  const raw = await safeFetchJson<{
    coins?: Array<{ item?: { id?: string } }>;
  }>(req.url, req.headers, 180_000);

  const ids = new Set<string>();
  for (const entry of raw.coins ?? []) {
    if (entry.item?.id) ids.add(entry.item.id);
  }
  return {
    ids,
    provenance: {
      endpoint: req.displayEndpoint,
      tier: req.tier,
      fetchedAt: new Date().toISOString(),
      summary: `Checked ${ids.size} globally trending CoinGecko tokens`,
    },
  };
}

export async function fetchOnchainSolanaToken(
  mintAddress: string,
): Promise<{
  pool: OnchainPoolMetrics | null;
  tokenMeta?: { symbol: string; name: string; image?: string; coingeckoCoinId?: string | null };
  provenance: DataProvenanceEntry | null;
}> {
  if (!isValidSolanaAddress(mintAddress)) {
    return { pool: null, provenance: null };
  }
  const multi = await fetchOnchainSolanaTokensMulti([mintAddress]);
  const entry = multi.byMint.get(mintAddress);
  if (!entry) {
    return { pool: null, provenance: multi.provenance };
  }
  return {
    pool: entry.pool,
    tokenMeta: entry.tokenMeta,
    provenance: multi.provenance,
  };
}

// ---------- Hedge Fund Snapshots & Charts (Auto-Mint + /tokens/multi + Macro + Perps) ----------

const KNOWN_SOLANA_MINTS: Record<string, string> = {
  'jupiter-exchange-solana': 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  raydium: '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R',
  bonk: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
  'pyth-network': 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3',
  dogwifcoin: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
  'jito-governance-token': 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL',
  orca: 'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE',
  'pudgy-penguins': '2zMMhcVQEXDtdE4vsFS7S7D5oUodfJHE8vd1gnBouauv',
  'render-token': 'rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof',
  helium: 'hntyVP6YFm1Hg25TN9WGLqM12b8TQmcknKrdu1oxWux',
};

export async function fetchTokenSnapshots(
  coinIds: string[],
  solanaMints: Record<string, string | undefined> = {},
  options: { lightweight?: boolean } = {},
): Promise<{
  snapshots: Record<string, TokenMarketSnapshot>;
  macro: GlobalMacroSnapshot | null;
  provenance: DataProvenanceEntry[];
}> {
  const validIds = coinIds.filter(isValidCoinId);
  if (validIds.length === 0) {
    throw new Error('No valid CoinGecko or Solana SPL token IDs provided.');
  }

  const lightweight = Boolean(options.lightweight);
  const standardIds = validIds.filter((id) => !extractSplMintFromCoinId(id));
  const splIds = validIds.filter((id) => Boolean(extractSplMintFromCoinId(id)));

  const provenance: DataProvenanceEntry[] = [];
  const snapshots: Record<string, TokenMarketSnapshot> = {};

  const [trendingResult, macroResult, derivResult] = lightweight
    ? [
        { ids: new Set<string>(), provenance: null as DataProvenanceEntry | null },
        { macro: null as GlobalMacroSnapshot | null, provenance: null as DataProvenanceEntry | null },
        {
          byCoinOrSymbol: new Map<string, DerivativesMetrics>(),
          provenance: null as DataProvenanceEntry | null,
        },
      ]
    : await Promise.all([
        fetchTrendingCoinIds().catch(() => ({
          ids: new Set<string>(),
          provenance: null as DataProvenanceEntry | null,
        })),
        fetchGlobalMacro(),
        fetchDerivativesMap(),
      ]);

  if (trendingResult.provenance) provenance.push(trendingResult.provenance);
  if (macroResult.provenance) provenance.push(macroResult.provenance);
  if (derivResult.provenance) provenance.push(derivResult.provenance);

  const resolvedMintByCoinId: Record<string, string> = {};
  for (const id of splIds) {
    const m = extractSplMintFromCoinId(id);
    if (m) resolvedMintByCoinId[id] = m;
  }

  // 1) Standard CoinGecko listed coins (single batched /coins/markets + cached /coins/{id} for platforms.solana)
  const marketRowsByCoinId = new Map<string, Record<string, unknown>>();
  const detailByCoinId = new Map<
    string,
    { sentimentUpPct: number | null; categories: string[]; solanaMint?: string }
  >();

  if (standardIds.length > 0) {
    const idsParam = encodeURIComponent(standardIds.join(','));
    const marketsPath = `/coins/markets?vs_currency=usd&ids=${idsParam}&order=market_cap_desc&per_page=50&page=1&sparkline=false&price_change_percentage=24h,7d,30d`;
    const marketsReq = buildCoinGeckoRequest(marketsPath);
    const marketRows = await safeFetchJson<Array<Record<string, unknown>>>(
      marketsReq.url,
      marketsReq.headers,
      60_000,
    );
    provenance.push({
      endpoint: marketsReq.displayEndpoint,
      tier: marketsReq.tier,
      fetchedAt: new Date().toISOString(),
      summary: `Live market data for ${marketRows.length} assets (${standardIds.join(', ')})`,
    });

    for (const row of marketRows) {
      const cid = String(row.id ?? '');
      if (cid) marketRowsByCoinId.set(cid, row);
    }

    // Fetch /coins/{id} (cached 5m) in full mode to get sentiment, categories, AND auto-discover platforms.solana!
    if (!lightweight && standardIds.length <= 6) {
      await Promise.all(
        standardIds.map(async (coinId) => {
          try {
            const detailPath = `/coins/${coinId}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false&sparkline=false`;
            const detailReq = buildCoinGeckoRequest(detailPath);
            const detail = await safeFetchJson<{
              sentiment_votes_up_percentage?: number | null;
              categories?: string[];
              platforms?: Record<string, string | null>;
            }>(detailReq.url, detailReq.headers, 300_000);
            const platformMint = detail.platforms?.solana?.trim();
            const validPlatformMint =
              platformMint && isValidSolanaAddress(platformMint) ? platformMint : undefined;
            detailByCoinId.set(coinId, {
              sentimentUpPct: toNum(detail.sentiment_votes_up_percentage),
              categories: (detail.categories ?? []).filter(Boolean).slice(0, 4),
              solanaMint: validPlatformMint,
            });
            provenance.push({
              endpoint: detailReq.displayEndpoint,
              tier: detailReq.tier,
              fetchedAt: new Date().toISOString(),
              coinId,
              summary: `Sentiment, categories & Solana SPL contract discovery for ${coinId}`,
            });
          } catch {
            // Non-fatal
          }
        }),
      );
    }

    for (const coinId of standardIds) {
      const mint =
        solanaMints[coinId] ?? detailByCoinId.get(coinId)?.solanaMint ?? KNOWN_SOLANA_MINTS[coinId];
      if (mint && isValidSolanaAddress(mint)) {
        resolvedMintByCoinId[coinId] = mint;
      }
    }
  }

  // 2) Batch ALL Solana SPL mints in 1 single /onchain/networks/solana/tokens/multi call!
  const allMints = Array.from(new Set(Object.values(resolvedMintByCoinId)));
  const multiRes =
    allMints.length > 0 && (!lightweight || splIds.length > 0)
      ? await fetchOnchainSolanaTokensMulti(allMints)
      : { byMint: new Map(), provenance: null };
  if (multiRes.provenance) provenance.push(multiRes.provenance);

  // 3) Enrich each Solana mint with /info (GT score, holder count, top10%, mint/freeze authority) in full mode
  const infoByMint = new Map<string, SolanaTokenInfoMeta>();
  if (!lightweight && allMints.length > 0) {
    await Promise.all(
      allMints.map(async (mint) => {
        const infoRes = await fetchSolanaTokenInfo(mint);
        if (infoRes.info) {
          infoByMint.set(mint, infoRes.info);
          if (infoRes.provenance) provenance.push(infoRes.provenance);
        }
      }),
    );
  }

  // 4) Assemble standard coin snapshots
  for (const [coinId, row] of marketRowsByCoinId.entries()) {
    const marketCap = toNum(row.market_cap) ?? 0;
    const fdv = toNum(row.fully_diluted_valuation);
    const volume24h = toNum(row.total_volume) ?? 0;
    const circulating = toNum(row.circulating_supply);
    const total = toNum(row.total_supply) ?? toNum(row.max_supply);
    const symbol = String(row.symbol ?? '').toUpperCase();
    const mint = resolvedMintByCoinId[coinId];
    const multiEntry = mint ? multiRes.byMint.get(mint) : undefined;
    const info = mint ? infoByMint.get(mint) : undefined;

    const onchainPool: OnchainPoolMetrics | null = multiEntry?.pool
      ? {
          ...multiEntry.pool,
          top10HolderPct: info?.top10HolderPct ?? null,
          holderCount: info?.holderCount ?? null,
          gtScore: info?.gtScore ?? null,
          mintAuthority: info?.mintAuthority ?? null,
          freezeAuthority: info?.freezeAuthority ?? null,
        }
      : null;

    const derivatives =
      derivResult.byCoinOrSymbol.get(coinId.toLowerCase()) ??
      derivResult.byCoinOrSymbol.get(`sym:${symbol}`) ??
      null;

    const detail = detailByCoinId.get(coinId);

    snapshots[coinId] = {
      coinId,
      symbol,
      name: String(row.name ?? coinId),
      image: typeof row.image === 'string' ? row.image : undefined,
      solanaMint: mint,
      currentPrice: toNum(row.current_price) ?? 0,
      marketCap,
      marketCapRank: toNum(row.market_cap_rank),
      fdv,
      fdvToMcap: fdv && marketCap > 0 ? Number((fdv / marketCap).toFixed(2)) : null,
      volume24h,
      volumeToMcap: marketCap > 0 ? Number((volume24h / marketCap).toFixed(4)) : null,
      priceChange24hPct: toNum(row.price_change_percentage_24h) ?? 0,
      priceChange7dPct: toNum(row.price_change_percentage_7d_in_currency),
      priceChange30dPct: toNum(row.price_change_percentage_30d_in_currency),
      high24h: toNum(row.high_24h),
      low24h: toNum(row.low_24h),
      ath: toNum(row.ath),
      athChangePct: toNum(row.ath_change_percentage),
      atl: toNum(row.atl),
      circulatingSupply: circulating,
      totalSupply: toNum(row.total_supply),
      maxSupply: toNum(row.max_supply),
      circulatingRatio:
        circulating && total && total > 0 ? Number((circulating / total).toFixed(4)) : null,
      sentimentUpPct: detail?.sentimentUpPct ?? null,
      categories: detail?.categories ?? [],
      isTrending: trendingResult.ids.has(coinId),
      onchainPool,
      derivatives,
    };
  }

  // 5) Assemble DEX-only Long-Tail Solana SPL snapshots
  for (const coinId of splIds) {
    const mint = resolvedMintByCoinId[coinId];
    if (!mint) continue;
    const multiEntry = multiRes.byMint.get(mint);
    const pool = multiEntry?.pool;
    if (!pool || pool.priceUsd <= 0) continue;

    const info = infoByMint.get(mint);
    const enrichedPool: OnchainPoolMetrics = {
      ...pool,
      top10HolderPct: info?.top10HolderPct ?? null,
      holderCount: info?.holderCount ?? null,
      gtScore: info?.gtScore ?? null,
      mintAuthority: info?.mintAuthority ?? null,
      freezeAuthority: info?.freezeAuthority ?? null,
    };
    const symbol =
      multiEntry?.tokenMeta?.symbol ?? pool.poolName.split('/')[0]?.trim().toUpperCase() ?? 'SPL';
    const fdv = pool.fdvUsd ?? pool.reserveUsd * 2;
    const derivatives = derivResult.byCoinOrSymbol.get(`sym:${symbol}`) ?? null;

    snapshots[coinId] = {
      coinId,
      symbol,
      name: multiEntry?.tokenMeta?.name ?? pool.poolName,
      image: multiEntry?.tokenMeta?.image,
      solanaMint: mint,
      currentPrice: pool.priceUsd,
      marketCap: fdv,
      marketCapRank: null,
      fdv,
      fdvToMcap: 1.0,
      volume24h: pool.volume24hUsd,
      volumeToMcap: fdv > 0 ? Number((pool.volume24hUsd / fdv).toFixed(4)) : null,
      priceChange24hPct: pool.priceChange24hPct,
      priceChange7dPct: null,
      priceChange30dPct: null,
      high24h: null,
      low24h: null,
      ath: null,
      athChangePct: null,
      atl: null,
      circulatingSupply: null,
      totalSupply: null,
      maxSupply: null,
      circulatingRatio: null,
      sentimentUpPct: null,
      categories: ['Solana On-Chain Long-Tail'],
      isTrending: false,
      onchainPool: enrichedPool,
      derivatives,
    };
  }

  return { snapshots, macro: macroResult.macro, provenance };
}

export async function fetchTokenMarketChart(
  coinId: string,
  days: number,
  poolAddressHint?: string,
): Promise<{
  points: PricePoint[];
  provenance: DataProvenanceEntry;
}> {
  if (!isValidCoinId(coinId)) {
    throw new Error(`Invalid CoinGecko or SPL coin ID: ${coinId}`);
  }
  const safeDays = [7, 14, 30, 90, 180, 365].includes(days) ? days : 90;

  const splMint = extractSplMintFromCoinId(coinId);
  if (splMint) {
    let targetPool =
      poolAddressHint && isValidSolanaAddress(poolAddressHint) ? poolAddressHint : '';
    if (!targetPool) {
      const lookup = await fetchOnchainSolanaToken(splMint);
      targetPool = lookup.pool?.poolAddress ?? '';
    }
    if (!targetPool) {
      throw new Error(`No active Solana DEX pool found for SPL mint ${splMint.slice(0, 8)}...`);
    }
    const ohlcvRes = await fetchSolanaPoolOhlcv(targetPool, safeDays);
    const points: PricePoint[] = ohlcvRes.candles.map((c) => ({
      timestamp: c.timestamp,
      date: c.date.slice(0, 10),
      price: c.close,
      volume: c.volume,
    }));
    return {
      points,
      provenance: { ...ohlcvRes.provenance, coinId },
    };
  }

  const intervalParam = safeDays >= 30 ? '&interval=daily' : '';
  const path = `/coins/${coinId}/market_chart?vs_currency=usd&days=${safeDays}${intervalParam}`;
  const req = buildCoinGeckoRequest(path);

  const raw = await safeFetchJson<{
    prices?: Array<[number, number]>;
    total_volumes?: Array<[number, number]>;
  }>(req.url, req.headers, 180_000);

  const prices = raw.prices ?? [];
  const volumes = raw.total_volumes ?? [];

  const byDay = new Map<string, PricePoint>();
  for (let i = 0; i < prices.length; i++) {
    const [ts, price] = prices[i];
    const volume = volumes[i]?.[1] ?? 0;
    if (!Number.isFinite(price) || price <= 0) continue;
    const date = new Date(ts).toISOString().slice(0, 10);
    byDay.set(date, { timestamp: ts, date, price, volume });
  }

  const points = Array.from(byDay.values()).sort((a, b) => a.timestamp - b.timestamp);

  return {
    points,
    provenance: {
      endpoint: req.displayEndpoint,
      tier: req.tier,
      fetchedAt: new Date().toISOString(),
      coinId,
      summary: `Loaded ${points.length} daily OHLCV-aligned price & volume points (${safeDays}d)`,
    },
  };
}
