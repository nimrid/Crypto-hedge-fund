import 'dotenv/config';
import http from 'http';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import {
  fetchGlobalMacro,
  fetchLiveSimplePrices,
  fetchOnchainSolanaToken,
  fetchSolanaEcosystemMarkets,
  fetchSolanaMegafilter,
  fetchSolanaNewPools,
  fetchSolanaPoolDetail,
  fetchSolanaTopPools,
  fetchSolanaTrendingPools,
  getCoinGeckoTier,
  isValidCoinId,
  isValidSolanaAddress,
  searchCoinGeckoCoins,
} from './server/coingecko.ts';
import { formatLlmError, getActiveLlmInfo } from './server/agents.ts';
import { runMandateBacktest } from './server/backtester.ts';
import { assessFundSession, executePendingDecision } from './server/engine/pipeline.ts';
import { attachQuoteWebSocketHub } from './server/quoteHub.ts';
import {
  createDeployedFund,
  ensureStorageSeeded,
  getBacktestResearch,
  getMandate,
  isValidSlug,
  listBacktestResearch,
  listDeployedFundIds,
  listMandates,
  normalizeWorkspaceId,
  replayFund,
  saveMandate,
  savePendingDecision,
  setFundAutonomy,
  setFundControl,
  slugify,
  updateFundUniverse,
} from './server/storage/ledger.ts';
import { AGENT_CATALOG } from './src/data/agents.ts';
import type {
  AgentId,
  AssetInput,
  DataProvenanceEntry,
  ExecutionMode,
  FundAutonomyConfig,
  FundMandateSpec,
  PortfolioMode,
  RebalanceCadence,
  ReplayedFundState,
  StreamProgressEvent,
} from './src/types/hedgeFund.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const VALID_AGENT_IDS = new Set<string>(AGENT_CATALOG.map((a) => a.id));
const VALID_MODES = new Set<PortfolioMode>(['long_only', 'long_short', 'dollar_neutral']);
const VALID_CADENCES = new Set<RebalanceCadence>(['daily', 'weekly', 'monthly']);

// Simple sliding-window per-IP rate limiter for expensive LLM / backtest endpoints
const rateLimitBuckets = new Map<string, number[]>();
function checkRateLimit(ip: string, key: string, maxRequests: number, windowMs: number): boolean {
  const bucketKey = `${ip}:${key}`;
  const now = Date.now();
  const prev = (rateLimitBuckets.get(bucketKey) ?? []).filter((ts) => now - ts < windowMs);
  if (prev.length >= maxRequests) {
    rateLimitBuckets.set(bucketKey, prev);
    return false;
  }
  prev.push(now);
  rateLimitBuckets.set(bucketKey, prev);
  return true;
}

function getWorkspaceId(req: express.Request): string {
  const raw = req.header('x-workspace-id') || (typeof req.query.workspaceId === 'string' ? req.query.workspaceId : '');
  return normalizeWorkspaceId(raw);
}

function applyLiveMarksToFund(
  state: ReplayedFundState,
  livePrices: Record<string, number>,
  fetchedAt: string,
): ReplayedFundState {
  const openPositions = Object.values(state.positions).filter((p) => Math.abs(p.qty) > 1e-8);
  if (openPositions.length === 0) {
    return { ...state, marksLiveAsOf: fetchedAt };
  }

  const nextMarks: Record<string, number> = { ...state.latestMarks };
  let holdingsVal = 0;
  let grossVal = 0;
  let netVal = 0;
  let updatedAny = false;

  for (const pos of openPositions) {
    const live = livePrices[pos.coinId];
    const mark = live && live > 0 ? live : (nextMarks[pos.coinId] ?? pos.avgPrice);
    if (live && live > 0) {
      nextMarks[pos.coinId] = live;
      updatedAny = true;
    }
    const mv = pos.qty * mark;
    holdingsVal += mv;
    grossVal += Math.abs(mv);
    netVal += mv;
  }

  if (!updatedAny) {
    return state;
  }

  const nav = Number(Math.max(0, state.cash + holdingsVal).toFixed(2));
  const peakNav = Math.max(state.peakNav, nav);
  const drawdownPct = peakNav > 0 ? Number(((peakNav - nav) / peakNav).toFixed(4)) : 0;
  const initialCap = state.manifest.mandate.capital || 100_000;
  const cumulativeReturnPct = Number((((nav - initialCap) / initialCap) * 100).toFixed(2));
  const grossExposure = nav > 0 ? Number((grossVal / nav).toFixed(4)) : 0;
  const netExposure = nav > 0 ? Number((netVal / nav).toFixed(4)) : 0;

  return {
    ...state,
    nav,
    peakNav,
    drawdownPct,
    cumulativeReturnPct,
    grossExposure,
    netExposure,
    latestMarks: nextMarks,
    marksLiveAsOf: fetchedAt,
  };
}

