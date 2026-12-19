# Data Dictionary

This document defines every canonical concept, unit, flag and database table used by Alpha Hunter.
Source of truth for types: `src/lib/domain/types.ts`; schema: `src/lib/db/schema.ts`; migration:
`drizzle/0000_easy_jetstream.sql`.

## 1. Conventions and units

| Concept | Representation |
| --- | --- |
| Timestamps | Unix seconds (UTC) as JS numbers / Postgres `bigint` for chain events; `timestamptz` for database audit columns. |
| Raw token amounts | Integer strings of base units (bigint), e.g. `"1500000000"` with 6 decimals = 1,500 tokens. Stored in Postgres `numeric(78, 0)`. |
| Lamports | Integer strings of lamports (1 SOL = 1e9 lamports); `numeric(30, 0)` in DB. |
| USD amounts (micro-USD) | Integer strings in millionths of a dollar (`1_000_000` = $1.00). All PnL, cost basis, proceeds, fees and volume fields ending in `Micro` use this. Exact bigint arithmetic; no floating point for money. |
| Prices | `number` in domain helpers, persisted as `numeric(38, 18)`; internal fixed-point `PriceE12` = price x 1e12 as bigint. UI formats with `toPrecision`. |
| Ratios / percentages | `0..1` fractions unless the field name ends in `Pct`/`Share` (still fractions except `*RoiPct`, `priceImpactPct`, `slippageBps`, score values which are 0-100 or bps as named). Score values are 0-100. |
| Identifiers | Wallet/mint = base58 Solana address strings; internal row ids = UUID; profile ids = text (`conservative`, `standard`, `aggressive`, or generated). |
| Anonymous user | UUID in httpOnly cookie `ah_device`, mirrored in `users.id` (`is_anonymous = true`). |

Version identifiers:

| Constant | Value | Defined in |
| --- | --- | --- |
| `ACCOUNTING_VERSION` | `accounting@1.0.0` | `src/lib/accounting/engine.ts` |
| `SIMULATOR_VERSION` | `copy-sim@1.0.0` | `src/lib/simulation/engine.ts` |
| `SCORE_FORMULA_ID` | `scores@1.0.0` | `src/lib/scoring/formula.ts` |
| `CALL_RULE_VERSION` | `calls@1.0.0` | `src/lib/calls/engine.ts` |
| `CALL_ENGINE_VERSION` | `call-eval@1.0.0` | `src/lib/calls/engine.ts` (stored in `calls.simulator_version`) |
| `GRAPH_VERSION` | `graph@1.0.0` | `src/lib/graph/build.ts` |
| Bootstrap version | `1` | `src/lib/services/bootstrap.ts` |

## 2. Canonical events

A canonical event (`NormalizedEvent`, table `transaction_events`) is one wallet-scoped effect of a
transaction, produced by a provider parser. A single signature can yield several events across one
or more indexed wallets. Uniqueness key: `(chain, signature, eventIndex, wallet)`.

`EVENT_TYPES`:

| Type | Meaning | Accounting treatment |
| --- | --- | --- |
| `swap_buy` | Wallet acquired tokens through a swap. | Opens/adds FIFO lot at cost (value paid + buy fee). |
| `swap_sell` | Wallet disposed of tokens through a swap. | Consumes FIFO lots, realizes PnL on known-basis quantity; unmatched proceeds quarantined. |
| `token_transfer_in` | Inbound SPL token transfer not classified as a swap. | Creates lot with `costMicro = null` (unknown basis), flag `uncertain_basis_transfer_in`. Never treated as profit. |
| `token_transfer_out` | Outbound SPL token transfer. | Consumes FIFO lots without realizing PnL; tracks `costBasisRemovedByTransferMicro`. |
| `sol_transfer_in` | Inbound native SOL. | Funding/graph evidence only; not trading PnL. |
| `sol_transfer_out` | Outbound native SOL. | Funding/graph evidence only; not trading PnL. |
| `mint` | Token mint / creation received by wallet. | Unknown-basis lot (no cost). |
| `burn` | Token burn. | Consumes qty without proceeds (no PnL). |
| `airdrop` | Inbound token airdrop. | Unknown-basis lot, flag `uncertain_basis_airdrop`. Never treated as profit. |
| `liquidity_add` | Wallet added DEX liquidity / LP position. | Excluded from trading PnL; flag `liquidity_operations_excluded`. |
| `liquidity_remove` | Wallet removed liquidity. | Excluded from trading PnL; flag `liquidity_operations_excluded`. |
| `account_create` | Account creation / rent. | Non-trade; classification coverage. |
| `fee` | Standalone fee event. | Non-trade. |
| `program_interaction` | Other program call. | Non-trade; classification coverage. |
| `unknown` | Parser could not classify confidently. | Non-trade; lowers classification rate and coverage. Never guessed into a swap. |

