/**
 * Canonical domain types shared by ingestion, accounting, scoring, simulation and UI.
 * Money is stored as bigint in fixed-point units (see lib/math/decimal.ts). Serialized
 * shapes (DB JSON / API) use decimal strings to avoid precision loss.
 */

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------
export const EVENT_TYPES = [
  "swap_buy",
  "swap_sell",
  "token_transfer_in",
  "token_transfer_out",
  "sol_transfer_in",
  "sol_transfer_out",
  "mint",
  "burn",
  "airdrop",
  "liquidity_add",
  "liquidity_remove",
  "account_create",
  "fee",
  "program_interaction",
  "unknown",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const TRADE_EVENT_TYPES: readonly EventType[] = ["swap_buy", "swap_sell"];
export const TRANSFER_EVENT_TYPES: readonly EventType[] = ["token_transfer_in", "token_transfer_out", "sol_transfer_in", "sol_transfer_out", "airdrop"];

/** Canonical, wallet-scoped event. Amount fields are integer strings of bigint values. */
export interface NormalizedEvent {
  chain: "solana";
  signature: string;
  eventIndex: number;
  slot: number;
  blockTime: number; // unix seconds (UTC)
  wallet: string;
  type: EventType;
  mint: string | null;
  /** Raw token base units (integer string). Null for non-token events. */
  tokenAmountRaw: string | null;
  tokenDecimals: number | null;
  /** SOL moved by the wallet in lamports (integer string). For swaps: trade value (buy = spent, sell = received). */
  solLamports: string | null;
  /** Network + priority fee paid by the wallet for this tx, in lamports (integer string). */
  feeLamports: string | null;
  priorityFeeLamports: string | null;
  /** USD per SOL at event time (decimal string). */
  solPriceUsd: string | null;
  /** Executed USD price per whole token for swaps (decimal string). */
  priceUsd: string | null;
  dex: string | null;
  pool: string | null;
  counterparty: string | null;
  source: string;
  /** Classification confidence 0..1. */
  confidence: number;
}

export interface RawTransactionRecord {
  chain: "solana";
  signature: string;
  slot: number;
  blockTime: number;
  source: string;
  payload: unknown;
  /** Optional provider error marker for transactions that failed on chain. */
  failed?: boolean;
}

// ---------------------------------------------------------------------------
// Market data
// ---------------------------------------------------------------------------
export interface PricePoint {
  ts: number;
  priceUsd: string; // decimal string
  liquidityUsd: string; // decimal string
  source: string;
  dex?: string | null;
  pool?: string | null;
}

export interface TokenInfo {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  launchTime: number | null;
  /** Timestamp when the primary pool became tradable (defaults to launchTime). */
  poolReadyTime?: number | null;
  /** Timestamp of a liquidity collapse / rug event in the dataset, when known. */
  rugTime?: number | null;
  dex?: string | null;
  deployer?: string | null;
}

export interface CoverageBase {
  source: string;
  signaturesInspected: number;
  /** 0..1 provider completeness for this wallet's history. */
  signatureCoverage: number;
  firstIndexedTs: number | null;
  lastIndexedTs: number | null;
  providerTruncated: boolean;
  missingRanges: Array<{ fromTs: number; toTs: number; reason: string }>;
  notes: string[];
}

export interface TokenMeta {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  launchTime: number | null;
  deployer: string | null;
  source: string;
  /** When true the token is flagged for risk review (e.g. liquidity removed in data set). */
  riskNotes?: string[];
}

export interface TokenRiskFlag {
  code:
    | "liquidity_removed"
    | "liquidity_thin"
    | "deployer_sold"
    | "price_collapse"
    | "concentrated_holders"
    | "mint_authority_active"
    | "freeze_authority_active"
    | "recent_launch";
  severity: "low" | "medium" | "high";
  label: string;
  detail: string;
}

// ---------------------------------------------------------------------------
// Accounting
// ---------------------------------------------------------------------------
export type PositionFlag =
  | "uncertain_basis_transfer_in"
  | "uncertain_basis_airdrop"
  | "oversold_unknown_basis"
  | "liquidity_operations_excluded"
  | "unpriced"
  | "missing_price_at_trade"
  | "missing_sol_price";

export interface Position {
  wallet: string;
  mint: string;
  symbol: string;
  name: string;
  status: "open" | "closed";
  isWin: boolean | null;
  firstEntryTs: number | null;
  lastActivityTs: number | null;
  closedTs: number | null;
  holdingSeconds: number | null;
  totalBoughtRaw: string;
  totalSoldRaw: string;
  openQtyRaw: string;
  unknownBasisQtyRaw: string;
  costBasisOpenMicro: string;
  averageEntryPrice: string | null;
  averageExitPrice: string | null;
  realizedPnlMicro: string;
  uncertainRealizedPnlMicro: string;
  unrealizedPnlMicro: string | null;
  totalPnlMicro: string | null;
  feesMicro: string;
  tradeCount: number;
  closedTradeCount: number;
  flags: PositionFlag[];
}

export interface ClosedTrade {
  id: string;
  wallet: string;
  mint: string;
  symbol: string;
  entryTs: number;
  exitTs: number;
  holdingSeconds: number;
  qtyRaw: string;
  /** Matched cost basis including attributable buy fees (micro-USD). */
  costMicro: string;
  /** Net proceeds after attributable sell fee (micro-USD). */
  proceedsMicro: string;
  /** Realized PnL = proceeds - cost (micro-USD). */
  pnlMicro: string;
  feesMicro: string;
  entryPrice: string; // avg matched entry price (USD, decimal string)
  exitPrice: string; // implied exit price net of fee (USD, decimal string)
  returnPct: number;
  /** Max favorable / adverse excursion measured from entry price over the holding window (fraction, e.g. 0.42). Null if price history unavailable. */
  mfePct: number | null;
  maePct: number | null;
  isWin: boolean;
  dex: string | null;
  buySignatures: string[];
  sellSignature: string;
}

export interface EquityPoint {
  ts: number;
  /** Cumulative realized PnL after costs (micro-USD). */
  realizedMicro: string;
  /** Unrealized PnL of open positions marked at this time, where measurable. */
  unrealizedMicro: string | null;
}

export interface PnlBucket {
  key: string;
  label: string;
  realizedPnlMicro: string;
  trades: number;
  wins: number;
  volumeMicro: string;
}

export interface ConcentrationStats {
  topTokenProfitShare: number | null; // share of gross profit from the largest token
  topTokenVolumeShare: number;
  tokenHhi: number;
  distinctTokens: number;
}

export interface PerformanceMetrics {
  realizedPnlMicro: string;
  unrealizedPnlMicro: string | null;
  totalPnlMicro: string | null;
  grossProfitMicro: string;
  grossLossMicro: string; // negative number
  netPnlMicro: string; // = realizedPnl (after fees)
  feesMicro: string;
  uncertainRealizedMicro: string;
  uncertainHoldingsValueMicro: string;
  capitalDeployedMicro: string;
  peakCapitalMicro: string;
  roiOnDeployed: number | null;
  roiOnPeakCapital: number | null;
  closedTrades: number;
  openPositions: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number | null;
  profitFactor: number | null;
  profitFactorNote: string | null;
  expectancyMicro: string | null;
  avgWinMicro: string | null;
  avgLossMicro: string | null;
  medianWinMicro: string | null;
  medianLossMicro: string | null;
  payoffRatio: number | null;
  maxDrawdownMicro: string;
  maxDrawdownPct: number | null;
  avgHoldingSeconds: number | null;
  medianHoldingSeconds: number | null;
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;
  totalVolumeMicro: string;
  tradeCount: number;
  buys: number;
  sells: number;
  avgTradeSizeMicro: string | null;
  avgMfePct: number | null;
  avgMaePct: number | null;
  avgCaptureRatio: number | null; // realized return / MFE return among winners with MFE data
  concentration: ConcentrationStats;
  winRateNote: string | null;
  profitFactorReliable: boolean;
  hasUnknownBasis: boolean;
  unknownBasisEvents: number;
  tradesPerDay: number | null;
  activeDays: number;
}

export interface CoverageSummary {
  source: string;
  firstIndexedTs: number | null;
  lastIndexedTs: number | null;
  signaturesInspected: number;
  eventsStored: number;
  tradeEvents: number;
  nonTradeEvents: number;
  /** Fraction of inspected signatures classified into a known event type. */
  classificationRate: number;
  /** Fraction of signatures with a provider-observed block time and slot. */
  signatureCoverage: number;
  missingRanges: Array<{ fromTs: number; toTs: number; reason: string }>;
  priceCoverageAtTrades: number;
  priceHistoryCoverage: number;
  unknownBasisEventCount: number;
  pnlCompleteness: "complete" | "partial" | "estimated";
  coveragePct: number;
  providerTruncated: boolean;
  notes: string[];
  computedAt: number;
}

export interface BehaviorProfile {
  archetype: string;
  archetypeConfidence: number;
  tags: string[];
  tradesPerDay: number;
  activeDays: number;
  tradesUnder60sShare: number;
  avgHoldingSeconds: number | null;
  medianTradeSizeMicro: string | null;
  tradeSizeCv: number | null;
  distinctTokens: number;
  distinctDexes: number;
  buyShare: number;
  burstRatio: number; // share of trades within 60s of a previous trade
  interTradeCv: number | null; // coefficient of variation of inter-trade intervals
  distinctActiveHours: number;
  activeHoursUtc: number[];
  earlyLaunchCount: number;
}

export interface LaunchQualification {
  mint: string;
  symbol: string;
  launchTime: number;
  poolReadyTime: number;
  firstEntryTs: number;
  minutesAfterPool: number;
  isQualifying: boolean; // entered within the early window and inside the first N buyers threshold
  entryPriceUsd: string | null;
  priceChangeSinceEntryPct: number | null;
  peakPriceUsd: string | null;
  peakMultipleFromEntry: number | null;
  outcome: "up_big" | "up" | "flat" | "down" | "rug" | "unknown";
  reasoning: string;
  entrySignature: string;
}

export interface AnalyticsSnapshot {
  wallet: string;
  computedAt: number;
  analyticsVersion: string;
  dataSource: string;
  metrics: PerformanceMetrics;
  positions: Position[];
  closedTrades: ClosedTrade[];
  equityCurve: EquityPoint[];
  pnlByToken: PnlBucket[];
  pnlByDex: PnlBucket[];
  pnlByPeriod: PnlBucket[];
  coverage: CoverageSummary;
  behavior: BehaviorProfile;
  launches: LaunchQualification[];
  eventCount: number;
}

// ---------------------------------------------------------------------------
// Scores
// ---------------------------------------------------------------------------
export const SCORE_NAMES = [
  "copyTrading",
  "tradingSkill",
  "riskManagement",
  "executionQuality",
  "earlyLaunch",
  "networkInfluence",
  "botProbability",
  "dataConfidence",
] as const;
export type ScoreName = (typeof SCORE_NAMES)[number];

export const SCORE_LABELS: Record<ScoreName, string> = {
  copyTrading: "Copy Trading",
  tradingSkill: "Trading Skill",
  riskManagement: "Risk Management",
  executionQuality: "Execution Quality",
  earlyLaunch: "Early-Launch Pattern",
  networkInfluence: "Network Influence",
  botProbability: "Bot / Automation",
  dataConfidence: "Data Confidence",
};

export interface ScoreComponent {
  key: string;
  label: string;
  /** Value as entered into the formula (normalized 0..100 unless raw is set). */
  normalized: number;
  weight: number;
  contribution: number;
  raw?: string | number | null;
  evidence?: string;
}

export interface ScoreExplanation {
  positives: string[];
  negatives: string[];
  whatWouldChange: string[];
}

export interface ScoreResult {
  name: ScoreName;
  score: number; // 0..100 (after adjustment / caps)
  band: string;
  components: ScoreComponent[];
  explanation: ScoreExplanation;
  capsApplied: string[];
  confidence: "low" | "medium" | "high";
  formulaVersion: string;
  rawScore?: number;
  adjustment?: string;
}

export interface CopyScoreInputs {
  analytics: AnalyticsSnapshot;
  simulation: SimulationResult;
  network: NetworkSummary;
  latestPriceAt: number | null;
}

export interface SimulationProfileParams {
  /** "fixed" = constant USD order size; "percent" = % of current paper equity. */
  sizingMode: "fixed" | "percent";
  orderSizeUsd: number;
  percentEquity: number;
  startingBalanceUsd: number;
  maxPositionPctOfEquity: number;
  maxConcurrentPositions: number;
  maxPortfolioExposurePct: number;
  detectionDelaySec: number;
  executionLatencySec: number;
  slippageBps: number;
  dexFeeBps: number;
  priorityFeeLamports: number;
  baseFeeLamports: number;
  failureRate: number;
  minLiquidityUsd: number;
  maxPriceImpactPct: number;
  maxOrderPctOfLiquidity: number;
  minFillUsd: number;
  stopLossPct: number | null;
  takeProfitPct: number | null;
  maxHoldingHours: number | null;
  /** Mirror the trader's sells proportionally. Disabling forces exit-rule/horizon-only exits. */
  mirrorTraderSells: boolean;
  /** If true, spot buys at the pool price with a constant-product impact approximation. */
  ammImpactModel: "constant_product";
  /** Max horizon for backfilled calls after the last observed trader event. */
  evaluationHorizonHours: number;
  /** SOL/USD used to value priority and network fees (documented modelling assumption). */
  feeSolPriceUsd: number;
}

export type SimulatedTradeStatus = "filled" | "partial" | "rejected" | "missed" | "failed";

export interface SimulationTrade {
  id: string;
  side: "buy" | "sell";
  mint: string;
  symbol: string;
  /** Timestamp of the trader event the follower is reacting to. */
  signalTs: number;
  /** Timestamp the follower order was attempted (signal + detection delay + latency). */
  attemptTs: number;
  status: SimulatedTradeStatus;
  reason: string | null;
  requestedUsdMicro: string;
  filledUsdMicro: string;
  qtyRaw: string;
  tokenDecimals: number;
  /** Trader's executed price at signal time (event price). */
  traderPriceUsd: string | null;
  /** Reference pool mid price at attempt time (before impact/slippage). */
  referencePriceUsd: string | null;
  /** Effective follower fill price including impact, slippage, DEX fee. */
  fillPriceUsd: string | null;
  priceImpactPct: number | null;
  slippageBps: number | null;
  dexFeeUsdMicro: string;
  priorityFeeUsdMicro: string;
  networkFeeUsdMicro: string;
  liquidityUsd: string | null;
  /** Realized PnL when this row is a sell closing inventory (micro-USD). */
  realizedPnlMicro: string | null;
  costBasisMicro: string | null;
  proceedsMicro: string | null;
  entryAttemptTs: number | null;
  exitReason: "trader_sell" | "stop_loss" | "take_profit" | "time_stop" | "horizon" | "unexitable" | null;
  flags: string[];
  traderSignature: string;
  exitPriceSource: string | null;
}

export interface SimulationOpenPosition {
  mint: string;
  symbol: string;
  qtyRaw: string;
  tokenDecimals: number;
  costBasisMicro: string;
  entryTs: number;
  entryPriceUsd: string;
  markTs: number | null;
  markPriceUsd: string | null;
  marketValueMicro: string;
  unrealizedPnlMicro: string;
  impaired: boolean;
  impairmentReason: string | null;
  feesMicro: string;
}

export interface SimulationResult {
  simulatorVersion: string;
  profileId: string;
  profileName: string;
  wallet: string;
  dataSource: string;
  params: SimulationProfileParams;
  paramsHash: string;
  startingBalanceMicro: string;
  endingEquityMicro: string;
  endingCashMicro: string;
  netPnlMicro: string;
  roiPct: number;
  realizedPnlMicro: string;
  unrealizedPnlMicro: string;
  feesTotalMicro: string;
  slippageCostMicro: string;
  priceImpactCostMicro: string;
  winRate: number | null;
  profitFactor: number | null;
  profitFactorNote: string | null;
  maxDrawdownPct: number | null;
  maxDrawdownMicro: string;
  expectancyMicro: string | null;
  closedTrades: number;
  winningTrades: number;
  losingTrades: number;
  attempted: number;
  filled: number;
  partial: number;
  failed: number;
  rejected: number;
  missed: number;
  avgSlippageBps: number | null;
  avgEntryDelaySec: number | null;
  avgFeesMicro: string | null;
  maxExposurePct: number | null;
  avgLiquidityUtilizationPct: number | null;
  unexitablePositions: number;
  trades: SimulationTrade[];
  openPositions: SimulationOpenPosition[];
  equityCurve: Array<{ ts: number; equityMicro: string; cashMicro: string; unrealizedMicro: string }>;
  returnByToken: PnlBucket[];
  returnByPeriod: PnlBucket[];
  notes: string[];
}

// ---------------------------------------------------------------------------
// Graph
// ---------------------------------------------------------------------------
export type RelationshipType =
  | "sol_funding"
  | "token_transfer"
  | "shared_funder"
  | "common_destination"
  | "same_launch"
  | "synchronized_activity"
  | "liquidity_interaction"
  | "program_interaction";

export interface RelationshipEvidence {
  type: RelationshipType;
  /** "direct" = on-chain fact; "inferred" = behavioural/statistical inference. */
  basis: "direct" | "inferred";
  from: string;
  to: string;
  direction: "directed" | "undirected";
  observations: number;
  totalValueMicro: string;
  signatures: string[];
  firstTs: number | null;
  lastTs: number | null;
  confidence: "low" | "medium" | "high";
  confidenceScore: number;
  recurrence: string;
  alternativeExplanations: string[];
  summary: string;
}

export interface GraphNode {
  id: string;
  kind: "wallet" | "cluster" | "token" | "funder";
  label: string;
  sublabel?: string;
  archetype?: string;
  risk?: number; // 0..100
  score?: number | null; // copy score or similar
  valueMicro?: string;
}

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  type: RelationshipType | "swap" | "cluster_member";
  basis: "direct" | "inferred";
  weight: number;
  valueMicro: string;
  observations: number;
  confidence: "low" | "medium" | "high";
  firstTs: number | null;
  lastTs: number | null;
  signatures: string[];
  evidence: RelationshipEvidence | null;
  label: string;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
  clusters: Array<{ id: string; label: string; members: string[]; method: string; confidence: string; summary: string }>;
}

