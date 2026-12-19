import {
  bigint,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * Alpha Hunter database schema (PostgreSQL 15+ / PGlite).
 * Conventions:
 *  - unix timestamps are bigint seconds (UTC); audit timestamps are timestamptz
 *  - token raw amounts are numeric(78,0) strings; USD micro amounts numeric(30,0) strings
 *  - primary keys are UUIDs unless a natural key is explicitly documented
 */

const createdAt = () => timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow();

// ---------------------------------------------------------------------------
// Operational / meta
// ---------------------------------------------------------------------------
export const appMeta = pgTable("app_meta", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: updatedAt(),
});

export const backgroundJobs = pgTable(
  "background_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    type: text("type").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    payload: jsonb("payload").notNull().$type<Record<string, unknown>>(),
    status: text("status").notNull().default("queued"), // queued | running | done | failed | dead
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(4),
    progress: integer("progress").notNull().default(0),
    step: text("step"),
    runAfter: timestamp("run_after", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }),
    finishedAt: timestamp("finished_at", { withTimezone: true, mode: "date" }),
    lastError: text("last_error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("background_jobs_dedupe_idx").on(t.dedupeKey),
    index("background_jobs_status_idx").on(t.status, t.runAfter),
    index("background_jobs_type_idx").on(t.type),
  ],
);

export const providerRequests = pgTable(
  "provider_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: text("provider").notNull(),
    endpoint: text("endpoint").notNull(),
    ok: boolean("ok").notNull(),
    statusCode: integer("status_code"),
    durationMs: integer("duration_ms").notNull(),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [index("provider_requests_provider_idx").on(t.provider, t.createdAt)],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id"),
    action: text("action").notNull(),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    detail: jsonb("detail").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index("audit_logs_entity_idx").on(t.entityType, t.entityId)],
);

export const scoreFormulaVersions = pgTable("score_formula_versions", {
  id: text("id").primaryKey(),
  version: text("version").notNull(),
  description: text("description").notNull(),
  config: jsonb("config").notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------------------
// Identity & user data
// ---------------------------------------------------------------------------
export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  isAnonymous: boolean("is_anonymous").notNull().default(true),
  displayName: text("display_name"),
  createdAt: createdAt(),
  deletedAt: timestamp("deleted_at", { withTimezone: true, mode: "date" }),
});

export const userPreferences = pgTable("user_preferences", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  defaultProfileId: text("default_profile_id"),
  timezone: text("timezone").notNull().default("UTC"),
  settings: jsonb("settings").notNull().default({}).$type<Record<string, unknown>>(),
  updatedAt: updatedAt(),
});

export const userWalletWatchlist = pgTable(
  "user_wallet_watchlist",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    wallet: text("wallet").notNull(),
    walletLabel: text("wallet_label"),
    source: text("source").notNull().default("explorer"), // explorer | leaderboard | alert | api | dashboard
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    state: text("state").notNull().default("active"), // active | paused | removed
    notes: text("notes"),
    alertSettings: jsonb("alert_settings").notNull().default({}).$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("user_wallet_watchlist_unique").on(t.userId, t.wallet),
    index("user_wallet_watchlist_wallet_idx").on(t.wallet),
  ],
);

export const userClusterWatchlist = pgTable(
  "user_cluster_watchlist",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clusterId: uuid("cluster_id").notNull(),
    clusterLabel: text("cluster_label"),
    source: text("source").notNull().default("insiders"),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    state: text("state").notNull().default("active"),
    notes: text("notes"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("user_cluster_watchlist_unique").on(t.userId, t.clusterId)],
);

export const userTokenWatchlist = pgTable(
  "user_token_watchlist",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    mint: text("mint").notNull(),
    symbol: text("symbol"),
    source: text("source").notNull().default("top_coins"),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    state: text("state").notNull().default("active"),
    notes: text("notes"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("user_token_watchlist_unique").on(t.userId, t.mint)],
);

export const alertRules = pgTable(
  "user_alert_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    entityType: text("entity_type").notNull(), // wallet | cluster | token
    entityId: text("entity_id").notNull(),
    ruleType: text("rule_type").notNull(), // any_swap | large_transfer | cluster_accumulation | liquidity_drop | new_funding | insider_launch
    threshold: jsonb("threshold").notNull().default({}).$type<Record<string, unknown>>(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("user_alert_rules_unique").on(t.userId, t.entityType, t.entityId, t.ruleType),
    index("user_alert_rules_entity_idx").on(t.entityType, t.entityId),
  ],
);

