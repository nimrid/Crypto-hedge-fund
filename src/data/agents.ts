import type {
  AgentDefinition,
  AssetInput,
  FundMandateSpec,
  StrategyPodSpec,
} from '../types/hedgeFund.ts';

export const AGENT_CATALOG: AgentDefinition[] = [
  {
    id: 'warren_buffett',
    name: 'Warren Buffett',
    shortName: 'Buffett',
    role: 'Moat & Supply Discipline',
    flavor: 'llm_investor',
    investmentApproach: 'long_only',
    style: 'Durable protocol moats, low FDV dilution, margin of safety',
    description:
      'Long-only franchise investor demanding deep liquidity, disciplined circulating ratios (FDV/MCap near 1x), and meaningful ATH margin of safety.',
    focusMetrics: ['FDV / MCap', 'Circulating %', 'Market Cap Rank', 'ATH Discount'],
  },
  {
    id: 'charlie_munger',
    name: 'Charlie Munger',
    shortName: 'Munger',
    role: 'Quality & Inversion',
    flavor: 'llm_investor',
    investmentApproach: 'long_only',
    style: 'Inversion risk filtering, anti-hype discipline, quality concentration',
    description:
      'Long-only quality filter that inverts every thesis to reject unlock overhangs, thin DEX pools, and fragile narrative pumps.',
    focusMetrics: ['Supply Overhang', 'DEX Reserve Depth', 'Drawdown Resilience'],
  },
  {
    id: 'ben_graham',
    name: 'Ben Graham',
    shortName: 'Graham',
    role: 'Deep Value Margin of Safety',
    flavor: 'llm_investor',
    investmentApproach: 'long_only',
    style: 'Strict quantitative discount from ATH paired with high utility turnover',
    description:
      'Long-only statistical value investor buying deeply discounted protocols with resilient 24h turnover and minimal unvested dilution.',
    focusMetrics: ['ATH Drawdown', 'Vol / MCap', 'FDV / MCap <= 1.5'],
  },
  {
    id: 'peter_lynch',
    name: 'Peter Lynch',
    shortName: 'Lynch',
    role: 'GARP Ecosystem Growth',
    flavor: 'llm_investor',
    investmentApproach: 'long_only',
    style: 'Growth at a reasonable valuation, rising DEX buyer breadth',
    description:
      'Long-only ten-bagger hunter looking for mid-cap Solana tokens with rising on-chain buyer breadth and strong organic turnover.',
    focusMetrics: ['DEX Buy/Sell Ratio', 'Turnover Ratio', '7d & 30d Trend'],
  },
  {
    id: 'stanley_druckenmiller',
    name: 'Stanley Druckenmiller',
    shortName: 'Druckenmiller',
    role: 'Macro & Regime L/S',
    flavor: 'llm_investor',
    investmentApproach: 'long_short',
    style: 'Asymmetric trend regimes, MACD inflections, ruthless capital preservation',
    description:
      'Long/short macro trader who presses confirmed uptrends with volume confirmation and shorts deteriorating high-beta downtrends.',
    focusMetrics: ['Trend Regime', 'MACD Histogram', 'Sharpe Ratio'],
  },
  {
    id: 'michael_burry',
    name: 'Michael Burry',
    shortName: 'Burry',
    role: 'Contrarian Deep Value L/S',
    flavor: 'llm_investor',
    investmentApproach: 'long_short',
    style: 'Contrarian shorts on high-FDV overbought extremes, capitulation longs',
    description:
      'Long/short contrarian targeting euphoric high-FDV bubbles for short entries and deeply capitulated, liquid protocols for asymmetric longs.',
    focusMetrics: ['RSI(14) Extremes', 'FDV Overhang', 'Bollinger %B'],
  },
  {
    id: 'cathie_wood',
    name: 'Cathie Wood',
    shortName: 'Wood',
    role: 'Disruptive Growth',
    flavor: 'llm_investor',
    investmentApproach: 'long_only',
    style: 'Exponential Solana ecosystem adoption, breakout volume velocity',
    description:
      'Long-only disruptive innovation investor targeting category leaders with accelerating multi-week momentum and volume expansion.',
    focusMetrics: ['30d Momentum', 'Volume Z-Score', 'Category Leadership'],
  },
  {
    id: 'onchain_momentum',
    name: 'On-Chain DEX Flow',
    shortName: 'DEX Flow',
    role: 'Deterministic Solana Pool Model',
    flavor: 'quant_model',
    investmentApproach: 'long_short',
    style: 'Pure-math Solana DEX buy/sell ratio, pool reserve depth, volume Z-score',
    description:
      'Deterministic quantitative alpha model scoring CoinGecko on-chain DEX buy/sell order flow, liquidity depth, and abnormal volume breakouts.',
    focusMetrics: ['DEX Buy/Sell', 'Pool Reserve USD', 'Volume Z-Score'],
  },
  {
    id: 'tokenomics_value',
    name: 'Tokenomics Value',
    shortName: 'Tokenomics',
    role: 'Deterministic Supply & Multiple Model',
    flavor: 'quant_model',
    investmentApproach: 'long_short',
    style: 'Pure-math FDV/MCap dilution score, circulating float, turnover multiple',
    description:
      'Deterministic quantitative value factor favoring low FDV/MCap overhang, high circulating supply ratio, and high 24h volume relative to valuation.',
    focusMetrics: ['FDV / MCap', 'Circulating %', 'Vol / MCap'],
  },
  {
    id: 'technical_trend',
    name: 'Technical Trend',
    shortName: 'Tech Trend',
    role: 'Deterministic EMA / RSI / MACD Model',
    flavor: 'quant_model',
    investmentApproach: 'long_short',
    style: 'Pure-math EMA(12/26) crossover, MACD slope, RSI & Bollinger regime',
    description:
      'Deterministic technical trend & mean-reversion model computed strictly from CoinGecko historical OHLCV-aligned daily bars.',
    focusMetrics: ['EMA 12/26', 'RSI(14)', 'Bollinger %B'],
  },
  {
    id: 'sentiment_flow',
    name: 'Sentiment Velocity',
    shortName: 'Sentiment',
    role: 'Deterministic Attention & Velocity Model',
    flavor: 'quant_model',
    investmentApproach: 'long_short',
    style: 'Pure-math CoinGecko trending flag, community sentiment %, 7d velocity',
    description:
      'Deterministic attention factor combining CoinGecko community sentiment votes, global trending presence, and short-term return velocity.',
    focusMetrics: ['Sentiment Up %', 'Trending Flag', '7d Velocity'],
  },
];