function sanitizeMandateInput(raw: Partial<FundMandateSpec>): FundMandateSpec {
  const name = String(raw.name ?? 'Custom Mandate').trim().slice(0, 60) || 'Custom Mandate';
  const slug = raw.slug && isValidSlug(raw.slug) ? raw.slug : slugify(name);

  const strategies = (Array.isArray(raw.strategies) ? raw.strategies : [])
    .slice(0, 6)
    .map((pod, idx) => {
      const models = (Array.isArray(pod.models) ? pod.models : [])
        .filter((m) => m && VALID_AGENT_IDS.has(m.agentId))
        .slice(0, 8)
        .map((m) => ({
          agentId: m.agentId as AgentId,
          weight: Math.min(5, Math.max(0.1, Number(m.weight) || 1)),
        }));
      return {
        id: isValidSlug(String(pod.id ?? '')) ? String(pod.id) : slugify(pod.name || `pod-${idx + 1}`),
        name: String(pod.name ?? `Pod ${idx + 1}`).trim().slice(0, 48),
        description: String(pod.description ?? '').trim().slice(0, 180),
        weight: Math.min(10, Math.max(0.05, Number(pod.weight) || 0.5)),
        mode: VALID_MODES.has(pod.mode as PortfolioMode) ? (pod.mode as PortfolioMode) : 'long_only',
        grossTarget: Math.min(2, Math.max(0.1, Number(pod.grossTarget) || 1.0)),
        models: models.length > 0 ? models : [{ agentId: 'warren_buffett' as AgentId, weight: 1 }],
      };
    });

  if (strategies.length === 0) {
    throw new Error('Mandate must include at least one Strategy Pod.');
  }

  const r = raw.risk ?? ({} as FundMandateSpec['risk']);
  const c = raw.costs ?? ({} as FundMandateSpec['costs']);
  const a = raw.allocation ?? ({} as FundMandateSpec['allocation']);

  const benchmark = isValidCoinId(String(raw.benchmark ?? 'solana'))
    ? String(raw.benchmark)
    : 'solana';

  return {
    schemaVersion: 2,
    slug,
    name,
    description: String(raw.description ?? '').trim().slice(0, 260),
    capital: Math.min(10_000_000, Math.max(1_000, Number(raw.capital) || 100_000)),
    rebalance: VALID_CADENCES.has(raw.rebalance as RebalanceCadence)
      ? (raw.rebalance as RebalanceCadence)
      : 'weekly',
    benchmark,
    strategies,
    risk: {
      maxPositionPct: Math.min(1, Math.max(0.05, Number(r.maxPositionPct) || 0.25)),
      maxGrossExposure: Math.min(2.5, Math.max(0.1, Number(r.maxGrossExposure) || 1.0)),
      maxNetExposure:
        r.maxNetExposure === null || r.maxNetExposure === undefined
          ? null
          : Math.min(2, Math.max(0, Number(r.maxNetExposure))),
      maxAdvPct: Math.min(0.5, Math.max(0.005, Number(r.maxAdvPct) || 0.05)),
      maxCategoryPct:
        r.maxCategoryPct === null || r.maxCategoryPct === undefined
          ? null
          : Math.min(1, Math.max(0.1, Number(r.maxCategoryPct))),
      halveDrawdownPct: Math.min(0.5, Math.max(0.02, Number(r.halveDrawdownPct) || 0.1)),
      maxDrawdownPct: Math.min(0.8, Math.max(0.05, Number(r.maxDrawdownPct) || 0.2)),
    },
    costs: {
      spreadBps: Math.min(100, Math.max(0, Number(c.spreadBps) ?? 5)),
      feeBps: Math.min(100, Math.max(0, Number(c.feeBps) ?? 5)),
      impactCoefficient: Math.min(5, Math.max(0, Number(c.impactCoefficient) ?? 1.0)),
      minTradePct: Math.min(0.1, Math.max(0, Number(c.minTradePct) ?? 0.005)),
    },
    allocation: {
      enabled: a.enabled !== false,
      minEvidence: Math.min(100, Math.max(2, Math.round(Number(a.minEvidence) || 5))),
      slope: Math.min(2, Math.max(0.05, Number(a.slope) || 0.25)),
      floor: Math.min(1, Math.max(0.1, Number(a.floor) || 0.25)),
      cap: Math.min(4, Math.max(1, Number(a.cap) || 2.0)),
    },
    updatedAt: new Date().toISOString(),
  };
}

