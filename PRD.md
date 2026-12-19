# PRD.md --- Solana Wallet Intelligence & Copy-Trading Analytics

> **Working product name:** TBD\
> **Document type:** Product Requirements Document + implementation
> specification\
> **Status:** MVP specification\
> **Primary implementation agent:** OpenCode\
> **Deployment target:** Vercel\
> **Initial chain:** Solana only\
> **Primary objective:** Identify genuinely skilled traders and
> potentially informed early-launch wallets, then measure whether their
> observable behavior can be copied profitably under realistic execution
> conditions.

------------------------------------------------------------------------

## 1. Product Summary

Build a Solana-first wallet intelligence web application that turns
on-chain activity into explainable trading intelligence.

Users can paste a Solana wallet address and inspect its trading history,
true realized performance, behavioral profile, connected wallets, token
activity, and copyability. The application also maintains shared
intelligence from wallets scanned by users, subject to privacy and
data-quality rules.

The product has five primary discovery areas:

1.  **Wallet Explorer** --- deep wallet analysis and interactive bubble
    map.
2.  **Best Trader leaderboard** --- traders ranked by verified,
    risk-aware performance and realistic copyability.
3.  **Best Insider leaderboard** --- wallets/clusters with repeatable
    early-launch behavior and evidence-backed relationships.
4.  **Insider Coins** --- tokens associated with tracked insider
    candidates/clusters.
5.  **Top Coins** --- tokens bought by high-quality tracked traders,
    with context and freshness.

Users can track wallets from profiles and leaderboards. Tracking adds
the wallet to a persistent monitoring and analytics system; it does not
automatically execute trades.

The application includes a paper-trading simulator that tests calls
under realistic, timestamped market conditions. Every generated call
must be stored, monitored, and evaluated so users can see whether the
system's recommendations actually made money.

### Product principle

**Do not rank wallets by headline win rate or historical PnL alone. Rank
them by the quality, repeatability, risk, evidence, and realistic
copyability of their observable behavior.**

The product must explain *why* a score or recommendation exists. Avoid
opaque scores, unsupported claims of insider status, and simplistic
green/red buy signals.

------------------------------------------------------------------------

## 2. Goals and Non-Goals

### 2.1 Goals

-   Reconstruct Solana wallet activity into token positions and trading
    events.
-   Calculate transparent realized and unrealized PnL, fees, win rate,
    profit factor, drawdown, expectancy, and related metrics.
-   Distinguish trading activity from transfers, airdrops, account
    creation, liquidity operations, and other non-trade events.
-   Identify potential wallet relationships using explainable on-chain
    evidence.
-   Identify repeatable early-launch participation patterns without
    claiming that correlation proves insider knowledge or common
    ownership.
-   Estimate whether a trader's behavior is realistically copyable after
    detection delay, price movement, liquidity, fees, slippage, and
    transaction failure assumptions.
-   Provide Best Trader and Best Insider leaderboards.
-   Provide Insider Coins and Top Coins discovery lists.
-   Allow users to track wallets and clusters.
-   Reuse scans as shared intelligence so users do not repeatedly pay
    the data-processing cost for the same public wallet.
-   Provide realistic paper trading and a complete call-performance
    ledger.
-   Make data coverage, uncertainty, calculation methodology, and
    timestamps visible.
-   Deploy the frontend and suitable server-side application components
    on Vercel.

### 2.2 Non-goals for the initial MVP

-   Live automated copy trading or custody of user funds.
-   Private-key collection, wallet signing, or transaction execution.
-   Multi-chain support.
-   Guaranteed identification of real-world insiders or wallet owners.
-   Guaranteed recovery of funds or prediction of token prices.
-   Treating all related wallets as one owner.
-   Treating every profitable wallet as skilled or copyable.
-   Social feeds, chat, paid signal marketplace, or complex team
    workspaces.
-   An AI model that invents explanations without underlying evidence.

------------------------------------------------------------------------

## 3. Target Users and Main Jobs-to-be-Done

### User A --- Meme coin trader

-   Paste a wallet and decide whether it is worth tracking.
-   Understand if its reported profits are real.
-   See whether its entries and exits can be copied.
-   Test its historical calls with realistic paper execution.

### User B --- Early-launch researcher

-   Find wallets repeatedly active early in successful launches.
-   Inspect the wallet's funding and relationship network.
-   Track clusters and receive alerts when they participate in new
    launches.
-   Review the evidence behind an insider-candidate label.

### User C --- Strategy researcher

-   Compare wallet behavior over time.
-   Review paper-trading results by wallet, token, strategy, and date
    range.
-   Identify whether a strategy works only in one market regime or
    launch cycle.

------------------------------------------------------------------------

## 4. Product Information Architecture

Primary navigation:

1.  **Dashboard**
2.  **Wallet Explorer**
3.  **Best Traders**
4.  **Best Insiders**
5.  **Insider Coins**
6.  **Top Coins**
7.  **Paper Trading**
8.  **Call History**
9.  **Watchlist / Tracked**
10. **Settings**

Global elements: - Solana network indicator. - Global wallet/address
search. - Data freshness / indexing status. - Notifications. - User
account menu. - Clear indication of live data versus
historical/reconstructed data.

### 4.1 Dashboard

Show: - Market overview and data freshness. - Newly detected
high-quality trader activity. - New insider-candidate activity. -
Insider Coins gaining verified cluster participation. - Top Coins bought
by tracked top traders. - Recently scanned wallets and scan status. -
User's tracked wallets and clusters. - Recent calls and paper-trading
performance. - Important risk alerts (e.g. liquidity collapse, deployer
sell, cluster distribution).

Dashboard widgets must link to the underlying evidence or detail page.
Do not show unsupported "smart money" claims without drill-down
evidence.

### 4.2 Wallet Explorer

Input: - Solana wallet address. - Validate base58 address and expected
public-key length. - Reject malformed input with a useful message. -
Resolve known program accounts, token accounts, pools, and non-wallet
entities where possible; do not silently treat every address as a human
wallet.

Wallet overview: - Wallet label / inferred archetype. - Address and copy
action. - First observed activity and latest activity. - SOL balance and
token holdings (where available). - Total volume and trade count. -
Realized PnL, unrealized PnL, total PnL. - Win rate, profit factor, max
drawdown, expectancy. - Copy Trading score and recommendation. - Trading
Skill, Execution Quality, Risk, Bot Probability, Network Influence,
Early-Launch Pattern scores. - Data coverage and confidence. - Track /
Untrack button. - Compare button (can be post-MVP if scope grows).

