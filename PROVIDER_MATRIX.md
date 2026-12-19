# Provider Matrix

Alpha Hunter reaches on-chain and market data only through the `ProviderSet` boundary in
`src/lib/providers/types.ts`:

```ts
interface ProviderSet {
  source: "synthetic" | "live";
  history: TransactionHistoryProvider;  // raw transactions + coverage for a wallet
  parser: TransactionParser;            // raw transaction -> canonical wallet events
  market: MarketDataProvider;           // metadata + time-aware price/liquidity lookup
  quote: SwapQuoteProvider;             // optional live swap route quote (unused in MVP)
}
```

No engine, service or UI component calls a provider directly. `getProviderSet()` in
`src/lib/providers/registry.ts` resolves the active set from `DATA_SOURCE`, `HELIUS_API_KEY` and
`BIRDEYE_API_KEY`.

## 1. Selection, fallback and labelling

| `DATA_SOURCE` | `HELIUS_API_KEY` | `BIRDEYE_API_KEY` | Active provider set | Reported `mode` | `liveReason` |
| --- | --- | --- | --- | --- | --- |
| unset / `synthetic` | any | any | synthetic | `synthetic` | key note if any missing, else `null` |
| `live` | set | set | live (Helius + Birdeye) | `live` | `null` |
| `live` | missing | set | synthetic (fallback) | `synthetic` | "HELIUS_API_KEY is not configured (transaction history unavailable)." |
| `live` | set | missing | synthetic (fallback) | `synthetic` | "BIRDEYE_API_KEY is not configured (historical prices unavailable)." |
| `live` | missing | missing | synthetic (fallback) | `synthetic` | "HELIUS_API_KEY and BIRDEYE_API_KEY are not configured." |

- Both keys are required for live mode; there is no third history or price provider.
- Fallback is never silent: every API response `meta` includes `dataSource`, `dataSourceLabel`,
  `dataSourceDisclaimer`, `liveAvailable`, `liveReason`; pages show a data-source banner/badge;
  `/settings` and `GET /api/me` expose the resolved status. Coverage notes on synthetic data also
  tell the user live keys are needed to scan arbitrary mainnet wallets.
- The registry returns the live provider set only when `DATA_SOURCE=live` *and* both keys exist.
- Keys are server-only environment variables; nothing is exposed to the client bundle.

## 2. Provider matrix

| Capability | Synthetic (default) | Live (opt-in) | Notes |
| --- | --- | --- | --- |
| History | `SyntheticHistoryProvider` (`synthetic-fixture`), serves the deterministic world anchored at boot time | `HeliusHistoryProvider` (`helius-enhanced`) | Same interface: newest-first raw transactions, `maxSignatures`, optional `sinceTs`, `CoverageBase`, `entity` |
| Parsing | `SyntheticTransactionParser` reads fixture payloads only; ignores anything else | `HeliusTransactionParser` (`helius-enhanced-parser@1.0.0`), best-effort classifier | Unclassifiable live transactions become `unknown`, never guessed swaps |
| Market data | `SyntheticMarketProvider`, deterministic per-token price/liquidity curve + metadata | `BirdeyeMarketProvider` (`birdeye`), `/defi/history_price` + `/defi/token_overview` | Time-aware lookup: price at or before timestamp, never future |
| Swap quote | `NullSwapQuoteProvider` | `NullSwapQuoteProvider` (`no-live-quotes`) | Interface reserved; no route-quote integration yet |
| Network calls | None | Helius + Birdeye only | All live calls use built-in `fetch`, abort timeouts |
| Tested against real API | Yes (unit + integration + e2e) | **No** - mock HTTP only | See section 6 |

## 3. Synthetic providers

Source: `src/lib/providers/synthetic/world.ts` and `src/lib/providers/synthetic/provider.ts`.

- **World:** 21 fixture entities (19 trading wallets + 2 funding sources), 14 tokens
  (`ALPHA`, `BETA`, `GAMMA`, `DELTA`, `EPSILON`, `ZETA`, `ETA`, `THETA`, `IOTA`, `KAPPA`,
  `LAMBDA`, `MU`, `NU`, `XI`), ~988 canonical events, deterministic price and liquidity curves
  computed relative to a boot-time anchor.
