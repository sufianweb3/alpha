import type {
  AnalyticsSnapshot,
  BehaviorProfile,
  ClosedTrade,
  ConcentrationStats,
  CoverageBase,
  CoverageSummary,
  EquityPoint,
  LaunchQualification,
  NormalizedEvent,
  PerformanceMetrics,
  PnlBucket,
  Position,
  PositionFlag,
  PricePoint,
  TokenInfo,
} from "@/lib/domain/types";
import {
  divRound,
  impliedPriceE12,
  lamportsToMicroUsd,
  parseBigIntString,
  priceToE12,
  tokenRawToUsdMicro,
  usdToMicro,
  USD_SCALE,
} from "@/lib/math/decimal";

export const ACCOUNTING_VERSION = "accounting@1.0.0";
/** A launch entry qualifies when the wallet's first buy lands within this window after pool readiness. */
export const EARLY_WINDOW_MINUTES = 60;
const EARLY_WINDOW_SECONDS = EARLY_WINDOW_MINUTES * 60;
const DAY = 86_400;
const HOUR = 3_600;

export interface PriceLookup {
  /** Price point at or immediately before `ts` (never looks into the future). */
  priceAt(mint: string, ts: number): PricePoint | null;
  /** Latest known price point (used only for current unrealized valuation). */
  latest(mint: string): PricePoint | null;
  /** Price points sampled in [fromTs, toTs]. */
  series(mint: string, fromTs: number, toTs: number, maxPoints?: number): PricePoint[];
}

export interface AccountingInput {
  wallet: string;
  events: NormalizedEvent[];
  tokens: Map<string, TokenInfo>;
  prices: PriceLookup;
  dataSource: string;
  now: number;
  coverageBase?: CoverageBase;
  /** Optional precomputed launch qualifications (used by services with global buyer data). */
  analyticsVersion?: string;
}

interface Lot {
  qty: bigint;
  /** null = unknown cost basis (transfer in / airdrop). */
  costMicro: bigint | null;
  feeMicro: bigint;
  openTs: number;
  openSig: string;
  source: "buy" | "transfer_in" | "airdrop" | "mint";
}

interface MintState {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  lots: Lot[];
  realizedMicro: bigint;
  uncertainProceedsMicro: bigint;
  feesMicro: bigint;
  costBasisRemovedByTransferMicro: bigint;
  capitalDeployedMicro: bigint;
  volumeMicro: bigint;
  totalBoughtRaw: bigint;
  totalSoldRaw: bigint;
  transferredInQtyRaw: bigint;
  oversoldQtyRaw: bigint;
  buyCount: number;
  sellCount: number;
  tradeCount: number;
  closedTrades: ClosedTrade[];
  firstEntryTs: number | null;
  lastActivityTs: number | null;
  closedTs: number | null;
  wasEverOpen: boolean;
  flags: Set<PositionFlag>;
  dex: string | null;
  buySignatures: Map<string, number>;
}

const KNOWN_EVENT_TYPES = new Set<string>([
  "swap_buy",
  "swap_sell",
  "token_transfer_in",
  "token_transfer_out",
  "sol_transfer_in",
  "sol_transfer_out",
  "mint",
  "burn",
  "airdrop",
  "liquidity_add",
  "liquidity_remove",
  "account_create",
  "fee",
  "program_interaction",
]);

function parseUsdMicro(value: string | null | undefined): bigint | null {
  if (value === null || value === undefined || value === "") return null;
  try {
    return usdToMicro(value);
  } catch {
    return null;
  }
}

function parsePrice(value: string | null | undefined): bigint | null {
  if (value === null || value === undefined || value === "") return null;
  try {
    const p = priceToE12(value);
    return p > 0n ? p : null;
  } catch {
    return null;
  }
}

function bucketAdd(
  buckets: Map<string, { label: string; pnl: bigint; trades: number; wins: number; volume: bigint }>,
  key: string,
  label: string,
  pnl: bigint,
  volume: bigint,
): void {
  const b = buckets.get(key) ?? { label, pnl: 0n, trades: 0, wins: 0, volume: 0n };
  b.pnl += pnl;
  b.trades += 1;
  if (pnl > 0n) b.wins += 1;
  b.volume += volume;
  buckets.set(key, b);
}

