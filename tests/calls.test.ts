import { describe, expect, it } from "vitest";
import {
  CALL_ENGINE_VERSION,
  CALL_RULE_VERSION,
  evaluateCall,
  generateCallDrafts,
  lifecycleEvent,
  type CallDraft,
  type CallRuleInput,
  type CallRuleWallet,
} from "@/lib/calls/engine";
import { normalizeProfileParams } from "@/lib/simulation/engine";
import type { NormalizedEvent, PricePoint, SimulationProfileParams, TokenInfo } from "@/lib/domain/types";
import { syntheticAddress } from "@/lib/providers/synthetic/world";
import { ev, lookup, tokenInfo, WALLET } from "./helpers";

const T0 = 1_730_000_000;
const HOUR = 3_600;
const DAY = 86_400;
const MINT = syntheticAddress("call-mint", "c1");
const DEX = "raydium";

const PARAMS: SimulationProfileParams = normalizeProfileParams({
  sizingMode: "fixed",
  orderSizeUsd: 100,
  startingBalanceUsd: 1_000,
  failureRate: 0,
  stopLossPct: 20,
  takeProfitPct: 50,
  maxHoldingHours: 2,
  evaluationHorizonHours: 24,
  detectionDelaySec: 5,
  executionLatencySec: 2,
  slippageBps: 100,
  dexFeeBps: 30,
  priorityFeeLamports: 300_000,
  baseFeeLamports: 5_000,
  feeSolPriceUsd: 170,
  minLiquidityUsd: 50_000,
  maxOrderPctOfLiquidity: 0.5,
  maxPriceImpactPct: 3,
  minFillUsd: 75,
  maxPositionPctOfEquity: 25,
  maxPortfolioExposurePct: 75,
  maxConcurrentPositions: 8,
});

function buySig(sig: string, ts: number, wallet = WALLET, mint = MINT, qtyRaw = "1000000000"): NormalizedEvent {
  return ev({
    blockTime: ts,
    type: "swap_buy",
    signature: sig,
    wallet,
    mint,
    tokenAmountRaw: qtyRaw,
    tokenDecimals: 6,
    solLamports: "1000000000",
    feeLamports: "5000",
    solPriceUsd: "100",
    priceUsd: "1",
    dex: DEX,
    source: "unit-test",
  });
}

function sellSig(sig: string, ts: number, wallet = WALLET, mint = MINT, qtyRaw = "1000000000"): NormalizedEvent {
  return ev({
    blockTime: ts,
    type: "swap_sell",
    signature: sig,
    wallet,
    mint,
    tokenAmountRaw: qtyRaw,
    tokenDecimals: 6,
    solLamports: "2000000000",
    feeLamports: "5000",
    solPriceUsd: "100",
    priceUsd: "1.2",
    dex: DEX,
    source: "unit-test",
  });
}

function ruleWallet(address: string, label: string, events: NormalizedEvent[], overrides: Partial<CallRuleWallet> = {}): CallRuleWallet {
  return {
    wallet: address,
    label,
    clusterKey: null,
    copyScore: 80,
    earlyLaunchScore: 60,
    dataConfidence: 85,
    closedTrades: 12,
    realizedPnlMicro: "100000000",
    botScore: 10,
    isHighQualityTrader: true,
    isInsiderCandidate: false,
    events,
    launches: [],
    ...overrides,
  };
}

function ruleInput(wallets: CallRuleWallet[], tokens: TokenInfo[], series?: Record<string, PricePoint[]>, now = T0 + 2 * DAY): CallRuleInput {
  const priceLookup = lookup(
    Object.fromEntries(tokens.map((t) => [t.mint, (series?.[t.mint] ?? [{ ts: 0, priceUsd: "1", liquidityUsd: "1000000" }]).map((p) => ({ ts: p.ts, priceUsd: p.priceUsd, liquidityUsd: p.liquidityUsd }))])),
  );
  return {
    wallets,
    tokens: new Map(tokens.map((t) => [t.mint, t])),
    priceAt: (mint, ts) => {
      const p = priceLookup.priceAt(mint, ts);
      return p ? { priceUsd: p.priceUsd, liquidityUsd: Number(p.liquidityUsd) } : null;
    },
    series: (mint, fromTs, toTs, maxPoints) => priceLookup.series(mint, fromTs, toTs, maxPoints).map((p) => ({ ts: p.ts, priceUsd: p.priceUsd, liquidityUsd: p.liquidityUsd })),
    params: PARAMS,
    profileId: "standard",
    profileName: "Standard follower",
    dataSource: "synthetic",
    now,
  };
}

