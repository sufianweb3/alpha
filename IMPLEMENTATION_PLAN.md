# Implementation Plan

Status as of 2026-12-19. This plan follows PRD section 21.3. Every milestone item below is
implemented, tested and documented unless explicitly marked as remaining.

Legend: `[x]` done in this MVP, `[~]` implemented behind a boundary but requiring production
configuration/validation, `[ ]` not in MVP / follow-up.

## Milestone 0 - Repository and architecture

- [x] Inspect repository (`PRD.md` only at start) and choose stack compatible with Vercel:
      Next.js 16.5.3 App Router, React 19, strict TypeScript, Tailwind 4, Drizzle ORM.
- [x] Define canonical domain types (`src/lib/domain/types.ts`) and version constants
      (`accounting@1.0.0`, `copy-sim@1.0.0`, `scores@1.0.0`, `calls@1.0.0`, `call-eval@1.0.0`,
      `graph@1.0.0`).
- [x] Database abstraction with local PGlite and production Postgres (`pg`), Drizzle migrations
      (`drizzle/0000_easy_jetstream.sql`), bootstrap seeding.
- [x] Provider abstraction boundary (`TransactionHistoryProvider`, `TransactionParser`,
      `MarketDataProvider`, `SwapQuoteProvider`) with synthetic default and opt-in live adapters.
- [x] Architecture and required root documentation (this plan, ARCHITECTURE, DATA_DICTIONARY,
      SCORING_METHODOLOGY, SIMULATION_METHODOLOGY, PROVIDER_MATRIX, SECURITY, TESTING, CHANGELOG,
      README).
- [~] Confirm real Helius/Birdeye plan capabilities, pricing and historical coverage - no keys were
      available; assumptions recorded in PROVIDER_MATRIX.md and the PRD section 20 register below.

## Milestone 1 - Ingestion and normalization

- [x] Solana address validation, known non-wallet entity resolution.
- [x] Signature / enhanced-transaction discovery through provider adapters; conservative parser
      that labels uncertain transactions `unknown`.
- [x] Idempotent persistence: `raw_transactions`, `wallet_signatures`, `transaction_events`,
      `data_coverage`, `token_mints`, `solana_wallets` (unique keys + conflict-safe inserts).
- [x] Wallet scan jobs with step/status/progress, shared-index reuse, freshness TTL (15 min live,
      synthetic always fresh), `force` refresh, partial results for unknown addresses, no fabricated
      analytics.
- [x] Anonymous scan telemetry (`wallet_scan_telemetry`, `wallet_scan_daily_stats`) with no user id.
- [x] Synthetic provider world with 21 wallets, 14 tokens, ~988 canonical events and coverage
      variants (truncated wallet `gap`).

## Milestone 2 - Accounting engine

- [x] Unified FIFO lot ledger per token: buys, partial sells, open positions, average-cost bins
      for reporting.
- [x] Transfer-in / airdrop / mint lots with unknown cost basis; transfer-out consumes lots without
      realizing PnL; oversold/unknown-basis proceeds quarantined as `uncertainRealizedMicro`.
- [x] Liquidity add/remove excluded from PnL and flagged; non-swap SOL/token transfers not treated
      as buys or profit.
- [x] Realized and unrealized PnL (unrealized null when any open position is unpriced), fees,
      win rate, profit factor with explicit note when undefined, payoff ratio, expectancy, holding
      times, MFE/MAE/capture ratio, max realized drawdown.
- [x] Concentration stats (top token profit/volume share, token HHI, distinct tokens).
- [x] Coverage/confidence: signature coverage, classification rate, price coverage at trades,
      price-history coverage, unknown-basis penalty, combined `coveragePct`, `pnlCompleteness`.
- [x] Behaviour profile (archetype + tags, cadence/size CVs, burst ratio, active hours, sub-60s
      holding share).
- [x] Launch qualifications relative to pool readiness (`EARLY_WINDOW_MINUTES = 60`) with
      outcome labels `up_big | up | flat | down | rug | unknown`.
- [x] 16 golden-style accounting tests covering transfer/airdrop exclusion, unknown basis,
      partial sells, oversold, fees, FIFO, coverage, launches.

## Milestone 3 - Wallet UI and tracking

