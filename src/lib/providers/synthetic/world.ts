import { createHash } from "node:crypto";
import type {
  CoverageBase,
  EventType,
  NormalizedEvent,
  PricePoint,
  TokenInfo,
} from "@/lib/domain/types";
import { base58Encode } from "@/lib/solana/base58";
import { Rng } from "@/lib/math/prng";
import { clamp, smoothstep } from "@/lib/math/stats";

/**
 * SYNTHETIC FIXTURE WORLD — not real chain data.
 *
 * Every address, token, price and transaction in this module is deterministically generated
 * for development, demos and tests. All records carry source "synthetic" and the UI labels
 * them as synthetic. Nothing here is fetched from Solana.
 *
 * The anchor timestamp defines "now" for the fixture. Wallet plans are expressed in hours
 * after each token's launch, so the dataset keeps the same shape regardless of anchor.
 */

export const SYNTHETIC_SOURCE = "synthetic";
export const SYNTHETIC_SOL_USD = 170;
const HOUR = 3_600;
const DAY = 86_400;

export interface SyntheticTokenDef {
  key: string;
  symbol: string;
  name: string;
  launchDaysAgo: number;
  basePriceUsd: number;
  decimals: number;
  /** [hoursAfterLaunch, priceMultiplierVsBase] control points (log-linear interpolation). */
  points: Array<[number, number]>;
  liqPeakUsd: number;
  rug?: { ageHours: number; liqAfterUsd: number };
  dex: string;
  riskNotes?: string[];
}

export const SYNTHETIC_TOKENS: SyntheticTokenDef[] = [
  {
    key: "alpha", symbol: "ALPHA", name: "Alpha Net", launchDaysAgo: 112, basePriceUsd: 0.004, decimals: 6, dex: "raydium",
    points: [[0, 1], [0.5, 1.8], [2, 3.2], [8, 5.6], [36, 6.4], [96, 4.2], [240, 2.6], [720, 2.1], [2688, 1.78]],
    liqPeakUsd: 1_400_000,
  },
  {
    key: "beta", symbol: "BETA", name: "Beta Layer", launchDaysAgo: 96, basePriceUsd: 0.012, decimals: 6, dex: "orca",
    points: [[0, 1], [1, 2.4], [6, 3.6], [12, 3.4], [48, 1.6], [240, 0.8], [2304, 0.62]],
    liqPeakUsd: 420_000,
  },
  {
    key: "gamma", symbol: "GAMMA", name: "Gamma Grid", launchDaysAgo: 81, basePriceUsd: 0.03, decimals: 6, dex: "orca",
    points: [[0, 1], [2, 1.3], [24, 2.05], [72, 1.5], [480, 0.95], [1944, 0.85]],
    liqPeakUsd: 320_000, riskNotes: ["Liquidity below $500k in dataset"],
  },
  {
    key: "delta", symbol: "DELTA", name: "Delta Degen", launchDaysAgo: 70, basePriceUsd: 0.006, decimals: 6, dex: "raydium",
    points: [[0, 1], [1, 2.2], [12, 3.8], [36, 4.1], [120, 2.4], [240, 1.1], [240.01, 0.02], [1680, 0.008]],
    liqPeakUsd: 420_000, rug: { ageHours: 240, liqAfterUsd: 3_000 },
    riskNotes: ["Pool liquidity collapsed at ~day 10 after launch (rugged in dataset)"],
  },
  {
    key: "epsilon", symbol: "EPSILON", name: "Epsilon Earn", launchDaysAgo: 57, basePriceUsd: 0.05, decimals: 6, dex: "orca",
    points: [[0, 1], [6, 1.15], [48, 1.6], [240, 2.2], [720, 2.6], [1368, 2.85]],
    liqPeakUsd: 640_000,
  },
  {
    key: "zeta", symbol: "ZETA", name: "Zeta Zero", launchDaysAgo: 41, basePriceUsd: 0.0025, decimals: 6, dex: "raydium",
    points: [[0, 1], [0.5, 2.2], [4, 5.2], [20, 8.0], [72, 6.2], [240, 4.1], [600, 3.2], [984, 3.05]],
    liqPeakUsd: 900_000,
  },
  {
    key: "eta", symbol: "ETA", name: "Eta Engine", launchDaysAgo: 31, basePriceUsd: 0.018, decimals: 6, dex: "meteora",
    points: [[0, 1], [2, 1.25], [12, 1.42], [36, 1.1], [120, 0.72], [480, 0.52], [744, 0.48]],
    liqPeakUsd: 160_000, riskNotes: ["Liquidity below $500k in dataset"],
  },
  {
    key: "theta", symbol: "THETA", name: "Theta Thesis", launchDaysAgo: 26, basePriceUsd: 0.0035, decimals: 6, dex: "pumpfun",
    points: [[0, 1], [1, 1.9], [6, 4.2], [8, 5.1], [24, 4.4], [96, 3.6], [480, 3.15], [624, 3.05]],
    liqPeakUsd: 760_000,
  },
  {
    key: "iota", symbol: "IOTA", name: "Iota Index", launchDaysAgo: 19, basePriceUsd: 0.02, decimals: 6, dex: "raydium",
    points: [[0, 1], [1, 1.15], [6, 1.22], [18, 0.9], [60, 0.55], [300, 0.34], [456, 0.3]],
    liqPeakUsd: 95_000, riskNotes: ["Liquidity below $100k in dataset"],
  },
  {
    key: "kappa", symbol: "KAPPA", name: "Kappa Kernel", launchDaysAgo: 13, basePriceUsd: 0.008, decimals: 6, dex: "meteora",
    points: [[0, 1], [1, 1.5], [8, 2.4], [30, 3.1], [72, 2.6], [168, 2.1], [312, 1.95]],
    liqPeakUsd: 270_000, riskNotes: ["Liquidity below $500k in dataset"],
  },
  {
    key: "lambda", symbol: "LAMBDA", name: "Lambda Loop", launchDaysAgo: 6.5, basePriceUsd: 0.005, decimals: 6, dex: "pumpfun",
    points: [[0, 1], [0.5, 1.4], [6, 1.9], [24, 2.25], [60, 2.05], [108, 1.75], [156, 1.55]],
    liqPeakUsd: 210_000, riskNotes: ["Liquidity below $500k in dataset", "Launched < 7 days ago"],
  },
  {
    key: "mu", symbol: "MU", name: "Mu Momentum", launchDaysAgo: 3, basePriceUsd: 0.009, decimals: 6, dex: "pumpfun",
    points: [[0, 1], [0.25, 1.3], [1, 2.0], [6, 3.4], [12, 4.1], [30, 3.0], [60, 2.2], [72, 1.9]],
    liqPeakUsd: 140_000, riskNotes: ["Liquidity below $500k in dataset", "Launched < 7 days ago"],
  },
  {
    key: "nu", symbol: "NU", name: "Nu Narrative", launchDaysAgo: 1.6, basePriceUsd: 0.011, decimals: 6, dex: "pumpfun",
    points: [[0, 1], [0.5, 1.5], [3, 2.6], [12, 3.2], [24, 2.7], [38.4, 2.2]],
    liqPeakUsd: 85_000, riskNotes: ["Liquidity below $100k in dataset", "Launched < 48h ago"],
  },
  {
    key: "xi", symbol: "XI", name: "Xi Xperiment", launchDaysAgo: 0.35, basePriceUsd: 0.02, decimals: 6, dex: "pumpfun",
    points: [[0, 1], [0.2, 1.4], [1, 2.1], [4, 1.7], [8.4, 1.45]],
    liqPeakUsd: 55_000, riskNotes: ["Liquidity below $100k in dataset", "Launched < 48h ago", "Launched < 12h ago — limited history"],
  },
];