function sanitizeUniverse(raw: unknown): AssetInput[] {
  const arr = Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  const out: AssetInput[] = [];
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<AssetInput>;
    if (!obj.id || !isValidCoinId(obj.id) || seen.has(obj.id)) continue;
    seen.add(obj.id);
    out.push({
      id: obj.id,
      symbol: String(obj.symbol ?? obj.id).toUpperCase().slice(0, 12),
      name: String(obj.name ?? obj.id).slice(0, 48),
      image: typeof obj.image === 'string' && obj.image.startsWith('https://') ? obj.image : undefined,
      solanaMint:
        typeof obj.solanaMint === 'string' && isValidSolanaAddress(obj.solanaMint)
          ? obj.solanaMint
          : undefined,
      poolAddress:
        typeof obj.poolAddress === 'string' && isValidSolanaAddress(obj.poolAddress)
          ? obj.poolAddress
          : undefined,
    });
    if (out.length >= 12) break;
  }
  return out;
}

async function startServer() {
  ensureStorageSeeded('default-demo');
  const app = express();
  const PORT = 3000;

  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  const httpServer = http.createServer(app);
  const quoteHub = attachQuoteWebSocketHub(httpServer);

  app.get('/api/health', (_req, res) => {
    const llm = getActiveLlmInfo();
    res.json({
      ok: true,
      coingeckoTier: getCoinGeckoTier(),
      coingeckoBaseUrl:
        getCoinGeckoTier() === 'pro'
          ? 'https://pro-api.coingecko.com/api/v3'
          : 'https://api.coingecko.com/api/v3',
      llmProvider: llm.provider,
      llmModel: llm.model,
      llmBaseUrl: llm.baseUrl,
      quoteHub: quoteHub.getStats(),
      timestamp: new Date().toISOString(),
    });
  });

  // ---------- Mandates ----------

  app.get('/api/mandates', (req, res) => {
    try {
      const wsId = getWorkspaceId(req);
      res.json({ mandates: listMandates(wsId) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list mandates' });
    }
  });

  app.post('/api/mandates', (req, res) => {
    try {
      const wsId = getWorkspaceId(req);
      const sanitized = sanitizeMandateInput(req.body as Partial<FundMandateSpec>);
      const saved = saveMandate(sanitized, wsId);
      res.json({ mandate: saved });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid mandate spec' });
    }
  });

  // ---------- Deployed Paper Funds & Hash-Chained Ledger ----------

  app.get('/api/funds', async (req, res) => {
    try {
      const wsId = getWorkspaceId(req);
      const ids = listDeployedFundIds(wsId);
      const replayed = ids.map((id) => replayFund(id, wsId));
      const openCoinIds = Array.from(
        new Set(
          replayed.flatMap((s) =>
            Object.values(s.positions)
              .filter((p) => Math.abs(p.qty) > 1e-8)
              .map((p) => p.coinId),
          ),
        ),
      );
      const solanaMints: Record<string, string | undefined> = {};
      for (const s of replayed) {
        for (const a of s.manifest.universe) {
          if (a.solanaMint) solanaMints[a.id] = a.solanaMint;
        }
      }
      const { prices, fetchedAt } = await fetchLiveSimplePrices(openCoinIds, solanaMints);

      const funds = replayed.map((raw) => {
        const s = applyLiveMarksToFund(raw, prices, fetchedAt);
        return {
          fundId: s.manifest.fundId,
          name: s.manifest.name,
          mandateSlug: s.manifest.mandate.slug,
          mandateName: s.manifest.mandate.name,
          rebalance: s.manifest.mandate.rebalance,
          universe: s.manifest.universe,
          nav: s.nav,
          initialCapital: s.manifest.mandate.capital,
          cumulativeReturnPct: s.cumulativeReturnPct,
          drawdownPct: s.drawdownPct,
          halted: s.control.halted,
          chainVerified: s.chainVerified,
          sessionCount: s.sessionCount,
          hasPendingDecision: Boolean(s.pendingDecision),
          autonomy: s.autonomy,
        };
      });
      res.json({ funds, workspaceId: wsId });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list funds' });
    }
  });

  app.post('/api/funds', (req, res) => {
    try {
      const wsId = getWorkspaceId(req);
      const body = req.body as {
        name?: string;
        mandateSlug?: string;
        mandate?: Partial<FundMandateSpec>;
        universe?: unknown;
        autonomy?: Partial<FundAutonomyConfig>;
      };
      const universe = sanitizeUniverse(body.universe);
      if (universe.length === 0) {
        res.status(400).json({ error: 'Provide at least 1 valid CoinGecko token in the universe.' });
        return;
      }

      let mandate: FundMandateSpec | null = null;
      if (body.mandate) {
        mandate = sanitizeMandateInput(body.mandate);
      } else if (body.mandateSlug && isValidSlug(body.mandateSlug)) {
        mandate = getMandate(body.mandateSlug, wsId);
      }
      if (!mandate) {
        res.status(400).json({ error: 'Specify a valid mandate or mandateSlug.' });
        return;
      }

      const manifest = createDeployedFund(
        {
          name: String(body.name ?? mandate.name).trim().slice(0, 60),
          mandate,
          universe,
          autonomy: body.autonomy,
        },
        wsId,
      );
      res.json({ fund: replayFund(manifest.fundId, wsId) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to deploy fund' });
    }
  });

  app.get('/api/funds/:fundId', async (req, res) => {
    const wsId = getWorkspaceId(req);
    const fundId = req.params.fundId;
    if (!isValidSlug(fundId)) {
      res.status(400).json({ error: 'Invalid fund ID.' });
      return;
    }
    try {
      const raw = replayFund(fundId, wsId);
      const openIds = Object.values(raw.positions)
        .filter((p) => Math.abs(p.qty) > 1e-8)
        .map((p) => p.coinId);
      const solanaMints: Record<string, string | undefined> = {};
      for (const a of raw.manifest.universe) {
        if (a.solanaMint) solanaMints[a.id] = a.solanaMint;
      }
      const { prices, fetchedAt } = await fetchLiveSimplePrices(openIds, solanaMints);
      res.json({ fund: applyLiveMarksToFund(raw, prices, fetchedAt) });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Fund not found' });
    }
  });

  app.patch('/api/funds/:fundId/universe', (req, res) => {
    const wsId = getWorkspaceId(req);
    const fundId = req.params.fundId;
    if (!isValidSlug(fundId)) {
      res.status(400).json({ error: 'Invalid fund ID.' });
      return;
    }
    try {
      const universe = sanitizeUniverse((req.body as { universe?: unknown }).universe);
      if (universe.length === 0) {
        res.status(400).json({ error: 'Universe must contain at least 1 valid token.' });
        return;
      }
      updateFundUniverse(fundId, universe, wsId);
      res.json({ fund: replayFund(fundId, wsId) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update universe' });
    }
  });

  app.patch('/api/funds/:fundId/autonomy', (req, res) => {
    const wsId = getWorkspaceId(req);
    const fundId = req.params.fundId;
    if (!isValidSlug(fundId)) {
      res.status(400).json({ error: 'Invalid fund ID.' });
      return;
    }
    try {
      const patch = req.body as Partial<FundAutonomyConfig>;
      setFundAutonomy(fundId, patch, wsId);
      res.json({ fund: replayFund(fundId, wsId) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update autonomy config' });
    }
  });

  // Stage 1: Assess Next Session (SSE Stream -> Pending DecisionRecord + Autopilot Evaluation)
  app.post('/api/funds/:fundId/assess', async (req, res) => {
    const wsId = getWorkspaceId(req);
    const fundId = req.params.fundId;
    if (!isValidSlug(fundId)) {
      res.status(400).json({ error: 'Invalid fund ID.' });
      return;
    }
    if (!checkRateLimit(req.ip || 'local', 'assess', 12, 60_000)) {
      res.status(429).json({ error: 'Too many session assessments in the last minute. Please wait a moment.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (event: StreamProgressEvent) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    try {
      const windowDays = Number((req.body as { windowDays?: number })?.windowDays) || 90;
      await assessFundSession({
        fundId,
        workspaceId: wsId,
        windowDays,
        onEvent: sendEvent,
      });
      res.end();
    } catch (err) {
      sendEvent({ type: 'error', error: formatLlmError(err) });
      res.end();
    }
  });

  // Stage 2: Approve & Execute Pending Decision -> Append SHA-256 SessionRecord
  app.post('/api/funds/:fundId/approve', (req, res) => {
    const wsId = getWorkspaceId(req);
    const fundId = req.params.fundId;
    if (!isValidSlug(fundId)) {
      res.status(400).json({ error: 'Invalid fund ID.' });
      return;
    }
    try {
      const modeRaw = (req.body as { executionMode?: string } | undefined)?.executionMode;
      const executionMode: ExecutionMode = modeRaw === 'autopilot' ? 'autopilot' : 'manual';
      const fund = executePendingDecision(fundId, wsId, executionMode);
      res.json({ fund });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Execution failed' });
    }
  });

  app.post('/api/funds/:fundId/discard', (req, res) => {
    const wsId = getWorkspaceId(req);
    const fundId = req.params.fundId;
    if (!isValidSlug(fundId)) {
      res.status(400).json({ error: 'Invalid fund ID.' });
      return;
    }
    try {
      savePendingDecision(fundId, null, wsId);
      res.json({ fund: replayFund(fundId, wsId) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Discard failed' });
    }
  });

  // Kill Switch: Halt / Resume
  app.post('/api/funds/:fundId/control', (req, res) => {
    const wsId = getWorkspaceId(req);
    const fundId = req.params.fundId;
    if (!isValidSlug(fundId)) {
      res.status(400).json({ error: 'Invalid fund ID.' });
      return;
    }
    try {
      const body = req.body as { halted?: boolean; reason?: string };
      setFundControl(fundId, Boolean(body.halted), body.reason, wsId);
      res.json({ fund: replayFund(fundId, wsId) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Control update failed' });
    }
  });

  // ---------- Unified Backtesting & Saved Research ----------

  app.get('/api/research', (req, res) => {
    try {
      const wsId = getWorkspaceId(req);
      res.json({ runs: listBacktestResearch(wsId) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list research' });
    }
  });

  app.get('/api/research/:id', (req, res) => {
    const wsId = getWorkspaceId(req);
    const id = req.params.id;
    if (!isValidSlug(id)) {
      res.status(400).json({ error: 'Invalid research ID.' });
      return;
    }
    const found = getBacktestResearch(id, wsId);
    if (!found) {
      res.status(404).json({ error: 'Research run not found.' });
      return;
    }
    res.json({ result: found });
  });

  app.post('/api/backtest/run', async (req, res) => {
    if (!checkRateLimit(req.ip || 'local', 'backtest', 10, 60_000)) {
      res.status(429).json({ error: 'Too many backtest runs in the last minute. Please wait a moment.' });
      return;
    }
    try {
      const wsId = getWorkspaceId(req);
      const body = req.body as {
        mandateSlug?: string;
        mandate?: Partial<FundMandateSpec>;
        universe?: unknown;
        days?: number;
      };

      const universe = sanitizeUniverse(body.universe);
      let mandate: FundMandateSpec | null = null;
      if (body.mandate) {
        mandate = sanitizeMandateInput(body.mandate);
      } else if (body.mandateSlug && isValidSlug(body.mandateSlug)) {
        mandate = getMandate(body.mandateSlug, wsId);
      }
      if (!mandate) {
        res.status(400).json({ error: 'Provide a valid mandate to backtest.' });
        return;
      }

      const result = await runMandateBacktest({
        mandate,
        universe,
        days: Number(body.days) || 90,
        workspaceId: wsId,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: formatLlmError(err) });
    }
  });

  // ---------- CoinGecko Pro Solana Markets, Megafilter & Deep On-Chain Discovery ----------

  app.get('/api/markets/macro', async (_req, res) => {
    try {
      const data = await fetchGlobalMacro();
      res.json({ tier: getCoinGeckoTier(), ...data });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Macro lookup failed' });
    }
  });

  app.get('/api/markets/solana', async (req, res) => {
    try {
      const feed = typeof req.query.feed === 'string' ? req.query.feed : 'overview';
      const page = Math.min(20, Math.max(1, Number(req.query.page) || 1));
      const perPage = Math.min(250, Math.max(10, Number(req.query.perPage) || 100));
      const category = typeof req.query.category === 'string' ? req.query.category : 'solana-ecosystem';
      const order = typeof req.query.order === 'string' ? req.query.order : 'market_cap_desc';
      const sort = typeof req.query.sort === 'string' ? req.query.sort : 'h24_volume_usd_desc';

      if (feed === 'ecosystem') {
        const marketsRes = await fetchSolanaEcosystemMarkets({ page, perPage, category, order });
        res.json({
          tier: getCoinGeckoTier(),
          feed,
          page: marketsRes.page,
          perPage: marketsRes.perPage,
          hasMore: marketsRes.hasMore,
          coins: marketsRes.coins,
          provenance: [marketsRes.provenance],
        });
        return;
      }

      if (feed === 'trending') {
        const poolsRes = await fetchSolanaTrendingPools(page);
        res.json({
          tier: getCoinGeckoTier(),
          feed,
          page: poolsRes.page,
          hasMore: poolsRes.pools.length >= 20,
          pools: poolsRes.pools,
          provenance: [poolsRes.provenance],
        });
        return;
      }

      if (feed === 'new_pools') {
        const poolsRes = await fetchSolanaNewPools(page);
        res.json({
          tier: getCoinGeckoTier(),
          feed,
          page: poolsRes.page,
          hasMore: poolsRes.pools.length >= 20,
          pools: poolsRes.pools,
          provenance: [poolsRes.provenance],
        });
        return;
      }

      if (feed === 'top_pools') {
        const poolsRes = await fetchSolanaTopPools(page, sort);
        res.json({
          tier: getCoinGeckoTier(),
          feed,
          page: poolsRes.page,
          hasMore: poolsRes.pools.length >= 20,
          pools: poolsRes.pools,
          provenance: [poolsRes.provenance],
        });
        return;
      }

      const [marketsRes, poolsRes] = await Promise.all([
        fetchSolanaEcosystemMarkets({ page: 1, perPage: 100, category, order }),
        fetchSolanaTrendingPools(1).catch(() => ({
          pools: [],
          page: 1,
          provenance: null as DataProvenanceEntry | null,
        })),
      ]);
      res.json({
        tier: getCoinGeckoTier(),
        coins: marketsRes.coins,
        trendingPools: poolsRes.pools,
        hasMore: marketsRes.hasMore,
        provenance: [
          marketsRes.provenance,
          ...(poolsRes.provenance ? [poolsRes.provenance] : []),
        ],
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load Solana market data';
      res.status(502).json({ error: message });
    }
  });

  app.get('/api/markets/solana/megafilter', async (req, res) => {
    try {
      const parseNum = (v: unknown): number | null => {
        if (typeof v !== 'string' || !v.trim()) return null;
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 ? n : null;
      };
      const result = await fetchSolanaMegafilter({
        page: Math.min(10, Math.max(1, Number(req.query.page) || 1)),
        sort: typeof req.query.sort === 'string' ? req.query.sort : 'h24_volume_usd_desc',
        dex: typeof req.query.dex === 'string' ? req.query.dex : undefined,
        minReserveUsd: parseNum(req.query.minReserveUsd),
        minFdvUsd: parseNum(req.query.minFdvUsd),
        maxFdvUsd: parseNum(req.query.maxFdvUsd),
        minVol24hUsd: parseNum(req.query.minVol24hUsd),
        minBuys24h: parseNum(req.query.minBuys24h),
        maxPoolAgeHours: parseNum(req.query.maxPoolAgeHours),
        noHoneypot: req.query.noHoneypot === 'true',
      });
      res.json({
        tier: getCoinGeckoTier(),
        page: result.page,
        hasMore: result.pools.length >= 20,
        usedFallback: Boolean(result.usedFallback),
        pools: result.pools,
        provenance: [result.provenance],
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Megafilter query failed',
      });
    }
  });

  app.get('/api/markets/solana/pool/:poolAddress', async (req, res) => {
    const poolAddress = req.params.poolAddress.trim();
    if (!isValidSolanaAddress(poolAddress)) {
      res.status(400).json({ error: 'Invalid Solana pool address format.' });
      return;
    }
    const mintParam = typeof req.query.mint === 'string' ? req.query.mint.trim() : null;
    if (mintParam && !isValidSolanaAddress(mintParam)) {
      res.status(400).json({ error: 'Invalid Solana SPL mint address format.' });
      return;
    }
    try {
      const detail = await fetchSolanaPoolDetail(poolAddress, mintParam);
      res.json(detail);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to load Solana pool details',
      });
    }
  });

  app.get('/api/markets/search', async (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (query.length < 1 || query.length > 64) {
      res.json({ coins: [] });
      return;
    }
    try {
      const coins = await searchCoinGeckoCoins(query);
      res.json({ coins });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Search failed' });
    }
  });

  app.get('/api/markets/solana-token/:mint', async (req, res) => {
    const mint = req.params.mint.trim();
    if (!isValidSolanaAddress(mint)) {
      res.status(400).json({ error: 'Invalid Solana SPL token address format.' });
      return;
    }
    try {
      const data = await fetchOnchainSolanaToken(mint);
      res.json(data);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Token lookup failed' });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    const llm = getActiveLlmInfo();
    console.log(
      `LongTail Fund v2 listening on http://localhost:${PORT} (WS: /ws/quotes, CoinGecko: ${getCoinGeckoTier()}, LLM: ${llm.provider}/${llm.model})`,
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start LongTail Fund server:', err);
  process.exit(1);
});
