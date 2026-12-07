import { GoogleGenAI, ThinkingLevel, Type, type Schema } from '@google/genai';
import { AGENT_CATALOG } from '../src/data/agents.ts';
import type {
  AgentId,
  AnalystOpinion,
  GlobalMacroSnapshot,
  QuantIndicators,
  SignalDirection,
  TokenMarketSnapshot,
} from '../src/types/hedgeFund.ts';

const GEMINI_MODEL = 'gemini-4-hydrogen';
const DEFAULT_META_BASE = 'https://api.meta.ai/v1';
const DEFAULT_META_MODEL = 'muse-spark-1.3';
const ALLOWED_META_HOSTS = new Set(['api.meta.ai', 'api.llama.com']);

let cachedGeminiClient: GoogleGenAI | null = null;
let cachedGeminiApiKey = '';

function cleanEnvValue(val: string | undefined): string {
  return (val ?? '').trim().replace(/^["']|["']$/g, '').trim();
}

function getMetaApiKey(): string {
  const candidates = [
    process.env.META_MODEL_API_KEY,
    process.env.MODEL_API_KEY,
    process.env.META_API_KEY,
  ];
  for (const c of candidates) {
    const cleaned = cleanEnvValue(c);
    if (cleaned && !cleaned.startsWith('MY_META') && !cleaned.startsWith('MY_MODEL')) {
      return cleaned;
    }
  }
  return '';
}

function getMetaBaseUrl(): string {
  const raw = cleanEnvValue(process.env.META_MODEL_API_BASE) || DEFAULT_META_BASE;
  const parsed = new URL(raw);
  if (parsed.protocol !== 'https:' || !ALLOWED_META_HOSTS.has(parsed.hostname)) {
    throw new Error(
      `Unsupported META_MODEL_API_BASE host (${parsed.hostname}). Expected https://api.meta.ai/v1.`,
    );
  }
  return raw.replace(/\/+$/, '');
}

function getMetaModelName(): string {
  return cleanEnvValue(process.env.META_MODEL_NAME) || DEFAULT_META_MODEL;
}

function getGeminiApiKey(): string {
  const cleaned = cleanEnvValue(process.env.GEMINI_API_KEY);
  if (!cleaned || cleaned === 'MY_GEMINI_API_KEY') return '';
  return cleaned;
}

export function getActiveLlmInfo(): {
  provider: 'meta' | 'gemini' | 'unconfigured';
  model: string;
  baseUrl: string;
} {
  if (getMetaApiKey()) {
    return {
      provider: 'meta',
      model: getMetaModelName(),
      baseUrl: getMetaBaseUrl(),
    };
  }
  if (getGeminiApiKey()) {
    return {
      provider: 'gemini',
      model: GEMINI_MODEL,
      baseUrl: 'https://generativelanguage.googleapis.com',
    };
  }
  return {
    provider: 'unconfigured',
    model: DEFAULT_META_MODEL,
    baseUrl: DEFAULT_META_BASE,
  };
}

export function getGeminiClient(): GoogleGenAI {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error(
      'No LLM API key configured. Add META_MODEL_API_KEY (for https://api.meta.ai/v1) or GEMINI_API_KEY in Settings > Secrets.',
    );
  }
  if (!cachedGeminiClient || cachedGeminiApiKey !== apiKey) {
    cachedGeminiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedGeminiApiKey = apiKey;
  }
  return cachedGeminiClient;
}

export function formatLlmError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('Meta Model API HTTP 401') || raw.includes('Meta Model API HTTP 403')) {
    return 'Meta Model API authentication failed (401/403). Please verify your META_MODEL_API_KEY in Settings > Secrets.';
  }
  if (raw.includes('Meta Model API HTTP 429')) {
    return 'Meta Model API rate limit exceeded (429). Please retry in a moment.';
  }
  if (
    raw.includes('API_KEY_INVALID') ||
    raw.includes('API key not valid') ||
    raw.includes('ACCESS_TOKEN_TYPE_UNSUPPORTED') ||
    raw.includes('UNAUTHENTICATED') ||
    raw.includes('PERMISSION_DENIED')
  ) {
    return 'LLM API authentication failed (401/403). Please verify META_MODEL_API_KEY or GEMINI_API_KEY in Settings > Secrets.';
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return 'LLM API rate limit or quota exceeded (429). Please retry in a moment or check Settings > Secrets.';
  }
  return raw;
}

function extractJsonString(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return candidate.slice(firstBrace, lastBrace + 1);
  }
  return candidate;
}

