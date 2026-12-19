# Alpha Hunter

Solana wallet intelligence and realistic copy-trading analytics. Alpha Hunter scans a wallet's
indexed trading history, reconstructs positions with FIFO accounting, explains where profit came
from (and how much is uncertain), simulates whether a follower could actually copy it after delays,
fees, slippage and liquidity limits, and keeps an immutable, paper-only call history.

> Research and decision-support tool. Nothing here is financial advice, execution infrastructure,
> or a claim that any wallet is an actual insider. Paper simulation only - there is no live trading,
> no signing, and no private-key handling anywhere in this codebase.

The default data source is a **clearly labelled synthetic fixture dataset**. Live Helius + Birdeye
adapters exist behind `DATA_SOURCE=live` (see [PROVIDER_MATRIX.md](PROVIDER_MATRIX.md)); they are
mock-tested but have not been validated against production provider keys.

## Quick start

Requirements: Node.js >= 20.19 (developed on Node 26) and npm. No external database is needed for
local development - the default driver is embedded PGlite persisted in `./.pgdata`.

```powershell
npm.cmd install
npm.cmd run dev -- -p 3100
# open http://localhost:3100
```

On first request the app applies Drizzle migrations from `./drizzle/`, seeds the synthetic world
(21 wallets, 14 tokens, ~988 canonical events), and computes snapshots, scores, graph, calls and
token discovery. The synthetic world is anchored to the boot time on a fresh database so the
fixture always looks "recent" relative to the running server.

Use `http://localhost:<port>`, not `http://127.0.0.1:<port>`, during `next dev`: Next 16 treats
the dev origin strictly and cross-origin HMR/asset requests from `127.0.0.1` can be blocked.

Other useful scripts:

| Command | Purpose |
| --- | --- |
| `npm run dev` | Next.js dev server (PGlite at `./.pgdata`) |
| `npm run build` | Production build (verified with Next 16.5.3 / Turbopack) |
| `npm run start` | Serve the production build |
| `npm test` | Vitest unit + service integration tests (11 files, 146 tests) |
| `npm run test:watch` | Vitest watch mode |
| `npm run test:e2e` | Playwright end-to-end suite (6 specs, disposable `.pgdata-e2e` dev server on port 3210) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run db:generate` | Generate a Drizzle SQL migration from `src/lib/db/schema.ts` |
| `npm run db:migrate` | Apply migrations to the configured database |
| `npm run db:studio` | Drizzle Studio |

PowerShell note: use `npm.cmd` (not `npm`) so script execution policy does not block `npm.ps1`.

### Database modes and the PGlite lock

- **Local / default:** `DATABASE_URL` unset -> embedded PGlite under `PGDATA_DIR` (default
  `./.pgdata`). PGlite is a single-process database: never point a dev server and a test process at
  the same directory at the same time. Tests use throwaway temp directories; the Playwright server
  uses `.pgdata-e2e` and deletes it on every run.
- **Production / Postgres:** set `DATABASE_URL` to any Postgres 15+ connection string (Neon,
  Supabase, RDS, etc.). The `pg` driver is used instead and migrations are applied at startup.

### Environment variables

Copy `.env.example` to `.env.local` as needed. Everything is optional for local synthetic mode.

| Variable | Default | Notes |
| --- | --- | --- |
| `DATABASE_URL` | unset | When set, use `pg` instead of PGlite. Required for serverless/Vercel deployments. |
| `PGDATA_DIR` | `./.pgdata` | PGlite data directory (ignored when `DATABASE_URL` is set). |
| `DATA_SOURCE` | `synthetic` | Set `live` to request Helius + Birdeye. If either key is missing the app falls back to synthetic **and labels the fallback explicitly** in payloads and UI. |
| `HELIUS_API_KEY` | unset | Required for live transaction history. |
| `BIRDEYE_API_KEY` | unset | Required for live historical prices. |
| `MAX_SIGNATURES_PER_SCAN` | `500` | Scan cap passed to ingestion / provider paging. |
| `CRON_SECRET` | unset | If set, `/api/jobs/run` requires `Authorization: Bearer <secret>` or `x-cron-secret`. In production, requests are rejected when it is unset. In non-production without it, the runner is open for local convenience. |
| `RATE_LIMIT_SCAN_PER_MIN` | `10` | Per-IP, per-process scan bucket (`POST /api/wallets/scan`). |
| `RATE_LIMIT_API_PER_MIN` | `120` | Base per-IP API bucket. Writes use `max(api, 60)`; simulation runs use `max(10, floor(api/2))`. |

### Anonymous identity

There is no account system in the MVP. On the first page request `src/proxy.ts` mints an httpOnly,
same-site cookie `ah_device` (UUID) and creates a `users` row on demand; API handlers mint it too
when missing. All watchlists, alert rules, notifications, paper portfolios and custom simulation
profiles are keyed to that user id. Because the proxy cannot forward a cookie it just minted on the
same response, a brand-new browser's very first server render of an identity-dependent page shows
"Anonymous browser identity is initialising" - reloading once (or any API call) resolves it.
Clearing cookies loses access to that device's private data; another browser context sees none of
it (covered by an e2e privacy test).

## Product surface

Pages (left navigation):

| Route | What it does |
| --- | --- |
| `/` Dashboard | Scan any Solana address, recent scans, index overview, daily scan telemetry. |
| `/wallets` Wallet Explorer | Shared indexed wallets with filters/sorting and quick track. |
| `/wallets/[address]` | 8 tabs: Overview, Performance, Positions & Trades, Tokens, Bubble Map, Relationships, Activity, Calls. |
| `/traders` Best Traders | Copyability and historical-skill rankings with filters and paper-copy CTA. |
| `/insiders` Best Insiders | Early-launch behavioural candidates (wallets and clusters), never proof of insider status. |
| `/insider-coins` | Tokens with early entries by insider candidates; raw wallet count vs independent cluster count. |
| `/top-coins` | Tokens with activity by high-quality traders; same raw vs independent cluster presentation. |
| `/paper` | Paper portfolios, wallet copy simulation across profiles (delay sweep, equity curve, per-token/period returns), execution-profile editor (built-ins + private custom profiles). |
| `/calls` Call History | Every call ever generated with status, outcome, filters, pagination. |
| `/calls/[id]` | Immutable call record, lifecycle timeline, evidence, evaluated paper outcome. |
| `/watchlist` | Tracked wallets, clusters, tokens, alert rules, forward-only notifications. |
| `/settings` | Data source/deployment status, privacy controls, profile info. |
| `/tokens/[mint]` | Token detail: risks, holders, participants, related calls. |

API: 37 route handlers under `src/app/api/**`, all returning a JSON envelope:
`{ ok: true, data, meta }` or `{ ok: false, error: { code, message, details? }, meta }`.
Highlights:

- `POST /api/wallets/scan` - scan/ingest/recompute a wallet (shared index reuse; step progress).
- `GET /api/wallets/[address]` plus `/metrics`, `/events`, `/positions`, `/coverage`, `/graph`.
- `GET /api/leaderboards/traders`, `/api/leaderboards/insiders`, `/api/search`.
- `GET /api/tokens/insider-coins`, `/api/tokens/top-coins`, `/api/tokens/[mint]`, `/holders`, `/participants`.
- `GET/POST/PATCH/DELETE /api/watchlist/...` (wallets, clusters, tokens) and `/api/alerts`.
- `GET /api/notifications` (+ read/read-all actions).
- `POST/GET /api/simulations/run`, `GET/POST/PATCH/DELETE /api/simulations/profiles`.
- `POST/GET /api/paper-portfolios`, `GET /api/paper-portfolios/[id]/performance`, `DELETE .../[id]`.
- `GET /api/calls`, `/api/calls/[id]`, `/api/calls/performance`.
- `GET/POST /api/jobs`, `GET/POST /api/jobs/run` (cron / operator job runner; every minute in `vercel.json`).
- `GET /api/me`.

## Data sources and synthetic fixture

- `DATA_SOURCE=synthetic` (or `live` without both keys): deterministic fixture world in
  `src/lib/providers/synthetic/` with diverse archetypes - strong copyable trader, early-launch
  candidate, sniper/automation, one-token wonder, loss-heavy high-win-rate trader, rug token
  (`delta`), partial-coverage wallet (`gap`, signature coverage 0.55), shared-funder clusters,
  dust transfers, airdrops and transfer-in inventory. Every payload, page header and banner labels
  the dataset as synthetic.
- `DATA_SOURCE=live` with `HELIUS_API_KEY` + `BIRDEYE_API_KEY`: Helius Enhanced Transactions for
  history, a conservative best-effort parser, Birdeye historical candles + token overview for
  prices/liquidity, no swap-quote provider. Treated as unvalidated against real APIs.

## Documentation map

- [ARCHITECTURE.md](ARCHITECTURE.md) - stack, modules, scan pipeline, jobs, API conventions.
- [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) - milestones, status, PRD section 20 open decisions register.
- [DATA_DICTIONARY.md](DATA_DICTIONARY.md) - canonical events, units, metrics, flags, database tables.
- [SCORING_METHODOLOGY.md](SCORING_METHODOLOGY.md) - formula versions, weights, caps, leaderboards, token discovery, call rules.
- [SIMULATION_METHODOLOGY.md](SIMULATION_METHODOLOGY.md) - paper execution model, fee/impact/exit assumptions, limitations.
- [PROVIDER_MATRIX.md](PROVIDER_MATRIX.md) - providers, endpoints, limits, coverage, fallbacks.
- [SECURITY.md](SECURITY.md) - secrets, auth/identity, privacy, threat model, deployment hardening.
- [TESTING.md](TESTING.md) - test strategy, fixtures, how to run, coverage of PRD gates.
- [CHANGELOG.md](CHANGELOG.md) - material product and methodology changes.
- [PRD.md](PRD.md) - product specification.

## Known limitations (MVP)

- Synthetic data is default; live providers are implemented against documented public endpoints
  but untested with real keys, and live liquidity uses current Birdeye overview values.
- Anonymous cookie-only identity; no login, no cross-device sync, no recovery. Rate limits are
  in-memory per process, not globally enforced across serverless instances.
- PGlite cannot run on Vercel's serverless filesystem - configure `DATABASE_URL` for deployment.
- Background job execution relies on the Vercel Cron hit to `/api/jobs/run` (or manual trigger);
  there is no separate worker or Inngest/Trigger.dev integration yet.
- Scores, archetypes, clusters and "insider candidate" labels are transparent heuristics or
  behavioural patterns, not proof of skill, coordination, common ownership or insider knowledge.
- `provider_requests` and `audit_logs` tables exist in the schema for observability/audit but are
  not yet populated by the default code paths; active observability is `wallet_scan_jobs`,
  `wallet_scan_telemetry`, `wallet_scan_daily_stats`, provider coverage notes and structured
  server logs.
