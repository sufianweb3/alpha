import type {
  CoverageBase,
  NormalizedEvent,
  PricePoint,
  RawTransactionRecord,
  TokenMeta,
} from "@/lib/domain/types";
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
import { buildSeriesLookup, emptyLookup } from "@/lib/providers/types";

/**
 * Live provider adapters (Helius Enhanced Transactions + Birdeye market data).
 *
 * These adapters are only active when DATA_SOURCE=live and both API keys are configured.
 * They are written against the public provider APIs and are intentionally conservative:
 * anything they cannot classify with reasonable confidence is stored as `unknown` and lowers
 * the wallet's coverage rather than being guessed. Validate against real provider responses
 * before relying on live mode in production (see PROVIDER_MATRIX.md).
 */

const HELIUS_BASE = "https://api.helius.xyz/v0";
const BIRDEYE_BASE = "https://public-api.birdeye.so";
const WSOL_MINT = "So11111111111111111111111111111111111111112";
const PAGE_LIMIT = 100;
const MAX_PAGES = 5;

interface HeliusTokenTransfer {
  fromUserAccount?: string | null;
  toUserAccount?: string | null;
  mint?: string;
  tokenAmount?: number;
}

interface HeliusNativeTransfer {
  fromUserAccount?: string | null;
  toUserAccount?: string | null;
  amount?: number;
}

interface HeliusSwap {
  nativeInput?: { account?: string; amount?: string } | null;
  nativeOutput?: { account?: string; amount?: string } | null;
  tokenInputs?: Array<{ userAccount?: string; mint?: string; rawTokenAmount?: { tokenAmount?: string; decimals?: number } }>;
  tokenOutputs?: Array<{ userAccount?: string; mint?: string; rawTokenAmount?: { tokenAmount?: string; decimals?: number } }>;
}

interface HeliusTransaction {
  signature: string;
  slot?: number;
  timestamp?: number;
  type?: string;
  source?: string;
  fee?: number;
  feePayer?: string;
  tokenTransfers?: HeliusTokenTransfer[];
  nativeTransfers?: HeliusNativeTransfer[];
  events?: { swap?: HeliusSwap | null };
}

async function fetchJson(url: string, init?: RequestInit): Promise<{ ok: boolean; status: number; body: unknown }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { ok: res.ok, status: res.status, body };
  } finally {
    clearTimeout(timeout);
  }
}

// ---------------------------------------------------------------------------
// Helius
// ---------------------------------------------------------------------------
export class HeliusHistoryProvider implements TransactionHistoryProvider {
  readonly name = "helius-enhanced";
  readonly kind = "helius" as const;

  constructor(
    private readonly apiKey: string,
    private readonly maxPages = MAX_PAGES,
  ) {}

  async fetchWalletHistory(address: string, request: WalletHistoryRequest): Promise<WalletHistoryResult> {
    const transactions: RawTransactionRecord[] = [];
    const seen = new Set<string>();
    let before: string | null = null;
    let pages = 0;
    let truncated = false;
    const maxSignatures = Math.max(1, Math.min(request.maxSignatures, PAGE_LIMIT * this.maxPages));
    const notes: string[] = [];

    while (transactions.length < maxSignatures && pages < this.maxPages) {
      const params = new URLSearchParams({ "api-key": this.apiKey, limit: String(PAGE_LIMIT) });
      if (before) params.set("before", before);
      const url = `${HELIUS_BASE}/addresses/${encodeURIComponent(address)}/transactions?${params.toString()}`;
      let res: { ok: boolean; status: number; body: unknown };
      try {
        res = await fetchJson(url);
      } catch (error) {
        notes.push(`Helius request failed: ${(error as Error).message}`);
        return {
          known: transactions.length > 0,
          transactions,
          coverage: this.buildCoverage(transactions, truncated, notes),
          entity: null,
        };
      }
      pages += 1;
      if (!res.ok || !Array.isArray(res.body)) {
        notes.push(`Helius returned HTTP ${res.status}; history may be incomplete.`);
        break;
      }
      const page = res.body as HeliusTransaction[];
      if (page.length === 0) break;
      for (const tx of page) {
        if (!tx.signature || seen.has(tx.signature)) continue;
        seen.add(tx.signature);
        const blockTime = Number(tx.timestamp ?? 0);
        if (request.sinceTs !== undefined && blockTime < request.sinceTs) continue;
        transactions.push({
          chain: "solana",
          signature: tx.signature,
          slot: Number(tx.slot ?? 0),
          blockTime,
          source: this.name,
          payload: tx,
        });
        if (transactions.length >= maxSignatures) {
          truncated = page.length === PAGE_LIMIT || page[page.indexOf(tx) + 1] !== undefined;
          break;
        }
      }
      before = page[page.length - 1]?.signature ?? null;
      if (page.length < PAGE_LIMIT || !before) break;
      if (transactions.length >= maxSignatures) {
        truncated = true;
        break;
      }
    }

    if (transactions.length === 0 && notes.length === 0) {
      notes.push("Helius returned no transactions for this address (it may be a fresh or non-existent account).");
    } else if (truncated) {
      notes.push(`History truncated at ${transactions.length} signatures by the provider/scan cap.`);
    }
    if (transactions.length > 0) {
      const first = Math.min(...transactions.map((t) => t.blockTime));
      const last = Math.max(...transactions.map((t) => t.blockTime));
      notes.push(`Indexed window ${new Date(first * 1000).toISOString()} → ${new Date(last * 1000).toISOString()}.`);
    }
    return {
      known: transactions.length > 0 || notes.length === 0,
      transactions,
      coverage: this.buildCoverage(transactions, truncated, notes),
      entity: null,
    };
  }

