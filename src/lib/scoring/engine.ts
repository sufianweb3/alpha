import type {
  AnalyticsSnapshot,
  NetworkSummary,
  ScoreComponent,
  ScoreExplanation,
  ScoreName,
  ScoreResult,
  SimulationResult,
  SimulationTrade,
} from "@/lib/domain/types";
import type { DelaySweepPoint } from "@/lib/simulation/engine";
import { clamp, mean, median, shrinkFactor, smoothstep, stdev } from "@/lib/math/stats";
import { SCORE_FORMULA, SCORE_FORMULA_ID, SCORE_DISCLAIMER, EARLY_LAUNCH_WINDOW_MINUTES, type ScoreFormulaConfig } from "./formula";

export interface ScoreComputationInput {
  analytics: AnalyticsSnapshot;
  simulation: SimulationResult;
  delaySweep: DelaySweepPoint[];
  network: NetworkSummary;
  executionProfileId: string;
  executionProfileName: string;
  computedAt: number;
}

export interface ScoreBundle {
  formulaVersion: string;
  executionProfileId: string;
  executionProfileName: string;
  results: Record<ScoreName, ScoreResult>;
  recommendation: string;
  recommendationLabel: string;
  confidence: "low" | "medium" | "high";
  confidenceScore: number;
  computedAt: number;
}

const r1 = (v: number): number => Math.round((Number.isFinite(v) ? v : 0) * 10) / 10;
const r0 = (v: number): number => Math.round(Number.isFinite(v) ? v : 0);
const pct = (v: number): number => clamp(v * 100, 0, 100);

function comp(key: string, label: string, normalized: number, weight: number, raw: string | number | null, evidence: string): ScoreComponent {
  const n = clamp(normalized, 0, 100);
  return { key, label, normalized: r1(n), weight, contribution: r1(n * weight), raw, evidence };
}

