# Changelog

All notable changes to Alpha Hunter are documented in this file. Versions follow semantic
versioning at the project level; methodology changes carry their own explicit version ids
(`accounting@x.y.z`, `copy-sim@x.y.z`, `scores@x.y.z`, `calls@x.y.z`, `call-eval@x.y.z`,
`graph@x.y.z`) recorded in persisted snapshots and call rows.

## 0.1.0 - 2026-12-19

Initial MVP built from `PRD.md`: Solana wallet intelligence and paper copy-trading analytics with
Next.js App Router, TypeScript, Drizzle/Postgres/PGlite, a dark terminal UI, provider adapters,
immutable call history, background jobs, tests and documentation.

### Added

- **Platform and persistence**
  - Next.js 16.5.3 App Router, React 19.3.1, strict TypeScript 5.9.3, Tailwind CSS 4.3.5, Zod 4.
  - Drizzle ORM 0.45.4 schema with 34 tables across operations, identity/watchlists,
    ingestion, analytics/scores/graph, simulations/paper portfolios, token discovery and calls;
    migration `drizzle/0000_easy_jetstream.sql`; embedded PGlite local driver (`.pgdata`) and
    `pg` driver via `DATABASE_URL` for Postgres 15+.
  - `.env.example`, `vercel.json` cron (`* * * * *` -> `/api/jobs/run`), Next config with
    `serverExternalPackages` for PGlite/pg and migration tracing for serverless bundles.

- **Providers (`ProviderSet` boundary)**
  - Registry with explicit fallback and labelling: synthetic by default; live only when
    `DATA_SOURCE=live` and both `HELIUS_API_KEY` + `BIRDEYE_API_KEY` are set; missing-key reasons
    surfaced in every payload/UI.
  - Synthetic fixture world (21 wallets, 14 tokens, ~988 canonical events, deterministic
    boot-anchored price/liquidity curves, rug token DELTA, partial-coverage `gap` wallet, shared
    funders, airdrops, unknown-basis inventory, snipers, bots, dust traders, early-launch
    clusters).
  - Conservative live adapters (mock-tested only): Helius Enhanced Transactions history
    (5 x 100 page cap, `before` cursor, coverage 0.9/0.6, truncation notes) and canonical parser
    (`helius-enhanced-parser@1.0.0`); Birdeye historical candles + token overview with current
    liquidity; `NullSwapQuoteProvider`.

- **Accounting engine (`accounting@1.0.0`)**
  - Unified FIFO lot ledger per wallet/token in exact micro-USD bigint arithmetic.
  - Buys add cost basis incl. buy fees; sells realize PnL only on known-basis quantity; transfer-in,
    airdrops and mints create unknown-basis lots; transfer-outs consume lots without PnL;
    oversold/unknown-basis proceeds quarantined as `uncertainRealizedMicro`; liquidity add/remove
    excluded and flagged.
  - Realized/unrealized/total PnL, fees, capital deployed/peak, win rate and profit-factor notes,
    payoff/expectancy/median stats, MFE/MAE/capture, holding times, streaks, concentration
    (shares + HHI), equity curve, PnL buckets by token/DEX/day.
  - Coverage/confidence model (`coveragePct`, `pnlCompleteness`, missing ranges, truncation),
    behaviour profile (archetype + tags, cadence, CVs, burst ratio, sub-60s holds, priority fees)
    and launch qualifications with `up_big/up/flat/down/rug/unknown` outcomes.

- **Graph intelligence (`graph@1.0.0`)**
  - Direct edges: SOL funding (0.01 SOL dust threshold) and token transfers.
  - Inferred edges: shared funder (high/medium confidence), same-launch co-entry, synchronized
    activity within 600 s, common destination (low); each with observations, value, signatures,
    confidence and alternative explanations.
  - Union-find clusters over medium/high shared-funder edges; network summaries; "possible cluster
    membership, not proof of coordination" language.

- **Simulation engine (`copy-sim@1.0.0`) and call evaluation (`call-eval@1.0.0`)**
  - `PROFILE_DEFAULTS` + clamping, deterministic `hashParams`, seeded failure RNG.
  - Detection delay + execution latency, fixed/percent sizing, position/exposure/concurrency
    limits, liquidity floor, liquidity cap partial fills, price-impact limit, simulated transaction
    failure that still consumes fees, slippage + DEX fee + priority/base fee model, constant-product
    impact approximation.
  - Trader-sell mirroring, stop-loss before take-profit ordering with extra stop slippage,
    take-profit, time stop, evaluation horizon, exit-liquidity limit and `unexitable` positions
    carried at zero value, mark-to-market open positions, equity curve/drawdown, delay sweep
    (`[0, 3, 5, 10, 30]` s), per-token/per-day returns.
  - Built-in profiles `conservative`, `standard`, `aggressive`; private custom profiles per
    anonymous identity.
  - Call evaluation with profile snapshot at creation, checkpoints up to ~96 across horizon,
    150 bps extra stop slippage, missing price / low liquidity -> `unexitable_no_liquidity` at zero
    value, informational calls closed immediately with buy-and-hold benchmark and zero PnL.

