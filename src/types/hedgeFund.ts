export type AgentId =
  | 'warren_buffett'
  | 'charlie_munger'
  | 'ben_graham'
  | 'peter_lynch'
  | 'stanley_druckenmiller'
  | 'michael_burry'
  | 'cathie_wood'
  | 'onchain_momentum'
  | 'tokenomics_value'
  | 'technical_trend'
  | 'sentiment_flow';

export type AgentFlavor = 'llm_investor' | 'quant_model';
export type InvestmentApproach = 'long_only' | 'long_short';
export type PortfolioMode = 'long_only' | 'long_short' | 'dollar_neutral';
export type RebalanceCadence = 'daily' | 'weekly' | 'monthly';
export type SignalDirection = 'bullish' | 'bearish' | 'neutral';
export type FlatReason = 'no_eligible_positions' | 'missing_long_side' | 'missing_short_side';

export interface AgentDefinition {
  id: AgentId;
  name: string;
  shortName: string;
  role: string;
  flavor: AgentFlavor;
  investmentApproach: InvestmentApproach;
  style: string;
  description: string;
  focusMetrics: string[];
}

export interface AssetInput {
  id: string;
  symbol: string;
  name: string;
  image?: string;
  solanaMint?: string;
  poolAddress?: string;
}

export interface DataProvenanceEntry {
  endpoint: string;
  tier: 'pro' | 'public';
  fetchedAt: string;
  coinId?: string;
  summary: string;
}

export interface GlobalMacroSnapshot {
  totalMarketCapUsd: number;
  totalVolume24hUsd: number;
  marketCapChange24hPct: number;
  btcDominancePct: number;
  ethDominancePct: number;
  solDominancePct: number | null;
  regime: 'risk_on' | 'risk_off' | 'neutral';
  fetchedAt: string;
}

export interface DerivativesMetrics {
  openInterestUsd: number;
  fundingRatePct: number; // e.g. +0.0100 means +0.01% per 8h
  perpVolume24hUsd: number;
  contractsCount: number;
  crowdingBias: 'long_crowded' | 'short_crowded' | 'balanced';
}

export interface OnchainPoolMetrics {
  poolAddress: string;
  poolName: string;
  dexName: string;
  baseTokenAddress: string;
  priceUsd: number;
  fdvUsd: number | null;
  reserveUsd: number;
  volume24hUsd: number;
  priceChange24hPct: number;
  buys24h: number;
  sells24h: number;
  buySellRatio: number;
  top10HolderPct?: number | null;
  holderCount?: number | null;
  gtScore?: number | null;
  mintAuthority?: string | null;
  freezeAuthority?: string | null;
  poolCreatedAt?: string | null;
}

export interface TokenMarketSnapshot {
  coinId: string;
  symbol: string;
  name: string;
  image?: string;
  solanaMint?: string;
  currentPrice: number;
  marketCap: number;
  marketCapRank: number | null;
  fdv: number | null;
  fdvToMcap: number | null;
  volume24h: number;
  volumeToMcap: number | null;
  priceChange24hPct: number;
  priceChange7dPct: number | null;
  priceChange30dPct: number | null;
  high24h: number | null;
  low24h: number | null;
  ath: number | null;
  athChangePct: number | null;
  atl: number | null;
  circulatingSupply: number | null;
  totalSupply: number | null;
  maxSupply: number | null;
  circulatingRatio: number | null;
  sentimentUpPct: number | null;
  categories: string[];
  isTrending: boolean;
  onchainPool: OnchainPoolMetrics | null;
  derivatives?: DerivativesMetrics | null;
}

export interface PricePoint {
  timestamp: number;
  date: string;
  price: number;
  volume: number;
}

