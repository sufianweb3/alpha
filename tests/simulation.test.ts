import { beforeEach, describe, expect, it } from "vitest";
import {
  PROFILE_DEFAULTS,
  SIMULATOR_VERSION,
  hashParams,
  normalizeProfileParams,
  runDelaySweep,
  simulateCopy,
  type SimulationInput,
} from "@/lib/simulation/engine";
import type { NormalizedEvent, SimulationProfileParams } from "@/lib/domain/types";
import { ev, flatLookup, lookup, MINT, resetSignatures, tokenInfo, tokenMap, WALLET } from "./helpers";

const T0 = 1_710_000_000;
const TOKENS = tokenMap(tokenInfo(MINT, { symbol: "AAA", decimals: 6 }));
const HOUR = 3600;

/** Safe defaults for deterministic simulation tests: no random failures, no optional exits. */
const BASE_PARAMS: Partial<SimulationProfileParams> = {
  sizingMode: "fixed",
  orderSizeUsd: 1000,
  startingBalanceUsd: 10_000,
  failureRate: 0,
  stopLossPct: null,
  takeProfitPct: null,
  maxHoldingHours: null,
  evaluationHorizonHours: 24,
};

function makeInput(overrides: Omit<Partial<SimulationInput>, "params"> & { params?: Partial<SimulationProfileParams> } = {}): SimulationInput {
  const { params, ...rest } = overrides;
  return {
    wallet: WALLET,
    events: rest.events ?? [],
    tokens: rest.tokens ?? TOKENS,
    prices: rest.prices ?? flatLookup({ [MINT]: { priceUsd: "1", liquidityUsd: "1000000" } }),
    profileId: "standard",
    profileName: "Standard follower",
    params: normalizeProfileParams({ ...BASE_PARAMS, ...(params ?? {}) }),
    dataSource: "test-fixture",
    now: rest.now ?? T0 + 10_000,
    ...rest,
  };
}

function swap(type: "swap_buy" | "swap_sell", ts: number, qtyRaw: bigint, signature: string, priceUsd = "1"): NormalizedEvent {
  return ev({
    blockTime: ts,
    type,
    signature,
    mint: MINT,
    tokenAmountRaw: qtyRaw.toString(),
    tokenDecimals: 6,
    solLamports: "1000000000",
    feeLamports: "5000",
    solPriceUsd: "170",
    priceUsd,
    dex: "raydium",
  });
}

