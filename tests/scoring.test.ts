import { beforeAll, describe, expect, it } from "vitest";
import { computeAnalytics } from "@/lib/accounting/engine";
import { computeScores, recommendationBand, type ScoreComputationInput } from "@/lib/scoring/engine";
import { SCORE_FORMULA, SCORE_FORMULA_ID, SCORE_DISCLAIMER } from "@/lib/scoring/formula";
import { normalizeProfileParams, runDelaySweep, simulateCopy, type DelaySweepPoint } from "@/lib/simulation/engine";
import {
  SCORE_LABELS,
  SCORE_NAMES,
  type AnalyticsSnapshot,
  type NetworkSummary,
  type NormalizedEvent,
  type SimulationResult,
  type TokenInfo,
} from "@/lib/domain/types";
import { syntheticAddress } from "@/lib/providers/synthetic/world";
import { ev, lookup, tokenInfo, WALLET } from "./helpers";

const T0 = 1_720_000_000;
const DAY = 86_400;
const HOUR = 3_600;
const NOW = T0 + 12 * DAY + 1_000;

function sol(n: number): string {
  return BigInt(Math.round(n * 1_000_000_000)).toString();
}

interface World {
  tokens: Map<string, TokenInfo>;
  events: NormalizedEvent[];
  prices: ReturnType<typeof lookup>;
  mints: string[];
}

function buildWorld(tokenCount = 12, opts: { priceAfterSell?: number } = {}): World {
  const tokens = new Map<string, TokenInfo>();
  const events: NormalizedEvent[] = [];
  const series: Record<string, Array<{ ts: number; priceUsd: string; liquidityUsd: string }>> = {};
  const mints: string[] = [];
  const sellPrice = String(opts.priceAfterSell ?? 12);
  for (let i = 0; i < tokenCount; i++) {
    const mint = syntheticAddress("score-mint", `m${i}`);
    mints.push(mint);
    tokens.set(mint, tokenInfo(mint, { symbol: `T${i}`, name: `Token ${i}`, decimals: 6, launchTime: T0 - DAY }));
    const buyTs = T0 + i * DAY + 600;
    const sellTs = T0 + i * DAY + 6 * HOUR;
    events.push(
      ev({
        blockTime: buyTs,
        type: "swap_buy",
        signature: `buy-${i}`,
        mint,
        tokenAmountRaw: "10000000",
        tokenDecimals: 6,
        solLamports: sol(1),
        feeLamports: sol(0.001),
        solPriceUsd: "100",
        priceUsd: "10",
        dex: "raydium",
        source: "unit-test",
      }),
      ev({
        blockTime: sellTs,
        type: "swap_sell",
        signature: `sell-${i}`,
        mint,
        tokenAmountRaw: "10000000",
        tokenDecimals: 6,
        solLamports: sol(2),
        feeLamports: sol(0.001),
        solPriceUsd: "100",
        priceUsd: sellPrice,
        dex: "raydium",
        source: "unit-test",
      }),
    );
    series[mint] = [
      { ts: buyTs - 100, priceUsd: "10", liquidityUsd: "1000000" },
      { ts: buyTs + 20, priceUsd: "10", liquidityUsd: "1000000" },
      { ts: sellTs, priceUsd: sellPrice, liquidityUsd: "1000000" },
      { ts: sellTs + 60, priceUsd: sellPrice, liquidityUsd: "1000000" },
    ];
  }
  return { tokens, events, prices: lookup(series), mints };
}

function simParams(overrides: Record<string, unknown> = {}) {
  return normalizeProfileParams({
    sizingMode: "fixed",
    orderSizeUsd: 1000,
    startingBalanceUsd: 10_000,
    failureRate: 0,
    stopLossPct: null,
    takeProfitPct: null,
    maxHoldingHours: null,
    evaluationHorizonHours: 24,
    ...overrides,
  });
}

function defaultNetwork(partial: Partial<NetworkSummary> = {}): NetworkSummary {
  return {
    relationshipCount: 0,
    directRelationshipCount: 0,
    inferredRelationshipCount: 0,
    distinctCounterparties: 0,
    fundingSourcesCount: 0,
    fundedWalletsCount: 0,
    totalSolReceivedFromTrackedSources: "0",
    clusterId: null,
    clusterSize: 0,
    sharedLaunchCount: 0,
    influenceScoreRaw: 0,
    notes: [],
    ...partial,
  };
}