async function callMetaChatCompletion(params: {
  systemInstruction: string;
  userPrompt: string;
  expectJson: boolean;
}): Promise<string> {
  const apiKey = getMetaApiKey();
  const baseUrl = getMetaBaseUrl();
  const model = getMetaModelName();
  const endpoint = `${baseUrl}/chat/completions`;

  let useResponseFormat = params.expectJson;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 35_000);

      const body: Record<string, unknown> = {
        model,
        messages: [
          { role: 'system', content: params.systemInstruction },
          { role: 'user', content: params.userPrompt },
        ],
        temperature: 0.2,
      };
      if (useResponseFormat) {
        body.response_format = { type: 'json_object' };
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (res.status === 400 && useResponseFormat) {
        useResponseFormat = false;
        continue;
      }

      if ((res.status === 429 || res.status === 503) && attempt < 2) {
        await new Promise((r) => setTimeout(r, 1_200 * (attempt + 1)));
        continue;
      }

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new Error(`Meta Model API HTTP ${res.status}: ${errBody.slice(0, 220)}`);
      }

      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string | null } }>;
      };
      const content = data.choices?.[0]?.message?.content ?? '';
      if (!content.trim()) {
        throw new Error('Meta Model API returned an empty completion.');
      }
      return content.trim();
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (
        attempt < 2 &&
        !lastError.message.includes('HTTP 401') &&
        !lastError.message.includes('HTTP 403')
      ) {
        await new Promise((r) => setTimeout(r, 900 * (attempt + 1)));
        continue;
      }
      throw lastError;
    }
  }

  throw lastError ?? new Error('Meta Model API call failed.');
}

async function generateStructuredOrText(params: {
  systemInstruction: string;
  userPrompt: string;
  expectJson: boolean;
  geminiThinking?: ThinkingLevel;
  geminiSchema?: Schema;
}): Promise<string> {
  if (getMetaApiKey()) {
    const raw = await callMetaChatCompletion({
      systemInstruction: params.systemInstruction,
      userPrompt: params.userPrompt,
      expectJson: params.expectJson,
    });
    return params.expectJson ? extractJsonString(raw) : raw;
  }

  const ai = getGeminiClient();
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: params.userPrompt,
        config: {
          systemInstruction: params.systemInstruction,
          thinkingConfig: { thinkingLevel: params.geminiThinking ?? ThinkingLevel.LOW },
          ...(params.expectJson
            ? {
                responseMimeType: 'application/json',
                ...(params.geminiSchema ? { responseSchema: params.geminiSchema } : {}),
              }
            : {}),
        },
      });
      return (response.text ?? '').trim();
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      const isRateLimit =
        lastError.message.includes('429') || lastError.message.includes('RESOURCE_EXHAUSTED');
      if (isRateLimit && attempt < 2) {
        await new Promise((r) => setTimeout(r, 1_800 * (attempt + 1)));
        continue;
      }
      throw lastError;
    }
  }
  throw lastError ?? new Error('Gemini generation failed.');
}

const INVESTOR_PERSONA_INSTRUCTIONS: Partial<Record<AgentId, string>> = {
  warren_buffett:
    'You are Warren Buffett adapted to digital asset markets (long-only franchise discipline). Demand enduring network moats, disciplined supply (low FDV/MCap, high circulating %), deep liquidity, and ATH margin of safety.',
  charlie_munger:
    'You are Charlie Munger adapted to crypto markets (long-only quality & inversion). First invert how an asset can lose 80% (unvested FDV overhang, thin DEX pools, collapsing volume); reserve positive conviction only for durable leaders.',
  ben_graham:
    'You are Benjamin Graham adapted to digital assets (long-only deep statistical value). Seek large ATH discounts backed by strong 24h Volume/MCap utility and FDV/MCap near 1.0x.',
  peter_lynch:
    'You are Peter Lynch adapted to Solana & crypto (long-only GARP). Hunt for mid-cap protocols showing organic DEX buyer breadth (buy/sell ratio > 1.15), healthy turnover, and early trend velocity.',
  stanley_druckenmiller:
    'You are Stanley Druckenmiller adapted to crypto (long/short macro & regime trader). Express strong positive conviction in confirmed uptrends with volume support and decisive negative conviction (-0.4 to -0.9) in deteriorating downtrends.',
  michael_burry:
    'You are Michael Burry adapted to crypto (long/short contrarian). Express negative conviction (-0.4 to -0.9) on overbought, high-FDV dilution bubbles and positive conviction on deeply capitulated liquid protocols.',
  cathie_wood:
    'You are Cathie Wood adapted to Solana & crypto (long-only disruptive growth). Favor exponential ecosystem adoption, category leaders, positive 30d momentum, and volume breakout Z-scores.',
};