export interface NetworkSummary {
  relationshipCount: number;
  directRelationshipCount: number;
  inferredRelationshipCount: number;
  distinctCounterparties: number;
  fundingSourcesCount: number;
  fundedWalletsCount: number;
  totalSolReceivedFromTrackedSources: string;
  clusterId: string | null;
  clusterSize: number;
  sharedLaunchCount: number;
  influenceScoreRaw: number;
  notes: string[];
}

// ---------------------------------------------------------------------------
// Calls
// ---------------------------------------------------------------------------
export const CALL_TYPES = [
  "watch",
  "potential_entry",
  "entry_eligible",
  "avoid",
  "exit_reduce",
  "risk_alert",
] as const;
export type CallType = (typeof CALL_TYPES)[number];

export const CALL_TYPE_LABELS: Record<CallType, string> = {
  watch: "Watch",
  potential_entry: "Potential entry",
  entry_eligible: "Entry eligible",
  avoid: "Avoid",
  exit_reduce: "Exit / reduce",
  risk_alert: "Risk alert",
};

export const CALL_STATUSES = [
  "detected",
  "evaluated",
  "published",
  "filled",
  "partially_filled",
  "missed",
  "rejected",
  "failed",
  "active",
  "closed",
  "invalidated",
  "expired",
] as const;
export type CallStatus = (typeof CALL_STATUSES)[number];

