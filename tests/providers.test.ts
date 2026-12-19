import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BirdeyeMarketProvider,
  HeliusHistoryProvider,
  HeliusTransactionParser,
  createLiveProviderSet,
} from "@/lib/providers/live";
import {
  NullSwapQuoteProvider,
  SyntheticHistoryProvider,
  SyntheticMarketProvider,
  SyntheticTransactionParser,
  createSyntheticProviderSet,
} from "@/lib/providers/synthetic/provider";
import { buildWorld, configureSyntheticWorld, resetSyntheticWorldCache } from "@/lib/providers/synthetic/world";
import {
  getDataSourceStatus,
  getProviderSet,
  isSyntheticMode,
  liveAvailability,
  requestedMode,
} from "@/lib/providers/registry";
import type { RawTransactionRecord, NormalizedEvent } from "@/lib/domain/types";

const ANCHOR = 1_730_000_000;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("synthetic providers", () => {
  const world = buildWorld(ANCHOR);
  const orion = world.walletByName.get("orion")!;
  const gap = world.walletByName.get("gap")!;

  it("creates a synthetic provider set explicitly labelled synthetic", async () => {
    const set = createSyntheticProviderSet();
    expect(set.source).toBe("synthetic");
    expect(set.history.kind).toBe("synthetic");
    expect(set.market.kind).toBe("synthetic");
    expect(await new NullSwapQuoteProvider().getQuote()).toBeNull();
  });

  it("returns known:false for wallets outside the fixture and supports arbitrary valid addresses", async () => {
    const history = new SyntheticHistoryProvider(() => world);
    const res = await history.fetchWalletHistory("11111111111111111111111111111111", { maxSignatures: 500 });
    expect(res.known).toBe(false);
    expect(res.transactions).toEqual([]);
    expect(res.entity).toBeNull();
    expect(res.coverage.signaturesInspected).toBe(0);
    expect(res.coverage.notes[0]).toMatch(/not part of the synthetic fixture/);
  });

  it("returns raw transactions newest-first, scoped to the requested wallet, with coverage", async () => {
    const history = new SyntheticHistoryProvider(() => world);
    const res = await history.fetchWalletHistory(orion.address, { maxSignatures: 500 });
    expect(res.known).toBe(true);
    expect(res.entity).toMatchObject({ label: orion.label, entityType: "wallet" });
    expect(res.transactions.length).toBeGreaterThan(0);

    // Newest-first ordering and unique signatures.
    for (let i = 1; i < res.transactions.length; i++) {
      expect(res.transactions[i]!.blockTime).toBeLessThanOrEqual(res.transactions[i - 1]!.blockTime);
    }
    expect(new Set(res.transactions.map((t) => t.signature)).size).toBe(res.transactions.length);

    // Parser keeps only events belonging to the requested wallet.
    const parser = new SyntheticTransactionParser();
    const parsed = res.transactions.flatMap((tx) => parser.parse(tx, orion.address));
    expect(parsed.length).toBe((world.eventsByWallet.get(orion.address) ?? []).length);
    for (const e of parsed) expect(e.wallet).toBe(orion.address);
    // Parsing for a different wallet from the same raw transaction yields only that wallet's events.
    const forVega = res.transactions.flatMap((tx) => parser.parse(tx, world.walletByName.get("vega")!.address));
    for (const e of forVega) expect(e.wallet).toBe(world.walletByName.get("vega")!.address);

    expect(res.coverage.signaturesInspected).toBe(res.transactions.length);
    expect(res.coverage.providerTruncated).toBe(false);
    expect(res.coverage.signatureCoverage).toBe(1);
  });

  it("caps results at maxSignatures and marks coverage truncated, and honours sinceTs", async () => {
    const history = new SyntheticHistoryProvider(() => world);
    const capped = await history.fetchWalletHistory(orion.address, { maxSignatures: 3 });
    expect(capped.transactions).toHaveLength(3);
    expect(capped.coverage.providerTruncated).toBe(true);
    expect(capped.coverage.signaturesInspected).toBe(3);
    expect(capped.coverage.notes.some((n) => /truncated/i.test(n))).toBe(true);

    const all = await history.fetchWalletHistory(orion.address, { maxSignatures: 500 });
    const cutoff = all.transactions[Math.floor(all.transactions.length / 2)]!.blockTime;
    const recent = await history.fetchWalletHistory(orion.address, { maxSignatures: 500, sinceTs: cutoff });
    expect(recent.transactions.length).toBeLessThan(all.transactions.length);
    expect(recent.transactions.every((t) => t.blockTime >= cutoff)).toBe(true);
  });

  it("preserves partial-coverage metadata for the gap wallet and funding-source entity types", async () => {
    const history = new SyntheticHistoryProvider(() => world);
    const gapRes = await history.fetchWalletHistory(gap.address, { maxSignatures: 500 });
    expect(gapRes.coverage.signatureCoverage).toBeCloseTo(0.55, 5);
    expect(gapRes.coverage.providerTruncated).toBe(true);
    expect(gapRes.coverage.missingRanges.length).toBeGreaterThan(0);

    const conduit = world.walletByName.get("conduit")!;
    const funding = await history.fetchWalletHistory(conduit.address, { maxSignatures: 500 });
    expect(funding.known).toBe(true);
    expect(funding.entity!.entityType).toBe("funding_source");
  });

  it("ignores payloads that are not synthetic events", () => {
    const parser = new SyntheticTransactionParser();
    const raw: RawTransactionRecord = {
      chain: "solana",
      signature: "abc",
      slot: 1,
      blockTime: ANCHOR,
      source: "test",
      payload: { events: [{ wallet: orion.address }] },
    };
    expect(parser.parse(raw, orion.address)).toEqual([]);
    expect(parser.parse({ ...raw, payload: null }, orion.address)).toEqual([]);
  });

  it("serves token metadata and time-aware prices from the fixture market model", async () => {
    const market = new SyntheticMarketProvider(() => world);
    const alpha = world.tokenByKey.get("alpha")!;
    const meta = await market.getTokenMeta(alpha.mint);
    expect(meta).toMatchObject({ mint: alpha.mint, symbol: "ALPHA", name: "Alpha Net", decimals: 6, source: "synthetic-market" });
    expect(meta!.launchTime).toBe(alpha.launchTime);
    expect(await market.getTokenMeta("11111111111111111111111111111111")).toBeNull();

    const lookup = await market.createLookup([alpha.mint], alpha.launchTime, ANCHOR);
    expect(lookup.description).toMatch(/Synthetic analytic price model/);
    const p = lookup.priceAt(alpha.mint, ANCHOR);
    expect(p).not.toBeNull();
    expect(p!.source).toBe("synthetic");
    expect(Number(p!.priceUsd)).toBeGreaterThan(0);
    expect(Number(p!.liquidityUsd)).toBeGreaterThan(0);
    expect(lookup.priceAt("11111111111111111111111111111111", ANCHOR)).toBeNull();
    expect(lookup.series(alpha.mint, alpha.launchTime + 1000, alpha.launchTime + 3600 + 1000, 10).length).toBeLessThanOrEqual(10);
    expect(lookup.series("11111111111111111111111111111111", 0, ANCHOR, 10)).toEqual([]);
  });
});