function simulate(world: World, params = simParams(), now = NOW): SimulationResult {
  return simulateCopy({
    wallet: WALLET,
    events: world.events,
    tokens: world.tokens,
    prices: world.prices,
    profileId: "standard",
    profileName: "Standard follower",
    params,
    dataSource: "unit-test",
    now,
  });
}

function analyticsOf(world: World, now = NOW): AnalyticsSnapshot {
  return computeAnalytics({
    wallet: WALLET,
    events: world.events,
    tokens: world.tokens,
    prices: world.prices,
    dataSource: "unit-test",
    now,
  });
}

function inputFor(
  analytics: AnalyticsSnapshot,
  simulation: SimulationResult,
  delaySweep: DelaySweepPoint[],
  network: NetworkSummary = defaultNetwork(),
): ScoreComputationInput {
  return {
    analytics,
    simulation,
    delaySweep,
    network,
    executionProfileId: "standard",
    executionProfileName: "Standard follower",
    computedAt: analytics.computedAt,
  };
}

describe("score formula registry", () => {
  it("defines explicit weights summing to 1 for every score and versioned thresholds", () => {
    expect(SCORE_FORMULA.id).toBe(SCORE_FORMULA_ID);
    expect(SCORE_FORMULA_ID).toMatch(/^scores@\d+\.\d+\.\d+$/);
    for (const [name, weights] of Object.entries(SCORE_FORMULA.weights)) {
      const sum = Object.values(weights).reduce((a, b) => a + b, 0);
      expect(sum, `weights for ${name}`).toBeCloseTo(1, 10);
    }
    expect(SCORE_DISCLAIMER).toMatch(/not probabilities of profit/i);
    expect(SCORE_FORMULA.recommendationBands[0]!.min).toBe(85);
    expect(Object.keys(SCORE_LABELS).sort()).toEqual([...SCORE_NAMES].sort());
  });

  it("maps scores to recommendation bands at exact boundaries", () => {
    expect(recommendationBand(100).key).toBe("strong");
    expect(recommendationBand(85).key).toBe("strong");
    expect(recommendationBand(84.9).key).toBe("promising");
    expect(recommendationBand(70).key).toBe("promising");
    expect(recommendationBand(69.9).key).toBe("mixed");
    expect(recommendationBand(50).key).toBe("mixed");
    expect(recommendationBand(49.9).key).toBe("poor");
    expect(recommendationBand(30).key).toBe("poor");
    expect(recommendationBand(29.9).key).toBe("avoid");
    expect(recommendationBand(0).key).toBe("avoid");
  });
});