Tabs: 1. Overview 2. Performance 3. Trades / Positions 4. Tokens 5.
Bubble Map 6. Wallet Relationships 7. Activity Timeline 8. Calls & Paper
Results

Filters: - Date range. - Token. - DEX / program / platform. - Buy / sell
/ transfer / other event. - Minimum notional. - Open / closed
positions. - Winning / losing positions. - Entry / exit / add / reduce
events.

### 4.3 Best Traders leaderboard

Purpose: rank wallets by durable trading quality and realistic
copyability, not by gross PnL alone.

Each row: - Rank. - Wallet / label. - Archetype and behavior tags. -
Copy Trading score. - Trading Skill score. - Net realized PnL. -
Position-level win rate. - Profit factor. - Max drawdown. - Number of
completed positions. - Average holding time. - Copy simulation net
return for the selected execution profile. - Data confidence. - Last
active. - Track button.

Filters: - Time period: 24h, 7d, 30d, 90d, all-time. - Minimum completed
positions. - Minimum realized PnL. - Archetype / trading style. -
Copyability band. - Risk band. - Token / DEX. - New / rising wallets. -
Exclude low-confidence wallets. - Exclude likely non-copyable execution
styles.

Leaderboard ranking requirements: - Require a configurable minimum
sample size. - Use shrinkage / confidence adjustment so small samples do
not dominate. - Separate historical performance ranking from copyability
ranking. - Show ranking methodology and allow sorting by individual
metrics. - Avoid ranking wallets with incomplete data as if their
metrics were complete. - Do not allow one token or one correlated launch
cluster to create a misleading "diversified" track record.

### 4.4 Best Insiders leaderboard

Use the phrase **Insider Candidate** in the UI unless there is strong,
direct evidence for a narrower factual claim. A behavioral pattern
cannot prove possession of non-public information.

Rank wallets and clusters using: - Early-entry frequency relative to
pool/market availability. - Repeated participation in successful
launches. - Performance of early entries, with realistic exit and
liquidity constraints. - Recurrence across independent launches. -
Connections to known early participants / tracked clusters. - Funding
patterns and wallet preparation timing. - Timing consistency. -
Distribution and exit behavior. - Evidence confidence and alternative
explanations.

Each row: - Rank. - Wallet or cluster. - Insider Pattern score. - Number
of qualifying launches. - Early-entry percentile / timing
distribution. - Historical token outcomes. - Relationship evidence
summary. - Most recent qualifying activity. - Confidence. - Track
button.

Do not label a wallet an insider solely because it bought early or made
money. UI language should use "early-launch pattern", "candidate",
"possible coordination", and "evidence" with confidence.

### 4.5 Insider Coins

A token appears when it meets configurable criteria involving tracked
insider candidates or clusters.

Show: - Token name, symbol, mint address. - Token age / launch time. -
Pool and DEX. - Liquidity and recent liquidity change. - Market cap /
FDV where data is reliable. - Number of tracked insider candidates
participating. - Number of tracked clusters participating. - Earliest
observed candidate entry. - Current buy/sell activity of tracked
candidates. - Concentration and top-holder risk. - Deployer / creator
information where available. - Risk flags. - Last activity and data
freshness. - Open token investigation button. - Track token button.

The list must distinguish: - New candidate activity. - Multiple
independent candidates. - Same-cluster activity (not independent
confirmation). - Historical insider-associated token. - Candidate
accumulation versus candidate distribution.

Do not imply that a token is safe or likely to rise because tracked
wallets bought it.

### 4.6 Top Coins

A token appears when one or more high-quality tracked traders buy it and
it meets configurable relevance thresholds.

Show: - Token identity and mint. - Number of distinct high-quality
traders buying. - Number of distinct clusters represented. - Buy/sell
imbalance among tracked traders. - Estimated tracked-trader net position
change. - Earliest and latest observed entries. - Token liquidity and
market conditions. - Price change since first qualifying tracked buy. -
Simulated entry availability / copyability. - Risk flags. - Track token
button.

Avoid double-counting wallets that belong to the same suspected cluster.
Display both raw wallet count and adjusted independent-cluster count.

### 4.7 Watchlist / Tracked

Users can track: - Individual wallets. - Wallet clusters. - Tokens.

Tracked wallet fields: - Added by user. - Added from leaderboard /
explorer / alert. - Tracking start time. - Current classification and
scores. - Last activity. - Alert settings. - Notes / user tags
(optional). - Active / paused / removed state.

Track button behavior: - If unauthenticated, prompt sign-in or allow a
clearly defined local/demo watchlist if supported. - If authenticated,
persist tracking to the user's account. - Do not create duplicate
tracking records. - Tracking begins monitoring future activity; it must
not imply that historical data was monitored live. - Show the exact time
tracking began and the coverage available before that time.

------------------------------------------------------------------------

## 5. Shared Wallet Intelligence and User Scan Analytics

### 5.1 Core behavior

When a user scans a valid public Solana wallet: 1. Validate address. 2.
Check whether the wallet already exists in the shared wallet index. 3.
Check data freshness and coverage. 4. Reuse existing normalized data and
analytics when fresh enough. 5. Queue missing historical ingestion or
recalculation when needed. 6. Store scan metadata. 7. Update aggregate
scan/popularity statistics. 8. Return a scan job/status and render
results progressively.

All scans should contribute to shared public-wallet analytics, but
**user identity and private activity must not be exposed to other
users**.

### 5.2 Privacy and data separation

-   On-chain public data may be shared across users.
-   A user's watchlist, notes, alerts, saved filters, and paper
    portfolio are private by default.
-   Do not expose which user scanned a wallet.
-   Do not expose users' wallet addresses or account identities through
    public analytics.
-   Store scan counts and aggregate popularity, not public user-level
    scan trails.
-   Provide a privacy policy and retention policy.
-   Rate-limit scanning to prevent abuse and provider cost exhaustion.
-   Add abuse detection and request quotas.
-   Do not claim that a wallet is "trending" based on a single scan; use
    a defined aggregation window and threshold.

### 5.3 Shared data model

Separate: - Raw chain observations. - Normalized transaction events. -
Wallet-level derived metrics. - Token-level derived metrics. - Graph
relationships. - User-specific records. - Scan telemetry / aggregate
popularity.