export const STRATEGY_POD_LIBRARY: StrategyPodSpec[] = [
  {
    id: 'deep-value',
    name: 'Deep Value Pod',
    description: 'Graham-led discretionary long-only sleeve demanding low FDV dilution and margin of safety.',
    weight: 0.55,
    mode: 'long_only',
    grossTarget: 1.0,
    models: [
      { agentId: 'ben_graham', weight: 2.0 },
      { agentId: 'warren_buffett', weight: 1.0 },
      { agentId: 'charlie_munger', weight: 1.0 },
    ],
  },
  {
    id: 'fundamental-ls',
    name: 'Fundamental L/S Pod',
    description: 'Flagship multi-investor long/short pod; shorts require Druckenmiller or Burry conviction.',
    weight: 0.5,
    mode: 'dollar_neutral',
    grossTarget: 1.0,
    models: [
      { agentId: 'warren_buffett', weight: 1.0 },
      { agentId: 'charlie_munger', weight: 1.0 },
      { agentId: 'ben_graham', weight: 1.0 },
      { agentId: 'peter_lynch', weight: 1.0 },
      { agentId: 'stanley_druckenmiller', weight: 1.5 },
    ],
  },
  {
    id: 'solana-onchain-quant',
    name: 'Solana On-Chain Quant',
    description: 'Systematic long/short sleeve powered by pure-math CoinGecko DEX flow, tokenomics, and technical factors.',
    weight: 0.45,
    mode: 'long_short',
    grossTarget: 1.0,
    models: [
      { agentId: 'onchain_momentum', weight: 1.5 },
      { agentId: 'tokenomics_value', weight: 1.0 },
      { agentId: 'technical_trend', weight: 1.5 },
    ],
  },
  {
    id: 'macro-inflections',
    name: 'Macro & Contrarian Inflections',
    description: 'Asymmetric long/short inflection sleeve pairing Druckenmiller macro momentum with Burry contrarian filters.',
    weight: 0.4,
    mode: 'long_short',
    grossTarget: 1.0,
    models: [
      { agentId: 'stanley_druckenmiller', weight: 1.5 },
      { agentId: 'michael_burry', weight: 1.2 },
      { agentId: 'sentiment_flow', weight: 1.0 },
    ],
  },
];

