# Scoring Methodology

Formula version: **`scores@1.0.0`** (`SCORE_FORMULA_ID` in `src/lib/scoring/formula.ts`, engine in
`src/lib/scoring/engine.ts`). Every persisted score snapshot stores its `formulaVersion`; changing
weights, caps or thresholds requires a new version id and re-validation rather than silently
re-ranking historical snapshots.

> Scores are analytical estimates on a 0-100 scale, not probabilities of profit and not financial
> advice. No LLM is used anywhere in the scoring or accounting pipeline.

## 1. Inputs and pipeline

For each wallet, `computeWalletAnalysis` produces an `AnalyticsSnapshot` (see
[DATA_DICTIONARY.md](DATA_DICTIONARY.md)) from canonical events. Scoring then consumes:

1. `analytics` - FIFO accounting metrics, closed trades, positions, coverage, behaviour, launches.
2. `simulation` - follower copy simulation for the wallet under the default `standard` execution
   profile (`SIMULATOR_VERSION = copy-sim@1.0.0`; see [SIMULATION_METHODOLOGY.md](SIMULATION_METHODOLOGY.md)).
3. `delaySweep` - ROI at detection delays `[0, 3, 5, 10, 30]` seconds (same profile, replacing
   `detectionDelaySec`).
4. `network` - `NetworkSummary` from the graph builder (relationships, funded wallets, funding
   sources, counterparties, shared launches, cluster id).
5. Execution profile identity (`standard`) and timestamp.

Persisted outputs (`wallet_score_snapshots`, `wallet_score_components`): eight `ScoreResult`
entries each with `score` (0-100 integer), `band`, `components[]` (`normalized` 0-100, `weight`,
`contribution = normalized * weight`), `capsApplied[]`, `confidence` (`low|medium|high`),
`rawScore`, `adjustment` text, and `explanation { positives, negatives, whatWouldChange }`; plus a
bundle-level recommendation band and confidence.

## 2. Shared math

- `clamp(x, lo, hi)`; `smoothstep(v, lo, hi)`: clamp `(v-lo)/(hi-lo)` to [0,1], then `t^2*(3-2t)`.
  Values below `lo` map to 0, above `hi` to 1.
- `shrinkFactor(n, k) = n / (n + k)` for `n > 0`, else 0.
- Component contributions are rounded to 0.1; final scores are rounded to integers and clamped to
  0-100.
- Explanations list the largest positive contributions (`normalized >= 70`, or per-score override),
  the smallest negative contributions (`normalized <= 40`, or override), caps, and concrete
  "what would change" conditions assembled from the same components.

Registered weights (`SCORE_FORMULA.weights`, each family sums to 1.0):

| Score | Components (weight) |
| --- | --- |
| `tradingSkill` | riskAdjustedReturn 0.30, winRate 0.15, consistency 0.20, drawdownContainment 0.15, concentration 0.10, sampleSize 0.10 |
| `riskManagement` | drawdown 0.35, payoff 0.25, tailRisk 0.20, unknownBasisHandling 0.10, feeDrag 0.10 |
| `executionQuality` | mfeCapture 0.40, downsideControl 0.20, feeEfficiency 0.20, sizingConsistency 0.20 |
| `dataConfidence` | signatureCoverage 0.25, classificationRate 0.20, priceCoverage 0.20, unknownBasis 0.15, sampleSize 0.20 |
| `botProbability` | cadenceRegularity 0.30, burstTrading 0.20, shortHolding 0.20, identicalSizes 0.15, roundTheClock 0.15 |
| `earlyLaunch` | earlyEntryFrequency 0.30, successfulLaunches 0.25, recurrence 0.20, timingConsistency 0.10, exitDiscipline 0.15 |
| `networkInfluence` | fundingReach 0.25, inboundFunding 0.15, counterpartyBreadth 0.20, coLaunchRecurrence 0.25, evidenceQuality 0.15 |
| `copyTrading` | followerNetPerformance 0.25, delayResilience 0.15, liquidityCapacity 0.15, drawdownDownside 0.15, consistencyWindows 0.10, strategyTransparency 0.10, sampleAndConfidence 0.10 |