export interface SyntheticWalletDef {
  name: string;
  label: string;
  archetypeHint: string;
  role: "trader" | "funding_source";
  description: string;
  partialHistory?: boolean;
}

/** Deterministic synthetic fixture wallets, each designed to exercise a specific behaviour. */
export const SYNTHETIC_WALLETS: SyntheticWalletDef[] = [
  { name: "orion", label: "Orion", archetypeHint: "Consistent trader", role: "trader", description: "Diversified swing trader with repeatable, moderately sized round trips across several tokens." },
  { name: "vega", label: "Vega", archetypeHint: "High win rate, negative net PnL", role: "trader", description: "Many small wins overwhelmed by two large losses, including a position held through a liquidity collapse." },
  { name: "atlas", label: "Atlas", archetypeHint: "Unrealized-heavy holder", role: "trader", description: "Early buyer that still holds most of its winning positions; paper gains dominate." },
  { name: "lumen", label: "Lumen", archetypeHint: "Transfer recipient", role: "trader", description: "Received tokens by wallet transfer before selling; cost basis is unknown." },
  { name: "dust", label: "Dust", archetypeHint: "Dust trader", role: "trader", description: "Very high trade count with tiny notionals; fixed costs and capacity make it uncopyable." },
  { name: "falcon", label: "Falcon", archetypeHint: "Sniper / ultra-short holding", role: "trader", description: "Enters seconds after pool launch and exits within seconds to minutes." },
  { name: "pulse", label: "Pulse", archetypeHint: "Automated / high-frequency", role: "trader", description: "Fixed-size trades on a near-constant cadence for days." },
  { name: "gap", label: "Gap", archetypeHint: "Partial history", role: "trader", description: "Provider history is incomplete; metrics carry low confidence." },
  { name: "prism", label: "Prism", archetypeHint: "Scaled exits", role: "trader", description: "Builds positions and exits in several partial sells." },
  { name: "echo", label: "Echo", archetypeHint: "Airdrop recipient", role: "trader", description: "Holds and sells airdropped tokens alongside ordinary swaps." },
  { name: "harbor", label: "Harbor", archetypeHint: "Liquidity provider", role: "trader", description: "Adds and removes pool liquidity in addition to occasional swaps." },
  { name: "north", label: "North", archetypeHint: "Early-launch participant", role: "trader", description: "Repeatedly buys within minutes of pool launch; funded by a shared source." },
  { name: "south", label: "South", archetypeHint: "Early-launch participant", role: "trader", description: "Repeatedly buys within minutes of pool launch; funded by the same source as North and East." },
  { name: "east", label: "East", archetypeHint: "Early-launch participant", role: "trader", description: "Repeatedly buys within minutes of pool launch; funded by the same source as North and South." },
  { name: "wren", label: "Wren", archetypeHint: "Early-launch participant", role: "trader", description: "Early buyer on recent launches; funded by a second source with Kestrel." },
  { name: "kestrel", label: "Kestrel", archetypeHint: "Early-launch participant", role: "trader", description: "Early buyer on recent launches; funded by a second source with Wren." },
  { name: "titan", label: "Titan", archetypeHint: "One-hit wonder", role: "trader", description: "Historic profit is dominated by a single trade; everything else lost money." },
  { name: "quark", label: "Quark", archetypeHint: "Rugged bag holder", role: "trader", description: "Holds a large position in a token whose liquidity collapsed." },
  { name: "nova", label: "Nova", archetypeHint: "Consistent trader", role: "trader", description: "Independent trader with solid recent entries in launch-window and post-launch tokens." },
  { name: "conduit", label: "Conduit", archetypeHint: "Funding source", role: "funding_source", description: "SOL funding source for three early-launch wallets. No observable trading." },
  { name: "meridian", label: "Meridian", archetypeHint: "Funding source", role: "funding_source", description: "SOL funding source for two early-launch wallets. No observable trading." },
];

export interface SyntheticToken {
  key: string;
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  launchTime: number;
  poolReadyTime: number;
  basePriceUsd: number;
  points: Array<[number, number]>;
  liqPeakUsd: number;
  rug?: { ageHours: number; ts: number; liqAfterUsd: number };
  dex: string;
  pool: string;
  deployer: string;
  riskNotes: string[];
}

export interface SyntheticWallet {
  address: string;
  name: string;
  label: string;
  archetypeHint: string;
  role: "trader" | "funding_source";
  description: string;
  partialHistory: boolean;
}

export interface SyntheticPrice {
  ts: number;
  priceUsd: string;
  priceNumber: number;
  liquidityUsd: number;
  source: string;
  dex: string;
  pool: string;
}

export interface SyntheticWorld {
  anchor: number;
  tokens: SyntheticToken[];
  tokenByKey: Map<string, SyntheticToken>;
  tokenByMint: Map<string, SyntheticToken>;
  wallets: SyntheticWallet[];
  walletByName: Map<string, SyntheticWallet>;
  walletByAddress: Map<string, SyntheticWallet>;
  entities: Map<string, { label: string; kind: "wallet" | "funding_source" | "deployer" | "project" }>;
  events: NormalizedEvent[];
  eventsByWallet: Map<string, NormalizedEvent[]>;
  coverageByWallet: Map<string, CoverageBase>;
  priceAt(token: SyntheticToken, ts: number): SyntheticPrice | null;
  latestPrice(token: SyntheticToken, atTs?: number): SyntheticPrice | null;
  priceSeries(token: SyntheticToken, fromTs: number, toTs: number, maxPoints?: number): PricePoint[];
  tokenInfo(token: SyntheticToken): TokenInfo;
}

// ---------------------------------------------------------------------------
// Deterministic key helpers
// ---------------------------------------------------------------------------
function sha256Bytes(input: string): Uint8Array {
  return new Uint8Array(createHash("sha256").update(input).digest());
}

export function syntheticAddress(kind: string, key: string): string {
  return base58Encode(sha256Bytes(`alpha-hunter:synthetic:${kind}:${key}`));
}

