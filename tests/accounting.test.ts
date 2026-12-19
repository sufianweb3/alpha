import { beforeEach, describe, expect, it } from "vitest";
import { computeAnalytics } from "@/lib/accounting/engine";
import type { NormalizedEvent } from "@/lib/domain/types";
import { ev, flatLookup, lookup, MINT, MINT_B, resetSignatures, tokenInfo, tokenMap, WALLET } from "./helpers";

const T0 = 1_700_100_000;
const SOL_USD = "100";

/** Convert a SOL amount to an integer lamports string without float precision issues at these sizes. */
function lamports(sol: number): string {
  return BigInt(Math.round(sol * 1_000_000_000)).toString();
}

function buy(ts: number, qtyRaw: bigint, solSpent: number, feeSol: number, signature: string, mint = MINT, priceUsd = "10"): NormalizedEvent {
  return ev({
    blockTime: ts,
    type: "swap_buy",
    signature,
    mint,
    tokenAmountRaw: qtyRaw.toString(),
    tokenDecimals: 6,
    solLamports: lamports(solSpent),
    feeLamports: lamports(feeSol),
    solPriceUsd: SOL_USD,
    priceUsd,
    dex: "raydium",
    source: "unit-test",
  });
}

function sell(ts: number, qtyRaw: bigint, solReceived: number, feeSol: number, signature: string, mint = MINT, priceUsd = "10"): NormalizedEvent {
  return ev({
    blockTime: ts,
    type: "swap_sell",
    signature,
    mint,
    tokenAmountRaw: qtyRaw.toString(),
    tokenDecimals: 6,
    solLamports: lamports(solReceived),
    feeLamports: lamports(feeSol),
    solPriceUsd: SOL_USD,
    priceUsd,
    dex: "raydium",
    source: "unit-test",
  });
}

const TOKENS = tokenMap(tokenInfo(MINT, { symbol: "AAA", decimals: 6 }), tokenInfo(MINT_B, { symbol: "BBB", decimals: 6 }));

