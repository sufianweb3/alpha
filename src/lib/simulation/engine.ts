import type {
  SimulationOpenPosition,
  SimulationProfileParams,
  SimulationResult,
  SimulationTrade,
  SimulatedTradeStatus,
  TokenInfo,
  NormalizedEvent,
  PnlBucket,
} from "@/lib/domain/types";
import type { PriceLookup } from "@/lib/accounting/engine";
import {
  divRound,
  impliedPriceE12,
  lamportsToMicroUsd,
  parseBigIntString,
  priceToE12,
  tokenRawToUsdMicro,
  usdMicroToTokenRaw,
  usdToMicro,
  type MicroUsd,
  type PriceE12,
} from "@/lib/math/decimal";
import { Rng } from "@/lib/math/prng";
import { clamp, smoothstep } from "@/lib/math/stats";
import { createHash } from "node:crypto";

export const SIMULATOR_VERSION = "copy-sim@1.0.0";

export interface SimulationInput {
  wallet: string;
  events: NormalizedEvent[];
  tokens: Map<string, TokenInfo>;
  prices: PriceLookup;
  profileId: string;
  profileName: string;
  params: SimulationProfileParams;
  dataSource: string;
  now: number;
}

// ---------------------------------------------------------------------------
// Profile defaults
// ---------------------------------------------------------------------------
export const PROFILE_DEFAULTS: SimulationProfileParams = {
  sizingMode: "percent",
  orderSizeUsd: 250,
  percentEquity: 10,
  startingBalanceUsd: 10_000,
  maxPositionPctOfEquity: 25,
  maxConcurrentPositions: 8,
  maxPortfolioExposurePct: 75,
  detectionDelaySec: 5,
  executionLatencySec: 2,
  slippageBps: 60,
  dexFeeBps: 30,
  priorityFeeLamports: 300_000,
  baseFeeLamports: 5_000,
  failureRate: 0.03,
  minLiquidityUsd: 50_000,
  maxPriceImpactPct: 3,
  maxOrderPctOfLiquidity: 0.5,
  minFillUsd: 75,
  stopLossPct: 35,
  takeProfitPct: 120,
  maxHoldingHours: 168,
  mirrorTraderSells: true,
  ammImpactModel: "constant_product",
  evaluationHorizonHours: 168,
  feeSolPriceUsd: 170,
};

export function normalizeProfileParams(input: Partial<SimulationProfileParams> | null | undefined): SimulationProfileParams {
  const merged = { ...PROFILE_DEFAULTS, ...(input ?? {}) };
  const num = (v: unknown, fallback: number, min: number, max: number): number => {
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? clamp(n, min, max) : fallback;
  };
  return {
    sizingMode: merged.sizingMode === "percent" ? "percent" : "fixed",
    orderSizeUsd: num(merged.orderSizeUsd, PROFILE_DEFAULTS.orderSizeUsd, 1, 1_000_000),
    percentEquity: num(merged.percentEquity, PROFILE_DEFAULTS.percentEquity, 0.1, 100),
    startingBalanceUsd: num(merged.startingBalanceUsd, PROFILE_DEFAULTS.startingBalanceUsd, 10, 100_000_000),
    maxPositionPctOfEquity: num(merged.maxPositionPctOfEquity, PROFILE_DEFAULTS.maxPositionPctOfEquity, 0.1, 100),
    maxConcurrentPositions: Math.round(num(merged.maxConcurrentPositions, PROFILE_DEFAULTS.maxConcurrentPositions, 1, 200)),
    maxPortfolioExposurePct: num(merged.maxPortfolioExposurePct, PROFILE_DEFAULTS.maxPortfolioExposurePct, 1, 100),
    detectionDelaySec: num(merged.detectionDelaySec, PROFILE_DEFAULTS.detectionDelaySec, 0, 3600),
    executionLatencySec: num(merged.executionLatencySec, PROFILE_DEFAULTS.executionLatencySec, 0, 600),
    slippageBps: num(merged.slippageBps, PROFILE_DEFAULTS.slippageBps, 0, 2000),
    dexFeeBps: num(merged.dexFeeBps, PROFILE_DEFAULTS.dexFeeBps, 0, 500),
    priorityFeeLamports: Math.round(num(merged.priorityFeeLamports, PROFILE_DEFAULTS.priorityFeeLamports, 0, 100_000_000)),
    baseFeeLamports: Math.round(num(merged.baseFeeLamports, PROFILE_DEFAULTS.baseFeeLamports, 0, 100_000_000)),
    failureRate: num(merged.failureRate, PROFILE_DEFAULTS.failureRate, 0, 1),
    minLiquidityUsd: num(merged.minLiquidityUsd, PROFILE_DEFAULTS.minLiquidityUsd, 0, 1_000_000_000),
    maxPriceImpactPct: num(merged.maxPriceImpactPct, PROFILE_DEFAULTS.maxPriceImpactPct, 0.01, 100),
    maxOrderPctOfLiquidity: num(merged.maxOrderPctOfLiquidity, PROFILE_DEFAULTS.maxOrderPctOfLiquidity, 0.01, 100),
    minFillUsd: num(merged.minFillUsd, PROFILE_DEFAULTS.minFillUsd, 1, 1_000_000),
    stopLossPct: merged.stopLossPct === null ? null : num(merged.stopLossPct, 35, 0.5, 100),
    takeProfitPct: merged.takeProfitPct === null ? null : num(merged.takeProfitPct, 120, 0.5, 100_000),
    maxHoldingHours: merged.maxHoldingHours === null ? null : num(merged.maxHoldingHours, 168, 0.01, 24 * 365),
    mirrorTraderSells: merged.mirrorTraderSells !== false,
    ammImpactModel: "constant_product",
    evaluationHorizonHours: num(merged.evaluationHorizonHours, PROFILE_DEFAULTS.evaluationHorizonHours, 1, 24 * 365),
    feeSolPriceUsd: num(merged.feeSolPriceUsd, PROFILE_DEFAULTS.feeSolPriceUsd, 1, 100_000),
  };
}