function syntheticSignature(seq: number, seed: string): string {
  const a = sha256Bytes(`alpha-hunter:synthetic:sig:a:${seq}:${seed}`);
  const b = sha256Bytes(`alpha-hunter:synthetic:sig:b:${seq}:${seed}`);
  const bytes = new Uint8Array(64);
  bytes.set(a, 0);
  bytes.set(b, 32);
  return base58Encode(bytes);
}

// ---------------------------------------------------------------------------
// Price model
// ---------------------------------------------------------------------------
function phaseFor(mint: string): [number, number, number] {
  const h = sha256Bytes(`phase:${mint}`);
  return [
    (h[0]! / 256) * Math.PI * 2,
    (h[1]! / 256) * Math.PI * 2,
    (h[2]! / 256) * Math.PI * 2,
  ];
}

/** Smooth deterministic short-horizon price wiggle (±4.7%) so execution delay matters. */
function wiggle(phases: [number, number, number], ts: number): number {
  return (
    1 +
    0.022 * Math.sin(ts / 311 + phases[0]) +
    0.016 * Math.sin(ts / 997 + phases[1]) +
    0.012 * Math.sin(ts / 2711 + phases[2])
  );
}

function multiplierAt(points: Array<[number, number]>, ageHours: number): number {
  const first = points[0]!;
  if (ageHours <= first[0]) return first[1];
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]!;
    const next = points[i]!;
    if (ageHours <= next[0]) {
      const t = (ageHours - prev[0]) / (next[0] - prev[0]);
      // geometric interpolation keeps early growth smooth
      return Math.exp(Math.log(prev[1]) + (Math.log(next[1]) - Math.log(prev[1])) * t);
    }
  }
  return points[points.length - 1]![1];
}

function liquidityAt(token: Pick<SyntheticToken, "liqPeakUsd" | "rug">, ageHours: number): number {
  if (ageHours < 0) return 0;
  let base: number;
  if (ageHours < 6) base = token.liqPeakUsd * (0.12 + 0.88 * smoothstep(ageHours, 0, 6));
  else base = token.liqPeakUsd;
  if (token.rug && ageHours >= token.rug.ageHours) base = token.rug.liqAfterUsd;
  return base;
}

function makePriceAt(phases: [number, number, number]) {
  return (token: SyntheticToken, ts: number): SyntheticPrice | null => {
    if (ts < token.poolReadyTime) return null;
    const ageHours = (ts - token.launchTime) / HOUR;
    const mult = multiplierAt(token.points, ageHours);
    const priceNumber = token.basePriceUsd * mult * wiggle(phases, ts);
    if (!(priceNumber > 0)) return null;
    return {
      ts,
      priceUsd: priceNumber.toPrecision(12),
      priceNumber,
      liquidityUsd: Math.round(liquidityAt(token, ageHours)),
      source: SYNTHETIC_SOURCE,
      dex: token.dex,
      pool: token.pool,
    };
  };
}

// ---------------------------------------------------------------------------
// Fixture builder
// ---------------------------------------------------------------------------
const SAMPLE_FEE_BASE = 5_000;

interface BuilderContext {
  anchor: number;
  seq: number;
  events: NormalizedEvent[];
  holdings: Map<string, bigint>;
  tokenByKey: Map<string, SyntheticToken>;
  walletByName: Map<string, SyntheticWallet>;
  priceAt: (token: SyntheticToken, ts: number) => SyntheticPrice | null;
}

function holdingKey(wallet: string, mint: string): string {
  return `${wallet}|${mint}`;
}

function tokenByKeyOrThrow(ctx: BuilderContext, key: string): SyntheticToken {
  const t = ctx.tokenByKey.get(key);
  if (!t) throw new Error(`Unknown synthetic token "${key}"`);
  return t;
}

function walletOrThrow(ctx: BuilderContext, name: string): SyntheticWallet {
  const w = ctx.walletByName.get(name);
  if (!w) throw new Error(`Unknown synthetic wallet "${name}"`);
  return w;
}

function currentAgeHours(token: SyntheticToken, anchor: number): number {
  return (anchor - token.launchTime) / HOUR;
}

interface TradeOptions {
  tipLamports?: number;
  /** How much slippage vs mid to embed; defaults to an AMM-style impact estimate. */
  extraSlippageBps?: number;
}

interface BuyHandle {
  tokenKey: string;
  token: SyntheticToken;
  wallet: SyntheticWallet;
  qtyRaw: bigint;
}

const DEFAULT_TIP = 45_000;

function buy(
  ctx: BuilderContext,
  walletName: string,
  tokenKey: string,
  ageHours: number,
  notionalUsd: number,
  opts: TradeOptions = {},
): BuyHandle {
  const wallet = walletOrThrow(ctx, walletName);
  const token = tokenByKeyOrThrow(ctx, tokenKey);
  const maxAge = currentAgeHours(token, ctx.anchor) - 0.01;
  const age = clamp(ageHours, 0.005, maxAge);
  const ts = Math.round(token.launchTime + age * HOUR);
  const quote = ctx.priceAt(token, ts);
  if (!quote) throw new Error(`No pool price for ${tokenKey} at age ${age}h`);
  const impact = clamp(notionalUsd / Math.max(1, quote.liquidityUsd / 2), 0.002, 0.12);
  const feeRate = 0.003 + (opts.extraSlippageBps ?? 0) / 10_000;
  const execPrice = quote.priceNumber * (1 + impact + feeRate);
  const qtyUi = notionalUsd / execPrice;
  const qtyRaw = BigInt(Math.max(1, Math.floor(qtyUi * 10 ** token.decimals)));
  const lamports = BigInt(Math.max(1, Math.round((notionalUsd / SYNTHETIC_SOL_USD) * 1e9)));
  const tip = BigInt(opts.tipLamports ?? DEFAULT_TIP);
  ctx.holdings.set(holdingKey(wallet.address, token.mint), (ctx.holdings.get(holdingKey(wallet.address, token.mint)) ?? 0n) + qtyRaw);
  ctx.events.push({
    chain: "solana",
    signature: syntheticSignature(ctx.seq++, `buy:${wallet.name}:${tokenKey}:${age}`),
    eventIndex: 0,
    slot: Math.round(ts * 2.5),
    blockTime: ts,
    wallet: wallet.address,
    type: "swap_buy",
    mint: token.mint,
    tokenAmountRaw: qtyRaw.toString(),
    tokenDecimals: token.decimals,
    solLamports: lamports.toString(),
    feeLamports: (tip + BigInt(SAMPLE_FEE_BASE)).toString(),
    priorityFeeLamports: tip.toString(),
    solPriceUsd: SYNTHETIC_SOL_USD.toString(),
    priceUsd: execPrice.toPrecision(12),
    dex: token.dex,
    pool: token.pool,
    counterparty: null,
    source: SYNTHETIC_SOURCE,
    confidence: 1,
  });
  return { tokenKey, token, wallet, qtyRaw };
}

