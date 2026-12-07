import type { Server as HttpServer } from 'http';
import WebSocket, { WebSocketServer } from 'ws';
import {
  fetchLiveSimplePrices,
  isValidCoinId,
  isValidSolanaAddress,
} from './coingecko.ts';
import type {
  LiveQuoteTick,
  QuoteFeedSource,
  QuoteWsClientMessage,
  QuoteWsServerMessage,
} from '../src/types/hedgeFund.ts';

interface SubscribedAsset {
  coinId: string;
  solanaMint?: string;
}

interface ClientState {
  ws: WebSocket;
  assets: Map<string, SubscribedAsset>; // coinId -> asset
  alive: boolean;
}

const COINGECKO_WS_BASE = 'wss://stream.coingecko.com/v1';
const REST_POLL_MS = 10_000;
const HEARTBEAT_MS = 25_000;
const MAX_ASSETS_PER_CLIENT = 30;

function getApiKey(): string | null {
  const k = (process.env.COINGECKO_API_KEY || '').trim();
  return k.length > 0 ? k : null;
}

/**
 * Multiplexed Real-Time Quote Hub on `/ws/quotes`:
 * - Maintains ONE upstream CoinGecko Pro WebSocket connection (`CGSimplePrice` + `OnchainSimpleTokenPrice`)
 *   so the Pro API key stays strictly server-side and concurrent connection limits are never breached.
 * - Immediately seeds connected clients via CoinGecko Pro REST so prices appear in <500ms.
 * - Automatically falls back to 10-second CoinGecko Pro batch polling over the exact same WebSocket
 *   if upstream CoinGecko WS is unavailable or restricted on the active API key tier.
 */