export interface QuantIndicators {
  coinId: string;
  windowDays: number;
  dataPoints: number;
  rsi14: number | null;
  ema12: number | null;
  ema26: number | null;
  macdLine: number | null;
  macdSignal: number | null;
  macdHistogram: number | null;
  sma20: number | null;
  sma50: number | null;
  bollingerPosition: number | null;
  annualizedVolatility: number;
  dailyVolatility: number;
  adv20Usd: number;
  sharpeWindow: number;
  maxDrawdownWindow: number;
  momentum7d: number | null;
  momentum30d: number | null;
  volumeZScore: number | null;
  trendRegime: 'uptrend' | 'downtrend' | 'sideways';
  priceHistory: PricePoint[];
}

// ---------- Mandate / Fund Spec (schema_version: 2) ----------

export interface PodModelConfig {
  agentId: AgentId;
  weight: number;
}

export interface StrategyPodSpec {
  id: string;
  name: string;
  description: string;
  weight: number; // relative capital slice among sibling pods
  mode: PortfolioMode;
  grossTarget: number; // e.g., 1.0 = 100% of pod slice
  models: PodModelConfig[];
}

export interface RiskLimitsSpec {
  maxPositionPct: number; // e.g. 0.25 = 25% of equity
  maxGrossExposure: number; // e.g. 1.0 = 100% unlevered
  maxNetExposure: number | null; // e.g. 0.5 = +-50% net band
  maxAdvPct: number; // e.g. 0.05 = max 5% of 20d ADV / DEX liquidity
  maxCategoryPct: number | null; // e.g. 0.60 = max 60% per CoinGecko category
  halveDrawdownPct: number; // e.g. 0.10 = 10% off NAV peak runs at half size
  maxDrawdownPct: number; // e.g. 0.20 = 20% off NAV peak liquidates to cash & halts
}

export interface TradingCostsSpec {
  spreadBps: number; // half-spread bps per side (default 5)
  feeBps: number; // exchange/DEX fee bps per side (default 5)
  impactCoefficient: number; // Y in Y * daily_vol * sqrt(order / ADV) (default 1.0)
  minTradePct: number; // no-trade band for adds (default 0.005 = 0.5% of equity)
}

export interface AllocationPolicySpec {
  enabled: boolean;
  minEvidence: number; // graded dates/periods before weight shifts
  slope: number; // multiplier = clip(1 + slope * t_stat, floor, cap)
  floor: number;
  cap: number;
}

export interface FundMandateSpec {
  schemaVersion: 2;
  slug: string;
  name: string;
  description: string;
  capital: number;
  rebalance: RebalanceCadence;
  benchmark: string; // CoinGecko ID e.g. 'solana' or 'bitcoin'
  strategies: StrategyPodSpec[];
  risk: RiskLimitsSpec;
  costs: TradingCostsSpec;
  allocation: AllocationPolicySpec;
  updatedAt: string;
}

// ---------- Signals, Blending, Risk Clamps, Execution ----------

export interface AnalystOpinion {
  agentId: AgentId;
  agentName: string;
  flavor: AgentFlavor;
  investmentApproach: InvestmentApproach;
  coinId: string;
  ticker: string;
  conviction: number; // [-1.0, +1.0]
  signal: SignalDirection;
  confidence: number; // 0 - 100 derived from |conviction|
  abstained: boolean;
  thesis: string;
  keyMetrics: string[];
  timestamp: string;
}

export interface BlendResult {
  convictions: Record<string, number>; // coinId -> weighted conviction
  eligibleScores: Record<string, number>; // coinId -> permitted score after long_only/short checks
  weights: Record<string, number>; // coinId -> normalized target weight inside pod
  flatReason: FlatReason | null;
}

export interface StrategyRecord {
  podId: string;
  podName: string;
  mode: PortfolioMode;
  mandateSliceWeight: number;
  effectiveSliceWeight: number;
  grossTarget: number;
  modelWeights: Record<string, number>;
  opinions: AnalystOpinion[];
  blend: BlendResult;
}