function draftFor(overrides: Partial<CallDraft> = {}): CallDraft {
  return {
    tokenMint: MINT,
    tokenSymbol: "AAA",
    tokenName: "Alpha",
    triggerWallets: [{ wallet: WALLET, label: "Orion", role: "trigger", copyScore: 84 }],
    clusterKeys: [],
    triggerType: "tracked_trader_entry",
    triggerLabel: "Tracked trader Orion initiated a position in $AAA",
    ruleVersion: CALL_RULE_VERSION,
    callType: "potential_entry",
    createdAtTs: T0,
    firstObservableAt: T0,
    marketSnapshot: {
      referencePriceUsd: "1",
      liquidityUsd: "1000000",
      pool: DEX,
      dex: DEX,
      priceSource: "unit-test",
      capturedAt: T0,
      notes: [],
    },
    suggestedEntryRangeUsd: { lowUsd: "0.98", highUsd: "1.04" },
    assumedOrderUsd: "100.00",
    expectedSlippageBps: 100,
    expectedFeesUsd: "0.46",
    riskFlags: [],
    invalidationCondition: "Trader exits or pool liquidity falls below minimum.",
    exitLogic: "Paper rules",
    evaluationHorizonHours: 24,
    confidence: "medium",
    evidenceSummary: ["fixture"],
    profileId: "standard",
    profileName: "Standard follower",
    profileSnapshot: PARAMS,
    dataSource: "synthetic",
    dedupeKey: "test:key",
    ...overrides,
  };
}

const TOKEN = tokenInfo(MINT, { symbol: "AAA", name: "Alpha", decimals: 6, launchTime: T0 - 10 * DAY, poolReadyTime: T0 - 10 * DAY });

function flatPrices(points: Array<{ ts: number; priceUsd: string; liquidityUsd?: string }>) {
  return lookup({ [MINT]: points.map((p) => ({ ...p, liquidityUsd: p.liquidityUsd ?? "1000000" })) });
}