describe("simulation profile helpers", () => {
  it("normalizes and clamps partial params onto defaults", () => {
    expect(normalizeProfileParams(undefined)).toEqual(PROFILE_DEFAULTS);
    const p = normalizeProfileParams({ slippageBps: 9_999, percentEquity: -5, detectionDelaySec: -10, mirrorTraderSells: false, failureRate: 3 });
    expect(p.slippageBps).toBe(2000);
    expect(p.percentEquity).toBe(0.1);
    expect(p.detectionDelaySec).toBe(0);
    expect(p.mirrorTraderSells).toBe(false);
    expect(p.failureRate).toBe(1);
    expect(p.ammImpactModel).toBe("constant_product");
    expect(normalizeProfileParams({ stopLossPct: null, takeProfitPct: null, maxHoldingHours: null })).toMatchObject({
      stopLossPct: null,
      takeProfitPct: null,
      maxHoldingHours: null,
    });
  });

  it("hashParams is deterministic and sensitive to param changes", () => {
    const a = normalizeProfileParams({ slippageBps: 60 });
    const b = normalizeProfileParams({ slippageBps: 61 });
    expect(hashParams(a)).toBe(hashParams({ ...a }));
    expect(hashParams(a)).not.toBe(hashParams(b));
    expect(hashParams(a)).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("copy-trading simulation engine", () => {
  beforeEach(() => resetSignatures());

  it("fills a follower buy after detection + latency, applies impact/slippage/DEX/Solana fees, then mirrors the trader's sell", () => {
    const events = [
      swap("swap_buy", T0, 1_000_000_000n, "trader-buy", "1"),
      swap("swap_sell", T0 + HOUR, 1_000_000_000n, "trader-sell", "2"),
    ];
    const prices = lookup({
      [MINT]: [
        { ts: T0 - 100, priceUsd: "1", liquidityUsd: "1000000" },
        { ts: T0 + HOUR, priceUsd: "2", liquidityUsd: "1000000" },
      ],
    });
    const input = makeInput({ events, prices, now: T0 + HOUR + 10 });
    const res = simulateCopy(input);

    expect(res.simulatorVersion).toBe(SIMULATOR_VERSION);
    expect(res.profileId).toBe("standard");
    expect(res.wallet).toBe(WALLET);
    expect(res.dataSource).toBe("test-fixture");
    expect(res.paramsHash).toBe(hashParams(res.params));

    expect(res.trades).toHaveLength(2);
    const [buy, sell] = res.trades;

    // Buy: signal at T0, attempted at T0 + 5s detection + 2s latency.
    expect(buy).toMatchObject({
      side: "buy",
      status: "filled",
      reason: null,
      mint: MINT,
      symbol: "AAA",
      signalTs: T0,
      attemptTs: T0 + 7,
      traderSignature: "trader-buy",
      requestedUsdMicro: "1000000000",
      filledUsdMicro: "1000000000",
      dexFeeUsdMicro: "3000000", // 30 bps of $1,000
      priorityFeeUsdMicro: "51000", // 300k lamports at $170/SOL
      networkFeeUsdMicro: "850", // 5k lamports at $170/SOL
      costBasisMicro: "1000051850",
      entryAttemptTs: T0 + 7,
      realizedPnlMicro: null,
    });
    expect(buy!.traderPriceUsd).toBe("1");
    expect(Number(buy!.referencePriceUsd)).toBeCloseTo(1, 9);
    // fill multiplier = 1 + impact (1000 / 500,000 = 0.002) + slippage (0.006) + dex fee (0.003) = 1.011
    expect(Number(buy!.fillPriceUsd)).toBeCloseTo(1.011, 9);
    expect(buy!.priceImpactPct).toBeCloseTo(0.2, 9);
    expect(buy!.slippageBps).toBe(60);
    expect(buy!.liquidityUsd).toBe("1000000");
    const expectedQty = 1_000_000_000n * 10n ** 12n; // 1000 USD at 1.011
    expect(BigInt(buy!.qtyRaw)).toBe((expectedQty + 505_500_000_000n) / 1_011_000_000_000n);

    // Sell: mirrored 100% of trader's position at attempt time T0 + HOUR + 7, priced at the pool ($2), not the trader's fill.
    expect(sell).toMatchObject({
      side: "sell",
      status: "filled",
      exitReason: "trader_sell",
      signalTs: T0 + HOUR,
      attemptTs: T0 + HOUR + 7,
      traderSignature: "trader-sell",
      qtyRaw: buy!.qtyRaw,
      traderPriceUsd: "2",
      priorityFeeUsdMicro: "51000",
      networkFeeUsdMicro: "850",
    });
    expect(sell!.fillPriceUsd).not.toBeNull();
    expect(Number(sell!.fillPriceUsd)).toBeLessThan(2);
    expect(Number(sell!.fillPriceUsd)).toBeGreaterThan(1.9);
    expect(sell!.priceImpactPct).toBeGreaterThan(0.1);
    const proceeds = BigInt(sell!.proceedsMicro!);
    const pnl = BigInt(sell!.realizedPnlMicro!);
    const cost = BigInt(sell!.costBasisMicro!);
    expect(cost).toBe(1_000_051_850n);
    expect(pnl).toBe(proceeds - cost);
    expect(pnl).toBeGreaterThan(0n);

    // Aggregates
    expect(res.startingBalanceMicro).toBe("10000000000");
    expect(res.endingEquityMicro).toBe((10_000_000_000n + pnl).toString());
    expect(res.endingCashMicro).toBe(res.endingEquityMicro);
    expect(res.netPnlMicro).toBe(pnl.toString());
    expect(res.realizedPnlMicro).toBe(pnl.toString());
    expect(res.roiPct).toBeCloseTo(Number(pnl) / 10_000_000_000 * 100, 10);
    expect(res.unrealizedPnlMicro).toBe("0");
    expect(res.feesTotalMicro).toBe("103700"); // 2 transactions x 51,850 micro-USD
    expect(BigInt(res.slippageCostMicro)).toBeGreaterThan(0n);
    expect(BigInt(res.priceImpactCostMicro)).toBeGreaterThan(0n);
    expect(res.attempted).toBe(2);
    expect(res.filled).toBe(2);
    expect(res.failed).toBe(0);
    expect(res.rejected).toBe(0);
    expect(res.missed).toBe(0);
    expect(res.partial).toBe(0);
    expect(res.closedTrades).toBe(1);
    expect(res.winningTrades).toBe(1);
    expect(res.losingTrades).toBe(0);
    expect(res.winRate).toBe(1);
    expect(res.profitFactor).toBeNull();
    expect(res.profitFactorNote).toMatch(/No losing exits/);
    expect(res.avgEntryDelaySec).toBe(7);
    expect(res.avgSlippageBps).toBe(60);
    expect(res.avgFeesMicro).toBe("51850");
    expect(res.openPositions).toHaveLength(0);
    expect(res.unexitablePositions).toBe(0);
    expect(res.equityCurve.length).toBeGreaterThanOrEqual(2);
    expect(res.equityCurve[res.equityCurve.length - 1]!.equityMicro).toBe(res.endingEquityMicro);
    expect(res.returnByToken).toHaveLength(1);
    expect(res.returnByToken[0]).toMatchObject({ key: MINT, label: "AAA", realizedPnlMicro: pnl.toString(), trades: 1, wins: 1 });
    expect(res.notes.some((n) => /Detection delay 5s \+ execution latency 2s/.test(n))).toBe(true);
    expect(res.notes.some((n) => /never the trader's fill price/.test(n))).toBe(true);

    // Deterministic: running the same input twice gives identical results.
    const again = simulateCopy(input);
    expect(again.netPnlMicro).toBe(res.netPnlMicro);
    expect(again.trades.map((t) => t.realizedPnlMicro)).toEqual(res.trades.map((t) => t.realizedPnlMicro));
  });

  it("marks entries missed when the execution window falls after available data (now)", () => {
    const events = [swap("swap_buy", T0, 1_000_000_000n, "trader-buy")];
    const res = simulateCopy(makeInput({ events, now: T0 + 5 }));
    expect(res.trades).toHaveLength(1);
    expect(res.trades[0]).toMatchObject({
      side: "buy",
      status: "missed",
      reason: "execution_after_data_horizon",
      filledUsdMicro: "0",
      flags: ["not_yet_executable"],
    });
    expect(res.missed).toBe(1);
    expect(res.filled).toBe(0);
    expect(res.attempted).toBe(1);
    expect(res.netPnlMicro).toBe("0");
    expect(res.roiPct).toBe(0);
    expect(res.closedTrades).toBe(0);
    expect(res.profitFactorNote).toMatch(/No closed/);
    expect(res.openPositions).toHaveLength(0);
  });

  it("misses the buy when pool liquidity is below the profile minimum", () => {
    const events = [swap("swap_buy", T0, 1_000_000_000n, "trader-buy")];
    const prices = flatLookup({ [MINT]: { priceUsd: "1", liquidityUsd: "10000" } });
    const res = simulateCopy(makeInput({ events, prices, now: T0 + 100 }));
    expect(res.trades[0]).toMatchObject({ side: "buy", status: "missed", reason: expect.stringContaining("pool_liquidity_below_minimum") });
    expect(res.missed).toBe(1);
    expect(res.openPositions).toHaveLength(0);
    expect(res.endingEquityMicro).toBe(res.startingBalanceMicro);
  });

  it("caps an oversized order at the liquidity limit and records a partial fill", () => {
    const events = [swap("swap_buy", T0, 1_000_000_000n, "trader-buy")];
    // $100k pool, 0.5% max order -> $500 cap vs $1,000 requested; impact on the capped $500 is 1%.
    const prices = flatLookup({ [MINT]: { priceUsd: "1", liquidityUsd: "100000" } });
    const res = simulateCopy(
      makeInput({ events, prices, now: T0 + 8, params: { minLiquidityUsd: 50_000, maxOrderPctOfLiquidity: 0.5, maxPriceImpactPct: 3 } }),
    );
    const buy = res.trades[0]!;
    expect(buy).toMatchObject({
      side: "buy",
      status: "partial",
      reason: "capped_at_max_order_pct_of_liquidity",
      requestedUsdMicro: "1000000000",
      filledUsdMicro: "500000000",
      flags: ["partial_fill"],
    });
    expect(buy.priceImpactPct).toBeCloseTo(1, 6);
    expect(res.partial).toBe(1);
    expect(res.filled).toBe(0);
    expect(res.attempted).toBe(1);
    expect(res.openPositions).toHaveLength(1);
    expect(res.openPositions[0]!.costBasisMicro).toBe("500051850");
    // Marked at the $1 pool price: market value = raw token qty (6 dp, $1 = 1 micro-USD per raw unit), below cost incl. fees.
    expect(res.openPositions[0]!.marketValueMicro).toBe(BigInt(buy.qtyRaw).toString());
    expect(BigInt(res.openPositions[0]!.unrealizedPnlMicro)).toBe(BigInt(buy.qtyRaw) - 500_051_850n);
    expect(BigInt(res.openPositions[0]!.unrealizedPnlMicro)).toBeLessThan(0n);
  });

  it("rejects a buy when modeled price impact exceeds the profile limit", () => {
    const events = [swap("swap_buy", T0, 1_000_000_000n, "trader-buy")];
    const prices = flatLookup({ [MINT]: { priceUsd: "1", liquidityUsd: "100000" } });
    const res = simulateCopy(
      makeInput({ events, prices, now: T0 + 8, params: { minLiquidityUsd: 50_000, maxOrderPctOfLiquidity: 10, maxPriceImpactPct: 0.5 } }),
    );
    expect(res.trades[0]).toMatchObject({ side: "buy", status: "rejected", reason: expect.stringContaining("price_impact_above_limit") });
    expect(res.rejected).toBe(1);
    expect(res.filled).toBe(0);
    expect(res.endingEquityMicro).toBe(res.startingBalanceMicro);
    expect(res.feesTotalMicro).toBe("0");
  });

  it("models deterministic simulated transaction failures that only cost the Solana fee", () => {
    const events = [swap("swap_buy", T0, 1_000_000_000n, "trader-buy")];
    const res = simulateCopy(makeInput({ events, now: T0 + 8, params: { failureRate: 1 } }));
    expect(res.trades[0]).toMatchObject({
      side: "buy",
      status: "failed",
      reason: "simulated_transaction_failure",
      filledUsdMicro: "0",
      priorityFeeUsdMicro: "51000",
      networkFeeUsdMicro: "850",
      flags: ["simulated_failure"],
    });
    expect(res.failed).toBe(1);
    expect(res.feesTotalMicro).toBe("51850");
    expect(res.endingEquityMicro).toBe((10_000_000_000n - 51_850n).toString());
    expect(res.netPnlMicro).toBe("-51850");
    expect(res.openPositions).toHaveLength(0);
  });

  it("exits on stop-loss and take-profit risk rules with conservative pricing", () => {
    const events = [swap("swap_buy", T0, 1_000_000_000n, "trader-buy")];
    const now = T0 + 2 * HOUR;
    const base = { ...BASE_PARAMS, evaluationHorizonHours: 24 };

    const slPrices = lookup({
      [MINT]: [
        { ts: T0, priceUsd: "1", liquidityUsd: "1000000" },
        { ts: T0 + 1000, priceUsd: "0.5", liquidityUsd: "1000000" },
      ],
    });
    const sl = simulateCopy(makeInput({ events, prices: slPrices, now, params: { ...base, stopLossPct: 35 } }));
    expect(sl.trades).toHaveLength(2);
    const slSell = sl.trades[1]!;
    expect(slSell).toMatchObject({ side: "sell", status: "filled", exitReason: "stop_loss", traderSignature: "risk_rule" });
    expect(slSell.slippageBps).toBe(160); // 60 bps profile slippage + 100 bps stop-market slippage
    expect(BigInt(slSell.realizedPnlMicro!)).toBeLessThan(0n);
    expect(sl.losingTrades).toBe(1);
    expect(sl.winningTrades).toBe(0);
    expect(sl.closedTrades).toBe(1);
    expect(sl.openPositions).toHaveLength(0);

    const tpPrices = lookup({
      [MINT]: [
        { ts: T0, priceUsd: "1", liquidityUsd: "1000000" },
        { ts: T0 + 1000, priceUsd: "3", liquidityUsd: "1000000" },
      ],
    });
    const tp = simulateCopy(makeInput({ events, prices: tpPrices, now, params: { ...base, takeProfitPct: 120 } }));
    const tpSell = tp.trades[1]!;
    expect(tpSell).toMatchObject({ side: "sell", status: "filled", exitReason: "take_profit", slippageBps: 60 });
    expect(BigInt(tpSell.realizedPnlMicro!)).toBeGreaterThan(0n);
    expect(tp.winningTrades).toBe(1);
    expect(tp.netPnlMicro).toBe(tpSell.realizedPnlMicro);
    expect(tp.openPositions).toHaveLength(0);
  });

  it("exits via time stop and via horizon liquidation when mirroring sells is disabled", () => {
    const events = [swap("swap_buy", T0, 1_000_000_000n, "trader-buy")];
    const prices = flatLookup({ [MINT]: { priceUsd: "1", liquidityUsd: "1000000" } });
    const now = T0 + 5 * HOUR;

    const timeStop = simulateCopy(
      makeInput({ events, prices, now, params: { stopLossPct: null, takeProfitPct: null, maxHoldingHours: 1, evaluationHorizonHours: 24 } }),
    );
    expect(timeStop.trades).toHaveLength(2);
    expect(timeStop.trades[1]).toMatchObject({ side: "sell", status: "filled", exitReason: "time_stop" });
    expect(timeStop.trades[1]!.attemptTs).toBeGreaterThanOrEqual(T0 + 7 + HOUR);
    expect(timeStop.trades[1]!.attemptTs).toBeLessThanOrEqual(T0 + 7 + HOUR + 200);
    expect(timeStop.closedTrades).toBe(1);

    const horizon = simulateCopy(
      makeInput({ events, prices, now, params: { stopLossPct: null, takeProfitPct: null, maxHoldingHours: null, evaluationHorizonHours: 2 } }),
    );
    expect(horizon.trades).toHaveLength(2);
    expect(horizon.trades[1]).toMatchObject({ side: "sell", status: "filled", exitReason: "horizon", traderSignature: "horizon_liquidation" });
    expect(horizon.openPositions).toHaveLength(0);
    expect(horizon.closedTrades).toBe(1);
    // Flat price with fees/slippage -> small loss, never a fabricated profit.
    expect(BigInt(horizon.netPnlMicro)).toBeLessThan(0n);
  });

  it("does not mirror trader sells when mirrorTraderSells=false, keeping the position open until evaluation", () => {
    const events = [
      swap("swap_buy", T0, 1_000_000_000n, "trader-buy"),
      swap("swap_sell", T0 + HOUR, 1_000_000_000n, "trader-sell"),
    ];
    const prices = flatLookup({ [MINT]: { priceUsd: "1", liquidityUsd: "1000000" } });
    const mirrored = simulateCopy(makeInput({ events, prices, now: T0 + 2 * HOUR, params: { mirrorTraderSells: true } }));
    const notMirrored = simulateCopy(makeInput({ events, prices, now: T0 + 2 * HOUR, params: { mirrorTraderSells: false } }));

    expect(mirrored.trades.filter((t) => t.side === "sell")).toHaveLength(1);
    expect(notMirrored.trades.filter((t) => t.side === "sell")).toHaveLength(0);
    expect(notMirrored.openPositions).toHaveLength(1);
    expect(notMirrored.attempted).toBe(1);
    expect(notMirrored.closedTrades).toBe(0);
    expect(notMirrored.unrealizedPnlMicro).not.toBe("0");
  });

  it("marks positions unexitable at zero executable value when the pool cannot absorb an exit", () => {
    const events = [
      swap("swap_buy", T0, 1_000_000_000n, "trader-buy", "1"),
      swap("swap_sell", T0 + HOUR, 1_000_000_000n, "trader-sell", "0.8"),
    ];
    const prices = lookup({
      [MINT]: [
        { ts: T0 - 100, priceUsd: "1", liquidityUsd: "1000000" },
        { ts: T0 + HOUR, priceUsd: "0.8", liquidityUsd: "3000" },
      ],
    });
    const res = simulateCopy(makeInput({ events, prices, now: T0 + HOUR + 60 }));
    const exit = res.trades[1]!;
    expect(exit).toMatchObject({
      side: "sell",
      status: "rejected",
      reason: "unexitable_no_liquidity",
      exitReason: "unexitable",
      filledUsdMicro: "0",
      realizedPnlMicro: null,
    });
    expect(exit.flags[0]).toBe("unexitable");
    expect(res.unexitablePositions).toBe(1);
    expect(res.closedTrades).toBe(0);
    expect(res.openPositions).toHaveLength(1);
    expect(res.openPositions[0]).toMatchObject({
      impaired: true,
      marketValueMicro: "0",
      unrealizedPnlMicro: "-1000051850",
      markTs: null,
      markPriceUsd: null,
    });
    expect(res.openPositions[0]!.impairmentReason).toMatch(/Exit not viable/);
    expect(res.endingEquityMicro).toBe((10_000_000_000n - 1_000_051_850n).toString());
    expect(res.netPnlMicro).toBe("-1000051850");
    expect(res.rejected).toBe(1);
    expect(res.notes.some((n) => /could not be exited/.test(n))).toBe(true);
  });

  it("delay sweep shows later detection gets worse entries when price rises", () => {
    const events = [swap("swap_buy", T0, 1_000_000_000n, "trader-buy")];
    const prices = lookup({
      [MINT]: [
        { ts: T0, priceUsd: "1.0", liquidityUsd: "1000000" },
        { ts: T0 + 5, priceUsd: "1.05", liquidityUsd: "1000000" },
        { ts: T0 + 10, priceUsd: "1.10", liquidityUsd: "1000000" },
        { ts: T0 + 20, priceUsd: "1.20", liquidityUsd: "1000000" },
        { ts: T0 + 40, priceUsd: "1.50", liquidityUsd: "1000000" },
        { ts: T0 + 300, priceUsd: "1.50", liquidityUsd: "1000000" },
      ],
    });
    const params = normalizeProfileParams({ ...BASE_PARAMS, evaluationHorizonHours: 1 });
    const now = T0 + 300;
    const baseInput = { wallet: WALLET, events, tokens: TOKENS, prices, profileId: "standard", profileName: "Standard follower", dataSource: "test-fixture", now, params };
    const sweep = runDelaySweep(baseInput, [30, 0, 3, 5, 10, 10]);
    expect(sweep.map((p) => p.delaySec)).toEqual([0, 3, 5, 10, 30]);
    for (const p of sweep) {
      expect(p.attemptedBuys).toBe(1);
      expect(p.filledBuys).toBe(1);
      expect(p.missedBuys).toBe(0);
    }
    // Later entries fill at higher prices (same order size buys fewer tokens), so terminal equity is lower.
    const rois = sweep.map((p) => p.roiPct);
    for (let i = 1; i < rois.length; i++) expect(rois[i]!).toBeLessThanOrEqual(rois[i - 1]!);
    expect(rois[0]!).toBeGreaterThan(rois[rois.length - 1]!);
    // Each point equals simulateCopy with detectionDelaySec overridden.
    const atTen = simulateCopy({ ...baseInput, params: { ...params, detectionDelaySec: 10 } });
    const pointTen = sweep.find((p) => p.delaySec === 10)!;
    expect(pointTen.netPnlMicro).toBe(atTen.netPnlMicro);
    expect(pointTen.roiPct).toBe(atTen.roiPct);
  });
});