Key fields:

| Field | Type | Definition |
| --- | --- | --- |
| `chain` | `"solana"` | Chain identifier. |
| `signature` | string | Transaction signature. |
| `eventIndex` | integer | Sequence within the transaction (0-based). |
| `slot`, `blockTime` | integer | Slot and Unix seconds. |
| `wallet` | address | Wallet whose perspective this event describes. |
| `type` | `EventType` | One of the 15 types above. |
| `mint` | address or null | SPL mint involved (null for SOL-only events). |
| `tokenAmountRaw`, `tokenDecimals` | raw string, integer or null | Token quantity and decimals. |
| `solLamports` | lamports string or null | SOL moved by the wallet. For swaps it is the trade value (buy = spent, sell = received). |
| `feeLamports`, `priorityFeeLamports` | lamports string or null | Network + priority fee paid by the wallet for the transaction. |
| `solPriceUsd` | decimal string or null | SOL/USD at the trade when known (used for SOL-denominated cost conversion). |
| `priceUsd` | decimal string or null | Token USD price at the trade when known, fallback valuation source. |
| `dex`, `pool`, `counterparty` | string or null | DEX/program label, pool address, transfer counterparty. |
| `source` | string | Provider/parser name (`synthetic-fixture`, `helius-enhanced-parser@1.0.0`, ...). |
| `confidence` | number | Parser confidence (1.0 for synthetic; lower for uncertain live classifications). |

## 3. Accounting definitions (`accounting@1.0.0`)

### 3.1 Lots and cost basis

- One FIFO lot queue per `(wallet, mint)`. A lot is `{ qtyRaw, costMicro | null, feeMicro, openTs, openSig, source }`.
- **Buy lot:** `costMicro = trade value in USD + fee attributable to the buy`. Value comes from
  `solLamports x solPriceUsd` when SOL is the quote side, otherwise from `tokenAmountRaw x priceUsd`;
  if no valuation exists the buy is skipped (flag `missing_price_at_trade`) and quantity is not
  fabricated. Missing SOL price with fallback valuation records `missing_sol_price`.
- **Unknown-basis lot:** transfer-in / airdrop / mint -> `costMicro = null`.
- **Unknown-basis tracking:** each mint state tracks `unknownBasisQtyRaw`; sells consume FIFO lots.
  Only quantity with a known basis realizes PnL. Proceeds attributable to unknown basis or to
  oversold quantity are excluded from verified PnL and accumulated in `uncertainRealizedMicro`
  (and per-mint `uncertainProceedsMicro`); oversell also flags `oversold_unknown_basis`.
- **Fees:** buy fee is added to lot cost; sell fee reduces proceeds. `feesMicro` is total fees
  observed/allocated.
- **Transfer-out:** consumes FIFO lots without realizing PnL; cost basis removed is tracked as
  `costBasisRemovedByTransferMicro`.
- **Liquidity events / burns:** excluded from trade PnL (no fabricated gain/loss).

### 3.2 Position and trade records

`Position` (per mint with activity) includes: `status` (`open` when `openQtyRaw > 0`, else `closed`),
`firstEntryTs`, `lastActivityTs`, `closedTs`, `holdingSeconds`, `totalBoughtRaw`, `totalSoldRaw`,
`openQtyRaw`, `unknownBasisQtyRaw`, open cost basis, market value, realized and unrealized PnL,
`isWin`, `flags`, average entry/exit price, MFE/MAE percentages, `trades`, `buys`, `sells`.

Position flags (`PositionFlag`): `uncertain_basis_transfer_in`, `uncertain_basis_airdrop`,
`oversold_unknown_basis`, `liquidity_operations_excluded`, `unpriced`, `missing_price_at_trade`,
`missing_sol_price`.

`ClosedTrade` is created when a sell matches known-basis lots (including partial sells; a position
can yield multiple closed trades over time): `entryTs`, `exitTs`, `holdingSeconds`, `qtyRaw`,
`costMicro`, `proceedsMicro`, `pnlMicro = proceedsMicro - costMicro`, `isWin`, `roiPct`,
`mfePct`, `maePct`, `exitSignature`, `feesMicro`, token metadata.

### 3.3 Performance metrics (`AnalyticsSnapshot.metrics`)