Data ingestion and analytics must be idempotent. Repeated scans should
not duplicate trades, PnL, graph edges, or scan counts beyond the
intended telemetry event.

------------------------------------------------------------------------

## 6. Scoring and Recommendation System

Scores must be explainable, reproducible, versioned, and accompanied by
confidence and evidence. Do not use an LLM as the source of truth for
numeric scores.

All scores range from 0 to 100. A score is not a probability unless
explicitly calibrated and labelled as such.

### 6.1 Required scores

1.  **Copy Trading Score**
2.  **Trading Skill Score**
3.  **Risk Management Score**
4.  **Execution Quality Score**
5.  **Early-Launch Pattern Score**
6.  **Network Influence Score**
7.  **Bot Probability / Automation Score**
8.  **Data Confidence Score**

### 6.2 Copy Trading Score

Purpose: estimate how suitable the wallet's observable trading behavior
is for a defined follower execution profile.

Suggested weighted components (initial weights; calibrate with
historical validation): - 25% simulated follower net performance. - 15%
execution-delay resilience. - 15% liquidity / position capacity. - 15%
drawdown and downside risk. - 10% consistency across time windows. - 10%
strategy transparency / reconstructability. - 10% sample size and data
confidence.

The score must be reduced or capped when: - Sample size is
insufficient. - Historical transaction coverage is incomplete. - Profit
depends on a small number of extreme winners. - Most returns come from
one token or one correlated cluster. - Entry-to-detection delay destroys
expected edge. - Trades are too fast for the selected follower
profile. - Liquidity cannot support the follower's configured order
size. - Results rely on uncertain price marks or missing costs. - Wallet
is predominantly arbitrage / sniper behavior that the user cannot
reproduce.

### 6.3 Recommendation labels

Avoid presenting only "80% good to copy". A score of 80 is **not an 80%
probability of profit**.

Use recommendation bands such as: - 85--100: Strong historical
copyability (still risky; not a guarantee). - 70--84: Promising,
validate with paper trading. - 50--69: Mixed / selective. - 30--49: Poor
copyability under current assumptions. - 0--29: Avoid copying under
current assumptions.

Always show: - Score. - Recommendation label. - Confidence. - Selected
execution profile. - Sample size. - Last recalculation. - Main positive
factors. - Main negative factors. - What would change the score.

Example explanation: \> **Copyability: 78/100 --- Promising, validate
with paper trading.**\
\> Positive: positive follower net PnL at 3s and 5s delay; adequate
liquidity for the selected \$100 order; consistent results across 30d
and 90d.\
\> Negative: high drawdown; 42% of profit came from one token;
performance deteriorates sharply at 10s delay.\
\> Confidence: Medium, based on 86 closed positions and 92% estimated
event coverage.

### 6.4 Score methodology requirements

-   Version every score formula.
-   Store component values and evidence references.
-   Store the input snapshot used to calculate each score.
-   Allow recalculation when methodology changes.
-   Preserve historical score versions for audit.
-   Do not silently rewrite past recommendations.
-   Use confidence intervals or uncertainty bands where statistically
    appropriate.
-   Do not equate correlation with causation.
-   Use time-based and out-of-sample validation before promoting a score
    formula.

------------------------------------------------------------------------

## 7. Wallet Accounting and Performance Metrics

This is a foundational requirement. Incorrect accounting invalidates the
entire product.

### 7.1 Event normalization

Classify observed events as: - Swap buy. - Swap sell. - Token transfer
in. - Token transfer out. - SOL transfer in/out. - Mint / burn. -
Airdrop / reward. - Liquidity add/remove. - Account creation / rent. -
Fee / priority fee / tip. - Program interaction. - Unknown / unresolved.

A transfer must not be treated as a buy or sell without evidence.
Airdrops must not be treated as profitable purchases. Liquidity
operations must be accounted for separately from ordinary swaps.

### 7.2 Position reconstruction

For each wallet-token pair, reconstruct: - Entry lots. - Additional
buys. - Partial sells. - Remaining quantity. - Transfers into/out of the
wallet. - Realized PnL. - Unrealized PnL. - Attributable fees and
costs. - Position lifecycle and timestamps.

Accounting policy: - Use FIFO as the documented MVP default for matching
lots. - Keep the accounting engine modular so other methods can be added
later. - Handle token decimals and raw integer quantities correctly. -
Handle wrapped SOL and token-account ownership changes. - Preserve
unknown cost basis rather than inventing one. - Mark positions with
transferred-in tokens and unknown basis as uncertain. - Never count a
wallet-to-wallet transfer as realized PnL. - Do not treat an unsold
token's peak price as realized profit.

### 7.3 Required metrics

-   Realized PnL.
-   Unrealized PnL.
-   Total PnL.
-   Gross profit / gross loss.
-   Net PnL after attributable fees.
-   ROI with clearly stated capital denominator.
-   Position-level win rate.
-   Trade/event-level statistics where useful.
-   Profit Factor.
-   Expectancy per completed position.
-   Average win / average loss.
-   Median win / median loss.
-   Maximum drawdown.
-   Equity curve.
-   Average / median holding time.
-   Consecutive wins / losses.
-   MFE and MAE where historical price resolution supports them.
-   Exposure / capital utilization.
-   Performance by token, DEX, time period, and market regime.
-   Concentration of profits by token and launch.

Definitions: - **Win rate:** profitable closed positions / all closed
positions, after attributable costs. - **Profit Factor:** gross realized
winning PnL / absolute gross realized losing PnL. If there are no
losses, show N/A or infinity with a warning; do not misrepresent it. -
**Expectancy:** mean net PnL per completed position. - **Maximum
drawdown:** largest peak-to-trough decline in the equity curve using a
consistent valuation methodology. - **ROI:** always display the
denominator and whether it uses deployed capital, peak capital, or
another basis.

### 7.4 Data coverage

Every wallet profile must show: - First indexed signature / observed
timestamp. - Latest indexed signature / timestamp. - Number of
signatures inspected. - Known missing ranges or provider limitations. -
Percentage / confidence of trade classification where measurable. -
Price-history coverage. - Whether token transfers with unknown basis
exist. - Whether PnL is complete, partial, or estimated.

Never show a precise-looking metric without disclosing meaningful
uncertainty.