function buildAssetDossier(
  snapshots: Record<string, TokenMarketSnapshot>,
  indicators: Record<string, QuantIndicators>,
) {
  return Object.values(snapshots).map((s) => {
    const ind = indicators[s.coinId];
    return {
      coinId: s.coinId,
      ticker: s.symbol,
      name: s.name,
      market: {
        priceUsd: s.currentPrice,
        marketCapUsd: Math.round(s.marketCap),
        marketCapRank: s.marketCapRank,
        fdvUsd: s.fdv ? Math.round(s.fdv) : null,
        fdvToMcap: s.fdvToMcap,
        volume24hUsd: Math.round(s.volume24h),
        volumeToMcap: s.volumeToMcap,
        change24hPct: Number(s.priceChange24hPct.toFixed(2)),
        change7dPct: s.priceChange7dPct !== null ? Number(s.priceChange7dPct.toFixed(2)) : null,
        change30dPct: s.priceChange30dPct !== null ? Number(s.priceChange30dPct.toFixed(2)) : null,
        athUsd: s.ath,
        athDrawdownPct: s.athChangePct !== null ? Number(s.athChangePct.toFixed(2)) : null,
        circulatingRatioPct:
          s.circulatingRatio !== null ? Number((s.circulatingRatio * 100).toFixed(1)) : null,
        sentimentUpPct: s.sentimentUpPct,
        isTrending: s.isTrending,
        categories: s.categories,
      },
      technicals: ind
        ? {
            trendRegime: ind.trendRegime,
            rsi14: ind.rsi14,
            macdHistogram:
              ind.macdHistogram !== null ? Number(ind.macdHistogram.toFixed(6)) : null,
            bollingerPositionPct:
              ind.bollingerPosition !== null
                ? Number((ind.bollingerPosition * 100).toFixed(1))
                : null,
            annualizedVolatilityPct: Number((ind.annualizedVolatility * 100).toFixed(1)),
            adv20Usd: ind.adv20Usd,
            sharpeWindow: ind.sharpeWindow,
            maxDrawdownWindowPct: Number((ind.maxDrawdownWindow * 100).toFixed(1)),
            volumeZScore: ind.volumeZScore,
          }
        : null,
      solanaOnchainPool: s.onchainPool
        ? {
            dex: s.onchainPool.dexName,
            poolName: s.onchainPool.poolName,
            reserveUsd: Math.round(s.onchainPool.reserveUsd),
            poolVolume24hUsd: Math.round(s.onchainPool.volume24hUsd),
            buys24h: s.onchainPool.buys24h,
            sells24h: s.onchainPool.sells24h,
            buySellRatio: s.onchainPool.buySellRatio,
            top10HolderPct: s.onchainPool.top10HolderPct ?? null,
            holderCount: s.onchainPool.holderCount ?? null,
            gtScore: s.onchainPool.gtScore ?? null,
            mintAuthority: s.onchainPool.mintAuthority ?? null,
            freezeAuthority: s.onchainPool.freezeAuthority ?? null,
          }
        : null,
      derivatives: s.derivatives
        ? {
            openInterestUsd: s.derivatives.openInterestUsd,
            fundingRatePct: s.derivatives.fundingRatePct,
            perpVolume24hUsd: s.derivatives.perpVolume24hUsd,
            crowdingBias: s.derivatives.crowdingBias,
          }
        : null,
    };
  });
}

function directionFromConviction(c: number): SignalDirection {
  if (c > 0.12) return 'bullish';
  if (c < -0.12) return 'bearish';
  return 'neutral';
}

/**
 * Runs a single LLM Investor Persona emitting unified virattt/ai-hedge-fund v2 AnalystOpinions
 * with continuous conviction in [-1.0, +1.0], optional abstained flag, and grounded thesis.
 */