function toBuckets(
  buckets: Map<string, { label: string; pnl: bigint; trades: number; wins: number; volume: bigint }>,
): PnlBucket[] {
  return [...buckets.entries()]
    .map(([key, b]) => ({
      key,
      label: b.label,
      realizedPnlMicro: b.pnl.toString(),
      trades: b.trades,
      wins: b.wins,
      volumeMicro: b.volume.toString(),
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

function medianBigInt(values: bigint[]): bigint | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return divRound(sorted[mid - 1]! + sorted[mid]!, 2n);
}

function utcDay(ts: number): string {
  return new Date(ts * 1000).toISOString().slice(0, 10);
}

export function emptyAnalytics(wallet: string, dataSource: string, now: number, note: string): AnalyticsSnapshot {
  const coverage: CoverageSummary = {
    source: dataSource,
    firstIndexedTs: null,
    lastIndexedTs: null,
    signaturesInspected: 0,
    eventsStored: 0,
    tradeEvents: 0,
    nonTradeEvents: 0,
    classificationRate: 0,
    signatureCoverage: 0,
    missingRanges: [],
    priceCoverageAtTrades: 0,
    priceHistoryCoverage: 0,
    unknownBasisEventCount: 0,
    pnlCompleteness: "estimated",
    coveragePct: 0,
    providerTruncated: false,
    notes: [note],
    computedAt: now,
  };
  const metrics: PerformanceMetrics = {
    realizedPnlMicro: "0",
    unrealizedPnlMicro: "0",
    totalPnlMicro: "0",
    grossProfitMicro: "0",
    grossLossMicro: "0",
    netPnlMicro: "0",
    feesMicro: "0",
    uncertainRealizedMicro: "0",
    uncertainHoldingsValueMicro: "0",
    capitalDeployedMicro: "0",
    peakCapitalMicro: "0",
    roiOnDeployed: null,
    roiOnPeakCapital: null,
    closedTrades: 0,
    openPositions: 0,
    winningTrades: 0,
    losingTrades: 0,
    winRate: null,
    profitFactor: null,
    profitFactorNote: "No closed trades.",
    expectancyMicro: null,
    avgWinMicro: null,
    avgLossMicro: null,
    medianWinMicro: null,
    medianLossMicro: null,
    payoffRatio: null,
    maxDrawdownMicro: "0",
    maxDrawdownPct: null,
    avgHoldingSeconds: null,
    medianHoldingSeconds: null,
    maxConsecutiveWins: 0,
    maxConsecutiveLosses: 0,
    totalVolumeMicro: "0",
    tradeCount: 0,
    buys: 0,
    sells: 0,
    avgTradeSizeMicro: null,
    avgMfePct: null,
    avgMaePct: null,
    avgCaptureRatio: null,
    concentration: { topTokenProfitShare: null, topTokenVolumeShare: 0, tokenHhi: 0, distinctTokens: 0 },
    winRateNote: "No closed trades.",
    profitFactorReliable: false,
    hasUnknownBasis: false,
    unknownBasisEvents: 0,
    tradesPerDay: null,
    activeDays: 0,
  };
  const behavior: BehaviorProfile = {
    archetype: "Unclassified",
    archetypeConfidence: 0,
    tags: [],
    tradesPerDay: 0,
    activeDays: 0,
    tradesUnder60sShare: 0,
    avgHoldingSeconds: null,
    medianTradeSizeMicro: null,
    tradeSizeCv: null,
    distinctTokens: 0,
    distinctDexes: 0,
    buyShare: 0,
    burstRatio: 0,
    interTradeCv: null,
    distinctActiveHours: 0,
    activeHoursUtc: [],
    earlyLaunchCount: 0,
  };
  return {
    wallet,
    computedAt: now,
    analyticsVersion: ACCOUNTING_VERSION,
    dataSource,
    metrics,
    positions: [],
    closedTrades: [],
    equityCurve: [],
    pnlByToken: [],
    pnlByDex: [],
    pnlByPeriod: [],
    coverage,
    behavior,
    launches: [],
    eventCount: 0,
  };
}

/**
 * Reconstruct positions and performance for a single wallet.
 *
 * Accounting policy (v1, see DATA_DICTIONARY.md):
 *  - FIFO lot matching for verified cost basis.
 *  - Swap buys create lots; swap sells consume FIFO lots and realize PnL.
 *  - Token transfers in, airdrops and mints create FIFO lots with UNKNOWN cost basis. Selling them
 *    records proceeds as "uncertain" and never counts as verified PnL.
 *  - Token transfers out consume FIFO lots without realizing PnL.
 *  - Liquidity add/remove events are recorded but excluded from trading inventory.
 *  - SOL transfers are not PnL; they are used only for funding relationships.
 */
export function computeAnalytics(input: AccountingInput): AnalyticsSnapshot {
  const { wallet, prices, now } = input;
  const tokens = input.tokens;
  const events = [...input.events].sort(
    (a, b) =>
      a.blockTime - b.blockTime ||
      a.slot - b.slot ||
      a.signature.localeCompare(b.signature) ||
      a.eventIndex - b.eventIndex,
  );

  const mints = new Map<string, MintState>();
  const flagsGlobal = new Set<PositionFlag>();
  let feesGlobal = 0n;
  let openCostMicro = 0n;
  let peakCapitalMicro = 0n;
  let tradeCount = 0;
  let buys = 0;
  let sells = 0;
  let totalVolumeMicro = 0n;
  let priceableTrades = 0;
  let pricedTrades = 0;
  let unknownBasisEvents = 0;
  const tradeTimestamps: number[] = [];
  const tradeSizes: bigint[] = [];
  const dexes = new Set<string>();
  const hours = new Map<number, number>();
  const allClosedTrades: ClosedTrade[] = [];

  const getMint = (mint: string): MintState => {
    let state = mints.get(mint);
    if (!state) {
      const info = tokens.get(mint);
      state = {
        mint,
        symbol: info?.symbol ?? `${mint.slice(0, 4)}…${mint.slice(-4)}`,
        name: info?.name ?? "Unresolved token",
        decimals: info?.decimals ?? 6,
        lots: [],
        realizedMicro: 0n,
        uncertainProceedsMicro: 0n,
        feesMicro: 0n,
        costBasisRemovedByTransferMicro: 0n,
        capitalDeployedMicro: 0n,
        volumeMicro: 0n,
        totalBoughtRaw: 0n,
        totalSoldRaw: 0n,
        transferredInQtyRaw: 0n,
        oversoldQtyRaw: 0n,
        buyCount: 0,
        sellCount: 0,
        tradeCount: 0,
        closedTrades: [],
        firstEntryTs: null,
        lastActivityTs: null,
        closedTs: null,
        wasEverOpen: false,
        flags: new Set<PositionFlag>(),
        dex: info?.dex ?? null,
        buySignatures: new Map(),
      };
      mints.set(mint, state);
    }
    return state;
  };

  const markActivity = (state: MintState, ts: number): void => {
    state.lastActivityTs = ts;
    if (state.firstEntryTs === null) state.firstEntryTs = ts;
  };

  const recomputeOpenCost = (): void => {
    let cost = 0n;
    for (const state of mints.values()) {
      for (const lot of state.lots) if (lot.costMicro !== null) cost += lot.costMicro;
    }
    openCostMicro = cost;
  };

  const consumeFifo = (
    state: MintState,
    qty: bigint,
    ts: number,
  ): {
    matchedTotal: bigint;
    matchedKnown: bigint;
    matchedUnknown: bigint;
    knownCost: bigint;
    knownFee: bigint;
    knownLots: Array<{ lot: Lot; qty: bigint; cost: bigint; fee: bigint }>;
    oversold: bigint;
  } => {
    let remaining = qty;
    let matchedKnown = 0n;
    let matchedUnknown = 0n;
    let knownCost = 0n;
    let knownFee = 0n;
    const knownLots: Array<{ lot: Lot; qty: bigint; cost: bigint; fee: bigint }> = [];
    while (remaining > 0n && state.lots.length > 0) {
      const lot = state.lots[0]!;
      const take = remaining < lot.qty ? remaining : lot.qty;
      remaining -= take;
      if (lot.costMicro === null) {
        matchedUnknown += take;
        lot.qty -= take;
      } else {
        const costPart = lot.qty === take ? lot.costMicro : divRound(lot.costMicro * take, lot.qty);
        const feePart = lot.qty === take ? lot.feeMicro : divRound(lot.feeMicro * take, lot.qty);
        lot.costMicro -= costPart;
        lot.feeMicro -= feePart;
        lot.qty -= take;
        matchedKnown += take;
        knownCost += costPart;
        knownFee += feePart;
        knownLots.push({ lot, qty: take, cost: costPart, fee: feePart });
      }
      if (lot.qty === 0n) state.lots.shift();
    }
    // Unknown-basis quantity that was never observed entering the wallet (e.g. missing history).
    const oversold = remaining;
    matchedUnknown += oversold;
    return {
      matchedTotal: matchedKnown + matchedUnknown,
      matchedKnown,
      matchedUnknown,
      knownCost,
      knownFee,
      knownLots,
      oversold,
    };
  };

  for (const event of events) {
    const ts = event.blockTime;
    const hour = Math.floor(ts / HOUR) % 24;
    const qty = parseBigIntString(event.tokenAmountRaw);
    const lamports = parseBigIntString(event.solLamports);
    const feeLamports = parseBigIntString(event.feeLamports);
    const solPriceMicro = parseUsdMicro(event.solPriceUsd);
    const feeMicro = solPriceMicro !== null ? lamportsToMicroUsd(feeLamports, solPriceMicro) : 0n;
    const type = event.type;

    if ((type === "swap_buy" || type === "swap_sell") && event.mint && qty > 0n) {
      const state = getMint(event.mint);
      const eventPrice = parsePrice(event.priceUsd);
      if (event.dex) {
        dexes.add(event.dex);
        if (!state.dex) state.dex = event.dex;
      }
      const solValueMicro =
        solPriceMicro !== null && lamports > 0n ? lamportsToMicroUsd(lamports, solPriceMicro) : null;
      let tradeValueMicro: bigint;
      if (solValueMicro !== null) {
        tradeValueMicro = solValueMicro;
      } else if (eventPrice !== null) {
        // Fall back to the recorded execution price when the SOL price was not attached.
        tradeValueMicro = tokenRawToUsdMicro(qty, eventPrice, state.decimals);
        state.flags.add("missing_sol_price");
        flagsGlobal.add("missing_sol_price");
      } else {
        // No price context at all: classify as unknown rather than inventing a valuation.
        state.flags.add("missing_price_at_trade");
        flagsGlobal.add("missing_price_at_trade");
        continue;
      }
      if (eventPrice === null) {
        state.flags.add("missing_price_at_trade");
        flagsGlobal.add("missing_price_at_trade");
      }

      tradeCount += 1;
      tradeTimestamps.push(ts);
      state.tradeCount += 1;
      markActivity(state, ts);
      hours.set(hour, (hours.get(hour) ?? 0) + 1);
      feesGlobal += feeMicro;
      state.feesMicro += feeMicro;

      if (type === "swap_buy") {
        buys += 1;
        state.buyCount += 1;
        state.capitalDeployedMicro += tradeValueMicro + feeMicro;
        state.volumeMicro += tradeValueMicro;
        totalVolumeMicro += tradeValueMicro;
        tradeSizes.push(tradeValueMicro);
        state.totalBoughtRaw += qty;
        state.lots.push({
          qty,
          costMicro: tradeValueMicro + feeMicro,
          feeMicro,
          openTs: ts,
          openSig: event.signature,
          source: "buy",
        });
        state.wasEverOpen = true;
        state.closedTs = null;
        if (!state.buySignatures.has(event.signature)) state.buySignatures.set(event.signature, ts);
        pricedTrades += eventPrice !== null ? 1 : 0;
        priceableTrades += 1;
      } else {
        sells += 1;
        state.sellCount += 1;
        state.totalSoldRaw += qty;
        state.volumeMicro += tradeValueMicro;
        totalVolumeMicro += tradeValueMicro;
        tradeSizes.push(tradeValueMicro);
        const proceedsNet = tradeValueMicro - feeMicro;
        const result = consumeFifo(state, qty, ts);

        // Allocate net proceeds proportionally between known-basis and unknown-basis quantity.
        const proceedsKnown =
          result.matchedTotal > 0n
            ? divRound(proceedsNet * result.matchedKnown, result.matchedTotal)
            : 0n;
        const proceedsUnknown = proceedsNet - proceedsKnown;

        if (result.oversold > 0n) {
          state.oversoldQtyRaw += result.oversold;
          state.flags.add("oversold_unknown_basis");
          flagsGlobal.add("oversold_unknown_basis");
          unknownBasisEvents += 1;
        }
        if (result.matchedUnknown > 0n) {
          state.uncertainProceedsMicro += proceedsUnknown;
          unknownBasisEvents += 1;
        }

        if (result.matchedKnown > 0n) {
          const pnl = proceedsKnown - result.knownCost;
          state.realizedMicro += pnl;
          const feeAttributable = result.knownFee + divRound(feeMicro * result.matchedKnown, result.matchedTotal);
          const earliestOpen = result.knownLots.reduce<number | null>(
            (min, l) => (min === null || l.lot.openTs < min ? l.lot.openTs : min),
            null,
          )!;
          const buySigs = [...new Set(result.knownLots.map((l) => l.lot.openSig))];
          const entryPriceE12 = impliedPriceE12(result.knownCost, result.matchedKnown, state.decimals);
          const exitPriceE12 = impliedPriceE12(proceedsKnown, result.matchedKnown, state.decimals);
          const costNumber = Number(result.knownCost) / 1e6;
          const pnlNumber = Number(pnl) / 1e6;
          const trade: ClosedTrade = {
            id: `${event.signature}:${event.eventIndex}:${state.mint}`,
            wallet,
            mint: state.mint,
            symbol: state.symbol,
            entryTs: earliestOpen,
            exitTs: ts,
            holdingSeconds: Math.max(0, ts - earliestOpen),
            qtyRaw: result.matchedKnown.toString(),
            costMicro: result.knownCost.toString(),
            proceedsMicro: proceedsKnown.toString(),
            pnlMicro: pnl.toString(),
            feesMicro: feeAttributable.toString(),
            entryPrice: (Number(entryPriceE12) / 1e12).toPrecision(12),
            exitPrice: (Number(exitPriceE12) / 1e12).toPrecision(12),
            returnPct: costNumber > 0 ? pnlNumber / costNumber : 0,
            mfePct: null,
            maePct: null,
            isWin: pnl > 0n,
            dex: event.dex ?? state.dex,
            buySignatures: buySigs,
            sellSignature: event.signature,
          };
          state.closedTrades.push(trade);
          allClosedTrades.push(trade);
        }
        pricedTrades += eventPrice !== null ? 1 : 0;
        priceableTrades += 1;
      }
      recomputeOpenCost();
      if (openCostMicro > peakCapitalMicro) peakCapitalMicro = openCostMicro;
      continue;
    }

    if ((type === "token_transfer_in" || type === "airdrop" || type === "mint") && event.mint && qty > 0n) {
      const state = getMint(event.mint);
      state.lots.push({
        qty,
        costMicro: null,
        feeMicro: 0n,
        openTs: ts,
        openSig: event.signature,
        source: type === "airdrop" ? "airdrop" : type === "mint" ? "mint" : "transfer_in",
      });
      state.transferredInQtyRaw += qty;
      state.wasEverOpen = true;
      state.closedTs = null;
      markActivity(state, ts);
      const flag: PositionFlag =
        type === "airdrop" ? "uncertain_basis_airdrop" : "uncertain_basis_transfer_in";
      state.flags.add(flag);
      flagsGlobal.add(flag);
      unknownBasisEvents += 1;
      recomputeOpenCost();
      continue;
    }

    if (type === "token_transfer_out" && event.mint && qty > 0n) {
      const state = getMint(event.mint);
      const result = consumeFifo(state, qty, ts);
      if (result.oversold > 0n) {
        state.oversoldQtyRaw += result.oversold;
        state.flags.add("oversold_unknown_basis");
        flagsGlobal.add("oversold_unknown_basis");
      }
      state.costBasisRemovedByTransferMicro += result.knownCost;
      markActivity(state, ts);
      if (state.lots.length === 0 && state.wasEverOpen) state.closedTs = ts;
      recomputeOpenCost();
      continue;
    }

    if ((type === "liquidity_add" || type === "liquidity_remove") && event.mint) {
      const state = getMint(event.mint);
      state.flags.add("liquidity_operations_excluded");
      flagsGlobal.add("liquidity_operations_excluded");
      markActivity(state, ts);
    }
  }

  // -------------------------------------------------------------------------
  // Mark-to-market, MFE/MAE, positions
  // -------------------------------------------------------------------------
  const positions: Position[] = [];
  let unrealizedTotal = 0n;
  let uncertainHoldingsValue = 0n;
  let hasUnpricedOpen = false;
  let openPositionsCount = 0;

  for (const state of mints.values()) {
    // MFE / MAE for closed trades using only price points inside the holding window.
    for (const trade of state.closedTrades) {
      const points = prices.series(state.mint, trade.entryTs, trade.exitTs, 60);
      if (points.length === 0) continue;
      const entry = Number(trade.entryPrice);
      if (!(entry > 0)) continue;
      let min = entry;
      let max = entry;
      for (const p of points) {
        const value = Number(p.priceUsd);
        if (!Number.isFinite(value) || value <= 0) continue;
        if (value < min) min = value;
        if (value > max) max = value;
      }
      trade.mfePct = (max - entry) / entry;
      trade.maePct = (min - entry) / entry;
    }

    let openKnownQty = 0n;
    let openKnownCost = 0n;
    let openUnknownQty = 0n;
    let openQty = 0n;
    let unknownBasisQty = 0n;
    let cheapestOpenTs: number | null = null;
    for (const lot of state.lots) {
      openQty += lot.qty;
      if (lot.costMicro !== null) {
        openKnownQty += lot.qty;
        openKnownCost += lot.costMicro;
        if (cheapestOpenTs === null) cheapestOpenTs = lot.openTs;
      } else {
        openUnknownQty += lot.qty;
        unknownBasisQty += lot.qty;
      }
    }
    const open = openQty > 0n;
    const latest = prices.latest(state.mint);

    let unrealizedPnl: bigint | null = 0n;
    if (open) {
      openPositionsCount += 1;
      if (latest === null) {
        unrealizedPnl = null;
        state.flags.add("unpriced");
        flagsGlobal.add("unpriced");
        hasUnpricedOpen = true;
      } else {
        const priceE12 = parsePrice(latest.priceUsd);
        if (priceE12 === null) {
          unrealizedPnl = null;
          state.flags.add("unpriced");
          flagsGlobal.add("unpriced");
          hasUnpricedOpen = true;
        } else {
          const valueKnown = tokenRawToUsdMicro(openKnownQty, priceE12, state.decimals);
          const valueUnknown = tokenRawToUsdMicro(openUnknownQty, priceE12, state.decimals);
          unrealizedPnl = valueKnown - openKnownCost;
          unrealizedTotal += unrealizedPnl;
          uncertainHoldingsValue += valueUnknown;
        }
      }
    }

    const closedTrades = state.closedTrades;
    const realized = state.realizedMicro;
    let averageEntryPrice: string | null = null;
    if (openKnownQty > 0n) {
      averageEntryPrice = (Number(openKnownCost) / Number(openKnownQty)).toPrecision(12);
    } else if (closedTrades.length > 0) {
      let cost = 0n;
      let qty = 0n;
      for (const t of closedTrades) {
        cost += BigInt(t.costMicro);
        qty += BigInt(t.qtyRaw);
      }
      if (qty > 0n) averageEntryPrice = (Number(cost) / Number(qty)).toPrecision(12);
    }
    let averageExitPrice: string | null = null;
    if (closedTrades.length > 0) {
      let proceeds = 0n;
      let qty = 0n;
      for (const t of closedTrades) {
        proceeds += BigInt(t.proceedsMicro);
        qty += BigInt(t.qtyRaw);
      }
      if (qty > 0n) averageExitPrice = (Number(proceeds) / Number(qty)).toPrecision(12);
    }

    const closedTs = open ? null : state.closedTs ?? state.lastActivityTs;
    const isWin = !open && closedTrades.length > 0 ? realized > 0n : null;

    positions.push({
      wallet,
      mint: state.mint,
      symbol: state.symbol,
      name: state.name,
      status: open ? "open" : "closed",
      isWin,
      firstEntryTs: state.firstEntryTs,
      lastActivityTs: state.lastActivityTs,
      closedTs,
      holdingSeconds:
        state.firstEntryTs !== null
          ? Math.max(0, (closedTs ?? state.lastActivityTs ?? state.firstEntryTs) - state.firstEntryTs)
          : null,
      totalBoughtRaw: state.totalBoughtRaw.toString(),
      totalSoldRaw: state.totalSoldRaw.toString(),
      openQtyRaw: openQty.toString(),
      unknownBasisQtyRaw: unknownBasisQty.toString(),
      costBasisOpenMicro: openKnownCost.toString(),
      averageEntryPrice,
      averageExitPrice,
      realizedPnlMicro: realized.toString(),
      uncertainRealizedPnlMicro: state.uncertainProceedsMicro.toString(),
      unrealizedPnlMicro: open ? (unrealizedPnl === null ? null : unrealizedPnl.toString()) : "0",
      totalPnlMicro: open ? (unrealizedPnl === null ? null : (realized + unrealizedPnl).toString()) : realized.toString(),
      feesMicro: state.feesMicro.toString(),
      tradeCount: state.tradeCount,
      closedTradeCount: closedTrades.length,
      flags: [...state.flags],
    });
  }
  positions.sort((a, b) => (b.lastActivityTs ?? 0) - (a.lastActivityTs ?? 0));

  // -------------------------------------------------------------------------
  // Metrics
  // -------------------------------------------------------------------------
  allClosedTrades.sort((a, b) => a.exitTs - b.exitTs || a.id.localeCompare(b.id));

  let grossProfit = 0n;
  let grossLoss = 0n;
  const winPnls: bigint[] = [];
  const lossPnls: bigint[] = [];
  let winning = 0;
  let losing = 0;
  let consecutiveWins = 0;
  let consecutiveLosses = 0;
  let maxConsecutiveWins = 0;
  let maxConsecutiveLosses = 0;
  let mfeSum = 0;
  let maeSum = 0;
  let mfeCount = 0;
  let captureSum = 0;
  let captureCount = 0;
  let realizedCheck = 0n;

  const equityCurve: EquityPoint[] = [];
  const tokenProfit = new Map<string, bigint>();
  const tokenVolume = new Map<string, bigint>();
  const dexBuckets = new Map<string, { label: string; pnl: bigint; trades: number; wins: number; volume: bigint }>();
  const periodBuckets = new Map<string, { label: string; pnl: bigint; trades: number; wins: number; volume: bigint }>();

  let cumulative = 0n;
  let peakEquity = 0n;
  let maxDrawdown = 0n;
  let peakForPct = 0n;
  let maxDrawdownPct = 0;
  const holdingSeconds: number[] = [];

  for (const trade of allClosedTrades) {
    const pnl = BigInt(trade.pnlMicro);
    realizedCheck += pnl;
    const cost = BigInt(trade.costMicro);
    tokenProfit.set(trade.mint, (tokenProfit.get(trade.mint) ?? 0n) + pnl);
    tokenVolume.set(trade.mint, (tokenVolume.get(trade.mint) ?? 0n) + cost);
    bucketAdd(dexBuckets, trade.dex ?? "unknown", trade.dex ?? "Unresolved venue", pnl, cost);
    const day = utcDay(trade.exitTs);
    bucketAdd(periodBuckets, day, day, pnl, cost);
    holdingSeconds.push(trade.holdingSeconds);

    if (pnl > 0n) {
      grossProfit += pnl;
      winPnls.push(pnl);
      winning += 1;
      consecutiveWins += 1;
      consecutiveLosses = 0;
      if (consecutiveWins > maxConsecutiveWins) maxConsecutiveWins = consecutiveWins;
    } else if (pnl < 0n) {
      grossLoss += pnl;
      lossPnls.push(-pnl);
      losing += 1;
      consecutiveLosses += 1;
      consecutiveWins = 0;
      if (consecutiveLosses > maxConsecutiveLosses) maxConsecutiveLosses = consecutiveLosses;
    } else {
      consecutiveWins = 0;
      consecutiveLosses = 0;
    }
    if (trade.mfePct !== null && trade.maePct !== null) {
      mfeSum += trade.mfePct;
      maeSum += trade.maePct;
      mfeCount += 1;
      if (pnl > 0n && trade.mfePct > 0) {
        captureSum += trade.returnPct / trade.mfePct;
        captureCount += 1;
      }
    }
    cumulative += pnl;
    equityCurve.push({ ts: trade.exitTs, realizedMicro: cumulative.toString(), unrealizedMicro: null });
    if (cumulative > peakEquity) {
      // Drawdown measured against peak equity above the zero baseline.
      peakEquity = cumulative;
    }
    const dd = peakEquity - cumulative;
    if (dd > maxDrawdown) maxDrawdown = dd;
    if (peakEquity > peakForPct) peakForPct = peakEquity;
    if (dd > 0n && peakForPct > 0n) {
      const pct = Number(dd) / Number(peakForPct);
      if (pct > maxDrawdownPct) maxDrawdownPct = pct;
    }
  }

  const closedCount = allClosedTrades.length;
  const realizedPnl = realizedCheck;
  const capitalDeployed = [...mints.values()].reduce((acc, m) => acc + m.capitalDeployedMicro, 0n);
  const peakCapital = peakCapitalMicro;
  const internalProfitFactor = grossLoss < 0n ? Number(grossProfit) / Number(-grossLoss) : null;

  // Concentration
  const tokenVolumes = [...tokenVolume.values()];
  const volumeSum = tokenVolumes.reduce((a, b) => a + b, 0n);
  let topTokenVolumeShare = 0;
  if (volumeSum > 0n) {
    const maxVol = tokenVolumes.reduce((a, b) => (b > a ? b : a), 0n);
    topTokenVolumeShare = Number(maxVol) / Number(volumeSum);
  }
  let tokenHhi = 0;
  if (volumeSum > 0n) {
    for (const v of tokenVolumes) {
      const share = Number(v) / Number(volumeSum);
      tokenHhi += share * share;
    }
  }
  const positiveTokenProfits = [...tokenProfit.entries()].filter(([, p]) => p > 0n);
  const positiveProfitSum = positiveTokenProfits.reduce((a, [, p]) => a + p, 0n);
  const topTokenProfitShare =
    positiveProfitSum > 0n
      ? Number(positiveTokenProfits.reduce((a, [, p]) => (p > a ? p : a), 0n)) / Number(positiveProfitSum)
      : null;
  const concentration: ConcentrationStats = {
    topTokenProfitShare,
    topTokenVolumeShare,
    tokenHhi,
    distinctTokens: stateTokenCount(mints),
  };

  const firstTradeTs = tradeTimestamps.length > 0 ? Math.min(...tradeTimestamps) : null;
  const lastTradeTs = tradeTimestamps.length > 0 ? Math.max(...tradeTimestamps) : null;
  const activeDays = new Set(tradeTimestamps.map(utcDay)).size;
  const spanDays =
    firstTradeTs !== null && lastTradeTs !== null ? Math.max(1, (lastTradeTs - firstTradeTs) / DAY) : null;
  const tradesPerDay = tradeCount > 0 && spanDays !== null ? tradeCount / spanDays : null;

  const volumeSumForAvg = tradeSizes.reduce((a, b) => a + b, 0n);
  const avgTradeSize = tradeSizes.length > 0 ? divRound(volumeSumForAvg, BigInt(tradeSizes.length)) : null;

  const pnlValues = allClosedTrades.map((t) => BigInt(t.pnlMicro));
  const medianWin = medianBigInt(winPnls);
  const medianLoss = medianBigInt(lossPnls);

  let profitFactorNote: string | null = null;
  let profitFactorReliable = true;
  if (closedCount === 0) {
    profitFactorNote = "No closed trades; profit factor is undefined.";
    profitFactorReliable = false;
  } else if (grossLoss === 0n) {
    profitFactorNote =
      winning > 0
        ? "No losing closed trades in this sample; profit factor is undefined (not infinite)."
        : "No profitable closed trades; profit factor is 0.";
    profitFactorReliable = false;
  }

  const winRate = closedCount > 0 ? winning / closedCount : null;
  let winRateNote: string | null = null;
  if (closedCount > 0 && closedCount < 10) winRateNote = `Small sample (${closedCount} closed trades).`;

  // Final equity-curve point at "now": realized cumulative plus unrealized marks (if all open positions are priced).
  if (equityCurve.length === 0) {
    equityCurve.push({ ts: now, realizedMicro: "0", unrealizedMicro: hasUnpricedOpen ? null : unrealizedTotal.toString() });
  } else if (openPositionsCount > 0) {
    const last = equityCurve[equityCurve.length - 1]!;
    if (last.ts < now) {
      equityCurve.push({
        ts: now,
        realizedMicro: last.realizedMicro,
        unrealizedMicro: hasUnpricedOpen ? null : unrealizedTotal.toString(),
      });
    } else {
      last.unrealizedMicro = hasUnpricedOpen ? null : unrealizedTotal.toString();
    }
  }

  let unknownBasisRemaining = 0n;
  for (const p of positions) unknownBasisRemaining += BigInt(p.unknownBasisQtyRaw);
  const hasUnknownBasis = flagsGlobal.has("uncertain_basis_transfer_in") || flagsGlobal.has("uncertain_basis_airdrop") || flagsGlobal.has("oversold_unknown_basis") || unknownBasisEvents > 0;

  const metrics: PerformanceMetrics = {
    realizedPnlMicro: realizedPnl.toString(),
    unrealizedPnlMicro: hasUnpricedOpen ? null : unrealizedTotal.toString(),
    totalPnlMicro: hasUnpricedOpen ? null : (realizedPnl + unrealizedTotal).toString(),
    grossProfitMicro: grossProfit.toString(),
    grossLossMicro: grossLoss.toString(),
    netPnlMicro: realizedPnl.toString(),
    feesMicro: feesGlobal.toString(),
    uncertainRealizedMicro: [...mints.values()].reduce((a, m) => a + m.uncertainProceedsMicro, 0n).toString(),
    uncertainHoldingsValueMicro: uncertainHoldingsValue.toString(),
    capitalDeployedMicro: capitalDeployed.toString(),
    peakCapitalMicro: peakCapital.toString(),
    roiOnDeployed: capitalDeployed > 0n ? Number(realizedPnl) / Number(capitalDeployed) : null,
    roiOnPeakCapital: peakCapital > 0n ? Number(realizedPnl) / Number(peakCapital) : null,
    closedTrades: closedCount,
    openPositions: openPositionsCount,
    winningTrades: winning,
    losingTrades: losing,
    winRate,
    profitFactor: internalProfitFactor,
    profitFactorNote,
    expectancyMicro: closedCount > 0 ? divRound(realizedPnl, BigInt(closedCount)).toString() : null,
    avgWinMicro: winPnls.length > 0 ? divRound(grossProfit, BigInt(winPnls.length)).toString() : null,
    avgLossMicro: lossPnls.length > 0 ? (-divRound(-grossLoss, BigInt(lossPnls.length))).toString() : null,
    medianWinMicro: medianWin === null ? null : medianWin.toString(),
    medianLossMicro: medianLoss === null ? null : (-medianLoss).toString(),
    payoffRatio:
      winPnls.length > 0 && lossPnls.length > 0
        ? Number(grossProfit) / winPnls.length / (Number(-grossLoss) / lossPnls.length)
        : null,
    maxDrawdownMicro: maxDrawdown.toString(),
    maxDrawdownPct: peakForPct > 0n ? maxDrawdownPct : null,
    avgHoldingSeconds:
      holdingSeconds.length > 0 ? holdingSeconds.reduce((a, b) => a + b, 0) / holdingSeconds.length : null,
    medianHoldingSeconds:
      holdingSeconds.length > 0
        ? [...holdingSeconds].sort((a, b) => a - b)[Math.floor(holdingSeconds.length / 2)]!
        : null,
    maxConsecutiveWins,
    maxConsecutiveLosses,
    totalVolumeMicro: totalVolumeMicro.toString(),
    tradeCount,
    buys,
    sells,
    avgTradeSizeMicro: avgTradeSize === null ? null : avgTradeSize.toString(),
    avgMfePct: mfeCount > 0 ? mfeSum / mfeCount : null,
    avgMaePct: mfeCount > 0 ? maeSum / mfeCount : null,
    avgCaptureRatio: captureCount > 0 ? captureSum / captureCount : null,
    concentration,
    winRateNote,
    profitFactorReliable,
    hasUnknownBasis,
    unknownBasisEvents,
    tradesPerDay,
    activeDays,
  };

  // -------------------------------------------------------------------------
  // Launches (early-launch pattern evidence)
  // -------------------------------------------------------------------------
  const launches = computeLaunchQualifications(events, tokens, prices, now);
  const earlyLaunchCount = launches.filter((l) => l.isQualifying).length;

  // -------------------------------------------------------------------------
  // Behavior profile (heuristic, fully derived from observed events)
  // -------------------------------------------------------------------------
  const behavior = computeBehavior({
    events,
    trades: allClosedTrades,
    metrics,
    tradeSizes,
    tradeTimestamps,
    holdingSeconds,
    dexes,
    hours,
    mints,
    earlyLaunchCount,
  });

  // -------------------------------------------------------------------------
  // Coverage & confidence
  // -------------------------------------------------------------------------
  const base: CoverageBase =
    input.coverageBase ?? {
      source: input.dataSource,
      signaturesInspected: new Set(events.map((e) => e.signature)).size,
      signatureCoverage: 1,
      firstIndexedTs: events.length > 0 ? Math.min(...events.map((e) => e.blockTime)) : null,
      lastIndexedTs: events.length > 0 ? Math.max(...events.map((e) => e.blockTime)) : null,
      providerTruncated: false,
      missingRanges: [],
      notes: [],
    };
  const knownEvents = events.filter((e) => KNOWN_EVENT_TYPES.has(e.type) && e.type !== "unknown").length;
  const classificationRate = events.length > 0 ? knownEvents / events.length : 0;
  const nonTradeEvents = events.length - tradeCount;
  const priceCoverageAtTrades = priceableTrades > 0 ? pricedTrades / priceableTrades : 0;
  // Price-history coverage: share of held token-days with at least one price point available.
  let heldTokenDays = 0;
  let coveredTokenDays = 0;
  for (const state of mints.values()) {
    if (state.closedTrades.length === 0) continue;
    const from = Math.min(...state.closedTrades.map((t) => t.entryTs));
    const to = Math.max(...state.closedTrades.map((t) => t.exitTs));
    const days = Math.max(1, Math.ceil((to - from) / DAY));
    const probeDays = Math.min(days, 30);
    for (let i = 0; i < probeDays; i++) {
      const ts = from + ((to - from) * i) / Math.max(1, probeDays - 1);
      heldTokenDays += 1;
      if (prices.priceAt(state.mint, ts) !== null) coveredTokenDays += 1;
    }
  }
  const priceHistoryCoverage = heldTokenDays > 0 ? coveredTokenDays / heldTokenDays : priceCoverageAtTrades;
  const unknownPenalty = Math.min(1, unknownBasisEvents / Math.max(1, tradeCount + unknownBasisEvents));
  const coveragePct = Math.round(
    100 *
      (0.5 * base.signatureCoverage +
        0.2 * classificationRate +
        0.2 * priceCoverageAtTrades * priceHistoryCoverage +
        0.1 * (1 - unknownPenalty)),
  );
  const completeness: CoverageSummary["pnlCompleteness"] =
    base.providerTruncated || base.missingRanges.length > 0
      ? "partial"
      : hasUnknownBasis || base.signatureCoverage < 0.999 || hasUnpricedOpen
        ? "partial"
        : base.signatureCoverage < 1
          ? "partial"
          : "complete";
  const notes = [...base.notes];
  if (base.providerTruncated) notes.push("Provider scan limit reached; older history was not ingested.");
  if (hasUnknownBasis) notes.push("Some tokens entered via transfer/airdrop with unknown cost basis; proceeds are excluded from verified PnL.");
  if (hasUnpricedOpen) notes.push("At least one open position could not be priced; unrealized PnL is N/A.");

  const coverage: CoverageSummary = {
    source: base.source,
    firstIndexedTs: base.firstIndexedTs,
    lastIndexedTs: base.lastIndexedTs,
    signaturesInspected: base.signaturesInspected,
    eventsStored: events.length,
    tradeEvents: tradeCount,
    nonTradeEvents,
    classificationRate,
    signatureCoverage: base.signatureCoverage,
    missingRanges: base.missingRanges,
    priceCoverageAtTrades,
    priceHistoryCoverage,
    unknownBasisEventCount: unknownBasisEvents,
    pnlCompleteness: completeness === "complete" && closedCount === 0 ? "partial" : completeness,
    coveragePct,
    providerTruncated: base.providerTruncated,
    notes,
    computedAt: now,
  };

  return {
    wallet,
    computedAt: now,
    analyticsVersion: input.analyticsVersion ?? ACCOUNTING_VERSION,
    dataSource: input.dataSource,
    metrics,
    positions,
    closedTrades: allClosedTrades,
    equityCurve,
    pnlByToken: toBuckets(buildTokenBuckets(allClosedTrades, tokens)),
    pnlByDex: toBuckets(dexBuckets),
    pnlByPeriod: toBuckets(periodBuckets),
    coverage,
    behavior,
    launches,
    eventCount: events.length,
  };
}

function stateTokenCount(mints: Map<string, MintState>): number {
  return [...mints.values()].filter((m) => m.tradeCount > 0).length;
}

function buildTokenBuckets(
  trades: ClosedTrade[],
  tokens: Map<string, TokenInfo>,
): Map<string, { label: string; pnl: bigint; trades: number; wins: number; volume: bigint }> {
  const map = new Map<string, { label: string; pnl: bigint; trades: number; wins: number; volume: bigint }>();
  for (const t of trades) {
    bucketAdd(map, t.mint, tokens.get(t.mint)?.symbol ?? t.symbol, BigInt(t.pnlMicro), BigInt(t.costMicro));
  }
  return map;
}

export function computeLaunchQualifications(
  events: NormalizedEvent[],
  tokens: Map<string, TokenInfo>,
  prices: PriceLookup,
  now: number,
): LaunchQualification[] {
  const firstBuyByMint = new Map<string, NormalizedEvent>();
  const buys = events
    .filter((e) => e.type === "swap_buy" && e.mint && parseBigIntString(e.tokenAmountRaw) > 0n)
    .sort((a, b) => a.blockTime - b.blockTime || a.eventIndex - b.eventIndex);
  for (const e of buys) {
    if (e.mint && !firstBuyByMint.has(e.mint)) firstBuyByMint.set(e.mint, e);
  }
  const out: LaunchQualification[] = [];
  for (const [mint, firstBuy] of firstBuyByMint) {
    const info = tokens.get(mint);
    if (!info || info.launchTime === null) continue;
    const poolReady = info.poolReadyTime ?? info.launchTime;
    const minutesAfterPool = (firstBuy.blockTime - poolReady) / 60;
    const isQualifying = minutesAfterPool >= -0.5 && minutesAfterPool <= EARLY_WINDOW_MINUTES;
    const entryPrice = parsePrice(firstBuy.priceUsd);
    const windowEnd = Math.min(now, firstBuy.blockTime + 7 * DAY);
    let peakPrice: bigint | null = null;
    const points = prices.series(mint, firstBuy.blockTime, windowEnd, 240);
    for (const p of points) {
      const price = parsePrice(p.priceUsd);
      if (price !== null && (peakPrice === null || price > peakPrice)) peakPrice = price;
    }
    const latest = prices.priceAt(mint, Math.min(now, firstBuy.blockTime + 7 * DAY)) ?? prices.latest(mint);
    const latestPrice = latest ? parsePrice(latest.priceUsd) : null;
    let peakMultiple: number | null = null;
    let priceChange: number | null = null;
    if (entryPrice !== null && entryPrice > 0n) {
      if (peakPrice !== null) peakMultiple = Number(peakPrice) / Number(entryPrice);
      if (latestPrice !== null) priceChange = (Number(latestPrice) - Number(entryPrice)) / Number(entryPrice);
    }
    let outcome: LaunchQualification["outcome"] = "unknown";
    if (info.rugTime !== undefined && info.rugTime !== null && info.rugTime >= firstBuy.blockTime && info.rugTime <= windowEnd) {
      outcome = "rug";
    } else if (peakMultiple !== null && priceChange !== null) {
      if (peakMultiple >= 2 && priceChange >= 0.25) outcome = "up_big";
      else if (priceChange >= 0.15) outcome = "up";
      else if (priceChange <= -0.15) outcome = "down";
      else outcome = "flat";
    }
    const reasons: string[] = [];
    reasons.push(
      isQualifying
        ? `First buy ${minutesAfterPool.toFixed(1)} min after pool readiness (within ${EARLY_WINDOW_MINUTES} min window).`
        : `First buy ${minutesAfterPool.toFixed(1)} min after pool readiness (outside ${EARLY_WINDOW_MINUTES} min window).`,
    );
    if (peakMultiple !== null) reasons.push(`Peak ${peakMultiple.toFixed(2)}x vs entry within 7 days.`);
    if (outcome === "rug") reasons.push("Pool liquidity collapsed while the position was open (rugged in dataset).");
    out.push({
      mint,
      symbol: info.symbol,
      launchTime: info.launchTime,
      poolReadyTime: poolReady,
      firstEntryTs: firstBuy.blockTime,
      minutesAfterPool,
      isQualifying,
      entryPriceUsd: entryPrice !== null ? (Number(entryPrice) / 1e12).toPrecision(12) : null,
      priceChangeSinceEntryPct: priceChange,
      peakPriceUsd: peakPrice !== null ? (Number(peakPrice) / 1e12).toPrecision(12) : null,
      peakMultipleFromEntry: peakMultiple,
      outcome,
      reasoning: reasons.join(" "),
      entrySignature: firstBuy.signature,
    });
  }
  return out.sort((a, b) => a.firstEntryTs - b.firstEntryTs);
}

function computeBehavior(args: {
  events: NormalizedEvent[];
  trades: ClosedTrade[];
  metrics: PerformanceMetrics;
  tradeSizes: bigint[];
  tradeTimestamps: number[];
  holdingSeconds: number[];
  dexes: Set<string>;
  hours: Map<number, number>;
  mints: Map<string, MintState>;
  earlyLaunchCount: number;
}): BehaviorProfile {
  const { events, trades, metrics, tradeSizes, tradeTimestamps, holdingSeconds, dexes, hours, mints } = args;
  const tradeEvents = events
    .filter((e) => e.type === "swap_buy" || e.type === "swap_sell")
    .sort((a, b) => a.blockTime - b.blockTime);
  const gaps: number[] = [];
  for (let i = 1; i < tradeEvents.length; i++) {
    const gap = tradeEvents[i]!.blockTime - tradeEvents[i - 1]!.blockTime;
    if (gap >= 0) gaps.push(gap);
  }
  const burstRatio =
    tradeEvents.length > 1 ? gaps.filter((g) => g < 60).length / Math.max(1, gaps.length) : 0;
  let interTradeCv: number | null = null;
  if (gaps.length >= 3) {
    const meanGap = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    if (meanGap > 0) {
      const variance = gaps.reduce((a, b) => a + (b - meanGap) ** 2, 0) / gaps.length;
      interTradeCv = Math.sqrt(variance) / meanGap;
    }
  }
  let tradeSizeCv: number | null = null;
  if (tradeSizes.length >= 2) {
    const nums = tradeSizes.map((s) => Number(s) / 1e6);
    const meanSize = nums.reduce((a, b) => a + b, 0) / nums.length;
    if (meanSize > 0) {
      const variance = nums.reduce((a, b) => a + (b - meanSize) ** 2, 0) / nums.length;
      tradeSizeCv = Math.sqrt(variance) / meanSize;
    }
  }
  const sortedSizes = [...tradeSizes].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const medianSize = sortedSizes.length > 0 ? sortedSizes[Math.floor(sortedSizes.length / 2)]! : null;
  const tradesUnder60sShare =
    trades.length > 0 ? trades.filter((t) => t.holdingSeconds < 60).length / trades.length : 0;
  const activeHoursUtc = [...hours.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([h]) => h);
  const buyShare = metrics.tradeCount > 0 ? metrics.buys / metrics.tradeCount : 0;
  const tradesPerActiveDay = metrics.tradesPerDay ?? 0;
  const unrealized = metrics.unrealizedPnlMicro !== null ? BigInt(metrics.unrealizedPnlMicro) : 0n;
  const realizedAbs = metrics.realizedPnlMicro !== "0" ? absBigInt(BigInt(metrics.realizedPnlMicro)) : 0n;
  const unrealizedShare =
    absBigInt(unrealized) + realizedAbs > 0n ? Number(absBigInt(unrealized)) / Number(absBigInt(unrealized) + realizedAbs) : 0;

  const tags: string[] = [];
  if (metrics.closedTrades > 0 && metrics.closedTrades < 10) tags.push("small_sample");
  if (metrics.concentration.topTokenProfitShare !== null && metrics.concentration.topTokenProfitShare > 0.6 && metrics.closedTrades >= 3)
    tags.push("profit_concentrated");
  if (metrics.maxDrawdownPct !== null && metrics.maxDrawdownPct > 0.3) tags.push("high_drawdown");
  if (metrics.hasUnknownBasis) tags.push("unknown_cost_basis");
  if (metrics.profitFactor !== null && metrics.profitFactor < 1 && metrics.closedTrades >= 3) tags.push("loss_making");
  if (metrics.winRate !== null && metrics.winRate >= 0.6 && metrics.realizedPnlMicro.startsWith("-")) tags.push("high_winrate_negative_pnl");
  if (tradesUnder60sShare > 0.4 && trades.length >= 3) tags.push("ultra_short_holding");
  if (unrealizedShare > 0.6 && unrealized !== 0n) tags.push("unrealized_heavy");
  if (args.earlyLaunchCount >= 2) tags.push("repeat_early_launch");
  if (mints.size > 0) {
    let partialSeller = false;
    for (const m of mints.values()) if (m.buyCount > 0 && m.sellCount > 1) partialSeller = true;
    if (partialSeller) tags.push("scaled_exits");
  }
  if (events.some((e) => e.type === "liquidity_add" || e.type === "liquidity_remove")) tags.push("liquidity_operations_excluded");
  if (eventPriorityShare(events) > 0.5) tags.push("priority_fee_user");

  // Archetype (single label by priority; heuristic, shown with a confidence value)
  let archetype = "Discretionary trader";
  let archetypeConfidence = 0.5;
  const botLike =
    (interTradeCv !== null && interTradeCv < 0.35 && tradeEvents.length >= 12) ||
    (burstRatio > 0.6 && tradeEvents.length >= 10);
  if (args.earlyLaunchCount >= 2 && metrics.closedTrades + args.earlyLaunchCount >= 3) {
    archetype = "Early-launch participant";
    archetypeConfidence = Math.min(0.9, 0.55 + args.earlyLaunchCount * 0.08);
  } else if (tradesUnder60sShare > 0.5 && trades.length >= 3) {
    archetype = "Sniper / ultra-short holding";
    archetypeConfidence = 0.7;
  } else if (botLike) {
    archetype = "Automated / high-frequency";
    archetypeConfidence = 0.6;
  } else if (metrics.closedTrades >= 8 && (metrics.winRate ?? 0) >= 0.55 && (metrics.profitFactor ?? 0) >= 1.5) {
    archetype = "Consistent trader";
    archetypeConfidence = 0.65;
  } else if (unrealizedShare > 0.6 && unrealized > 0n) {
    archetype = "Unrealized-heavy holder";
    archetypeConfidence = 0.6;
  } else if (metrics.hasUnknownBasis && metrics.tradeCount <= 4) {
    archetype = "Transfer / airdrop recipient";
    archetypeConfidence = 0.6;
  } else if (metrics.tradeCount === 0) {
    archetype = "No observable trading";
    archetypeConfidence = 0.8;
  } else if (tradesPerActiveDay > 4) {
    archetype = "High-frequency trader";
    archetypeConfidence = 0.55;
  }

  return {
    archetype,
    archetypeConfidence,
    tags,
    tradesPerDay: metrics.tradesPerDay ?? 0,
    activeDays: metrics.activeDays,
    tradesUnder60sShare,
    avgHoldingSeconds: metrics.avgHoldingSeconds,
    medianTradeSizeMicro: medianSize === null ? null : medianSize.toString(),
    tradeSizeCv,
    distinctTokens: metrics.concentration.distinctTokens,
    distinctDexes: dexes.size,
    buyShare,
    burstRatio,
    interTradeCv,
    distinctActiveHours: hours.size,
    activeHoursUtc,
    earlyLaunchCount: args.earlyLaunchCount,
  };
}

function absBigInt(v: bigint): bigint {
  return v < 0n ? -v : v;
}

function eventPriorityShare(events: NormalizedEvent[]): number {
  const trades = events.filter((e) => e.type === "swap_buy" || e.type === "swap_sell");
  if (trades.length === 0) return 0;
  return trades.filter((e) => parseBigIntString(e.priorityFeeLamports) > 0n).length / trades.length;
}

export const _internal = { USD_SCALE };