------------------------------------------------------------------------

## 8. Copy Trading Simulation

### 8.1 Purpose

Estimate what a follower could realistically have achieved by observing
a wallet's trades and attempting to reproduce them.

Simulation must not use the original trader's entry price by default. It
must model when the follower could have detected and executed the trade.

### 8.2 Configurable follower profile

Initial profiles: - Conservative. - Standard. - Aggressive. - Custom.

Configurable inputs: - Starting paper balance. - Fixed order size or
percentage of portfolio. - Maximum position size. - Maximum concurrent
positions. - Maximum portfolio exposure. - Detection delay. - Execution
latency. - Slippage model. - Priority fee / tip assumptions. - Swap fee
assumptions. - Failed transaction probability / cost assumptions. -
Minimum liquidity. - Maximum price impact. - Maximum acceptable spread
where reliable data exists. - Entry rule. - Exit rule. - Partial
take-profit behavior. - Stop-loss / time-stop behavior. - Token risk
exclusions. - Maximum token concentration.

Defaults must be conservative and documented. Do not hardcode one fee or
slippage value for every pool.

### 8.3 Simulation mechanics

For each observed trader event: 1. Determine when the event became
observable to the product. 2. Apply configured detection delay. 3.
Determine whether sufficient liquidity existed at follower execution
time. 4. Estimate follower execution price from pool state / available
route quote and order size. 5. Apply price impact, slippage, fees,
priority fees, and execution failure assumptions. 6. Apply the selected
position sizing and exposure rules. 7. Track the resulting paper
position. 8. Define exit behavior explicitly; do not assume the follower
can exit at the wallet's exact sell price. 9. Record all assumptions and
market data references. 10. Mark the trade as filled, partially filled,
rejected, failed, or unresolved.

### 8.4 Solana-specific realism

-   Use pool state and transaction-level swap data where available.
-   Use quote / route data for prospective execution estimates where
    available.
-   Model AMM price impact based on trade size and pool liquidity.
-   Treat orderbook depth as applicable only for venues with an actual
    orderbook; do not fabricate an orderbook for AMM pools.
-   Include priority fees and tips when relevant.
-   Account for failed or dropped transactions where evidence or a
    configurable model supports it.
-   Consider sandwich / MEV exposure as a scenario or estimated cost,
    not a guaranteed deduction.
-   Detect liquidity removal, token sell restrictions, suspicious
    mint/freeze authority status, and other token risk signals when data
    is available.
-   Distinguish token price movement from executable liquidation value.
-   Do not assume a sell can execute merely because a chart shows a
    price.
-   Apply token decimals, pool reserves, route availability, and
    transaction size correctly.

### 8.5 Simulation outputs

For each wallet and execution profile: - Simulated net PnL. - Simulated
ROI. - Win rate. - Profit Factor. - Maximum drawdown. - Expectancy. -
Number of attempted / filled / failed / rejected trades. - Average
slippage and fees. - Average entry delay. - Position size and liquidity
utilization. - Return by delay setting. - Performance by token and
date. - Missed trades and reason. - Rejected trades and reason. - Equity
curve. - Open paper positions and mark-to-market value.

### 8.6 Rug-pull and token-risk handling

Do not simply add a generic "rug pull fee". Model observable events and
risk scenarios: - Liquidity removal or sharp liquidity reduction. -
Deployer / creator token distribution. - Holder concentration. - Mint
authority / freeze authority status where relevant. - Suspicious token
mechanics / transfer restrictions. - Sudden pool price dislocation. - No
viable sell route. - Extreme price impact. - Pool closure or migration.

If the simulator cannot sell a position under the simulated conditions,
it must record the position as unexitable / severely impaired, not
silently mark it at the last chart price.

Show risk flags and the evidence behind them. No single flag should be
treated as definitive proof of a rug pull.

### 8.7 Backtesting safeguards

-   Avoid look-ahead bias: only use information available at the
    simulated decision time.
-   Avoid survivorship bias: retain failed wallets, dead tokens, and
    delisted pools in historical datasets where available.
-   Use out-of-sample time windows.
-   Include delisted / rugged tokens where historical data is available.
-   Separate observed trader performance from follower performance.
-   Store the exact simulator version and parameters.
-   Do not silently re-run historical calls using future data.
-   Clearly mark simulations with incomplete historical pool-state data.

------------------------------------------------------------------------

## 9. Calls, Signals, and Call History

This is a core feature, not an optional log.

### 9.1 What is a call?

A call is a timestamped, auditable recommendation generated by the
platform, such as: - A tracked trader bought a token. - Multiple
independent tracked traders entered a token. - An insider-candidate
cluster accumulated a token. - A tracked wallet exited or distributed a
position. - A token met a defined watch / entry condition. - A risk
event invalidated an earlier call.

A call is not necessarily a buy recommendation. Calls may be: - Watch. -
Potential entry. - Entry eligible. - Avoid. - Exit / reduce. - Risk
alert. - Invalidated.

### 9.2 Required call record

Each call must store: - Unique call ID. - Token mint and token metadata
snapshot. - Wallet(s) / cluster(s) that triggered it. - Trigger type and
rule version. - Created timestamp. - First observable timestamp. -
Market snapshot at creation. - Reference price and source. - Liquidity
and pool snapshot. - Suggested entry range, if any. - Assumed order
size. - Expected slippage / fees. - Risk flags. - Invalidation
condition. - Exit logic / evaluation horizon. - Confidence and
supporting evidence. - Paper execution profile. - Status: active,
filled, partially filled, missed, rejected, closed, invalidated,
expired. - Final outcome and realized simulated PnL. - Simulator
version.

### 9.3 Call lifecycle

1.  **Detected** --- trigger observed.
2.  **Evaluated** --- risk and execution checks run.
3.  **Published** --- visible to user with assumptions.
4.  **Paper executed** --- simulated order filled or rejected.
5.  **Monitored** --- price, liquidity, and risk conditions updated.
6.  **Closed / invalidated / expired** --- terminal state.
7.  **Evaluated** --- final PnL and performance metrics recorded.

A call must never disappear after it becomes unprofitable. Do not
rewrite or delete losing calls from public performance history.

### 9.4 Call History page

Filters: - Date range. - Trigger source. - Wallet / cluster. - Token. -
Call type. - Status. - Paper profile. - Win / loss. - Risk category.