- **Addresses:** deterministic valid base58 addresses derived from SHA-256 of role/key, e.g.
  Orion `BrUsGAt6Txk2r5w8D2tUYCL5pEvnw9xJs5cU7eKMPUFM`. They are fixtures, not real wallets.
- **Archetypes exercised:** consistent trader (Orion, Nova), high-win-rate/negative-PnL (Vega),
  unrealized-heavy holder (Atlas), transfer-in unknown basis (Lumen), dust trader (Dust), sniper
  (Falcon), high-frequency automated (Pulse), partial history `gap` (signature coverage 0.55,
  truncated/missing range), scaled exits (Prism), airdrop recipient (Echo), liquidity provider
  (Harbor), early-launch candidates North/South/East (shared funder Conduit) and Wren/Kestrel
  (shared funder Meridian), one-hit wonder (Titan), rugged bag holder (Quark, token DELTA),
  plus the two funding sources with no observable trading.
- **Coverage behaviour:** `gap` carries provider truncation and missing range metadata; other
  wallets report full synthetic coverage. Unknown addresses return `known: false` with an empty
  coverage note; the scan then completes as `partial` with no fabricated analytics.
- **Prices:** `makePriceAt`/`liquidityAt` produce per-token curves over token age in hours,
  including peaks and, for `DELTA`, a rug (liquidity collapse). `createLookup(mints, fromTs,
  toTs)` builds the same `buildSeriesLookup` binary-search lookup used by live data.
- **Limits:** synthetic history honours `maxSignatures` and `sinceTs` like the interface
  requires, but it is an in-memory fixture: it is not a substitute for live validation.

## 4. Live providers (opt-in, unvalidated against production keys)

Source: `src/lib/providers/live.ts`. Written against the providers' publicly documented APIs;
they have been exercised only against mocked HTTP responses in `tests/providers.test.ts`.

### 4.1 Helius - transaction history (`HeliusHistoryProvider`)

| Aspect | Implementation |
| --- | --- |
| Endpoint | `GET https://api.helius.xyz/v0/addresses/{address}/transactions` |
| Auth | `api-key=<HELIUS_API_KEY>` query parameter |
| Paging | `limit=100`; subsequent pages use `before=<last signature of previous page>`; newest first |
| Page cap | `maxPages = 5` (500 transactions hard ceiling) |
| Request cap | `maxSignatures = max(1, min(request.maxSignatures, 500))`; `MAX_SIGNATURES_PER_SCAN` env default 500 |
| Filtering | duplicates by `signature` skipped; `sinceTs` drops older transactions (does not stop paging) |
| Timeout | 15 s per request (`AbortController`) |
| Failure handling | network error, non-2xx, or non-array body adds a note and returns whatever was fetched so far (`known: transactions.length > 0`); no exception escapes |
| Truncation | `truncated = true` when the cap is reached with more results remaining; note "History truncated at N signatures by the provider/scan cap."; missing range `{ fromTs: 0, toTs: earliest indexed, reason }` |
| Coverage | `signatureCoverage = 0.6` when truncated, `0.9` when any transactions were returned, `0` when none; `missingRanges` populated only when truncated; notes include indexed window |
| Empty result | note "Helius returned no transactions for this address (it may be a fresh or non-existent account)." |
| Entity info | none (`entity: null`) |