export interface CallTriggerWallet {
  wallet: string;
  label?: string;
  role: "trigger" | "co_participant" | "insider_candidate";
  copyScore?: number;
  earlyLaunchScore?: number;
  clusterId?: string | null;
}

export interface SuggestedEntryRange {
  lowUsd: string;
  highUsd: string;
}

export interface CallRecord {
  id: string;
  tokenMint: string;
  tokenSymbol: string;
  tokenName: string;
  clusterIds: string[];
  triggerWallets: CallTriggerWallet[];
  triggerType: string; // e.g. tracked_trader_entry
  triggerLabel: string;
  ruleVersion: string;
  callType: CallType;
  createdAt: number; // trigger observed time (unix seconds)
  firstObservableAt: number;
  marketSnapshot: {
    referencePriceUsd: string | null;
    liquidityUsd: string | null;
    pool: string | null;
    dex: string | null;
    priceSource: string;
    capturedAt: number;
    notes: string[];
  };
  suggestedEntryRangeUsd: SuggestedEntryRange | null;
  assumedOrderUsd: string;
  expectedSlippageBps: number;
  expectedFeesUsd: string;
  riskFlags: string[];
  invalidationCondition: string;
  exitLogic: string;
  evaluationHorizonHours: number;
  confidence: "low" | "medium" | "high";
  evidenceSummary: string[];
  profileId: string;
  profileName: string;
  profileSnapshot: SimulationProfileParams;
  status: CallStatus;
  simulatorVersion: string;
  dataSource: string;
  dedupeKey: string;
}