Columns: - Created time. - Token. - Triggering wallet / cluster. - Call
type. - Entry reference price. - Simulated fill price. - Current / exit
price. - Net PnL. - ROI. - Status. - Risk flags. - Details.

Summary metrics: - Total calls. - Filled calls. - Rejected / missed
calls. - Closed winners / losers. - Net paper PnL. - Win rate. - Profit
Factor. - Maximum drawdown. - Average return. - Performance by call
type. - Performance by wallet / cluster. - Performance by execution
delay. - Performance by time period.

### 9.5 Performance integrity

-   Calls are immutable after publication except for appended
    status/outcome events.
-   Corrections must be audit-logged.
-   Show all calls, including failed and losing calls.
-   Do not report open calls as wins.
-   Use net PnL after modeled costs.
-   Report paper results separately from real trading results.
-   Clearly identify modelled versus observed fills.
-   Show benchmark comparison where useful (e.g. buy-and-hold from the
    same observable timestamp), without cherry-picking.
-   Every dashboard performance summary must link to the underlying call
    records.

------------------------------------------------------------------------

## 10. Bubble Map and Relationship Intelligence

### 10.1 Node types

-   Wallet.
-   Wallet cluster.
-   Token.
-   DEX / launchpad / program / platform.
-   Deployer / creator entity where identified.
-   Funding source / destination.

### 10.2 Edge types

-   SOL funding transfer.
-   Token transfer.
-   Swap buy / sell.
-   Shared funding source.
-   Common destination.
-   Same-launch participation.
-   Repeated synchronized activity.
-   Liquidity interaction.
-   Program / platform interaction.

### 10.3 Visual encoding

-   Node size: configurable by volume, holdings, or activity.
-   Node color: archetype or entity type.
-   Border / halo: confidence or risk.
-   Edge thickness: value or interaction frequency.
-   Edge style: direct transfer versus inferred behavioral relationship.
-   Direction: transaction flow.
-   Time slider: relationship and transaction timeline.
-   Selected node: open side panel with metrics and evidence.

### 10.4 Required interactions

-   Zoom / pan.
-   Search within graph.
-   Expand selected node.
-   Collapse cluster.
-   1-hop / 2-hop / configurable depth.
-   Filter by edge type.
-   Filter by date.
-   Filter by minimum transfer / trade value.
-   Hide dust transfers.
-   Hide low-confidence inferred relationships.
-   Select multiple nodes.
-   Open wallet / token detail.
-   Export visible graph data (CSV/JSON subject to abuse controls).

### 10.5 Relationship evidence

Every inferred relationship must show: - Evidence type. - Transaction
signatures / timestamps where applicable. - Number of observations. -
Value transferred. - Recurrence. - Alternative explanations. -
Confidence band. - Whether it is a direct on-chain fact or an inference.

Never state that two wallets share an owner solely because they share a
funder, trade similarly, or participate in the same token.

------------------------------------------------------------------------

## 11. Alerts and Monitoring

Users can configure alerts for tracked wallets, clusters, and tokens.

Alert types: - Tracked wallet buys / sells. - Tracked wallet transfers
above threshold. - Tracked cluster accumulation. - New wallet funded by
a tracked wallet. - Insider-candidate cluster enters a new launch. -
Multiple independent tracked traders buy the same token. - Liquidity
drops sharply. - Deployer / major holder sells. - Token risk state
changes. - Call invalidated / stop condition met. - Paper position
becomes unexitable or materially impaired.

Alert delivery: - In-app notifications for MVP. - Email / Telegram can
be later integrations. - Deduplicate repeated alerts. - Include source
transaction, timestamp, and relevant evidence. - Allow per-wallet and
per-token thresholds.

------------------------------------------------------------------------

## 12. Technical Architecture

### 12.1 Recommended stack

Use a TypeScript-first stack suitable for OpenCode development and
Vercel deployment.

  -----------------------------------------------------------------------
  Layer                               Recommended technology
  ----------------------------------- -----------------------------------
  Frontend                            Next.js App Router + TypeScript

  UI                                  Tailwind CSS + shadcn/ui

  Charts                              Lightweight Charts or ECharts

  Bubble graph                        Sigma.js / Graphology or
                                      Cytoscape.js

  API                                 Next.js Route Handlers / server
                                      actions only where appropriate

  Database                            Managed PostgreSQL (Neon or
                                      Supabase)

  ORM / migrations                    Drizzle ORM

  Background jobs                     Inngest or Trigger.dev

  Cache / rate limits                 Upstash Redis

  Authentication                      Auth.js or managed auth provider

  Solana RPC / indexing               Helius (provider abstraction
                                      required)

  Market / token data                 Birdeye and direct DEX / pool
                                      sources as needed

  Error monitoring                    Sentry

  Product analytics                   Privacy-conscious event analytics

  Hosting                             Vercel

  Testing                             Vitest + Playwright
  -----------------------------------------------------------------------

Provider selection must be validated against current API capabilities,
pricing, historical retention, rate limits, and terms before
implementation. Keep providers behind adapters to avoid lock-in.

### 12.2 Vercel deployment architecture

Vercel is the web hosting and request-serving layer, not the place to
run an always-on transaction indexer.

Deploy: - Next.js frontend. - Authenticated API endpoints. - Lightweight
read APIs. - Webhook endpoints. - Admin / health endpoints.

Run durable/background processing through a managed job platform and
database-backed queues: - Historical wallet backfills. - Signature
ingestion. - Transaction parsing. - Price/pool snapshots. - Position
reconstruction. - Graph relationship jobs. - Score recalculation. - Call
monitoring and paper-trade evaluation. - Alert generation.

Use scheduled jobs / cron only for bounded work and orchestration. Do
not rely on long-running in-memory processes or serverless functions
staying alive.

### 12.3 High-level data flow

1.  User submits wallet address.
2.  API validates address and applies rate limits.
3.  Wallet record is upserted.
4.  Scan service checks indexed coverage.
5.  Missing signatures are queued for ingestion.
6.  Provider adapter fetches signatures and transaction details.
7.  Raw payloads are stored immutably or in durable object storage where
    appropriate.
8.  Normalizer converts transactions into canonical events.
9.  Price / pool resolver attaches timestamped market context.
10. Accounting engine reconstructs positions and PnL.
11. Graph engine updates direct relationships and candidate clusters.
12. Scoring engine calculates versioned scores and explanations.
13. API returns cached/partial data and job status.
14. Background workers continue until coverage is complete.
15. Monitoring jobs create calls and evaluate paper positions.