| Field | Definition |
| --- | --- |
| `realizedPnlMicro` | Sum of verified closed-trade PnL; excludes quarantined unknown-basis proceeds. |
| `unrealizedPnlMicro` | Open quantity marked at latest price minus open cost; `null` if any open position is unpriced. |
| `totalPnlMicro` | `realized + unrealized`; `null` when unrealized is null. |
| `grossProfitMicro`, `grossLossMicro` | Sum of winning trade PnL and (negative) losing trade PnL. |
| `netPnlMicro` | Alias of realized PnL. |
| `feesMicro` | Total trading fees observed/allocated. |
| `uncertainRealizedMicro`, `uncertainHoldingsValueMicro` | Quarantined unknown-basis proceeds and holdings value (not counted as verified). |
| `capitalDeployedMicro`, `peakCapitalMicro` | Cumulative buy cost deployed and its peak. |
| `roiOnDeployed`, `roiOnPeakCapital` | Realized PnL / capital deployed or peak capital. |
| `closedTrades`, `openPositions` | Counts. |
| `winningTrades`, `losingTrades`, `winRate` | Closed-trade count and win rate (`null` with no closes); `winRateNote` warns when < 10 trades. |
| `profitFactor` | Gross profit / abs(gross loss); `null` when no losses, with `profitFactorNote` explaining undefined/zero and `profitFactorReliable` flag. |
| `expectancyMicro` | Realized PnL / closed trades. |
| `avgWinMicro`, `avgLossMicro`, `medianWinMicro`, `medianLossMicro` | Win/loss statistics (avg loss negative). |
| `payoffRatio` | Avg win / abs(avg loss); `null` without both wins and losses. |
| `maxDrawdownMicro`, `maxDrawdownPct` | Peak-to-trough decline on the cumulative realized equity curve. |
| `avgHoldingSeconds`, `medianHoldingSeconds` | Trade duration statistics. |
| `maxConsecutiveWins`, `maxConsecutiveLosses` | Closed-trade streaks. |
| `totalVolumeMicro`, `tradeCount`, `buys`, `sells` | Swap volume and counts. |
| `avgTradeSizeMicro` | Mean swap value. |
| `avgMfePct`, `avgMaePct`, `avgCaptureRatio` | Average favorable/adverse excursion while held and how much of the favorable move winners captured. |
| `concentration` | `topTokenProfitShare`, `topTokenVolumeShare`, `tokenHhi` (volume HHI), `distinctTokens` (traded mints). |
| `hasUnknownBasis`, `unknownBasisEvents` | Whether any unknown-basis inventory/event exists. |
| `tradesPerDay`, `activeDays` | Trading cadence. |

Snapshot also contains `positions`, `closedTrades`, `equityCurve` (timestamped cumulative realized
and, when all open positions are priced, unrealized), `pnlByToken`, `pnlByDex`, `pnlByPeriod` (UTC
day buckets with realized PnL, trades, wins, volume), `coverage`, `behavior`, `launches`, `eventCount`.

### 3.4 Coverage (`CoverageSummary`)

| Field | Definition |
| --- | --- |
| `signatureCoverage` | Share of wallet history believed indexed (from `data_coverage`; synthetic fixture varies per wallet, e.g. `gap` = 0.55). |
| `classificationRate` | Known non-`unknown` events / events. |
| `priceCoverageAtTrades` | Priced trades / priceable trades. |
| `priceHistoryCoverage` | Share of held token-days (up to 30 probes per token) with a price point. |
| `unknownPenalty` | `min(1, unknownBasisEvents / max(1, tradeCount + unknownBasisEvents))`. |
| `coveragePct` | `round(100 * (0.5*signatureCoverage + 0.2*classificationRate + 0.2*priceCoverageAtTrades*priceHistoryCoverage + 0.1*(1-unknownPenalty)))`. |
| `pnlCompleteness` | `complete` only when not truncated, no missing ranges, no unknown basis, no unpriced open, full signature coverage and at least one closed trade; otherwise `partial`. |
| `missingRanges`, `providerTruncated`, `notes` | Explicit gaps and human-readable explanations. |

### 3.5 Behaviour profile

Fields: `archetype`, `archetypeConfidence`, `tags`, `tradesPerDay`, `activeDays`,
`tradesUnder60sShare`, `avgHoldingSeconds`, `medianTradeSizeMicro`, `tradeSizeCv`, `interTradeCv`,
`burstRatio` (share of consecutive trade gaps < 60s), `distinctTokens`, `distinctDexes`, `buyShare`,
`distinctActiveHours`, `topActiveHoursUtc`, `priorityFeeShare`, `tags`.

Tags include `small_sample`, `profit_concentrated`, `high_drawdown`, `unknown_cost_basis`,
`loss_making`, `high_winrate_negative_pnl`, `ultra_short_holding`, `unrealized_heavy`,
`repeat_early_launch`, `scaled_exits`, `liquidity_operations_excluded`, `priority_fee_user`.
Archetype is one heuristic label chosen by priority (e.g. `Sniper / ultra-short holding`,
`Early-launch participant`, `Automated / high-frequency`, `Transfer / airdrop recipient`,
`Unrealized-heavy holder`, `Consistent trader`, `High-frequency trader`,
`Discretionary trader`, `No observable trading`).

