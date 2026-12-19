# Simulation Methodology

Simulator version: **`copy-sim@1.0.0`** (`SIMULATOR_VERSION`, `src/lib/simulation/engine.ts`).
Call evaluation version: **`call-eval@1.0.0`** (`src/lib/calls/engine.ts`). Accounting cost basis is
produced separately by `accounting@1.0.0` (see [DATA_DICTIONARY.md](DATA_DICTIONARY.md) and
[SCORING_METHODOLOGY.md](SCORING_METHODOLOGY.md)).

All simulation is paper-only. No orders are signed, submitted, or routed anywhere, and no private
keys are handled. Results are hypothetical follower outcomes under explicit, conservative
assumptions and are not predictions or advice.

## 1. Scope

Two related engines model execution:

1. **`simulateCopy`** - simulates a follower copying every observable swap of a wallet starting
   with a paper balance. Used by `POST /api/simulations/run`, the `/paper` wallet copy view
   (including the delay sweep) and the Copy Trading score (default profile). Runs are persisted in
   `simulation_runs`.
2. **`evaluateCall`** - evaluates one signal call (from the call rules) as a single paper order
   with the same cost/profit mechanics and a lifecycle timeline. Used by Call History and
   forward-only paper portfolios. Each call stores the execution profile snapshot captured when it
   was generated, so later profile edits cannot rewrite past call evaluation assumptions.

Paper portfolios follow only calls created after the portfolio exists (forward-only). A portfolio
created with explicit `backfillHistory: true` (API) is labelled `hindsight_replay` and includes
historical calls; the label appears in lists and performance responses.

## 2. Profile parameters and defaults

`PROFILE_DEFAULTS` (also exposed through `/api/simulations/profiles` and normalised by
`normalizeProfileParams`, which clamps out-of-range values):

| Parameter | Default (`standard`) | Allowed range | Meaning |
| --- | --- | --- | --- |
| `sizingMode` | `percent` | `fixed` / `percent` | Fixed USD order vs % of current paper equity. |
| `orderSizeUsd` | 250 | 1 .. 1,000,000 | Fixed order size. |
| `percentEquity` | 10 | 0.1 .. 100 | Percent of equity per signal in `percent` mode. |
| `startingBalanceUsd` | 10,000 | 10 .. 100,000,000 | Starting paper cash. |
| `maxPositionPctOfEquity` | 25 | 0.1 .. 100 | Max value held in one token. |
| `maxConcurrentPositions` | 8 | 1 .. 200 | Max distinct open tokens. |
| `maxPortfolioExposurePct` | 75 | 1 .. 100 | Max marked value of all open positions vs equity. |
| `detectionDelaySec` | 5 | 0 .. 3600 | Signal detection delay. |
| `executionLatencySec` | 2 | 0 .. 600 | Order execution latency after detection. |
| `slippageBps` | 60 | 0 .. 2000 | Adverse slippage applied to fills. |
| `dexFeeBps` | 30 | 0 .. 500 | DEX fee embedded in fill price. |
| `priorityFeeLamports` | 300,000 | 0 .. 100,000,000 | Priority fee per modeled transaction. |
| `baseFeeLamports` | 5,000 | 0 .. 100,000,000 | Network base fee per modeled transaction. |
| `failureRate` | 0.03 | 0 .. 1 | Probability of simulated transaction failure. |
| `minLiquidityUsd` | 50,000 | 0 .. 1e9 | Pool liquidity floor at entry. |
| `maxPriceImpactPct` | 3 | 0.01 .. 100 | Max entry price impact. |
| `maxOrderPctOfLiquidity` | 0.5 | 0.01 .. 100 | Max order size as % of pool liquidity. |
| `minFillUsd` | 75 | 1 .. 1,000,000 | Minimum filled order. |
| `stopLossPct` | 35 (or null) | 0.5 .. 100 | Stop-loss distance below entry cost price. |
| `takeProfitPct` | 120 (or null) | 0.5 .. 100,000 | Take-profit distance above entry cost price. |
| `maxHoldingHours` | 168 (or null) | 0.01 .. 8760 | Time stop from entry attempt. |
| `mirrorTraderSells` | true | bool | Mirror trader sells proportionally (copy simulator). |
| `ammImpactModel` | `constant_product` | fixed | Approximate AMM impact model. |
| `evaluationHorizonHours` | 168 | 1 .. 8760 | Horizon for exits / call evaluation. |
| `feeSolPriceUsd` | 170 | 1 .. 100,000 | Fixed SOL/USD for valuing lamport fees. |

`hashParams` computes a stable SHA-256 over key-sorted params and keeps the first 16 hex characters;
it seeds deterministic failure RNG and identifies parameter sets in stored runs.