- [x] Dashboard scan form with step progress and links to overview/explorer.
- [x] Wallet Explorer (`/wallets`) shared index with filters, sorting, tracking actions.
- [x] Wallet detail (`/wallets/[address]`) with all 8 tabs: Overview, Performance, Positions &
      Trades (open/closed, filters), Tokens, Bubble Map, Relationships, Activity, Calls.
- [x] Data-quality and freshness panels, explainable scores panel, scoring disclaimer.
- [x] Track/untrack wallet, cluster, token with forward-only timestamps; anonymous per-device
      identity; watchlist page with tracked sections.
- [x] Search across indexed wallets/tokens/clusters.

## Milestone 4 - Scores and leaderboards

- [x] Eight explainable scores (Copy Trading, Trading Skill, Risk Management, Execution Quality,
      Early-Launch Pattern, Network Influence, Bot/Automation, Data Confidence) with components,
      weights, contributions, caps, confidence and positives/negatives/what-would-change.
- [x] Copy score built on the follower simulation under the default `standard` profile plus a
      detection-delay sweep; 22 explicit caps.
- [x] Best Traders leaderboard (`/traders`) with minimum closed-trade threshold, separate
      copyability and historical-skill ranks, filters, comparison/paper CTA.
- [x] Best Insiders leaderboard (`/insiders`) for wallets and clusters using behavioural
      Early-Launch evidence, cautious labels, explicit disclaimer.
- [x] Insider Coins and Top Coins (`/insider-coins`, `/top-coins`) with raw candidate wallet counts
      separated from independent cluster counts, same-cluster-only markers, risk flags, no safety
      or price implication.
- [x] Token detail page (`/tokens/[mint]`) with risk flags, holders, participants.

## Milestone 5 - Graph intelligence

- [x] Direct edges: SOL funding, token transfers (dust below 0.01 SOL ignored).
- [x] Inferred edges: shared funder, same-launch co-entry, synchronized activity within 10 minutes,
      common destination; each with confidence, observations/recurrence, signatures and
      alternative explanations.
- [x] Clusters via union-find over medium/high-confidence shared-funder edges, described as
      possible common funding, never confirmed ownership.
- [x] Network summaries and Network Influence score; per-wallet network snapshots.
- [x] Bubble map SVG with zoom/pan/reset, 1-hop/2-hop expansion, edge type/confidence filtering
      and evidence links.
- [x] 4 graph tests.

## Milestone 6 - Paper trading and calls

- [x] Execution profiles: built-ins `conservative`, `standard` (default), `aggressive`; private
      custom profiles with parameters hashed (SHA-256, 16 hex chars) and public defaults exposed.
- [x] Simulator: detection delay + latency, fixed/percent sizing, position/exposure/concurrency
      limits, minimum liquidity, liquidity caps with partial fills, price-impact limit, seeded
      deterministic failure, slippage + DEX fee + network/priority fees, AMM constant-product
      impact approximation, trader-sell mirroring, stop-loss/take-profit/time-stop/horizon exits,
      conservative stop-before-target ordering, exit-liquidity limit and unexitable-at-zero
      handling, mark-to-market open positions.
- [x] Delay sweep (`runDelaySweep`) across detection delays.
- [x] Paper portfolios: forward-only by default; explicit `backfillHistory: true` creates a
      labelled `hindsight_replay` portfolio; strict owner scoping.
- [x] Call rules (`calls@1.0.0`): tracked trader entry, independent traders entry, insider
      candidate early entry (watch), candidate distribution (avoid), tracked trader exit
      (exit_reduce), liquidity collapse (risk_alert).
- [x] Immutable call history: deterministic dedupe keys, `ON CONFLICT DO NOTHING`, append-only
      `call_events`, stored evidence, persistent outcomes including losing calls.
- [x] Call evaluation (`call-eval@1.0.0`): paper ordering with delay/latency, liquidity/impact/
      failure checks, lifecycle statuses, stop/take/time/horizon exits, unexitable-at-zero,
      buy-and-hold benchmark, open-call mark-to-market; informational calls close immediately.
- [x] Call History pages (`/calls`, `/calls/[id]`) with filters/pagination, performance
      aggregates (`/api/calls/performance`).
