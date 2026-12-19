# Security

This document states the security model, privacy guarantees and known weaknesses of the Alpha
Hunter MVP. It describes what is implemented today, not aspirations.

## 1. Scope and safety posture

- **Paper only.** No code path signs or submits a transaction, stores a private key or seed
  phrase, connects a wallet, or calls a trading API. "Calls" and "paper portfolios" are
  informational records and simulations.
- **No fabricated data.** The default data source is a synthetic fixture, always labelled as
  such. Live provider data is conservative about classification and reports coverage gaps.
- **No LLM involvement.** Scores, labels and call rules are deterministic, versioned code.

## 2. Secrets and configuration

| Secret / setting | Handling |
| --- | --- |
| `DATABASE_URL` | Server env only; used by `pg` driver. Never returned by APIs. |
| `HELIUS_API_KEY`, `BIRDEYE_API_KEY` | Server env only; read by `providers/live.ts`. Never returned in payloads, errors or UI; status only reports which key is missing. |
| `CRON_SECRET` | Server env only; compared against `Authorization: Bearer <secret>` or `x-cron-secret` on `/api/jobs/run`. |
| `PGDATA_DIR` | Server env only; embedded database path. |

- `.gitignore` excludes `.env`, `.env.local`, `.env.*.local`, `.pgdata/`, `.pgdata*/`,
  `*.db`, `.next/`, `coverage/`, `test-results/`, `playwright-report/`, `.vercel`.
- `.env.example` contains only empty placeholders and comments.
- No `NEXT_PUBLIC_*` variables exist; no secret is embedded in client bundles.
- Cron authorization (`src/app/api/jobs/run/route.ts`): if `CRON_SECRET` is set, the request must
  present the exact Bearer token or `x-cron-secret` header (plain equality comparison, 401
  otherwise). If `CRON_SECRET` is unset, the runner is allowed **only when
  `NODE_ENV !== "production"`**; production without a secret rejects all requests. Set
  `CRON_SECRET` for any Vercel deployment (Vercel Cron sends `Authorization: Bearer $CRON_SECRET`
  when the variable is configured).
- Provider keys appear only in outbound request URLs/headers to the fixed provider hosts; error
  notes stored in coverage never echo the URL or key (they contain status codes and messages).

## 3. Identity and authentication (anonymous device cookie)

There is no login, password, OAuth provider, email verification or account recovery in the MVP.

- **Mechanism:** `src/proxy.ts` (Next 16 proxy, formerly middleware) checks the `ah_device`
  cookie on page requests. If absent or not a UUID, it mints a random `crypto.randomUUID()` and
  sets it on the response with `httpOnly`, `sameSite=lax`, `secure` in production, `path=/`,
  `maxAge` one year. API routes mint the same cookie through `resolveRequestUser` /
  `applyDeviceCookie` in `src/lib/services/identity.ts` when missing.
- **Mapping:** the UUID is the `users.id` primary key (`is_anonymous = true`); a
  `user_preferences` row is created with `onConflictDoNothing`. No personal data is stored in
  the cookie beyond this random id.
- **What it protects:** all personal records are keyed by this user id - wallet/cluster/token
  watchlists, alert rules, notifications, paper portfolios, private custom simulation profiles,
  preferences. Handlers always filter by `user.userId` from the request cookie; they never accept
  a user id from the request body or query.
- **What it does not protect:** the cookie is a bearer token for that identity. Anyone who knows
  or obtains the UUID can act as that identity. There is no step-up auth, session rotation,
  revocation list or rate limit on identity creation. Because the cookie is anonymous and holds
  no account data beyond user-owned features, the practical impact is limited, but it is not
  suitable for sensitive or multi-user account data without a real auth layer.
- **Cross-device:** none. Clearing cookies, using another browser/context/device creates a new
  empty identity; existing data cannot be recovered from the client. This is verified by the
  Playwright privacy test (two browser contexts, data isolation in both directions).
- **First-request caveat:** a cookie minted by the proxy for a page response is not visible to
  server components rendering that same request. Identity-dependent pages show "Anonymous
  browser identity is initialising" on a brand-new browser's first render; a reload or any API
  request fixes it. No security impact; the server render never creates rows.
- **Deletion:** `DELETE /api/me` removes the caller's personal rows (watchlists, alerts,
  notifications, paper portfolios, custom profiles, preferences, user row) and unlinks scan
  jobs (`wallet_scan_jobs.user_id = NULL`). Shared on-chain analytics and anonymous telemetry
  contain no link to the identity and are retained. Clearing cookies without calling DELETE
  leaves personal rows orphaned in the database (no automatic cleanup job yet).

## 4. Data isolation and ownership checks

- **Personal endpoints** (watchlist, alerts, notifications, paper portfolios, simulation
  profiles, `/api/me`) always scope reads/writes by the cookie-derived `user.userId`.