export interface ClampEvent {
  rule:
    | 'max_position_pct'
    | 'max_gross_exposure'
    | 'max_net_exposure'
    | 'max_adv_pct'
    | 'max_category_pct'
    | 'whale_concentration_cap'
    | 'no_perp_short_blocked'
    | 'halve_drawdown_pct'
    | 'max_drawdown_pct';
  coinId?: string;
  ticker?: string;
  beforeValue: number;
  afterValue: number;
  reason: string;
}

export type AutonomyMode = 'copilot' | 'bounded_autopilot';
export type AutonomyCadence = 'off' | '2m' | '15m' | '1h' | '6h' | '24h';
export type ExecutionMode = 'manual' | 'autopilot';

export interface FundAutonomyConfig {
  mode: AutonomyMode;
  cadence: AutonomyCadence;
  maxTurnoverPct: number; // e.g. 35 means max 35% of NAV turnover per auto-cycle
  maxSingleOrderPct: number; // e.g. 20 means max 20% of NAV single trade per auto-cycle
  pauseOnRiskClamp: boolean; // downgrade to Stage 2 human review if Master Risk clamps fire
  nextRunAt: string | null;
  lastAutoRunAt: string | null;
}

export interface AutopilotEvaluation {
  eligible: boolean;
  turnoverPct: number;
  maxSingleOrderPct: number;
  blockReasons: string[];
}

export type QuoteFeedSource = 'coingecko_ws' | 'coingecko_rest' | 'connecting';

export interface LiveQuoteTick {
  coinId: string;
  priceUsd: number;
  change24hPct: number | null;
  updatedAt: string;
  source: 'coingecko_ws' | 'coingecko_rest';
  solanaMint?: string;
}

export interface QuoteWsClientMessage {
  type: 'subscribe';
  assets: Array<{ coinId: string; solanaMint?: string }>;
}

export type QuoteWsServerMessage =
  | {
      type: 'status';
      feedSource: QuoteFeedSource;
      subscribedCount: number;
      serverTime: string;
    }
  | {
      type: 'quotes';
      feedSource: 'coingecko_ws' | 'coingecko_rest';
      ticks: LiveQuoteTick[];
    };

export interface AllocatedWeight {
  mandateWeight: number;
  allocatedWeight: number;
  multiplier: number;
  tStat: number | null;
  nEvidence: number;
  active: boolean;
}

export interface AllocationRecord {
  asOf: string;
  strategies: Record<string, AllocatedWeight>;
  analysts: Record<string, AllocatedWeight>;
}

export interface EstimatedOrder {
  coinId: string;
  ticker: string;
  side: 'buy' | 'sell';
  currentWeight: number;
  targetWeight: number;
  deltaWeight: number;
  quantity: number;
  markPrice: number;
  estFillPrice: number;
  notionalUsd: number;
  spreadCostUsd: number;
  feeCostUsd: number;
  impactCostUsd: number;
  totalCostUsd: number;
  costBps: number;
  skippedBelowBand: boolean;
  isTrimOrClose: boolean;
  reason: string;
}

export interface DecisionRecord {
  decisionId: string;
  asOf: string;
  dataTier: 'pro' | 'public';
  llmProvider: 'meta' | 'gemini' | 'quant';
  llmModel: string;
  windowDays: number;
  navAtAssessment: number;
  drawdownAtAssessment: number;
  drawdownHalved: boolean;
  drawdownStopped: boolean;
  marks: Record<string, number>;
  macro?: GlobalMacroSnapshot | null;
  snapshots: Record<string, TokenMarketSnapshot>;
  indicators: Record<string, QuantIndicators>;
  allocation: AllocationRecord;
  strategies: StrategyRecord[];
  preRiskTargets: Record<string, number>;
  finalTargets: Record<string, number>;
  grossExposure: number;
  netExposure: number;
  clamps: ClampEvent[];
  proposedOrders: EstimatedOrder[];
  totalEstimatedCostUsd: number;
  autopilotEvaluation?: AutopilotEvaluation;
  provenance: DataProvenanceEntry[];
}