- [x] `simulation_runs` persistence and recent-runs list; custom profile CRUD private to identity.

## Milestone 7 - Monitoring, jobs and release hardening

- [x] Background job queue with dedupe, stale-lease recovery, retries with exponential backoff,
      dead-letter status; job types `wallet_scan`, `rebuild_graph`, `refresh_tokens`,
      `generate_calls`, `refresh_notifications`, `refresh_wallet`, `full_refresh`.
- [x] Cron route `/api/jobs/run` with optional `CRON_SECRET`; Vercel cron every minute.
- [x] Watchlists, alert rules (6 rule types), forward-only notifications with dedupe keys,
      mark-read actions.
- [x] API guard: envelope, Zod validation, error taxonomy, per-IP bucket rate limits, anonymous
      identity, privacy ownership checks.
- [x] Privacy tests across two browser contexts (watchlist, profiles, portfolios, cross-owner
      DELETE/PATCH/GET denied or no-op).
- [x] Playwright e2e suite covering all PRD section 17.3 flows (6 specs).
- [~] Vercel production deployment: build verified locally; actual deployment, managed Postgres
      provisioning, `CRON_SECRET` and provider keys require operator accounts/secrets not present
      in this environment.
- [ ] External uptime/error monitoring integration (Sentry etc.), shared-store rate limiting,
      Inngest/Trigger.dev worker, and broader real-world golden fixtures (see below).

## PRD section 20 - Open decisions register

Where a decision cannot be finalized without external accounts/contracts, the implementation keeps
an explicit boundary and records the working assumption here and in the corresponding doc.