describe("call lifecycle transitions", () => {
  it("exposes a versioned rule and evaluation engine", () => {
    expect(CALL_RULE_VERSION).toBe("calls@1.0.0");
    expect(CALL_ENGINE_VERSION).toBe("call-eval@1.0.0");
    expect(lifecycleEvent(T0, null, "detected", "detected", { x: 1 })).toEqual({
      atTs: T0,
      fromStatus: null,
      toStatus: "detected",
      eventType: "detected",
      detail: { x: 1 },
    });
  });

  it("keeps a call published before the execution delay has elapsed", () => {
    const res = evaluateCall({
      draft: draftFor(),
      token: TOKEN,
      prices: flatPrices([{ ts: T0 - 10, priceUsd: "1" }]),
      now: T0 + 1, // attempt is at T0 + 5 + 2 = T0 + 7; first observation was less than 2s ago
    });
    expect(res.status).toBe("published");
    expect(res.events.map((e) => e.toStatus)).toEqual(["detected", "evaluated", "published"]);
    expect(res.events[0]!.atTs).toBe(T0);
    expect(res.events[2]!.detail.note).toMatch(/Published for paper monitoring/);
    expect(res.outcome.finalStatus).toBe("published");
    expect(res.outcome.simulatedPnlMicro).toBe("0");
    expect(res.outcome.notes[0]).toMatch(/Awaiting the paper execution window/);
    expect(res.outcome.detail.scheduledAttemptTs).toBe(T0 + 7);
  });

  it("marks a backfilled call with hindsight wording when evaluated in the past", () => {
    const res = evaluateCall({
      draft: draftFor(),
      token: TOKEN,
      prices: flatPrices([{ ts: T0 - 10, priceUsd: "1" }]),
      now: T0 + 3 * HOUR,
    });
    expect(res.events[2]!.detail.note).toMatch(/hindsight paper evaluation/i);
  });

  it("fills at attempt time with impact, slippage, DEX and Solana fees, then exits at take-profit", () => {
    const prices = flatPrices([
      { ts: T0 - 10, priceUsd: "1" },
      { ts: T0 + 7, priceUsd: "1" },
      { ts: T0 + 900, priceUsd: "1.1" },
      { ts: T0 + 1800, priceUsd: "1.7" }, // >= fill*1.5 -> take profit
    ]);
    const res = evaluateCall({ draft: draftFor(), token: TOKEN, prices, now: T0 + 2 * HOUR });
    expect(res.status).toBe("closed");
    expect(res.outcome.finalStatus).toBe("closed");
    expect(res.outcome.exitReason).toBe("take_profit");
    expect(res.events.map((e) => e.eventType)).toEqual(expect.arrayContaining(["detected", "evaluated", "published", "paper_fill", "monitoring", "closed"]));
    // Fill: impact = 100 / max(1, 1e6/2) = 0.0002 (0.02%), slip 1%, dex 0.3% -> multiplier 1.0132
    expect(Number(res.outcome.entryReferencePriceUsd)).toBeCloseTo(1, 10);
    const fill = Number(res.outcome.simulatedFillPriceUsd);
    expect(fill).toBeCloseTo(1.0132, 9);
    expect(res.outcome.filledUsdMicro).toBe("100000000");
    // tx fee = (300k + 5k lamports) * $170/SOL = 51,850 micro-USD each way.
    expect(res.outcome.feesMicro).toBe("103700");
    expect(res.outcome.exitPriceUsd).not.toBeNull();
    const pnl = BigInt(res.outcome.simulatedPnlMicro);
    expect(pnl).toBeGreaterThan(0n);
    expect(res.outcome.simulatedRoiPct).toBeCloseTo((Number(pnl) / Number("100051850")) * 100, 10);
    expect(res.outcome.holdingSeconds).toBeGreaterThan(0);
    expect(res.outcome.detail.attemptTs).toBe(T0 + 7);
    expect(res.outcome.benchmarkBuyHoldPnlPct).toBeGreaterThan(0);
    // Lifecycle status chain is coherent: each event's fromStatus equals the prior toStatus.
    // monitor events, so only the final mark is excluded from the status chain check.
    const meaningful = res.events.filter((e) => e.eventType !== "mark");
    for (let i = 1; i < meaningful.length; i++) {
      expect(meaningful[i]!.fromStatus).toBe(meaningful[i - 1]!.toStatus);
    }
    expect(meaningful[0]!.fromStatus).toBeNull();
  });

  it("exits at stop-loss when price falls below the stop threshold", () => {
    const prices = flatPrices([
      { ts: T0 - 10, priceUsd: "1" },
      { ts: T0 + 7, priceUsd: "1" },
      { ts: T0 + 900, priceUsd: "0.7" }, // fill 1.0131 * 0.8 = 0.81048 -> hit
    ]);
    const res = evaluateCall({ draft: draftFor(), token: TOKEN, prices, now: T0 + 2 * HOUR });
    expect(res.status).toBe("closed");
    expect(res.outcome.exitReason).toBe("stop_loss");
    expect(BigInt(res.outcome.simulatedPnlMicro)).toBeLessThan(0n);
    expect(res.outcome.notes[1]).toMatch(/exit on stop_loss/i);
    // Extra 150 bps market slippage on stop-loss.
    expect(res.events.find((e) => e.eventType === "closed")!.detail.exitReason).toBe("stop_loss");
  });

  it("exits at the time stop and at the evaluation horizon", () => {
    const timeStop = evaluateCall({
      draft: draftFor(),
      token: TOKEN,
      prices: flatPrices([{ ts: T0 - 10, priceUsd: "1" }]),
      now: T0 + 3 * HOUR,
    });
    expect(timeStop.status).toBe("closed");
    expect(timeStop.outcome.exitReason).toBe("time_stop");
    expect(timeStop.outcome.holdingSeconds).toBeGreaterThanOrEqual(2 * HOUR);
    expect(timeStop.outcome.holdingSeconds).toBeLessThanOrEqual(2 * HOUR + 900);

    const horizonParams = normalizeProfileParams({ ...PARAMS, maxHoldingHours: null, stopLossPct: null, takeProfitPct: null });
    const horizon = evaluateCall({
      draft: draftFor({ profileSnapshot: horizonParams }),
      token: TOKEN,
      prices: flatPrices([{ ts: T0 - 10, priceUsd: "1" }]),
      now: T0 + 26 * HOUR,
    });
    expect(horizon.status).toBe("closed");
    expect(horizon.outcome.exitReason).toBe("horizon");
    // Flat price: fees + slippage + impact make this a loss, never a fabricated profit.
    expect(BigInt(horizon.outcome.simulatedPnlMicro)).toBeLessThan(0n);
    expect(horizon.outcome.holdingSeconds).toBeGreaterThanOrEqual(24 * HOUR);
  });

  it("keeps a position active and marked to market when neither risk rule nor horizon has been reached", () => {
    const openParams = normalizeProfileParams({ ...PARAMS, stopLossPct: null, takeProfitPct: null, maxHoldingHours: null });
    const prices = flatPrices([
      { ts: T0 - 10, priceUsd: "1" },
      { ts: T0 + 3600, priceUsd: "1.2" },
    ]);
    const res = evaluateCall({
      draft: draftFor({ profileSnapshot: openParams }),
      token: TOKEN,
      prices,
      now: T0 + 2 * HOUR,
    });
    expect(res.status).toBe("active");
    expect(res.outcome.finalStatus).toBe("active");
    expect(res.outcome.exitReason).toBeNull();
    expect(res.outcome.notes[0]).toMatch(/not counted as a win/);
    expect(res.outcome.holdingSeconds).toBe(2 * HOUR - 7);
    // Entry cost 100.05185; mark at $1.20 -> positive unrealized.
    const pnl = BigInt(res.outcome.simulatedPnlMicro);
    expect(pnl).toBeGreaterThan(0n);
    expect(res.outcome.feesMicro).toBe("51850");
    expect(res.events.at(-1)!.eventType).toBe("mark");
    expect(res.events.at(-1)!.toStatus).toBe("active");
  });

  it("marks a position unexitable at zero realizable value when liquidity collapses", () => {
    const prices = flatPrices([
      { ts: T0 - 10, priceUsd: "1", liquidityUsd: "1000000" },
      { ts: T0 + 7, priceUsd: "1", liquidityUsd: "1000000" },
      { ts: T0 + 900, priceUsd: "0.9", liquidityUsd: "500" },
    ]);
    const res = evaluateCall({
      draft: draftFor({ profileSnapshot: normalizeProfileParams({ ...PARAMS, stopLossPct: null, takeProfitPct: null, maxHoldingHours: null }) }),
      token: TOKEN,
      prices,
      now: T0 + 2 * HOUR,
    });
    expect(res.status).toBe("closed");
    expect(res.outcome.exitReason).toBe("unexitable_no_liquidity");
    expect(res.outcome.exitPriceUsd).toBeNull();
    expect(res.outcome.simulatedPnlMicro).toBe("-100051850");
    expect(res.outcome.notes.some((n) => /zero realizable value/.test(n))).toBe(true);
    expect(res.events.some((e) => e.eventType === "exit_failed")).toBe(true);
  });

  it("misses the entry when no executable price or insufficient liquidity exists at attempt time", () => {
    const noPrice = evaluateCall({
      draft: draftFor(),
      token: TOKEN,
      prices: flatPrices([{ ts: T0 + 100, priceUsd: "1" }]), // nothing at/before T0+7
      now: T0 + HOUR,
    });
    expect(noPrice.status).toBe("missed");
    expect(noPrice.outcome.finalStatus).toBe("missed");
    expect(noPrice.outcome.notes[0]).toMatch(/no executable pool price/);
    expect(noPrice.events.some((e) => e.toStatus === "missed" && e.eventType === "paper_missed")).toBe(true);

    const thin = evaluateCall({
      draft: draftFor(),
      token: TOKEN,
      prices: flatPrices([{ ts: T0 - 10, priceUsd: "1", liquidityUsd: "40000" }]),
      now: T0 + HOUR,
    });
    expect(thin.status).toBe("missed");
    expect(thin.events.find((e) => e.toStatus === "missed")!.detail.reason).toMatch(/pool_liquidity_below_profile_minimum/);
    expect(thin.outcome.entryReferencePriceUsd).not.toBeNull();
  });

  it("rejects entries whose liquidity-capped size is below min fill or whose price impact exceeds the limit", () => {
    const smallCap = evaluateCall({
      draft: draftFor({ profileSnapshot: normalizeProfileParams({ ...PARAMS, orderSizeUsd: 1000, maxPositionPctOfEquity: 100, minFillUsd: 400 }) }),
      token: TOKEN,
      prices: flatPrices([{ ts: T0 - 10, priceUsd: "1", liquidityUsd: "50000" }]),
      now: T0 + HOUR,
    });
    expect(smallCap.status).toBe("rejected");
    expect(smallCap.events.find((e) => e.toStatus === "rejected")!.detail.reason).toBe("order_exceeds_pool_liquidity_cap");

    const highImpact = evaluateCall({
      draft: draftFor({
        profileSnapshot: normalizeProfileParams({ ...PARAMS, orderSizeUsd: 1000, maxPositionPctOfEquity: 100, maxOrderPctOfLiquidity: 10 }),
      }),
      token: TOKEN,
      prices: flatPrices([{ ts: T0 - 10, priceUsd: "1", liquidityUsd: "50000" }]),
      now: T0 + HOUR,
    });
    expect(highImpact.status).toBe("rejected");
    expect(highImpact.events.find((e) => e.toStatus === "rejected")!.detail.reason).toMatch(/price_impact_above_limit/);
    expect(highImpact.outcome.simulatedPnlMicro).toBe("0");
  });

  it("records a partially filled entry when the order is capped at the pool liquidity limit", () => {
    const res = evaluateCall({
      draft: draftFor({
        profileSnapshot: normalizeProfileParams({
          ...PARAMS,
          orderSizeUsd: 1_000,
          maxPositionPctOfEquity: 100,
          maxPortfolioExposurePct: 100,
          maxOrderPctOfLiquidity: 1,
          maxPriceImpactPct: 3,
          minFillUsd: 75,
        }),
      }),
      token: TOKEN,
      prices: flatPrices([
        { ts: T0 - 10, priceUsd: "1", liquidityUsd: "50000" },
        { ts: T0 + 7, priceUsd: "1", liquidityUsd: "50000" },
      ]),
      now: T0 + HOUR, // horizon not reached, position still active
    });
    expect(res.status).toBe("active");
    expect(res.outcome.filledUsdMicro).toBe("500000000"); // 1% of $50k = $500
    expect(res.outcome.detail.partiallyFilled).toBe(true);
    expect(res.events.some((e) => e.eventType === "paper_partial_fill" && e.toStatus === "partially_filled")).toBe(true);
    expect(res.outcome.notes.length).toBeGreaterThan(0);
  });

  it("models deterministic transaction failures as fees-only losses", () => {
    const res = evaluateCall({
      draft: draftFor({ profileSnapshot: normalizeProfileParams({ ...PARAMS, failureRate: 1 }) }),
      token: TOKEN,
      prices: flatPrices([{ ts: T0 - 10, priceUsd: "1" }]),
      now: T0 + HOUR,
    });
    expect(res.status).toBe("failed");
    expect(res.outcome.simulatedPnlMicro).toBe("-51850");
    expect(res.outcome.feesMicro).toBe("51850");
    expect(res.events.some((e) => e.eventType === "paper_failed" && e.toStatus === "failed")).toBe(true);
  });

  it("closes informational calls immediately with a buy-and-hold benchmark and zero paper PnL", () => {
    const prices = flatPrices([
      { ts: T0 - 10, priceUsd: "1" },
      { ts: T0 + 12 * HOUR, priceUsd: "0.8" },
    ]);
    for (const callType of ["exit_reduce", "avoid", "risk_alert"] as const) {
      const res = evaluateCall({
        draft: draftFor({ callType, evaluationHorizonHours: 24 }),
        token: TOKEN,
        prices,
        now: T0 + DAY,
      });
      expect(res.status).toBe("closed");
      expect(res.events.map((e) => e.toStatus)).toEqual(["detected", "evaluated", "published", "closed"]);
      expect(res.events.at(-1)!.eventType).toBe("closed_informational");
      expect(res.outcome.simulatedPnlMicro).toBe("0");
      expect(res.outcome.exitReason).toBeNull();
      expect(res.outcome.filledUsdMicro).toBeNull();
      expect(res.outcome.benchmarkBuyHoldPnlPct).toBeCloseTo(-20, 10);
      expect(res.outcome.detail.lifecycle).toBe("informational");
      expect(res.outcome.notes[0]).toMatch(/no new paper entry|no paper entry|excluded from entry win rate/i);
    }
  });
});

