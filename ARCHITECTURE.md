# Architecture

## 1. Stack and runtime

| Layer | Choice |
| --- | --- |
| Framework | Next.js 16.5.3 App Router, React 19.3.1, strict TypeScript 5.9.3 |
| Styling | Tailwind CSS 4.3.5 (dark terminal palette: bg `#08090A`, surface `#111214`, elevated `#1A1B1E`, text `#FFF3EB`, positive `#CBFF8C`, info `#C0E8F9`, warning `#FFD166`, negative `#FF6B6B`) |
| Validation | Zod 4 at API boundaries |
| Database | Drizzle ORM 0.45.4; embedded PGlite (`@electric-sql/pglite`) locally, `pg` + managed Postgres in production; SQL migrations in `drizzle/` |
| Providers | Pluggable `ProviderSet`: synthetic fixture (default) or Helius + Birdeye (live, opt-in) |
| Jobs | Postgres-backed queue (`background_jobs`) drained by `GET/POST /api/jobs/run`; `vercel.json` cron every minute |
| Tests | Vitest 5.1.2 (unit + service integration), Playwright 1.66.1 (6 browser e2e specs) |
| Icons | lucide-react; `clsx` + `tailwind-merge` |

Business logic lives in `src/lib/**` and `src/lib/services/**`. React pages and components render
data and invoke API routes; they do not compute PnL, scores, call rules or simulation results.

## 2. Directory map

```
src/
  app/
    page.tsx                    Dashboard (scan form, index summary, recent scans)
    wallets/                    Explorer + wallet detail (8 tabs via ?tab=)
    traders/ insiders/          Leaderboards
    insider-coins/ top-coins/   Token discovery lists
    tokens/[mint]/              Token detail
    paper/                      Paper portfolios, wallet copy simulation, execution profiles
    calls/ calls/[id]/          Immutable call history + call detail
    watchlist/ settings/        Tracking/alerts/notifications and privacy/data-source status
    api/                        37 route handlers (see section 8)
  components/                   Client islands + shared UI (ui.tsx, scan-form, track-button,
                                bubble-map, charts, paper-manager, watchlist-actions, ...)
  lib/
    db/                         Drizzle schema + driver selector (PGlite or pg) + migrations
    domain/types.ts             Canonical domain types shared by services and UI
    math/                       decimal (micro-USD/E12 helpers), stats, seeded PRNG
    solana/address.ts           Base58/Solana address validation, known non-wallet entities
    accounting/engine.ts        FIFO position accounting, coverage, behavior, launches
    simulation/engine.ts        Follower copy simulator, profiles, delay sweep
    scoring/                    formula.ts (versioned config) + engine.ts (8 scores)
    calls/engine.ts             Call rules, lifecycle, paper call evaluation
    graph/build.ts              Relationship edges + shared-funder clustering
    providers/                  Provider interfaces, registry, live.ts, synthetic/*
    api/                        guard.ts (envelope, errors, rate limits), schemas.ts
  proxy.ts                      Mints httpOnly ah_device cookie for page requests
  scripts/ (repo root)          e2e-server.mjs, migrate.ts
drizzle/                        Generated SQL migration + meta
e2e/                            Playwright specs
tests/                          Vitest suites
```

## 3. Persistence

`src/lib/db/index.ts` exports `getDb()`, `closeDb()` and `schema`.