export interface CallOutcome {
  callId: string;
  finalStatus: CallStatus;
  entryReferencePriceUsd: string | null;
  simulatedFillPriceUsd: string | null;
  exitPriceUsd: string | null;
  simulatedPnlMicro: string;
  simulatedRoiPct: number | null;
  feesMicro: string;
  qtyRaw: string | null;
  filledUsdMicro: string | null;
  holdingSeconds: number | null;
  exitReason: string | null;
  evaluatedAt: number;
  benchmarkBuyHoldPnlPct: number | null; // buy-and-hold from first observable timestamp to exit/expiry
  notes: string[];
  detail: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Tokens / discovery
// ---------------------------------------------------------------------------
export interface TokenDiscoveryRow {
  mint: string;
  symbol: string;
  name: string;
  launchTime: number | null;
  pool: string | null;
  dex: string | null;
  priceUsd: string | null;
  liquidityUsd: string | null;
  liquidityChangePct24h: number | null;
  priceChangeSinceFirstBuyPct: number | null;
  marketCapUsd: string | null;
  fdvUsd: string | null;
  tokenAgeSeconds: number | null;
  candidateWalletCount: number;
  independentClusterCount: number;
  rawWalletCount: number;
  sameClusterOnly: boolean;
  earliestEntryTs: number | null;
  latestEntryTs: number | null;
  participants: Array<{
    wallet: string;
    label: string;
    symbol?: string;
    role: "buyer" | "seller" | "insider_candidate";
    side: "accumulating" | "distributing" | "mixed";
    netQtyRaw: string;
    netUsdMicro: string;
    buyCount: number;
    sellCount: number;
    firstTs: number;
    lastTs: number;
    clusterId: string | null;
    tier: "high_quality_trader" | "insider_candidate";
    score: number | null;
  }>;
  buyCount: number;
  sellCount: number;
  netBuyUsdMicro: string;
  riskFlags: TokenRiskFlag[];
  evidenceSummary: string[];
  freshnessTs: number | null;
  dataSource: string;
}