describe("provider registry and data-source resolution", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("DATA_SOURCE", "");
    vi.stubEnv("HELIUS_API_KEY", "");
    vi.stubEnv("BIRDEYE_API_KEY", "");
    resetSyntheticWorldCache();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    resetSyntheticWorldCache();
  });

  it("defaults to the clearly labelled synthetic dataset when nothing is configured", async () => {
    expect(requestedMode()).toBe("synthetic");
    expect(liveAvailability()).toEqual({ available: false, reason: expect.stringMatching(/HELIUS_API_KEY and BIRDEYE_API_KEY/) });
    const status = getDataSourceStatus();
    expect(status.mode).toBe("synthetic");
    expect(status.label).toMatch(/Synthetic dataset/);
    expect(status.disclaimer).toMatch(/not live on-chain or market data/);
    expect(isSyntheticMode()).toBe(true);
    expect((await getProviderSet()).source).toBe("synthetic");
  });

  it("reports each missing live key explicitly", () => {
    vi.stubEnv("HELIUS_API_KEY", "h-test");
    expect(liveAvailability()).toMatchObject({ available: false, reason: expect.stringMatching(/BIRDEYE_API_KEY is not configured/) });
    vi.stubEnv("HELIUS_API_KEY", "");
    vi.stubEnv("BIRDEYE_API_KEY", "b-test");
    expect(liveAvailability()).toMatchObject({ available: false, reason: expect.stringMatching(/HELIUS_API_KEY is not configured/) });
    vi.stubEnv("HELIUS_API_KEY", "h-test");
    expect(liveAvailability()).toEqual({ available: true, reason: null });
  });

  it("falls back to synthetic (and says so) when live mode is requested without keys", async () => {
    vi.stubEnv("DATA_SOURCE", "live");
    expect(requestedMode()).toBe("live");
    const status = getDataSourceStatus();
    expect(status.mode).toBe("synthetic");
    expect(status.requestedMode).toBe("live");
    expect(status.liveAvailable).toBe(false);
    expect(status.liveReason).toMatch(/not configured/);
    expect(isSyntheticMode()).toBe(true);
    expect((await getProviderSet()).source).toBe("synthetic");
  });

  it("uses the live provider set only when DATA_SOURCE=live and both keys exist", async () => {
    vi.stubEnv("DATA_SOURCE", "live");
    vi.stubEnv("HELIUS_API_KEY", "h-test");
    vi.stubEnv("BIRDEYE_API_KEY", "b-test");
    const status = getDataSourceStatus();
    expect(status.mode).toBe("live");
    expect(status.label).toMatch(/Live providers/);
    expect(status.disclaimer).toMatch(/may be delayed, incomplete, or misclassified/);
    expect(isSyntheticMode()).toBe(false);
    const set = await getProviderSet();
    expect(set.source).toBe("live");
    expect(set.history.kind).toBe("helius");
    expect(set.market.kind).toBe("birdeye");
  });

  it("stays synthetic when keys exist but live mode was not requested", async () => {
    vi.stubEnv("DATA_SOURCE", "");
    vi.stubEnv("HELIUS_API_KEY", "h-test");
    vi.stubEnv("BIRDEYE_API_KEY", "b-test");
    expect(requestedMode()).toBe("synthetic");
    expect(liveAvailability().available).toBe(true);
    expect(getDataSourceStatus().mode).toBe("synthetic");
    expect((await getProviderSet()).source).toBe("synthetic");
  });
});

