import type {
  CoverageBase,
  NormalizedEvent,
  PricePoint,
  RawTransactionRecord,
  TokenMeta,
} from "@/lib/domain/types";
import type { PriceLookup } from "@/lib/accounting/engine";
import type {
  MarketDataProvider,
  MarketLookup,
  ProviderSet,
  SwapQuoteProvider,
  TransactionHistoryProvider,
  TransactionParser,
  WalletHistoryRequest,
  WalletHistoryResult,
} from "@/lib/providers/types";
import { getSyntheticWorld, SYNTHETIC_SOURCE, type SyntheticWorld } from "@/lib/providers/synthetic/world";

/**
 * Synthetic data providers. These serve the deterministic fixture world and are always
 * labelled `synthetic` in provenance fields. They must never be presented as live data.
 */

function emptyCoverage(note: string): CoverageBase {
  return {
    source: SYNTHETIC_SOURCE,
    signaturesInspected: 0,
    signatureCoverage: 0,
    firstIndexedTs: null,
    lastIndexedTs: null,
    providerTruncated: false,
    missingRanges: [],
    notes: [note],
  };
}

export class SyntheticHistoryProvider implements TransactionHistoryProvider {
  readonly name = "synthetic-fixture";
  readonly kind = "synthetic" as const;

  constructor(private readonly getWorld: () => SyntheticWorld = getSyntheticWorld) {}

  async fetchWalletHistory(address: string, request: WalletHistoryRequest): Promise<WalletHistoryResult> {
    const world = this.getWorld();
    const wallet = world.walletByAddress.get(address);
    if (!wallet) {
      return {
        known: false,
        transactions: [],
        coverage: emptyCoverage(
          "Address is not part of the synthetic fixture dataset. Configure live data providers (HELIUS_API_KEY) to scan arbitrary mainnet wallets.",
        ),
        entity: null,
      };
    }
    const events = world.eventsByWallet.get(address) ?? [];
    const allBySig = new Map<string, NormalizedEvent[]>();
    for (const e of world.events) {
      const list = allBySig.get(e.signature) ?? [];
      list.push(e);
      allBySig.set(e.signature, list);
    }
    const bySig = new Map<string, NormalizedEvent[]>();
    for (const e of events) {
      if (request.sinceTs !== undefined && e.blockTime < request.sinceTs) continue;
      const list = bySig.get(e.signature) ?? [];
      list.push(e);
      bySig.set(e.signature, list);
    }
    const sigs = [...bySig.keys()]
      .map((sig) => ({ sig, ts: bySig.get(sig)![0]!.blockTime }))
      .sort((a, b) => b.ts - a.ts || a.sig.localeCompare(b.sig));
    const truncatedByRequest = sigs.length > request.maxSignatures;
    const chosen = sigs.slice(0, request.maxSignatures);
    const transactions: RawTransactionRecord[] = chosen.map(({ sig }) => {
      const list = bySig.get(sig)!;
      const first = list[0]!;
      return {
        chain: "solana",
        signature: sig,
        slot: first.slot,
        blockTime: first.blockTime,
        source: this.name,
        // The raw observation keeps every wallet-scoped event emitted by the transaction;
        // the parser filters to the requested wallet. This keeps raw storage canonical and
        // re-parseable for all involved wallets.
        payload: { synthetic: true, events: allBySig.get(sig) ?? list },
      };
    });
    const base = world.coverageByWallet.get(address);
    let coverage: CoverageBase;
    if (base) {
      if (truncatedByRequest) {
        const oldestChosenTs = chosen.length > 0 ? Math.min(...chosen.map((c) => c.ts)) : null;
        const ratio = chosen.length / Math.max(1, sigs.length);
        coverage = {
          ...base,
          signaturesInspected: chosen.length,
          signatureCoverage: Number((base.signatureCoverage * ratio).toFixed(4)),
          providerTruncated: true,
          missingRanges: [
            ...base.missingRanges,
            {
              fromTs: base.firstIndexedTs ?? 0,
              toTs: oldestChosenTs ?? base.firstIndexedTs ?? 0,
              reason: `Scan cap of ${request.maxSignatures} signatures omitted ${sigs.length - chosen.length} older transaction(s).`,
            },
          ],
          notes: [
            ...base.notes,
            `History truncated by the per-scan signature cap (${chosen.length}/${sigs.length} transactions inspected).`,
          ],
        };
      } else {
        coverage = {
          ...base,
          missingRanges: [...base.missingRanges],
          notes: [...base.notes],
        };
      }
    } else {
      coverage = emptyCoverage("No coverage metadata for fixture wallet.");
    }
    return {
      known: true,
      transactions,
      coverage,
      entity: {
        label: wallet.label,
        entityType: wallet.role === "funding_source" ? "funding_source" : "wallet",
        description: wallet.description,
      },
    };
  }
}