Note on the coverage values: the live adapter deliberately does not claim 100% coverage because
Helius enhanced history may lag or omit transactions; 0.9 (untruncated) / 0.6 (truncated) feed the
coverage formula in [DATA_DICTIONARY.md](DATA_DICTIONARY.md#34-coverage-coveragesummary). Any
wallet with a truncation note is flagged partial and receives score caps.

### 4.2 Helius - canonical parser (`HeliusTransactionParser`, version `helius-enhanced-parser@1.0.0`)

Best-effort classifier of Helius Enhanced Transaction objects; reads `signature`, `slot`,
`timestamp`, `type`, `source`, `fee`, `feePayer`, `tokenTransfers` and `nativeTransfers` (it does
not rely on decoded `events.swap` fields):

- **Deltas:** token deltas are computed from `tokenTransfers` entries involving the requested
  wallet (inbound adds to the mint delta with the sender as counterparty, outbound subtracts with
  the recipient as counterparty). Raw amounts are `abs(tokenAmount) * 1e6` (the adapter assumes
  6 decimals - Helius `tokenAmount` is UI-scaled; tokens with other decimals are a known risk).
  WSOL (`So111...112`) legs are ignored. Native SOL in/out sums `nativeTransfers` for the wallet.
- **Fees:** `feeLamports = fee` when `feePayer === wallet`, else `"0"`. `priorityFeeLamports` is
  always `null` in the live parser (not extracted from payload metadata).
- **Swap classification:** if the wallet has a positive non-WSOL token delta and also a negative
  token delta, an outgoing SOL leg, or a decoded swap event, a `swap_buy` is emitted for the
  largest acquired mint (SOL value = SOL sent out, else `"0"`; confidence 0.75). If a negative
  token delta is also present, a companion `swap_sell` is emitted for the largest sold mint with
  `solLamports: "0"` (token-to-token sells have no SOL proceeds recorded; confidence 0.6).
  Otherwise, a negative delta with an offsetting token/SOL inflow, swap event or `type: "SWAP"`
  yields `swap_sell` with `solLamports` = SOL received (confidence 0.75).
- **Transfers:** remaining positive deltas become `token_transfer_in` per mint, remaining negative
  deltas become `token_transfer_out` per mint (confidence 0.85), each with counterparty and fee.
  Without swaps, positive net SOL (minus fee) becomes `sol_transfer_in` and net outgoing SOL
  becomes `sol_transfer_out` (confidence 0.9) with the counterparty from the first matching
  native transfer.
- **Unknown:** if nothing was classified and `type` is neither `TRANSFER` nor empty, a single
  `unknown` event (confidence 0.2) is emitted. Malformed payloads or missing signature return no
  events. Mint/burn/airdrop/liquidity/program calls are not specifically classified by the live
  parser (they fall through to `unknown` or transfer heuristics).
- **Prices:** `priceUsd` and `solPriceUsd` are always `null` from the live parser - historical USD
  prices come from the Birdeye market lookup. Trades the accounting engine cannot price are
  skipped / flagged (`missing_price_at_trade`, `missing_sol_price`) rather than guessed.

**Caveats:** Helius payload variants are numerous, and the adapter is intentionally simple. It
assumes 6 token decimals for transfers, does not decode priority fees, does not distinguish
airdrop/mint/liquidity events, and records token-to-token swaps with only one side valued in
SOL. These limitations lower classification/price coverage and are visible in the coverage
fields; they have not been calibrated against real mainnet responses in this environment.
Validate and extend the parser with recorded payloads before production use.

### 4.3 Birdeye - market data (`BirdeyeMarketProvider`)

| Aspect | Implementation |
| --- | --- |
| Base URL | `https://public-api.birdeye.so` |
| Auth headers | `X-API-KEY: <BIRDEYE_API_KEY>`, `x-chain: solana`, `accept: application/json` |
| Token metadata | `GET /defi/token_overview?address={mint}` -> `symbol`, `name`, `decimals` (defaults 6); `launchTime`/`deployer` null |
| Historical prices | `GET /defi/history_price?address={mint}&address_type=token&type={candle}&time_from={start}&time_to={end}` |
| Candle interval | span > 30 days -> `1D`; > 3 days -> `1H`; > 6 hours -> `15m`; else `5m` |
| Time window | `start = max(0, fromTs - 3600)`, `end = max(start + 3600, min(now, toTs + 3600))` |
| Liquidity | from the **current** `token_overview` field `liquidity` (USD), attached to every historical price point for that mint |
| Timeout | 12 s per request; per-mint failures are caught and counted |
| Failure handling | non-2xx / `success: false` / parse errors -> `null`; `createLookup` continues per mint and reports `x/y mints resolved; n failed` in the lookup description |
| Coverage gap | Liquidity is not historical pool depth. Impact, capacity and exit-liquidity checks in live mode therefore use today's liquidity for past prices - approximate by construction and stated in the lookup description |

Price lookup semantics (`buildSeriesLookup`): points sorted ascending by `ts`; `priceAt(mint, ts)`
returns the latest point with `point.ts <= ts` via binary search (never forward-looking);
`latest(mint)` is the last point; `series(mint, from, to, maxPoints)` evenly subsamples to at most
`maxPoints` (default 120).

### 4.4 Swap quotes (`NullSwapQuoteProvider`)

Both modes use `NullSwapQuoteProvider`. No Jupiter/route quote integration exists in the MVP;
simulation uses the constant-product impact approximation on the market lookup instead (see
[SIMULATION_METHODOLOGY.md](SIMULATION_METHODOLOGY.md)).

## 5. Cost, rate-limit and operational policy

- **No live spend by default.** Live mode requires explicit `DATA_SOURCE=live` *and* both keys.
- **Provider call volume per scan (live):** up to 5 Helius requests (500 transactions) plus, per
  distinct mint touched by analysis/window, 1 Birdeye history request and 1 overview request per
  lookup build. No caching layer separate from the app's own shared index (`raw_transactions`,
  `wallet_analytics_snapshots`, 15-minute live freshness TTL) and `background_jobs` dedupe.
