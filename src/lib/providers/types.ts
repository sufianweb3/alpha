import type {
  CoverageBase,
  NormalizedEvent,
  PricePoint,
  RawTransactionRecord,
  TokenMeta,
} from "@/lib/domain/types";
import type { PriceLookup } from "@/lib/accounting/engine";

/** Provider-independent adapter contracts. See PROVIDER_MATRIX.md. */

export interface WalletHistoryRequest {
  maxSignatures: number;
  sinceTs?: number;
}

export interface WalletHistoryResult {
  /** False when the provider cannot resolve this address at all (e.g. not in fixture data). */
  known: boolean;
  transactions: RawTransactionRecord[];
  coverage: CoverageBase;
  /** Optional provider-side label/entity information. */
  entity?: { label?: string; entityType?: string; description?: string } | null;
}

export interface TransactionHistoryProvider {
  readonly name: string;
  readonly kind: "synthetic" | "helius";
  fetchWalletHistory(address: string, request: WalletHistoryRequest): Promise<WalletHistoryResult>;
}

export interface TransactionParser {
  readonly name: string;
  /** Extract canonical, wallet-scoped events from a raw transaction. */
  parse(raw: RawTransactionRecord, wallet: string): NormalizedEvent[];
}

export interface MarketLookup extends PriceLookup {
  description: string;
}

export interface MarketDataProvider {
  readonly name: string;
  readonly kind: "synthetic" | "birdeye";
  getTokenMeta(mint: string): Promise<TokenMeta | null>;
  /**
   * Build a synchronous lookup over [fromTs, toTs]. `mints` lists the tokens needed.
   * Providers without historical price access return an empty lookup and explain why.
   */
  createLookup(mints: string[], fromTs: number, toTs: number): Promise<MarketLookup>;
}

export interface SwapQuoteProvider {
  readonly name: string;
  /** Optional live route quote (not implemented for the MVP; interface reserved). */
  getQuote(input: { inputMint: string; outputMint: string; amountRaw: string; slippageBps: number }): Promise<unknown | null>;
}

export interface ProviderSet {
  source: "synthetic" | "live";
  history: TransactionHistoryProvider;
  parser: TransactionParser;
  market: MarketDataProvider;
  quote: SwapQuoteProvider;
}

// ---------------------------------------------------------------------------
// Helpers for lookups
// ---------------------------------------------------------------------------
export function emptyLookup(description: string): MarketLookup {
  return {
    description,
    priceAt: () => null,
    latest: () => null,
    series: () => [],
  };
}

/** In-memory lookup backed by pre-fetched, time-sorted price points per mint. */
export function buildSeriesLookup(seriesByMint: Map<string, PricePoint[]>, description: string): MarketLookup {
  const sorted = new Map<string, PricePoint[]>();
  for (const [mint, points] of seriesByMint) {
    sorted.set(
      mint,
      [...points].filter((p) => Number.isFinite(p.ts)).sort((a, b) => a.ts - b.ts),
    );
  }
  const atOrBefore = (points: PricePoint[], ts: number): PricePoint | null => {
    if (points.length === 0) return null;
    let lo = 0;
    let hi = points.length - 1;
    let best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (points[mid]!.ts <= ts) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return best >= 0 ? points[best]! : null;
  };
  return {
    description,
    priceAt: (mint, ts) => atOrBefore(sorted.get(mint) ?? [], ts),
    latest: (mint) => {
      const points = sorted.get(mint) ?? [];
      return points.length > 0 ? points[points.length - 1]! : null;
    },
    series: (mint, fromTs, toTs, maxPoints = 120) => {
      const points = (sorted.get(mint) ?? []).filter((p) => p.ts >= fromTs && p.ts <= toTs);
      if (points.length <= maxPoints) return points;
      const out: PricePoint[] = [];
      for (let i = 0; i < maxPoints; i++) {
        out.push(points[Math.round((i * (points.length - 1)) / (maxPoints - 1))]!);
      }
      return out;
    },
  };
}