export function hashParams(params: unknown): string {
  const stable = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => [k, stable(v)]),
      );
    }
    return value;
  };
  return createHash("sha256").update(JSON.stringify(stable(params))).digest("hex").slice(0, 16);
}

// ---------------------------------------------------------------------------
// Internal state
// ---------------------------------------------------------------------------
interface FollowerLot {
  qtyRaw: bigint;
  costMicro: bigint;
  entryTs: number;
  fillPrice: PriceE12;
}

interface FollowerPosition {
  mint: string;
  symbol: string;
  decimals: number;
  lots: FollowerLot[];
  entryAttemptTs: number;
  firstSignalTs: number;
  lastCheckedTs: number;
  unexitableLogged: boolean;
  impaired: boolean;
  impairmentReason: string | null;
  feesMicro: bigint;
  buySignalSignature: string;
}

interface BuySignalSummary {
  requestedMicro: bigint;
  fillMicro: bigint;
  ts: number;
}

const DAY = 86_400;

function utcDay(ts: number): string {
  return new Date(ts * 1000).toISOString().slice(0, 10);
}

function hourBucket(ts: number): string {
  return new Date(ts * 1000).toISOString().slice(0, 13).replace("T", " ") + ":00";
}

/**
 * Simulate a follower copying every observable swap of `wallet`.
 * Look-ahead safety: only price points at or before the simulated decision time are read.
 */