  private buildCoverage(transactions: RawTransactionRecord[], truncated: boolean, notes: string[]): CoverageBase {
    const times = transactions.map((t) => t.blockTime).filter((t) => t > 0);
    return {
      source: this.name,
      signaturesInspected: transactions.length,
      signatureCoverage: truncated ? 0.6 : transactions.length > 0 ? 0.9 : 0,
      firstIndexedTs: times.length > 0 ? Math.min(...times) : null,
      lastIndexedTs: times.length > 0 ? Math.max(...times) : null,
      providerTruncated: truncated,
      missingRanges: truncated
        ? [{ fromTs: 0, toTs: times.length > 0 ? Math.min(...times) : 0, reason: "History truncated by provider scan cap." }]
        : [],
      notes,
    };
  }
}

/** Best-effort classifier for Helius Enhanced Transaction payloads. */
export class HeliusTransactionParser implements TransactionParser {
  readonly name = "helius-enhanced-parser@1.0.0";

  parse(raw: RawTransactionRecord, wallet: string): NormalizedEvent[] {
    const tx = raw.payload as HeliusTransaction | null;
    if (!tx || typeof tx !== "object" || typeof tx.signature !== "string") return [];
    const events: NormalizedEvent[] = [];
    const base = {
      chain: "solana" as const,
      signature: raw.signature,
      slot: Number(tx.slot ?? raw.slot ?? 0),
      blockTime: Number(tx.timestamp ?? raw.blockTime ?? 0),
      wallet,
      source: this.name,
      solPriceUsd: null,
      priceUsd: null,
      counterparty: null,
      pool: null,
    };
    const feeLamports = String(tx.feePayer === wallet ? Number(tx.fee ?? 0) : 0);

    const tokenDeltas = new Map<string, bigint>();
    const counterparties = new Map<string, string>();
    for (const t of tx.tokenTransfers ?? []) {
      const mint = t.mint ?? null;
      const amount = BigInt(Math.max(0, Math.round(Number(t.tokenAmount ?? 0) * 1_000_000)));
      if (!mint || amount <= 0n) continue;
      if (t.toUserAccount === wallet && t.fromUserAccount !== wallet) {
        tokenDeltas.set(mint, (tokenDeltas.get(mint) ?? 0n) + amount);
        if (t.fromUserAccount) counterparties.set(mint, t.fromUserAccount);
      } else if (t.fromUserAccount === wallet && t.toUserAccount !== wallet) {
        tokenDeltas.set(mint, (tokenDeltas.get(mint) ?? 0n) - amount);
        if (t.toUserAccount) counterparties.set(mint, t.toUserAccount);
      }
    }
    let solIn = 0n;
    // SOL transferred out of the wallet, excluding the transaction fee (reported separately).
    let solOut = 0n;
    for (const n of tx.nativeTransfers ?? []) {
      const amount = BigInt(Math.max(0, Math.round(Number(n.amount ?? 0))));
      if (n.toUserAccount === wallet && n.fromUserAccount !== wallet) solIn += amount;
      if (n.fromUserAccount === wallet && n.toUserAccount !== wallet) solOut += amount;
    }
    const fee = BigInt(Math.max(0, Number(feeLamports)));
    const counterParty = (mint: string | null): string | null => (mint ? counterparties.get(mint) ?? null : null);
    const dex = tx.source ? String(tx.source) : null;
    const typeUpper = (tx.type ?? "").toUpperCase();

    let index = 0;
    const next = () => index++;
    const swap = tx.events?.swap ?? null;

    // Ignore pure SOL wrapping/unwrapping legs
    const nonWsolDeltas = [...tokenDeltas.entries()].filter(([m]) => m !== WSOL_MINT && tokenDeltas.get(m) !== 0n);
    const positive = nonWsolDeltas.filter(([, d]) => d > 0n).sort((a, b) => (b[1] > a[1] ? 1 : -1));
    const negative = nonWsolDeltas.filter(([, d]) => d < 0n).sort((a, b) => (a[1] < b[1] ? 1 : -1));

    if (positive.length > 0 && (negative.length > 0 || solOut > 0n || swap)) {
      // Wallet ended up with more of a token and gave up SOL or another token → buy for the acquired mint.
      const [mint, delta] = positive[0]!;
      const spentLamports = negative.length > 0 ? 0n : solOut > 0n ? solOut : 0n;
      events.push({
        ...base,
        eventIndex: next(),
        type: "swap_buy",
        mint,
        tokenAmountRaw: delta.toString(),
        tokenDecimals: 6,
        solLamports: spentLamports.toString(),
        feeLamports: feeLamports,
        priorityFeeLamports: null,
        dex,
        pool: null,
        counterparty: counterParty(mint),
        confidence: 0.75,
      });
      if (negative.length > 0) {
        const [soldMint, soldDelta] = negative[0]!;
        events.push({
          ...base,
          eventIndex: next(),
          type: "swap_sell",
          mint: soldMint,
          tokenAmountRaw: (-soldDelta).toString(),
          tokenDecimals: 6,
          solLamports: "0",
          feeLamports: "0",
          priorityFeeLamports: null,
          dex,
          pool: null,
          counterparty: counterParty(soldMint),
          confidence: 0.6,
        });
      }
    } else if (negative.length > 0 && (positive.length > 0 || solIn > 0n || swap || typeUpper === "SWAP")) {
      const [mint, delta] = negative[0]!;
      events.push({
        ...base,
        eventIndex: next(),
        type: "swap_sell",
        mint,
        tokenAmountRaw: (-delta).toString(),
        tokenDecimals: 6,
        solLamports: (solIn > 0n ? solIn : 0n).toString(),
        feeLamports: feeLamports,
        priorityFeeLamports: null,
        dex,
        pool: null,
        counterparty: counterParty(mint),
        confidence: 0.75,
      });
    } else if (positive.length > 0) {
      for (const [mint, delta] of positive) {
        events.push({
          ...base,
          eventIndex: next(),
          type: "token_transfer_in",
          mint,
          tokenAmountRaw: delta.toString(),
          tokenDecimals: 6,
          solLamports: "0",
          feeLamports: feeLamports,
          priorityFeeLamports: null,
          dex: null,
          pool: null,
          counterparty: counterParty(mint),
          confidence: 0.85,
        });
      }
    } else if (negative.length > 0) {
      for (const [mint, delta] of negative) {
        events.push({
          ...base,
          eventIndex: next(),
          type: "token_transfer_out",
          mint,
          tokenAmountRaw: (-delta).toString(),
          tokenDecimals: 6,
          solLamports: "0",
          feeLamports: feeLamports,
          priorityFeeLamports: null,
          dex: null,
          pool: null,
          counterparty: counterParty(mint),
          confidence: 0.85,
        });
      }
    }
    const netSolIn = solIn - solOut - fee;
    if (netSolIn > 0n && !events.some((e) => e.type === "swap_buy" || e.type === "swap_sell")) {
      const from = (tx.nativeTransfers ?? []).find((n) => n.toUserAccount === wallet && n.fromUserAccount !== wallet)?.fromUserAccount ?? null;
      events.push({
        ...base,
        eventIndex: next(),
        type: "sol_transfer_in",
        mint: null,
        tokenAmountRaw: null,
        tokenDecimals: null,
        solLamports: netSolIn.toString(),
        feeLamports: feeLamports,
        priorityFeeLamports: null,
        dex: null,
        pool: null,
        counterparty: from,
        confidence: 0.9,
      });
    } else if (solOut > solIn && !events.some((e) => e.type === "swap_buy" || e.type === "swap_sell")) {
      const net = solOut - (solIn > 0n ? (solIn < solOut ? solIn : solOut) : 0n);
      const to = (tx.nativeTransfers ?? []).find((n) => n.fromUserAccount === wallet && n.toUserAccount !== wallet)?.toUserAccount ?? null;
      if (net > 0n) {
        events.push({
          ...base,
          eventIndex: next(),
          type: "sol_transfer_out",
          mint: null,
          tokenAmountRaw: null,
          tokenDecimals: null,
          solLamports: net.toString(),
          feeLamports: feeLamports,
          priorityFeeLamports: null,
          dex: null,
          pool: null,
          counterparty: to,
          confidence: 0.9,
        });
      }
    }
    if (events.length === 0 && typeUpper !== "TRANSFER" && typeUpper !== "") {
      events.push({
        ...base,
        eventIndex: next(),
        type: "unknown",
        mint: null,
        tokenAmountRaw: null,
        tokenDecimals: null,
        solLamports: null,
        feeLamports: feeLamports,
        priorityFeeLamports: null,
        dex,
        pool: null,
        counterparty: null,
        confidence: 0.2,
      });
    }
    return events;
  }
}