### 12.4 Provider abstraction

Create interfaces such as: - `SolanaRpcProvider` -
`TransactionHistoryProvider` - `TransactionParser` -
`TokenMetadataProvider` - `PriceHistoryProvider` - `PoolStateProvider` -
`SwapQuoteProvider` - `WalletLabelProvider`

Do not scatter provider-specific API calls throughout business logic.

Store provider source, retrieval timestamp, slot, signature, and data
provenance.

### 12.5 Reliability

-   Idempotent ingestion.
-   Retry with exponential backoff and jitter.
-   Provider rate-limit handling.
-   Dead-letter queue.
-   Job progress and resumability.
-   Per-wallet scan locks / deduplication.
-   Cache invalidation by data version.
-   Structured logs and tracing.
-   Monitoring for stale market data.
-   Reconciliation jobs for missed signatures.
-   Database indexes for wallet, mint, slot, signature, and timestamps.

------------------------------------------------------------------------

## 13. Data Model (Initial)

Use UUID primary keys for internal records. Store Solana public keys and
signatures as strings with appropriate validation and indexes. Store
token quantities and lamports as integer / numeric values, not
floating-point numbers. Store USD prices as sufficiently precise numeric
values.

Suggested core tables:

### Identity and user data

-   `users`
-   `user_preferences`
-   `user_wallet_watchlist`
-   `user_cluster_watchlist`
-   `user_token_watchlist`
-   `user_alert_rules`
-   `user_notifications`
-   `user_notes`

### Chain ingestion

-   `solana_wallets`
-   `solana_signatures`
-   `raw_transactions`
-   `transaction_events`
-   `token_mints`
-   `token_accounts`
-   `token_metadata_snapshots`
-   `programs`
-   `dex_pools`
-   `pool_state_snapshots`
-   `price_snapshots`

### Analytics

-   `wallet_scan_jobs`
-   `wallet_scan_telemetry`
-   `wallet_metrics_snapshots`
-   `wallet_positions`
-   `wallet_position_lots`
-   `wallet_score_snapshots`
-   `wallet_score_components`
-   `wallet_behavior_profiles`
-   `wallet_relationships`
-   `wallet_clusters`
-   `wallet_cluster_members`
-   `token_metrics_snapshots`
-   `token_risk_assessments`
-   `launch_participants`

### Copy simulation and calls

-   `simulation_profiles`
-   `paper_portfolios`
-   `paper_positions`
-   `paper_orders`
-   `paper_fills`
-   `paper_trade_events`
-   `calls`
-   `call_events`
-   `call_evidence`
-   `call_outcomes`
-   `simulation_runs`

### Operational

-   `background_jobs`
-   `provider_requests`
-   `data_coverage`
-   `score_formula_versions`
-   `audit_logs`

Important constraints: - Unique `(chain, signature, event_index)` for
canonical events where applicable. - Unique user + tracked entity
constraints to prevent duplicate watchlist entries. - Unique call IDs. -
Immutable raw transaction source records. - Append-only call event
history. - Store timestamps in UTC; display in user's local timezone. -
Store Solana slot and block time separately. - Use decimal-safe
arithmetic for token amounts and PnL.

------------------------------------------------------------------------

## 14. API Surface (Proposed)

All endpoints must validate inputs, enforce auth where required, apply
rate limits, and return typed responses.

### Wallets

-   `POST /api/wallets/scan` --- create or reuse a scan job.
-   `GET /api/wallets/:address` --- wallet overview.
-   `GET /api/wallets/:address/metrics` --- metrics and score snapshots.
-   `GET /api/wallets/:address/positions` --- reconstructed positions.
-   `GET /api/wallets/:address/events` --- normalized activity.
-   `GET /api/wallets/:address/graph` --- graph neighborhood.
-   `GET /api/wallets/:address/coverage` --- data coverage.

### Leaderboards

-   `GET /api/leaderboards/traders`
-   `GET /api/leaderboards/insiders`

### Tokens

-   `GET /api/tokens/insider-coins`
-   `GET /api/tokens/top-coins`
-   `GET /api/tokens/:mint`
-   `GET /api/tokens/:mint/holders`
-   `GET /api/tokens/:mint/participants`

### Tracking

-   `POST /api/watchlist/wallets`
-   `DELETE /api/watchlist/wallets/:address`
-   `POST /api/watchlist/clusters`
-   `POST /api/watchlist/tokens`
-   `GET /api/watchlist`

### Paper trading and calls

-   `GET /api/simulations/profiles`
-   `POST /api/simulations/profiles`
-   `POST /api/simulations/run`
-   `GET /api/paper-portfolios`
-   `GET /api/paper-portfolios/:id/performance`
-   `GET /api/calls`
-   `GET /api/calls/:id`
-   `GET /api/calls/performance`

### Monitoring

-   `GET /api/notifications`
-   `POST /api/alerts`
-   `PATCH /api/alerts/:id`
-   `DELETE /api/alerts/:id`

Use cursor pagination for large histories. Do not return unbounded
transaction lists.

------------------------------------------------------------------------

## 15. UI / UX Requirements

### Visual direction

Build a serious, premium trading intelligence terminal: - Dark-first
interface. - High information density without clutter. - Strong
typography and clear hierarchy. - Neutral base surfaces. - Restrained
semantic colors for risk, success, and warnings. - Avoid generic
neon-purple Web3 styling. - Avoid decorative gradients, excessive cards,
and meaningless charts. - Prioritize tables, timelines, graph
exploration, and explainable evidence.

Suggested initial palette: - Background: `#08090A` - Surface:
`#111214` - Elevated surface: `#1A1B1E` - Primary text: `#FFF3EB` -
Secondary text: muted neutral - Positive: `#CBFF8C` - Information:
`#C0E8F9` - Warning: `#FFD166` - Negative: `#FF6B6B`

Use accessible contrast and do not rely on color alone to communicate
state.

### UX rules

-   Every score has an explanation.
-   Every classification has supporting evidence.
-   Every chart has a defined time range and metric.
-   Every PnL value states realized/unrealized and cost treatment.
-   Every call has a timestamp and status.
-   Every data view shows freshness and coverage.
-   Every tracked entity has a visible tracked state.
-   Loading states should show ingestion progress, not an indefinite
    spinner.