export function simulateCopy(input: SimulationInput): SimulationResult {
  const params = normalizeProfileParams(input.params);
  const { prices, tokens, now } = input;
  const paramsHash = hashParams(params);
  const startMicro = usdToMicro(params.startingBalanceUsd);
  const solPriceMicro = usdToMicro(params.feeSolPriceUsd);
  const priorityFeeMicro = lamportsToMicroUsd(BigInt(params.priorityFeeLamports), solPriceMicro);
  const baseFeeMicro = lamportsToMicroUsd(BigInt(params.baseFeeLamports), solPriceMicro);
  const totalTxFeeMicro = priorityFeeMicro + baseFeeMicro;
  const delaySec = params.detectionDelaySec + params.executionLatencySec;

  const trades: SimulationTrade[] = [];
  const positions = new Map<string, FollowerPosition>();
  const traderQty = new Map<string, bigint>();
  const buySignals: BuySignalSummary[] = [];
  const equityCurve: Array<{ ts: number; equityMicro: bigint; cashMicro: bigint; unrealizedMicro: bigint }> = [];

  let cash: MicroUsd = startMicro;
  let realizedTotal = 0n;
  let feesTotal = 0n;
  let dexFeesTotal = 0n;
  let priorityFeesTotal = 0n;
  let networkFeesTotal = 0n;
  let slippageCost = 0n;
  let impactCost = 0n;
  let winCount = 0;
  let lossCount = 0;
  let grossProfit = 0n;
  let grossLoss = 0n;
  let liquidityUtilSum = 0;
  let liquidityUtilCount = 0;
  let maxExposurePct = 0;
  let peakEquity = startMicro;
  let maxDrawdown = 0n;
  let maxDrawdownPct = 0;
  let tradeSeq = 0;
  const notes: string[] = [];
  const tokenBuckets = new Map<string, { label: string; pnl: bigint; trades: number; wins: number; volume: bigint }>();
  const periodBuckets = new Map<string, { label: string; pnl: bigint; trades: number; wins: number; volume: bigint }>();

  const tokenInfo = (mint: string): TokenInfo => {
    const info = tokens.get(mint);
    return (
      info ?? {
        mint,
        symbol: `${mint.slice(0, 4)}…${mint.slice(-4)}`,
        name: "Unresolved token",
        decimals: 6,
        launchTime: null,
      }
    );
  };

  const priceE12At = (mint: string, ts: number): { price: PriceE12; liquidityUsd: number } | null => {
    const p = prices.priceAt(mint, ts);
    if (!p) return null;
    try {
      const price = priceToE12(p.priceUsd);
      if (price <= 0n) return null;
      return { price, liquidityUsd: Math.max(0, Number(p.liquidityUsd)) };
    } catch {
      return null;
    }
  };

  const posQty = (pos: FollowerPosition): bigint => pos.lots.reduce((a, l) => a + l.qtyRaw, 0n);
  const posCost = (pos: FollowerPosition): bigint => pos.lots.reduce((a, l) => a + l.costMicro, 0n);

  const consumeLots = (pos: FollowerPosition, qty: bigint): bigint => {
    let remaining = qty;
    let matchedCost = 0n;
    while (remaining > 0n && pos.lots.length > 0) {
      const lot = pos.lots[0]!;
      const take = remaining < lot.qtyRaw ? remaining : lot.qtyRaw;
      const costPart = lot.qtyRaw === take ? lot.costMicro : divRound(lot.costMicro * take, lot.qtyRaw);
      lot.qtyRaw -= take;
      lot.costMicro -= costPart;
      remaining -= take;
      matchedCost += costPart;
      if (lot.qtyRaw === 0n) pos.lots.shift();
    }
    return matchedCost;
  };

  /** Market value of open positions at `ts` using only prices available at `ts`. */
  const markPositions = (ts: number): { value: bigint; unpriced: boolean } => {
    let value = 0n;
    let unpriced = false;
    for (const pos of positions.values()) {
      const qty = posQty(pos);
      if (qty <= 0n) continue;
      if (pos.impaired) continue; // impaired positions are carried at zero executable value
      const ref = priceE12At(pos.mint, ts);
      if (!ref || ref.liquidityUsd < 1000) {
        unpriced = true;
        continue;
      }
      value += tokenRawToUsdMicro(qty, ref.price, pos.decimals);
    }
    return { value, unpriced };
  };

  const recordEquity = (ts: number): void => {
    const marked = markPositions(ts);
    const equity = cash + marked.value;
    equityCurve.push({ ts, equityMicro: equity, cashMicro: cash, unrealizedMicro: marked.value - openCostSum() });
    if (equity > peakEquity) peakEquity = equity;
    const dd = peakEquity - equity;
    if (dd > maxDrawdown) {
      maxDrawdown = dd;
      if (peakEquity > 0n) maxDrawdownPct = Math.max(maxDrawdownPct, Number(dd) / Number(peakEquity));
    }
    if (equity > 0n) {
      const exposure = Number(marked.value) / Number(equity);
      if (exposure > maxExposurePct) maxExposurePct = exposure;
    }
  };

  function openCostSum(): bigint {
    let sum = 0n;
    for (const pos of positions.values()) {
      if (pos.impaired) continue;
      sum += posCost(pos);
    }
    return sum;
  }

  const makeTrade = (partial: Omit<SimulationTrade, "id">): SimulationTrade => {
    const row: SimulationTrade = { id: `sim-${paramsHash}-${tradeSeq++}`, ...partial };
    trades.push(row);
    return row;
  };

  // -------------------------------------------------------------------------
  // Sell execution (trader mirror, risk exits, horizon liquidation)
  // -------------------------------------------------------------------------
  interface SellContext {
    ts: number;
    signalTs: number;
    attemptTs: number;
    reason: NonNullable<SimulationTrade["exitReason"]>;
    traderSignature: string;
    traderPriceUsd: string | null;
    /** Extra adverse slippage in bps for stop-loss style exits. */
    extraSlippageBps?: number;
  }

  const trySell = (pos: FollowerPosition, qtyRaw: bigint, ctx: SellContext): void => {
    if (qtyRaw <= 0n) return;
    const info = tokenInfo(pos.mint);
    const ref = priceE12At(pos.mint, ctx.ts);
    if (!ref) {
      recordUnexitable(pos, qtyRaw, ctx, "No executable price at exit time (pool closed or no market data).");
      return;
    }
    const refNotional = tokenRawToUsdMicro(qtyRaw, ref.price, pos.decimals);
    // Exit capacity: at most exitMaxPct of current pool liquidity can be sold without severe impairment.
    const exitMaxPct = Math.max(2, params.maxOrderPctOfLiquidity * 8);
    const maxExitNotional =
      (BigInt(Math.round(ref.liquidityUsd * 1e6)) * BigInt(Math.round(exitMaxPct * 100))) / 10_000n;
    if (ref.liquidityUsd < 1000 || refNotional > maxExitNotional) {
      recordUnexitable(
        pos,
        qtyRaw,
        ctx,
        `Exit not viable: selling ${(Number(refNotional) / 1e6).toFixed(2)} USD against ${Math.round(ref.liquidityUsd).toLocaleString("en-US")} USD pool liquidity exceeds the ${exitMaxPct}% exit-liquidity limit.`,
      );
      return;
    }
    const impact = clamp(Number(refNotional) / 1e6 / Math.max(1, ref.liquidityUsd / 2), 0.001, 0.5);
    const slipRate = clamp(params.slippageBps / 10_000 + (ctx.extraSlippageBps ?? 0) / 10_000, 0, 0.5);
    const feeRate = params.dexFeeBps / 10_000;
    const effMultiplier = Math.max(1 - impact - slipRate - feeRate, 0.01);
    const effPrice = divRound(ref.price * BigInt(Math.round(effMultiplier * 1_000_000)), 1_000_000n);
    const gross = tokenRawToUsdMicro(qtyRaw, effPrice, pos.decimals);
    const netProceeds = gross - totalTxFeeMicro;
    const matchedCost = consumeLots(pos, qtyRaw);
    const pnl = netProceeds - matchedCost;

    cash += netProceeds;
    realizedTotal += pnl;
    feesTotal += totalTxFeeMicro;
    priorityFeesTotal += priorityFeeMicro;
    networkFeesTotal += baseFeeMicro;
    const slippageCostPart = divRound(refNotional * BigInt(params.slippageBps + (ctx.extraSlippageBps ?? 0)), 10_000n);
    const dexFee = divRound(gross * BigInt(params.dexFeeBps), 10_000n);
    const impactCostPart = divRound(refNotional * BigInt(Math.round(impact * 1_000_000)), 1_000_000n);
    dexFeesTotal += dexFee;
    slippageCost += slippageCostPart;
    impactCost += impactCostPart;
    pos.feesMicro += totalTxFeeMicro;
    if (pnl > 0n) {
      winCount += 1;
      grossProfit += pnl;
    } else if (pnl < 0n) {
      lossCount += 1;
      grossLoss += pnl;
    }
    const bucket = tokenBuckets.get(pos.mint) ?? { label: info.symbol, pnl: 0n, trades: 0, wins: 0, volume: 0n };
    bucket.pnl += pnl;
    bucket.trades += 1;
    if (pnl > 0n) bucket.wins += 1;
    bucket.volume += refNotional;
    tokenBuckets.set(pos.mint, bucket);
    const day = utcDay(ctx.ts);
    const pBucket = periodBuckets.get(day) ?? { label: day, pnl: 0n, trades: 0, wins: 0, volume: 0n };
    pBucket.pnl += pnl;
    pBucket.trades += 1;
    if (pnl > 0n) pBucket.wins += 1;
    pBucket.volume += refNotional;
    periodBuckets.set(day, pBucket);

    makeTrade({
      side: "sell",
      mint: pos.mint,
      symbol: info.symbol,
      signalTs: ctx.signalTs,
      attemptTs: ctx.attemptTs,
      status: "filled",
      reason: null,
      requestedUsdMicro: refNotional.toString(),
      filledUsdMicro: gross.toString(),
      qtyRaw: qtyRaw.toString(),
      tokenDecimals: pos.decimals,
      traderPriceUsd: ctx.traderPriceUsd,
      referencePriceUsd: (Number(ref.price) / 1e12).toPrecision(12),
      fillPriceUsd: (Number(effPrice) / 1e12).toPrecision(12),
      priceImpactPct: impact * 100,
      slippageBps: params.slippageBps + (ctx.extraSlippageBps ?? 0),
      dexFeeUsdMicro: dexFee.toString(),
      priorityFeeUsdMicro: priorityFeeMicro.toString(),
      networkFeeUsdMicro: baseFeeMicro.toString(),
      liquidityUsd: String(ref.liquidityUsd),
      realizedPnlMicro: pnl.toString(),
      costBasisMicro: matchedCost.toString(),
      proceedsMicro: netProceeds.toString(),
      entryAttemptTs: pos.entryAttemptTs,
      exitReason: ctx.reason,
      flags: pos.impaired ? ["exited_after_impairment"] : [],
      traderSignature: ctx.traderSignature,
      exitPriceSource: prices.priceAt(pos.mint, ctx.ts)?.source ?? null,
    });
    if (posQty(pos) <= 0n) {
      positions.delete(pos.mint);
    }
    recordEquity(ctx.ts);
  };

  const recordUnexitable = (pos: FollowerPosition, qtyRaw: bigint, ctx: SellContext, why: string): void => {
    const info = tokenInfo(pos.mint);
    pos.impaired = true;
    pos.impairmentReason = why;
    if (!pos.unexitableLogged) {
      pos.unexitableLogged = true;
      notes.push(`Position in ${info.symbol} could not be exited under simulated conditions: ${why}`);
    }
    makeTrade({
      side: "sell",
      mint: pos.mint,
      symbol: info.symbol,
      signalTs: ctx.signalTs,
      attemptTs: ctx.attemptTs,
      status: "rejected",
      reason: "unexitable_no_liquidity",
      requestedUsdMicro: "0",
      filledUsdMicro: "0",
      qtyRaw: qtyRaw.toString(),
      tokenDecimals: pos.decimals,
      traderPriceUsd: ctx.traderPriceUsd,
      referencePriceUsd: null,
      fillPriceUsd: null,
      priceImpactPct: null,
      slippageBps: null,
      dexFeeUsdMicro: "0",
      priorityFeeUsdMicro: "0",
      networkFeeUsdMicro: "0",
      liquidityUsd: (() => {
        const ref = priceE12At(pos.mint, ctx.ts);
        return ref ? String(Math.round(ref.liquidityUsd)) : null;
      })(),
      realizedPnlMicro: null,
      costBasisMicro: null,
      proceedsMicro: null,
      entryAttemptTs: pos.entryAttemptTs,
      exitReason: "unexitable",
      flags: ["unexitable", why],
      traderSignature: ctx.traderSignature,
      exitPriceSource: null,
    });
  };

  const trySellFraction = (pos: FollowerPosition, fraction: number, ctx: SellContext): void => {
    const qty = posQty(pos);
    if (qty <= 0n) return;
    const sellQty = fraction >= 0.9999 ? qty : (qty * BigInt(Math.round(fraction * 1_000_000))) / 1_000_000n;
    if (sellQty <= 0n) return;
    trySell(pos, sellQty, ctx);
  };

  /**
   * Evaluate stop-loss, take-profit and time-stop triggers between lastCheckedTs and untilTs.
   * Price path is sampled; when both stop and target appear in one bucket, the stop is assumed first
   * (conservative ordering). Executions occur at the sampled trigger price plus exit costs.
   */
  const processExitsUntil = (untilTs: number): void => {
    for (const pos of [...positions.values()]) {
      if (pos.impaired) {
        pos.lastCheckedTs = Math.max(pos.lastCheckedTs, untilTs);
        continue;
      }
      const start = Math.max(pos.lastCheckedTs, pos.entryAttemptTs);
      if (untilTs <= start) continue;
      const qty = posQty(pos);
      if (qty <= 0n) continue;
      const cost = posCost(pos);
      const avgEntry = impliedPriceE12(cost, qty, pos.decimals);
      const stopPrice =
        params.stopLossPct !== null
          ? divRound(avgEntry * BigInt(Math.round((1 - params.stopLossPct / 100) * 1_000_000)), 1_000_000n)
          : null;
      const tpPrice =
        params.takeProfitPct !== null
          ? divRound(avgEntry * BigInt(Math.round((1 + params.takeProfitPct / 100) * 1_000_000)), 1_000_000n)
          : null;
      const timeStopTs =
        params.maxHoldingHours !== null ? pos.entryAttemptTs + Math.round(params.maxHoldingHours * 3600) : null;
      const span = untilTs - start;
      const points = 48;
      const step = Math.max(10, span / points);
      let checked = start;
      let exited = false;
      for (let i = 1; i <= points && !exited; i++) {
        const t = i === points ? untilTs : Math.min(untilTs, Math.round(start + step * i));
        if (t <= checked) continue;
        checked = t;
        const ref = priceE12At(pos.mint, t);
        if (!ref) continue;
        let reason: NonNullable<SimulationTrade["exitReason"]> | null = null;
        let execTs = t;
        let extra = 0;
        if (stopPrice !== null && ref.price <= stopPrice) {
          reason = "stop_loss";
          extra = 100; // stop-market style extra slippage
        } else if (tpPrice !== null && ref.price >= tpPrice) {
          reason = "take_profit";
        } else if (timeStopTs !== null && t >= timeStopTs) {
          reason = "time_stop";
          execTs = Math.min(t, Math.max(start + 1, timeStopTs));
        }
        if (reason) {
          const remaining = positions.get(pos.mint);
          if (!remaining) break;
          trySell(remaining, posQty(remaining), {
            ts: execTs,
            signalTs: pos.firstSignalTs,
            attemptTs: execTs,
            reason,
            traderSignature: "risk_rule",
            traderPriceUsd: null,
            extraSlippageBps: extra,
          });
          exited = true;
        }
      }
      pos.lastCheckedTs = Math.max(pos.lastCheckedTs, untilTs);
    }
  };

  // -------------------------------------------------------------------------
  // Chronological event processing
  // -------------------------------------------------------------------------
  const swapEvents = input.events
    .filter((e) => (e.type === "swap_buy" || e.type === "swap_sell") && e.mint && parseBigIntString(e.tokenAmountRaw) > 0n)
    .sort((a, b) => a.blockTime - b.blockTime || a.slot - b.slot || a.eventIndex - b.eventIndex || a.signature.localeCompare(b.signature));

  const processedSignatures = new Set<string>();
  const ordered = swapEvents.filter((e) => {
    const key = `${e.signature}:${e.eventIndex}`;
    if (processedSignatures.has(key)) return false;
    processedSignatures.add(key);
    return e.blockTime <= now;
  });

  equityCurve.push({ ts: ordered.length > 0 ? ordered[0]!.blockTime : now, equityMicro: startMicro, cashMicro: startMicro, unrealizedMicro: 0n });

  const executeBuy = (event: NormalizedEvent): void => {
    const mint = event.mint!;
    const info = tokenInfo(mint);
    const decoder = event.tokenDecimals ?? info.decimals;
    const signalTs = event.blockTime;
    const attemptTs = signalTs + delaySec;
    const requestedMicro = (() => {
      const marked = markPositions(Math.min(attemptTs, now));
      const equity = cash + marked.value;
      if (params.sizingMode === "fixed") return usdToMicro(params.orderSizeUsd);
      const byPercent = divRound(equity * BigInt(Math.round(params.percentEquity * 100)), 10_000n);
      return byPercent > 0n ? byPercent : 0n;
    })();
    const baseRow: Omit<
      SimulationTrade,
      "id" | "status" | "reason" | "requestedUsdMicro" | "filledUsdMicro" | "flags"
    > = {
      side: "buy",
      mint,
      symbol: info.symbol,
      signalTs,
      attemptTs,
      qtyRaw: "0",
      tokenDecimals: decoder,
      traderPriceUsd: event.priceUsd ?? null,
      referencePriceUsd: null,
      fillPriceUsd: null,
      priceImpactPct: null as number | null,
      slippageBps: null as number | null,
      dexFeeUsdMicro: "0",
      priorityFeeUsdMicro: "0",
      networkFeeUsdMicro: "0",
      liquidityUsd: null as string | null,
      realizedPnlMicro: null,
      costBasisMicro: null,
      proceedsMicro: null,
      entryAttemptTs: null as number | null,
      exitReason: null,
      traderSignature: event.signature,
      exitPriceSource: null as string | null,
    };
    const reject = (status: SimulatedTradeStatus, reason: string, requested = requestedMicro, flags: string[] = []): void => {
      const row = makeTrade({ ...baseRow, status, reason, requestedUsdMicro: requested.toString(), filledUsdMicro: "0", flags });
      buySignals.push({ requestedMicro: requested, fillMicro: 0n, ts: attemptTs });
      recordEquity(Math.min(attemptTs, now));
      void row;
    };

    if (attemptTs > now) return reject("missed", "execution_after_data_horizon", requestedMicro, ["not_yet_executable"]);
    if (requestedMicro <= 0n) return reject("rejected", "zero_order_size");

    // Reference market state at follower execution time (no use of the trader's price).
    const ref = priceE12At(mint, attemptTs);
    if (!ref) return reject("missed", "no_market_price_at_execution_time");
    baseRow.referencePriceUsd = (Number(ref.price) / 1e12).toPrecision(12);
    baseRow.liquidityUsd = String(Math.round(ref.liquidityUsd));
    if (ref.liquidityUsd < params.minLiquidityUsd) {
      return reject("missed", `pool_liquidity_below_minimum (${Math.round(ref.liquidityUsd)} < ${params.minLiquidityUsd})`);
    }
    if (ref.liquidityUsd < 1000) return reject("missed", "pool_liquidity_dust");

    // Portfolio limits
    const marked = markPositions(attemptTs);
    const equity = cash + marked.value;
    const existing = positions.get(mint);
    if (!existing && positions.size >= params.maxConcurrentPositions) {
      return reject("rejected", "max_concurrent_positions");
    }
    const maxPositionMicro = divRound(equity * BigInt(Math.round(params.maxPositionPctOfEquity * 100)), 10_000n);
    const exposureValue = marked.value;
    const maxExposureMicro = divRound(equity * BigInt(Math.round(params.maxPortfolioExposurePct * 100)), 10_000n);
    const exposureRoom = maxExposureMicro > exposureValue ? maxExposureMicro - exposureValue : 0n;
    const heldInMint = existing && !existing.impaired ? tokenRawToUsdMicro(posQty(existing), ref.price, existing.decimals) : 0n;
    const positionRoom = maxPositionMicro > heldInMint ? maxPositionMicro - heldInMint : 0n;
    let orderMicro = requestedMicro;
    const caps = [positionRoom, exposureRoom, cash];
    for (const cap of caps) if (cap < orderMicro) orderMicro = cap;
    if (orderMicro < usdToMicro(params.minFillUsd)) {
      return reject("rejected", "insufficient_cash_or_portfolio_limits");
    }

    // Liquidity / capacity cap → partial fills allowed above minFill
    const liquidityCapMicro = (BigInt(Math.round(ref.liquidityUsd * 1e6)) * BigInt(Math.round(params.maxOrderPctOfLiquidity * 100))) / 10_000n;
    let status: SimulatedTradeStatus = "filled";
    let partialReason: string | null = null;
    if (orderMicro > liquidityCapMicro) {
      if (liquidityCapMicro < usdToMicro(params.minFillUsd)) {
        return reject("rejected", "order_exceeds_pool_liquidity_cap");
      }
      orderMicro = liquidityCapMicro;
      status = "partial";
      partialReason = "capped_at_max_order_pct_of_liquidity";
    }

    const requestedNotional = Number(orderMicro);
    const impact = clamp(requestedNotional / Math.max(1, (ref.liquidityUsd / 2) * 1e6), 0.0001, 0.99);
    if (impact * 100 > params.maxPriceImpactPct) {
      return reject("rejected", `price_impact_above_limit (${(impact * 100).toFixed(2)}% > ${params.maxPriceImpactPct}%)`, orderMicro);
    }

    // Seeded failure model: deterministic per (params, signature).
    const rng = new Rng(`${paramsHash}:${event.signature}:buy`);
    if (params.failureRate > 0 && rng.next() < params.failureRate) {
      cash -= totalTxFeeMicro;
      feesTotal += totalTxFeeMicro;
      priorityFeesTotal += priorityFeeMicro;
      networkFeesTotal += baseFeeMicro;
      makeTrade({
        ...baseRow,
        status: "failed",
        reason: "simulated_transaction_failure",
        requestedUsdMicro: orderMicro.toString(),
        filledUsdMicro: "0",
        priorityFeeUsdMicro: priorityFeeMicro.toString(),
        networkFeeUsdMicro: baseFeeMicro.toString(),
        flags: ["simulated_failure"],
      });
      buySignals.push({ requestedMicro: requestedMicro, fillMicro: 0n, ts: attemptTs });
      recordEquity(attemptTs);
      return;
    }

    const slipRate = params.slippageBps / 10_000;
    const feeRate = params.dexFeeBps / 10_000;
    const fillMultiplier = 1 + impact + slipRate + feeRate;
    const fillPrice = divRound(ref.price * BigInt(Math.round(fillMultiplier * 1_000_000)), 1_000_000n);
    const qtyRaw = usdMicroToTokenRaw(orderMicro, fillPrice, decoder);
    if (qtyRaw <= 0n) return reject("rejected", "zero_tokens_after_decimals", orderMicro);

    const costBasis = orderMicro + totalTxFeeMicro;
    cash -= costBasis;
    feesTotal += totalTxFeeMicro;
    priorityFeesTotal += priorityFeeMicro;
    networkFeesTotal += baseFeeMicro;
    const dexFee = divRound(orderMicro * BigInt(params.dexFeeBps), 10_000n);
    dexFeesTotal += dexFee;
    slippageCost += divRound(orderMicro * BigInt(params.slippageBps), 10_000n);
    impactCost +=
      orderMicro -
      divRound(orderMicro * 1_000_000n, BigInt(Math.round((1 + impact) * 1_000_000)));
    liquidityUtilSum += (Number(orderMicro) / 1e6 / ref.liquidityUsd) * 100;
    liquidityUtilCount += 1;

    const lot: FollowerLot = { qtyRaw, costMicro: costBasis, entryTs: attemptTs, fillPrice };
    if (existing) {
      existing.lots.push(lot);
      existing.lastCheckedTs = Math.max(existing.lastCheckedTs, attemptTs);
    } else {
      positions.set(mint, {
        mint,
        symbol: info.symbol,
        decimals: decoder,
        lots: [lot],
        entryAttemptTs: attemptTs,
        firstSignalTs: signalTs,
        lastCheckedTs: attemptTs,
        unexitableLogged: false,
        impaired: false,
        impairmentReason: null,
        feesMicro: totalTxFeeMicro,
        buySignalSignature: event.signature,
      });
    }
    makeTrade({
      ...baseRow,
      status,
      reason: partialReason,
      requestedUsdMicro: requestedMicro.toString(),
      filledUsdMicro: orderMicro.toString(),
      qtyRaw: qtyRaw.toString(),
      fillPriceUsd: (Number(fillPrice) / 1e12).toPrecision(12),
      priceImpactPct: impact * 100,
      slippageBps: params.slippageBps,
      dexFeeUsdMicro: dexFee.toString(),
      priorityFeeUsdMicro: priorityFeeMicro.toString(),
      networkFeeUsdMicro: baseFeeMicro.toString(),
      costBasisMicro: costBasis.toString(),
      entryAttemptTs: attemptTs,
      flags: status === "partial" ? ["partial_fill"] : [],
    });
    buySignals.push({ requestedMicro: requestedMicro, fillMicro: orderMicro, ts: attemptTs });
    recordEquity(attemptTs);
  };

  const executeMirrorSell = (event: NormalizedEvent, fraction: number): void => {
    const mint = event.mint!;
    const pos = positions.get(mint);
    if (!pos) return;
    const attemptTs = event.blockTime + delaySec;
    if (attemptTs > now) return;
    trySellFraction(pos, fraction, {
      ts: attemptTs,
      signalTs: event.blockTime,
      attemptTs,
      reason: "trader_sell",
      traderSignature: event.signature,
      traderPriceUsd: event.priceUsd ?? null,
    });
  };

  let lastSignalTs = ordered.length > 0 ? ordered[ordered.length - 1]!.blockTime : now;
  let lastProcessedTs = ordered.length > 0 ? ordered[0]!.blockTime : now;

  for (const event of ordered) {
    const mint = event.mint!;
    const qty = parseBigIntString(event.tokenAmountRaw);
    const attemptTs = Math.min(now, event.blockTime + delaySec);
    // 1. Exits & risk rules that would trigger before the follower can act on this signal
    if (attemptTs > lastProcessedTs) {
      processExitsUntil(attemptTs);
    }
    if (event.type === "swap_buy") {
      executeBuy(event);
      traderQty.set(mint, (traderQty.get(mint) ?? 0n) + qty);
    } else {
      const before = traderQty.get(mint) ?? 0n;
      const fraction = before > 0n ? Math.min(1, Number(qty) / Number(before)) : 0;
      traderQty.set(mint, before > qty ? before - qty : 0n);
      if (params.mirrorTraderSells && fraction > 0) {
        executeMirrorSell(event, fraction);
      }
    }
    lastProcessedTs = Math.max(lastProcessedTs, attemptTs);
    lastSignalTs = Math.max(lastSignalTs, event.blockTime);
  }

  // 2. Final evaluation window
  const horizonEnd = Math.min(now, lastSignalTs + Math.round(params.evaluationHorizonHours * 3600));
  const horizonReached = lastSignalTs + Math.round(params.evaluationHorizonHours * 3600) <= now;
  if (horizonEnd > lastProcessedTs) {
    processExitsUntil(horizonEnd);
  }
  if (horizonReached) {
    // Horizon reached: liquidate whatever remains at the horizon price if a viable exit exists.
    for (const pos of [...positions.values()]) {
      if (pos.impaired) continue;
      const qty = posQty(pos);
      if (qty <= 0n) continue;
      trySell(pos, qty, {
        ts: Math.max(horizonEnd, pos.entryAttemptTs),
        signalTs: lastSignalTs,
        attemptTs: Math.max(horizonEnd, pos.entryAttemptTs),
        reason: "horizon",
        traderSignature: "horizon_liquidation",
        traderPriceUsd: null,
      });
    }
  }

  // 3. Open positions marked to the latest available price (impaired positions at zero executable value)
  const openPositions: SimulationOpenPosition[] = [];
  let unrealizedTotal = 0n;
  let unexitableCount = 0;
  let markTs = now;
  for (const pos of positions.values()) {
    const qty = posQty(pos);
    if (qty <= 0n) continue;
    const cost = posCost(pos);
    const info = tokenInfo(pos.mint);
    const ref = priceE12At(pos.mint, now) ?? (() => {
      const latest = prices.latest(pos.mint);
      if (!latest) return null;
      try {
        const price = priceToE12(latest.priceUsd);
        return price > 0n ? { price, liquidityUsd: Math.max(0, Number(latest.liquidityUsd)) } : null;
      } catch {
        return null;
      }
    })();
    let impaired = pos.impaired;
    let impairmentReason = pos.impairmentReason;
    if (!impaired && (!ref || ref.liquidityUsd < 1000)) {
      impaired = true;
      impairmentReason = !ref ? "No price available at evaluation time." : "Pool liquidity below 1,000 USD at evaluation time.";
      notes.push(`Open ${info.symbol} position is carried at zero executable value: ${impairmentReason}`);
    }
    let marketValue = 0n;
    let markPriceUsd: string | null = null;
    if (!impaired && ref) {
      markPriceUsd = (Number(ref.price) / 1e12).toPrecision(12);
      marketValue = tokenRawToUsdMicro(qty, ref.price, pos.decimals);
      markTs = now;
    }
    const unrealized = marketValue - cost;
    unrealizedTotal += unrealized;
    if (impaired) unexitableCount += 1;
    openPositions.push({
      mint: pos.mint,
      symbol: info.symbol,
      qtyRaw: qty.toString(),
      tokenDecimals: pos.decimals,
      costBasisMicro: cost.toString(),
      entryTs: pos.entryAttemptTs,
      entryPriceUsd: (Number(impliedPriceE12(cost, qty, pos.decimals)) / 1e12).toPrecision(12),
      markTs: impaired ? null : markTs,
      markPriceUsd,
      marketValueMicro: marketValue.toString(),
      unrealizedPnlMicro: unrealized.toString(),
      impaired,
      impairmentReason,
      feesMicro: pos.feesMicro.toString(),
    });
  }

  // Final equity point
  {
    const marked = markPositions(now);
    const equity = cash + marked.value;
    equityCurve.push({ ts: now, equityMicro: equity, cashMicro: cash, unrealizedMicro: marked.value - openCostSum() });
    if (equity > peakEquity) peakEquity = equity;
    const dd = peakEquity - equity;
    if (dd > maxDrawdown) {
      maxDrawdown = dd;
      if (peakEquity > 0n) maxDrawdownPct = Math.max(maxDrawdownPct, Number(dd) / Number(peakEquity));
    }
    if (equity > 0n) maxExposurePct = Math.max(maxExposurePct, Number(marked.value) / Number(equity));
  }

  // -------------------------------------------------------------------------
  // Aggregate metrics
  // -------------------------------------------------------------------------
  const cashFinal = cash;
  const openValue = openPositions.reduce((a, p) => a + BigInt(p.marketValueMicro), 0n);
  const endingEquity = cashFinal + openValue;
  const netPnl = endingEquity - startMicro;
  const roi = Number(startMicro) > 0 ? (Number(netPnl) / Number(startMicro)) * 100 : 0;
  const closed = winCount + lossCount;
  const profitFactor = grossLoss < 0n ? Number(grossProfit) / Number(-grossLoss) : null;
  const profitFactorNote =
    grossLoss === 0n ? (winCount > 0 ? "No losing exits in simulation; profit factor undefined." : "No closed simulated trades.") : null;
  const expectancy = closed > 0 ? divRound(grossProfit + grossLoss, BigInt(closed)) : null;

  const buyRows = trades.filter((t) => t.side === "buy");
  const countStatus = (s: SimulatedTradeStatus): number => trades.filter((t) => t.status === s).length;
  const filledBuys = buyRows.filter((t) => t.status === "filled" || t.status === "partial");
  const avgEntryDelay =
    filledBuys.length > 0 ? filledBuys.reduce((a, t) => a + (t.attemptTs - t.signalTs), 0) / filledBuys.length : null;
  const avgSlippage =
    filledBuys.length > 0
      ? filledBuys.reduce((a, t) => a + (t.slippageBps ?? 0), 0) / filledBuys.length
      : null;

  const bucketList = (m: Map<string, { label: string; pnl: bigint; trades: number; wins: number; volume: bigint }>): PnlBucket[] =>
    [...m.entries()]
      .map(([key, b]) => ({
        key,
        label: b.label,
        realizedPnlMicro: b.pnl.toString(),
        trades: b.trades,
        wins: b.wins,
        volumeMicro: b.volume.toString(),
      }))
      .sort((a, b) => a.key.localeCompare(b.key));

  if (ordered.length === 0) notes.push("No observable swap events for this wallet within the evaluation window.");
  if (params.sizingMode === "fixed") notes.push(`Fixed order size: $${params.orderSizeUsd}.`);
  else notes.push(`Order size: ${params.percentEquity}% of current paper equity.`);
  notes.push(`Detection delay ${params.detectionDelaySec}s + execution latency ${params.executionLatencySec}s.`);
  notes.push("Follower executions use pool mid price at execution time, never the trader's fill price.");
  notes.push("Priority and network fees are valued at the profile's fixed SOL/USD assumption.");
  if (equityCurve.length > 0 && equityCurve[0]!.ts > 0) {
    equityCurve.sort((a, b) => a.ts - b.ts);
  }

  return {
    simulatorVersion: SIMULATOR_VERSION,
    profileId: input.profileId,
    profileName: input.profileName,
    wallet: input.wallet,
    dataSource: input.dataSource,
    params,
    paramsHash,
    startingBalanceMicro: startMicro.toString(),
    endingEquityMicro: endingEquity.toString(),
    endingCashMicro: cashFinal.toString(),
    netPnlMicro: netPnl.toString(),
    roiPct: roi,
    realizedPnlMicro: realizedTotal.toString(),
    unrealizedPnlMicro: unrealizedTotal.toString(),
    feesTotalMicro: feesTotal.toString(),
    slippageCostMicro: slippageCost.toString(),
    priceImpactCostMicro: impactCost.toString(),
    winRate: closed > 0 ? winCount / closed : null,
    profitFactor,
    profitFactorNote,
    maxDrawdownPct: maxDrawdown > 0n ? maxDrawdownPct : 0,
    maxDrawdownMicro: maxDrawdown.toString(),
    expectancyMicro: expectancy === null ? null : expectancy.toString(),
    closedTrades: closed,
    winningTrades: winCount,
    losingTrades: lossCount,
    attempted: trades.length,
    filled: countStatus("filled"),
    partial: countStatus("partial"),
    failed: countStatus("failed"),
    rejected: countStatus("rejected"),
    missed: countStatus("missed"),
    avgSlippageBps: avgSlippage,
    avgEntryDelaySec: avgEntryDelay,
    avgFeesMicro: trades.length > 0 ? divRound(feesTotal, BigInt(trades.length)).toString() : null,
    maxExposurePct: maxExposurePct > 0 ? maxExposurePct * 100 : (null as number | null),
    avgLiquidityUtilizationPct: liquidityUtilCount > 0 ? liquidityUtilSum / liquidityUtilCount : null,
    unexitablePositions: unexitableCount,
    trades,
    openPositions,
    equityCurve: equityCurve.map((p) => ({
      ts: p.ts,
      equityMicro: p.equityMicro.toString(),
      cashMicro: p.cashMicro.toString(),
      unrealizedMicro: p.unrealizedMicro.toString(),
    })),
    returnByToken: bucketList(tokenBuckets),
    returnByPeriod: bucketList(periodBuckets),
    notes,
  };
}

// ---------------------------------------------------------------------------
// Delay resilience sweep
// ---------------------------------------------------------------------------
export interface DelaySweepPoint {
  delaySec: number;
  roiPct: number;
  netPnlMicro: string;
  filledBuys: number;
  attemptedBuys: number;
  missedBuys: number;
}

export function runDelaySweep(
  input: Omit<SimulationInput, "params"> & { params: SimulationProfileParams },
  delaysSec: readonly number[] = [0, 3, 5, 10, 30],
): DelaySweepPoint[] {
  const unique = [...new Set(delaysSec)].sort((a, b) => a - b);
  return unique.map((delaySec) => {
    const result = simulateCopy({
      ...input,
      params: { ...input.params, detectionDelaySec: delaySec },
    });
    const buys = result.trades.filter((t) => t.side === "buy");
    return {
      delaySec,
      roiPct: result.roiPct,
      netPnlMicro: result.netPnlMicro,
      filledBuys: buys.filter((t) => t.status === "filled" || t.status === "partial").length,
      attemptedBuys: buys.length,
      missedBuys: buys.filter((t) => t.status === "missed").length,
    };
  });
}

export const _simulationInternals = { DAY, hourBucket, smoothstep };