describe("Helius live adapter (mocked HTTP, no network)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("paginates with the before cursor, de-duplicates signatures and marks truncation", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({ signature: `p1-${String(i).padStart(3, "0")}`, slot: 1000 - i, timestamp: ANCHOR - i * 10 }));
    // Second page repeats p1-000 (duplicate) then continues with new signatures.
    const page2 = [
      { signature: "p1-000", slot: 900, timestamp: ANCHOR - 5000 },
      ...Array.from({ length: 99 }, (_, i) => ({ signature: `p2-${String(i).padStart(3, "0")}`, slot: 899 - i, timestamp: ANCHOR - 2000 - i * 10 })),
    ];
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      return jsonResponse(url.includes("before=") ? page2 : page1);
    });

    const provider = new HeliusHistoryProvider("secret-key", 3);
    const res = await provider.fetchWalletHistory("11111111111111111111111111111111", { maxSignatures: 150 });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("/v0/addresses/11111111111111111111111111111111/transactions");
    expect(calls[0]).toContain("api-key=secret-key");
    expect(calls[0]).toContain("limit=100");
    expect(calls[0]).not.toContain("before=");
    expect(calls[1]).toContain("before=p1-099");

    expect(res.known).toBe(true);
    expect(res.transactions).toHaveLength(150);
    expect(new Set(res.transactions.map((t) => t.signature)).size).toBe(150);
    expect(res.transactions[0]!.blockTime).toBe(ANCHOR);
    expect(res.coverage.providerTruncated).toBe(true);
    expect(res.coverage.signatureCoverage).toBeLessThan(1);
    expect(res.coverage.signaturesInspected).toBe(150);
    expect(res.coverage.missingRanges.length).toBe(1);
    expect(res.coverage.notes.some((n) => /truncated/i.test(n))).toBe(true);
  });

  it("stops on short pages and applies the sinceTs filter", async () => {
    const calls: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      calls.push({ url: String(input) });
      return jsonResponse([
        { signature: "s3", slot: 3, timestamp: ANCHOR - 30 },
        { signature: "s2", slot: 2, timestamp: ANCHOR - 20 },
        { signature: "s1", slot: 1, timestamp: ANCHOR - 10 },
      ]);
    });
    const provider = new HeliusHistoryProvider("k", 5);
    const res = await provider.fetchWalletHistory("11111111111111111111111111111111", { maxSignatures: 100, sinceTs: ANCHOR - 20 });
    expect(calls).toHaveLength(1); // short page stops pagination
    // s3 is older than sinceTs and filtered out; s2 sits on the boundary and is kept.
    expect(res.transactions.map((t) => t.signature)).toEqual(["s2", "s1"]);
    expect(res.transactions.every((t) => t.blockTime >= ANCHOR - 20)).toBe(true);
    expect(res.coverage.providerTruncated).toBe(false);
    expect(res.coverage.signatureCoverage).toBeCloseTo(0.9, 5);
  });

  it("returns partial results with notes on HTTP errors and network failures", async () => {
    vi.stubGlobal("fetch", async () => new Response("rate limited", { status: 429 }));
    const provider = new HeliusHistoryProvider("k");
    const limited = await provider.fetchWalletHistory("11111111111111111111111111111111", { maxSignatures: 10 });
    expect(limited.transactions).toEqual([]);
    expect(limited.known).toBe(false);
    expect(limited.coverage.notes.some((n) => /HTTP 429/.test(n))).toBe(true);

    vi.stubGlobal("fetch", async () => {
      throw new Error("socket hang up");
    });
    const failed = await provider.fetchWalletHistory("11111111111111111111111111111111", { maxSignatures: 10 });
    expect(failed.transactions).toEqual([]);
    expect(failed.coverage.notes.some((n) => /Helius request failed: socket hang up/.test(n))).toBe(true);

    // First page ok, second page fails -> keep first page results and report the gap.
    let call = 0;
    vi.stubGlobal("fetch", async () => {
      call += 1;
      if (call === 1) {
        return jsonResponse(Array.from({ length: 100 }, (_, i) => ({ signature: `ok-${i}`, slot: 100 - i, timestamp: ANCHOR - i })));
      }
      return new Response("boom", { status: 500 });
    });
    const partial = await provider.fetchWalletHistory("11111111111111111111111111111111", { maxSignatures: 150 });
    expect(partial.transactions).toHaveLength(100);
    expect(partial.known).toBe(true);
    expect(partial.coverage.notes.some((n) => /HTTP 500/.test(n))).toBe(true);
  });

  it("classifies swaps, transfers, SOL movements and unknown payloads conservatively", () => {
    const parser = new HeliusTransactionParser();
    const wallet = "111111111111111111111111111112";
    const mint = "So11111111111111111111111111111111111111112"; // any mint string works for classification
    const otherMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
    const base = { slot: 42, fee: 5000, feePayer: wallet, source: "RAYDIUM", timestamp: ANCHOR };
    const mk = (tx: Record<string, unknown>): RawTransactionRecord => ({
      chain: "solana",
      signature: String(tx.signature ?? "sig"),
      slot: 42,
      blockTime: ANCHOR,
      source: "helius-enhanced",
      payload: { ...base, ...tx },
    });

    // Buy with SOL: receives token, sends SOL.
    const buy = parser.parse(
      mk({
        signature: "buy",
        type: "SWAP",
        tokenTransfers: [{ fromUserAccount: "pool", toUserAccount: wallet, mint: otherMint, tokenAmount: 2.5 }],
        nativeTransfers: [{ fromUserAccount: wallet, toUserAccount: "pool", amount: 1_000_000_000 }],
      }),
      wallet,
    );
    expect(buy).toHaveLength(1);
    expect(buy[0]).toMatchObject({
      type: "swap_buy",
      mint: otherMint,
      tokenAmountRaw: "2500000",
      tokenDecimals: 6,
      solLamports: "1000000000",
      feeLamports: "5000",
      dex: "RAYDIUM",
      counterparty: "pool",
      confidence: 0.75,
    });
    expect(buy[0]!.wallet).toBe(wallet);

    // Sell for SOL: sends token, receives SOL.
    const sell = parser.parse(
      mk({
        signature: "sell",
        type: "SWAP",
        tokenTransfers: [{ fromUserAccount: wallet, toUserAccount: "pool", mint: otherMint, tokenAmount: 1 }],
        nativeTransfers: [{ fromUserAccount: "pool", toUserAccount: wallet, amount: 2_000_000_000 }],
      }),
      wallet,
    );
    expect(sell).toHaveLength(1);
    expect(sell[0]).toMatchObject({ type: "swap_sell", mint: otherMint, tokenAmountRaw: "1000000", solLamports: "2000000000", feeLamports: "5000", confidence: 0.75 });

    // Token-for-token swap yields both a buy and a sell leg.
    const tokenSwap = parser.parse(
      mk({
        signature: "tokswap",
        type: "SWAP",
        tokenTransfers: [
          { fromUserAccount: "pool", toUserAccount: wallet, mint: otherMint, tokenAmount: 3 },
          { fromUserAccount: wallet, toUserAccount: "pool", mint: "MintB", tokenAmount: 2 },
        ],
      }),
      wallet,
    );
    expect(tokenSwap.map((e) => e.type)).toEqual(["swap_buy", "swap_sell"]);
    expect(tokenSwap[1]!.eventIndex).toBe(1);

    // Plain token receipt is a transfer, not a buy.
    const transferIn = parser.parse(mk({ signature: "tin", type: "TRANSFER", tokenTransfers: [{ fromUserAccount: "alice", toUserAccount: wallet, mint: otherMint, tokenAmount: 4 }] }), wallet);
    expect(transferIn).toHaveLength(1);
    expect(transferIn[0]).toMatchObject({ type: "token_transfer_in", tokenAmountRaw: "4000000", counterparty: "alice" });

    const transferOut = parser.parse(mk({ signature: "tout", type: "TRANSFER", tokenTransfers: [{ fromUserAccount: wallet, toUserAccount: "bob", mint: otherMint, tokenAmount: 4 }] }), wallet);
    expect(transferOut).toHaveLength(1);
    expect(transferOut[0]).toMatchObject({ type: "token_transfer_out", tokenAmountRaw: "4000000", counterparty: "bob" });

    // SOL transfer in: net received, fee paid by someone else -> feeLamports 0.
    const solIn = parser.parse(
      mk({ signature: "sin", type: "TRANSFER", feePayer: "someone-else", nativeTransfers: [{ fromUserAccount: "alice", toUserAccount: wallet, amount: 500_000_000 }] }),
      wallet,
    );
    expect(solIn).toHaveLength(1);
    expect(solIn[0]).toMatchObject({ type: "sol_transfer_in", solLamports: "500000000", counterparty: "alice" });

    // SOL transfer out: fee payer is the wallet, outgoing amount excludes its own fee in the event.
    const solOut = parser.parse(
      mk({ signature: "sout", type: "TRANSFER", nativeTransfers: [{ fromUserAccount: wallet, toUserAccount: "bob", amount: 500_000_000 }] }),
      wallet,
    );
    expect(solOut).toHaveLength(1);
    expect(solOut[0]).toMatchObject({ type: "sol_transfer_out", solLamports: "500000000", feeLamports: "5000", counterparty: "bob" });

    // Unclassifiable transaction becomes a low-confidence `unknown` event.
    const unknown = parser.parse(mk({ signature: "unk", type: "MINT_NFT" }), wallet);
    expect(unknown).toHaveLength(1);
    expect(unknown[0]).toMatchObject({ type: "unknown", confidence: 0.2, mint: null });

    // Missing/garbage payloads produce no events.
    expect(parser.parse({ ...mk({}), payload: null }, wallet)).toEqual([]);
    expect(parser.parse({ ...mk({}), payload: { nope: true } }, wallet)).toEqual([]);
  });

  it("creates a live provider set with both adapters and no quote source", () => {
    const set = createLiveProviderSet({ heliusApiKey: "h", birdeyeApiKey: "b" });
    expect(set.source).toBe("live");
    expect(set.history.name).toBe("helius-enhanced");
    expect(set.market.name).toBe("birdeye");
    expect(set.quote.name).toBe("no-live-quotes");
  });
});