### Built-in profiles (`services/profiles.ts`)

- **`conservative`** ("Conservative follower"): fixed $100 orders, slower detection (10s + 3s
  latency), higher liquidity floor ($100k), tighter price-impact and impact-adjusted fill limits -
  fewer fills, lower capacity risk.
- **`standard`** ("Standard follower", default): `PROFILE_DEFAULTS`.
- **`aggressive`** ("Aggressive follower"): faster/larger sizing, lower liquidity floor and higher
  impact limits (see `BUILTIN_PROFILES` for exact numbers).

Users can create private custom profiles (`name` 2-60 chars, description, partial params merged
with defaults); they are visible only to their anonymous identity.

## 3. Copy simulator (`simulateCopy`)

### 3.1 Event ordering and look-ahead safety

- Considers `swap_buy` / `swap_sell` events with a mint, positive raw token amount and
  `blockTime <= now`. Sorted by `(blockTime, slot, eventIndex, signature)`; duplicate
  `(signature, eventIndex)` pairs skipped.
- Every input event produces a trade attempt record, including missed, rejected and failed orders,
  so attempted frequency and fill rates are visible.
- Follower reference prices come only from the market lookup at the attempt time (the price at or
  immediately before that timestamp); the simulator never uses the trader's fill price or future
  data. Prices with missing or non-positive values are treated as unavailable.

### 3.2 Buy signal execution

For each buy signal at `signalTs = event.blockTime`:

1. **Timing:** `attemptTs = signalTs + detectionDelaySec + executionLatencySec`. If `attemptTs >
   now`, record a `missed` trade (`execution_after_data_horizon`), no cash effect.
2. **Sizing:** in `fixed` mode `requested = orderSizeUsd`; in `percent` mode `requested =
   percentEquity%` of marked equity at `attemptTs` (cash + marked open positions using prices
   available at `attemptTs`). Zero or negative size -> `rejected`.
3. **Market state:** reference price/liquidity at `attemptTs`; missing -> `missed`
   (`no_market_price_at_execution_time`). Liquidity below `minLiquidityUsd` -> `missed`; below
   $1,000 (dust) -> `missed`.
4. **Portfolio limits:** no new token beyond `maxConcurrentPositions`; order clipped by available
   cash, room to `maxPositionPctOfEquity` (based on marked holding in that mint) and room to
   `maxPortfolioExposurePct` (marked open value). If the clipped size is below `minFillUsd` ->
   `rejected` (`insufficient_cash_or_portfolio_limits`).
5. **Liquidity cap:** max order = `liquidityUsd * maxOrderPctOfLiquidity` (note: default 0.5 means
   0.5% of pool liquidity). If requested exceeds the cap, the order is reduced to the cap and marked
   `partial` (`capped_at_max_order_pct_of_liquidity`) unless the cap itself is below `minFillUsd`,
   in which case `rejected` (`order_exceeds_pool_liquidity_cap`).
6. **Price impact:** `impact = clamp(orderUsd / max(1, liquidityUsd / 2), 0.0001, 0.99)` - the
   constant-product style approximation where buying `orderUsd` moves price against a pool with
   `liquidityUsd / 2` USD on the relevant side; this is an approximation, not a full reserve
   simulation. If `impact * 100 > maxPriceImpactPct` -> `rejected`
   (`price_impact_above_limit`).
7. **Failure model:** deterministic seeded RNG keyed by `${paramsHash}:${signature}:buy`; if
   `failureRate > 0` and draw < `failureRate`, the transaction is `failed`
   (`simulated_transaction_failure`). Network + priority fees are still consumed (deducted from cash
   and counted in fees) as in real Solana failures.
8. **Fill:** if not failed, `fillMultiplier = 1 + impact + slippageBps/10000 + dexFeeBps/10000`,
   `fillPrice = referencePrice * fillMultiplier`, `qtyRaw = floor(filledUsd / fillPrice)` in token
   base units. Cost basis of the lot = `filledUsd + totalTxFee` (base + priority fees valued at
   `feeSolPriceUsd`). Cash is reduced by cost basis. Fees are broken down into DEX fees (embedded in
   fill), slippage cost, price-impact cost, and network/priority fees. Utilization
   (`orderUsd / liquidityUsd * 100`) is tracked for average liquidity utilization.

### 3.3 Sells and exits

- **Trader sell mirroring** (when `mirrorTraderSells`): on each trader sell of `qty`, follower
  sells the same fraction of its current position (`min(1, sellQty / traderQtyBefore)`), attempted
  at `event.blockTime + delay`. Trader quantity is tracked as a running balance from the wallet's
  swaps.
