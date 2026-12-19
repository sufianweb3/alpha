# Testing

Alpha Hunter has two test layers:

1. **Vitest** - pure engine unit tests, provider contract tests with mocked HTTP, and service
   integration tests against a real (temporary) PGlite database with Drizzle migrations.
2. **Playwright** - six browser end-to-end specs against a disposable dev server and PGlite
   directory, covering the PRD section 17.3 acceptance flows.

## 1. Running the suites

PowerShell (use `npm.cmd`; direct `node` invocations are shown as fallbacks):

| Command | What it runs |
| --- | --- |
| `npm.cmd test` (`node node_modules\vitest\vitest.mjs run`) | All Vitest files, single run |
| `npm.cmd run test:watch` | Vitest watch mode |
| `npm.cmd run typecheck` (`node node_modules\typescript\bin\tsc --noEmit`) | Strict TypeScript check |
| `npm.cmd run test:e2e` (`node node_modules\@playwright\test\cli.js test`) | Full Playwright suite (serial, ~2-3 min on first compile) |
| `npm.cmd run test:e2e -- --grep "call history"` | Single e2e spec by title |
| `npm.cmd run build` | Production build (Next 16.5.3 / Turbopack) |

Latest verified results in this environment (2026-12-19, Node v26.13.0):

- Vitest: **11 files, 146 tests passing**.
- Playwright: **6 tests passing**, serial, Chromium headless shell, exit code 0.
- `tsc --noEmit`: clean. `next build`: succeeded (21 static pages; one non-fatal Turbopack
  tracing warning from PGlite's dynamic filesystem access).

No test requires network access or real provider keys. Never run Vitest's integration suite,
the dev server on `.pgdata`, and the Playwright server at the same time against the same PGlite
directory: **PGlite is single-process locked**.

## 2. Vitest suites (11 files, 146 tests)

| File | Tests | Coverage |
| --- | --- | --- |
| `tests/accounting.test.ts` | 6 (multi-assertion) | FIFO lots, partial sells, open positions, buy/sell fees, transfer-in/airdrop/mint unknown basis, transfer-out cost removal, oversold quarantine, liquidity exclusion, unpriced handling, realized/unrealized PnL, win rate / profit factor notes, coverage formula, behaviour/archetype tags, launch qualification outcomes (including rug) |
| `tests/address.test.ts` | 12 | Base58 encode/decode edge cases, Solana address validation (length, alphabet, round-trip), known non-wallet entity resolution |
| `tests/api-schemas.test.ts` | 17 | Shared Zod schemas, `parseJsonBody`/`parseQuery` errors, rate limiter buckets and refill, client key from headers, response envelopes, error mapping |
| `tests/calls.test.ts` | 20 | Call lifecycle transitions; rule generation for tracked trader entry (HQ score thresholds), independent traders entry (cluster counts, 24h window, launch-window exclusion, active cap), insider candidate early entry (watch, cluster variant), distribution avoid, tracked trader exit, liquidity collapse; dedupe keys; evaluation: delay/latency, missed/rejected/failed/partial fills, stop-loss before take-profit, take-profit, time stop, horizon, unexitable-at-zero, still-open marks, informational calls with zero PnL + benchmark |
| `tests/decimal.test.ts` | 16 | `divRound`, scaled parsing, micro-USD formatting/parsing (6 dp), price E12 precision (12 dp), token <-> USD conversions, SOL lamports conversions |
| `tests/graph.test.ts` | 4 | Direct edges (SOL funding dust threshold, token transfers), inferred edges (shared funder, same launch, synchronized activity within 10 min, common destination), confidence/evidence, union-find clusters from medium/high shared-funder edges, network summaries |
| `tests/helpers.ts` | - | Deterministic valid test addresses, `ev()` event builder, `tokenInfo`/`tokenMap`, `lookup`/`flatLookup` price lookups, `coverageBase` |
| `tests/providers.test.ts` | 19 | Synthetic provider label, unknown-wallet `known:false`, newest-first raw history with coverage, `maxSignatures` truncation + `sinceTs`, `gap` partial coverage and entity types, payload filtering, metadata/time-aware prices; registry resolution (default synthetic, each missing key reason, live fallback, live only with both keys + `DATA_SOURCE=live`); Helius adapter with mocked `fetch` (before-cursor pagination, dedupe, truncation, short page + `sinceTs`, HTTP/network failure partial results, parser classification of swaps/transfers/SOL/unknown); Birdeye adapter with mocked `fetch` (headers, metadata, candles + current liquidity, partial failures) |
| `tests/scoring.test.ts` | 12 | Formula registry/versions/weights, score computation per score, copy score components and cap ordering, recommendation bands, confidence rules, explanations/caps applied, deterministic outputs |
| `tests/simulation.test.ts` | 13 | Profile defaults/normalisation/clamping, `hashParams` stability, buy execution timing (delay + latency), sizing modes and portfolio limits, liquidity floor/cap partial fills, price impact rejection, deterministic failure with fees, fill multiplier fees, trader sell mirroring, stop/take-profit/time-stop/horizon exits, stop-before-target ordering, exit liquidity limit / unexitable at zero value, mark-to-market, delay sweep, determinism |
| `tests/synthetic.test.ts` | 5 | Fixture world completeness (wallet/token/event counts), deterministic addresses and events for a fixed anchor, price/liquidity curves, rug token DELTA behaviour, coverage variants |
| `tests/integration.test.ts` | 22 | Service-level integration on a temp PGlite DB (below) |

### Integration suite (`tests/integration.test.ts`)

Bootstraps a fresh PGlite database in `os.tmpdir()` (saves/restores env vars, blanks
`DATA_SOURCE` and provider keys, deletes the temp dir in `afterAll`). Groups:

- **Bootstrap and synthetic fixture seeding** - migration apply, idempotent bootstrap, fixture
  counts, formula/profile seeds.
- **Wallet ingestion, scanning and shared index** - scan Orion (`complete`, `reused` on repeat),
  unknown valid address (`partial`, `hasAnalytics:false`, no fabricated data), job steps,
  idempotent re-ingestion, telemetry rows, coverage.
- **Wallet explorer analytics, positions and graph** - snapshots, metrics, coverage, graph edges
  and clusters, scores, filters.
- **Call generation, lifecycle monitoring and immutable history** - deterministic dedupe,
  re-evaluation appends events without duplicating calls, outcomes including losses, evidence.
- **Watchlist persistence, anonymous identity and forward-only notifications** - track/untrack,
  alerts, notification dedupe, start times enforced forward-only.
- **Paper portfolios (forward vs hindsight replay)** - forward-only excludes older calls;
  `backfillHistory` creates `hindsight_replay`; cross-user delete/performance isolation.
- **Background jobs: dedupe, retry, backoff, lease recovery** - pending/running dedupe, suffix
  on reused keys, stale running lease requeue, backoff schedule, dead-letter after max attempts,
  non-retryable immediate dead.
- **Leaderboards, token discovery and token detail** - trader thresholds/filters/ranks, insider
  leaderboard cautious labels, insider/top coins raw vs independent counts, token risk flags.
- **HTTP API routes end-to-end** - real route handlers invoked with `NextRequest`: envelopes,
  cookie minting, validation errors, 404/403 paths, pagination, profiles/portfolios/alerts/
  notifications/watchlist mutations, cron authorization, privacy across identities.

## 3. Playwright end-to-end suite (6 specs)

Config: `playwright.config.ts`; specs: `e2e/alpha-hunter.spec.ts`; runner:
`scripts/e2e-server.mjs`.

- **Server:** `test:e2e` runs `node scripts/e2e-server.mjs`, which deletes `.pgdata-e2e`, spawns
  `next dev -p <port>` (default 3210) with absolute `PGDATA_DIR`, `DATABASE_URL=""`,
  `DATA_SOURCE=synthetic`, `NEXT_TELEMETRY_DISABLED=1`. The developer `.pgdata` is untouched.
- **URL:** `http://localhost:3210` (`E2E_PORT` overrides). Always use `localhost`, not
  `127.0.0.1`: Next dev treats `127.0.0.1` as cross-origin and can block HMR/dev assets.
- **Limits/timeouts:** serial (`fullyParallel:false`, `workers:1`), test timeout 120 s, expect
  timeout 20 s, webServer startup timeout 180 s, retries 0 locally / 1 on `CI`. Env overrides
  the caller may set: `E2E_PORT`, `E2E_PGDATA_DIR`, `RATE_LIMIT_*` (defaults in config raise
  API/scan limits to 10000/1000 so the suite never trips its own limiter).
- **Helpers:**
  - `waitForHydration(page)` waits for a React fiber key on `<main>` so client islands have
    attached handlers before clicks (Next dev compiles chunks lazily).
  - `openAsNewDevice(page, path)` visits `/` first (mints the `ah_device` cookie via the proxy)
    then the target path and waits for hydration. This avoids the first-request
    "Anonymous browser identity is initialising" notice on identity pages.
- Every test gets a fresh browser context = a new anonymous identity.

| # | Spec | PRD 17.3 flow covered |
| --- | --- | --- |
| 1 | Scans a wallet, shows the overview, opens position history and bubble map, then tracks it into the watchlist | Dashboard scan of Orion (`BrUsGAt6Txk2r5w8D2tUYCL5pEvnw9xJs5cU7eKMPUFM`), `Scan complete` + `Reused cached analytics`, overview scores + data quality panels + synthetic notice, Positions tab (`?tab=positions`) with open positions and closed trades, closed filter, Bubble Map SVG + depth 2 expansion, track action -> watchlist shows tracked wallet; also covers e2e helpers for hydration/cookie |
| 2 | Tracks a wallet from the Best Traders leaderboard and shows it in the watchlist | `/traders` leaderboard row -> track -> `/watchlist` tracked sections |
| 3 | Shows Insider Coins and Top Coins with raw-wallet and independent-cluster counts | `/insider-coins` and `/top-coins`: "Raw candidate wallets", "Independent clusters", "Same-cluster-only tokens", cautious disclaimers |
| 4 | Creates a custom paper profile and runs a wallet copy simulation | `/paper`: custom profile creation notice, execution profiles, wallet copy simulation run with delay sweep and equity/return output |
| 5 | Call history opens a losing call and keeps it visible with its negative outcome | `/calls?statuses=closed`: losing call rendered with `.text-negative`, open detail `/calls/<id>` shows "Immutable call record", "Evaluated outcome (paper simulation)", "Simulated PnL" negative |
| 6 | Keeps watchlists, paper portfolios and custom profiles private between anonymous identities | Two browser contexts: identity A creates watchlist entries, paper portfolio, custom profile; identity B sees none of them and cannot read/delete/use A's resources |

Additional behaviours asserted in the specs include the wallet page label heading, "Explainable
scores", "Copy Trading score", "Data quality & freshness", "Positions (N of M)" and "Closed
trades (N)" overlays, bubble map `aria-label="Relationship bubble map centered on ..."`, zoom
buttons, and the watchlist empty state "Nothing tracked yet".

### E2E environment notes

- The first `test:e2e` run compiles pages on demand and takes roughly 2-3 minutes. Redirect output
  to a file in PowerShell if the reporter progress output causes noise and check `$LASTEXITCODE`.
- If a run is interrupted, the spawned `next dev` child can linger and keep port 3210 or the
  `.pgdata-e2e` lock: find and terminate leftover `node.exe` processes
  (`Get-CimInstance Win32_Process -Filter "Name='node.exe'"`) before retrying.
- Test artifacts (`test-results/`, `playwright-report/`, `.pgdata-e2e/`) are git-ignored.

## 4. Determinism and fixtures

- Synthetic world anchor = wall-clock boot seconds on a fresh database. Tests must not assume
  fixed absolute timestamps; they assert relative properties, counts, labels and invariants.
- Scans reuse cached synthetic analytics when the wallet, analytics and score snapshots exist
  (`reused: true`). Seeded fixture state: 21 wallets, 14 tokens, ~988 canonical events, 37 calls,
  8 insider coins, 14 top coins.
- Unit tests use `tests/helpers.ts` for isolated events/prices/coverage without a database.
- Formatting/parsing helpers avoid floating point for money: assertions compare micro-USD bigint
  strings and fixed-point prices.

## 5. Release gates mapping (PRD section 18) and remaining gaps

| Gate | Evidence |
| --- | --- |
| Explainable accounting | accounting unit tests; integration analytics assertions; UI component tests via e2e (transfers/airdrops not counted, partial sells, open positions, coverage gaps visible) |
| Traceable scores | scoring unit tests; components/caps/confidence persisted; UI score explanation panel in e2e |
| Persistent tracking | integration watchlist/alert/notification tests; e2e track flows and privacy |
| Anonymous telemetry privacy | scan telemetry schema has no user id; integration telemetry assertions; privacy e2e |
| Execution costs/liquidity constraints | simulation + calls unit tests; e2e paper simulation |
| Immutable calls with outcomes | calls unit + integration tests; e2e losing call remains visible with negative outcome |
| Jobs survive retries without duplicates | integration job tests (dedupe, lease, backoff, dead-letter); call/event dedupe tests |
| No fabricated live data | provider registry/fallback tests; zero-key safety in `.env.example`; synthetic labels in e2e |

Known testing gaps:

- No live Helius/Birdeye integration tests (no keys in this environment); adapters are mock-tested.
- No dedicated parser fixture corpus from real mainnet transactions.
- No browser tests for every secondary page (settings deep flows, alerts UI, token detail,
  wallet tabs beyond positions/bubble, call filters beyond closed status).
- No load/soak/stress tests, no visual regression tests, no accessibility audit.
- Rate limiter tests cover in-memory behaviour only.

CI recommendation: run `npm run typecheck`, `npm test`, `npm run build`, then `npm run test:e2e`
(installing Chromium via `npx playwright install chromium`), with a Postgres service optional
for a second integration pass using `DATABASE_URL`.