### 3.6 Launch qualification

For each mint where the wallet made a first buy and `token_mints.launch_time` is known, using
`poolReadyTime ?? launchTime`:

- `firstEntryTs`: wallet's first `swap_buy` block time.
- `minutesAfterPool`: minutes between pool readiness and first buy.
- `isQualifying`: `-0.5 <= minutesAfterPool <= 60`.
- `entryPriceUsd`, `priceChangeSinceEntryPct`, `peakPriceUsd`, `peakMultipleFromEntry` measured over
  the window up to `min(now, firstEntryTs + 7 days)` using price samples (240 max).
- `outcome`: `rug` if token `rugTime` falls within the window; else using peak multiple and latest
  price change: `up_big` (peak >= 2x and change >= +25%), `up` (change >= +15%), `down` (change <=
  -15%), `flat` (otherwise), `unknown` (missing prices).
- `reasoning` text and `entrySignature` for traceability.

## 4. Graph definitions (`graph@1.0.0`)

`RelationshipEvidence`: `type`, `basis` (`direct` = on-chain fact, `inferred` = behavioural/
statistical), `from`, `to`, `direction`, `observations`, `totalValueMicro`, `firstTs`, `lastTs`,
`confidence` (`low|medium|high`), `confidenceScore` (0-1), `summary`, `recurrence` text,
`alternativeExplanations[]`, `signatures[]`, `dataSource`, `computedAt`.

| Edge type | Basis | Rule (summary) |
| --- | --- | --- |
| `sol_funding` | direct | Wallet A sends SOL to wallet B; transfers below dust threshold 0.01 SOL (10,000,000 lamports) ignored for evidence. Confidence combines value, recurrence. |
| `token_transfer` | direct | Direct token transfers between indexed wallets; confidence higher with multiple observations. |
| `shared_funder` | inferred | Both wallets received early SOL funding from the same source wallet; high confidence when same funder, medium otherwise. |
| `same_launch` | inferred | Both wallets entered the same token within the early launch window. |
| `synchronized_activity` | inferred | Both bought the same token within 600 seconds. |
| `common_destination` | inferred | Both wallets sent funds to a common destination; low confidence. |

Clusters are formed by union-find over `shared_funder` edges with confidence not `low`; each cluster
has `clusterKey`, `label`, `method`, `confidence`, `walletCount`, `summary`, `evidence`. Cluster
membership means possible shared funding, **not** confirmed common ownership. Network summary per
wallet (`wallet_network_snapshots.network`): relationship counts, direct/inferred counts, funded
wallets, funding sources, distinct counterparties, shared launches, cluster id.

## 5. Score, simulation and call records

Score snapshots (`wallet_score_snapshots`): `wallet`, `formulaVersion`, `executionProfileId`/`Name`
(default `standard`), `inputAnalyticsId`, `dataSource`, `scores` (map of 8 score names -> 0-100),
`recommendation`, `recommendationLabel`, `confidence`, `confidenceScore`, `explanations`,
`components`, `inputSnapshot`, `computedAt`. Component rows (`wallet_score_components`):
`snapshotId`, `scoreName`, `componentKey`, `label`, `normalized` (0-100), `weight`, `contribution`,
`raw`, `evidence`. See [SCORING_METHODOLOGY.md](SCORING_METHODOLOGY.md).

Simulation run (`simulation_runs.results` = `SimulationResult`): `simulatorVersion`, `profileId`,
`profileName`, `wallet`, `dataSource`, `params`, `paramsHash`, `startingBalanceMicro`,
`endingEquityMicro`, `endingCashMicro`, `netPnlMicro`, `roiPct`, realized/unrealized PnL, fees,
slippage and impact costs, win rate, profit factor, max drawdown, average liquidity utilization,
exposure, `trades[]`, `openPositions[]`, `equityCurve[]`, `returnByToken[]`, `returnByPeriod[]`,
counts of rejected/missed/failed/partial attempts, unexitable positions, `delaySweep[]`, `notes[]`.
See [SIMULATION_METHODOLOGY.md](SIMULATION_METHODOLOGY.md).