describe("FIFO position accounting", () => {
  beforeEach(() => resetSignatures());

  it("matches partial sells against oldest lots first and includes buy/sell fees in cost and proceeds", () => {
    const events = [
      buy(T0 + 10, 10_000_000n, 1, 0.001, "buy-1", MINT, "10.01"),
      buy(T0 + 100, 10_000_000n, 2, 0.002, "buy-2", MINT, "20.02"),
      sell(T0 + 1000, 5_000_000n, 1, 0.001, "sell-1", MINT, "19.98"),
      sell(T0 + 2000, 8_000_000n, 1.5, 0.001, "sell-2", MINT, "18.7375"),
    ];
    const prices = lookup({
      [MINT]: [
        { ts: T0 - 100, priceUsd: "10" },
        { ts: T0 + 500, priceUsd: "15" },
        { ts: T0 + 4000, priceUsd: "30" },
      ],
    });
    const now = T0 + 5000;
    const analytics = computeAnalytics({ wallet: WALLET, events, tokens: TOKENS, prices, dataSource: "unit-test", now });

    // Two closed trades, FIFO order
    expect(analytics.closedTrades).toHaveLength(2);
    const [t1, t2] = analytics.closedTrades;

    // Trade 1: 5 tokens from lot 1. Cost = 100.1 * 0.5 = 50.05; proceeds = 100 - 0.10 = 99.90.
    expect(t1).toMatchObject({
      qtyRaw: "5000000",
      costMicro: "50050000",
      proceedsMicro: "99900000",
      pnlMicro: "49850000",
      feesMicro: "150000", // 50k buy-fee allocated to the lot + 100k sell fee
      isWin: true,
      entryTs: T0 + 10,
      exitTs: T0 + 1000,
      holdingSeconds: 990,
      buySignatures: ["buy-1"],
      sellSignature: "sell-1",
    });
    expect(t1!.returnPct).toBeCloseTo(49_850_000 / 50_050_000, 10);
    expect(Number(t1!.entryPrice)).toBeCloseTo(10.01, 8);
    expect(Number(t1!.exitPrice)).toBeCloseTo(19.98, 8);

    // Trade 2: remaining 5 tokens of lot 1 + 3 tokens of lot 2.
    // Cost = 50.05 + 60.06 = 110.11; proceeds = 150 - 0.10 = 149.90.
    expect(t2).toMatchObject({
      qtyRaw: "8000000",
      costMicro: "110110000",
      proceedsMicro: "149900000",
      pnlMicro: "39790000",
      isWin: true,
      entryTs: T0 + 10,
      exitTs: T0 + 2000,
      holdingSeconds: 1990,
      buySignatures: ["buy-1", "buy-2"],
      sellSignature: "sell-2",
    });

    // MFE/MAE measured from the pool series inside the holding window (saw $15 after entering at $10.01).
    expect(t1!.mfePct).toBeCloseTo((15 - 10.01) / 10.01, 6);
    expect(t1!.maePct).toBeCloseTo(0, 10);
    // Trade 2 blends lot 1 and lot 2: entry = 110.11 / 8 = 13.76375, so the same $15 high is a smaller excursion.
    expect(t2!.mfePct).toBeCloseTo((15 - 110.11 / 8) / (110.11 / 8), 6);
    expect(t2!.maePct).toBeCloseTo(0, 10);

    // Open position: 7 tokens left from lot 2 (cost 70% of 200.20 = 140.14), marked at $30.
    expect(analytics.positions).toHaveLength(1);
    const pos = analytics.positions[0]!;
    expect(pos).toMatchObject({
      mint: MINT,
      status: "open",
      isWin: null,
      openQtyRaw: "7000000",
      totalBoughtRaw: "20000000",
      totalSoldRaw: "13000000",
      costBasisOpenMicro: "140140000",
      realizedPnlMicro: "89640000",
      uncertainRealizedPnlMicro: "0",
      unrealizedPnlMicro: "69860000",
      totalPnlMicro: "159500000",
      tradeCount: 4,
      closedTradeCount: 2,
      flags: [],
    });
    expect(pos.feesMicro).toBe("500000");
    expect(Number(pos.averageEntryPrice)).toBeCloseTo(20.02, 8);
    expect(Number(pos.averageExitPrice)).toBeCloseTo((99_900_000 + 149_900_000) / 1e6 / 13, 6);

    // Metrics
    const m = analytics.metrics;
    expect(m.realizedPnlMicro).toBe("89640000");
    expect(m.unrealizedPnlMicro).toBe("69860000");
    expect(m.totalPnlMicro).toBe("159500000");
    expect(m.feesMicro).toBe("500000");
    expect(m.capitalDeployedMicro).toBe("300300000");
    expect(m.totalVolumeMicro).toBe("550000000");
    expect(m.closedTrades).toBe(2);
    expect(m.openPositions).toBe(1);
    expect(m.winningTrades).toBe(2);
    expect(m.losingTrades).toBe(0);
    expect(m.winRate).toBe(1);
    // No losing trades -> profit factor is undefined, never Infinity, with an explicit note.
    expect(m.profitFactor).toBeNull();
    expect(m.profitFactorNote).toMatch(/No losing closed trades/i);
    expect(m.profitFactorReliable).toBe(false);
    expect(m.expectancyMicro).toBe("44820000");
    expect(m.avgWinMicro).toBe("44820000");
    expect(m.avgLossMicro).toBeNull();
    expect(m.payoffRatio).toBeNull();
    expect(m.maxConsecutiveWins).toBe(2);
    expect(m.winRateNote).toMatch(/Small sample/);
    expect(m.avgMfePct).not.toBeNull();
    expect(m.avgCaptureRatio).not.toBeNull();
    expect(m.hasUnknownBasis).toBe(false);

    // Coverage & provenance
    expect(analytics.coverage).toMatchObject({
      eventsStored: 4,
      tradeEvents: 4,
      nonTradeEvents: 0,
      classificationRate: 1,
      priceCoverageAtTrades: 1,
      priceHistoryCoverage: 1,
      unknownBasisEventCount: 0,
      pnlCompleteness: "complete",
      coveragePct: 100,
      providerTruncated: false,
    });
    expect(analytics.pnlByToken).toHaveLength(1);
    expect(analytics.pnlByToken[0]).toMatchObject({ key: MINT, label: "AAA", realizedPnlMicro: "89640000", trades: 2, wins: 2 });
    expect(analytics.eventCount).toBe(4);
    expect(analytics.analyticsVersion).toBe("accounting@1.0.0");
    expect(analytics.dataSource).toBe("unit-test");
  });

  it("treats transfer-in, airdrop and oversold quantity as unknown basis and excludes their proceeds from verified PnL", () => {
    const events: NormalizedEvent[] = [
      ev({
        blockTime: T0 + 10,
        type: "token_transfer_in",
        signature: "transfer-in",
        mint: MINT,
        tokenAmountRaw: "10000000",
        tokenDecimals: 6,
      }),
      buy(T0 + 20, 10_000_000n, 1, 0.001, "buy-1"),
      sell(T0 + 30, 10_000_000n, 1, 0.001, "sell-unknown", MINT, "10"),
      sell(T0 + 40, 15_000_000n, 1.5, 0.001, "sell-oversold", MINT, "10"),
    ];
    const prices = flatLookup({ [MINT]: { priceUsd: "10", liquidityUsd: "1000000" } });
    const analytics = computeAnalytics({ wallet: WALLET, events, tokens: TOKENS, prices, dataSource: "unit-test", now: T0 + 5000 });

    // Only the known-basis portion of the oversold sell becomes a closed trade.
    expect(analytics.closedTrades).toHaveLength(1);
    const trade = analytics.closedTrades[0]!;
    // Net proceeds of the 15-token sell = 150 - 0.10 = 149.90; 10/15 attributable to known basis = 99.933333.
    expect(trade).toMatchObject({
      qtyRaw: "10000000",
      costMicro: "100100000",
      proceedsMicro: "99933333",
      pnlMicro: "-166667",
      isWin: false,
      sellSignature: "sell-oversold",
    });

    const pos = analytics.positions[0]!;
    expect(pos.status).toBe("closed");
    expect(pos.realizedPnlMicro).toBe("-166667");
    // 99.90 from the transfer-in lot + 49.966667 from the oversold 5 tokens.
    expect(pos.uncertainRealizedPnlMicro).toBe("149866667");
    expect(pos.totalPnlMicro).toBe("-166667");
    expect(pos.unknownBasisQtyRaw).toBe("0"); // no unknown-basis lot remains open
    expect(pos.openQtyRaw).toBe("0");
    expect(pos.flags).toEqual(expect.arrayContaining(["uncertain_basis_transfer_in", "oversold_unknown_basis"]));
    expect(pos.totalBoughtRaw).toBe("10000000");
    expect(pos.totalSoldRaw).toBe("25000000");

    const m = analytics.metrics;
    expect(m.realizedPnlMicro).toBe("-166667");
    expect(m.uncertainRealizedMicro).toBe("149866667");
    expect(m.hasUnknownBasis).toBe(true);
    expect(m.unknownBasisEvents).toBe(4); // transfer_in + matched-unknown sell + oversell + matched-unknown sell
    expect(m.losingTrades).toBe(1);
    expect(m.winningTrades).toBe(0);
    expect(m.winRate).toBe(0);
    expect(m.profitFactor).toBe(0);
    expect(m.maxDrawdownMicro).toBe("166667");
    expect(analytics.coverage.pnlCompleteness).toBe("partial");
    expect(analytics.coverage.unknownBasisEventCount).toBe(4);
    expect(analytics.coverage.coveragePct).toBeLessThan(100);
    expect(analytics.coverage.notes.some((n) => /unknown cost basis/i.test(n))).toBe(true);
  });

  it("flags airdrops with uncertain basis", () => {
    const events: NormalizedEvent[] = [
      ev({ blockTime: T0 + 10, type: "airdrop", mint: MINT, tokenAmountRaw: "5000000", tokenDecimals: 6, signature: "drop-1" }),
      sell(T0 + 20, 2_000_000n, 0.2, 0.001, "sell-drop", MINT, "10"),
    ];
    const prices = flatLookup({ [MINT]: { priceUsd: "10" } });
    const analytics = computeAnalytics({ wallet: WALLET, events, tokens: TOKENS, prices, dataSource: "unit-test", now: T0 + 5000 });
    expect(analytics.closedTrades).toHaveLength(0);
    const pos = analytics.positions[0]!;
    expect(pos.flags).toContain("uncertain_basis_airdrop");
    expect(pos.status).toBe("open");
    expect(pos.openQtyRaw).toBe("3000000");
    expect(pos.unknownBasisQtyRaw).toBe("3000000");
    expect(pos.costBasisOpenMicro).toBe("0");
    expect(pos.unrealizedPnlMicro).toBe("0"); // unknown-basis holdings are excluded from unrealized PnL
    expect(pos.uncertainRealizedPnlMicro).toBe("19900000"); // 20 USD - 0.10 fee proceeds excluded
    expect(analytics.metrics.uncertainHoldingsValueMicro).toBe("30000000"); // 3 tokens marked at $10
    expect(analytics.metrics.hasUnknownBasis).toBe(true);
    expect(analytics.coverage.pnlCompleteness).toBe("partial");
  });

  it("token transfer-out consumes FIFO lots without realizing PnL, and liquidity operations are excluded", () => {
    const events: NormalizedEvent[] = [
      buy(T0 + 10, 10_000_000n, 1, 0.001, "buy-1"),
      ev({ blockTime: T0 + 20, type: "token_transfer_out", mint: MINT, tokenAmountRaw: "4000000", tokenDecimals: 6, signature: "transfer-out", counterparty: "11111111111111111111111111111111" }),
      ev({ blockTime: T0 + 30, type: "liquidity_add", mint: MINT, tokenAmountRaw: "1000000", solLamports: lamports(1), signature: "lp-add", counterparty: "pool" }),
      ev({ blockTime: T0 + 40, type: "liquidity_remove", mint: MINT, tokenAmountRaw: "1000000", solLamports: lamports(1), signature: "lp-remove", counterparty: "pool" }),
      ev({ blockTime: T0 + 50, type: "sol_transfer_out", solLamports: lamports(0.5), signature: "sol-out", counterparty: "11111111111111111111111111111111" }),
    ];
    // No price series at all -> the open position cannot be marked.
    const prices = lookup({});
    const analytics = computeAnalytics({ wallet: WALLET, events, tokens: TOKENS, prices, dataSource: "unit-test", now: T0 + 5000 });

    expect(analytics.closedTrades).toHaveLength(0);
    expect(analytics.metrics.realizedPnlMicro).toBe("0");
    expect(analytics.metrics.feesMicro).toBe("100000");
    expect(analytics.metrics.tradeCount).toBe(1);
    const pos = analytics.positions[0]!;
    expect(pos).toMatchObject({
      status: "open",
      openQtyRaw: "6000000",
      costBasisOpenMicro: "60060000", // 60% of 100.10 stays after transferring 4 tokens out
      realizedPnlMicro: "0",
      unrealizedPnlMicro: null,
      totalPnlMicro: null,
    });
    expect(pos.flags).toEqual(expect.arrayContaining(["liquidity_operations_excluded", "unpriced"]));
    expect(analytics.metrics.unrealizedPnlMicro).toBeNull();
    expect(analytics.metrics.totalPnlMicro).toBeNull();
    expect(analytics.coverage.pnlCompleteness).toBe("partial");
    expect(analytics.coverage.notes.some((n) => /could not be priced/i.test(n))).toBe(true);
  });

  it("computes win rate, profit factor, expectancy, averages and drawdown across consecutive trades", () => {
    const events = [
      // Token A round 1: +49.80
      buy(T0 + 10, 10_000_000n, 1, 0.001, "a-buy-1", MINT, "10.01"),
      // Token B: -20.20
      buy(T0 + 20, 20_000_000n, 1, 0.001, "b-buy-1", MINT_B, "5.005"),
      // Token A round 2: +19.80
      buy(T0 + 30, 10_000_000n, 1, 0.001, "a-buy-2", MINT, "10.01"),
      sell(T0 + 100, 10_000_000n, 1.5, 0.001, "a-sell-1", MINT, "14.99"),
      sell(T0 + 200, 20_000_000n, 0.8, 0.001, "b-sell-1", MINT_B, "3.995"),
      sell(T0 + 300, 10_000_000n, 1.2, 0.001, "a-sell-2", MINT, "11.99"),
    ];
    const prices = flatLookup({
      [MINT]: { priceUsd: "10" },
      [MINT_B]: { priceUsd: "5" },
    });
    const analytics = computeAnalytics({ wallet: WALLET, events, tokens: TOKENS, prices, dataSource: "unit-test", now: T0 + 5000 });
    const m = analytics.metrics;

    expect(analytics.closedTrades.map((t) => t.pnlMicro)).toEqual(["49800000", "-20200000", "19800000"]);
    expect(analytics.closedTrades.map((t) => t.isWin)).toEqual([true, false, true]);
    expect(m.realizedPnlMicro).toBe("49400000");
    expect(m.grossProfitMicro).toBe("69600000");
    expect(m.grossLossMicro).toBe("-20200000");
    expect(m.winningTrades).toBe(2);
    expect(m.losingTrades).toBe(1);
    expect(m.winRate).toBeCloseTo(2 / 3, 12);
    expect(m.profitFactor).toBeCloseTo(69.6 / 20.2, 10);
    expect(m.profitFactorNote).toBeNull();
    expect(m.expectancyMicro).toBe("16466667"); // 49.4 / 3 rounded
    expect(m.avgWinMicro).toBe("34800000");
    expect(m.avgLossMicro).toBe("-20200000");
    expect(m.payoffRatio).toBeCloseTo(34.8 / 20.2, 10);
    expect(m.maxConsecutiveWins).toBe(1);
    expect(m.maxConsecutiveLosses).toBe(1);
    // Equity curve: 0 -> +49.8 -> +29.6 (drawdown 20.2, 40.56% of peak 49.8) -> +49.4
    expect(m.maxDrawdownMicro).toBe("20200000");
    expect(m.maxDrawdownPct).toBeCloseTo(20.2 / 49.8, 10);
    expect(analytics.equityCurve.map((p) => p.realizedMicro)).toEqual(["49800000", "29600000", "49400000"]);
    // Concentration: token A has 69.6 of 69.6 gross profit (100%); volume split A=200.2, B=100.1
    expect(m.concentration.distinctTokens).toBe(2);
    expect(m.concentration.topTokenProfitShare).toBe(1);
    expect(m.concentration.tokenHhi).toBeCloseTo((200.2 / 300.3) ** 2 + (100.1 / 300.3) ** 2, 6);
    // Open positions: none (all closed)
    expect(analytics.positions.every((p) => p.status === "closed")).toBe(true);
    expect(analytics.positions.find((p) => p.mint === MINT)?.isWin).toBe(true);
    expect(analytics.positions.find((p) => p.mint === MINT_B)?.isWin).toBe(false);
    expect(m.openPositions).toBe(0);
  });

  it("skips swaps with no price context instead of inventing a valuation", () => {
    const events = [
      ev({
        blockTime: T0 + 10,
        type: "swap_buy",
        signature: "unpriced-buy",
        mint: MINT,
        tokenAmountRaw: "10000000",
        tokenDecimals: 6,
        feeLamports: lamports(0.001),
        // no solLamports, no solPriceUsd, no priceUsd
      }),
    ];
    const analytics = computeAnalytics({ wallet: WALLET, events, tokens: TOKENS, prices: lookup({}), dataSource: "unit-test", now: T0 + 5000 });
    expect(analytics.metrics.tradeCount).toBe(0);
    expect(analytics.metrics.realizedPnlMicro).toBe("0");
    expect(analytics.closedTrades).toHaveLength(0);
    expect(analytics.positions).toHaveLength(1);
    expect(analytics.positions[0]!.flags).toContain("missing_price_at_trade");
    expect(analytics.coverage.priceCoverageAtTrades).toBe(0);
    expect(analytics.metrics.profitFactorNote).toMatch(/No closed trades/);
    expect(analytics.metrics.profitFactor).toBeNull();
  });
});