describe("wallet scoring engine", () => {
  let world: World;
  let analytics: AnalyticsSnapshot;
  let simulation: SimulationResult;
  let sweep: DelaySweepPoint[];

  beforeAll(() => {
    world = buildWorld(12);
    analytics = analyticsOf(world);
    simulation = simulate(world);
    sweep = runDelaySweep({
      wallet: WALLET,
      events: world.events,
      tokens: world.tokens,
      prices: world.prices,
      profileId: "standard",
      profileName: "Standard follower",
      params: simParams(),
      dataSource: "unit-test",
      now: NOW,
    });
  });

  it("builds a healthy profitable fixture (sanity check for the scoring inputs)", () => {
    expect(analytics.closedTrades).toHaveLength(12);
    expect(BigInt(analytics.metrics.realizedPnlMicro)).toBeGreaterThan(0n);
    expect(simulation.closedTrades).toBe(12);
    // "filled" counts every filled transaction (12 buys + 12 mirrored sells).
    expect(simulation.filled).toBe(24);
    expect(simulation.trades.filter((t) => t.side === "buy" && t.status === "filled")).toHaveLength(12);
    expect(simulation.trades.filter((t) => t.side === "sell" && t.status === "filled")).toHaveLength(12);
    expect(simulation.netPnlMicro).toBe(BigInt(simulation.netPnlMicro) > 0n ? simulation.netPnlMicro : "0");
    expect(simulation.roiPct).toBeGreaterThan(0);
    expect(sweep.map((p) => p.delaySec)).toEqual([0, 3, 5, 10, 30]);
  });

  it("produces every score in 0..100 with component breakdowns and explanations", () => {
    const bundle = computeScores(inputFor(analytics, simulation, sweep));
    expect(bundle.formulaVersion).toBe(SCORE_FORMULA_ID);
    expect(bundle.executionProfileId).toBe("standard");
    expect(bundle.executionProfileName).toBe("Standard follower");
    expect(bundle.computedAt).toBe(analytics.computedAt);
    expect(bundle.recommendation).toBe(recommendationBand(bundle.results.copyTrading.score).key);
    expect(bundle.recommendationLabel).toBe(recommendationBand(bundle.results.copyTrading.score).label);
    expect(["low", "medium", "high"]).toContain(bundle.confidence);
    expect(bundle.confidenceScore).toBeGreaterThanOrEqual(0);
    expect(Object.keys(bundle.results).sort()).toEqual([...SCORE_NAMES].sort());

    for (const name of SCORE_NAMES) {
      const r = bundle.results[name];
      expect(r.name).toBe(name);
      expect(r.formulaVersion).toBe(SCORE_FORMULA_ID);
      expect(Number.isFinite(r.score)).toBe(true);
      expect(r.score).toBeGreaterThanOrEqual(0);
      expect(r.score).toBeLessThanOrEqual(100);
      expect(r.band).toBeTruthy();
      expect(r.components.length).toBeGreaterThanOrEqual(4);
      expect(["low", "medium", "high"]).toContain(r.confidence);
      expect(Array.isArray(r.capsApplied)).toBe(true);
      expect(r.explanation.positives.length + r.explanation.negatives.length).toBeGreaterThan(0);
      expect(r.explanation.whatWouldChange.length).toBeGreaterThan(0);
      for (const c of r.components) {
        expect(c.label.length).toBeGreaterThan(0);
        expect(c.contribution).toBeCloseTo(c.normalized * c.weight, 1);
        expect(typeof c.evidence).toBe("string");
        expect(c.evidence!.length).toBeGreaterThan(0);
        expect(c.raw === null || c.raw === undefined || typeof c.raw === "string" || typeof c.raw === "number").toBe(true);
      }
    }

    // The copy score's seven components use the documented weights and raw score = weighted sum.
    const copy = bundle.results.copyTrading;
    expect(copy.components.map((c) => c.key)).toEqual(Object.keys(SCORE_FORMULA.weights.copyTrading));
    for (const c of copy.components) expect(c.weight).toBe(SCORE_FORMULA.weights.copyTrading[c.key]);
    const rawSum = copy.components.reduce((a, c) => a + c.normalized * c.weight, 0);
    expect(copy.rawScore!).toBeCloseTo(rawSum, 0);
    expect(copy.score).toBeLessThanOrEqual(Math.round(copy.rawScore!));
    expect(copy.rawScore!).toBeGreaterThan(60);
    expect(copy.explanation.positives.some((p) => /Positive follower net PnL/.test(p))).toBe(true);
    // With no caps applied to a clean fixture, score equals the rounded raw score.
    expect(copy.capsApplied).toEqual([]);
    expect(copy.score).toBe(Math.round(copy.rawScore!));
    expect(copy.explanation.negatives.some((n) => /Follower simulation/.test(n))).toBe(false);
  });

  it("is deterministic and keeps PnL factors out of recommendation inflation (caps on thin sample)", () => {
    const a = computeScores(inputFor(analytics, simulation, sweep));
    const b = computeScores(inputFor(analytics, simulation, sweep));
    expect(b.results).toEqual(a.results);
    expect(b.recommendation).toBe(a.recommendation);

    // Thin sample: 6 closed trades -> cap 70 (and insufficient-sample cap if < 5).
    const thin = buildWorld(6);
    const thinAnalytics = analyticsOf(thin);
    const thinSim = simulate(thin);
    const thinSweep = runDelaySweep({
      wallet: WALLET,
      events: thin.events,
      tokens: thin.tokens,
      prices: thin.prices,
      profileId: "standard",
      profileName: "Standard follower",
      params: simParams(),
      dataSource: "unit-test",
      now: NOW,
    });
    expect(thinAnalytics.metrics.closedTrades).toBe(6);
    const thinBundle = computeScores(inputFor(thinAnalytics, thinSim, thinSweep));
    const thinCopy = thinBundle.results.copyTrading;
    expect(thinCopy.capsApplied.some((c) => /thin sample/.test(c))).toBe(true);
    expect(thinCopy.score).toBeLessThanOrEqual(SCORE_FORMULA.copyScoreCaps.thinSample!);

    const tiny = buildWorld(2);
    const tinyAnalytics = analyticsOf(tiny);
    const tinyBundle = computeScores(
      inputFor(
        tinyAnalytics,
        simulate(tiny),
        [{ delaySec: 0, roiPct: 1, netPnlMicro: "0", filledBuys: 1, attemptedBuys: 1, missedBuys: 0 }],
      ),
    );
    const tinyCopy = tinyBundle.results.copyTrading;
    expect(tinyCopy.capsApplied.some((c) => /fewer than 5 closed trades/.test(c))).toBe(true);
    expect(tinyCopy.score).toBeLessThanOrEqual(SCORE_FORMULA.copyScoreCaps.insufficientSample!);
    expect(tinyCopy.confidence).toBe("low");

    // Trading skill applies sample/coverage shrinkage and reports the adjustment.
    const skill = tinyBundle.results.tradingSkill;
    expect(skill.adjustment).toMatch(/confidence adjustment/);
    expect(skill.score).toBeLessThanOrEqual(Math.ceil(skill.rawScore!));
  });

  it("caps the copy score when the follower simulation loses money", () => {
    const losing = simulate(world, simParams({ slippageBps: 2500 }));
    expect(BigInt(losing.netPnlMicro)).toBeLessThanOrEqual(0n);
    const bundle = computeScores(inputFor(analytics, losing, sweep));
    const copy = bundle.results.copyTrading;
    expect(copy.score).toBeLessThanOrEqual(SCORE_FORMULA.copyScoreCaps.unprofitableSimulation!);
    expect(copy.explanation.negatives.some((n) => /Follower simulation is weak or negative/.test(n))).toBe(true);
    // A cap only appears in `capsApplied` when it actually binds; a score already below the cap stays honest.
    if (copy.rawScore! > SCORE_FORMULA.copyScoreCaps.unprofitableSimulation!) {
      expect(copy.capsApplied.some((c) => /not positive/.test(c))).toBe(true);
    }
    // Other scores still reflect the wallet's own reconstructed performance.
    expect(bundle.results.tradingSkill.score).toBeGreaterThan(0);
  });

  it("caps the copy score at 15 when no follower buy is ever filled", () => {
    const empty = simulate(world, simParams(), NOW);
    const noFills: SimulationResult = {
      ...empty,
      trades: [],
      attempted: 0,
      filled: 0,
      partial: 0,
      failed: 0,
      rejected: 0,
      missed: 0,
      closedTrades: 0,
      winningTrades: 0,
      losingTrades: 0,
      winRate: null,
      profitFactor: null,
      profitFactorNote: "No closed trades.",
      netPnlMicro: "0",
      realizedPnlMicro: "0",
      unrealizedPnlMicro: "0",
      endingEquityMicro: empty.startingBalanceMicro,
      endingCashMicro: empty.startingBalanceMicro,
      roiPct: 0,
      openPositions: [],
      returnByToken: [],
      returnByPeriod: [],
      equityCurve: [],
    };
    const bundle = computeScores(
      inputFor(analytics, noFills, [{ delaySec: 0, roiPct: 0, netPnlMicro: "0", filledBuys: 0, attemptedBuys: 0, missedBuys: 0 }]),
    );
    const copy = bundle.results.copyTrading;
    expect(copy.capsApplied.some((c) => /no follower buy signal was filled/.test(c))).toBe(true);
    expect(copy.score).toBeLessThanOrEqual(SCORE_FORMULA.copyScoreCaps.noFills!);
    expect(copy.components.find((c) => c.key === "liquidityCapacity")!.normalized).toBe(0);
    expect(copy.components.find((c) => c.key === "delayResilience")!.normalized).toBe(0);
  });

  it("caps the copy score when 10s+ detection delays erase the follower edge", () => {
    const badSweep: DelaySweepPoint[] = [
      { delaySec: 0, roiPct: 12, netPnlMicro: "120000000", filledBuys: 12, attemptedBuys: 12, missedBuys: 0 },
      { delaySec: 3, roiPct: 4, netPnlMicro: "40000000", filledBuys: 12, attemptedBuys: 12, missedBuys: 0 },
      { delaySec: 5, roiPct: 1, netPnlMicro: "10000000", filledBuys: 12, attemptedBuys: 12, missedBuys: 0 },
      { delaySec: 10, roiPct: -2, netPnlMicro: "-20000000", filledBuys: 12, attemptedBuys: 12, missedBuys: 0 },
      { delaySec: 30, roiPct: -9, netPnlMicro: "-90000000", filledBuys: 12, attemptedBuys: 12, missedBuys: 0 },
    ];
    const bundle = computeScores(inputFor(analytics, simulation, badSweep));
    const copy = bundle.results.copyTrading;
    expect(copy.capsApplied.some((c) => /10s\+ detection delay/.test(c))).toBe(true);
    expect(copy.score).toBeLessThanOrEqual(SCORE_FORMULA.copyScoreCaps.delayDestroysEdge!);
    expect(copy.explanation.whatWouldChange.some((w) => /Faster detection\/execution/.test(w))).toBe(true);
    const delayComp = copy.components.find((c) => c.key === "delayResilience")!;
    // Positive at 3s and 5s, negative at 10s and 30s; base 12%: 2/4 positive + retention (0.33+0.08)/2 -> ~45.6.
    expect(delayComp.normalized).toBeLessThan(60);
    expect(delayComp.evidence).toMatch(/ROI by detection delay/);
  });

  it("caps the copy score for unknown cost basis, missing price context and unexitable positions", () => {
    // Unknown basis: add a priced transfer-in event to the fixture.
    const dropMint = syntheticAddress("score-mint", "drop");
    const dropTs = T0 + 11 * DAY + 20 * HOUR;
    const withTransfer = {
      ...world,
      events: [
        ...world.events,
        ev({
          blockTime: dropTs,
          type: "token_transfer_in",
          signature: "unrelated-transfer-in",
          mint: dropMint,
          tokenAmountRaw: "5000000",
          tokenDecimals: 6,
        }),
      ],
      tokens: new Map([...world.tokens, [dropMint, tokenInfo(dropMint, { symbol: "DROP", decimals: 6 })]]),
      prices: lookup({
        ...Object.fromEntries(
          world.mints.map((mint, idx) => {
            const buyTs = T0 + idx * DAY + 600;
            const sellTs = T0 + idx * DAY + 6 * HOUR;
            return [
              mint,
              [
                { ts: buyTs - 100, priceUsd: "10", liquidityUsd: "1000000" },
                { ts: buyTs + 20, priceUsd: "10", liquidityUsd: "1000000" },
                { ts: sellTs, priceUsd: "12", liquidityUsd: "1000000" },
                { ts: sellTs + 60, priceUsd: "12", liquidityUsd: "1000000" },
              ],
            ];
          }),
        ),
        [dropMint]: [
          { ts: dropTs - 100, priceUsd: "5", liquidityUsd: "1000000" },
          { ts: dropTs + 60, priceUsd: "5", liquidityUsd: "1000000" },
        ],
      }),
    };
    const unknownAnalytics = analyticsOf(withTransfer);
    expect(unknownAnalytics.metrics.hasUnknownBasis).toBe(true);
    const unknownSim = simulate(withTransfer, simParams(), T0 + 12 * DAY + 1000);
    const unknownBundle = computeScores(inputFor(unknownAnalytics, unknownSim, sweep));
    const unknownCopy = unknownBundle.results.copyTrading;
    expect(unknownCopy.capsApplied.some((c) => /unknown cost-basis/.test(c))).toBe(true);
    expect(unknownCopy.score).toBeLessThanOrEqual(SCORE_FORMULA.copyScoreCaps.unknownBasis!);
    expect(unknownBundle.results.riskManagement.components.find((c) => c.key === "unknownBasisHandling")!.normalized).toBe(40);

    // Unexitable position: add a collapse on one mint so the mirrored sell cannot exit.
    const collapseMint = world.mints[0]!;
    const series: Record<string, Array<{ ts: number; priceUsd: string; liquidityUsd: string }>> = {};
    for (const mint of world.mints) {
      const buyTs = T0 + world.mints.indexOf(mint) * DAY + 600;
      const sellTs = T0 + world.mints.indexOf(mint) * DAY + 6 * HOUR;
      series[mint] =
        mint === collapseMint
          ? [
              { ts: buyTs - 100, priceUsd: "10", liquidityUsd: "1000000" },
              { ts: buyTs + 20, priceUsd: "10", liquidityUsd: "1000000" },
              { ts: sellTs, priceUsd: "1", liquidityUsd: "2000" },
              { ts: sellTs + 60, priceUsd: "1", liquidityUsd: "2000" },
            ]
          : [
              { ts: buyTs - 100, priceUsd: "10", liquidityUsd: "1000000" },
              { ts: buyTs + 20, priceUsd: "10", liquidityUsd: "1000000" },
              { ts: sellTs, priceUsd: "12", liquidityUsd: "1000000" },
              { ts: sellTs + 60, priceUsd: "12", liquidityUsd: "1000000" },
            ];
    }
    const collapseWorld: World = { ...world, prices: lookup(series) };
    const collapseSim = simulate(collapseWorld, simParams());
    expect(collapseSim.unexitablePositions).toBeGreaterThanOrEqual(1);
    const collapseAnalytics = analyticsOf(collapseWorld);
    const collapseBundle = computeScores(inputFor(collapseAnalytics, collapseSim, sweep));
    const collapseCopy = collapseBundle.results.copyTrading;
    expect(collapseCopy.capsApplied.some((c) => /could not be exited/.test(c))).toBe(true);
    expect(collapseCopy.score).toBeLessThanOrEqual(SCORE_FORMULA.copyScoreCaps.unexitablePositions!);
  });

  it("produces a data-confidence score that reflects coverage, sample size and unknown-basis hygiene", () => {
    const healthy = computeScores(inputFor(analytics, simulation, sweep)).results.dataConfidence;
    expect(healthy.components.map((c) => c.key)).toEqual(Object.keys(SCORE_FORMULA.weights.dataConfidence));
    expect(healthy.score).toBeGreaterThan(60);

    // Sparse wallet: no events at all -> zero confidence, never a fabricated high score.
    const emptyAnalytics = computeAnalytics({ wallet: WALLET, events: [], tokens: new Map(), prices: lookup({}), dataSource: "unit-test", now: NOW });
    const emptySim = simulate({ tokens: new Map(), events: [], prices: lookup({}), mints: [] });
    const emptyBundle = computeScores(inputFor(emptyAnalytics, emptySim, sweep));
    expect(emptyBundle.results.dataConfidence.score).toBeLessThan(45);
    expect(emptyBundle.results.copyTrading.score).toBeLessThanOrEqual(SCORE_FORMULA.copyScoreCaps.insufficientSample!);
    expect(emptyBundle.confidence).toBe("low");
    expect(emptyBundle.results.tradingSkill.score).toBeLessThanOrEqual(10);
    expect(emptyBundle.results.tradingSkill.components.find((c) => c.key === "riskAdjustedReturn")!.raw).toBe("undefined");
  });

  it("never awards profit factor rewards when undefined, and bot score rises for mechanical same-size bursts", () => {
    const bundle = computeScores(inputFor(analytics, simulation, sweep));
    const skill = bundle.results.tradingSkill;
    // No losing trades -> PF null -> capped PF component at 80, not 100.
    expect(skill.components.find((c) => c.key === "riskAdjustedReturn")!.normalized).toBe(80);
    expect(skill.components.find((c) => c.key === "riskAdjustedReturn")!.evidence).toMatch(/capped score of 80/);

    const bot = bundle.results.botProbability;
    expect(bot.components.map((c) => c.key)).toEqual(Object.keys(SCORE_FORMULA.weights.botProbability));
    expect(bot.score).toBeGreaterThanOrEqual(0);
    expect(bot.score).toBeLessThanOrEqual(100);
    // Network influence falls back to explicit insufficient-data evidence with the default summary.
    const net = bundle.results.networkInfluence;
    expect(net.components).toHaveLength(Object.keys(SCORE_FORMULA.weights.networkInfluence).length);
    expect(net.explanation.negatives.length + net.explanation.positives.length).toBeGreaterThan(0);
  });

  it("keeps early-launch scoring conservative for wallets with no launches and rewards evidenced launches", () => {
    const bundle = computeScores(inputFor(analytics, simulation, sweep));
    const early = bundle.results.earlyLaunch;
    expect(early.components.map((c) => c.key)).toEqual(Object.keys(SCORE_FORMULA.weights.earlyLaunch));
    // Our fixture tokens launched one day before the first buy, so no launch entry is within the 60-minute window.
    expect(analytics.launches).toHaveLength(12);
    expect(analytics.launches.every((l) => !l.isQualifying)).toBe(true);
    expect(early.score).toBeLessThanOrEqual(40);
    expect(early.components.find((c) => c.key === "earlyEntryFrequency")!.normalized).toBe(0);
    expect(early.explanation.negatives.length).toBeGreaterThan(0);
  });
});