Call (`CallRecord`, table `calls`): `id`, `tokenMint/Symbol/Name`, `triggerWallets[]`,
`clusterIds[]`, `triggerType`, `triggerLabel`, `ruleVersion`, `callType` (`watch`,
`potential_entry`, `entry_eligible`, `avoid`, `exit_reduce`, `risk_alert`), `createdAtTs`,
`firstObservableAt`, `marketSnapshot`, `suggestedEntryRangeUsd`, `assumedOrderUsd`,
`expectedSlippageBps`, `expectedFeesUsd`, `riskFlags[]`, `invalidationCondition`, `exitLogic`,
`evaluationHorizonHours`, `confidence`, `evidenceSummary[]`, `profileId/Name/Snapshot`,
`status`, `simulatorVersion`, `dataSource`, `dedupeKey`, `insertedAt`.
Call statuses: `detected`, `evaluated`, `published`, `filled`, `partially_filled`, `failed`,
`missed`, `rejected`, `active`, `closed`.
Lifecycle event (`call_events`): `callId`, `seq` (0-based append-only), `atTs`, `fromStatus`,
`toStatus`, `eventType`, `detail`.
Outcome (`CallOutcome` in `call_outcomes.outcome`): `callId`, `finalStatus`,
`entryReferencePriceUsd`, `simulatedFillPriceUsd`, `exitPriceUsd`, `simulatedPnlMicro`,
`simulatedRoiPct`, `feesMicro`, `qtyRaw`, `filledUsdMicro`, `holdingSeconds`, `exitReason`,
`evaluatedAt`, `benchmarkBuyHoldPnlPct`, `notes[]`, `detail`.

## 6. Database tables

Postgres types shown as `name:type`; `NN` = not null, `PK` = primary key. All tables also rely on
the indexes listed in `drizzle/0000_easy_jetstream.sql`.

### 6.1 Core and operations

**`app_meta`** - `key:text PK, value:jsonb NN, updated_at:timestamptz NN`. App-level metadata such
as synthetic world epoch and bootstrap version.

**`background_jobs`** - `id:uuid PK, type:text NN, dedupe_key:text NN (unique index), payload:jsonb NN,
status:text NN, attempts:int NN, max_attempts:int NN, progress:int NN, step:text, run_after:timestamptz NN,
started_at, finished_at, last_error:text, created_at NN, updated_at NN`. Statuses `queued`,
`running`, `done`, `dead`; indexes on `(status, run_after)` and `type`.

**`provider_requests`** - `id:uuid PK, provider:text NN, endpoint:text NN, ok:boolean NN,
status_code:int, duration_ms:int NN, error:text, created_at NN`. Defined for provider call
observability; not currently written by the default adapters.

**`audit_logs`** - `id:uuid PK, user_id:uuid, action:text NN, entity_type:text, entity_id:text,
detail:jsonb, created_at NN`. Defined for audit trails; not currently written by default paths.

**`score_formula_versions`** - `id:text PK, version:text NN, description:text NN, config:jsonb NN,
active:boolean NN, created_at NN`. Seeded with `scores@1.0.0` and the `SCORE_FORMULA` config.

### 6.2 Identity, preferences, watchlists and notifications

**`users`** - `id:uuid PK, is_anonymous:boolean NN, display_name:text, created_at NN, deleted_at`.
One row per anonymous device identity.

**`user_preferences`** - `user_id:uuid PK, default_profile_id:text, timezone:text NN, settings:jsonb NN,
updated_at NN`.

**`user_wallet_watchlist`** - `id:uuid PK, user_id:uuid NN, wallet:text NN, wallet_label:text,
source:text NN, started_at NN, state:text NN, notes:text, alert_settings:jsonb NN, created_at NN,
updated_at NN`. Unique `(user_id, wallet)`.

**`user_cluster_watchlist`** - `id:uuid PK, user_id:uuid NN, cluster_id:uuid NN, cluster_label:text,
source:text NN, started_at NN, state:text NN, notes:text, created_at NN`. Unique `(user_id, cluster_id)`.

**`user_token_watchlist`** - `id:uuid PK, user_id:uuid NN, mint:text NN, symbol:text, source:text NN,
started_at NN, state:text NN, notes:text, created_at NN`. Unique `(user_id, mint)`.

**`user_alert_rules`** - `id:uuid PK, user_id:uuid NN, entity_type:text NN, entity_id:text NN,
rule_type:text NN, threshold:jsonb NN, enabled:boolean NN, created_at NN, updated_at NN`. Unique
`(user_id, entity_type, entity_id, rule_type)`. `rule_type` in `any_swap`, `large_transfer`,
`cluster_accumulation`, `liquidity_drop`, `new_funding`, `insider_launch`.

**`user_notifications`** - `id:uuid PK, user_id:uuid NN, type:text NN, title:text NN, body:text NN,
entity_type:text, entity_id:text, evidence:jsonb NN, dedupe_key:text NN, created_at NN, read_at`.
Unique `(user_id, dedupe_key)`; `dedupe_key` is never returned by list APIs.

### 6.3 Chain and ingestion

**`solana_wallets`** - `address:text PK, label:text, entity_type:text NN, description:text,
data_source:text NN, first_observed_ts:bigint, last_observed_ts:bigint, in_fixture:boolean NN,
created_at NN, updated_at NN`.

