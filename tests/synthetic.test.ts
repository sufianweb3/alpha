import { describe, expect, it } from "vitest";
import { isValidSolanaAddress, validateSolanaAddress } from "@/lib/solana/address";
import { EVENT_TYPES } from "@/lib/domain/types";
import {
  SYNTHETIC_SOL_USD,
  SYNTHETIC_TOKENS,
  SYNTHETIC_WALLETS,
  buildWorld,
  resetSyntheticWorldCache,
  syntheticAddress,
  syntheticTokenByMint,
} from "@/lib/providers/synthetic/world";

const ANCHOR = 1_730_000_000;
const DAY = 86_400;

describe("synthetic fixture world", () => {
  it("generates deterministic, valid Solana addresses for any seed key", () => {
    const a = syntheticAddress("wallet", "orion");
    const b = syntheticAddress("wallet", "orion");
    const c = syntheticAddress("wallet", "vega");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    for (const addr of [a, c, syntheticAddress("mint", "alpha"), syntheticAddress("entity", "binance")]) {
      expect(validateSolanaAddress(addr).valid).toBe(true);
    }
    // Addresses do not depend on the anchor timestamp.
    expect(syntheticAddress("wallet", "orion")).toHaveLength(44);
  });

  it("builds a deterministic world with 14 tokens, 21 wallets and diverse event types", () => {
    resetSyntheticWorldCache();
    const w1 = buildWorld(ANCHOR);
    const w2 = buildWorld(ANCHOR);
    expect(w1.anchor).toBe(ANCHOR);
    expect(w1.events.length).toBe(w2.events.length);
    expect(w1.events.length).toBeGreaterThan(900);
    expect(w1.tokens.map((t) => t.mint)).toEqual(w2.tokens.map((t) => t.mint));
    expect(w1.events.slice(0, 30).map((e) => e.signature)).toEqual(w2.events.slice(0, 30).map((e) => e.signature));

    expect(w1.tokens).toHaveLength(14);
    expect(SYNTHETIC_TOKENS).toHaveLength(14);
    expect(w1.wallets).toHaveLength(21);
    expect(SYNTHETIC_WALLETS.filter((w) => w.role === "trader")).toHaveLength(19);
    expect(w1.entities.size).toBeGreaterThan(20);

    // All fixture tokens have expected symbols; delta is a rug and xi is the newest launch.
    expect(w1.tokens.map((t) => t.symbol)).toEqual(["ALPHA", "BETA", "GAMMA", "DELTA", "EPSILON", "ZETA", "ETA", "THETA", "IOTA", "KAPPA", "LAMBDA", "MU", "NU", "XI"]);
    expect(w1.tokenByKey.get("delta")!.rug).toBeTruthy();
    expect(w1.tokenByKey.get("xi")!.launchTime).toBeGreaterThan(w1.tokenByKey.get("alpha")!.launchTime);

    // Every mint/address is a valid Solana public key and unique.
    const mints = new Set(w1.tokens.map((t) => t.mint));
    expect(mints.size).toBe(14);
    for (const mint of mints) expect(isValidSolanaAddress(mint)).toBe(true);
    const addresses = new Set(w1.wallets.map((w) => w.address));
    expect(addresses.size).toBe(21);
    for (const addr of addresses) expect(isValidSolanaAddress(addr)).toBe(true);

    expect(SYNTHETIC_SOL_USD).toBe(170);
  });

  it("scopes every event to a known wallet and uses only canonical event types", () => {
    const w = buildWorld(ANCHOR);
    const knownTypes = new Set<string>(EVENT_TYPES);
    for (const e of w.events) {
      expect(knownTypes.has(e.type), `type ${e.type}`).toBe(true);
      expect(w.walletByAddress.has(e.wallet), `wallet ${e.wallet}`).toBe(true);
      expect(e.chain).toBe("solana");
      expect(e.blockTime).toBeGreaterThan(ANCHOR - 120 * DAY);
      expect(e.blockTime).toBeLessThanOrEqual(ANCHOR + 60);
      expect(e.source).toBe("synthetic");
      if (e.mint !== null) expect(w.tokenByMint.has(e.mint)).toBe(true);
    }
    // Swaps, transfers, airdrops, liquidity ops and SOL transfers are all represented.
    const types = new Set(w.events.map((e) => e.type));
    for (const t of ["swap_buy", "swap_sell", "token_transfer_in", "token_transfer_out", "airdrop", "liquidity_add", "liquidity_remove", "sol_transfer_in", "sol_transfer_out"]) {
      expect(types.has(t as never), `missing event type ${t}`).toBe(true);
    }
    // Index maps are consistent with the flat event list.
    let total = 0;
    for (const [addr, list] of w.eventsByWallet) {
      expect(w.walletByAddress.has(addr)).toBe(true);
      for (const e of list) expect(e.wallet).toBe(addr);
      total += list.length;
    }
    expect(total).toBe(w.events.length);
    // Every wallet has coverage metadata.
    for (const addr of w.walletByAddress.keys()) expect(w.coverageByWallet.has(addr)).toBe(true);
  });

  it("includes explicit partial-coverage and well-covered wallets to test confidence handling", () => {
    const w = buildWorld(ANCHOR);
    const gap = w.walletByName.get("gap")!;
    const gapCov = w.coverageByWallet.get(gap.address)!;
    expect(gapCov.signatureCoverage).toBeLessThan(0.7);
    expect(gapCov.signatureCoverage).toBeCloseTo(0.55, 5);
    expect(gapCov.providerTruncated).toBe(true);
    expect(gapCov.missingRanges.length).toBeGreaterThan(0);

    const orion = w.walletByName.get("orion")!;
    const orionCov = w.coverageByWallet.get(orion.address)!;
    expect(orionCov.signatureCoverage).toBe(1);
    expect(orionCov.providerTruncated).toBe(false);
    expect(orionCov.missingRanges).toEqual([]);
  });

  it("serves deterministic prices and bounded, time-sorted series for tokens", () => {
    const w = buildWorld(ANCHOR);
    const alpha = w.tokenByKey.get("alpha")!;
    const xi = w.tokenByKey.get("xi")!;
    // Before launch there is no price.
    expect(w.priceAt(xi, xi.launchTime - 3600)).toBeNull();
    const p1 = w.priceAt(alpha, ANCHOR - DAY);
    const p2 = w.priceAt(alpha, ANCHOR - DAY);
    expect(p1).not.toBeNull();
    expect(p1).toEqual(p2);
    expect(Number(p1!.priceUsd)).toBeGreaterThan(0);
    expect(Number(p1!.liquidityUsd)).toBeGreaterThan(0);

    const series = w.priceSeries(alpha, alpha.launchTime, ANCHOR, 40);
    expect(series.length).toBeGreaterThan(1);
    expect(series.length).toBeLessThanOrEqual(40);
    for (let i = 1; i < series.length; i++) expect(series[i]!.ts).toBeGreaterThanOrEqual(series[i - 1]!.ts);
    for (const p of series) {
      expect(Number.isFinite(Number(p.priceUsd))).toBe(true);
      expect(p.source).toBe("synthetic");
    }

    // Each token has its own live token info snapshot.
    const info = w.tokenInfo(alpha);
    expect(info.mint).toBe(alpha.mint);
    expect(info.symbol).toBe("ALPHA");
    expect(info.decimals).toBe(6);
    expect(syntheticTokenByMint(alpha.mint)?.key).toBe("alpha");
    expect(syntheticTokenByMint(syntheticAddress("mint", "nope"))).toBeNull();
  });
});