- **Risk exits** are checked before acting on each new event for the elapsed gap and after the last
  event up to the evaluation horizon, using up to 48 sampled price points per gap (step at least
  10 seconds). Per position, using average entry price (cost basis / qty):
  - Stop-loss (`stopLossPct`): sampled price <= entry * (1 - stopLossPct/100) -> exit at sampled
    trigger time with extra 100 bps slippage (stop-market style).
  - Take-profit (`takeProfitPct`): sampled price >= entry * (1 + takeProfitPct/100).
  - Time stop (`maxHoldingHours`): exit at entry attempt + holding limit when reached.
  - Within a sampling gap, if both stop and target would be hit, the conservative ordering assumes
    the stop triggers first. This sampling is a simplification of continuous price paths.
- **Horizon liquidation:** after processing all signals, the evaluation horizon is the last signal
  time + `evaluationHorizonHours` (or `now` if earlier). If the horizon has been reached, remaining
  non-impaired positions are sold at horizon price (subject to exit rules below).
- **Sell execution and exit-liquidity limit:**
  - Requires an executable reference price at exit time; missing price or liquidity < $1,000 ->
    unexitable.
  - Exit capacity: `exitMaxPct = max(2, maxOrderPctOfLiquidity * 8)` percent of current pool
    liquidity. If reference notional exceeds `liquidityUsd * exitMaxPct / 100`, the position is
    **unexitable** (`unexitable_no_liquidity`): a `rejected` sell row is recorded, the position is
    flagged impaired and carried at **zero executable value** (not the last quoted price). The
    reasoning: in a collapsed pool a follower cannot realize the quote.
  - Sell impact: `clamp(notional / max(1, liquidityUsd / 2), 0.001, 0.5)`; slippage =
    `slippageBps` (+ extra stop slippage when applicable), clamped with impact+fee so the effective
    multiplier is at least 0.01: `effMultiplier = max(1 - impact - slippageRate - feeRate, 0.01)`.
  - Proceeds = `qty * effPrice - totalTxFee` (network + priority). FIFO lots are consumed and PnL =
    net proceeds - matched cost basis. Fees, DEX fees, slippage and impact costs are accumulated.
  - Sold positions reduce/close; partial trader sells leave remaining lots and the position stays
    tracked.

### 3.4 Mark-to-market, equity curve, aggregates

- After processing, remaining open positions are marked at the latest available price at `now`
  (fallback to `prices.latest`). If no price exists or liquidity < $1,000, the position is impaired
  and valued at zero; impaired positions are not included in marked value for exposure.
- `endingEquity = cash + marked open value`; `netPnl = endingEquity - startingBalance`; `roiPct =
  netPnl / startingBalance * 100`.
- Equity curve points are recorded at fill/exit events and at the final `now`, containing cash,
  equity and unrealized PnL (marked value - open cost). Peak-to-trough drawdown of equity is tracked
  in both absolute and percentage terms. Max exposure and average liquidity utilization are
  recorded.
- Aggregates include realized/unrealized PnL, total fees, slippage cost, price impact cost, win
  rate over closed exits (wins = closed sells with PnL > 0), profit factor with explicit note when
  undefined, expectancy, closed/winning/losing counts, attempted/filled/partial/failed/rejected/
  missed trade counts, average entry delay and slippage, unexitable position count, return buckets
  by token and by UTC day, trades list, open positions list, notes, and the delay sweep.
- If no swap events exist, the simulator does not fabricate trades; notes state that no observable
  events were found.

### 3.5 Delay sweep (`runDelaySweep`)

Runs the same simulation for detection delays `[0, 3, 5, 10, 30]` seconds (execution latency
unchanged), returning `{ delaySec, roiPct, netPnlMicro, filledBuys, attemptedBuys, missedBuys }`.
Used in the UI to show how quickly edge decays with delay and in the Copy Trading score.

### 3.6 Determinism

Given identical events, token metadata, prices, params and `now`, the simulation is deterministic:
trades get IDs `sim-${paramsHash}-${sequence}` and failure draws are seeded per
`(paramsHash, signature)`. It is not a stochastic Monte Carlo model; uncertainty is represented
through delay/liquidity/failure scenarios rather than confidence intervals.

## 4. Paper portfolios and call evaluation

- Portfolios are private to the anonymous identity. `POST /api/paper-portfolios` creates a
  portfolio (name, profile, starting balance, optional explicit history backfill). Forward-only by
  default: only calls created after the portfolio's creation are followed. With
  `backfillHistory: true`, older calls are included and `trackingMode` is `hindsight_replay`.