## 3. Data Confidence

Components:

- `signatureCoverage` = `coverage.signatureCoverage * 100`.
- `classificationRate` = share of stored events with a known type.
- `priceCoverage` = `min(priceCoverageAtTrades, priceHistoryCoverage) * 100`.
- `unknownBasis` = 100 when no unknown-basis inventory, else 35.
- `sampleSize` = `shrinkFactor(closedTrades, 5) * 100` (skill K constants below list the other Ks).

`score = round(sum(contributions) * (0.7 + 0.3 * min(1, coveragePct/100)))`.

Cap: if `signatureCoverage < 0.7`, score is capped at 55 (cap listed only when binding). A
`providerTruncated` / missing-range note is added to caps without changing the numeric formula.
Bands: >= 80 High confidence, >= 55 Medium confidence, else Low confidence.

## 4. Bot / Automation probability (heuristic)

Higher = more consistent with automated behaviour. Explicitly labelled heuristic; not proof.

- `cadenceRegularity` = `(1 - smoothstep(interTradeCv, 0.25, 1.1)) * 100` if intervals exist, else 0.
- `burstTrading` = `burstRatio * 100` (share of consecutive trade gaps under 60s).
- `shortHolding` = `tradesUnder60sShare * 100`.
- `identicalSizes` = `(1 - smoothstep(tradeSizeCv, 0.03, 0.4)) * 100` when trade count >= 6, else 0.
- `roundTheClock` = `min(1, distinctActiveHours / 12) * 100`.
- `raw = sum(normalized * weight)`; `score = round(raw * shrinkFactor(tradeCount, 3))`.
- Bands: >= 70 "Likely automated (heuristic)", >= 40 "Possibly automated (heuristic)", else
  "Consistent with manual trading". Confidence medium when tradeCount >= 20, else low.

## 5. Trading Skill

- `riskAdjustedReturn`: if `profitFactor` defined, `smoothstep(pf, 0.7, 2.8) * 100`; if no losing
  trades but wins exist, 80 (profit factor undefined, capped proxy); else 0 if trades exist; 0 with
  no trades.
- `winRate`: Bayesian-shrunk win rate `(wins + 2) / (n + 4)` mapped through `smoothstep(., 0.3, 0.65) * 100`.
- `consistency`: closed trades split chronologically into `min(4, n)` windows; share of windows
  with positive summed PnL; fewer than 4 trades -> neutral 50.
- `drawdownContainment`: `(1 - smoothstep(maxDrawdownPct, 0.08, 0.50)) * 100`; 50 if no drawdown.
- `concentration`: `(1 - smoothstep(topTokenProfitShare, 0.4, 0.95)) * 100`; 50 when no profitable
  token.
- `sampleSize`: `shrinkFactor(n, 10) * 100`.
- `raw = sum(contributions)`; confidence adjustment
  `confidenceFactor = (0.5 + 0.5*shrinkFactor(n, 10)) * (0.7 + 0.3*coverage)` (where coverage is
  `coveragePct/100`); `score = round(raw * confidenceFactor)`.
- CapsApplied are informational strings when `n < 5` or top-token profit share > 0.85 with n >= 3
  (the numeric effect is already in components/shrinkage).
- Bands: >= 80 Very strong, >= 65 Strong, >= 45 Average, >= 25 Weak, else Poor.
- Confidence: high if coveragePct >= 80 and n >= 15; medium if coveragePct >= 55 and n >= 5; else low.

## 6. Risk Management

- `drawdown`: `(1 - smoothstep(maxDrawdownPct, 0.08, 0.45)) * 100`; 40 if no realized drawdown.
- `payoff`: if payoff ratio defined, `smoothstep(payoff, 0.3, 2.5) * 100`; no losses but wins -> 70;
  otherwise 35.