export const DEFAULT_MANDATES: FundMandateSpec[] = [
  {
    schemaVersion: 2,
    slug: 'solana-core-multipod',
    name: 'Solana Core Multi-Pod',
    description:
      'Balanced multi-pod desk pairing a Graham/Buffett/Munger long-only Value sleeve (55%) with a systematic Solana On-Chain Quant L/S sleeve (45%).',
    capital: 100_000,
    rebalance: 'weekly',
    benchmark: 'solana',
    strategies: [STRATEGY_POD_LIBRARY[0], STRATEGY_POD_LIBRARY[2]],
    risk: {
      maxPositionPct: 0.3,
      maxGrossExposure: 1.0,
      maxNetExposure: 0.85,
      maxAdvPct: 0.05,
      maxCategoryPct: 0.75,
      halveDrawdownPct: 0.1,
      maxDrawdownPct: 0.2,
    },
    costs: {
      spreadBps: 5,
      feeBps: 5,
      impactCoefficient: 1.0,
      minTradePct: 0.005,
    },
    allocation: {
      enabled: true,
      minEvidence: 5,
      slope: 0.25,
      floor: 0.25,
      cap: 2.0,
    },
    updatedAt: new Date().toISOString(),
  },
  {
    schemaVersion: 2,
    slug: 'longtail-alpha-ls',
    name: 'Long-Tail Alpha L/S',
    description:
      'Market-neutral & inflection desk combining a Dollar-Neutral Fundamental L/S pod (50%) with a Macro & Contrarian Inflections pod (50%).',
    capital: 100_000,
    rebalance: 'daily',
    benchmark: 'solana',
    strategies: [
      { ...STRATEGY_POD_LIBRARY[1], weight: 0.5 },
      { ...STRATEGY_POD_LIBRARY[3], weight: 0.5 },
    ],
    risk: {
      maxPositionPct: 0.25,
      maxGrossExposure: 1.2,
      maxNetExposure: 0.4,
      maxAdvPct: 0.05,
      maxCategoryPct: 0.65,
      halveDrawdownPct: 0.1,
      maxDrawdownPct: 0.2,
    },
    costs: {
      spreadBps: 8,
      feeBps: 5,
      impactCoefficient: 1.0,
      minTradePct: 0.005,
    },
    allocation: {
      enabled: true,
      minEvidence: 5,
      slope: 0.25,
      floor: 0.25,
      cap: 2.0,
    },
    updatedAt: new Date().toISOString(),
  },
];

export const DEFAULT_UNIVERSE_SOLANA_CORE: AssetInput[] = [
  { id: 'solana', symbol: 'SOL', name: 'Solana' },
  {
    id: 'jupiter-exchange-solana',
    symbol: 'JUP',
    name: 'Jupiter',
    solanaMint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  },
  {
    id: 'raydium',
    symbol: 'RAY',
    name: 'Raydium',
    solanaMint: '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R',
  },
  {
    id: 'pyth-network',
    symbol: 'PYTH',
    name: 'Pyth Network',
    solanaMint: 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3',
  },
];