function usdText(micro: string | null | undefined): string {
  if (!micro) return "N/A";
  const n = Number(micro) / 1e6;
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  return `${sign}$${abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function pctText(v: number | null | undefined, dp = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "N/A";
  return `${(v * 100).toFixed(dp)}%`;
}

function durationText(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return "N/A";
  if (sec < 60) return `${Math.round(sec)}s`;
  if (sec < 3600) return `${(sec / 60).toFixed(1)}m`;
  if (sec < 86_400) return `${(sec / 3600).toFixed(1)}h`;
  return `${(sec / 86_400).toFixed(1)}d`;
}

function buildExplanation(
  components: ScoreComponent[],
  caps: string[],
  extras: { positives?: string[]; negatives?: string[]; whatWouldChange?: string[] } = {},
  thresholds: { positiveMin?: number; negativeMax?: number } = {},
): ScoreExplanation {
  const positiveMin = thresholds.positiveMin ?? 70;
  const negativeMax = thresholds.negativeMax ?? 40;
  const positives: string[] = [...(extras.positives ?? [])];
  const negatives: string[] = [...(extras.negatives ?? [])];
  for (const c of [...components].sort((a, b) => b.contribution - a.contribution)) {
    if (positives.length >= 5) break;
    if (c.normalized >= positiveMin) positives.push(`${c.label}: ${c.evidence}`);
  }
  for (const c of [...components].sort((a, b) => a.contribution - b.contribution)) {
    if (negatives.length >= 5) break;
    if (c.normalized <= negativeMax) negatives.push(`${c.label}: ${c.evidence}`);
  }
  for (const cap of caps) if (negatives.length < 6) negatives.push(`Cap applied — ${cap}`);
  return {
    positives: positives.length > 0 ? positives : ["No component reached the positive threshold in this sample."],
    negatives: negatives.length > 0 ? negatives : ["No material negative factors detected in this sample; absence of negatives is not evidence of safety."],
    whatWouldChange: extras.whatWouldChange ?? ["Recalculate after more trading history and broader data coverage."],
  };
}

function bandScore(score: number, thresholds: Array<[number, string]>, fallback: string): string {
  for (const [min, label] of thresholds) if (score >= min) return label;
  return fallback;
}

// ---------------------------------------------------------------------------
// Component helpers
// ---------------------------------------------------------------------------
function consistencyQuartiles(trades: AnalyticsSnapshot["closedTrades"]): { score: number; text: string } {
  const n = trades.length;
  if (n === 0) return { score: 0, text: "No closed trades." };
  if (n < 4) return { score: 50, text: `Sample too small for window consistency (${n} closed trades).` };
  const groups = Math.min(4, n);
  const size = Math.floor(n / groups);
  let positive = 0;
  const parts: string[] = [];
  for (let g = 0; g < groups; g++) {
    const start = g * size;
    const end = g === groups - 1 ? n : start + size;
    let sum = 0n;
    for (let i = start; i < end; i++) sum += BigInt(trades[i]!.pnlMicro);
    if (sum > 0n) positive += 1;
    parts.push(`${sum > 0n ? "+" : ""}${usdText(sum.toString())}`);
  }
  return { score: (positive / groups) * 100, text: `${positive}/${groups} chronological windows profitable (${parts.join(", ")}).` };
}

function confidenceFactor(n: number, k: number, coverage: number): number {
  return (0.5 + 0.5 * shrinkFactor(n, k)) * (0.7 + 0.3 * clamp(coverage, 0, 1));
}

function qualityFactor(coverage: number): number {
  return 0.6 + 0.4 * clamp(coverage, 0, 1);
}

function simSellRows(sim: SimulationResult): SimulationTrade[] {
  return sim.trades.filter((t) => t.side === "sell" && (t.status === "filled" || t.status === "partial") && t.realizedPnlMicro !== null);
}

// ---------------------------------------------------------------------------
// Data confidence
// ---------------------------------------------------------------------------
function computeDataConfidence(analytics: AnalyticsSnapshot): ScoreResult {
  const c = analytics.coverage;
  const m = analytics.metrics;
  const w = SCORE_FORMULA.weights.dataConfidence;
  const unknownScore = m.hasUnknownBasis ? 35 : 100;
  const components = [
    comp("signatureCoverage", "Signature coverage", pct(c.signatureCoverage), w.signatureCoverage!, Math.round(c.signatureCoverage * 100) + "%", `${c.signaturesInspected} signatures inspected; ${Math.round(c.signatureCoverage * 100)}% provider completeness.`),
    comp("classificationRate", "Event classification", pct(c.classificationRate), w.classificationRate!, Math.round(c.classificationRate * 100) + "%", `${Math.round(c.classificationRate * 100)}% of stored events classified into a known type.`),
    comp("priceCoverage", "Price coverage", pct(Math.min(c.priceCoverageAtTrades, c.priceHistoryCoverage)), w.priceCoverage!, Math.round(Math.min(c.priceCoverageAtTrades, c.priceHistoryCoverage) * 100) + "%", `${Math.round(c.priceCoverageAtTrades * 100)}% of trades priced; ${Math.round(c.priceHistoryCoverage * 100)}% of held token-days priced.`),
    comp("unknownBasis", "Unknown cost-basis handling", unknownScore, w.unknownBasis!, m.unknownBasisEvents, m.hasUnknownBasis ? `${m.unknownBasisEvents} unknown-basis event(s); affected proceeds are excluded from verified PnL.` : "No unknown-basis inventory detected."),
    comp("sampleSize", "Sample size", shrinkFactor(m.closedTrades, 5) * 100, w.sampleSize!, m.closedTrades, `${m.closedTrades} closed trade(s) available for performance statistics.`),
  ];
  const caps: string[] = [];
  let score = r0(components.reduce((a, x) => a + x.contribution, 0) * (0.7 + 0.3 * clamp(c.coveragePct / 100, 0, 1)));
  if (c.signatureCoverage < 0.7) {
    if (score > 55) {
      score = 55;
      caps.push(`provider signature coverage below 70% (${Math.round(c.signatureCoverage * 100)}%) — data-confidence score capped at 55`);
    } else {
      caps.push(`provider signature coverage below 70% (${Math.round(c.signatureCoverage * 100)}%)`);
    }
  }
  if (c.providerTruncated && !caps.some((x) => x.includes("truncated"))) caps.push("provider history truncated / incomplete ranges");
  const band = bandScore(score, [[80, "High confidence"], [55, "Medium confidence"]], "Low confidence");
  const confidence: ScoreResult["confidence"] = score >= 80 ? "high" : score >= 55 ? "medium" : "low";
  return {
    name: "dataConfidence",
    score,
    band,
    components,
    capsApplied: caps,
    confidence,
    formulaVersion: SCORE_FORMULA_ID,
    explanation: buildExplanation(components, [], {
      whatWouldChange: [
        "Complete provider coverage (remove truncation / missing ranges) to raise signature coverage.",
        "A longer priced history and more closed trades improve price coverage and sample size.",
        "Tokens entering via transfer or airdrop lower this score because their cost basis is unknown.",
      ],
    }),
  };
}

// ---------------------------------------------------------------------------
// Bot probability / automation (heuristic)
// ---------------------------------------------------------------------------
function computeBotProbability(analytics: AnalyticsSnapshot): ScoreResult {
  const b = analytics.behavior;
  const n = analytics.metrics.tradeCount;
  const w = SCORE_FORMULA.weights.botProbability;
  const cadence = b.interTradeCv === null ? 0 : (1 - smoothstep(b.interTradeCv, 0.25, 1.1)) * 100;
  const identical = b.tradeSizeCv === null || n < 6 ? 0 : (1 - smoothstep(b.tradeSizeCv, 0.03, 0.4)) * 100;
  const roundClock = clamp(b.distinctActiveHours / 12, 0, 1) * 100;
  const components = [
    comp("cadenceRegularity", "Cadence regularity", cadence, w.cadenceRegularity!, b.interTradeCv === null ? "N/A" : b.interTradeCv.toFixed(2), b.interTradeCv === null ? "Not enough trade intervals to assess cadence." : `Inter-trade interval CV ${b.interTradeCv.toFixed(2)} (lower = more regular).`),
    comp("burstTrading", "Burst trading", pct(b.burstRatio), w.burstTrading!, Math.round(b.burstRatio * 100) + "%", `${Math.round(b.burstRatio * 100)}% of trade gaps are under 60 seconds.`),
    comp("shortHolding", "Ultra-short holding", pct(b.tradesUnder60sShare), w.shortHolding!, Math.round(b.tradesUnder60sShare * 100) + "%", `${Math.round(b.tradesUnder60sShare * 100)}% of closed trades were held under 60 seconds.`),
    comp("identicalSizes", "Identical trade sizes", identical, w.identicalSizes!, b.tradeSizeCv === null ? "N/A" : b.tradeSizeCv.toFixed(2), b.tradeSizeCv === null ? "Insufficient trades to assess sizing consistency." : `Trade-size CV ${b.tradeSizeCv.toFixed(2)} across ${n} swaps.`),
    comp("roundTheClock", "Around-the-clock activity", roundClock, w.roundTheClock!, b.distinctActiveHours, `Active in ${b.distinctActiveHours} distinct UTC hours.`),
  ];
  const raw = components.reduce((a, x) => a + x.contribution, 0);
  const factor = shrinkFactor(n, SCORE_FORMULA.shrinkage.botK);
  const score = r0(raw * factor);
  const band = bandScore(score, [[70, "Likely automated (heuristic)"], [40, "Possibly automated (heuristic)"]], "Consistent with manual trading");
  return {
    name: "botProbability",
    score,
    band,
    components,
    capsApplied: [],
    confidence: n >= 20 ? "medium" : "low",
    formulaVersion: SCORE_FORMULA_ID,
    rawScore: r1(raw),
    adjustment: `× ${factor.toFixed(2)} sample-size shrinkage (n=${n}, k=${SCORE_FORMULA.shrinkage.botK})`,
    explanation: buildExplanation(components, [], {
      negatives: ["This is a heuristic based on timing and sizing patterns; it is not proof of automation or misconduct."],
      whatWouldChange: ["More trade history makes cadence and sizing patterns measurable; manual traders can still trade frequently or in round sizes."],
    }, { positiveMin: 65, negativeMax: 30 }),
  };
}

// ---------------------------------------------------------------------------
// Trading skill
// ---------------------------------------------------------------------------
function computeTradingSkill(analytics: AnalyticsSnapshot, confFactor: number, coverage: number): ScoreResult {
  const m = analytics.metrics;
  const w = SCORE_FORMULA.weights.tradingSkill;
  const n = m.closedTrades;
  let pfScore = 0;
  let pfEvidence = "No closed trades; profit factor undefined.";
  if (m.profitFactor !== null) {
    pfScore = smoothstep(m.profitFactor, 0.7, 2.8) * 100;
    pfEvidence = `Profit factor ${m.profitFactor.toFixed(2)} across ${n} closed trades (after fees).`;
  } else if (m.winningTrades > 0 && m.losingTrades === 0) {
    pfScore = 80;
    pfEvidence = "No losing closed trades; profit factor is undefined, so a capped score of 80 is used.";
  } else if (n > 0) {
    pfScore = 0;
    pfEvidence = "No profitable closed trades.";
  }
  const shrunkWin = n > 0 ? (m.winningTrades + 2) / (n + 4) : 0;
  const winScore = n > 0 ? smoothstep(shrunkWin, 0.3, 0.65) * 100 : 0;
  const consistency = consistencyQuartiles(analytics.closedTrades);
  const dd = m.maxDrawdownPct;
  const ddScore = dd === null ? 50 : (1 - smoothstep(dd, 0.08, 0.5)) * 100;
  const top = m.concentration.topTokenProfitShare;
  const concScore = top === null ? 50 : (1 - smoothstep(top, 0.4, 0.95)) * 100;
  const sampleScore = shrinkFactor(n, 10) * 100;
  const components = [
    comp("riskAdjustedReturn", "Risk-adjusted return (profit factor)", pfScore, w.riskAdjustedReturn!, m.profitFactor === null ? "undefined" : m.profitFactor.toFixed(2), pfEvidence),
    comp("winRate", "Win rate (sample-shrunk)", winScore, w.winRate!, n > 0 ? `${m.winningTrades}/${n}` : "N/A", n > 0 ? `Raw win rate ${pctText(m.winRate)}; shrunk toward 50% as (wins+2)/(n+4) = ${pctText(shrunkWin)}.` : "No closed trades."),
    comp("consistency", "Consistency across time", consistency.score, w.consistency!, null, consistency.text),
    comp("drawdownContainment", "Drawdown containment", ddScore, w.drawdownContainment!, dd === null ? "N/A" : dd.toFixed(3), dd === null ? "No drawdown measurable on the realized equity curve." : `Max realized drawdown ${pctText(dd)} of peak realized equity.`),
    comp("concentration", "Profit diversification", concScore, w.concentration!, top === null ? "N/A" : top.toFixed(2), top === null ? "No profitable tokens yet." : `Largest token contributes ${pctText(top)} of gross profit (token HHI ${m.concentration.tokenHhi.toFixed(2)}).`),
    comp("sampleSize", "Sample size", sampleScore, w.sampleSize!, n, `${n} closed trades (shrinkage k=10).`),
  ];
  const raw = components.reduce((a, x) => a + x.contribution, 0);
  const score = r0(raw * confFactor);
  const caps: string[] = [];
  if (n < 5) caps.push(`fewer than 5 closed trades (confidence adjustment applied)`);
  if (m.concentration.topTokenProfitShare !== null && m.concentration.topTokenProfitShare > 0.85 && n >= 3) caps.push("profit concentrated in one token (reflected in diversification component)");
  const band = bandScore(score, [[80, "Very strong"], [65, "Strong"], [45, "Average"], [25, "Weak"]], "Poor");
  const change: string[] = [];
  if (n < 10) change.push("More closed positions would reduce sample-size shrinkage.");
  if (dd !== null && dd > 0.25) change.push("Lower drawdowns through risk limits or smaller position sizes.");
  if (top !== null && top > 0.6) change.push("Profits spread across more independent tokens rather than one winner.");
  if (coverage < 0.9) change.push("More complete historical coverage.");
  return {
    name: "tradingSkill",
    score,
    band,
    components,
    capsApplied: caps,
    confidence: scoreBandConfidence(analytics, confFactor),
    formulaVersion: SCORE_FORMULA_ID,
    rawScore: r1(raw),
    adjustment: `× ${confFactor.toFixed(2)} confidence adjustment (sample size n=${n}, coverage ${Math.round(coverage * 100)}%)`,
    explanation: buildExplanation(components, caps, { whatWouldChange: change.length > 0 ? change : ["Sustained out-of-sample results."] }),
  };
}

function scoreBandConfidence(analytics: AnalyticsSnapshot, _factor: number): ScoreResult["confidence"] {
  const c = analytics.coverage.coveragePct;
  const n = analytics.metrics.closedTrades;
  if (c >= 80 && n >= 15) return "high";
  if (c >= 55 && n >= 5) return "medium";
  return "low";
}

// ---------------------------------------------------------------------------
// Risk management
// ---------------------------------------------------------------------------
function computeRiskManagement(analytics: AnalyticsSnapshot, coverage: number): ScoreResult {
  const m = analytics.metrics;
  const w = SCORE_FORMULA.weights.riskManagement;
  const dd = m.maxDrawdownPct;
  const ddScore = dd === null ? 40 : (1 - smoothstep(dd, 0.08, 0.45)) * 100;
  const payoff = m.payoffRatio;
  const payoffScore = payoff === null ? (m.losingTrades === 0 && m.winningTrades > 0 ? 70 : 35) : smoothstep(payoff, 0.3, 2.5) * 100;
  const capDeployed = BigInt(m.capitalDeployedMicro || "0");
  const worstLoss = analytics.closedTrades.reduce((min, t) => (BigInt(t.pnlMicro) < min ? BigInt(t.pnlMicro) : min), 0n);
  const tailRatio = capDeployed > 0n ? Number(-worstLoss) / Number(capDeployed) : 0;
  const tailScore = worstLoss < 0n ? (1 - smoothstep(tailRatio, 0.03, 0.3)) * 100 : 80;
  const oversold = analytics.positions.some((p) => p.flags.includes("oversold_unknown_basis"));
  const unknownScore = oversold ? 15 : m.hasUnknownBasis ? 40 : 100;
  const volume = BigInt(m.totalVolumeMicro || "0");
  const feeShare = volume > 0n ? Number(BigInt(m.feesMicro || "0")) / Number(volume) : 0;
  const feeScore = (1 - smoothstep(feeShare, 0.004, 0.05)) * 100;
  const components = [
    comp("drawdown", "Drawdown control", ddScore, w.drawdown!, dd === null ? "N/A" : dd.toFixed(3), dd === null ? "No measurable realized drawdown." : `Max realized drawdown ${pctText(dd)} of peak equity.`),
    comp("payoff", "Win/loss payoff", payoffScore, w.payoff!, payoff === null ? "N/A" : payoff.toFixed(2), payoff === null ? (m.losingTrades === 0 ? "No losing trades to compare against winners." : "No winning trades.") : `Average win is ${payoff.toFixed(2)}× average loss.`),
    comp("tailRisk", "Tail-loss containment", tailScore, w.tailRisk!, tailRatio.toFixed(3), worstLoss < 0n ? `Worst single trade lost ${usdText(worstLoss.toString())}, ${pctText(tailRatio)} of total deployed capital.` : "No losing closed trades."),
    comp("unknownBasisHandling", "Cost-basis integrity", unknownScore, w.unknownBasisHandling!, m.unknownBasisEvents, oversold ? "Sells exceeded tracked inventory; unknown-basis quantity exists." : m.hasUnknownBasis ? "Some inventory entered via transfer/airdrop (unknown basis)." : "All traded inventory has known cost basis."),
    comp("feeDrag", "Fee drag", feeScore, w.feeDrag!, (feeShare * 100).toFixed(3) + "%", `Trading fees are ${pctText(feeShare, 2)} of total swap volume.`),
  ];
  const raw = components.reduce((a, x) => a + x.contribution, 0);
  const factor = qualityFactor(coverage);
  const score = r0(raw * factor);
  const band = bandScore(score, [[75, "Strong"], [55, "Adequate"], [35, "Weak"]], "Poor");
  const change: string[] = [];
  if (dd !== null && dd > 0.2) change.push("Smaller position sizes or stop rules to cap drawdowns.");
  if (unknownScore < 100) change.push("Trades with verifiable cost basis instead of transfer-in inventory.");
  return {
    name: "riskManagement",
    score,
    band,
    components,
    capsApplied: [],
    confidence: scoreBandConfidence(analytics, factor),
    formulaVersion: SCORE_FORMULA_ID,
    rawScore: r1(raw),
    adjustment: `× ${factor.toFixed(2)} data-quality factor (coverage ${Math.round(coverage * 100)}%)`,
    explanation: buildExplanation(components, [], { whatWouldChange: change.length > 0 ? change : ["Sustained risk discipline across market regimes."] }),
  };
}

// ---------------------------------------------------------------------------
// Execution quality
// ---------------------------------------------------------------------------
function computeExecutionQuality(analytics: AnalyticsSnapshot, coverage: number): ScoreResult {
  const m = analytics.metrics;
  const b = analytics.behavior;
  const w = SCORE_FORMULA.weights.executionQuality;
  const capture = m.avgCaptureRatio;
  const captureScore = capture === null ? 50 : smoothstep(capture, 0.15, 0.85) * 100;
  const losers = analytics.closedTrades.filter((t) => !t.isWin);
  const gaveBack = losers.filter((t) => t.mfePct !== null && t.mfePct > 0.05).length;
  const downsScore = losers.length === 0 ? 65 : (1 - gaveBack / losers.length) * 100;
  const volume = BigInt(m.totalVolumeMicro || "0");
  const feeShare = volume > 0n ? Number(BigInt(m.feesMicro || "0")) / Number(volume) : 0;
  const feeScore = (1 - smoothstep(feeShare, 0.002, 0.03)) * 100;
  const cv = b.tradeSizeCv;
  const sizeScore = cv === null ? 50 : (1 - smoothstep(cv, 0.25, 1.2)) * 100;
  const components = [
    comp("mfeCapture", "Gain capture vs. maximum favorable move", captureScore, w.mfeCapture!, capture === null ? "N/A" : capture.toFixed(2), capture === null ? "No trades with price history between entry and exit." : `Winners realized ${pctText(capture)} of the peak favorable move measured over their holding window.`),
    comp("downsideControl", "Giving back gains on losers", downsScore, w.downsideControl!, `${gaveBack}/${losers.length}`, losers.length === 0 ? "No losing closed trades." : `${gaveBack} of ${losers.length} losing trades were up more than 5% at some point while held.`),
    comp("feeEfficiency", "Fee efficiency", feeScore, w.feeEfficiency!, (feeShare * 100).toFixed(3) + "%", `Fees are ${pctText(feeShare, 2)} of swap volume; ${usdText(m.feesMicro)} paid in total.`),
    comp("sizingConsistency", "Sizing discipline", sizeScore, w.sizingConsistency!, cv === null ? "N/A" : cv.toFixed(2), cv === null ? "Insufficient trades for sizing consistency." : `Trade-size coefficient of variation ${cv.toFixed(2)}.`),
  ];
  const raw = components.reduce((a, x) => a + x.contribution, 0);
  const factor = qualityFactor(coverage);
  const score = r0(raw * factor);
  const band = bandScore(score, [[75, "Strong"], [55, "Adequate"], [35, "Weak"]], "Poor");
  return {
    name: "executionQuality",
    score,
    band,
    components,
    capsApplied: [],
    confidence: scoreBandConfidence(analytics, factor),
    formulaVersion: SCORE_FORMULA_ID,
    rawScore: r1(raw),
    adjustment: `× ${factor.toFixed(2)} data-quality factor (coverage ${Math.round(coverage * 100)}%)`,
    explanation: buildExplanation(components, [], {
      whatWouldChange: ["Systematic exits closer to local peaks and avoiding round-tripping winners into losers."],
    }),
  };
}

// ---------------------------------------------------------------------------
// Early-launch pattern
// ---------------------------------------------------------------------------
function computeEarlyLaunch(analytics: AnalyticsSnapshot, coverage: number): ScoreResult {
  const launches = analytics.launches;
  const qualifying = launches.filter((l) => l.isQualifying);
  const n = qualifying.length;
  const w = SCORE_FORMULA.weights.earlyLaunch;
  const freq = launches.length > 0 ? (n / launches.length) * 100 : 0;
  const success = qualifying.filter((l) => l.outcome === "up_big" || l.outcome === "up").length;
  const successScore = n > 0 ? (success / n) * 100 : 0;
  const recurrence = smoothstep(n, 1, 4) * 100;
  let timingScore = 50;
  let timingText = "Fewer than two qualifying launches; timing consistency not measurable.";
  if (n >= 2) {
    const mins = qualifying.map((l) => Math.max(0, l.minutesAfterPool));
    const meanMin = mean(mins);
    const cv = meanMin > 0 ? stdev(mins) / meanMin : 0;
    timingScore = (1 - clamp(cv, 0, 1)) * 100;
    timingText = `Median ${median(mins).toFixed(1)} min after pool readiness across ${n} launches (CV ${cv.toFixed(2)}).`;
  }
  const held = qualifying.filter((l) => l.outcome !== "down" && l.outcome !== "rug").length;
  const exitScore = n > 0 ? (held / n) * 100 : 0;
  const components = [
    comp("earlyEntryFrequency", "Early-entry frequency", freq, w.earlyEntryFrequency!, `${n}/${launches.length}`, `${n} of ${launches.length} first buys happened within ${EARLY_LAUNCH_WINDOW_MINUTES} minutes of pool readiness.`),
    comp("successfulLaunches", "Follow-through of early buys", successScore, w.successfulLaunches!, `${success}/${n}`, n > 0 ? `${success} of ${n} qualifying launches were up ≥15% at the 7-day mark with a peak of at least 1.5× entry.` : "No qualifying launches."),
    comp("recurrence", "Recurrence across independent launches", recurrence, w.recurrence!, n, `${n} qualifying launch(es); recurrence is credited from 2+ independent launches.`),
    comp("timingConsistency", "Timing consistency", timingScore, w.timingConsistency!, n >= 2 ? median(qualifying.map((l) => l.minutesAfterPool)).toFixed(1) + " min" : "N/A", timingText),
    comp("exitDiscipline", "Outcome retention", exitScore, w.exitDiscipline!, `${held}/${n}`, n > 0 ? `${held} of ${n} qualifying launches did not end down or rugged within 7 days.` : "No qualifying launches."),
  ];
  const raw = components.reduce((a, x) => a + x.contribution, 0);
  const factor = shrinkFactor(n, SCORE_FORMULA.shrinkage.earlyLaunchK) * (0.7 + 0.3 * clamp(coverage, 0, 1));
  let score = r0(raw * factor);
  const caps: string[] = [];
  if (n < 2) {
    if (score > 35) {
      score = 35;
      caps.push("fewer than 2 qualifying launches — score capped at 35");
    } else {
      caps.push("fewer than 2 qualifying launches — insufficient evidence");
    }
  }
  const band = bandScore(score, [[70, "Strong early-launch pattern"], [50, "Moderate early-launch pattern"], [30, "Weak early-launch pattern"]], "Insufficient early-launch evidence");
  const positives: string[] = [];
  const negatives: string[] = [
    "Behavioural pattern only: entering early is not proof of non-public information, common ownership, or future performance.",
  ];
  if (n >= 2 && successScore >= 60) positives.push(`Repeat early entries with positive follow-through (${success}/${n} qualifying launches).`);
  if (launches.length > 0 && n === 0) negatives.push("First buys occurred outside the early window relative to pool readiness.");
  return {
    name: "earlyLaunch",
    score,
    band,
    components,
    capsApplied: caps,
    confidence: n >= 3 && coverage >= 0.8 ? "medium" : "low",
    formulaVersion: SCORE_FORMULA_ID,
    rawScore: r1(raw),
    adjustment: `× ${factor.toFixed(2)} recurrence & coverage adjustment (n=${n}, k=${SCORE_FORMULA.shrinkage.earlyLaunchK})`,
    explanation: buildExplanation(
      components,
      caps,
      {
        positives,
        negatives,
        whatWouldChange: [
          "More qualifying launches with independent pool starts and observed exits.",
          "Earlier first entries relative to pool readiness, repeated across launches.",
        ],
      },
      { positiveMin: 65, negativeMax: 35 },
    ),
  };
}

// ---------------------------------------------------------------------------
// Network influence
// ---------------------------------------------------------------------------
function computeNetworkInfluence(analytics: AnalyticsSnapshot, network: NetworkSummary): ScoreResult {
  const w = SCORE_FORMULA.weights.networkInfluence;
  const c = analytics.coverage.coveragePct / 100;
  const components = [
    comp("fundingReach", "Wallets funded", smoothstep(network.fundedWalletsCount, 0, 3) * 100, w.fundingReach!, network.fundedWalletsCount, `${network.fundedWalletsCount} indexed wallet(s) received SOL directly from this wallet.`),
    comp("inboundFunding", "Inbound funding sources", smoothstep(network.fundingSourcesCount, 0, 3) * 100, w.inboundFunding!, network.fundingSourcesCount, `${network.fundingSourcesCount} indexed wallet(s) funded this wallet with SOL.`),
    comp("counterpartyBreadth", "Distinct counterparties", smoothstep(network.distinctCounterparties, 1, 8) * 100, w.counterpartyBreadth!, network.distinctCounterparties, `${network.distinctCounterparties} distinct counterparties across direct and inferred relationships.`),
    comp("coLaunchRecurrence", "Repeated co-participation in launches", smoothstep(network.sharedLaunchCount, 1, 4) * 100, w.coLaunchRecurrence!, network.sharedLaunchCount, `${network.sharedLaunchCount} launch(es) where this wallet and an indexed counterparty both entered early.`),
    comp("evidenceQuality", "Direct-evidence share", network.relationshipCount > 0 ? (network.directRelationshipCount / network.relationshipCount) * 100 : 0, w.evidenceQuality!, `${network.directRelationshipCount}/${network.relationshipCount}`, network.relationshipCount > 0 ? `${network.directRelationshipCount} of ${network.relationshipCount} relationships rest on direct on-chain facts; the rest are inferences.` : "No relationship evidence among indexed wallets."),
  ];
  const raw = components.reduce((a, x) => a + x.contribution, 0);
  const factor = network.relationshipCount === 0 ? 0 : qualityFactor(c);
  const score = r0(raw * factor);
  const band = bandScore(score, [[70, "High influence"], [40, "Moderate influence"], [15, "Low influence"]], "Minimal influence");
  return {
    name: "networkInfluence",
    score,
    band,
    components,
    capsApplied: network.relationshipCount === 0 ? ["no relationship evidence among indexed wallets"] : [],
    confidence: network.relationshipCount > 0 && c >= 0.8 ? "medium" : "low",
    formulaVersion: SCORE_FORMULA_ID,
    rawScore: r1(raw),
    adjustment: network.relationshipCount === 0 ? "0 × no indexed relationship evidence" : `× ${factor.toFixed(2)} data-quality factor`,
    explanation: buildExplanation(components, [], {
      negatives: ["Network influence only reflects wallets already indexed by the product; absence of edges is not evidence of isolation."],
      whatWouldChange: ["Scanning more of the counterparties (funders, recipients, co-participants) adds evidence and can change this score."],
    }, { positiveMin: 65, negativeMax: 30 }),
  };
}

// ---------------------------------------------------------------------------
// Copy trading score
// ---------------------------------------------------------------------------
function computeCopyTrading(args: {
  analytics: AnalyticsSnapshot;
  simulation: SimulationResult;
  delaySweep: DelaySweepPoint[];
  botScore: number;
  coverage: number;
}): ScoreResult {
  const { analytics, simulation: sim, delaySweep, botScore, coverage } = args;
  const m = analytics.metrics;
  const b = analytics.behavior;
  const w = SCORE_FORMULA.weights.copyTrading;
  const capsCfg = SCORE_FORMULA.copyScoreCaps;
  const n = m.closedTrades;
  const caps: string[] = [];

  // 1. Follower net performance
  const roi = sim.roiPct;
  const netScore = roi > 0 ? smoothstep(roi, 0, 20) * 100 : 0;
  const netEvidence = `Follower simulation ROI ${roi.toFixed(2)}% (${usdText(sim.netPnlMicro)} net on ${usdText(sim.startingBalanceMicro)} starting balance; ${sim.closedTrades} closed exits, ${sim.unexitablePositions} unexitable).`;

  // 2. Delay resilience
  const positiveDelayPoints = delaySweep.filter((p) => p.delaySec > 0);
  const sweepPoints = positiveDelayPoints.length > 0 ? positiveDelayPoints : delaySweep;
  let delayScore = 0;
  let delayEvidence = "No delay sweep available.";
  if (sweepPoints.length > 0) {
    const base = sim.roiPct;
    const posShare = sweepPoints.filter((p) => p.roiPct > 0).length / sweepPoints.length;
    const retention = base > 0 ? mean(sweepPoints.map((p) => clamp(p.roiPct / base, 0, 1))) : 0;
    delayScore = base > 0 ? 100 * (0.5 * posShare + 0.5 * retention) : 0;
    delayEvidence = `ROI by detection delay: ${delaySweep.map((p) => `${p.delaySec}s → ${p.roiPct.toFixed(2)}%`).join(", ")}.`;
  }

  // 3. Liquidity / capacity
  const buyRows = sim.trades.filter((t) => t.side === "buy");
  const filledBuys = buyRows.filter((t) => t.status === "filled" || t.status === "partial");
  const buyAttempts = buyRows.length;
  const fillRate = buyAttempts > 0 ? filledBuys.length / buyAttempts : 0;
  const util = sim.avgLiquidityUtilizationPct ?? 0;
  const utilScore = (1 - smoothstep(util, 0.1, 2.0)) * 100;
  const capacityScore = buyAttempts > 0 ? 0.6 * fillRate * 100 + 0.4 * utilScore : 0;
  const capacityEvidence = buyAttempts > 0
    ? `${filledBuys.length}/${buyAttempts} buy signals filled; average order/liquidity utilization ${util.toFixed(3)}% of pool liquidity.`
    : "No follower buy attempts.";

  // 4. Drawdown / downside
  const simDdRaw = sim.maxDrawdownPct;
  const simDd = simDdRaw ?? 0;
  let ddScore = (1 - smoothstep(simDd, 0.03, 0.25)) * 100;
  if (BigInt(sim.netPnlMicro) <= 0n) ddScore = Math.min(ddScore, 25);
  if (sim.unexitablePositions > 0) ddScore = Math.max(0, ddScore - 25 * Math.min(2, sim.unexitablePositions));
  const ddEvidence = `Follower max drawdown ${pctText(simDd)} of peak equity; net PnL ${usdText(sim.netPnlMicro)}; ${sim.unexitablePositions} unexitable position(s).`;

  // 5. Consistency across windows
  const periods = sim.returnByPeriod.filter((p) => p.trades > 0);
  const periodPositiveShare = periods.length > 0 ? periods.filter((p) => BigInt(p.realizedPnlMicro) > 0n).length / periods.length : 0;
  const sells = simSellRows(sim);
  let halvesPositive = 0;
  const halfCount = sells.length >= 2 ? 2 : sells.length === 1 ? 1 : 0;
  if (halfCount > 0) {
    const size = Math.ceil(sells.length / halfCount);
    for (let h = 0; h < halfCount; h++) {
      const slice = sells.slice(h * size, (h + 1) * size);
      const sum = slice.reduce((a, t) => a + BigInt(t.realizedPnlMicro ?? "0"), 0n);
      if (sum > 0n) halvesPositive += 1;
    }
  }
  const halvesShare = halfCount > 0 ? halvesPositive / halfCount : 0;
  let consistencyScore = 100 * (0.5 * periodPositiveShare + 0.5 * halvesShare);
  const simTokenProfits = sim.returnByToken.map((t) => ({ label: t.label, pnl: BigInt(t.realizedPnlMicro) })).filter((t) => t.pnl > 0n);
  const simProfitTotal = simTokenProfits.reduce((a, t) => a + t.pnl, 0n);
  const simTopTokenShare = simProfitTotal > 0n ? Number(simTokenProfits.reduce((a, t) => (t.pnl > a ? t.pnl : a), 0n)) / Number(simProfitTotal) : null;
  if (simTopTokenShare !== null && simTopTokenShare > 0.6) consistencyScore -= (40 * (simTopTokenShare - 0.6)) / 0.4;
  consistencyScore = clamp(consistencyScore, 0, 100);
  const consistencyEvidence = `${periods.filter((p) => BigInt(p.realizedPnlMicro) > 0n).length}/${periods.length} active days profitable; ${halvesPositive}/${halfCount} chronological halves profitable${simTopTokenShare !== null ? `; largest token = ${pctText(simTopTokenShare)} of simulated profit` : ""}.`;

  // 6. Strategy transparency / reconstructability
  const transparencyScore = clamp(
    0.4 * analytics.coverage.coveragePct +
      0.3 * analytics.coverage.classificationRate * 100 +
      0.2 * (m.hasUnknownBasis ? 30 : 100) +
      0.1 * (n >= 10 ? 100 : n * 10),
    0,
    100,
  );
  const transparencyEvidence = `Coverage ${analytics.coverage.coveragePct}%, classification ${pctText(analytics.coverage.classificationRate)}, ${m.hasUnknownBasis ? "unknown-basis inventory present" : "all inventory cost-basis known"}, ${n} closed trades.`;

  // 7. Sample size and confidence
  const sampleScore = 100 * shrinkFactor(n, SCORE_FORMULA.shrinkage.copySampleK) * clamp(coverage, 0, 1);
  const sampleEvidence = `${n} closed trades (shrinkage k=${SCORE_FORMULA.shrinkage.copySampleK}) and ${Math.round(coverage * 100)}% coverage.`;

  const components = [
    comp("followerNetPerformance", "Simulated follower net performance", netScore, w.followerNetPerformance!, sim.roiPct.toFixed(2) + "%", netEvidence),
    comp("delayResilience", "Execution-delay resilience", delayScore, w.delayResilience!, delaySweep.map((p) => `${p.delaySec}s:${p.roiPct.toFixed(1)}%`).join(" "), delayEvidence),
    comp("liquidityCapacity", "Liquidity & position capacity", capacityScore, w.liquidityCapacity!, fillRate.toFixed(2), capacityEvidence),
    comp("drawdownDownside", "Drawdown & downside risk", ddScore, w.drawdownDownside!, simDdRaw === null ? "N/A" : simDd.toFixed(3), ddEvidence),
    comp("consistencyWindows", "Consistency across time windows", consistencyScore, w.consistencyWindows!, consistencyScore.toFixed(0), consistencyEvidence),
    comp("strategyTransparency", "Strategy transparency / reconstructability", transparencyScore, w.strategyTransparency!, analytics.coverage.coveragePct, transparencyEvidence),
    comp("sampleAndConfidence", "Sample size & data confidence", sampleScore, w.sampleAndConfidence!, n, sampleEvidence),
  ];
  const raw = components.reduce((a, x) => a + x.contribution, 0);
  let score = raw;
  const cap = (value: number, reason: string): void => {
    if (score > value) {
      score = value;
      caps.push(`${reason} — score capped at ${value}`);
    }
  };

  // Caps & reductions required by PRD §6.2
  if (n < 5) cap(capsCfg.insufficientSample!, `fewer than 5 closed trades (${n})`);
  else if (n < 10) cap(capsCfg.thinSample!, `thin sample (${n} closed trades)`);
  if (coverage < 0.5) cap(capsCfg.lowCoverage!, `data coverage below 50% (${Math.round(coverage * 100)}%)`);
  else if (coverage < 0.7) cap(capsCfg.mediumCoverage!, `data coverage below 70% (${Math.round(coverage * 100)}%)`);
  if (analytics.coverage.providerTruncated || analytics.coverage.missingRanges.length > 0) cap(capsCfg.partialHistory!, "incomplete historical coverage (truncated or missing ranges)");
  if (m.unrealizedPnlMicro === null) cap(capsCfg.unpricedOpen!, "open positions could not be priced");
  const winningTrades = analytics.closedTrades.filter((t) => t.isWin);
  const grossProfit = winningTrades.reduce((a, t) => a + BigInt(t.pnlMicro), 0n);
  const topWinner = winningTrades.reduce((a, t) => (BigInt(t.pnlMicro) > a ? BigInt(t.pnlMicro) : a), 0n);
  if (n >= 3 && grossProfit > 0n && Number(topWinner) / Number(grossProfit) > 0.6) cap(capsCfg.singleWinnerDependence!, `profit depends on one extreme winner (${pctText(Number(topWinner) / Number(grossProfit))} of gross profit)`);
  if (m.concentration.topTokenProfitShare !== null && m.concentration.topTokenProfitShare > 0.7 && n >= 3) cap(capsCfg.singleTokenConcentration!, `profit concentrated in one token (${pctText(m.concentration.topTokenProfitShare)} of gross profit)`);
  if (m.concentration.tokenHhi > 0.7 && n >= 3) cap(capsCfg.volumeConcentration!, `trade volume concentrated in one token (HHI ${m.concentration.tokenHhi.toFixed(2)})`);
  if (m.hasUnknownBasis) cap(capsCfg.unknownBasis!, "unknown cost-basis inventory makes PnL incomplete");
  if (analytics.positions.some((p) => p.flags.includes("missing_price_at_trade") || p.flags.includes("missing_sol_price"))) cap(capsCfg.missingPriceContext!, "missing price context on some trades");
  if (BigInt(sim.netPnlMicro) <= 0n) cap(capsCfg.unprofitableSimulation!, "simulated follower PnL is not positive under this profile");
  if (BigInt(m.realizedPnlMicro) < 0n && BigInt(sim.netPnlMicro) > 0n)
    cap(capsCfg.walletNegativePnl!, "the wallet's own realized PnL is negative; the simulated follower result relies on the profile's exit rules rather than demonstrated wallet profitability");
  if (filledBuys.length === 0) cap(capsCfg.noFills!, "no follower buy signal was filled");
  const lateDelays = delaySweep.filter((p) => p.delaySec >= 10);
  if (lateDelays.length > 0 && lateDelays.every((p) => p.roiPct <= 0)) cap(capsCfg.delayDestroysEdge!, "follower edge disappears at a 10s+ detection delay");
  if (b.tradesUnder60sShare > 0.4) cap(capsCfg.shortHolding!, `ultra-short holding (${pctText(b.tradesUnder60sShare)} of trades held under 60s)`);
  if (botScore >= 75 || (b.archetype === "Sniper / ultra-short holding" && b.tradesUnder60sShare > 0.25)) cap(capsCfg.automatedBehaviour!, "predominantly automated / sniper behaviour is not reproducible by the follower");
  if (buyAttempts > 0 && fillRate < 0.25) cap(capsCfg.veryPoorFillRate!, `only ${pctText(fillRate)} of follower buy signals filled`);
  else if (buyAttempts > 0 && fillRate < 0.5) cap(capsCfg.poorFillRate!, `only ${pctText(fillRate)} of follower buy signals filled`);
  if (sim.unexitablePositions > 0) cap(capsCfg.unexitablePositions!, `${sim.unexitablePositions} simulated position(s) could not be exited`);
  if (sim.closedTrades < 3) cap(capsCfg.fewSimulatedCloses!, `follower simulation produced fewer than 3 closed exits (${sim.closedTrades})`);
  if (simTopTokenShare !== null && simTopTokenShare > 0.7 && sim.closedTrades >= 3) cap(capsCfg.simulatedProfitConcentrated!, `simulated profit concentrated in one token (${pctText(simTopTokenShare)})`);

  score = r0(clamp(score, 0, 100));
  const band = SCORE_FORMULA.recommendationBands.find((x) => score >= x.min) ?? SCORE_FORMULA.recommendationBands[SCORE_FORMULA.recommendationBands.length - 1]!;
  const confidence: ScoreResult["confidence"] = analytics.coverage.coveragePct >= 80 && n >= 10 ? "high" : analytics.coverage.coveragePct >= 55 && n >= 5 ? "medium" : "low";

  const positives: string[] = [];
  const negatives: string[] = [];
  if (roi > 0 && filledBuys.length > 0) positives.push(`Positive follower net PnL of ${usdText(sim.netPnlMicro)} (${roi.toFixed(2)}% ROI) at ${sim.params.detectionDelaySec}s detection delay.`);
  if (delayScore >= 65) positives.push(`Edge survives longer delays: ${delayEvidence}`);
  if (fillRate >= 0.8 && buyAttempts > 0) positives.push(`Most follower entries filled (${filledBuys.length}/${buyAttempts}) with average utilization ${util.toFixed(3)}% of pool liquidity.`);
  if (consistencyScore >= 65) positives.push(`Consistent follower returns: ${consistencyEvidence}`);
  if (ddScore < 40) negatives.push(`Downside risk is material: ${ddEvidence}`);
  if (netScore < 40) negatives.push(`Follower simulation is weak or negative: ${netEvidence}`);
  if (analytics.metrics.profitFactorNote) negatives.push(`Wallet PnL caveat: ${analytics.metrics.profitFactorNote}`);

  const change: string[] = [];
  if (n < 10) change.push("More closed trades and complete history would lift the sample caps.");
  if (lateDelays.some((p) => p.roiPct <= 0)) change.push("Faster detection/execution (≤ 5s total delay) or slower-moving entries.");
  if (buyAttempts > 0 && fillRate < 0.5) change.push("Deeper-liquidity tokens or a smaller follower order size so more entries fill.");
  if (m.hasUnknownBasis) change.push("Verified cost basis for transfer-in inventory (tracked from the sending wallet).");
  if (m.concentration.topTokenProfitShare !== null && m.concentration.topTokenProfitShare > 0.6) change.push("Profitable trades across more independent tokens rather than one winner.");
  if (sim.unexitablePositions > 0) change.push("Positions in tokens with healthier exit liquidity / risk controls before liquidity collapses.");
  if (change.length === 0) change.push("Out-of-sample paper trading under live conditions.");

  return {
    name: "copyTrading",
    score,
    band: band.label,
    components,
    capsApplied: caps,
    confidence,
    formulaVersion: SCORE_FORMULA_ID,
    rawScore: r1(raw),
    adjustment: caps.length > 0 ? `Raw ${r1(raw)} reduced by ${caps.length} cap(s); highest binding cap ${Math.min(score, ...caps.map((c) => Number(c.match(/capped at (\d+)/)?.[1] ?? 100)))}.` : "No caps applied.",
    explanation: buildExplanation(components, caps, { positives, negatives, whatWouldChange: change }, { positiveMin: 68, negativeMax: 38 }),
  };
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------
export function computeScores(input: ScoreComputationInput, config: ScoreFormulaConfig = SCORE_FORMULA): ScoreBundle {
  const { analytics } = input;
  const coverage = analytics.coverage.coveragePct / 100;
  const n = analytics.metrics.closedTrades;

  const dataConfidence = computeDataConfidence(analytics);
  const botProbability = computeBotProbability(analytics);
  const skillFactor = confidenceFactor(n, config.shrinkage.skillK, coverage);
  const tradingSkill = computeTradingSkill(analytics, skillFactor, coverage);
  const riskManagement = computeRiskManagement(analytics, coverage);
  const executionQuality = computeExecutionQuality(analytics, coverage);
  const earlyLaunch = computeEarlyLaunch(analytics, coverage);
  const networkInfluence = computeNetworkInfluence(analytics, input.network);
  const copyTrading = computeCopyTrading({
    analytics,
    simulation: input.simulation,
    delaySweep: input.delaySweep,
    botScore: botProbability.score,
    coverage,
  });

  const results: Record<ScoreName, ScoreResult> = {
    copyTrading,
    tradingSkill,
    riskManagement,
    executionQuality,
    earlyLaunch,
    networkInfluence,
    botProbability,
    dataConfidence,
  };
  const band = config.recommendationBands.find((x) => copyTrading.score >= x.min) ?? config.recommendationBands[config.recommendationBands.length - 1]!;
  const confidence: ScoreBundle["confidence"] =
    dataConfidence.score >= 75 && copyTrading.confidence === "high"
      ? "high"
      : dataConfidence.score >= 50 && copyTrading.confidence !== "low"
        ? "medium"
        : "low";
  return {
    formulaVersion: config.id,
    executionProfileId: input.executionProfileId,
    executionProfileName: input.executionProfileName,
    results,
    recommendation: band.key,
    recommendationLabel: band.label,
    confidence,
    confidenceScore: dataConfidence.score,
    computedAt: input.computedAt,
  };
}

export function recommendationBand(score: number, config: ScoreFormulaConfig = SCORE_FORMULA): { key: string; label: string } {
  const band = config.recommendationBands.find((x) => score >= x.min) ?? config.recommendationBands[config.recommendationBands.length - 1]!;
  return { key: band.key, label: band.label };
}

export { SCORE_DISCLAIMER };