export class SyntheticTransactionParser implements TransactionParser {
  readonly name = "synthetic-passthrough@1.0.0";

  parse(raw: RawTransactionRecord, wallet: string): NormalizedEvent[] {
    const payload = raw.payload as { synthetic?: boolean; events?: NormalizedEvent[] } | null;
    if (!payload || payload.synthetic !== true || !Array.isArray(payload.events)) return [];
    return payload.events.filter((e) => e.wallet === wallet);
  }
}

const SYNTHETIC_DECIMALS = 6;
const SYNTHETIC_SOL_USD = 170;

export class SyntheticMarketProvider implements MarketDataProvider {
  readonly name = "synthetic-market";
  readonly kind = "synthetic" as const;

  constructor(private readonly getWorld: () => SyntheticWorld = getSyntheticWorld) {}

  async getTokenMeta(mint: string): Promise<TokenMeta | null> {
    const token = this.getWorld().tokenByMint.get(mint);
    if (!token) return null;
    return {
      mint: token.mint,
      symbol: token.symbol,
      name: token.name,
      decimals: token.decimals,
      launchTime: token.launchTime,
      deployer: token.deployer,
      source: this.name,
      riskNotes: token.riskNotes,
    };
  }

  async createLookup(mints: string[], _fromTs: number, _toTs: number): Promise<MarketLookup> {
    const world = this.getWorld();
    const tokens = mints.map((m) => world.tokenByMint.get(m)).filter((t): t is NonNullable<typeof t> => Boolean(t));
    const lookup: MarketLookup = {
      description: "Synthetic analytic price model (not historical market data).",
      priceAt: (mint: string, ts: number): PricePoint | null => {
        const token = world.tokenByMint.get(mint);
        if (!token) return null;
        const p = world.priceAt(token, ts);
        if (!p) return null;
        return {
          ts,
          priceUsd: p.priceUsd,
          liquidityUsd: String(p.liquidityUsd),
          source: SYNTHETIC_SOURCE,
          dex: p.dex,
          pool: p.pool,
        };
      },
      latest: (mint: string): PricePoint | null => {
        const token = world.tokenByMint.get(mint);
        if (!token) return null;
        const ts = Math.max(world.anchor, Math.floor(Date.now() / 1000));
        const p = world.priceAt(token, ts);
        if (!p) return null;
        return {
          ts,
          priceUsd: p.priceUsd,
          liquidityUsd: String(p.liquidityUsd),
          source: SYNTHETIC_SOURCE,
          dex: p.dex,
          pool: p.pool,
        };
      },
      series: (mint: string, fromTs: number, toTs: number, maxPoints = 120): PricePoint[] => {
        const token = world.tokenByMint.get(mint);
        if (!token) return [];
        return world.priceSeries(token, fromTs, toTs, maxPoints);
      },
    };
    // Touch the token list so unknown mints simply resolve to null through the world map.
    void tokens;
    return lookup;
  }
}

export class NullSwapQuoteProvider implements SwapQuoteProvider {
  readonly name = "no-live-quotes";
  async getQuote(): Promise<null> {
    return null;
  }
}

export function createSyntheticProviderSet(): ProviderSet {
  return {
    source: "synthetic",
    history: new SyntheticHistoryProvider(),
    parser: new SyntheticTransactionParser(),
    market: new SyntheticMarketProvider(),
    quote: new NullSwapQuoteProvider(),
  };
}

export const SYNTHETIC_MARKET_CONSTANTS = {
  decimals: SYNTHETIC_DECIMALS,
  solPriceUsd: SYNTHETIC_SOL_USD,
};

export type { PriceLookup };