export const notifications = pgTable(
  "user_notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    evidence: jsonb("evidence").notNull().default({}).$type<Record<string, unknown>>(),
    dedupeKey: text("dedupe_key").notNull(),
    createdAt: createdAt(),
    readAt: timestamp("read_at", { withTimezone: true, mode: "date" }),
  },
  (t) => [
    uniqueIndex("user_notifications_dedupe_idx").on(t.userId, t.dedupeKey),
    index("user_notifications_user_idx").on(t.userId, t.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// Chain ingestion
// ---------------------------------------------------------------------------
export const solanaWallets = pgTable("solana_wallets", {
  address: text("address").primaryKey(),
  label: text("label"),
  entityType: text("entity_type").notNull().default("wallet"), // wallet | funding_source | program | unknown
  description: text("description"),
  dataSource: text("data_source").notNull(),
  firstObservedTs: bigint("first_observed_ts", { mode: "number" }),
  lastObservedTs: bigint("last_observed_ts", { mode: "number" }),
  inFixture: boolean("in_fixture").notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const tokenMints = pgTable("token_mints", {
  mint: text("mint").primaryKey(),
  symbol: text("symbol").notNull(),
  name: text("name").notNull(),
  decimals: integer("decimals").notNull().default(6),
  launchTime: bigint("launch_time", { mode: "number" }),
  poolReadyTime: bigint("pool_ready_time", { mode: "number" }),
  rugTime: bigint("rug_time", { mode: "number" }),
  deployer: text("deployer"),
  dex: text("dex"),
  riskNotes: jsonb("risk_notes").notNull().default([]).$type<string[]>(),
  source: text("source").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const rawTransactions = pgTable(
  "raw_transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    chain: text("chain").notNull().default("solana"),
    signature: text("signature").notNull(),
    slot: bigint("slot", { mode: "number" }).notNull(),
    blockTime: bigint("block_time", { mode: "number" }).notNull(),
    source: text("source").notNull(),
    payload: jsonb("payload").notNull(),
    ingestedAt: createdAt(),
  },
  (t) => [uniqueIndex("raw_transactions_sig_idx").on(t.chain, t.signature)],
);

export const walletSignatures = pgTable(
  "wallet_signatures",
  {
    chain: text("chain").notNull().default("solana"),
    wallet: text("wallet").notNull(),
    signature: text("signature").notNull(),
    slot: bigint("slot", { mode: "number" }).notNull(),
    blockTime: bigint("block_time", { mode: "number" }).notNull(),
    source: text("source").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.wallet, t.signature] }),
    index("wallet_signatures_sig_idx").on(t.signature),
  ],
);

export const transactionEvents = pgTable(
  "transaction_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    chain: text("chain").notNull().default("solana"),
    signature: text("signature").notNull(),
    eventIndex: integer("event_index").notNull(),
    wallet: text("wallet").notNull(),
    type: text("type").notNull(),
    mint: text("mint"),
    tokenAmountRaw: numeric("token_amount_raw", { precision: 78, scale: 0 }),
    tokenDecimals: integer("token_decimals"),
    solLamports: numeric("sol_lamports", { precision: 30, scale: 0 }),
    feeLamports: numeric("fee_lamports", { precision: 30, scale: 0 }),
    priorityFeeLamports: numeric("priority_fee_lamports", { precision: 30, scale: 0 }),
    solPriceUsd: numeric("sol_price_usd", { precision: 38, scale: 12 }),
    priceUsd: numeric("price_usd", { precision: 38, scale: 18 }),
    dex: text("dex"),
    pool: text("pool"),
    counterparty: text("counterparty"),
    slot: bigint("slot", { mode: "number" }).notNull(),
    blockTime: bigint("block_time", { mode: "number" }).notNull(),
    source: text("source").notNull(),
    confidence: doublePrecision("confidence").notNull().default(1),
    ingestedAt: createdAt(),
  },
  (t) => [
    uniqueIndex("transaction_events_unique_idx").on(t.chain, t.signature, t.eventIndex, t.wallet),
    index("transaction_events_wallet_idx").on(t.wallet, t.blockTime),
    index("transaction_events_mint_idx").on(t.mint, t.blockTime),
    index("transaction_events_type_idx").on(t.type),
  ],
);

export const dataCoverage = pgTable("data_coverage", {
  wallet: text("wallet").primaryKey(),
  coverage: jsonb("coverage").notNull().$type<Record<string, unknown>>(),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
// Scan jobs & telemetry (user identity is never stored in telemetry)
// ---------------------------------------------------------------------------
export const walletScanJobs = pgTable(
  "wallet_scan_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    walletAddress: text("wallet_address").notNull(),
    /** Private: used only to connect the requester's own UI; never exposed by public/aggregate endpoints. */
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    status: text("status").notNull().default("queued"), // queued | running | complete | partial | failed
    step: text("step").notNull().default("queued"),
    progress: integer("progress").notNull().default(0),
    eventsFound: integer("events_found").notNull().default(0),
    signaturesFound: integer("signatures_found").notNull().default(0),
    error: text("error"),
    reused: boolean("reused").notNull().default(false),
    result: jsonb("result").notNull().default({}).$type<Record<string, unknown>>(),
    dataSource: text("data_source").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    completedAt: timestamp("completed_at", { withTimezone: true, mode: "date" }),
  },
  (t) => [index("wallet_scan_jobs_wallet_idx").on(t.walletAddress, t.createdAt)],
);

export const walletScanTelemetry = pgTable(
  "wallet_scan_telemetry",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    walletAddress: text("wallet_address").notNull(),
    dataSource: text("data_source").notNull(),
    outcome: text("outcome").notNull(), // complete | partial | failed | reused
    durationMs: integer("duration_ms"),
    scannedAt: createdAt(),
  },
  (t) => [index("wallet_scan_telemetry_wallet_idx").on(t.walletAddress, t.scannedAt)],
);

export const walletScanDailyStats = pgTable(
  "wallet_scan_daily_stats",
  {
    walletAddress: text("wallet_address").notNull(),
    day: text("day").notNull(), // YYYY-MM-DD UTC
    scans: integer("scans").notNull().default(0),
    distinctOutcomes: jsonb("distinct_outcomes").notNull().default({}).$type<Record<string, number>>(),
  },
  (t) => [primaryKey({ columns: [t.walletAddress, t.day] })],
);

// ---------------------------------------------------------------------------
// Analytics & scoring
// ---------------------------------------------------------------------------
export const walletAnalyticsSnapshots = pgTable(
  "wallet_analytics_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    wallet: text("wallet").notNull(),
    analyticsVersion: text("analytics_version").notNull(),
    dataSource: text("data_source").notNull(),
    inputHash: text("input_hash"),
    analytics: jsonb("analytics").notNull(),
    computedAt: timestamp("computed_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (t) => [index("wallet_analytics_snapshots_wallet_idx").on(t.wallet, t.computedAt)],
);

export const walletScoreSnapshots = pgTable(
  "wallet_score_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    wallet: text("wallet").notNull(),
    formulaVersion: text("formula_version").notNull(),
    executionProfileId: text("execution_profile_id").notNull(),
    executionProfileName: text("execution_profile_name").notNull(),
    inputAnalyticsId: uuid("input_analytics_id"),
    dataSource: text("data_source").notNull(),
    scores: jsonb("scores").notNull().$type<Record<string, number>>(),
    recommendation: text("recommendation").notNull(),
    recommendationLabel: text("recommendation_label").notNull(),
    confidence: text("confidence").notNull(),
    confidenceScore: doublePrecision("confidence_score").notNull().default(0),
    explanations: jsonb("explanations").notNull().$type<Record<string, unknown>>(),
    components: jsonb("components").notNull().$type<Record<string, unknown>>(),
    inputSnapshot: jsonb("input_snapshot").notNull().$type<Record<string, unknown>>(),
    computedAt: timestamp("computed_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (t) => [
    index("wallet_score_snapshots_wallet_idx").on(t.wallet, t.computedAt),
    index("wallet_score_snapshots_profile_idx").on(t.executionProfileId, t.computedAt),
  ],
);

export const walletScoreComponents = pgTable(
  "wallet_score_components",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    snapshotId: uuid("snapshot_id")
      .notNull()
      .references(() => walletScoreSnapshots.id, { onDelete: "cascade" }),
    scoreName: text("score_name").notNull(),
    componentKey: text("component_key").notNull(),
    label: text("label").notNull(),
    normalized: doublePrecision("normalized").notNull(),
    weight: doublePrecision("weight").notNull(),
    contribution: doublePrecision("contribution").notNull(),
    raw: text("raw"),
    evidence: text("evidence"),
  },
  (t) => [index("wallet_score_components_snapshot_idx").on(t.snapshotId, t.scoreName)],
);

export const walletRelationships = pgTable(
  "wallet_relationships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fromWallet: text("from_wallet").notNull(),
    toWallet: text("to_wallet").notNull(),
    type: text("type").notNull(),
    basis: text("basis").notNull(), // direct | inferred
    direction: text("direction").notNull().default("directed"),
    observations: integer("observations").notNull().default(1),
    totalValueMicro: numeric("total_value_micro", { precision: 30, scale: 0 }).notNull().default("0"),
    firstTs: bigint("first_ts", { mode: "number" }),
    lastTs: bigint("last_ts", { mode: "number" }),
    confidence: text("confidence").notNull(),
    confidenceScore: doublePrecision("confidence_score").notNull().default(0),
    summary: text("summary").notNull(),
    recurrence: text("recurrence").notNull().default("single observation"),
    alternativeExplanations: jsonb("alternative_explanations").notNull().default([]).$type<string[]>(),
    signatures: jsonb("signatures").notNull().default([]).$type<string[]>(),
    dataSource: text("data_source").notNull(),
    computedAt: timestamp("computed_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("wallet_relationships_unique_idx").on(t.fromWallet, t.toWallet, t.type),
    index("wallet_relationships_to_idx").on(t.toWallet),
  ],
);

export const walletClusters = pgTable(
  "wallet_clusters",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clusterKey: text("cluster_key").notNull(),
    label: text("label").notNull(),
    method: text("method").notNull(),
    confidence: text("confidence").notNull(),
    walletCount: integer("wallet_count").notNull(),
    summary: text("summary").notNull(),
    evidence: jsonb("evidence").notNull().default({}).$type<Record<string, unknown>>(),
    dataSource: text("data_source").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("wallet_clusters_key_idx").on(t.clusterKey)],
);