- `tailRisk`: worst single closed trade loss / total capital deployed; if a loss exists,
  `(1 - smoothstep(tailRatio, 0.03, 0.30)) * 100`, else 80.
- `unknownBasisHandling`: 15 if any position flag `oversold_unknown_basis`, else 40 if any
  unknown-basis inventory, else 100.
- `feeDrag`: `fees / totalVolume`; `(1 - smoothstep(feeShare, 0.004, 0.05)) * 100`.
- `score = round(raw * (0.6 + 0.4 * coverage))`.
- Bands: >= 75 Strong, >= 55 Adequate, >= 35 Weak, else Poor.

## 7. Execution Quality

- `mfeCapture`: `smoothstep(avgCaptureRatio, 0.15, 0.85) * 100`; 50 if unavailable.
- `downsideControl`: share of losing closed trades that were never up more than 5% while held:
  `losers === 0 ? 65 : (1 - gaveBack/losers) * 100`.
- `feeEfficiency`: `(1 - smoothstep(feeShare, 0.002, 0.03)) * 100`.
- `sizingConsistency`: `(1 - smoothstep(tradeSizeCv, 0.25, 1.2)) * 100`; 50 if unavailable.
- `score = round(raw * (0.6 + 0.4 * coverage))`.
- Bands: >= 75 Strong, >= 55 Adequate, >= 35 Weak, else Poor.

## 8. Early-Launch Pattern

This is the score behind the cautious "Insider Candidate" label. It measures an observable
behavioural pattern near pool launches; it is **not** evidence of non-public information, common
ownership or wrongdoing.

- `earlyEntryFrequency`: qualifying launches / launches with a known pool-ready launch for the
  wallet's traded tokens, x100.