function sell(
  ctx: BuilderContext,
  handle: BuyHandle,
  fraction: number,
  ageHours: number,
  opts: TradeOptions = {},
): void {
  const { token, wallet } = handle;
  const key = holdingKey(wallet.address, token.mint);
  const held = ctx.holdings.get(key) ?? 0n;
  if (held <= 0n) throw new Error(`No holdings to sell for ${wallet.name} ${handle.tokenKey}`);
  const qtyRaw = fraction >= 0.9999 ? held : (held * BigInt(Math.round(fraction * 10_000))) / 10_000n;
  if (qtyRaw <= 0n) throw new Error(`Sell fraction too small for ${wallet.name} ${handle.tokenKey}`);
  const maxAge = currentAgeHours(token, ctx.anchor) - 0.005;
  const age = clamp(ageHours, 0.01, maxAge);
  const ts = Math.round(token.launchTime + age * HOUR);
  const quote = ctx.priceAt(token, ts);
  if (!quote) throw new Error(`No pool price for ${handle.tokenKey} at age ${age}h`);
  const qtyUi = Number(qtyRaw) / 10 ** token.decimals;
  const notional = qtyUi * quote.priceNumber;
  const impact = clamp(notional / Math.max(1, quote.liquidityUsd / 2), 0.002, 0.25);
  const feeRate = 0.003 + (opts.extraSlippageBps ?? 0) / 10_000;
  const execPrice = Math.max(quote.priceNumber * (1 - impact - feeRate), quote.priceNumber * 1e-6);
  const grossUsd = qtyUi * execPrice;
  const lamports = BigInt(Math.max(1, Math.round((grossUsd / SYNTHETIC_SOL_USD) * 1e9)));
  const tip = BigInt(opts.tipLamports ?? DEFAULT_TIP);
  ctx.holdings.set(key, held - qtyRaw);
  ctx.events.push({
    chain: "solana",
    signature: syntheticSignature(ctx.seq++, `sell:${wallet.name}:${handle.tokenKey}:${age}`),
    eventIndex: 0,
    slot: Math.round(ts * 2.5),
    blockTime: ts,
    wallet: wallet.address,
    type: "swap_sell",
    mint: token.mint,
    tokenAmountRaw: qtyRaw.toString(),
    tokenDecimals: token.decimals,
    solLamports: lamports.toString(),
    feeLamports: (tip + BigInt(SAMPLE_FEE_BASE)).toString(),
    priorityFeeLamports: tip.toString(),
    solPriceUsd: SYNTHETIC_SOL_USD.toString(),
    priceUsd: execPrice.toPrecision(12),
    dex: token.dex,
    pool: token.pool,
    counterparty: null,
    source: SYNTHETIC_SOURCE,
    confidence: 1,
  });
}

function roundTrip(
  ctx: BuilderContext,
  walletName: string,
  tokenKey: string,
  buyAgeHours: number,
  sells: Array<{ fraction: number; ageHours: number }>,
  notionalUsd: number,
  opts: TradeOptions = {},
): BuyHandle {
  const handle = buy(ctx, walletName, tokenKey, buyAgeHours, notionalUsd, opts);
  for (const s of sells) sell(ctx, handle, s.fraction, s.ageHours, opts);
  return handle;
}

function tokenTransfer(
  ctx: BuilderContext,
  fromName: string,
  toName: string,
  tokenKey: string,
  ageHours: number,
  qtyRaw: bigint,
  kind: "transfer" | "airdrop" = "transfer",
): void {
  const token = tokenByKeyOrThrow(ctx, tokenKey);
  const ts = Math.round(token.launchTime + Math.min(ageHours, currentAgeHours(token, ctx.anchor) - 0.01) * HOUR);
  const sig = syntheticSignature(ctx.seq++, `tt:${fromName}:${toName}:${tokenKey}:${ageHours}`);
  const to = walletOrThrow(ctx, toName).address;
  const from = walletOrThrow(ctx, fromName).address;
  const baseEvent = {
    chain: "solana" as const,
    signature: sig,
    slot: Math.round(ts * 2.5),
    blockTime: ts,
    mint: token.mint,
    tokenAmountRaw: qtyRaw.toString(),
    tokenDecimals: token.decimals,
    solLamports: "0",
    feeLamports: ((kind === "airdrop" ? 0 : DEFAULT_TIP) + SAMPLE_FEE_BASE).toString(),
    priorityFeeLamports: kind === "airdrop" ? "0" : String(DEFAULT_TIP),
    solPriceUsd: String(SYNTHETIC_SOL_USD),
    priceUsd: null,
    dex: null,
    pool: null,
    source: SYNTHETIC_SOURCE,
    confidence: 1,
  };
  if (kind === "airdrop") {
    ctx.holdings.set(holdingKey(to, token.mint), (ctx.holdings.get(holdingKey(to, token.mint)) ?? 0n) + qtyRaw);
    ctx.events.push({ ...baseEvent, eventIndex: 0, wallet: to, type: "airdrop", counterparty: null });
    return;
  }
  const senderHeld = ctx.holdings.get(holdingKey(from, token.mint)) ?? 0n;
  ctx.holdings.set(holdingKey(from, token.mint), senderHeld > qtyRaw ? senderHeld - qtyRaw : 0n);
  ctx.holdings.set(holdingKey(to, token.mint), (ctx.holdings.get(holdingKey(to, token.mint)) ?? 0n) + qtyRaw);
  ctx.events.push({
    ...baseEvent,
    eventIndex: 0,
    wallet: from,
    type: "token_transfer_out",
    counterparty: to,
  });
  ctx.events.push({
    ...baseEvent,
    eventIndex: 1,
    wallet: to,
    type: "token_transfer_in",
    counterparty: from,
  });
}

function solTransfer(ctx: BuilderContext, fromName: string, toName: string, ts: number, sol: number): void {
  const from = walletOrThrow(ctx, fromName).address;
  const to = walletOrThrow(ctx, toName).address;
  const lamports = BigInt(Math.round(sol * 1e9));
  const sig = syntheticSignature(ctx.seq++, `sol:${fromName}:${toName}:${ts}`);
  const base = {
    chain: "solana" as const,
    signature: sig,
    slot: Math.round(ts * 2.5),
    blockTime: Math.round(ts),
    mint: null,
    tokenAmountRaw: null,
    tokenDecimals: null,
    solLamports: lamports.toString(),
    feeLamports: String(SAMPLE_FEE_BASE),
    priorityFeeLamports: "0",
    solPriceUsd: String(SYNTHETIC_SOL_USD),
    priceUsd: null,
    dex: null,
    pool: null,
    source: SYNTHETIC_SOURCE,
    confidence: 1,
  };
  ctx.events.push({ ...base, eventIndex: 0, wallet: from, type: "sol_transfer_out", counterparty: to });
  ctx.events.push({ ...base, eventIndex: 1, wallet: to, type: "sol_transfer_in", counterparty: from });
}