export async function runLlmInvestorAgent(
  agentId: AgentId,
  snapshots: Record<string, TokenMarketSnapshot>,
  indicators: Record<string, QuantIndicators>,
  macro: GlobalMacroSnapshot | null = null,
): Promise<AnalystOpinion[]> {
  const def = AGENT_CATALOG.find((a) => a.id === agentId);
  if (!def) throw new Error(`Unknown agent ID: ${agentId}`);

  const dossier = buildAssetDossier(snapshots, indicators);
  const personaPrompt = INVESTOR_PERSONA_INSTRUCTIONS[agentId] ?? def.description;
  const macroBlock = macro
    ? `\nGLOBAL CRYPTO MACRO REGIME (CoinGecko /global):\n${JSON.stringify(macro)}\n`
    : '';

  const userPrompt = `Evaluate every asset in the live CoinGecko market, derivatives & Solana on-chain dossier below and emit one calibrated opinion per coinId.

STRICT RULES:
- Emit a numeric "conviction" strictly between -1.0 (maximum bearish/short) and +1.0 (maximum bullish/long), where 0.0 is neutral.
- Set "abstained": true ONLY if the data is genuinely insufficient to form a view.
- Cite ONLY exact numbers from the JSON dossier below. Never invent metrics, news, or TVL.
- Keep "thesis" tight (2 sentences, <= 45 words) and populate "keyMetrics" with 2-3 verbatim callouts.
- Return ONLY valid JSON matching:
{"opinions":[{"coinId":"string","conviction":number,"abstained":boolean,"thesis":"string","keyMetrics":["string"]}]}
${macroBlock}
COINGECKO DOSSIER:
${JSON.stringify(dossier, null, 2)}`;

  const rawText = await generateStructuredOrText({
    systemInstruction: `${personaPrompt}\nReturn ONLY valid JSON matching the exact schema, with no markdown fences or extra text.`,
    userPrompt,
    expectJson: true,
    geminiThinking: ThinkingLevel.LOW,
    geminiSchema: {
      type: Type.OBJECT,
      properties: {
        opinions: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              coinId: { type: Type.STRING },
              conviction: {
                type: Type.NUMBER,
                description: 'Signed conviction strictly in [-1.0, +1.0]',
              },
              abstained: { type: Type.BOOLEAN },
              thesis: { type: Type.STRING },
              keyMetrics: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ['coinId', 'conviction', 'abstained', 'thesis', 'keyMetrics'],
          },
        },
      },
      required: ['opinions'],
    },
  });

  const parsed = JSON.parse(rawText) as {
    opinions?: Array<{
      coinId: string;
      conviction: number;
      abstained?: boolean;
      thesis: string;
      keyMetrics?: string[];
    }>;
  };

  const now = new Date().toISOString();
  const byCoin = new Map<string, AnalystOpinion>();

  for (const item of parsed.opinions ?? []) {
    const snap = snapshots[item.coinId];
    if (!snap) continue;
    const rawConv = Number(item.conviction);
    const conviction = Number.isFinite(rawConv)
      ? Number(Math.max(-1, Math.min(1, rawConv)).toFixed(3))
      : 0;
    byCoin.set(snap.coinId, {
      agentId,
      agentName: def.name,
      flavor: def.flavor,
      investmentApproach: def.investmentApproach,
      coinId: snap.coinId,
      ticker: snap.symbol,
      conviction,
      signal: directionFromConviction(conviction),
      confidence: Math.round(Math.min(100, Math.abs(conviction) * 100)),
      abstained: Boolean(item.abstained),
      thesis: String(item.thesis ?? '').trim() || 'Neutral stance on current CoinGecko metrics.',
      keyMetrics: (item.keyMetrics ?? []).slice(0, 3).map(String),
      timestamp: now,
    });
  }

  for (const snap of Object.values(snapshots)) {
    if (!byCoin.has(snap.coinId)) {
      byCoin.set(snap.coinId, {
        agentId,
        agentName: def.name,
        flavor: def.flavor,
        investmentApproach: def.investmentApproach,
        coinId: snap.coinId,
        ticker: snap.symbol,
        conviction: 0,
        signal: 'neutral',
        confidence: 0,
        abstained: true,
        thesis: 'Abstained due to missing conviction output.',
        keyMetrics: [`Price: $${snap.currentPrice}`],
        timestamp: now,
      });
    }
  }

  return Array.from(byCoin.values());
}

export async function generateBacktestPostMortem(params: {
  mandateName: string;
  tickers: string[];
  days: number;
  totalReturnPct: number;
  benchmarkReturnPct: number;
  alphaPct: number;
  sharpeRatio: number;
  maxDrawdownPct: number;
  totalTrades: number;
  totalCostsUsd: number;
  totalClamps: number;
  drawdownHalveSessions: number;
}): Promise<string> {
  return generateStructuredOrText({
    systemInstruction:
      'You are a Chief Investment Officer writing a crisp 3-sentence quantitative backtest debrief. Cite ONLY the exact numbers provided. Plain paragraph, no bullet points or headers.',
    userPrompt: `Summarize this multi-pod crypto hedge fund backtest from CoinGecko daily data:
- Mandate: ${params.mandateName}
- Universe: ${params.tickers.join(', ')} (${params.days}d window)
- Fund Return: ${params.totalReturnPct.toFixed(2)}% vs Benchmark ${params.benchmarkReturnPct.toFixed(2)}% (Alpha ${params.alphaPct.toFixed(2)}%)
- Sharpe: ${params.sharpeRatio.toFixed(2)} | Max Drawdown: ${params.maxDrawdownPct.toFixed(2)}%
- Trades: ${params.totalTrades} | Total Execution Costs (spread+fee+impact): $${params.totalCostsUsd.toFixed(2)}
- Master Risk Clamps: ${params.totalClamps} | Drawdown-Halved Sessions: ${params.drawdownHalveSessions}`,
    expectJson: false,
    geminiThinking: ThinkingLevel.LOW,
  });
}