- **Application-level limits:** per-IP scan rate limit `RATE_LIMIT_SCAN_PER_MIN` (default 10/min,
  in-memory per process), general API `RATE_LIMIT_API_PER_MIN` (default 120/min). These are
  best-effort and not a substitute for provider-side quotas.
- **Provider plan limits are unknown here.** Helius and Birdeye plan quotas, historical depth,
  enhanced-transaction availability, and redistribution/display terms were not verified against
  operator accounts. Confirm them before enabling live mode publicly; adjust
  `MAX_SIGNATURES_PER_SCAN` and rate limits accordingly.
- **Observability:** scan jobs record step timings/notes; coverage notes carry provider failure
  messages; lookup `description` strings are surfaced in diagnostics. The `provider_requests`
  table exists in the schema but the live adapters do not currently write to it.
- **Secrets:** keys are read only from `process.env` on the server. They are never returned in
  API payloads or rendered in pages; `liveReason` only states which key is missing.

## 6. Verification status and risks

| Provider | Tested | How | Not verified |
| --- | --- | --- | --- |
| Synthetic history/market/parser | Yes | `tests/providers.test.ts` ("synthetic providers"), `tests/synthetic.test.ts`, all integration/e2e suites | n/a |
| Registry / fallback / labels | Yes | `tests/providers.test.ts` ("provider registry and data-source resolution") | Real env combinations on Vercel |
| Helius history | Partial | Mocked `fetch`: paging with `before`, de-duplication, truncation, short pages, `sinceTs`, HTTP/network failures | Real endpoint schema, pagination edge cases, rate limits, latency, plan limits |
| Helius parser | Partial | Mocked payload classification for swaps/transfers/SOL movements/unknowns | Full variety of real Enhanced Transaction payloads; classification rate on real wallets |
| Birdeye market | Partial | Mocked `fetch`: metadata mapping, header presence, history parsing, partial failures | Real candle shapes/intervals, token overview fields, historical availability, rate limits |
| Swap quotes | n/a | Always null | Any quote-based simulation |

Recommended validation before any public live deployment:

1. Record anonymized real Helius/Birdeye responses as fixtures and add parser/market tests.
2. Compare coverage, classification rate and accounting outputs against a manually reconciled
   wallet; adjust the conservative coverage constants only with evidence.
3. Confirm provider plan limits and terms; add a persistent provider-request log and alerting.
4. Re-run the full Vitest + Playwright suites with live keys against a staging database before
   switching `DATA_SOURCE=live` for users.