function liquidityEvent(
  ctx: BuilderContext,
  walletName: string,
  tokenKey: string,
  ageHours: number,
  kind: "liquidity_add" | "liquidity_remove",
  tokenQtyRaw: bigint,
  solLamports: bigint,
): void {
  const wallet = walletOrThrow(ctx, walletName);
  const token = tokenByKeyOrThrow(ctx, tokenKey);
  const ts = Math.round(token.launchTime + Math.min(ageHours, currentAgeHours(token, ctx.anchor) - 0.01) * HOUR);
  ctx.events.push({
    chain: "solana",
    signature: syntheticSignature(ctx.seq++, `lp:${walletName}:${tokenKey}:${kind}:${ageHours}`),
    eventIndex: 0,
    slot: Math.round(ts * 2.5),
    blockTime: ts,
    wallet: wallet.address,
    type: kind as EventType,
    mint: token.mint,
    tokenAmountRaw: tokenQtyRaw.toString(),
    tokenDecimals: token.decimals,
    solLamports: solLamports.toString(),
    feeLamports: (DEFAULT_TIP + SAMPLE_FEE_BASE).toString(),
    priorityFeeLamports: String(DEFAULT_TIP),
    solPriceUsd: String(SYNTHETIC_SOL_USD),
    priceUsd: null,
    dex: token.dex,
    pool: token.pool,
    counterparty: null,
    source: SYNTHETIC_SOURCE,
    confidence: 1,
  });
}

function dustQty(ui: number, decimals = 6): bigint {
  return BigInt(Math.round(ui * 10 ** decimals));
}