**`token_mints`** - `mint:text PK, symbol:text NN, name:text NN, decimals:int NN,
launch_time:bigint, pool_ready_time:bigint, rug_time:bigint, deployer:text, dex:text, risk_notes:jsonb NN,
source:text NN, created_at NN, updated_at NN`.

**`raw_transactions`** - `id:uuid PK, chain:text NN, signature:text NN, slot:bigint NN,
block_time:bigint NN, source:text NN, payload:jsonb NN, created_at NN`. Unique `(chain, signature)`.

**`wallet_signatures`** - `chain:text NN, wallet:text NN, signature:text NN, slot:bigint NN,
block_time:bigint NN, source:text NN`. PK `(wallet, signature)`; index on signature.

**`transaction_events`** - `id:uuid PK, chain:text NN, signature:text NN, event_index:int NN,
wallet:text NN, type:text NN, mint:text, token_amount_raw:numeric(78,0), token_decimals:int,
sol_lamports:numeric(30,0), fee_lamports:numeric(30,0), priority_fee_lamports:numeric(30,0),
sol_price_usd:numeric(38,12), price_usd:numeric(38,18), dex:text, pool:text, counterparty:text,
slot:bigint NN, block_time:bigint NN, source:text NN, confidence:double precision NN, created_at NN`.
Unique `(chain, signature, event_index, wallet)`; indexes on `(wallet, block_time)`,
`(mint, block_time)`, `type`.

**`data_coverage`** - `wallet:text PK, coverage:jsonb NN, updated_at NN`. Coverage base per wallet:
`source`, `signaturesInspected`, `signatureCoverage`, `firstIndexedTs`, `lastIndexedTs`,
`providerTruncated`, `missingRanges[]`, `notes[]`.

**`wallet_scan_jobs`** - `id:uuid PK, wallet_address:text NN, user_id:uuid, status:text NN,
step:text NN, progress:int NN, events_found:int NN, signatures_found:int NN, error:text,
reused:boolean NN, result:jsonb NN, data_source:text NN, created_at NN, updated_at NN,
completed_at`.

**`wallet_scan_telemetry`** - `id:uuid PK, wallet_address:text NN, data_source:text NN,
outcome:text NN, duration_ms:int, created_at:timestamptz NN` (Drizzle property `scannedAt`; used
for the recent-scans UI and daily stats; contains no user identifier).

**`wallet_scan_daily_stats`** - `wallet_address:text NN, day:text NN, scans:int NN,
distinct_outcomes:jsonb NN`. PK `(wallet_address, day)`.

### 6.4 Analytics, scores and graph

**`wallet_analytics_snapshots`** - `id:uuid PK, wallet:text NN, analytics_version:text NN,
data_source:text NN, input_hash:text, analytics:jsonb NN, computed_at NN`. Full `AnalyticsSnapshot`.
Index `(wallet, computed_at)`.

**`wallet_score_snapshots`** - `id:uuid PK, wallet:text NN, formula_version:text NN,
execution_profile_id:text NN, execution_profile_name:text NN, input_analytics_id:uuid,
data_source:text NN, scores:jsonb NN, recommendation:text NN, recommendation_label:text NN,
confidence:text NN, confidence_score:double precision NN, explanations:jsonb NN, components:jsonb NN,
input_snapshot:jsonb NN, computed_at NN`. Indexes `(wallet, computed_at)` and
`(execution_profile_id, computed_at)`.

**`wallet_score_components`** - `id:uuid PK, snapshot_id:uuid NN, score_name:text NN,
component_key:text NN, label:text NN, normalized:double precision NN, weight:double precision NN,
contribution:double precision NN, raw:text, evidence:text`. Index `(snapshot_id, score_name)`.

**`wallet_relationships`** - `id:uuid PK, from_wallet:text NN, to_wallet:text NN, type:text NN,
basis:text NN, direction:text NN, observations:int NN, total_value_micro:numeric(30,0) NN,
first_ts:bigint, last_ts:bigint, confidence:text NN, confidence_score:double precision NN,
summary:text NN, recurrence:text NN, alternative_explanations:jsonb NN, signatures:jsonb NN,
data_source:text NN, computed_at NN`. Unique `(from_wallet, to_wallet, type)`; index on `to_wallet`.

**`wallet_clusters`** - `id:uuid PK, cluster_key:text NN (unique), label:text NN, method:text NN,
confidence:text NN, wallet_count:int NN, summary:text NN, evidence:jsonb NN, data_source:text NN,
created_at NN, updated_at NN`.

**`wallet_cluster_members`** - `cluster_id:uuid NN, wallet:text NN`. PK `(cluster_id, wallet)`;
index on wallet.