- `successfulLaunches`: share of qualifying launches with outcome `up_big` or `up` (see
  [DATA_DICTIONARY.md](DATA_DICTIONARY.md#36-launch-qualification)), x100.
- `recurrence`: `smoothstep(n, 1, 4) * 100` where n = qualifying launches.
- `timingConsistency`: when n >= 2, `(1 - clamp(CV(minutesAfterPool), 0, 1)) * 100`; else neutral 50.
- `exitDiscipline` (outcome retention): qualifying launches not ending `down` or `rug` / n, x100.
- `raw = sum(contributions)`; `score = round(raw * shrinkFactor(n, 2) * (0.7 + 0.3*coverage))`.
- Cap: if n < 2, score capped at 35 (cap applied only when binding; otherwise an insufficiency note
  is still shown).
- Bands: >= 70 Strong early-launch pattern, >= 50 Moderate, >= 30 Weak, else Insufficient
  early-launch evidence.
- Confidence: medium if n >= 3 and coverage >= 0.8, else low.
- Explanation always includes the behavioural caveat in negatives.

## 9. Network Influence

- `fundingReach`: `smoothstep(fundedWalletsCount, 0, 3) * 100`.
- `inboundFunding`: `smoothstep(fundingSourcesCount, 0, 3) * 100`.
- `counterpartyBreadth`: `smoothstep(distinctCounterparties, 1, 8) * 100`.
- `coLaunchRecurrence`: `smoothstep(sharedLaunchCount, 1, 4) * 100`.
- `evidenceQuality`: direct relationships / total relationships, x100.
- `raw = sum(contributions)`; if `relationshipCount === 0`, score 0 (cap note "no relationship
  evidence among indexed wallets"), else `round(raw * (0.6 + 0.4*coverage))`.
- Bands: >= 70 High influence, >= 40 Moderate, >= 15 Low, else Minimal influence.
- Confidence medium if relationships exist and coverage >= 0.8, else low. Explanation notes that
  absence of edges only reflects indexed wallets, not true isolation.

## 10. Copy Trading Score (primary product differentiator)

Raw components (weights from section 2):

1. **Follower net performance (0.25)** - ROI from `simulateCopy` under the evaluated profile
   (`standard` for snapshots): `roi > 0 ? smoothstep(roiPct, 0, 20) * 100 : 0`.
2. **Execution-delay resilience (0.15)** - over delay-sweep points with `delaySec > 0` (fallback to
   all points): if base ROI > 0, `100 * (0.5 * positiveShare + 0.5 * mean(clamp(roiAtDelay/baseRoi,
   0, 1)))`; else 0.
3. **Liquidity & position capacity (0.15)** - `0.6 * fillRate * 100 + 0.4 * (1 -
   smoothstep(avgLiquidityUtilizationPct, 0.1, 2.0)) * 100`, where `fillRate = filled or partial buys
   / buy attempts`; 0 if no buy attempts.
4. **Drawdown & downside risk (0.15)** - `(1 - smoothstep(simMaxDrawdownPct, 0.03, 0.25)) * 100`,
   then capped to 25 if simulated net PnL <= 0, minus 25 per unexitable position (max 2 such
   penalties).
5. **Consistency across windows (0.10)** - `100 * (0.5 * profitableActiveDaysShare + 0.5 *
   profitableChronologicalHalvesShare)`, minus up to 40 points when the largest token contributes
   > 60% of simulated positive profit: `40 * (simTopTokenShare - 0.6)/0.4`.
6. **Strategy transparency / reconstructability (0.10)** - `0.4*coveragePct + 0.3*classificationRate*100
   + 0.2*(unknownBasis ? 30 : 100) + 0.1*(n >= 10 ? 100 : n*10)`, clamped 0-100.
7. **Sample size & data confidence (0.10)** - `100 * shrinkFactor(closedTrades, 8) * coverage`.

`raw = sum(contributions)`. Caps are applied in a fixed order, each only when the current score is
above the cap (so caps never raise a score, and only binding caps are recorded in `capsApplied` and
the adjustment text):

| Cap key | Limit | Condition |
| --- | --- | --- |
| `insufficientSample` | 35 | closed trades < 5 |
| `thinSample` | 70 | 5 <= closed trades < 10 |
| `lowCoverage` | 40 | coverage < 50% |
| `mediumCoverage` | 60 | 50% <= coverage < 70% |
| `partialHistory` | 55 | provider truncated or missing ranges |
| `unpricedOpen` | 60 | unrealized PnL is null (an open position is unpriced) |
| `singleWinnerDependence` | 55 | n >= 3 and top winning trade > 60% of gross profit |
| `singleTokenConcentration` | 55 | n >= 3 and top token > 70% of gross profit |
| `volumeConcentration` | 60 | n >= 3 and volume HHI > 0.7 |
| `unknownBasis` | 70 | any unknown cost basis |
| `missingPriceContext` | 55 | any position flag `missing_price_at_trade` or `missing_sol_price` |
| `unprofitableSimulation` | 35 | simulated follower net PnL <= 0 |
| `walletNegativePnl` | 65 | wallet realized PnL < 0 while simulated follower PnL > 0 |
| `noFills` | 15 | zero filled/partial follower buys |
| `delayDestroysEdge` | 45 | all delay-sweep points at >= 10s have ROI <= 0 |
| `shortHolding` | 40 | share of trades held under 60s > 40% |
| `automatedBehaviour` | 45 | bot score >= 75, or sniper archetype with > 25% sub-60s holds |
| `veryPoorFillRate` | 35 | buy attempts exist and fill rate < 25% |
| `poorFillRate` | 50 | buy attempts exist and 25% <= fill rate < 50% |
| `unexitablePositions` | 60 | any simulated position could not be exited |
| `fewSimulatedCloses` | 50 | simulated closed exits < 3 |
| `simulatedProfitConcentrated` | 60 | simulated closed exits >= 3 and top token > 70% of simulated profit |

`score = round(clamp(score, 0, 100))`.

Recommendation bands (`SCORE_FORMULA.recommendationBands`):

| Min score | Key | Label |
| --- | --- | --- |
| 85 | `strong` | Strong historical copyability - still risky; not a guarantee. |
| 70 | `promising` | Promising - validate with paper trading. |
| 50 | `mixed` | Mixed / selective - only under specific conditions. |
| 30 | `poor` | Poor copyability under current assumptions. |
| 0 | `avoid` | Avoid copying under current assumptions. |

Copy score confidence: high if coveragePct >= 80 and closed trades >= 10; medium if coveragePct >=
55 and closed trades >= 5; else low. Bundle-level confidence combines Data Confidence (>= 75 and
copy confidence high -> high; Data Confidence >= 50 and copy confidence not low -> medium; else
low). Bundle `confidenceScore` equals the Data Confidence score.

Explanations include explicit positive/negative bullets from simulated PnL, delay resilience, fill
rate, consistency, drawdown, weak simulation, and caveats like undefined profit factor. Suggested
actions are generated from the same conditions (more history, lower latency, deeper liquidity,
verified cost basis, diversification, exit-liquidity risk, or out-of-sample paper trading).

## 11. Thresholds and shrinkage constants

`SCORE_FORMULA.thresholds`:

| Threshold | Value | Use |
| --- | --- | --- |
| `minClosedTradesForLeaderboard` | 5 | Default minimum closed trades for Best Traders rows. |
| `minClosedTradesForCopy` | 5 | Minimum closed trades for copy score eligibility as high-quality trader. |
| `minQualifyingLaunchesForInsider` | 2 | Minimum qualifying launches for the "insider candidate" label in leaderboard/token discovery contexts. |
| `highQualityTraderCopyScore` | 70 | Copy score floor for high-quality trader status. |
| `insiderCandidateScore` | 70 | Early-Launch score floor for insider candidate status. |

Shrinkage: `skillK = 10`, `copySampleK = 8`, `earlyLaunchK = 2`, `botK = 3`.

## 12. Leaderboards and token discovery

### Best Traders (`/traders`, `getTraderLeaderboard`)

- Cohort: indexed wallets whose latest analytics has at least `minClosedTrades` closed trades
  (default 5; query-overridable >= 1) and matching optional filters (copy score range, archetype, etc.).
- Two independent ranks are computed on the filtered cohort before sorting: **copyability** by
  `copyTrading` score (tie-break skill then wallet) and **historical skill** by `tradingSkill`
  (tie-break copy then wallet). Default sort is copyability descending. Ranks are filter-dependent,
  not persisted; snapshots keep formula version.
- Copyability is intentionally separated from raw historical skill so users see the difference
  between "made money" and "copyable after delays/costs".

### Best Insider Candidates (`/insiders`, `getInsiderLeaderboard`)

- Rows include wallets (and aggregated clusters) with qualifying launch evidence. Default minimum
  qualifying launches is 1 (query can raise to `minQualifyingLaunchesForInsider = 2`), minimum
  score 0, optional entity/confidence filters, sort by insider pattern score, qualifying launches or
  recency.
- `insiderPatternScore` is derived from the Early-Launch score and qualifying launch evidence.
- UI and payloads state: "Insider Candidate is a behavioural label only. It describes early entries
  near pool launch, not possession of non-public information." Raw wallets and independent cluster
  counts are shown separately.

### High-quality trader / insider candidate predicates (`services/calls.ts`, `tokens.ts`)

- High-quality trader: copy score >= 70, closed trades >= 5, bot score < 60, data confidence >= 50.
- For token discovery a second path also qualifies: trading skill >= 70 and risk score >= 50 (with
  the same sample, bot and confidence floors).
- Insider candidate: Early-Launch score >= 70 and at least one qualifying launch in snapshots
  (the constant `minQualifyingLaunchesForInsider = 2` is exposed for leaderboard filtering); for
  Insider Coins specifically, the candidate must have entered that token within its early window.

### Insider Coins and Top Coins (`services/tokens.ts`)

- **Insider Coins** include tokens with at least one early entry within 60 minutes of pool
  readiness by an insider-candidate wallet (qualifying first buy in the indexed dataset). Ranking
  prioritizes independent candidate cluster count, then evidence/recency; every row reports
  `candidateWalletCount`, `independentClusterCount`, `sameClusterOnly` (multiple wallets but <= 1
  cluster), raw wallet count, participant tiers, risk flags and price/liquidity context.
- **Top Coins** include indexed tokens with observable trading, ranking by high-quality trader
  wallet count then net buy USD of indexed participants, again separating raw wallets from
  independent trader clusters.
- Neither list is a safety, quality or price prediction. Risk flags
  (`liquidity_removed`, `liquidity_thin`, `deployer_sold`, `price_collapse`, `concentrated_holders`,
  `mint_authority_active`, `freeze_authority_active`, `recent_launch`) are shown with severity.
- Methodology and limitations arrays are returned with each discovery result and persisted in
  `token_metrics_snapshots`.

## 13. Signal (call) rules, confidence and lifecycle

Rule version: **`calls@1.0.0`**; evaluation version: **`call-eval@1.0.0`**. All calls are paper-only
and informational. Deterministic `dedupeKey`s and `ON CONFLICT DO NOTHING` insert semantics keep
call history immutable: a call is inserted once and never deleted or rewritten; `calls.status` is
updated only as the append-only lifecycle advances, and the latest evaluation is stored in
`call_outcomes`. Re-evaluating adds new `call_events` rows only.

Call confidence is derived from trigger wallets' data-confidence scores: average >= 80 -> high,
>= 60 -> medium, else low (liquidity-collapse risk alerts are high by rule construction).

### Rules

| Rule (`triggerType`) | Call type | Trigger conditions | Notes |
| --- | --- | --- | --- |
| `tracked_trader_entry` | `entry_eligible` if trigger wallet copy score >= 80, else `potential_entry` | A high-quality trader initiates a new position (buy when prior reconstructed qty in that mint was 0). | Risk flags: thin pool liquidity (< healthy threshold), later liquidity collapse in dataset, recent launch, trigger wallet automation signals. Dedupe key includes wallet, signature, mint. |
| `independent_traders_entry` | `entry_eligible` if >= 3 independent clusters, else `potential_entry` | >= 2 distinct high-quality-trader clusters (cluster key or solo wallet) enter the same token within 24 hours, excluding entries within the first hour after launch. Trigger occurs when the second cluster enters. | One call per token/window family; active triggers capped at 4. Same-cluster wallets count once. |
| `insider_candidate_early_entry` / `insider_cluster_launch_activity` | `watch` | Insider candidate(s) buy within 60 minutes (>= -0.5 min tolerance) of pool readiness. If >= 2 members of one funding cluster enter, cluster mode triggers on those members. | Always high-risk `watch`; flags include `early_launch_high_risk`, `insider_pattern_is_behavioural_inference_only`, `same_cluster_only` where applicable. Evidence states raw wallet count vs independent cluster count. |
| `insider_candidate_distribution` | `avoid` | First sell by any triggering candidate after the early entry. | Informational; 24h evaluation horizon; benchmark only. |
| `tracked_trader_exit` | `exit_reduce` | A high-quality trader fully exits a token position (sell bringing reconstructed qty to 0) and an entry/watch call for that token already existed before the exit. | Informational; no new paper entry; 24h horizon benchmark. |
| `liquidity_collapse` | `risk_alert` | Token has `rugTime` in dataset, or price/liquidity series shows liquidity peak >= $20,000 then falling below `max($5,000, 20% of peak)` at least 30 minutes after the peak. | Informational; flags `liquidity_collapse`, `unexitable_risk`, `no_new_entry`; 24h benchmark. |

Each call draft stores the execution profile snapshot at generation time (currently `standard`),
a market snapshot, suggested entry range, assumed order size, expected slippage/fees, invalidation
condition, exit logic, risk flags, evidence lines (`call_evidence` rows), and `dedupeKey`.

### Evaluation lifecycle (`evaluateCall`)

- Common lifecycle: `detected` -> `evaluated` -> `published` (timestamps derived from the call's
  trigger/observable time; backfilled history is noted as hindsight paper evaluation).
- Informational calls (`avoid`, `exit_reduce`, `risk_alert`): immediately `closed` with zero PnL,
  no paper entry, and a buy-and-hold benchmark from signal time to `min(now, signal + horizon)`.
- Entry-type calls (`watch`, `potential_entry`, `entry_eligible`): paper attempt at
  `firstObservableAt + detectionDelaySec + executionLatencySec` using the call's profile snapshot.
  - Before the attempt time: stays `published`.
  - No market price at attempt time or liquidity below `max($1,000, profile.minLiquidityUsd)`:
    `missed`.
  - Order > liquidity cap (`liquidityUsd * maxOrderPctOfLiquidity`) with feasible cap below
    `minFillUsd`: `rejected`; otherwise partial fill at the cap. Below minimum fill or price impact
    above `maxPriceImpactPct`: `rejected`.
  - Seeded deterministic failure (RNG keyed by call dedupe key + delays) below `failureRate`:
    `failed`; network + priority fees still consumed and reported as a small negative PnL.
  - Fill: `filled` or `partially_filled` at reference price x `(1 + impact + slippage + dexFee)`,
    entry cost = filled USD + Solana fees; then `active`.
  - Monitoring: price path checked from attempt time to `min(now, horizon)` in checkpoints of
    `max(300s, ceil(horizonSpan / 96))`. At each checkpoint, missing price or liquidity < $1,000
    causes an `unexitable_no_liquidity` close at zero realizable value (full loss of entry cost).
    Otherwise stop-loss (fill price * (1 - stopLossPct/100), extra 150 bps exit slippage), then
    take-profit (fill price * (1 + takeProfitPct/100)), then time stop (`maxHoldingHours`), then
    horizon close at the checkpoint price. Exits apply sell impact
    `clamp(notional/(liquidity/2), 0.001, 0.5)`, slippage (+extra), and DEX fee; sell network fees
    are deducted. Outcome records PnL, ROI on entry cost, fees, holding time, exit reason, notes and
    buy-and-hold benchmark.
  - Still active at `now`: marked to market (or zero if no executable price/liquidity < $1,000);
    unrealized result is reported and not counted as a win until closed.

Note: `evaluateCall` (used for calls) and `simulateCopy` (used for wallet scores and paper
profiles) share the same execution-cost and risk concepts but differ in sampling detail: calls use
fixed checkpoints (`>= 300s`, up to ~96) and 150 bps extra stop slippage; the simulator samples up
to 48 points per gap and uses 100 bps extra stop slippage. Both are described in
[SIMULATION_METHODOLOGY.md](SIMULATION_METHODOLOGY.md).

## 14. Change control

- Any change to weights, caps, shrinkage, thresholds, bands, score definitions or call rules must
  bump the relevant version constant (`scores@x.y.z`, `calls@x.y.z`, `call-eval@x.y.z`,
  `accounting@x.y.z`, `copy-sim@x.y.z`, `graph@x.y.z`) and be recorded in [CHANGELOG.md](CHANGELOG.md).
- Historical score snapshots retain their original `formulaVersion` and component breakdown; new
  scans write new snapshots. Recomputing under a new formula must not overwrite old snapshots.
- Call history is append-only regardless of methodology changes; changing rules only affects newly
  generated calls, and existing call records retain their rule/evaluation versions.