export const walletClusterMembers = pgTable(
  "wallet_cluster_members",
  {
    clusterId: uuid("cluster_id")
      .notNull()
      .references(() => walletClusters.id, { onDelete: "cascade" }),
    wallet: text("wallet").notNull(),
  },
  (t) => [primaryKey({ columns: [t.clusterId, t.wallet] }), index("wallet_cluster_members_wallet_idx").on(t.wallet)],
);

export const walletNetworkSnapshots = pgTable("wallet_network_snapshots", {
  wallet: text("wallet").primaryKey(),
  graphVersion: text("graph_version").notNull(),
  dataSource: text("data_source").notNull(),
  network: jsonb("network").notNull().$type<Record<string, unknown>>(),
  computedAt: timestamp("computed_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Copy simulation / paper trading
// ---------------------------------------------------------------------------
export const simulationProfiles = pgTable(
  "simulation_profiles",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind").notNull().default("builtin"), // builtin | custom
    description: text("description").notNull().default(""),
    params: jsonb("params").notNull().$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("simulation_profiles_user_idx").on(t.userId)],
);

export const simulationRuns = pgTable(
  "simulation_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    wallet: text("wallet").notNull(),
    profileId: text("profile_id").notNull(),
    profileName: text("profile_name").notNull(),
    profileParams: jsonb("profile_params").notNull(),
    simulatorVersion: text("simulator_version").notNull(),
    dataSource: text("data_source").notNull(),
    paramsHash: text("params_hash").notNull(),
    endingEquityMicro: numeric("ending_equity_micro", { precision: 30, scale: 0 }).notNull(),
    netPnlMicro: numeric("net_pnl_micro", { precision: 30, scale: 0 }).notNull(),
    results: jsonb("results").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("simulation_runs_wallet_idx").on(t.wallet, t.createdAt)],
);

export const paperPortfolios = pgTable("paper_portfolios", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull().default("Default paper book"),
  profileId: text("profile_id").notNull().default("standard"),
  startingBalanceMicro: numeric("starting_balance_micro", { precision: 30, scale: 0 }).notNull(),
  /**
   * Null = forward-tracking mode: only calls first observed at/after createdAt are followed.
   * A unix timestamp = explicit hindsight replay starting from that time (backfilled paper book,
   * labelled as such in every performance payload).
   */
  backfillFromTs: bigint("backfill_from_ts", { mode: "number" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
// Calls (immutable) & outcomes / events (append-only)
// ---------------------------------------------------------------------------
export const calls = pgTable(
  "calls",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tokenMint: text("token_mint").notNull(),
    tokenSymbol: text("token_symbol").notNull(),
    tokenName: text("token_name").notNull(),
    triggerWallets: jsonb("trigger_wallets").notNull().default([]),
    clusterIds: jsonb("cluster_ids").notNull().default([]).$type<string[]>(),
    triggerType: text("trigger_type").notNull(),
    triggerLabel: text("trigger_label").notNull(),
    ruleVersion: text("rule_version").notNull(),
    callType: text("call_type").notNull(),
    createdAtTs: bigint("created_at_ts", { mode: "number" }).notNull(),
    firstObservableAt: bigint("first_observable_at", { mode: "number" }).notNull(),
    marketSnapshot: jsonb("market_snapshot").notNull(),
    suggestedEntryRangeUsd: jsonb("suggested_entry_range_usd"),
    assumedOrderUsd: numeric("assumed_order_usd", { precision: 30, scale: 6 }).notNull(),
    expectedSlippageBps: doublePrecision("expected_slippage_bps").notNull(),
    expectedFeesUsd: numeric("expected_fees_usd", { precision: 30, scale: 6 }).notNull(),
    riskFlags: jsonb("risk_flags").notNull().default([]).$type<string[]>(),
    invalidationCondition: text("invalidation_condition").notNull(),
    exitLogic: text("exit_logic").notNull(),
    evaluationHorizonHours: doublePrecision("evaluation_horizon_hours").notNull(),
    confidence: text("confidence").notNull(),
    evidenceSummary: jsonb("evidence_summary").notNull().default([]).$type<string[]>(),
    profileId: text("profile_id").notNull(),
    profileName: text("profile_name").notNull(),
    profileSnapshot: jsonb("profile_snapshot").notNull(),
    status: text("status").notNull(),
    simulatorVersion: text("simulator_version").notNull(),
    dataSource: text("data_source").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    insertedAt: createdAt(),
  },
  (t) => [
    uniqueIndex("calls_dedupe_idx").on(t.dedupeKey),
    index("calls_created_idx").on(t.createdAtTs),
    index("calls_mint_idx").on(t.tokenMint, t.createdAtTs),
    index("calls_status_idx").on(t.status),
    index("calls_type_idx").on(t.callType),
  ],
);

export const callEvents = pgTable(
  "call_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    callId: uuid("call_id")
      .notNull()
      .references(() => calls.id, { onDelete: "restrict" }),
    seq: integer("seq").notNull(),
    atTs: bigint("at_ts", { mode: "number" }).notNull(),
    fromStatus: text("from_status"),
    toStatus: text("to_status").notNull(),
    eventType: text("event_type").notNull(),
    detail: jsonb("detail").notNull().default({}).$type<Record<string, unknown>>(),
    recordedAt: createdAt(),
  },
  (t) => [uniqueIndex("call_events_seq_idx").on(t.callId, t.seq)],
);

export const callEvidence = pgTable(
  "call_evidence",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    callId: uuid("call_id")
      .notNull()
      .references(() => calls.id, { onDelete: "restrict" }),
    evidenceType: text("evidence_type").notNull(),
    reference: text("reference"),
    description: text("description").notNull(),
    data: jsonb("data").notNull().default({}).$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index("call_evidence_call_idx").on(t.callId)],
);

export const callOutcomes = pgTable("call_outcomes", {
  callId: uuid("call_id")
    .primaryKey()
    .references(() => calls.id, { onDelete: "restrict" }),
  finalStatus: text("final_status").notNull(),
  outcome: jsonb("outcome").notNull(),
  simulatedPnlMicro: numeric("simulated_pnl_micro", { precision: 30, scale: 0 }).notNull(),
  simulatedRoiPct: doublePrecision("simulated_roi_pct"),
  evaluatedAt: timestamp("evaluated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
// Token discovery snapshots
// ---------------------------------------------------------------------------
export const tokenMetricsSnapshots = pgTable(
  "token_metrics_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(), // insider_coins | top_coins
    data: jsonb("data").notNull(),
    analyticsVersion: text("analytics_version").notNull(),
    computedAt: timestamp("computed_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (t) => [index("token_metrics_snapshots_kind_idx").on(t.kind, t.computedAt)],
);