- If `DATABASE_URL` is set, a `pg` Pool is created and `drizzle-orm/node-postgres` is used.
- Otherwise PGlite is opened from `PGDATA_DIR` (default `./.pgdata`) and wrapped with
  `drizzle-orm/pglite`. On first connection the app runs migrations from `./drizzle` (tracked by
  Drizzle's migration table).
- Both drivers are listed in `next.config.ts` `serverExternalPackages`; the build includes
  `./drizzle/**/*` via `outputFileTracingIncludes` so migrations ship with serverless bundles.
- Migration workflow: edit `src/lib/db/schema.ts`, run `npm run db:generate`, commit the generated
  `drizzle/*.sql`, and either let startup apply it or run `npm run db:migrate`.
- PGlite allows only one process per data directory. Local dev uses `.pgdata`; tests use temporary
  dirs; Playwright starts its own dev server on `.pgdata-e2e` (wiped each run).

All schema tables are documented in [DATA_DICTIONARY.md](DATA_DICTIONARY.md).

## 4. Request lifecycle and API conventions

Every route handler is wrapped by `defineRoute(handler, options)` in `src/lib/api/guard.ts`:

1. **Rate limit** - per-IP sliding 60-second window in an in-memory map, bucketed as `scan`
   (`RATE_LIMIT_SCAN_PER_MIN`), `api` (`RATE_LIMIT_API_PER_MIN`), `write`
   (`max(api, 60)`), or `simulation` (`max(10, floor(api/2))`). `skipRateLimit` bypasses for tests
   or cron.
2. **Bootstrap** - `ensureAppReady()` runs once per process: seeds formula/profiles, seeds the
   synthetic fixture if needed, rebuilds graph, analytics, calls, token discovery and notifications.
   Cached on `globalThis` keyed to the database epoch.
3. **Identity** - unless `skipUser`, a request user is resolved from the `ah_device` cookie; a
   missing/invalid cookie gets a freshly minted UUID and `Set-Cookie` on the response.
4. **Validation** - `parseJsonBody` / `parseQuery` use Zod schemas. `ZodError` becomes a 400
   `validation_error`; `ApiError`/`WatchlistError`/`PaperError` map to their status; unknown errors
   are logged with context and returned as 500 `internal_error` without leaking internals.
5. **Envelope** - success responses always include `{ ok: true, data, meta }`; errors always include
   `{ ok: false, error: { code, message, details? }, meta }`. `meta` carries `dataSource`,
   `dataSourceLabel`, `disclaimer`, `generatedAt` (and `requestId`).

Identity is an httpOnly, sameSite=lax, path=/ cookie set by `src/proxy.ts` for page requests and by
the API guard for API requests. The proxy can only attach the new cookie to the outgoing response;
the server render for that same page request does not see it yet. That is why first-time visits
to identity pages show "Anonymous browser identity is initialising" until a reload or API call.

## 5. Providers and data flow

`getProviderSet()` resolves the active `ProviderSet` (`history`, `parser`, `market`, `quote`) from
`DATA_SOURCE` plus key presence. If `live` is requested without both keys, the registry falls back
to synthetic and states the reason in `getDataSourceStatus()`; every API response meta and page
banner reflects the actual mode.

- `TransactionHistoryProvider.fetchWalletHistory(address, { maxSignatures })` returns raw
  transactions and a `CoverageBase` (`signatureCoverage`, truncation flag, missing ranges, notes).
- `TransactionParser.parse(rawTx, wallet)` turns provider payloads into wallet-scoped canonical
  events (`NormalizedEvent[]`).
- `MarketDataProvider.createLookup(mints, fromTs, toTs)` returns a `MarketLookup` with
  `priceAt(mint, ts)` (at or immediately before `ts`, never forward-looking), `latest(mint)` and
  `series(mint, from, to)`.
- `SwapQuoteProvider.getQuote()` returns null in live mode (no quote integration in MVP).

All three live classes are conservative: unclassifiable transactions are stored as `unknown` and
reduce coverage instead of being guessed. Details and limits are in
[PROVIDER_MATRIX.md](PROVIDER_MATRIX.md).

## 6. Wallet scan pipeline (`src/lib/services/scan.ts`)

`POST /api/wallets/scan` accepts `{ address, force? }` (Zod validated). The handler runs
`scanWallet`, records a `wallet_scan_jobs` row with step-by-step progress, and writes anonymous
telemetry (`wallet_scan_telemetry`, `wallet_scan_daily_stats`) with no user identifier.

Steps:

1. **validating** - base58/Solana address check. Invalid addresses return 400.
2. **resolving_entity** - known non-wallet addresses (system programs, common DEX/router accounts
   modelled in `src/lib/solana/address.ts`) resolve as entities; no trading analytics are computed.
3. **checking_coverage** - look up the shared wallet index, latest analytics snapshot and latest
   `standard` score snapshot. Synthetic data is always fresh; live data is fresh for 15 minutes
   (`FRESHNESS_TTL_LIVE_SECONDS = 900`). If fresh and not forced, existing analytics are reused with
   no provider calls (`reused: true`).
4. **backfilling** - `ingestWalletHistory(db, address, { maxSignatures })`: fetch provider history,
   parse events, upsert raw transactions by `(chain, signature)`, wallet signature rows, canonical
   events by `(chain, signature, eventIndex, wallet)`, wallet metadata, token mints and
   `data_coverage`. Inserts are idempotent (`ON CONFLICT DO NOTHING` / upsert). Re-running a scan
   never duplicates events.
5. **rebuilding_graph** - when indexed events changed (or first ingest), rebuild relationship edges,
   clusters and network summaries for all indexed wallets (`rebuildGraphAndClusters`).
6. **reconstructing_positions** - recompute analytics + scores for the wallet (or all wallets when
   graph changed, since network scores depend on the graph), persisting snapshots.
7. **calculating_scores** - follower simulation(s) for the default `standard` profile, delay sweep,
   eight score results with components and caps.
8. **refreshing_calls** - regenerate deterministic call drafts and re-evaluate open calls;
   recompute insider-coins/top-coins snapshots. Finally enqueue a deduped `refresh_notifications`
   job.

Scan results are `complete`, `partial` (e.g., unknown address with no indexed history - no data is
fabricated) or `failed`, with every step's status/detail and freshness metadata. Scanning the same
synthetic wallet again returns `complete` + `reused: true`.

## 7. Analytics, scoring, calls and jobs

- **Accounting** (`src/lib/accounting/engine.ts`, `ACCOUNTING_VERSION = accounting@1.0.0`): single
  FIFO ledger per token per wallet. Buys add lots at cost (SOL spent converted with SOL price, or
  event price, plus buy fee); sells consume FIFO and realize PnL only for known-basis quantity.
  Transfers in, airdrops and mints create lots with unknown cost basis (null). Transfer-outs consume
  lots without PnL. Oversold/unknown-basis proceeds are quarantined in `uncertainRealizedMicro`.
  Liquidity operations are excluded and flagged. Outputs: positions, closed trades, equity curve,
  PnL buckets (token/DEX/day), coverage, behaviour profile, launch qualifications.
- **Simulation** (`src/lib/simulation/engine.ts`, `SIMULATOR_VERSION = copy-sim@1.0.0`): see
  [SIMULATION_METHODOLOGY.md](SIMULATION_METHODOLOGY.md).
- **Scoring** (`src/lib/scoring/formula.ts` + `engine.ts`, `SCORE_FORMULA_ID = scores@1.0.0`): eight
  explainable 0-100 scores with components, caps and confidence; see
  [SCORING_METHODOLOGY.md](SCORING_METHODOLOGY.md).
- **Graph** (`src/lib/graph/build.ts`, `GRAPH_VERSION = graph@1.0.0`): direct evidence edges (SOL
  funding, token transfers, dust ignored under 0.01 SOL) and inferred edges (shared funder,
  same-launch co-entry, synchronized activity within 10 minutes, common destination). Shared-funder
  edges at medium/high confidence union wallets into clusters via union-find. Every edge carries
  basis, confidence, observations/recurrence, signatures and alternative explanations. Cluster
  membership is possible common funding, never confirmed ownership.
- **Calls** (`src/lib/calls/engine.ts` + `services/calls.ts`, `CALL_RULE_VERSION = calls@1.0.0`,
  `CALL_ENGINE_VERSION = call-eval@1.0.0`): deterministic rules generate drafts keyed by a stable
  `dedupeKey`; inserts use `ON CONFLICT DO NOTHING` so historical calls are immutable. Lifecycle
  rows in `call_events` are append-only (`seq`), and `call_outcomes` stores the latest evaluation of
  status/PnL (no call history row is ever deleted or rewritten). Outcome rows may update as an
  active call reaches stop/take-profit/horizon. Rules: `tracked_trader_entry`,
  `independent_traders_entry`, `insider_candidate_early_entry` (watch, plus cluster variant),
  `insider_candidate_distribution` (avoid), `tracked_trader_exit` (exit_reduce),
  `liquidity_collapse` (risk_alert). Entry calls are evaluated with the `standard` profile snapshot
  captured on the call; informational calls close immediately with a buy-and-hold benchmark and
  zero PnL.
- **Tokens** (`src/lib/services/tokens.ts`): `insider_coins` and `top_coins` discovery snapshots,
  each with raw candidate wallet counts, independent cluster counts, `sameClusterOnly`, risk flags,
  methodology and limitations. Recalculated on scan/bootstrap and persisted.
- **Paper portfolios** (`src/lib/services/paper.ts`): forward-only portfolios that follow new
  `potential_entry`/`entry_eligible` calls created after the portfolio exists (or `hindsight_replay`
  when explicitly created with `backfillHistory: true`), evaluating each call with the portfolio's
  profile snapshot. No orders are placed.
- **Jobs** (`src/lib/services/jobs.ts`): table-backed queue. `enqueueJob` returns an existing
  queued/running job with the same dedupe key, else inserts a new job (suffixing the key with a
  random fragment if a finished job already used the base key, preserving the unique index).
  `claimNextJob` requeues stale `running` jobs after a 10-minute lease and atomically claims one
  due job with an optimistic `WHERE status='queued'` update. Failures retry with exponential backoff
  (30s, 60s, 120s, ... capped at 15 minutes) up to `maxAttempts` (default 4); non-retryable
  `JobError`s or exhausted attempts move to `dead`. Because every job type is idempotent
  (deterministic dedupe keys / upserts), retries cannot create duplicate calls, events or
  notifications. `GET/POST /api/jobs/run?limit=5` (max 25) drains due jobs and is wired to Vercel
  Cron every minute in `vercel.json`.

## 8. API route map

| Area | Routes |
| --- | --- |
| Wallets | `POST /api/wallets/scan`; `GET /api/wallets/[address]`, `/metrics`, `/events`, `/positions`, `/coverage`, `/graph` |
| Leaderboards/search | `GET /api/leaderboards/traders`, `/api/leaderboards/insiders`, `/api/search` |
| Tokens | `GET /api/tokens/insider-coins`, `/api/tokens/top-coins`, `/api/tokens/[mint]`, `/api/tokens/[mint]/holders`, `/api/tokens/[mint]/participants` |
| Watchlist/alerts/notifications | `GET /api/watchlist`; `POST /api/watchlist/wallets`, `DELETE /api/watchlist/wallets/[address]` (plus `PATCH` for state/notes); `POST /api/watchlist/clusters`, `DELETE /api/watchlist/clusters/[id]`; `POST /api/watchlist/tokens`, `DELETE /api/watchlist/tokens/[mint]`; `GET/POST /api/alerts`, `PATCH/DELETE /api/alerts/[id]`; `GET /api/notifications`, `POST /api/notifications` (`action: refresh` or `mark_read` with `ids`/`all`) |
| Simulation/profiles | `POST /api/simulations/run`, `GET/POST /api/simulations/profiles`, `PATCH/DELETE /api/simulations/profiles/[id]` |
| Paper portfolios | `POST/GET /api/paper-portfolios`, `DELETE /api/paper-portfolios/[id]`, `GET /api/paper-portfolios/[id]/performance` |
| Calls | `GET /api/calls`, `GET /api/calls/[id]`, `GET /api/calls/performance` |
| Jobs | `GET/POST /api/jobs`, `GET/POST /api/jobs/run` |
| Me | `GET/PUT/DELETE /api/me` |

(Exact route files live in `src/app/api/**/route.ts`; see the table in
[DATA_DICTIONARY.md](DATA_DICTIONARY.md#10-api-surface) for parameters.)

## 9. Frontend structure

- Server components load data through services directly (pages) or client islands call the API
  (scan form, track buttons, paper manager, watchlist actions, settings actions, notifications).
- `src/components/ui.tsx` provides `Card` (`<h2>` title), `PageHeader` (`<h1>`), `Notice`, `Tabs`
  (anchor links using `?tab=`), `DataTable`, badges and formatting helpers.
- Wallet detail tabs: `overview | performance | positions | tokens | bubble | relationships |
  activity | calls`. Bubble map is a hand-built SVG (no chart library dependency) with zoom, pan,
  reset and 1-hop/2-hop expansion.
- All data-source badges read `meta`/`getDataSourceStatus()` so synthetic mode is visibly marked
  everywhere.

## 10. Deployment topology (Vercel) and operational notes

- `vercel.json`: cron `* * * * *` -> `/api/jobs/run`.
- Required production env: `DATABASE_URL`, `CRON_SECRET`, and (for live mode) `HELIUS_API_KEY` +
  `BIRDEYE_API_KEY` + `DATA_SOURCE=live`. Without both keys live mode falls back to synthetic and
  says so.
- `next build` succeeds and produces the app; `outputFileTracingIncludes` bundles `drizzle/`.
- PGlite cannot run on serverless platforms (ephemeral, read-only filesystem, multiple instances).
  Use managed Postgres.
- `ensureAppReady()` caches per process; concurrent cold starts may race bootstrap inserts, which
  are written with `onConflictDoNothing`/upserts so the fixture seed is safe to repeat. In live
  mode, bootstrap only seeds the formula/profile registry.
- Rate limiting is per process memory; serverless scale-out requires a shared store for strict
  global limits (documented in [SECURITY.md](SECURITY.md)).
- Provider keys and `CRON_SECRET` are server-only env vars; nothing is exposed via `NEXT_PUBLIC_*`.
- Build warning: Turbopack notes "Dynamic filesystem access causes tracing of the whole project"
  (PGlite resolves its data dir at runtime). Non-fatal; production builds use `DATABASE_URL`.
- Structured logs: route errors via `console.error` with context; scan steps recorded per job;
  provider failures captured in coverage `notes` and provider result metadata.

## 11. Data flow summary

```
browser -> page (server component -> service -> Drizzle -> DB)
        -> client island -> /api/* (guard: rate limit, bootstrap, identity, Zod)
                          -> service -> providers / engines -> DB
                          -> { ok, data, meta }

ingestion: provider.history -> raw_transactions -> parser -> transaction_events
           + wallet_signatures + data_coverage
analytics: transaction_events + token_mints + market lookup -> accounting engine
           -> wallet_analytics_snapshots (+ positions/closedTrades/metrics/coverage/behavior/launches)
graph:     events + transfers -> wallet_relationships -> wallet_clusters/members
           -> wallet_network_snapshots
scores:    analytics + simulation(standard) + delaySweep + network -> wallet_score_snapshots
           (+ wallet_score_components)
calls:     scores/analytics + network + events + prices -> calls + call_events + call_evidence
           -> evaluateCall -> call_outcomes
tokens:    events + snapshots + clusters + prices -> token_metrics_snapshots (insider_coins/top_coins)
jobs:      background_jobs <- enqueue; /api/jobs/run -> claim -> execute -> done/queued(backoff)/dead
```