- **Cross-user behaviour (covered by integration tests and e2e):**
  - `DELETE /api/paper-portfolios/[id]` on another identity's portfolio returns
    `{ deleted: false }` (HTTP 200) and leaves the row intact.
  - `GET /api/paper-portfolios/[id]/performance` on another identity's portfolio returns 404.
  - `PATCH`/`DELETE /api/simulations/profiles/[id]` and `/api/alerts/[id]` for another
    identity's row are rejected (403/404) without modifying it.
  - `PATCH`/`DELETE /api/watchlist/wallets/[address]` and token/cluster removals only touch the
    caller's rows.
  - Creating a paper portfolio with another identity's custom profile is rejected.
- **Shared data:** indexed wallets, tokens, events, graph, scores, calls, call outcomes and
  discovery snapshots are product-wide read-only analytics derived from public on-chain data
  or the synthetic fixture; they are intentionally not user-scoped. Trigger wallets never
  include the requesting user; calls are global.
- **Simulation runs** (`simulation_runs`) and **scan jobs** (`wallet_scan_jobs`) are stored
  globally; scan jobs may carry a `user_id` but `GET /api/jobs` deliberately omits payloads and
  user ids, and scan telemetry contains no user identifier.

## 5. Input validation and injection resistance

- **API boundaries:** every route parses JSON bodies with `parseJsonBody(req, zodSchema)` and
  query strings with `parseQuery(req, zodSchema)` (Zod 4). Invalid input returns 400
  `validation_error` (or `invalid_json`) with issue paths and no stack traces.
- **Domain validation:** Solana addresses must decode to 32 bytes base58
  (`src/lib/solana/address.ts`); UUID ids are validated with Zod `.uuid()` before use; numeric
  ranges and string lengths are bounded in the Zod schemas (e.g. names 2-60 chars, notes up to
  2000 chars, limits clamped, cursor pagination limits).
- **SQL:** all database access goes through Drizzle ORM parameterised queries; no raw SQL
  string interpolation of user input exists. Migrations are static SQL files shipped with the app.
- **Provider payloads are untrusted:** Helius and Birdeye responses are treated as unknown JSON
  and defensively narrowed in the parser/adapters (missing or malformed fields are skipped or
  mapped to `unknown`); synthetic parser ignores non-fixture payloads. Numeric conversion uses
  safe helpers (`Number.isFinite`, string decimal parsing, bigint raw amounts).
- **XSS:** React escapes all rendered text; there is no `dangerouslySetInnerHTML`, no
  `innerHTML`, no user-supplied HTML/Markdown rendering. User-provided strings (profile names,
  portfolio names, watchlist labels/notes) are validated, length-limited and rendered as text.
  The bubble map builds SVG through React elements, not raw HTML.
- **Redirects / SSRF:** no user-supplied URLs are fetched. Provider base URLs are constants.
  Search and scan inputs are addresses/strings only.

## 6. Rate limiting and abuse

`src/lib/api/guard.ts` implements a per-key, per-bucket fixed-window (60 s) counter in process
memory:

| Bucket | Default limit | Where |
| --- | --- | --- |
| `api` | 120/min per IP (`RATE_LIMIT_API_PER_MIN`) | Default for read routes |
| `scan` | 10/min per IP (`RATE_LIMIT_SCAN_PER_MIN`) | `POST /api/wallets/scan` |
| `write` | `max(api, 60)`/min per IP | Mutations (watchlist, alerts, portfolios, profiles, notifications) |
| `simulation` | `max(10, floor(api / 2))`/min per IP | `POST /api/simulations/run` |

- Exceeded limits return 429 with `code: "rate_limited"` and `Retry-After: 60`.
- Client key comes from the first `x-forwarded-for` entry, else `x-real-ip`, else `"local"`.
  On Vercel the platform sets these headers; outside a trusted proxy they are spoofable.
- **Limitations:** counters live in `globalThis` memory per process. On serverless or
  multi-instance deployments limits are approximate and reset on cold starts. There is no
  global/shared limiter, no per-wallet scan lock beyond job dedupe, and no bot/CAPTCHA challenge
  on scans. A shared store (Postgres/Redis) or platform WAF/rate limiting is required before
  exposing scans publicly at scale. `/api/jobs/run` is not subject to the limiter (protected by
  `CRON_SECRET`, and most severe abuse is bounded by the job `limit` of 25 per call and dedupe keys).
- Scan work is bounded by `MAX_SIGNATURES_PER_SCAN` (default 500) and provider page caps (5 x
  100 Helius) so a single scan cannot request unbounded history.

## 7. Data integrity and business-logic safety

- **Idempotent ingestion:** raw transactions, signatures, canonical events and coverage use
  unique keys and conflict-safe inserts, so re-scans and retries never duplicate events.