- Performance (`GET /api/paper-portfolios/[id]/performance`) evaluates followed calls with the
  portfolio's profile: only `potential_entry` and `entry_eligible` calls are followed as entries
  (`watch`, `avoid`, `exit_reduce`, `risk_alert` are informational for paper books). Each call is
  evaluated via `evaluateCall`; PnL, ROI, win rate, fees and open marks are aggregated. Owner
  mismatch returns 404 (`GET`) or `{deleted:false}` (`DELETE`); custom profiles owned by another
  identity are rejected with 403/404.
- Call-level evaluation details (attempt timing, liquidity/impact/failure checks, checkpoints,
  exit ordering, unexitable handling, buy-and-hold benchmark) are specified in
  [SCORING_METHODOLOGY.md](SCORING_METHODOLOGY.md#13-signal-call-rules-confidence-and-lifecycle).
  Key execution assumptions match the simulator: reference price at attempt time only, multiplier
  `1 + impact + slippage + dexFee` for entries, exit impact/slippage/DEX fee, network + priority
  fees on entries and exits, deterministic failure keyed by call dedupe key and delays, zero value
  when exit liquidity is unavailable.

## 5. Known limitations and simplifying assumptions

- **Not an order-book or full AMM replay.** Price impact uses a constant-product approximation from
  one USD liquidity number; it ignores tick spacing, concentrated liquidity ranges, routing across
  pools, MEV/sandwich attacks and transaction size/account limits.
- **Reference prices and liquidity come from the active provider lookup.** In live mode liquidity
  is the current Birdeye token-overview value attached to historical candles (not historical pool
  depth), so impact/capacity in live mode is only approximate; the data source label and provider
  notes say so.
- **Discrete sampling.** Risk exits check sampled points (up to 48 per gap in the simulator, fixed
  checkpoints of at least 300s in call evaluation) instead of a continuous path. Stops are assumed
  to execute before targets within the same gap (conservative), with extra slippage (100 bps in the
  simulator, 150 bps for calls). Gaps in data can hide triggers.
- **Fixed SOL price for fees.** Priority/network fees are converted at `feeSolPriceUsd` (default
  $170), not the historical SOL price at transaction time. Priority fees are a profile assumption,
  not observed fees the follower would necessarily pay.
- **Fixed failure probability.** Live network congestion/landing failure is modeled as a seeded
  independent `failureRate` draw per buy keyed to signature; failures still cost fees. It does not
  model retries or dynamic priority-fee escalation.
- **Forward-only data window.** The simulation uses only events present in the indexed history
  (subject to the scan coverage cap), so results inherit coverage and classification gaps. Wallets
  with truncated history or unpriced trades receive score caps and are flagged.
- **Sell mirroring assumes proportional copying.** If the trader sells a fraction, the follower
  sells the same fraction; real followers may deviate. Time stops, stops, targets and horizon are
  applied around mirrored sells.
- **Execution horizon at `now`.** Buy signals whose execution delay has not elapsed are marked
  missed for the current run; open positions at `now` are unrealized marks and can change when
  re-evaluated later. No future data is used.
- **One simulate-and-hold path per run.** There is no portfolio rebalancing, no shorting, no
  leverage, no cross-token netting, and no partial take-profit ladder.
- **Hindsight calls.** Calls generated from historical data after the fact are labelled as
  hindsight paper evaluation; they demonstrate methodology, not live real-time performance.
- **Versioning.** Changes to execution assumptions must bump `SIMULATOR_VERSION` / call evaluation
  version and are recorded in [CHANGELOG.md](CHANGELOG.md). Stored call snapshots keep the profile
  parameters and versions used at creation.

## 6. Worked example of the cost formula

For a `standard`-profile buy of $250 into a pool with $100,000 liquidity:

- impact = `250 / 50,000 = 0.005` (0.5%, below the 3% limit).
- fill multiplier = `1 + 0.005 + 0.006 (60 bps) + 0.003 (30 bps) = 1.014`.
- If reference price is $1.00, fill price is $1.014; quantity = `250 / 1.014 = 246.548...` tokens.
- Solana fees: `300,000 + 5,000 = 305,000 lamports = 0.000305 SOL`; at `$170/SOL` = `$0.05185`
  (micro-USD `51,850`). Lot cost basis = `$250 + $0.05185 = $250.05185`.
- A later exit at $1.20 reference with similar liquidity applies impact/slippage/DEX fee against
  the effective price and deducts another `$0.05185` in Solana fees before computing realized PnL.

Actual numbers in stored runs use integer micro-USD and fixed-point price arithmetic, so rounding
is exact and reproducible.
