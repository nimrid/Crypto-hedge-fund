import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AssetInput,
  LiveQuoteTick,
  QuoteFeedSource,
  QuoteWsServerMessage,
  ReplayedFundState,
} from '../types/hedgeFund.ts';

export type TickDirection = 'up' | 'down' | 'flat';

export interface LiveQuotesState {
  quotes: Record<string, LiveQuoteTick>;
  directions: Record<string, TickDirection>;
  feedSource: QuoteFeedSource;
  wsConnected: boolean;
  lastTickAt: string | null;
}

/**
 * Real-time browser WebSocket client connecting to `/ws/quotes` on the same origin.
 * Reconnects automatically with exponential backoff and re-subscribes whenever the
 * active fund's universe changes.
 */
export function useLiveQuotes(assets: AssetInput[]): LiveQuotesState {
  const [quotes, setQuotes] = useState<Record<string, LiveQuoteTick>>({});
  const [directions, setDirections] = useState<Record<string, TickDirection>>({});
  const [feedSource, setFeedSource] = useState<QuoteFeedSource>('connecting');
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [lastTickAt, setLastTickAt] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const prevPricesRef = useRef<Record<string, number>>({});
  const flashTimersRef = useRef<Record<string, number>>({});

  const subscriptionPayload = useMemo(() => {
    const clean = assets
      .filter((a) => Boolean(a?.id))
      .map((a) => ({ coinId: a.id, solanaMint: a.solanaMint }));
    return JSON.stringify({ type: 'subscribe', assets: clean });
  }, [assets]);

  const latestPayloadRef = useRef<string>(subscriptionPayload);
  latestPayloadRef.current = subscriptionPayload;

  // Send updated subscription whenever universe changes on an open socket
  useEffect(() => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(subscriptionPayload);
      } catch {
        // reconnect will handle
      }
    }
  }, [subscriptionPayload]);

  useEffect(() => {
    let disposed = false;
    let reconnectTimer: number | null = null;
    let retryDelay = 1_500;

    function connect() {
      if (disposed) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${protocol}//${window.location.host}/ws/quotes`;

      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch {
        scheduleReconnect();
        return;
      }

      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed) return;
        setWsConnected(true);
        retryDelay = 1_500;
        try {
          ws.send(latestPayloadRef.current);
        } catch {
          // ignore
        }
      };

      ws.onmessage = (event) => {
        if (disposed) return;
        let msg: QuoteWsServerMessage;
        try {
          msg = JSON.parse(String(event.data)) as QuoteWsServerMessage;
        } catch {
          return;
        }

        if (msg.type === 'status') {
          setFeedSource(msg.feedSource);
        } else if (msg.type === 'quotes' && Array.isArray(msg.ticks)) {
          setFeedSource(msg.feedSource);
          const nowIso = msg.ticks[0]?.updatedAt ?? new Date().toISOString();
          setLastTickAt(nowIso);

          const nextDirs: Record<string, TickDirection> = {};
          setQuotes((prev) => {
            const next = { ...prev };
            for (const t of msg.ticks) {
              const prevPrice = prevPricesRef.current[t.coinId];
              if (prevPrice !== undefined && prevPrice > 0 && Math.abs(t.priceUsd - prevPrice) > 1e-12) {
                nextDirs[t.coinId] = t.priceUsd > prevPrice ? 'up' : 'down';
              }
              prevPricesRef.current[t.coinId] = t.priceUsd;
              next[t.coinId] = t;
            }
            return next;
          });

          const dirKeys = Object.keys(nextDirs);
          if (dirKeys.length > 0) {
            setDirections((prev) => ({ ...prev, ...nextDirs }));
            for (const cid of dirKeys) {
              const existingTimer = flashTimersRef.current[cid];
              if (existingTimer) window.clearTimeout(existingTimer);
              flashTimersRef.current[cid] = window.setTimeout(() => {
                setDirections((prev) => ({ ...prev, [cid]: 'flat' }));
              }, 900);
            }
          }
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        setWsConnected(false);
        wsRef.current = null;
        scheduleReconnect();
      };

      ws.onerror = () => {
        if (disposed) return;
        setWsConnected(false);
      };
    }

    function scheduleReconnect() {
      if (disposed || reconnectTimer !== null) return;
      const delay = retryDelay;
      retryDelay = Math.min(15_000, Math.round(retryDelay * 1.7));
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delay);
    }

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      for (const timer of Object.values(flashTimersRef.current)) {
        window.clearTimeout(timer);
      }
      flashTimersRef.current = {};
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // ignore
        }
        wsRef.current = null;
      }
    };
  }, []);

  return { quotes, directions, feedSource, wsConnected, lastTickAt };
}

/**
 * Pure in-memory mark-to-market overlay driven by real-time WebSocket quotes.
 * Recomputes live NAV, return, drawdown, and gross/net exposure without hitting disk.
 */
export function applyLiveQuotesToFund(
  fund: ReplayedFundState | null,
  quotes: Record<string, LiveQuoteTick>,
): ReplayedFundState | null {
  if (!fund) return null;

  const nextMarks: Record<string, number> = { ...fund.latestMarks };
  let latestTimestamp = fund.marksLiveAsOf ?? null;
  let updatedAny = false;

  for (const a of fund.manifest.universe) {
    const q = quotes[a.id];
    if (q && q.priceUsd > 0) {
      nextMarks[a.id] = q.priceUsd;
      latestTimestamp = q.updatedAt;
      updatedAny = true;
    }
  }

  for (const pos of Object.values(fund.positions)) {
    const q = quotes[pos.coinId];
    if (q && q.priceUsd > 0) {
      nextMarks[pos.coinId] = q.priceUsd;
      latestTimestamp = q.updatedAt;
      updatedAny = true;
    }
  }

  if (!updatedAny) return fund;

  let holdingsVal = 0;
  let grossVal = 0;
  let netVal = 0;

  for (const pos of Object.values(fund.positions)) {
    if (Math.abs(pos.qty) <= 1e-8) continue;
    const mark = nextMarks[pos.coinId] ?? pos.avgPrice;
    const mv = pos.qty * mark;
    holdingsVal += mv;
    grossVal += Math.abs(mv);
    netVal += mv;
  }

  const nav = Number(Math.max(0, fund.cash + holdingsVal).toFixed(2));
  const peakNav = Math.max(fund.peakNav, nav);
  const drawdownPct = peakNav > 0 ? Number(((peakNav - nav) / peakNav).toFixed(4)) : 0;
  const initialCap = fund.manifest.mandate.capital || 100_000;
  const cumulativeReturnPct = Number((((nav - initialCap) / initialCap) * 100).toFixed(2));
  const grossExposure = nav > 0 ? Number((grossVal / nav).toFixed(4)) : 0;
  const netExposure = nav > 0 ? Number((netVal / nav).toFixed(4)) : 0;

  return {
    ...fund,
    nav,
    peakNav,
    drawdownPct,
    cumulativeReturnPct,
    grossExposure,
    netExposure,
    latestMarks: nextMarks,
    marksLiveAsOf: latestTimestamp,
  };
}