**`wallet_network_snapshots`** - `wallet:text PK, graph_version:text NN, data_source:text NN,
network:jsonb NN, computed_at NN`.

### 6.5 Simulation, paper portfolios and tokens

**`simulation_profiles`** - `id:text PK, user_id:uuid, name:text NN, kind:text NN, description:text NN,
params:jsonb NN, created_at NN, updated_at NN`. `kind` is `builtin` (user_id null) or `custom`
(owner user_id). Index on user_id. See `services/profiles.ts` for built-ins.

**`simulation_runs`** - `id:uuid PK, wallet:text NN, profile_id:text NN, profile_name:text NN,
profile_params:jsonb NN, simulator_version:text NN, data_source:text NN, params_hash:text NN,
ending_equity_micro:numeric(30,0) NN, net_pnl_micro:numeric(30,0) NN, results:jsonb NN,
created_at NN`.

**`paper_portfolios`** - `id:uuid PK, user_id:uuid NN, name:text NN, profile_id:text NN,
starting_balance_micro:numeric(30,0) NN, backfill_from_ts:bigint, created_at NN, updated_at NN`.
`backfill_from_ts` non-null marks a `hindsight_replay` portfolio created with explicit
`backfillHistory: true`; otherwise the portfolio is forward-only.

**`token_metrics_snapshots`** - `id:uuid PK, kind:text NN, data:jsonb NN, analytics_version:text NN,
computed_at NN`. `kind` is `insider_coins` or `top_coins`; `data` holds `items`, `methodology`,
`limitations`, `computedAt`, `dataSource`.

### 6.6 Calls

**`calls`** - `id:uuid PK, token_mint:text NN, token_symbol:text NN, token_name:text NN,
trigger_wallets:jsonb NN, cluster_ids:jsonb NN, trigger_type:text NN, trigger_label:text NN,
rule_version:text NN, call_type:text NN, created_at_ts:bigint NN, first_observable_at:bigint NN,
market_snapshot:jsonb NN, suggested_entry_range_usd:jsonb, assumed_order_usd:numeric(30,6) NN,
expected_slippage_bps:double precision NN, expected_fees_usd:numeric(30,6) NN, risk_flags:jsonb NN,
invalidation_condition:text NN, exit_logic:text NN, evaluation_horizon_hours:double precision NN,
confidence:text NN, evidence_summary:jsonb NN, profile_id:text NN, profile_name:text NN,
profile_snapshot:jsonb NN, status:text NN, simulator_version:text NN, data_source:text NN,
dedupe_key:text NN (unique), created_at NN`. Insert-only (`ON CONFLICT DO NOTHING` on dedupe_key);
only `status` is updated as lifecycle advances.

**`call_events`** - `id:uuid PK, call_id:uuid NN, seq:int NN, at_ts:bigint NN, from_status:text,
to_status:text NN, event_type:text NN, detail:jsonb NN, created_at NN`. Append-only lifecycle log
ordered by `seq`.

**`call_evidence`** - `id:uuid PK, call_id:uuid NN, evidence_type:text NN, reference:text,
description:text NN, data:jsonb NN, created_at NN`. Evidence types include `trigger`, `supporting`,
`market_snapshot`; written when the call is first inserted.

**`call_outcomes`** - `call_id:uuid PK, final_status:text NN, outcome:jsonb NN,
simulated_pnl_micro:numeric(30,0) NN, simulated_roi_pct:double precision, evaluated_at NN,
updated_at NN`. Latest evaluation result for the call.

## 7. Domain enums quick reference

- **Score names:** `copyTrading`, `tradingSkill`, `riskManagement`, `executionQuality`,
  `earlyLaunch`, `networkInfluence`, `botProbability`, `dataConfidence`.
- **Call types:** `watch`, `potential_entry`, `entry_eligible`, `avoid`, `exit_reduce`, `risk_alert`.
- **Trigger types:** `tracked_trader_entry`, `independent_traders_entry`,
  `insider_candidate_early_entry`, `insider_cluster_launch_activity`,
  `insider_candidate_distribution`, `tracked_trader_exit`, `liquidity_collapse`.
- **Simulated trade statuses:** `filled`, `partial`, `rejected`, `missed`, `failed`.
- **Simulated exit reasons:** `trader_sell`, `stop_loss`, `take_profit`, `time_stop`, `horizon`,
  `unexitable` (call outcomes use `unexitable_no_liquidity`).
- **Alert rule types:** `any_swap`, `large_transfer`, `cluster_accumulation`, `liquidity_drop`,
  `new_funding`, `insider_launch`.

## 8. API surface

All routes return the envelope `{ ok, data | error, meta }`. Dynamic route parameters are shown in
brackets. Methods verified from the 37 route files.