describe("Birdeye live adapter (mocked HTTP, no network)", () => {
  it("loads token metadata and sends the API key and chain headers", async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      seen.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
      if (url.includes("/defi/token_overview")) {
        if (new URL(url).searchParams.get("address") === "MintA") {
          return jsonResponse({ success: true, data: { symbol: "ALPHA", name: "Alpha Net", decimals: 9, liquidity: 123456, price: 0.05 } });
        }
      }
      return jsonResponse({ success: false });
    }) as unknown as typeof fetch;
    const market = new BirdeyeMarketProvider("bird-key", fakeFetch);
    const meta = await market.getTokenMeta("MintA");
    expect(meta).toEqual({ mint: "MintA", symbol: "ALPHA", name: "Alpha Net", decimals: 9, launchTime: null, deployer: null, source: "birdeye" });
    expect(seen[0]!.url).toContain("https://public-api.birdeye.so/defi/token_overview?address=MintA");
    expect(seen[0]!.headers["X-API-KEY"]).toBe("bird-key");
    expect(seen[0]!.headers["x-chain"]).toBe("solana");
    // success:false -> null, non-ok -> null, thrown -> null
    expect(await market.getTokenMeta("MintB")).toBeNull();
    const failing = new BirdeyeMarketProvider("k", (async () => new Response("err", { status: 503 })) as unknown as typeof fetch);
    expect(await failing.getTokenMeta("MintA")).toBeNull();
    const throwing = new BirdeyeMarketProvider("k", (async () => {
      throw new Error("boom");
    }) as unknown as typeof fetch);
    expect(await throwing.getTokenMeta("MintA")).toBeNull();
  });

  it("builds a price lookup from history candles and current liquidity, reporting failures", async () => {
    const now = Math.floor(Date.now() / 1000);
    const fakeFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/defi/history_price")) {
        const params = new URL(url).searchParams;
        if (params.get("address") === "MintGood") {
          return jsonResponse({
            success: true,
            data: {
              items: [
                { unixTime: now - 7200, value: 1.0 },
                { unixTime: now - 3600, value: 1.25 },
                { unixTime: now - 1800, value: 0 }, // invalid -> skipped
                { unixTime: now - 600, value: 1.5 },
              ],
            },
          });
        }
        return jsonResponse({ success: false });
      }
      if (url.includes("/defi/token_overview")) {
        const params = new URL(url).searchParams;
        if (params.get("address") === "MintGood") return jsonResponse({ success: true, data: { liquidity: 250_000 } });
        return jsonResponse({ success: true, data: {} });
      }
      return jsonResponse({ success: false });
    }) as unknown as typeof fetch;

    const market = new BirdeyeMarketProvider("k", fakeFetch);
    const lookup = await market.createLookup(["MintGood", "MintBad"], now - 86_400, now);
    expect(lookup.description).toMatch(/1\/2 mints resolved; 1 failed/);
    expect(lookup.description).toMatch(/Liquidity is taken from the current token overview, not historical pool depth/);
    // priceAt returns the latest candle at or before the requested timestamp.
    const p = lookup.priceAt("MintGood", now - 3000);
    expect(p).toMatchObject({ priceUsd: "1.25", liquidityUsd: "250000", source: "birdeye" });
    expect(lookup.priceAt("MintGood", now - 100)!.priceUsd).toBe("1.5");
    expect(lookup.priceAt("MintGood", now - 100 * 86_400)).toBeNull();
    expect(lookup.priceAt("MintBad", now)).toBeNull();
    expect(lookup.latest("MintGood")!.priceUsd).toBe("1.5");

    const empty = await market.createLookup([], now - 100, now);
    expect(empty.description).toBe("Birdeye lookup with no mints requested.");
    expect(empty.priceAt("x", now)).toBeNull();
  });
});

// Keep type usage visible to TypeScript for the synthetic parser event shape.
const _eventTypeCheck: NormalizedEvent["type"] = "swap_buy";
void _eventTypeCheck;
void configureSyntheticWorld;