// ---------------------------------------------------------------------------
// Wallet trading plans
// ---------------------------------------------------------------------------
function planWallets(ctx: BuilderContext): void {
  const anchor = ctx.anchor;
  const nowTs = anchor;

  // 1. Orion — consistent, diversified swing trader
  roundTrip(ctx, "orion", "alpha", 3, [{ fraction: 0.5, ageHours: 30 }, { fraction: 1, ageHours: 200 }], 1200);
  roundTrip(ctx, "orion", "alpha", 300, [{ fraction: 1, ageHours: 1200 }], 900);
  roundTrip(ctx, "orion", "epsilon", 10, [{ fraction: 0.5, ageHours: 200 }, { fraction: 1, ageHours: 700 }], 1000);
  roundTrip(ctx, "orion", "epsilon", 200, [{ fraction: 1, ageHours: 1100 }], 800);
  roundTrip(ctx, "orion", "zeta", 1.5, [{ fraction: 0.4, ageHours: 18 }, { fraction: 1, ageHours: 60 }], 1000);
  roundTrip(ctx, "orion", "kappa", 1.2, [{ fraction: 1, ageHours: 28 }], 800);
  roundTrip(ctx, "orion", "theta", 1.5, [{ fraction: 0.5, ageHours: 7.5 }, { fraction: 1, ageHours: 40 }], 1100);
  roundTrip(ctx, "orion", "lambda", 1, [{ fraction: 0.5, ageHours: 22 }, { fraction: 1, ageHours: 60 }], 900);
  roundTrip(ctx, "orion", "mu", 0.4, [{ fraction: 0.5, ageHours: 11 }, { fraction: 1, ageHours: 36 }], 1000);
  sell(ctx, buy(ctx, "orion", "nu", 0.6, 700), 0.5, 12);
  roundTrip(ctx, "orion", "iota", 1.5, [{ fraction: 1, ageHours: 20 }], 400);
  roundTrip(ctx, "orion", "eta", 3, [{ fraction: 1, ageHours: 40 }], 500);
  roundTrip(ctx, "orion", "eta", 14, [{ fraction: 1, ageHours: 90 }], 350);

  // 2. Vega — high win rate, negative net PnL
  roundTrip(ctx, "vega", "alpha", 4, [{ fraction: 1, ageHours: 34 }], 400);
  roundTrip(ctx, "vega", "alpha", 50, [{ fraction: 1, ageHours: 90 }], 400);
  roundTrip(ctx, "vega", "alpha", 110, [{ fraction: 1, ageHours: 235 }], 400);
  roundTrip(ctx, "vega", "gamma", 3, [{ fraction: 1, ageHours: 23 }], 350);
  roundTrip(ctx, "vega", "zeta", 1, [{ fraction: 1, ageHours: 19 }], 350);
  roundTrip(ctx, "vega", "theta", 0.8, [{ fraction: 1, ageHours: 7.6 }], 400);
  roundTrip(ctx, "vega", "kappa", 0.6, [{ fraction: 1, ageHours: 9 }], 350);
  roundTrip(ctx, "vega", "beta", 1, [{ fraction: 1, ageHours: 10 }], 400);
  // The two losses that wipe out the small wins
  roundTrip(ctx, "vega", "delta", 12, [{ fraction: 1, ageHours: 246 }], 2500);
  roundTrip(ctx, "vega", "iota", 2, [{ fraction: 1, ageHours: 100 }], 1200);

  // 3. Atlas — unrealized-heavy bag holder
  roundTrip(ctx, "atlas", "zeta", 0.8, [{ fraction: 0.1, ageHours: 22 }], 1800);
  roundTrip(ctx, "atlas", "alpha", 4, [{ fraction: 1, ageHours: 150 }], 1200);
  const atlasTheta = roundTrip(ctx, "atlas", "theta", 0.8, [{ fraction: 0.2, ageHours: 7 }], 1500);
  sell(ctx, atlasTheta, 1, 70); // exits the remainder later at a still-profitable level
  buy(ctx, "atlas", "mu", 0.5, 900);
  roundTrip(ctx, "atlas", "iota", 1.5, [{ fraction: 1, ageHours: 30 }], 300);

  // 4. Lumen — transfer / airdrop recipient (unknown cost basis)
  tokenTransfer(ctx, "atlas", "lumen", "alpha", 20, dustQty(60_000)); // atlas bought early; transfer at age 20h
  sell(ctx, { tokenKey: "alpha", token: tokenByKeyOrThrow(ctx, "alpha"), wallet: walletOrThrow(ctx, "lumen"), qtyRaw: dustQty(60_000) }, 0.4, 500);
  sell(ctx, { tokenKey: "alpha", token: tokenByKeyOrThrow(ctx, "alpha"), wallet: walletOrThrow(ctx, "lumen"), qtyRaw: dustQty(60_000) }, 0.4, 900);
  roundTrip(ctx, "lumen", "alpha", 1000, [{ fraction: 1, ageHours: 1500 }], 300);
  tokenTransfer(ctx, "echo", "lumen", "gamma", 40, dustQty(20_000), "airdrop");

  // 5. Dust — ~70 tiny round trips
  const dustRng = new Rng("synthetic:dust");
  const dustTokens = ["alpha", "beta", "gamma", "eta", "kappa", "theta"];
  for (let i = 0; i < 72; i++) {
    const tokenKey = dustRng.pick(dustTokens);
    const token = tokenByKeyOrThrow(ctx, tokenKey);
    const maxAge = currentAgeHours(token, anchor) - 3;
    const buyAge = dustRng.range(1.5, Math.max(2.5, maxAge * 0.85));
    const hold = dustRng.range(0.5, Math.min(48, Math.max(1.5, maxAge - buyAge)));
    if (buyAge + hold > maxAge) continue;
    const size = dustRng.pick([5, 8, 12, 18, 25]);
    roundTrip(ctx, "dust", tokenKey, buyAge, [{ fraction: 1, ageHours: buyAge + hold }], size);
  }

  // 6. Falcon — snipes launch-window entries; some held for under a minute
  const snipeTokens = ["alpha", "zeta", "theta", "kappa", "lambda", "mu"];
  for (const key of snipeTokens) {
    const token = tokenByKeyOrThrow(ctx, key);
    const maxAge = currentAgeHours(token, anchor) - 2;
    roundTrip(ctx, "falcon", key, 0.03, [{ fraction: 1, ageHours: 0.03 + 0.012 }], 900, { tipLamports: 850_000 }); // ~43 seconds
    roundTrip(ctx, "falcon", key, 0.05, [{ fraction: 1, ageHours: 0.06 }], 1100, { tipLamports: 600_000 }); // ~36 seconds
    roundTrip(ctx, "falcon", key, 0.1, [{ fraction: 1, ageHours: Math.min(maxAge, 18) }], 1300, { tipLamports: 350_000 });
    roundTrip(ctx, "falcon", key, 0.4, [{ fraction: 1, ageHours: Math.min(maxAge, 4) }], 800, { tipLamports: 250_000 });
  }
  roundTrip(ctx, "falcon", "nu", 0.02, [{ fraction: 1, ageHours: 0.04 }], 700, { tipLamports: 900_000 });
  roundTrip(ctx, "falcon", "nu", 0.08, [{ fraction: 0.5, ageHours: 9 }], 900, { tipLamports: 300_000 });
  buy(ctx, "falcon", "xi", 0.02, 800, { tipLamports: 900_000 });
  // Falcon also takes late, losing entries
  roundTrip(ctx, "falcon", "beta", 48, [{ fraction: 1, ageHours: 240 }], 700);
  roundTrip(ctx, "falcon", "gamma", 90, [{ fraction: 1, ageHours: 400 }], 600);

  // 7. Pulse — fixed-size bot cadence: a round trip every 45 minutes for ~9 days
  const pulseTokens = ["alpha", "gamma", "beta", "eta", "kappa"];
  const startTs = anchor - 9 * DAY;
  let step = 0;
  for (let t = startTs; t + 3 * HOUR < nowTs; t += 45 * 60) {
    const tokenKey = pulseTokens[step % pulseTokens.length]!;
    const token = tokenByKeyOrThrow(ctx, tokenKey);
    if (t < token.poolReadyTime + 3 * HOUR) {
      step += 1;
      continue;
    }
    const ageH = (t - token.launchTime) / HOUR;
    roundTrip(ctx, "pulse", tokenKey, ageH, [{ fraction: 1, ageHours: ageH + 0.5 }], 150, { tipLamports: 25_000 });
    step += 1;
  }

  // 8. Gap — partial history fixture
  roundTrip(ctx, "gap", "alpha", 10, [{ fraction: 1, ageHours: 200 }], 600);
  roundTrip(ctx, "gap", "gamma", 5, [{ fraction: 1, ageHours: 40 }], 450);
  roundTrip(ctx, "gap", "zeta", 2, [{ fraction: 1, ageHours: 50 }], 500);
  roundTrip(ctx, "gap", "eta", 4, [{ fraction: 1, ageHours: 30 }], 400);

  // 9. Prism — scaled entries/exits
  roundTrip(ctx, "prism", "alpha", 5, [
    { fraction: 0.25, ageHours: 20 }, { fraction: 1 / 3, ageHours: 60 }, { fraction: 0.5, ageHours: 200 }, { fraction: 1, ageHours: 700 },
  ], 1500);
  roundTrip(ctx, "prism", "zeta", 2, [{ fraction: 0.3, ageHours: 15 }, { fraction: 3 / 7, ageHours: 48 }, { fraction: 1, ageHours: 200 }], 1200);
  roundTrip(ctx, "prism", "kappa", 1.5, [{ fraction: 0.5, ageHours: 20 }, { fraction: 1, ageHours: 100 }], 1000);
  const prismTheta = roundTrip(ctx, "prism", "theta", 2, [{ fraction: 0.5, ageHours: 8 }], 900);
  sell(ctx, prismTheta, 1, 100);

  // 10. Echo — airdrop seller + ordinary swaps
  tokenTransfer(ctx, "conduit", "echo", "eta", 20, dustQty(80_000), "airdrop");
  const echoEta = { tokenKey: "eta", token: tokenByKeyOrThrow(ctx, "eta"), wallet: walletOrThrow(ctx, "echo"), qtyRaw: dustQty(80_000) };
  sell(ctx, echoEta, 0.5, 60);
  sell(ctx, echoEta, 1, 120); // half of the remainder stays as an open unknown-basis holding
  roundTrip(ctx, "echo", "gamma", 3, [{ fraction: 1, ageHours: 30 }], 600);
  roundTrip(ctx, "echo", "alpha", 30, [{ fraction: 1, ageHours: 180 }], 700);
  roundTrip(ctx, "echo", "kappa", 2, [{ fraction: 1, ageHours: 28 }], 500);

  // 11. Harbor — liquidity operations + light trading
  liquidityEvent(ctx, "harbor", "alpha", 24, "liquidity_add", dustQty(90_000), BigInt(22 * 1e9));
  liquidityEvent(ctx, "harbor", "alpha", 300, "liquidity_remove", dustQty(90_000), BigInt(22 * 1e9));
  liquidityEvent(ctx, "harbor", "epsilon", 50, "liquidity_add", dustQty(40_000), BigInt(15 * 1e9));
  roundTrip(ctx, "harbor", "gamma", 5, [{ fraction: 1, ageHours: 40 }], 500);
  roundTrip(ctx, "harbor", "epsilon", 20, [{ fraction: 1, ageHours: 400 }], 600);

  // 12. Shared-funder cluster 1: conduit -> north, south, east
  solTransfer(ctx, "conduit", "north", anchor - 74 * DAY, 28);
  solTransfer(ctx, "conduit", "south", anchor - 73.5 * DAY, 26);
  solTransfer(ctx, "conduit", "east", anchor - 73 * DAY, 27);
  solTransfer(ctx, "north", "south", anchor - 20 * DAY, 3);
  tokenTransfer(ctx, "north", "south", "delta", 150, dustQty(5_000)); // an unrelated token transfer between them

  // North
  roundTrip(ctx, "north", "theta", 0.08, [{ fraction: 0.5, ageHours: 7.5 }, { fraction: 1, ageHours: 30 }], 1200);
  roundTrip(ctx, "north", "lambda", 0.1, [{ fraction: 0.5, ageHours: 22 }, { fraction: 1, ageHours: 60 }], 900);
  roundTrip(ctx, "north", "mu", 0.06, [{ fraction: 0.4, ageHours: 11 }, { fraction: 1, ageHours: 40 }], 1100);
  roundTrip(ctx, "north", "kappa", 0.08, [{ fraction: 1, ageHours: 30 }], 900);
  sell(ctx, buy(ctx, "north", "nu", 0.1, 800), 0.5, 11);
  buy(ctx, "north", "xi", 0.12, 600);
  roundTrip(ctx, "north", "iota", 0.2, [{ fraction: 1, ageHours: 20 }], 500);
  // South
  roundTrip(ctx, "south", "theta", 0.15, [{ fraction: 0.5, ageHours: 7.4 }, { fraction: 1, ageHours: 28 }], 1000);
  roundTrip(ctx, "south", "lambda", 0.2, [{ fraction: 1, ageHours: 23 }], 850);
  roundTrip(ctx, "south", "mu", 0.1, [{ fraction: 0.5, ageHours: 11.5 }, { fraction: 1, ageHours: 36 }], 950);
  roundTrip(ctx, "south", "kappa", 0.12, [{ fraction: 1, ageHours: 28 }], 750);
  buy(ctx, "south", "nu", 0.14, 700);
  buy(ctx, "south", "xi", 0.15, 550);
  // East
  roundTrip(ctx, "east", "theta", 0.12, [{ fraction: 0.5, ageHours: 7.6 }, { fraction: 1, ageHours: 26 }], 1100);
  roundTrip(ctx, "east", "lambda", 0.18, [{ fraction: 0.5, ageHours: 22.5 }, { fraction: 1, ageHours: 58 }], 900);
  roundTrip(ctx, "east", "mu", 0.12, [{ fraction: 0.5, ageHours: 12 }, { fraction: 1, ageHours: 38 }], 1000);
  roundTrip(ctx, "east", "kappa", 0.1, [{ fraction: 1, ageHours: 30 }], 800);
  const eastNu = buy(ctx, "east", "nu", 0.12, 750);
  sell(ctx, eastNu, 0.4, 12);
  buy(ctx, "east", "xi", 0.18, 620);
  roundTrip(ctx, "east", "alpha", 10, [{ fraction: 1, ageHours: 250 }], 800);

  // 13. Shared-funder cluster 2: meridian -> wren, kestrel
  solTransfer(ctx, "meridian", "wren", anchor - 45 * DAY, 19);
  solTransfer(ctx, "meridian", "kestrel", anchor - 44.5 * DAY, 21);
  roundTrip(ctx, "wren", "lambda", 0.3, [{ fraction: 0.5, ageHours: 22 }, { fraction: 1, ageHours: 70 }], 650);
  roundTrip(ctx, "wren", "mu", 0.2, [{ fraction: 0.5, ageHours: 11.2 }, { fraction: 1, ageHours: 34 }], 700);
  buy(ctx, "wren", "nu", 0.25, 520);
  buy(ctx, "wren", "xi", 0.2, 450);
  roundTrip(ctx, "kestrel", "lambda", 0.4, [{ fraction: 1, ageHours: 24 }], 600);
  roundTrip(ctx, "kestrel", "mu", 0.25, [{ fraction: 1, ageHours: 36 }], 650);
  buy(ctx, "kestrel", "nu", 0.3, 480);
  buy(ctx, "kestrel", "xi", 0.3, 420);

  // 14. Titan — one-hit wonder: profit concentrated in BETA, five small losers
  roundTrip(ctx, "titan", "beta", 0.8, [{ fraction: 1, ageHours: 11 }], 1500);
  roundTrip(ctx, "titan", "eta", 2, [{ fraction: 1, ageHours: 30 }], 500);
  roundTrip(ctx, "titan", "iota", 1, [{ fraction: 1, ageHours: 60 }], 400);
  roundTrip(ctx, "titan", "gamma", 24, [{ fraction: 1, ageHours: 480 }], 500);
  roundTrip(ctx, "titan", "beta", 60, [{ fraction: 1, ageHours: 200 }], 500);
  roundTrip(ctx, "titan", "kappa", 40, [{ fraction: 1, ageHours: 200 }], 500);

  // 15. Quark — holds DELTA through the liquidity collapse
  buy(ctx, "quark", "delta", 10, 1600);
  buy(ctx, "quark", "delta", 30, 700);
  roundTrip(ctx, "quark", "alpha", 6, [{ fraction: 1, ageHours: 300 }], 800);
  roundTrip(ctx, "quark", "epsilon", 30, [{ fraction: 1, ageHours: 800 }], 700);
  roundTrip(ctx, "quark", "eta", 2, [{ fraction: 1, ageHours: 36 }], 500);
  roundTrip(ctx, "quark", "kappa", 1.5, [{ fraction: 1, ageHours: 28 }], 600);

  // 16. Nova — independent skilled trader
  roundTrip(ctx, "nova", "theta", 0.5, [{ fraction: 0.5, ageHours: 7 }, { fraction: 1, ageHours: 50 }], 1500);
  roundTrip(ctx, "nova", "lambda", 0.6, [{ fraction: 0.5, ageHours: 22 }, { fraction: 1, ageHours: 100 }], 1200);
  roundTrip(ctx, "nova", "mu", 0.3, [{ fraction: 1, ageHours: 36 }], 1000);
  buy(ctx, "nova", "nu", 0.5, 700);
  roundTrip(ctx, "nova", "kappa", 0.8, [{ fraction: 1, ageHours: 30 }], 1000);
  roundTrip(ctx, "nova", "alpha", 8, [{ fraction: 1, ageHours: 400 }], 1100);
  roundTrip(ctx, "nova", "iota", 24, [{ fraction: 1, ageHours: 100 }], 500);
  roundTrip(ctx, "nova", "zeta", 1, [{ fraction: 1, ageHours: 20 }], 1200);
}

