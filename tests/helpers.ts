import type {
  CoverageBase,
  EventType,
  NormalizedEvent,
  PricePoint,
  TokenInfo,
} from "@/lib/domain/types";
import { buildSeriesLookup, type MarketLookup } from "@/lib/providers/types";
import { syntheticAddress } from "@/lib/providers/synthetic/world";

export { syntheticAddress } from "@/lib/providers/synthetic/world";

/** Deterministic, valid base58 test addresses (not real wallets or mints). */
export const WALLET = syntheticAddress("test-wallet", "w1");
export const OTHER_WALLET = syntheticAddress("test-wallet", "w2");
export const FUNDER = syntheticAddress("test-entity", "funder");
export const MINT = syntheticAddress("test-mint", "t1");
export const MINT_B = syntheticAddress("test-mint", "t2");

let sigSeq = 0;
export function resetSignatures(): void {
  sigSeq = 0;
}
export function nextSig(prefix = "sig"): string {
  sigSeq += 1;
  return `${prefix}-${sigSeq}`;
}

type EventSeed = Partial<Omit<NormalizedEvent, "type" | "blockTime">> & {
  type: EventType;
  blockTime: number;
};

/** Build a canonical NormalizedEvent with neutral defaults. */
export function ev(seed: EventSeed): NormalizedEvent {
  return {
    chain: "solana",
    signature: seed.signature ?? nextSig(),
    eventIndex: seed.eventIndex ?? 0,
    slot: seed.slot ?? seed.blockTime,
    blockTime: seed.blockTime,
    wallet: seed.wallet ?? WALLET,
    type: seed.type,
    mint: seed.mint ?? null,
    tokenAmountRaw: seed.tokenAmountRaw ?? null,
    tokenDecimals: seed.tokenDecimals ?? null,
    solLamports: seed.solLamports ?? null,
    feeLamports: seed.feeLamports ?? null,
    priorityFeeLamports: seed.priorityFeeLamports ?? null,
    solPriceUsd: seed.solPriceUsd ?? null,
    priceUsd: seed.priceUsd ?? null,
    dex: seed.dex ?? null,
    pool: seed.pool ?? null,
    counterparty: seed.counterparty ?? null,
    source: seed.source ?? "test-fixture",
    confidence: seed.confidence ?? 1,
  };
}

export function tokenInfo(mint: string, partial: Partial<TokenInfo> = {}): TokenInfo {
  return {
    mint,
    symbol: partial.symbol ?? "TEST",
    name: partial.name ?? "Test Token",
    decimals: partial.decimals ?? 6,
    launchTime: partial.launchTime ?? 1_700_000_000,
    poolReadyTime: partial.poolReadyTime ?? partial.launchTime ?? 1_700_000_000,
    rugTime: partial.rugTime ?? null,
    dex: partial.dex ?? "raydium",
    deployer: partial.deployer ?? syntheticAddress("deployer", mint),
    ...partial,
  };
}

export function tokenMap(...tokens: TokenInfo[]): Map<string, TokenInfo> {
  return new Map(tokens.map((t) => [t.mint, t]));
}

export interface SeriesPoint {
  ts: number;
  priceUsd: string;
  liquidityUsd?: string;
  dex?: string;
  pool?: string;
}

/**
 * Build a time-aware price lookup from sparse points. `priceAt(mint, ts)` returns the latest
 * point at or before `ts`; the latest point is the last one in the series.
 */
export function lookup(seriesByMint: Record<string, SeriesPoint[]>): MarketLookup {
  const map = new Map<string, PricePoint[]>();
  for (const [mint, points] of Object.entries(seriesByMint)) {
    map.set(
      mint,
      [...points]
        .sort((a, b) => a.ts - b.ts)
        .map((p) => ({
          ts: p.ts,
          priceUsd: p.priceUsd,
          liquidityUsd: p.liquidityUsd ?? "1000000",
          source: "test-fixture",
          dex: p.dex ?? "raydium",
          pool: p.pool ?? null,
        })),
    );
  }
  return buildSeriesLookup(map, "test price lookup (fixture)");
}

/** A constant price/liquidity lookup for every timestamp. */
export function flatLookup(
  entries: Record<string, { priceUsd: string; liquidityUsd?: string }>,
  fromTs = 0,
  toTs = 4_000_000_000,
): MarketLookup {
  const series: Record<string, SeriesPoint[]> = {};
  for (const [mint, e] of Object.entries(entries)) {
    series[mint] = [
      { ts: fromTs, priceUsd: e.priceUsd, liquidityUsd: e.liquidityUsd ?? "1000000" },
      { ts: toTs, priceUsd: e.priceUsd, liquidityUsd: e.liquidityUsd ?? "1000000" },
    ];
  }
  return lookup(series);
}

export function coverageBase(partial: Partial<CoverageBase> = {}): CoverageBase {
  return {
    source: "test-fixture",
    signaturesInspected: 10,
    signatureCoverage: 1,
    firstIndexedTs: 1_700_000_000,
    lastIndexedTs: 1_700_100_000,
    providerTruncated: false,
    missingRanges: [],
    notes: ["test fixture"],
    ...partial,
  };
}