export interface FillRecord {
  coinId: string;
  ticker: string;
  side: 'buy' | 'sell';
  quantity: number;
  markPrice: number;
  fillPrice: number;
  notionalUsd: number;
  spreadCostUsd: number;
  feeCostUsd: number;
  impactCostUsd: number;
  totalCostUsd: number;
  realizedPnlUsd: number;
}

export interface CycleRecord {
  executedAt: string;
  executionMode?: ExecutionMode;
  fills: FillRecord[];
  totalCostUsd: number;
  realizedPnlUsd: number;
  turnoverUsd: number;
}

export interface PortfolioPosition {
  coinId: string;
  ticker: string;
  name: string;
  qty: number; // positive = long, negative = short
  avgPrice: number;
}

export interface SessionRecord {
  index: number;
  sessionId: string;
  timestamp: string;
  prevHash: string;
  recordHash: string;
  marks: Record<string, number>;
  decision: DecisionRecord;
  cycle: CycleRecord;
  navAfter: number;
  cashAfter: number;
  peakNavAfter: number;
  drawdownAfter: number;
  grossExposureAfter: number;
  netExposureAfter: number;
}

export interface FundControlState {
  halted: boolean;
  haltedAt: string | null;
  haltReason: string | null;
}

export interface DeployedFundManifest {
  fundId: string;
  name: string;
  createdAt: string;
  mandate: FundMandateSpec;
  universe: AssetInput[];
}

export interface AnalystScore {
  agentId: AgentId;
  agentName: string;
  flavor: AgentFlavor;
  investmentApproach: InvestmentApproach;
  nDates: number;
  nPredictions: number;
  hitRatePct: number | null;
  meanSignedReturnPct: number | null;
  meanIc: number | null;
  icTStat: number | null;
  mandateWeight: number;
  allocatedMultiplier: number;
  activeInAllocator: boolean;
}

export interface StrategyScore {
  podId: string;
  podName: string;
  mode: PortfolioMode;
  nPeriods: number;
  cumulativeReturnPct: number;
  meanPeriodReturnPct: number | null;
  sharpe: number | null;
  tStat: number | null;
  mandateSliceWeight: number;
  allocatedSliceWeight: number;
  allocatedMultiplier: number;
  activeInAllocator: boolean;
}

export interface FundScorecard {
  asOf: string;
  completedSessions: number;
  minEvidence: number;
  strategies: StrategyScore[];
  analysts: AnalystScore[];
}

export interface EquityPoint {
  sessionId: string;
  date: string;
  nav: number;
  drawdownPct: number;
  grossExposurePct: number;
  netExposurePct: number;
  cumulativeCostsUsd: number;
}

export interface ReplayedFundState {
  manifest: DeployedFundManifest;
  control: FundControlState;
  autonomy: FundAutonomyConfig;
  cash: number;
  nav: number;
  peakNav: number;
  drawdownPct: number;
  cumulativeReturnPct: number;
  realizedPnl: number;
  totalCostsPaidUsd: number;
  grossExposure: number;
  netExposure: number;
  positions: Record<string, PortfolioPosition>;
  latestMarks: Record<string, number>;
  marksLiveAsOf?: string | null;
  chainVerified: boolean;
  chainError: string | null;
  sessionCount: number;
  pendingDecision: DecisionRecord | null;
  sessions: SessionRecord[];
  equityHistory: EquityPoint[];
  scorecard: FundScorecard;
  currentAllocation: AllocationRecord;
}

// ---------- Streaming Assessment Progress ----------