-   Empty states explain how to get started.
-   Errors explain whether retrying is safe.
-   Tables support sorting and filtering.
-   Mobile layout is usable, but graph-heavy investigation can be
    desktop-optimized.

### Wallet scan states

-   Validating address.
-   Wallet found / entity type resolved.
-   Checking indexed coverage.
-   Loading existing analytics.
-   Backfilling missing history.
-   Reconstructing positions.
-   Calculating scores.
-   Ready / partial coverage / failed.

Show partial results as partial, not complete.

------------------------------------------------------------------------

## 16. Security, Privacy, and Abuse Prevention

-   Never request or store seed phrases or private keys.
-   Never sign or broadcast transactions in MVP.
-   Keep provider API keys server-side.
-   Use environment variables and secret management.
-   Enforce authentication for personal watchlists and portfolios.
-   Apply per-user and per-IP rate limits.
-   Validate all addresses and query parameters.
-   Protect webhook endpoints with signature verification.
-   Prevent SSRF and arbitrary URL fetching.
-   Use least-privilege database credentials.
-   Audit admin actions.
-   Avoid exposing user scan history.
-   Avoid leaking provider credentials in logs or client bundles.
-   Add database backups and restore procedures.
-   Provide data deletion and account deletion workflows.
-   Document that scores and simulations are analytical estimates, not
    financial guarantees.

------------------------------------------------------------------------

## 17. Testing and Validation

### 17.1 Unit tests

-   Base58 address validation.
-   Transaction event classification.
-   Token decimal conversion.
-   Wrapped SOL handling.
-   Fee accounting.
-   Transfer versus swap classification.
-   FIFO lot matching.
-   Partial sells.
-   Unknown cost basis.
-   Realized and unrealized PnL.
-   Win rate / PF / expectancy / drawdown.
-   Score component calculations.
-   Copy simulation cost calculations.
-   Call lifecycle transitions.

### 17.2 Integration tests

-   Provider pagination and rate limits.
-   Duplicate signature ingestion.
-   Historical wallet backfill.
-   Transaction parsing with inner instructions.
-   Position reconstruction from real wallet fixtures.
-   Pool / price data association.
-   Watchlist persistence.
-   Call creation and monitoring.
-   Background job retry and resume.

### 17.3 End-to-end tests

-   Scan wallet and see overview.
-   Open position history.
-   Explore bubble map.
-   Track wallet from explorer.
-   Track wallet from leaderboard.
-   See wallet in watchlist.
-   View Insider Coins and Top Coins.
-   Create paper profile.
-   Run paper simulation.
-   View call in Call History.
-   Verify a losing call remains visible.
-   Verify user-specific data is private.

### 17.4 Golden wallet test set

Create a version-controlled test fixture set with diverse wallet
behaviors: - Consistent profitable trader. - High win rate but negative
net PnL. - Large unrealized bag. - Wallet receiving tokens by
transfer. - Wallet with many dust trades. - Sniper / arbitrage wallet. -
Bot-like repeated activity. - Wallet with missing historical data. -
Wallet with partial sells. - Wallet with airdrops. - Wallet with
liquidity operations. - Wallet connected to multiple funding wallets. -
Wallet with losses / rugged tokens.

Expected outputs should be manually reviewed and versioned. Do not tune
the engine only on successful wallets.

------------------------------------------------------------------------

## 18. MVP Scope and Delivery Priorities

### P0 --- Required for a credible first release

1.  Solana address validation and wallet scan.
2.  Historical transaction ingestion with pagination.
3.  Canonical event normalization.
4.  Position reconstruction and documented accounting.
5.  Realized / unrealized PnL and core metrics.
6.  Data coverage and confidence.
7.  Wallet profile and activity table.
8.  Copy Trading score with component explanations.
9.  Best Trader leaderboard.
10. Best Insider candidate leaderboard with cautious evidence-based
    language.
11. Track wallet functionality.
12. Shared scan index and anonymous scan telemetry.
13. Insider Coins and Top Coins lists.
14. Basic bubble map with direct relationships.
15. Paper trading with configurable delay, fees, slippage, order size,
    liquidity constraints, and exit rules.
16. Immutable call history and outcome tracking.
17. Vercel deployment, auth, database, background job infrastructure.
18. Core tests and operational monitoring.

### P1 --- After P0 data quality is validated

-   Multi-hop graph exploration and cluster detection.
-   Wallet rotation candidate detection.
-   Advanced bot behavior models.
-   Real-time wallet / cluster monitoring.
-   More detailed token risk assessment.
-   Historical replay.
-   Advanced pool state and route execution simulation.
-   Cluster-adjusted leaderboards.
-   Custom score filters.
-   Email / Telegram alerts.
-   CSV exports.

### P2 --- Later

-   Live copy trading (only after separate security, legal, and
    execution design).
-   Additional chains.
-   Collaborative watchlists.
-   Strategy marketplace.
-   Advanced ML models calibrated on out-of-sample data.

### MVP release gates

Do not call the MVP complete merely because pages render.

Release only when: - A known test wallet can be reconstructed with
explainable accounting. - Transfers and airdrops are not falsely counted
as buys or profits. - Partial sells and open positions are handled. -
Coverage gaps are visible. - Scores can be traced to stored component
values. - Tracking persists across sessions. - User scan activity does
not expose user identity. - Paper trades include execution costs and
liquidity constraints. - Every generated call remains in history and
receives an outcome state. - Losing, rejected, missed, and unexitable
calls are retained. - Call performance can be recalculated from
immutable event records. - Background jobs survive retries and do not
duplicate data.

------------------------------------------------------------------------

## 19. Product Analytics and Success Metrics

Measure product quality, not only user engagement.

### Data quality

-   Wallet scan completion rate.
-   Percentage of transactions successfully normalized.
-   Position reconstruction coverage.
-   Unknown-basis rate.
-   Price / pool snapshot coverage.
-   Duplicate event rate.
-   Data freshness.

### Product usage

-   Wallet scans per active user.
-   Percentage of scanned wallets subsequently tracked.
-   Leaderboard-to-track conversion.
-   Token detail visits.
-   Watchlist retention.
-   Alert engagement.

### Intelligence quality