- **Immutable calls:** calls are inserted once (`ON CONFLICT DO NOTHING` on `dedupe_key`),
  lifecycle events are append-only (`call_events.seq`), and evidence is write-once. Losing
  calls and their negative outcomes are retained and shown (covered by e2e). Outcome rows are
  updated in place only to reflect the latest evaluation of the same call; call identity,
  trigger, evidence and rule version never change.
- **Deterministic scoring/simulation:** scores and simulations are computed server-side from
  persisted snapshots; the UI cannot alter them. Stored call profiles snapshot execution
  assumptions so later edits do not rewrite history. Version ids (`scores@1.0.0`,
  `call-eval@1.0.0`, etc.) are persisted with results.
- **Synthetic honesty:** the synthetic label and disclaimer are carried in every API `meta`
  and shown on pages; the registry falls back to synthetic loudly if live keys are missing.
- **No price/safety implications:** Insider Coins / Top Coins show risk flags and separate raw
  wallet counts from independent cluster counts; "Insider Candidate" is a behavioural label
  with explicit disclaimers.

## 8. Threat model summary

| Threat | Current mitigation | Residual risk |
| --- | --- | --- |
| Cookie theft/guessing | UUIDv4 (122 random bits), httpOnly, sameSite=lax, secure in prod | Bearer-only identity; no device binding or revocation; acceptable only because no sensitive account data exists |
| Cross-user data access via API | All personal queries scoped to cookie user; ownership tests | A bug in a future route could omit scoping; keep using the route guard's `user` and add tests |
| Rate-limit bypass / scan flood | Per-IP buckets, scan cap, job dedupe | Per-process memory limiter; spoofable IP headers without trusted proxy; no CAPTCHA |
| Cron endpoint abuse | `CRON_SECRET` required in production; 401 otherwise; job `limit` <= 25 | Secret comparison not constant-time (low practical risk); unset secret in non-prod is open by design |
| Provider key leakage | Server env only; never in responses/UI; error notes omit URL/keys | Outbound URLs include the Helius key in the query string - avoid logging full request URLs at platform/proxy level |
| Malicious/malformed provider data | Defensive parsing, conservative classification, unknown events lower coverage, no code eval | A compromised provider could feed misleading prices/transactions; single-source live data has no second-source reconciliation |
| XSS via user input | React escaping, no raw HTML, length limits | Dependency vulnerability would require prompt upgrade |
| SQL injection | Drizzle parameterised queries only | Keep raw SQL out of handlers |
| Data poisoning / fake calls | Calls immutable, dedupe keys deterministic, rules versioned; source labelled | Anyone running a public deployment with open scans can cause synthetic/shared index writes only through provider data; live mode trust depends on providers |
| Data loss / retention | Postgres persistence; `.pgdata` local driver not for production | Anonymous identity data is unrecoverable if cookies are lost; no pruning/retention policy yet |
| DoS via expensive scans/simulations | Per-IP limits, bounded signature caps, bounded simulation point counts | Synchronous scans can be slow on large live wallets; serverless timeouts apply |

## 9. Deployment hardening checklist (Vercel / managed Postgres)

1. Set `DATABASE_URL` to managed Postgres (PGlite cannot run on serverless filesystems);
   enforce TLS (`sslmode=require`) and least-privilege DB credentials.
2. Set `CRON_SECRET` (long random value) and confirm Vercel Cron invokes `/api/jobs/run` with
   the matching Authorization header. Do not expose `/api/jobs/run` through any rewrite that
   strips authorization.
3. Only set `DATA_SOURCE=live` with `HELIUS_API_KEY` and `BIRDEYE_API_KEY` after validating the
   providers (see [PROVIDER_MATRIX.md](PROVIDER_MATRIX.md)); otherwise leave unset for synthetic.
4. Keep provider/DB keys out of client-exposed env and avoid logging request URLs (Helius key
   is a query parameter). Review Vercel function logs retention.
5. Put a platform WAF/bot protection and/or shared-store rate limiter in front of
   `POST /api/wallets/scan`; tune `RATE_LIMIT_*` and `MAX_SIGNATURES_PER_SCAN`.
6. Add security headers at the platform/reverse-proxy level (HSTS, `X-Content-Type-Options`,
   frame-ancestors); Next's defaults apply otherwise.
7. Replace the anonymous cookie identity with a real authentication provider before storing
   anything sensitive or offering cross-device accounts; add session revocation, cleanup of
   orphaned personal rows, and audit logging (`audit_logs` table is ready but unused).
8. Add database backups and a retention/deletion policy for raw provider payloads.
9. Run `npm test`, `npm run typecheck`, `npm run build` and `npm run test:e2e` in CI on every
   change; monitor 429/401/5xx rates and job `dead` rows after launch.

## 10. Reporting

This is a local MVP repository with no production deployment or security contact. When a
deployment exists, replace this section with the operator's vulnerability disclosure contact
and process.
