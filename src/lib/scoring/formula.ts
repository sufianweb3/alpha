/**
 * Score formula registry. Every numeric score in the product is produced by a versioned formula
 * defined here. Historical snapshots keep the formula version they were computed with; changing
 * weights requires a new version id and re-validation on the golden wallet set.
 */
export const SCORE_FORMULA_ID = "scores@1.0.0";
export const EARLY_LAUNCH_WINDOW_MINUTES = 60;
/** Backwards-compatible alias used by the graph builder. */
export const EARLY_WINDOW_MINUTES = EARLY_LAUNCH_WINDOW_MINUTES;

export interface ScoreFormulaConfig {
  id: string;
  weights: {
    tradingSkill: Record<string, number>;
    riskManagement: Record<string, number>;
    executionQuality: Record<string, number>;
    dataConfidence: Record<string, number>;
    botProbability: Record<string, number>;
    earlyLaunch: Record<string, number>;
    networkInfluence: Record<string, number>;
    copyTrading: Record<string, number>;
  };
  copyScoreCaps: Record<string, number>;
  shrinkage: { skillK: number; copySampleK: number; earlyLaunchK: number; botK: number };
  thresholds: {
    minClosedTradesForLeaderboard: number;
    minClosedTradesForCopy: number;
    minQualifyingLaunchesForInsider: number;
    highQualityTraderCopyScore: number;
    insiderCandidateScore: number;
  };
  recommendationBands: Array<{ min: number; key: string; label: string }>;
}

export const SCORE_FORMULA: ScoreFormulaConfig = {
  id: SCORE_FORMULA_ID,
  weights: {
    tradingSkill: {
      riskAdjustedReturn: 0.3,
      winRate: 0.15,
      consistency: 0.2,
      drawdownContainment: 0.15,
      concentration: 0.1,
      sampleSize: 0.1,
    },
    riskManagement: {
      drawdown: 0.35,
      payoff: 0.25,
      tailRisk: 0.2,
      unknownBasisHandling: 0.1,
      feeDrag: 0.1,
    },
    executionQuality: {
      mfeCapture: 0.4,
      downsideControl: 0.2,
      feeEfficiency: 0.2,
      sizingConsistency: 0.2,
    },
    dataConfidence: {
      signatureCoverage: 0.25,
      classificationRate: 0.2,
      priceCoverage: 0.2,
      unknownBasis: 0.15,
      sampleSize: 0.2,
    },
    botProbability: {
      cadenceRegularity: 0.3,
      burstTrading: 0.2,
      shortHolding: 0.2,
      identicalSizes: 0.15,
      roundTheClock: 0.15,
    },
    earlyLaunch: {
      earlyEntryFrequency: 0.3,
      successfulLaunches: 0.25,
      recurrence: 0.2,
      timingConsistency: 0.1,
      exitDiscipline: 0.15,
    },
    networkInfluence: {
      fundingReach: 0.25,
      inboundFunding: 0.15,
      counterpartyBreadth: 0.2,
      coLaunchRecurrence: 0.25,
      evidenceQuality: 0.15,
    },
    copyTrading: {
      followerNetPerformance: 0.25,
      delayResilience: 0.15,
      liquidityCapacity: 0.15,
      drawdownDownside: 0.15,
      consistencyWindows: 0.1,
      strategyTransparency: 0.1,
      sampleAndConfidence: 0.1,
    },
  },
  copyScoreCaps: {
    insufficientSample: 35,
    thinSample: 70,
    lowCoverage: 40,
    mediumCoverage: 60,
    partialHistory: 55,
    unpricedOpen: 60,
    singleWinnerDependence: 55,
    singleTokenConcentration: 55,
    volumeConcentration: 60,
    unknownBasis: 70,
    missingPriceContext: 55,
    unprofitableSimulation: 35,
    walletNegativePnl: 65,
    noFills: 15,
    delayDestroysEdge: 45,
    shortHolding: 40,
    automatedBehaviour: 45,
    poorFillRate: 50,
    veryPoorFillRate: 35,
    unexitablePositions: 60,
    fewSimulatedCloses: 50,
    simulatedProfitConcentrated: 60,
  },
  shrinkage: { skillK: 10, copySampleK: 8, earlyLaunchK: 2, botK: 3 },
  thresholds: {
    minClosedTradesForLeaderboard: 5,
    minClosedTradesForCopy: 5,
    minQualifyingLaunchesForInsider: 2,
    highQualityTraderCopyScore: 70,
    insiderCandidateScore: 70,
  },
  recommendationBands: [
    { min: 85, key: "strong", label: "Strong historical copyability — still risky; not a guarantee." },
    { min: 70, key: "promising", label: "Promising — validate with paper trading." },
    { min: 50, key: "mixed", label: "Mixed / selective — only under specific conditions." },
    { min: 30, key: "poor", label: "Poor copyability under current assumptions." },
    { min: 0, key: "avoid", label: "Avoid copying under current assumptions." },
  ],
};

export const SCORE_DISCLAIMER =
  "Scores are analytical estimates on a 0–100 scale, not probabilities of profit and not financial advice.";