export interface StreamProgressEvent {
  type:
    | 'status'
    | 'market_data_ready'
    | 'pod_start'
    | 'analyst_start'
    | 'analyst_complete'
    | 'pod_complete'
    | 'risk_complete'
    | 'decision_ready'
    | 'error';
  message?: string;
  podId?: string;
  agentId?: AgentId;
  opinions?: AnalystOpinion[];
  clamps?: ClampEvent[];
  decision?: DecisionRecord;
  error?: string;
}

// ---------- Backtesting & Solana Markets ----------

export interface SolanaMarketCoin {
  id: string;
  symbol: string;
  name: string;
  image: string;
  currentPrice: number;
  marketCap: number;
  marketCapRank: number | null;
  fdv: number | null;
  volume24h: number;
  priceChange1hPct?: number | null;
  priceChange24hPct: number;
  priceChange7dPct: number | null;
  priceChange30dPct: number | null;
  circulatingSupply: number | null;
  totalSupply: number | null;
}

export interface SolanaTrendingPool {
  poolAddress: string;
  poolName: string;
  dexName: string;
  baseTokenSymbol: string;
  baseTokenName: string;
  baseTokenAddress: string;
  coingeckoCoinId: string | null;
  priceUsd: number;
  priceChange1hPct?: number | null;
  priceChange24hPct: number;
  volume24hUsd: number;
  reserveUsd: number;
  fdvUsd: number | null;
  buys24h: number;
  sells24h: number;
  buySellRatio: number;
  txCount24h?: number;
  poolCreatedAt?: string | null;
}

export interface SolanaOhlcvCandle {
  timestamp: number;
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface SolanaTopHolder {
  rank: number;
  address: string;
  label: string | null;
  amount: number;
  percentage: number;
  valueUsd: number | null;
}

export interface SolanaPoolTrade {
  timestamp: string;
  kind: 'buy' | 'sell';
  volumeUsd: number;
  priceUsd: number;
  txHash: string;
}

export interface SolanaPoolDetail {
  poolAddress: string;
  mintAddress: string | null;
  pool: OnchainPoolMetrics | null;
  ohlcv: SolanaOhlcvCandle[];
  ohlcvTimeframe: 'day' | 'hour';
  topHolders: SolanaTopHolder[];
  top10HolderPct: number | null;
  holderCount?: number | null;
  gtScore?: number | null;
  mintAuthority?: string | null;
  freezeAuthority?: string | null;
  recentTrades: SolanaPoolTrade[];
  provenance: DataProvenanceEntry[];
}

export interface BacktestEquityPoint {
  date: string;
  portfolioValue: number;
  benchmarkValue: number;
  cash: number;
  grossExposurePct: number;
  netExposurePct: number;
  drawdownPct: number;
}

export interface BacktestTrade {
  date: string;
  coinId: string;
  ticker: string;
  side: 'buy' | 'sell';
  quantity: number;
  markPrice: number;
  fillPrice: number;
  valueUsd: number;
  costUsd: number;
  portfolioValueAfter: number;
  targetWeightPct: number;
  rationale: string;
}

export interface BacktestSummary {
  mandateSlug: string;
  mandateName: string;
  benchmark: string;
  days: number;
  rebalance: RebalanceCadence;
  initialCapital: number;
  finalValue: number;
  totalReturnPct: number;
  benchmarkReturnPct: number;
  alphaPct: number;
  sharpeRatio: number;
  sortinoRatio: number;
  maxDrawdownPct: number;
  winRatePct: number;
  totalTrades: number;
  totalCostsUsd: number;
  totalClamps: number;
  drawdownHalveSessions: number;
  drawdownStopTriggered: boolean;
  dataTier: 'pro' | 'public';
}

export interface BacktestResult {
  id: string;
  createdAt: string;
  universe: AssetInput[];
  summary: BacktestSummary;
  equityCurve: BacktestEquityPoint[];
  trades: BacktestTrade[];
  clamps: Array<ClampEvent & { date: string }>;
  scorecard: FundScorecard;
  aiPostMortem: string;
  provenance: DataProvenanceEntry[];
}