-   Percentage of leaderboard wallets meeting minimum sample size.
-   Copy simulation coverage.
-   Performance stability across time windows.
-   Difference between original wallet PnL and follower simulated PnL.
-   False-positive rate in candidate cluster alerts (measured through
    reviewed samples).
-   Percentage of scores with complete evidence.

### Call performance

-   Number of calls by type.
-   Fill / rejection / missed rate.
-   Net paper PnL after costs.
-   Win rate and Profit Factor.
-   Maximum drawdown.
-   Results by delay and order size.
-   Results by wallet / cluster.
-   Results by token and market regime.
-   Benchmark-relative performance.
-   Percentage of calls with incomplete outcome data.

Do not optimize the product for a high call win rate by suppressing weak
signals or deleting failed calls. Keep a complete, auditable record.

------------------------------------------------------------------------

## 20. Open Decisions and Explicit Assumptions

The implementation agent must document these decisions before
hard-coding them:

1.  **Data providers:** Confirm current Helius and Birdeye plan
    capabilities, historical coverage, pricing, rate limits, and terms.
2.  **Historical scope:** Define the maximum default backfill window and
    a user-triggered deeper scan policy.
3.  **Price source hierarchy:** Define how historical execution prices
    are selected and how conflicting sources are resolved.
4.  **Fee model:** Separate network fees, priority fees, tips, DEX fees,
    and estimated slippage.
5.  **Follower profile defaults:** Choose conservative defaults and
    expose them to users.
6.  **Minimum sample sizes:** Establish provisional thresholds and
    validate them using the golden wallet test set.
7.  **Insider criteria:** Define transparent qualifying evidence and
    avoid claims of actual insider status.
8.  **Leaderboard weighting:** Version and validate weights; never
    silently change historical ranks.
9.  **Shared scan retention:** Define retention and cost controls for
    raw payloads and derived data.
10. **Authentication:** Select the provider and define anonymous scan
    limits.
11. **Background processing:** Choose Inngest or Trigger.dev after
    checking operational cost and integration constraints.
12. **Database hosting:** Choose Neon or Supabase after checking
    connection pooling, branching, backups, and pricing.

Where a decision is not yet resolved, implement an
interface/configuration boundary and record the assumption. Do not
invent provider API endpoints or capabilities.

------------------------------------------------------------------------

## 21. OpenCode Implementation Instructions

### 21.1 Working rules

-   Read this PRD fully before coding.
-   Inspect the existing repository before proposing changes.
-   Do not overwrite existing project architecture without explaining
    why.
-   Produce an implementation plan and phased task checklist first.
-   Identify unknown provider capabilities and verify them from official
    documentation.
-   Do not fabricate data, wallet labels, transaction results, scores,
    or demo performance.
-   Any demo data must be clearly marked as synthetic.
-   Keep business logic out of UI components.
-   Use strict TypeScript.
-   Use schema validation for API inputs and provider payloads.
-   Use migrations for all database changes.
-   Add tests with each accounting or simulation feature.
-   Keep provider adapters replaceable.
-   Use background jobs for long-running ingestion.
-   Make ingestion idempotent and resumable.
-   Do not add live trading or private-key functionality to the MVP.
-   Do not describe inferred wallet relationships as confirmed
    ownership.
-   Do not use LLM output to calculate PnL, risk metrics, or scores.

### 21.2 Required repository documentation

Create and maintain: - `PRD.md` --- this product specification. -
`ARCHITECTURE.md` --- architecture and data flow. -
`IMPLEMENTATION_PLAN.md` --- milestones and task breakdown. -
`DATA_DICTIONARY.md` --- canonical event and metric definitions. -
`SCORING_METHODOLOGY.md` --- formula versions, weights, and evidence. -
`SIMULATION_METHODOLOGY.md` --- execution assumptions and limitations. -
`PROVIDER_MATRIX.md` --- providers, endpoints, cost, limits, coverage,
and fallback. - `SECURITY.md` --- secrets, auth, privacy, and threat
model. - `TESTING.md` --- test strategy and golden wallet fixtures. -
`CHANGELOG.md` --- material product and methodology changes.

### 21.3 Suggested implementation sequence

**Milestone 0 --- Repository and architecture** - Inspect repository. -
Confirm stack and Vercel compatibility. - Select providers and
database. - Create architecture and implementation documents. - Define
canonical data types.

**Milestone 1 --- Ingestion and normalization** - Solana address
validation. - Signature discovery. - Transaction retrieval. - Event
parsing. - Idempotent persistence. - Scan job status and coverage.

**Milestone 2 --- Accounting engine** - Swap classification. - Position
lots. - Transfers / airdrops / liquidity events. - PnL and fees. -
Metrics and golden tests.

**Milestone 3 --- Wallet UI and tracking** - Wallet overview. -
Performance charts. - Activity and position tables. - Track / untrack. -
Shared wallet index.

**Milestone 4 --- Scores and leaderboards** - Score components. -
Explainability. - Best Traders. - Best Insider candidates. - Insider
Coins. - Top Coins.

**Milestone 5 --- Graph intelligence** - Direct wallet relationships. -
Bubble map. - Evidence panels. - Graph filters and expansion.

**Milestone 6 --- Paper trading and calls** - Execution profiles. -
Delay and liquidity-aware fills. - Fees and slippage. - Paper
portfolios. - Call lifecycle. - Call History and performance reporting.

**Milestone 7 --- Monitoring and release hardening** - Background
monitoring. - Alerts. - Security review. - Load and failure tests. -
Vercel production deployment. - Operational dashboards.

### 21.4 Definition of done for every milestone

A milestone is complete only when: - Its acceptance criteria are met. -
Tests pass. - Data assumptions are documented. - Error and loading
states exist. - Logs and observability are present. - No mock values are
presented as real data. - The implementation is compatible with the
documented architecture. - The relevant documentation is updated.

------------------------------------------------------------------------

## 22. Final Product Standard

This application should be a research and decision-support tool, not a
hype-driven signal dashboard.

The product succeeds when a user can: 1. Paste a wallet address. 2.
Understand what the wallet actually did. 3. See whether its profits are
real and repeatable. 4. Understand its connections and early-launch
behavior. 5. See why the platform considers it worth tracking or not. 6.
Simulate following it under realistic market conditions. 7. Review every
recommendation the platform has ever made. 8. Verify whether those
recommendations made or lost money.

**The core differentiator is measurable, explainable copyability --- not
another wallet leaderboard with impressive-looking win rates.**