| # | Topic | Decision / working assumption in MVP | Boundary / where | Status |
| --- | --- | --- | --- | --- |
| 1 | Data providers | Default synthetic fixture. Live adapters target Helius Enhanced Transactions (`GET /v0/addresses/{address}/transactions`, `api-key` query, up to 5 pages x 100) and Birdeye (`/defi/token_overview`, `/defi/history_price`, `X-API-KEY`, `x-chain: solana`). Written conservatively; live mode activates only when both keys exist. Actual plan capabilities, pricing and terms are unverified. | `src/lib/providers/registry.ts`, `live.ts`, [PROVIDER_MATRIX.md](PROVIDER_MATRIX.md) | `[~]` needs keys |
| 2 | Historical scope | Default backfill cap `MAX_SIGNATURES_PER_SCAN=500` (min of request/env and provider 500 hard cap). No separate deeper user-triggered scan UI; `force: true` re-runs a scan and `maxSignatures` option exists in `scanWallet`. Wallets with truncated history are flagged (`providerTruncated`, missing range, coverage cap). | `scan.ts`, `ingestion.ts`, `.env.example` | decided (MVP cap) |
| 3 | Price source hierarchy | Accounting: SOL lamports x SOL price when available; else event `priceUsd`; if neither, buy skipped/marked `missing_price_at_trade` and open position unpriced. Market lookup: provider's price at or immediately before timestamp, never future; Birdeye candle close (`5m/15m/1H/1D` chosen by span) with liquidity from current token overview. Synthetic lookup is deterministic. No conflicting multi-source reconciliation yet because live mode uses a single market provider. | `accounting/engine.ts`, `providers/live.ts`, `providers/synthetic/*` | decided |
| 4 | Fee model | Accounting: buy fee added to cost basis; sell fee subtracted from proceeds; SOL conversion fees allocated to the transaction. Simulation/calls: separate network base fee (5,000 lamports), priority fee (300,000 lamports default), DEX fee (30 bps embedded in fill multiplier/price), configured slippage (60 bps, stop-loss extra 100-150 bps) and AMM price-impact approximation `orderUsd / (liquidityUsd / 2)`; failed transactions still consume network + priority fees. | [SIMULATION_METHODOLOGY.md](SIMULATION_METHODOLOGY.md) | decided |
| 5 | Follower profile defaults | `PROFILE_DEFAULTS` in `simulation/engine.ts`: 5s detection + 2s latency, percent sizing 10% of equity, $10k start, 25% max position, 8 concurrent, 75% max exposure, 60 bps slippage, 30 bps DEX fee, 300k lamports priority + 5k base, 3% simulated failure, $50k min liquidity, 3% max impact, 0.5% max order/liquidity, $75 min fill, -35% stop, +120% take-profit, 168h time stop/horizon, mirror trader sells, fee SOL $170. All exposed and editable in profiles UI/API. | `simulation/engine.ts`, `services/profiles.ts` | decided |
| 6 | Minimum sample sizes | Provisional: leaderboard/copy threshold 5 closed trades; thin-sample cap until 10; insider candidate requires 2 qualifying launches for the label (threshold constant) and leaderboard defaults to at least 1 qualifying launch unless filtered; shrinkage strengths skill k=10, copy k=8, early-launch k=2, bot k=3. Validated on synthetic archetypes, not yet on real golden wallets. | `scoring/formula.ts`, `SCORING_METHODOLOGY.md` | provisional |
| 7 | Insider criteria | Behavioural only: Early-Launch score >= 70 and at least one qualifying first buy within 60 minutes of pool readiness (leaderboard threshold constant 2 launches; Insider Coins accepts early entry on the token itself by a candidate). Raw wallet count is always shown next to independent cluster count; same-cluster-only markers; wording explicitly says pattern is not proof of non-public information. | `scoring/engine.ts`, `services/tokens.ts`, `services/leaderboards.ts` | decided |
| 8 | Leaderboard weighting | Fixed, versioned in `SCORE_FORMULA` (`scores@1.0.0`); snapshots store the formula version they were computed with so formula changes require a new version id instead of silently re-ranking history. Trader ranking threshold default 5 closed trades; minimum copy score 70 for "high-quality trader". | `scoring/formula.ts`, `leaderboards.ts` | decided |
| 9 | Shared scan retention | Raw payloads (`raw_transactions.payload`), canonical events, coverage and derived snapshots are retained indefinitely in the MVP; no pruning job. Cost controls: 500-signature scan cap, shared index reuse (15-minute live freshness), per-IP scan rate limit, deduped background jobs. Privacy: anonymous telemetry stores wallet address, data source, duration and outcome only, no user id. | `ingestion.ts`, `scan.ts`, `db/schema.ts` | assumption (revisit for production) |
| 10 | Authentication | Anonymous httpOnly `ah_device` cookie mapped to a `users` row; no third-party auth provider, no account recovery or cross-device sync. Scan limit default 10/min/IP; general API 120/min/IP; writes >= 60/min; simulations >= 10/min. Limits are in-memory per process. | `proxy.ts`, `api/guard.ts`, [SECURITY.md](SECURITY.md) | assumption (MVP) |
| 11 | Background processing | Database-backed job queue drained by `/api/jobs/run` (Vercel Cron `* * * * *`), with retries/backoff/lease recovery. Inngest / Trigger.dev not integrated; the queue interface (`enqueueJob`, `runDueJobs`) is the boundary to swap in a managed runner. | `services/jobs.ts`, `app/api/jobs/run/route.ts`, `vercel.json` | boundary |
| 12 | Database hosting | Local PGlite for development; production expects `DATABASE_URL` to any Postgres 15+ (Neon/Supabase compatible via `pg`), migrations applied on startup or via `npm run db:migrate`. No provider-specific features used. Actual hosting choice and pooling setup pending operator account. | `lib/db/index.ts`, `drizzle.config.ts` | boundary |

## Follow-up backlog (post-MVP)

1. Live provider validation with real Helius/Birdeye keys: record raw response fixtures, confirm
   parser classification rates and paging/rate-limit behaviour, model historical liquidity if a
   provider endpoint is available.
2. Replace anonymous-only identity with an auth provider while preserving per-user data isolation;
   add account deletion/export workflows.
3. Shared rate-limit store (Postgres/Redis) and shared job locking for multi-instance deployments.
4. Expand golden fixtures with real anonymized/archived wallet histories and regression-run
   accounting/scoring; recalibrate sample thresholds and weights under a new formula version.
5. Retention/deletion tooling for raw payloads and snapshots; populate `provider_requests` and
   `audit_logs`.
6. Move job scheduling to Inngest/Trigger.dev if cron cadence or duration limits are insufficient;
   add replayable periodic refresh of tracked wallets and tokens.
7. Alert delivery beyond in-app notifications (email/webhook) and richer alert-rule semantics.