export const DEFAULT_UNIVERSE_LONGTAIL: AssetInput[] = [
  {
    id: 'jupiter-exchange-solana',
    symbol: 'JUP',
    name: 'Jupiter',
    solanaMint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  },
  {
    id: 'bonk',
    symbol: 'BONK',
    name: 'Bonk',
    solanaMint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
  },
  {
    id: 'jito-governance-token',
    symbol: 'JTO',
    name: 'Jito',
    solanaMint: 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL',
  },
  {
    id: 'dogwifcoin',
    symbol: 'WIF',
    name: 'dogwifhat',
    solanaMint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
  },
];

export const PRESET_UNIVERSES: Array<{ label: string; assets: AssetInput[] }> = [
  { label: 'Solana Core DeFi', assets: DEFAULT_UNIVERSE_SOLANA_CORE },
  { label: 'Solana Long-Tail Alpha', assets: DEFAULT_UNIVERSE_LONGTAIL },
  {
    label: 'Crypto Majors',
    assets: [
      { id: 'bitcoin', symbol: 'BTC', name: 'Bitcoin' },
      { id: 'ethereum', symbol: 'ETH', name: 'Ethereum' },
      { id: 'solana', symbol: 'SOL', name: 'Solana' },
    ],
  },
];

export function mandateToYaml(spec: FundMandateSpec): string {
  const lines: string[] = [
    `# LongTail Fund Mandate (virattt/ai-hedge-fund schema v2)`,
    `schema_version: ${spec.schemaVersion}`,
    `name: ${spec.slug}`,
    `display_name: "${spec.name}"`,
    `strategies:`,
  ];
  for (const pod of spec.strategies) {
    lines.push(`  - name: ${pod.id}`);
    lines.push(`    blend: { mode: ${pod.mode}, gross_target: ${pod.grossTarget} }`);
    lines.push(`    weight: ${pod.weight}`);
    lines.push(`    models:`);
    for (const m of pod.models) {
      lines.push(`      - name: ${m.agentId}`);
      if (m.weight !== 1) lines.push(`        weight: ${m.weight}`);
    }
  }
  lines.push(`risk:`);
  lines.push(`  max_position_pct: ${spec.risk.maxPositionPct}`);
  lines.push(`  max_gross_exposure: ${spec.risk.maxGrossExposure}`);
  if (spec.risk.maxNetExposure !== null) {
    lines.push(`  max_net_exposure: ${spec.risk.maxNetExposure}`);
  }
  lines.push(`  max_adv_pct: ${spec.risk.maxAdvPct}`);
  if (spec.risk.maxCategoryPct !== null) {
    lines.push(`  max_category_pct: ${spec.risk.maxCategoryPct}`);
  }
  lines.push(`  halve_drawdown_pct: ${spec.risk.halveDrawdownPct}`);
  lines.push(`  max_drawdown_pct: ${spec.risk.maxDrawdownPct}`);
  lines.push(`costs:`);
  lines.push(`  spread_bps: ${spec.costs.spreadBps}`);
  lines.push(`  fee_bps: ${spec.costs.feeBps}`);
  lines.push(`  impact_coefficient: ${spec.costs.impactCoefficient}`);
  lines.push(`  min_trade_pct: ${spec.costs.minTradePct}`);
  if (spec.allocation.enabled) {
    lines.push(`allocation:`);
    lines.push(`  min_evidence: ${spec.allocation.minEvidence}`);
    lines.push(`  slope: ${spec.allocation.slope}`);
    lines.push(`  floor: ${spec.allocation.floor}`);
    lines.push(`  cap: ${spec.allocation.cap}`);
  }
  lines.push(`capital: ${spec.capital}`);
  lines.push(`rebalance: ${spec.rebalance}`);
  lines.push(`benchmark: ${spec.benchmark}`);
  return lines.join('\n');
}