| Method & path | Purpose |
| --- | --- |
| `POST /api/wallets/scan` | Validate/scan a wallet (`address`, optional `force`); returns scan result with steps, coverage, freshness, summary. |
| `GET /api/wallets/[address]` | Wallet overview: wallet, analytics, scores, network, tracking state. |
| `GET /api/wallets/[address]/metrics` | Performance metrics, concentration, behavior, coverage. |
| `GET /api/wallets/[address]/events` | Paginated canonical events for the wallet. |
| `GET /api/wallets/[address]/positions` | Positions and closed trades with filters. |
| `GET /api/wallets/[address]/coverage` | Coverage/confidence details and scan freshness. |
| `GET /api/wallets/[address]/graph` | Network graph, neighbors, relationships and evidence. |
| `GET /api/leaderboards/traders` | Best Traders with filters/sorting (`minClosedTrades`, `minCopyScore`, etc.). |
| `GET /api/leaderboards/insiders` | Best Insider candidates (wallets and clusters) with filters. |
| `GET /api/search` | Search indexed wallets, tokens, clusters. |
| `GET /api/tokens/insider-coins` | Insider Coins discovery (latest snapshot or recompute). |
| `GET /api/tokens/top-coins` | Top Coins discovery. |
| `GET /api/tokens/[mint]` | Token metadata, risk flags, latest row. |
| `GET /api/tokens/[mint]/holders` | Indexed holder positions for the token. |
| `GET /api/tokens/[mint]/participants` | Participant aggregates (buyers/sellers, insider/trader tiers). |
| `GET /api/watchlist` | Current identity's tracked wallets, clusters, tokens, alerts, counts. |
| `POST /api/watchlist/wallets` | Track a wallet (forward-only `startedAt`). |
| `PATCH /api/watchlist/wallets/[address]` | Pause/resume, notes, label. |
| `DELETE /api/watchlist/wallets/[address]` | Untrack wallet. |
| `POST /api/watchlist/clusters` | Track a cluster. |
| `DELETE /api/watchlist/clusters/[id]` | Untrack cluster. |
| `POST /api/watchlist/tokens` | Track a token. |
| `DELETE /api/watchlist/tokens/[mint]` | Untrack token. |
| `GET /api/alerts` | List identity's alert rules. |
| `POST /api/alerts` | Create/upsert an alert rule. |
| `PATCH /api/alerts/[id]` | Update enabled/threshold/ruleType (owner only). |
| `DELETE /api/alerts/[id]` | Delete alert rule (owner only). |
| `GET /api/notifications` | Forward-only notifications (`unreadOnly`, `limit`; dedupe keys omitted). |
| `POST /api/notifications` | `action: "refresh"` recomputes notifications; `action: "mark_read"` marks ids or all read. |
| `POST /api/simulations/run` | Run wallet copy simulation for a profile or custom params, including delay sweep; persists run. |
| `GET /api/simulations/profiles` | Built-in + caller's custom profiles with defaults/note. |
| `POST /api/simulations/profiles` | Create private custom profile (`name`, `description?`, `params?`). |
| `PATCH /api/simulations/profiles/[id]` | Update own custom profile (403 for others' profile). |
| `DELETE /api/simulations/profiles/[id]` | Delete own custom profile. |
| `GET /api/paper-portfolios` | List caller's paper portfolios with trackingMode. |
| `POST /api/paper-portfolios` | Create paper portfolio (`name?`, `profileId?`, `startingBalanceUsd?`, `backfillHistory?`). |
| `DELETE /api/paper-portfolios/[id]` | Delete caller's portfolio; returns `{ deleted: false }` if not owned/missing. |
| `GET /api/paper-portfolios/[id]/performance` | Portfolio performance and followed calls (404 if not owned). |
| `GET /api/calls` | Call History list with filters (`statuses`, `callTypes`, `triggerTypes`, `sort`, `limit`, `cursor`). |
| `GET /api/calls/[id]` | Immutable call record, evidence, lifecycle events, outcome. |
| `GET /api/calls/performance` | Aggregated call performance buckets (entry vs informational, by type/trigger). |
| `GET /api/jobs` | Operational job list without payloads/user ids. |
| `GET/POST /api/jobs/run` | Cron/operator job runner (`limit` 1..25, default 5); requires `CRON_SECRET` in production. |
| `GET /api/me` | Identity, preferences, counts, data source, deployment info. |
| `PUT /api/me` | Update preferences (default profile, timezone, settings). |
| `DELETE /api/me` | Delete all personal records for the identity (watchlist, alerts, notifications, portfolios, custom profiles, preferences, user row) and unlink scan jobs; shared on-chain analytics and anonymous telemetry are retained. |

Exact request/response Zod schemas live in each route file and `src/lib/api/schemas.ts`.