describe("call rule generation", () => {
  it("emits a tracked-trader entry call with entry_eligible for scores >= 80 and potential_entry otherwise", () => {
    const w1 = ruleWallet(syntheticAddress("call-wallet", "hq1"), "Orion", [buySig("hq-buy", T0)]);
    const w2 = ruleWallet(syntheticAddress("call-wallet", "hq2"), "Vega", [buySig("hq2-buy", T0 + 60, syntheticAddress("call-wallet", "hq2"))], { copyScore: 72, clusterKey: "cluster-a" });
    const drafts = generateCallDrafts(ruleInput([w1, w2], [tokenInfo(MINT, { launchTime: T0 - 10 * DAY, poolReadyTime: T0 - 10 * DAY, dex: DEX })]));
    const entryDrafts = drafts.filter((d) => d.triggerType === "tracked_trader_entry");
    expect(entryDrafts).toHaveLength(2);
    expect(entryDrafts.find((d) => d.triggerWallets[0]!.wallet === w1.wallet)!.callType).toBe("entry_eligible");
    expect(entryDrafts.find((d) => d.triggerWallets[0]!.wallet === w2.wallet)!.callType).toBe("potential_entry");
    const d = entryDrafts[0]!;
    expect(d.ruleVersion).toBe(CALL_RULE_VERSION);
    expect(d.assumedOrderUsd).toBe("100.00");
    expect(d.expectedSlippageBps).toBe(100);
    expect(d.marketSnapshot.referencePriceUsd).toBe("1");
    expect(d.marketSnapshot.priceSource).toMatch(/synthetic price model/);
    expect(d.suggestedEntryRangeUsd).not.toBeNull();
    expect(Number(d.suggestedEntryRangeUsd!.lowUsd)).toBeLessThan(1);
    expect(Number(d.suggestedEntryRangeUsd!.highUsd)).toBeGreaterThan(1);
    expect(d.evidenceSummary.length).toBeGreaterThanOrEqual(2);
    expect(d.dedupeKey).toMatch(/^trader_entry:/);
  });

  it("emits an independent multi-trader entry call once at least two clusters buy within 24h", () => {
    const a = syntheticAddress("call-wallet", "m1");
    const b = syntheticAddress("call-wallet", "m2");
    const c = syntheticAddress("call-wallet", "m3");
    const launch = T0 - 10 * DAY;
    const token = tokenInfo(MINT, { launchTime: launch, poolReadyTime: launch, dex: DEX });
    const wA = ruleWallet(a, "North", [buySig("north-buy", T0, a)], { clusterKey: "c-north" });
    const wB = ruleWallet(b, "South", [buySig("south-buy", T0 + HOUR, b)], { clusterKey: "c-south" });
    // Same cluster as North: must not count as a second independent cluster.
    const wB2 = ruleWallet(syntheticAddress("call-wallet", "m2b"), "South-2", [buySig("south2-buy", T0 + 2 * HOUR, syntheticAddress("call-wallet", "m2b"))], { clusterKey: "c-north" });
    const oneCluster = generateCallDrafts(ruleInput([wA, wB2], [token]));
    expect(oneCluster.some((d) => d.triggerType === "independent_traders_entry")).toBe(false);

    const two = generateCallDrafts(ruleInput([wA, wB], [token]));
    const multi = two.find((d) => d.triggerType === "independent_traders_entry")!;
    expect(multi).toBeDefined();
    expect(multi.callType).toBe("potential_entry");
    expect(multi.createdAtTs).toBe(T0 + HOUR);
    expect(multi.triggerWallets).toHaveLength(2);
    expect(multi.triggerWallets.at(-1)!.role).toBe("trigger");
    expect(multi.triggerWallets[0]!.role).toBe("co_participant");
    expect(multi.clusterKeys.sort()).toEqual(["c-north", "c-south"]);
    expect(multi.evidenceSummary.join(" ")).toMatch(/not proof of coordination/);

    const wC = ruleWallet(c, "East", [buySig("east-buy", T0 + 2 * HOUR, c)], { clusterKey: "c-east" });
    const three = generateCallDrafts(ruleInput([wA, wB, wC], [token]));
    const multi3 = three.find((d) => d.triggerType === "independent_traders_entry")!;
    expect(multi3.callType).toBe("entry_eligible");
    // The call is published when the second cluster enters; the third entry is part of the observed window.
    expect(multi3.triggerWallets).toHaveLength(2);
    expect(multi3.createdAtTs).toBe(T0 + HOUR);
  });

  it("generates cautious behavioural insider-candidate calls near pool readiness and an avoid call on distribution", () => {
    const launch = T0;
    const insiderAddr = syntheticAddress("call-wallet", "ins1");
    const insider = ruleWallet(insiderAddr, "Harbor", [buySig("early-buy", launch + 300, insiderAddr), sellSig("early-sell", launch + 2 * HOUR, insiderAddr)], {
      isInsiderCandidate: true,
      clusterKey: "c-harbor",
    });
    const token = tokenInfo(MINT, { launchTime: launch, poolReadyTime: launch, dex: DEX });
    const drafts = generateCallDrafts(ruleInput([insider], [token], undefined, launch + DAY));
    const early = drafts.find((d) => d.triggerType === "insider_candidate_early_entry")!;
    expect(early).toBeDefined();
    expect(early.callType).toBe("watch");
    expect(early.createdAtTs).toBe(launch + 300);
    expect(early.riskFlags).toEqual(expect.arrayContaining(["early_launch_high_risk", "insider_pattern_is_behavioural_inference_only"]));
    expect(early.invalidationCondition).toMatch(/not evidence of non-public information/);
    expect(early.evidenceSummary.join(" ")).toMatch(/behavioural pattern, not proof of insider information/);
    expect(early.evidenceSummary.join(" ")).toMatch(/raw wallets 1, independent clusters 1/);
    expect(early.triggerWallets[0]).toMatchObject({ wallet: insiderAddr, role: "insider_candidate", clusterId: "c-harbor" });

    const dist = drafts.find((d) => d.triggerType === "insider_candidate_distribution")!;
    expect(dist).toBeDefined();
    expect(dist.callType).toBe("avoid");
    expect(dist.createdAtTs).toBe(launch + 2 * HOUR);
    expect(dist.riskFlags).toContain("distribution_after_early_entry");
  });

  it("emits a tracked-trader exit call only after an earlier entry call for the token", () => {
    const addr = syntheticAddress("call-wallet", "ex1");
    const launch = T0 - 10 * DAY;
    const token = tokenInfo(MINT, { launchTime: launch, poolReadyTime: launch, dex: DEX });
    const wallet = ruleWallet(addr, "Atlas", [buySig("atlas-buy", T0, addr), sellSig("atlas-sell", T0 + 3 * HOUR, addr)]);
    const drafts = generateCallDrafts(ruleInput([wallet], [token]));
    const exit = drafts.find((d) => d.triggerType === "tracked_trader_exit")!;
    expect(exit).toBeDefined();
    expect(exit.callType).toBe("exit_reduce");
    expect(exit.createdAtTs).toBe(T0 + 3 * HOUR);
    expect(exit.triggerWallets[0]!.wallet).toBe(addr);
    expect(exit.evidenceSummary.join(" ")).toMatch(/sold its remaining/);

    // If the sell arrives at the same time as the buy, no entry call precedes it -> no exit call.
    const sameTime = ruleWallet(addr, "Atlas", [buySig("atlas-buy-2", T0, addr), sellSig("atlas-sell-2", T0, addr)]);
    const noExit = generateCallDrafts(ruleInput([sameTime], [token]));
    expect(noExit.some((d) => d.triggerType === "tracked_trader_exit")).toBe(false);
  });

  it("emits a high-confidence liquidity-collapse risk alert naming holders and never opens an entry", () => {
    const addr = syntheticAddress("call-wallet", "rug1");
    const launch = T0 - 10 * DAY;
    const rugTs = T0 + 2 * HOUR;
    const token = tokenInfo(MINT, { launchTime: launch, poolReadyTime: launch, dex: DEX, rugTime: rugTs });
    const holder = ruleWallet(addr, "Falcon", [buySig("falcon-buy", T0, addr)], { isHighQualityTrader: false });
    const drafts = generateCallDrafts(ruleInput([holder], [token], undefined, T0 + DAY));
    const alert = drafts.find((d) => d.triggerType === "liquidity_collapse")!;
    expect(alert).toBeDefined();
    expect(alert.callType).toBe("risk_alert");
    expect(alert.createdAtTs).toBe(rugTs);
    expect(alert.confidence).toBe("high");
    expect(alert.riskFlags).toEqual(expect.arrayContaining(["liquidity_collapse", "unexitable_risk", "no_new_entry"]));
    expect(alert.triggerWallets.map((w) => w.wallet)).toContain(addr);
    expect(alert.dedupeKey).toBe(`risk_alert:liquidity_collapse:${MINT}`);
    expect(alert.evidenceSummary.join(" ")).toMatch(/zero realizable value|unexitable/);
  });

  it("detects liquidity collapses from the price/liquidity series when no rug marker is present", () => {
    const addr = syntheticAddress("call-wallet", "col1");
    const launch = T0 - 10 * DAY;
    const token = tokenInfo(MINT, { launchTime: launch, poolReadyTime: launch, dex: DEX });
    const holder = ruleWallet(addr, "Echo", [buySig("echo-buy", T0, addr)], { isHighQualityTrader: false });
    const series: Record<string, PricePoint[]> = {
      [MINT]: [
        { ts: launch, priceUsd: "1", liquidityUsd: "1000000", source: "fixture", dex: DEX, pool: null },
        { ts: T0, priceUsd: "1", liquidityUsd: "1000000", source: "fixture", dex: DEX, pool: null },
        { ts: T0 + 3600, priceUsd: "0.7", liquidityUsd: "1000000", source: "fixture", dex: DEX, pool: null },
        { ts: T0 + 5400, priceUsd: "0.2", liquidityUsd: "100000", source: "fixture", dex: DEX, pool: null },
      ],
    };
    const drafts = generateCallDrafts(ruleInput([holder], [token], series, T0 + DAY));
    const alert = drafts.find((d) => d.triggerType === "liquidity_collapse")!;
    expect(alert).toBeDefined();
    expect(alert.callType).toBe("risk_alert");
    expect(alert.evidenceSummary[0]).toMatch(/fell from/);
  });

  it("is deterministic, sorted by createdAt and deduplicated across repeated runs", () => {
    const a = syntheticAddress("call-wallet", "d1");
    const b = syntheticAddress("call-wallet", "d2");
    const launch = T0 - 10 * DAY;
    const token = tokenInfo(MINT, { launchTime: launch, poolReadyTime: launch, dex: DEX });
    const wallets = [
      ruleWallet(a, "North", [buySig("d-north-buy", T0, a), sellSig("d-north-sell", T0 + 2 * HOUR, a)], { clusterKey: "c1" }),
      ruleWallet(b, "South", [buySig("d-south-buy", T0 + 600, b)], { clusterKey: "c2" }),
    ];
    const first = generateCallDrafts(ruleInput(wallets, [token]));
    const second = generateCallDrafts(ruleInput(wallets, [token]));
    expect(second.map((d) => d.dedupeKey)).toEqual(first.map((d) => d.dedupeKey));
    for (let i = 1; i < first.length; i++) expect(first[i]!.createdAtTs).toBeGreaterThanOrEqual(first[i - 1]!.createdAtTs);
    expect(new Set(first.map((d) => d.dedupeKey)).size).toBe(first.length);
    expect(first.length).toBeGreaterThanOrEqual(4);
  });
});