export function attachQuoteWebSocketHub(httpServer: HttpServer) {
  const wss = new WebSocketServer({ server: httpServer, path: '/ws/quotes' });
  const clients = new Set<ClientState>();

  // Global quote cache & reverse mint->coinId index
  const quoteCache = new Map<string, LiveQuoteTick>();
  const mintToCoinIds = new Map<string, Set<string>>();

  let upstreamWs: WebSocket | null = null;
  let upstreamConnected = false;
  let upstreamDisabledByTier = false;
  let upstreamLastTickMs = 0;
  let upstreamReconnectTimer: NodeJS.Timeout | null = null;
  let upstreamReconnectDelayMs = 2_000;
  let restPollTimer: NodeJS.Timeout | null = null;
  let restPollInFlight = false;

  function getActiveFeedSource(): QuoteFeedSource {
    if (upstreamConnected && Date.now() - upstreamLastTickMs < 35_000 && upstreamLastTickMs > 0) {
      return 'coingecko_ws';
    }
    if (quoteCache.size > 0) {
      return 'coingecko_rest';
    }
    return upstreamConnected ? 'coingecko_ws' : 'connecting';
  }

  function collectAllSubscribedAssets(): Map<string, SubscribedAsset> {
    const merged = new Map<string, SubscribedAsset>();
    mintToCoinIds.clear();
    for (const c of clients) {
      for (const [coinId, asset] of c.assets.entries()) {
        const existing = merged.get(coinId);
        const mint = asset.solanaMint || existing?.solanaMint;
        merged.set(coinId, { coinId, solanaMint: mint });
        if (mint) {
          const set = mintToCoinIds.get(mint.toLowerCase()) ?? new Set<string>();
          set.add(coinId);
          mintToCoinIds.set(mint.toLowerCase(), set);
        }
      }
    }
    return merged;
  }

  function sendJson(ws: WebSocket, msg: QuoteWsServerMessage) {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(msg));
      } catch {
        // ignore closed socket race
      }
    }
  }

  function broadcastStatus() {
    const feedSource = getActiveFeedSource();
    const serverTime = new Date().toISOString();
    for (const c of clients) {
      sendJson(c.ws, {
        type: 'status',
        feedSource,
        subscribedCount: c.assets.size,
        serverTime,
      });
    }
  }

  function broadcastTicks(ticks: LiveQuoteTick[], feedSource: 'coingecko_ws' | 'coingecko_rest') {
    if (ticks.length === 0) return;
    for (const t of ticks) {
      quoteCache.set(t.coinId, t);
    }
    for (const c of clients) {
      const relevant = ticks.filter((t) => c.assets.has(t.coinId));
      if (relevant.length > 0) {
        sendJson(c.ws, { type: 'quotes', feedSource, ticks: relevant });
      }
    }
  }

  function syncUpstreamSubscriptions() {
    if (!upstreamWs || upstreamWs.readyState !== WebSocket.OPEN) return;
    const all = collectAllSubscribedAssets();
    if (all.size === 0) return;

    const cgCoinIds: string[] = [];
    const onchainTokens: string[] = [];

    for (const asset of all.values()) {
      if (!asset.coinId.startsWith('spl:') && isValidCoinId(asset.coinId)) {
        cgCoinIds.push(asset.coinId);
      }
      if (asset.solanaMint && isValidSolanaAddress(asset.solanaMint)) {
        onchainTokens.push(`solana:${asset.solanaMint}`);
      } else if (asset.coinId.startsWith('spl:')) {
        const mint = asset.coinId.slice(4);
        if (isValidSolanaAddress(mint)) onchainTokens.push(`solana:${mint}`);
      }
    }

    try {
      if (cgCoinIds.length > 0) {
        upstreamWs.send(
          JSON.stringify({
            command: 'message',
            identifier: JSON.stringify({ channel: 'CGSimplePrice' }),
            data: JSON.stringify({
              coin_id: cgCoinIds.slice(0, 95),
              action: 'set_tokens',
            }),
          }),
        );
      }
      if (onchainTokens.length > 0) {
        upstreamWs.send(
          JSON.stringify({
            command: 'message',
            identifier: JSON.stringify({ channel: 'OnchainSimpleTokenPrice' }),
            data: JSON.stringify({
              'network_id:token_addresses': onchainTokens.slice(0, 95),
              action: 'set_tokens',
            }),
          }),
        );
      }
    } catch {
      // Upstream reconnect loop will recover
    }
  }

  function handleUpstreamMessage(raw: WebSocket.RawData) {
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(String(raw)) as Record<string, unknown>;
    } catch {
      return;
    }

    const msgType = typeof payload.type === 'string' ? payload.type : '';
    if (msgType === 'ping' || msgType === 'welcome') return;
    if (msgType === 'confirm_subscription') {
      syncUpstreamSubscriptions();
      return;
    }

    // CoinGecko WS frames may arrive top-level or nested under `message`
    const body =
      payload.message && typeof payload.message === 'object'
        ? (payload.message as Record<string, unknown>)
        : payload;

    const channelCode = typeof body.c === 'string' ? body.c : '';
    const nowIso = new Date().toISOString();
    const ticks: LiveQuoteTick[] = [];

    // CGSimplePrice (C1): { c: "C1", i: "solana", p: 182.45, pp: 3.21 }
    if (channelCode === 'C1' && typeof body.i === 'string') {
      const price = Number(body.p);
      if (Number.isFinite(price) && price > 0) {
        const changePct = body.pp !== undefined && body.pp !== null ? Number(body.pp) : null;
        ticks.push({
          coinId: body.i,
          priceUsd: price,
          change24hPct: changePct !== null && Number.isFinite(changePct) ? changePct : null,
          updatedAt: nowIso,
          source: 'coingecko_ws',
        });
      }
    }

    // OnchainSimpleTokenPrice (G1): { c: "G1", n: "solana", ta: "<mint>", p: 0.012, pp: -1.4 }
    if (channelCode === 'G1' && typeof body.ta === 'string') {
      const price = Number(body.p);
      if (Number.isFinite(price) && price > 0) {
        const mintKey = body.ta.toLowerCase();
        const changePct = body.pp !== undefined && body.pp !== null ? Number(body.pp) : null;
        const mappedIds = mintToCoinIds.get(mintKey);
        const targetIds = mappedIds && mappedIds.size > 0 ? Array.from(mappedIds) : [`spl:${body.ta}`];
        for (const cid of targetIds) {
          ticks.push({
            coinId: cid,
            priceUsd: price,
            change24hPct: changePct !== null && Number.isFinite(changePct) ? changePct : null,
            updatedAt: nowIso,
            source: 'coingecko_ws',
            solanaMint: body.ta,
          });
        }
      }
    }

    if (ticks.length > 0) {
      const wasRest = upstreamLastTickMs === 0 || Date.now() - upstreamLastTickMs >= 35_000;
      upstreamLastTickMs = Date.now();
      broadcastTicks(ticks, 'coingecko_ws');
      if (wasRest) broadcastStatus();
    }
  }

  function scheduleUpstreamReconnect() {
    if (upstreamReconnectTimer || upstreamDisabledByTier || clients.size === 0) return;
    const delay = upstreamReconnectDelayMs;
    upstreamReconnectDelayMs = Math.min(30_000, Math.round(upstreamReconnectDelayMs * 1.8));
    upstreamReconnectTimer = setTimeout(() => {
      upstreamReconnectTimer = null;
      ensureUpstreamConnection();
    }, delay);
  }

  function ensureUpstreamConnection() {
    const apiKey = getApiKey();
    if (!apiKey || upstreamDisabledByTier || clients.size === 0) return;
    if (
      upstreamWs &&
      (upstreamWs.readyState === WebSocket.OPEN || upstreamWs.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    const url = `${COINGECKO_WS_BASE}?x_cg_pro_api_key=${encodeURIComponent(apiKey)}`;
    const ws = new WebSocket(url, { handshakeTimeout: 8_000 });
    upstreamWs = ws;

    ws.on('open', () => {
      upstreamConnected = true;
      upstreamReconnectDelayMs = 2_000;
      try {
        ws.send(
          JSON.stringify({
            command: 'subscribe',
            identifier: JSON.stringify({ channel: 'CGSimplePrice' }),
          }),
        );
        ws.send(
          JSON.stringify({
            command: 'subscribe',
            identifier: JSON.stringify({ channel: 'OnchainSimpleTokenPrice' }),
          }),
        );
      } catch {
        // ignore
      }
      setTimeout(() => syncUpstreamSubscriptions(), 600);
      broadcastStatus();
    });

    ws.on('message', (data) => handleUpstreamMessage(data));

    ws.on('unexpected-response', (_req, res) => {
      // If CoinGecko rejects WS with 401/403, gracefully lock onto REST live polling
      if (res.statusCode === 401 || res.statusCode === 403) {
        upstreamDisabledByTier = true;
      }
      upstreamConnected = false;
      broadcastStatus();
    });

    ws.on('error', () => {
      upstreamConnected = false;
    });

    ws.on('close', () => {
      upstreamConnected = false;
      upstreamWs = null;
      broadcastStatus();
      scheduleUpstreamReconnect();
    });
  }

  async function runRestPollBatch(force = false) {
    if (restPollInFlight || clients.size === 0) return;
    // Skip REST poll if CoinGecko Pro WS delivered fresh ticks within the last 15s (unless forced on subscribe)
    if (!force && upstreamConnected && Date.now() - upstreamLastTickMs < 15_000) {
      return;
    }

    const all = collectAllSubscribedAssets();
    if (all.size === 0) return;

    restPollInFlight = true;
    try {
      const coinIds = Array.from(all.keys());
      const solanaMints: Record<string, string | undefined> = {};
      for (const [cid, asset] of all.entries()) {
        if (asset.solanaMint) solanaMints[cid] = asset.solanaMint;
      }

      const { prices, changes24h, fetchedAt } = await fetchLiveSimplePrices(coinIds, solanaMints);
      const ticks: LiveQuoteTick[] = [];
      for (const [cid, price] of Object.entries(prices)) {
        if (!Number.isFinite(price) || price <= 0) continue;
        const prev = quoteCache.get(cid);
        const liveChange = changes24h[cid] !== undefined ? changes24h[cid] : (prev?.change24hPct ?? null);
        ticks.push({
          coinId: cid,
          priceUsd: price,
          change24hPct: liveChange,
          updatedAt: fetchedAt,
          source: 'coingecko_rest',
          solanaMint: solanaMints[cid],
        });
      }
      if (ticks.length > 0) {
        broadcastTicks(ticks, 'coingecko_rest');
        broadcastStatus();
      }
    } catch {
      // Non-fatal: next poll cycle will retry
    } finally {
      restPollInFlight = false;
    }
  }

  function ensureRestPoller() {
    if (restPollTimer) return;
    restPollTimer = setInterval(() => {
      if (clients.size === 0) {
        if (restPollTimer) {
          clearInterval(restPollTimer);
          restPollTimer = null;
        }
        if (upstreamWs) {
          try {
            upstreamWs.close();
          } catch {
            // ignore
          }
          upstreamWs = null;
          upstreamConnected = false;
        }
        return;
      }
      void runRestPollBatch(false);
    }, REST_POLL_MS);
  }

  // Heartbeat to prune dead browser connections
  const heartbeat = setInterval(() => {
    for (const c of clients) {
      if (!c.alive) {
        try {
          c.ws.terminate();
        } catch {
          // ignore
        }
        clients.delete(c);
        continue;
      }
      c.alive = false;
      try {
        c.ws.ping();
      } catch {
        // ignore
      }
    }
  }, HEARTBEAT_MS);

  wss.on('close', () => {
    clearInterval(heartbeat);
    if (restPollTimer) clearInterval(restPollTimer);
    if (upstreamReconnectTimer) clearTimeout(upstreamReconnectTimer);
    if (upstreamWs) {
      try {
        upstreamWs.close();
      } catch {
        // ignore
      }
    }
  });

  wss.on('connection', (ws) => {
    const client: ClientState = {
      ws,
      assets: new Map(),
      alive: true,
    };
    clients.add(client);

    ws.on('pong', () => {
      client.alive = true;
    });

    sendJson(ws, {
      type: 'status',
      feedSource: getActiveFeedSource(),
      subscribedCount: 0,
      serverTime: new Date().toISOString(),
    });

    ws.on('message', (raw) => {
      let msg: QuoteWsClientMessage;
      try {
        msg = JSON.parse(String(raw)) as QuoteWsClientMessage;
      } catch {
        return;
      }

      if (msg.type !== 'subscribe' || !Array.isArray(msg.assets)) return;

      client.assets.clear();
      const cachedTicks: LiveQuoteTick[] = [];

      for (const item of msg.assets.slice(0, MAX_ASSETS_PER_CLIENT)) {
        const cid = typeof item?.coinId === 'string' ? item.coinId.trim() : '';
        if (!cid || !isValidCoinId(cid)) continue;
        const mint =
          typeof item.solanaMint === 'string' && isValidSolanaAddress(item.solanaMint.trim())
            ? item.solanaMint.trim()
            : cid.startsWith('spl:') && isValidSolanaAddress(cid.slice(4))
              ? cid.slice(4)
              : undefined;

        client.assets.set(cid, { coinId: cid, solanaMint: mint });
        const cached = quoteCache.get(cid);
        if (cached) cachedTicks.push(cached);
      }

      sendJson(ws, {
        type: 'status',
        feedSource: getActiveFeedSource(),
        subscribedCount: client.assets.size,
        serverTime: new Date().toISOString(),
      });

      if (cachedTicks.length > 0) {
        const src = cachedTicks.some((t) => t.source === 'coingecko_ws')
          ? 'coingecko_ws'
          : 'coingecko_rest';
        sendJson(ws, { type: 'quotes', feedSource: src, ticks: cachedTicks });
      }

      if (client.assets.size > 0) {
        ensureUpstreamConnection();
        syncUpstreamSubscriptions();
        ensureRestPoller();
        // Fast initial seed so prices appear immediately
        void runRestPollBatch(true);
      }
    });

    ws.on('close', () => {
      clients.delete(client);
      collectAllSubscribedAssets();
    });

    ws.on('error', () => {
      clients.delete(client);
    });
  });

  return {
    getStats: () => ({
      connectedClients: clients.size,
      feedSource: getActiveFeedSource(),
      cachedQuotes: quoteCache.size,
      upstreamConnected,
    }),
  };
}