- **Scoring engine (`scores@1.0.0`)**
  - Eight explainable 0-100 scores: Copy Trading, Trading Skill, Risk Management, Execution
    Quality, Early-Launch Pattern, Network Influence, Bot/Automation (heuristic), Data Confidence.
  - Components with weights/contributions persisted (`wallet_score_components`), 22 ordered Copy
    Trading caps, shrinkage constants, confidence rules, recommendation bands
    (85/70/50/30/0), positives/negatives/what-would-change explanations, formula version registry
    (`score_formula_versions`).

- **Calls and paper trading**
  - Call rules: `tracked_trader_entry`, `independent_traders_entry` (>= 2 clusters in 24 h outside
    launch hour, one call per token/window, max 4 active wallets), `insider_candidate_early_entry`
    (watch, plus cluster variant), `insider_candidate_distribution` (avoid), `tracked_trader_exit`
    (exit_reduce), `liquidity_collapse` (risk_alert).
  - Immutable call history: deterministic dedupe keys, insert-only rows, append-only
    `call_events`, evidence rows, outcome upserts; losing calls retained.
  - Forward-only paper portfolios; explicit `backfillHistory: true` produces `hindsight_replay`;
    strict identity ownership.

- **Services and jobs**
  - Wallet scan pipeline with step/progress reporting, freshness TTL (15 min live, synthetic
    always fresh), shared-index reuse, `force`, entity resolution, partial results for unknown
    addresses, anonymous scan telemetry and daily stats.
  - Database-backed job queue (`wallet_scan`, `rebuild_graph`, `refresh_tokens`, `generate_calls`,
    `refresh_notifications`, `refresh_wallet`, `full_refresh`): dedupe keys, stale-lease recovery
    after 10 minutes, exponential backoff (30 s base, 15 min cap), max attempts (default 4),
    dead-letter status, non-retryable fast-fail; `/api/jobs/run` protected by `CRON_SECRET`.
  - Leaderboards: Best Traders (separate copyability and historical-skill ranks, default >= 5
    closed trades, filters/sorts), Best Insider Candidates (cautious behavioural label).
  - Token discovery: Insider Coins and Top Coins snapshots with raw candidate wallet count,
    independent cluster count, `sameClusterOnly`, risk flags, methodology and limitations.
  - Watchlists (wallets/clusters/tokens, forward-only `startedAt`), alert rules (6 types) and
    deduped forward-only notifications.

- **API (37 route handlers)**
  - Uniform `{ ok, data, meta }` / `{ ok, error, meta }` envelope, Zod validation, error taxonomy,
    per-IP in-memory rate buckets (`api`, `scan`, `write`, `simulation`), anonymous `ah_device`
    cookie identity (`src/proxy.ts` + API guard), data-source metadata in every response.
  - Routes for wallets (scan/detail/metrics/events/positions/coverage/graph), leaderboards,
    search, tokens (insider/top/detail/holders/participants), watchlists, alerts, notifications,
    simulations (run/profiles), paper portfolios, calls (list/detail/performance), jobs (+run),
    and `/api/me` (GET/PUT/DELETE personal data).

- **UI (dark terminal theme, palette `#08090A` etc.)**
  - Pages: Dashboard, Wallet Explorer + wallet detail with 8 tabs (Overview, Performance,
    Positions & Trades, Tokens, Bubble Map, Relationships, Activity, Calls), Best Traders, Best
    Insiders, Insider Coins, Top Coins, Paper Trading, Call History + call detail, Watchlist,
    Settings, Token detail.
  - Hand-built SVG bubble map with zoom/pan/reset, 1-hop/2-hop expansion and edge evidence;
    data-source badges/banners; synthetic labelling; score explanation overlays; data quality &
    freshness panel; scan form with step progress; global search; notifications menu.

- **Tests and docs**
  - Vitest: 11 files, 146 tests (accounting, address, API schemas, calls, decimal, graph,
    providers incl. mocked Helius/Birdeye, scoring, simulation, synthetic fixture, integration on
    temporary PGlite).
  - Playwright: 6 e2e specs covering scan -> overview -> positions -> bubble map -> track,
    leaderboard track, Insider/Top Coins raw vs independent counts, custom paper profile +
    simulation, losing call history remains visible, cross-identity privacy.
  - Documentation: `README.md`, `ARCHITECTURE.md`, `IMPLEMENTATION_PLAN.md` (with PRD section 20
    open-decisions register), `DATA_DICTIONARY.md`, `SCORING_METHODOLOGY.md`,
    `SIMULATION_METHODOLOGY.md`, `PROVIDER_MATRIX.md`, `SECURITY.md`, `TESTING.md`, `CHANGELOG.md`.

### Known limitations at 0.1.0

- Live provider adapters are implemented against public API documentation but unvalidated against
  real keys; live liquidity uses current Birdeye overview values for historical points.
- Anonymous device-cookie identity only; no accounts, recovery or cross-device sync; rate limits
  are per-process in memory.
- PGlite is local-development only; production requires `DATABASE_URL` (managed Postgres).
- Background work relies on the Vercel Cron hit to `/api/jobs/run`; no separate worker or
  Inngest/Trigger.dev integration.
- `provider_requests` and `audit_logs` tables exist but are not yet populated.
- No retention/pruning job for raw payloads or snapshots.