// ---------------------------------------------------------------------------
// World construction
// ---------------------------------------------------------------------------
export function buildWorld(anchorSec: number): SyntheticWorld {
  const anchor = Math.round(anchorSec);
  const tokens: SyntheticToken[] = SYNTHETIC_TOKENS.map((def) => {
    const launchTime = Math.round(anchor - def.launchDaysAgo * DAY);
    const mint = syntheticAddress("mint", def.key);
    return {
      key: def.key,
      mint,
      symbol: def.symbol,
      name: def.name,
      decimals: def.decimals,
      launchTime,
      poolReadyTime: launchTime,
      basePriceUsd: def.basePriceUsd,
      points: def.points,
      liqPeakUsd: def.liqPeakUsd,
      rug: def.rug ? { ageHours: def.rug.ageHours, liqAfterUsd: def.rug.liqAfterUsd, ts: Math.round(launchTime + def.rug.ageHours * HOUR) } : undefined,
      dex: def.dex,
      pool: syntheticAddress("pool", `${def.key}:${def.dex}`),
      deployer: syntheticAddress("deployer", def.key),
      riskNotes: def.riskNotes ?? [],
    };
  });
  const tokenByKey = new Map(tokens.map((t) => [t.key, t]));
  const tokenByMint = new Map(tokens.map((t) => [t.mint, t]));

  const wallets: SyntheticWallet[] = SYNTHETIC_WALLETS.map((def) => ({
    address: syntheticAddress("wallet", def.name),
    name: def.name,
    label: def.label,
    archetypeHint: def.archetypeHint,
    role: def.role,
    description: def.description,
    partialHistory: def.partialHistory ?? def.name === "gap",
  }));
  const walletByName = new Map(wallets.map((w) => [w.name, w]));
  const walletByAddress = new Map(wallets.map((w) => [w.address, w]));

  const entities = new Map<string, { label: string; kind: "wallet" | "funding_source" | "deployer" | "project" }>();
  for (const w of wallets) entities.set(w.address, { label: w.label, kind: w.role === "funding_source" ? "funding_source" : "wallet" });
  for (const t of tokens) {
    entities.set(t.deployer, { label: `${t.symbol} deployer`, kind: "deployer" });
    entities.set(t.pool, { label: `${t.symbol} ${t.dex} pool`, kind: "project" });
  }

  const phasesByMint = new Map<string, [number, number, number]>();
  for (const t of tokens) phasesByMint.set(t.mint, phaseFor(t.mint));
  const priceAt = (token: SyntheticToken, ts: number): SyntheticPrice | null => {
    const phases = phasesByMint.get(token.mint)!;
    return makePriceAt(phases)(token, ts);
  };

  const ctx: BuilderContext = {
    anchor,
    seq: 0,
    events: [],
    holdings: new Map(),
    tokenByKey,
    walletByName,
    priceAt,
    // placeholder fields below are not used by helpers
  } as unknown as BuilderContext;

  planWallets(ctx);

  // Group by wallet and sort chronologically
  const eventsByWallet = new Map<string, NormalizedEvent[]>();
  for (const w of wallets) eventsByWallet.set(w.address, []);
  for (const e of ctx.events) {
    const list = eventsByWallet.get(e.wallet);
    if (list) list.push(e);
  }
  for (const list of eventsByWallet.values()) {
    list.sort((a, b) => a.blockTime - b.blockTime || a.eventIndex - b.eventIndex || a.signature.localeCompare(b.signature));
  }

  const coverageByWallet = new Map<string, CoverageBase>();
  for (const w of wallets) {
    const own = eventsByWallet.get(w.address) ?? [];
    const sigs = [...new Set(own.map((e) => e.signature))];
    const first = own.length > 0 ? Math.min(...own.map((e) => e.blockTime)) : null;
    const last = own.length > 0 ? Math.max(...own.map((e) => e.blockTime)) : null;
    if (w.partialHistory) {
      coverageByWallet.set(w.address, {
        source: SYNTHETIC_SOURCE,
        signaturesInspected: Math.max(1, sigs.length + 3),
        signatureCoverage: 0.55,
        firstIndexedTs: first,
        lastIndexedTs: last,
        providerTruncated: true,
        missingRanges: [
          {
            fromTs: Math.round(anchor - 95 * DAY),
            toTs: Math.round(anchor - 40 * DAY),
            reason: "Synthetic fixture: provider history limit reached; older signatures were not returned.",
          },
        ],
        notes: ["Synthetic fixture: partial history (55% coverage)."],
      });
    } else {
      coverageByWallet.set(w.address, {
        source: SYNTHETIC_SOURCE,
        signaturesInspected: sigs.length,
        signatureCoverage: 1,
        firstIndexedTs: first,
        lastIndexedTs: last,
        providerTruncated: false,
        missingRanges: [],
        notes: ["Synthetic fixture dataset — not live chain data."],
      });
    }
  }

  const tokenInfo = (token: SyntheticToken): TokenInfo => ({
    mint: token.mint,
    symbol: token.symbol,
    name: token.name,
    decimals: token.decimals,
    launchTime: token.launchTime,
    poolReadyTime: token.poolReadyTime,
    rugTime: token.rug?.ts ?? null,
    dex: token.dex,
    deployer: token.deployer,
  });

  return {
    anchor,
    tokens,
    tokenByKey,
    tokenByMint,
    wallets,
    walletByName,
    walletByAddress,
    entities,
    events: ctx.events,
    eventsByWallet,
    coverageByWallet,
    priceAt,
    latestPrice(token: SyntheticToken, atTs?: number): SyntheticPrice | null {
      const ts = atTs ?? Math.max(anchor, Math.floor(Date.now() / 1000));
      return priceAt(token, ts);
    },
    priceSeries(token: SyntheticToken, fromTs: number, toTs: number, maxPoints = 120): PricePoint[] {
      const start = Math.max(fromTs, token.poolReadyTime);
      const end = Math.max(toTs, start);
      const count = Math.max(2, Math.min(maxPoints, Math.floor((end - start) / 60) + 1));
      const out: PricePoint[] = [];
      for (let i = 0; i < count; i++) {
        const ts = count === 1 ? start : Math.round(start + ((end - start) * i) / (count - 1));
        const p = priceAt(token, ts);
        if (p) {
          out.push({ ts, priceUsd: p.priceUsd, liquidityUsd: String(p.liquidityUsd), source: SYNTHETIC_SOURCE, dex: p.dex, pool: p.pool });
        }
      }
      return out;
    },
    tokenInfo,
  };
}

// ---------------------------------------------------------------------------
// Configured singleton (anchor persisted in DB as app_meta.synthetic_world_epoch)
// ---------------------------------------------------------------------------
let cachedWorld: SyntheticWorld | null = null;

export function configureSyntheticWorld(anchorSec: number): SyntheticWorld {
  if (!cachedWorld || cachedWorld.anchor !== Math.round(anchorSec)) {
    cachedWorld = buildWorld(anchorSec);
  }
  return cachedWorld;
}

export function getSyntheticWorld(): SyntheticWorld {
  if (!cachedWorld) {
    // Fallback for tests / tooling that never configured an anchor. The app seeds the anchor
    // before any provider call, so request handling always uses the persisted anchor.
    cachedWorld = buildWorld(Math.floor(Date.now() / 1000));
  }
  return cachedWorld;
}

export function resetSyntheticWorldCache(): void {
  cachedWorld = null;
}

export function syntheticTokenByMint(mint: string): SyntheticToken | null {
  return getSyntheticWorld().tokenByMint.get(mint) ?? null;
}