// ---------------------------------------------------------------------------
// Birdeye
// ---------------------------------------------------------------------------
interface BirdeyeOverview {
  symbol?: string;
  name?: string;
  decimals?: number;
  liquidity?: number;
  price?: number;
  extensions?: { description?: string };
}

export class BirdeyeMarketProvider implements MarketDataProvider {
  readonly name = "birdeye";
  readonly kind = "birdeye" as const;

  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async get<T>(path: string, params: Record<string, string>): Promise<T | null> {
    const url = `${BIRDEYE_BASE}${path}?${new URLSearchParams(params).toString()}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    try {
      const res = await this.fetchImpl(url, {
        headers: { accept: "application/json", "X-API-KEY": this.apiKey, "x-chain": "solana" },
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const json = (await res.json()) as { success?: boolean; data?: T };
      if (json.success === false) return null;
      return (json.data ?? null) as T | null;
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }

  async getTokenOverview(mint: string): Promise<BirdeyeOverview | null> {
    return this.get<BirdeyeOverview>("/defi/token_overview", { address: mint });
  }

  async getTokenMeta(mint: string): Promise<TokenMeta | null> {
    const data = await this.getTokenOverview(mint);
    if (!data || !data.symbol) return null;
    return {
      mint,
      symbol: String(data.symbol),
      name: String(data.name ?? data.symbol),
      decimals: Number.isFinite(data.decimals) ? Number(data.decimals) : 6,
      launchTime: null,
      deployer: null,
      source: this.name,
    };
  }

  async createLookup(mints: string[], fromTs: number, toTs: number): Promise<MarketLookup> {
    if (mints.length === 0) return emptyLookup("Birdeye lookup with no mints requested.");
    const seriesByMint = new Map<string, PricePoint[]>();
    const nowSec = Math.floor(Date.now() / 1000);
    const start = Math.max(0, Math.floor(fromTs) - 3600);
    const end = Math.max(start + 3600, Math.min(nowSec, Math.ceil(toTs) + 3600));
    const span = end - start;
    const type = span > 86_400 * 30 ? "1D" : span > 86_400 * 3 ? "1H" : span > 3600 * 6 ? "15m" : "5m";
    let failures = 0;
    for (const mint of mints) {
      const [history, overview] = await Promise.all([
        this.get<{ items?: Array<{ unixTime?: number; value?: number }> }>("/defi/history_price", {
          address: mint,
          address_type: "token",
          type,
          time_from: String(start),
          time_to: String(end),
        }),
        this.getTokenOverview(mint),
      ]);
      if (!history) {
        failures += 1;
        continue;
      }
      const liquidity = Number(overview?.liquidity ?? 0);
      const points: PricePoint[] = [];
      for (const item of history.items ?? []) {
        const ts = Number(item.unixTime ?? 0);
        const price = Number(item.value ?? 0);
        if (!Number.isFinite(ts) || !Number.isFinite(price) || ts <= 0 || price <= 0) continue;
        points.push({
          ts,
          priceUsd: String(price),
          liquidityUsd: String(Number.isFinite(liquidity) ? liquidity : 0),
          source: this.name,
        });
      }
      if (points.length > 0) seriesByMint.set(mint, points);
    }
    const description =
      failures > 0
        ? `Birdeye historical price lookup (${seriesByMint.size}/${mints.length} mints resolved; ${failures} failed). Liquidity is taken from the current token overview, not historical pool depth.`
        : `Birdeye historical price lookup (${type} candles) for ${seriesByMint.size} mint(s).`;
    return buildSeriesLookup(seriesByMint, description);
  }
}

export class NullSwapQuoteProvider implements SwapQuoteProvider {
  readonly name = "no-live-quotes";
  async getQuote(): Promise<null> {
    return null;
  }
}

export function createLiveProviderSet(config: { heliusApiKey: string; birdeyeApiKey: string }): ProviderSet {
  return {
    source: "live",
    history: new HeliusHistoryProvider(config.heliusApiKey),
    parser: new HeliusTransactionParser(),
    market: new BirdeyeMarketProvider(config.birdeyeApiKey),
    quote: new NullSwapQuoteProvider(),
  };
}
