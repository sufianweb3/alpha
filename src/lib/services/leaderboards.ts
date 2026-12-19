import { desc, eq } from "drizzle-orm";
import { schema } from "@/lib/db";
import type {
  AnalyticsSnapshot,
  LaunchQualification,
  ScoreResult,
} from "@/lib/domain/types";
import { SCORE_FORMULA } from "@/lib/scoring/formula";
import { getDataSourceStatus } from "@/lib/providers/registry";
import { nowTs, type Db } from "./runtime";
import { DEFAULT_PROFILE_ID } from "./profiles";

export interface TraderLeaderboardRow {
  rank: number;
  ranks: { copyability: number | null; historicalSkill: number | null };
  wallet: string;
  label: string;
  entityType: string;
  archetype: string;
  archetypeConfidence: number;
  tags: string[];
  copyScore: number;
  tradingSkillScore: number;
  riskScore: number;
  executionScore: number;
  earlyLaunchScore: number;
  networkScore: number;
  botScore: number;
  dataConfidenceScore: number;
  copyBand: string;
  riskBand: string;
  netRealizedPnlMicro: string;
  netUnrealizedPnlMicro: string | null;
  closedTrades: number;
  tradeCount: number;
  winRate: number | null;
  profitFactor: number | null;
  maxDrawdownPct: number | null;
  averageHoldingSeconds: number | null;
  simulatedNetReturnPct: number | null;
  simulatedNetPnlMicro: string | null;
  simulatedFilledBuys: number | null;
  lastActiveTs: number | null;
  lastIndexedTs: number | null;
  coveragePct: number | null;
  clusterId: string | null;
  clusterSize: number;
  simulationProfileId: string;
  simulationProfileName: string;
  dataSource: string;
  computedAt: number;
  activeInPeriod: boolean;
}

export interface TraderLeaderboardResult {
  generatedAt: number;
  dataSource: "synthetic" | "live";
  profileId: string;
  period: string;
  periodApplied: string;
  rows: TraderLeaderboardRow[];
  total: number;
  limit: number;
  offset: number;
  methodology: string[];
  limitations: string[];
}

export interface TraderLeaderboardFilters {
  profileId?: string;
  period?: "24h" | "7d" | "30d" | "90d" | "all";
  minClosedTrades?: number;
  minRealizedPnlUsd?: number;
  archetype?: string;
  minCopyScore?: number;
  maxCopyScore?: number;
  minRiskScore?: number;
  token?: string;
  dex?: string;
  excludeLowConfidence?: boolean;
  excludeNonCopyable?: boolean;
  sort?: "copyability" | "historical_skill" | "realized_pnl" | "win_rate" | "profit_factor" | "closed_trades" | "max_drawdown" | "data_confidence" | "simulated_return";
  sortDir?: "asc" | "desc";
  limit?: number;
  offset?: number;
}

interface LatestWallet {
  wallet: string;
  label: string;
  entityType: string;
  analytics: AnalyticsSnapshot;
  analyticsComputedAt: number;
  scoreRow: typeof schema.walletScoreSnapshots.$inferSelect;
  copyScore: number;
  band: string;
}

function periodSeconds(period: string): number | null {
  switch (period) {
    case "24h":
      return 86_400;
    case "7d":
      return 7 * 86_400;
    case "30d":
      return 30 * 86_400;
    case "90d":
      return 90 * 86_400;
    default:
      return null;
  }
}

export async function loadLatestWalletSnapshots(db: Db, profileId: string = DEFAULT_PROFILE_ID): Promise<{
  wallets: LatestWallet[];
  clustersByWallet: Map<string, { id: string; size: number; label: string }>;
}> {
  const walletRows = await db.select().from(schema.solanaWallets);
  const analyticsRows = await db.select().from(schema.walletAnalyticsSnapshots).orderBy(desc(schema.walletAnalyticsSnapshots.computedAt));
  const scoreRows = await db
    .select()
    .from(schema.walletScoreSnapshots)
    .where(eq(schema.walletScoreSnapshots.executionProfileId, profileId))
    .orderBy(desc(schema.walletScoreSnapshots.computedAt));
  const latestAnalytics = new Map<string, (typeof analyticsRows)[number]>();
  for (const r of analyticsRows) if (!latestAnalytics.has(r.wallet)) latestAnalytics.set(r.wallet, r);
  const latestScores = new Map<string, (typeof scoreRows)[number]>();
  for (const r of scoreRows) if (!latestScores.has(r.wallet)) latestScores.set(r.wallet, r);

  // If the requested profile has no snapshots yet, fall back to any profile.
  if (latestScores.size === 0) {
    const anyScores = await db.select().from(schema.walletScoreSnapshots).orderBy(desc(schema.walletScoreSnapshots.computedAt));
    for (const r of anyScores) if (!latestScores.has(r.wallet)) latestScores.set(r.wallet, r);
  }

  const clusterRows = await db.select().from(schema.walletClusters);
  const memberRows = await db.select().from(schema.walletClusterMembers);
  const clusterById = new Map(clusterRows.map((c) => [c.id, c]));
  const clustersByWallet = new Map<string, { id: string; size: number; label: string }>();
  for (const m of memberRows) {
    const c = clusterById.get(m.clusterId);
    if (c) clustersByWallet.set(m.wallet, { id: c.id, size: c.walletCount, label: c.label });
  }

  const wallets: LatestWallet[] = [];
  for (const w of walletRows) {
    const aRow = latestAnalytics.get(w.address);
    const sRow = latestScores.get(w.address);
    if (!aRow || !sRow) continue;
    const analytics = aRow.analytics as unknown as AnalyticsSnapshot;
    const scores = sRow.scores as Record<string, number>;
    wallets.push({
      wallet: w.address,
      label: w.label ?? `${w.address.slice(0, 4)}…${w.address.slice(-4)}`,
      entityType: w.entityType,
      analytics,
      analyticsComputedAt: Math.floor(aRow.computedAt.getTime() / 1000),
      scoreRow: sRow,
      copyScore: Number(scores.copyTrading ?? 0),
      band: sRow.recommendationLabel,
    });
  }
  return { wallets, clustersByWallet };
}

function scoreOf(row: LatestWallet, name: string): number {
  return Number((row.scoreRow.scores as Record<string, number>)[name] ?? 0);
}

export async function getTraderLeaderboard(db: Db, filters: TraderLeaderboardFilters = {}): Promise<TraderLeaderboardResult> {
  const now = nowTs();
  const status = getDataSourceStatus();
  const profileId = filters.profileId ?? DEFAULT_PROFILE_ID;
  const period = filters.period ?? "all";
  const minClosedTrades = Math.max(1, filters.minClosedTrades ?? SCORE_FORMULA.thresholds.minClosedTradesForLeaderboard);
  const limit = Math.max(1, Math.min(filters.limit ?? 25, 100));
  const offset = Math.max(0, filters.offset ?? 0);
  const { wallets, clustersByWallet } = await loadLatestWalletSnapshots(db, profileId);

  const periodSec = periodSeconds(period);
  const rawRows: TraderLeaderboardRow[] = [];
  for (const w of wallets) {
    if (w.entityType === "funding_source" || w.entityType === "program") continue;
    const m = w.analytics.metrics;
    if (m.closedTrades < minClosedTrades) continue;
    const b = w.analytics.behavior;
    if (filters.minRealizedPnlUsd !== undefined) {
      const pnlUsd = Number(m.realizedPnlMicro) / 1e6;
      if (pnlUsd < filters.minRealizedPnlUsd) continue;
    }
    if (filters.archetype && b.archetype.toLowerCase() !== filters.archetype.toLowerCase()) continue;
    if (filters.minCopyScore !== undefined && w.copyScore < filters.minCopyScore) continue;
    if (filters.maxCopyScore !== undefined && w.copyScore > filters.maxCopyScore) continue;
    if (filters.minRiskScore !== undefined && scoreOf(w, "riskManagement") < filters.minRiskScore) continue;
    if (filters.token) {
      const t = filters.token.toLowerCase();
      const match = w.analytics.positions.some((p) => p.mint.toLowerCase() === t || p.symbol.toLowerCase() === t);
      if (!match) continue;
    }
    if (filters.dex) {
      const d = filters.dex.toLowerCase();
      const match = w.analytics.pnlByDex.some((x) => x.key.toLowerCase() === d);
      if (!match) continue;
    }
    const dataConfidence = scoreOf(w, "dataConfidence");
    if (filters.excludeLowConfidence && (dataConfidence < 55 || w.analytics.coverage.coveragePct < 70)) continue;
    if (filters.excludeNonCopyable && w.copyScore < SCORE_FORMULA.thresholds.highQualityTraderCopyScore) continue;
    const activeInPeriod = periodSec === null || (w.analytics.coverage.lastIndexedTs !== null && now - w.analytics.coverage.lastIndexedTs <= periodSec);
    const input = w.scoreRow.inputSnapshot as {
      simulation?: {
        roiPct?: number;
        netPnlMicro?: string;
        filled?: number;
      };
    };
    const cluster = clustersByWallet.get(w.wallet);
    rawRows.push({
      rank: 0,
      ranks: { copyability: null, historicalSkill: null },
      wallet: w.wallet,
      label: w.label,
      entityType: w.entityType,
      archetype: b.archetype,
      archetypeConfidence: b.archetypeConfidence,
      tags: b.tags,
      copyScore: w.copyScore,
      tradingSkillScore: scoreOf(w, "tradingSkill"),
      riskScore: scoreOf(w, "riskManagement"),
      executionScore: scoreOf(w, "executionQuality"),
      earlyLaunchScore: scoreOf(w, "earlyLaunch"),
      networkScore: scoreOf(w, "networkInfluence"),
      botScore: scoreOf(w, "botProbability"),
      dataConfidenceScore: dataConfidence,
      copyBand: w.band,
      riskBand: (w.scoreRow.explanations as Record<string, { band?: string }>).riskManagement?.band ?? "",
      netRealizedPnlMicro: String(m.realizedPnlMicro),
      netUnrealizedPnlMicro: m.unrealizedPnlMicro,
      closedTrades: m.closedTrades,
      tradeCount: m.tradeCount,
      winRate: m.winRate,
      profitFactor: m.profitFactor,
      maxDrawdownPct: m.maxDrawdownPct,
      averageHoldingSeconds: m.avgHoldingSeconds,
      simulatedNetReturnPct: input.simulation?.roiPct ?? null,
      simulatedNetPnlMicro: input.simulation?.netPnlMicro ?? null,
      simulatedFilledBuys: input.simulation?.filled ?? null,
      lastActiveTs: w.analytics.coverage.lastIndexedTs,
      lastIndexedTs: w.analytics.coverage.lastIndexedTs,
      coveragePct: w.analytics.coverage.coveragePct,
      clusterId: cluster?.id ?? null,
      clusterSize: cluster?.size ?? 1,
      simulationProfileId: w.scoreRow.executionProfileId,
      simulationProfileName: w.scoreRow.executionProfileName,
      dataSource: w.scoreRow.dataSource,
      computedAt: Math.floor(w.scoreRow.computedAt.getTime() / 1000),
      activeInPeriod,
    });
  }

  // Ranks are computed across the filtered cohort before sorting by the requested column.
  const copyRanked = [...rawRows].sort((a, b) => b.copyScore - a.copyScore || b.tradingSkillScore - a.tradingSkillScore || a.wallet.localeCompare(b.wallet));
  copyRanked.forEach((r, i) => (r.ranks.copyability = i + 1));
  const skillRanked = [...rawRows].sort((a, b) => b.tradingSkillScore - a.tradingSkillScore || b.copyScore - a.copyScore || a.wallet.localeCompare(b.wallet));
  skillRanked.forEach((r, i) => (r.ranks.historicalSkill = i + 1));

  const sort = filters.sort ?? "copyability";
  const dir = filters.sortDir ?? (sort === "max_drawdown" ? "asc" : "desc");
  const valueOf = (r: TraderLeaderboardRow): number | null => {
    switch (sort) {
      case "historical_skill":
        return r.tradingSkillScore;
      case "realized_pnl":
        return Number(r.netRealizedPnlMicro);
      case "win_rate":
        return r.winRate;
      case "profit_factor":
        return r.profitFactor;
      case "closed_trades":
        return r.closedTrades;
      case "max_drawdown":
        return r.maxDrawdownPct;
      case "data_confidence":
        return r.dataConfidenceScore;
      case "simulated_return":
        return r.simulatedNetReturnPct;
      case "copyability":
      default:
        return r.copyScore;
    }
  };
  rawRows.sort((a, b) => {
    const av = valueOf(a);
    const bv = valueOf(b);
    if (av === null && bv === null) return 0;
    if (av === null) return 1;
    if (bv === null) return -1;
    const cmp = dir === "asc" ? av - bv : bv - av;
    if (cmp !== 0) return cmp;
    return b.copyScore - a.copyScore || a.wallet.localeCompare(b.wallet);
  });
  const total = rawRows.length;
  const page = rawRows.slice(offset, offset + limit).map((r, i) => ({ ...r, rank: offset + i + 1 }));

  return {
    generatedAt: now,
    dataSource: status.mode,
    profileId,
    period,
    periodApplied: "all",
    rows: page,
    total,
    limit,
    offset,
    methodology: [
      `Ranking requires at least ${minClosedTrades} completed (closed) positions in the indexed dataset. Wallets below the threshold are excluded rather than ranked on thin samples.`,
      "Copyability rank sorts by the Copy Trading score for the selected execution profile; the score is built from paper-simulated follower performance, delay resilience, liquidity capacity, drawdown, consistency, transparency and sample/confidence components, with explicit caps.",
      "Historical skill rank sorts by the Trading Skill score, which is shrunk toward the neutral prior when closed-trade samples are small. Both ranks are shown so historical performance and realistic copyability stay separated.",
      "Profit factor, win rate and PnL use FIFO lot accounting on verified-basis trades only; uncertain-basis proceeds are tracked separately and excluded from verified PnL.",
    ],
    limitations: [
      "Period filters (24h/7d/30d/90d) mark whether a wallet was active in the period; metrics remain all-time snapshot values until period-scoped analytics snapshots are enabled.",
      "Open positions and unrealized PnL can change after the snapshot time; freshness is shown per row.",
      status.mode === "synthetic" ? "Synthetic fixture dataset — not live market or on-chain data." : "Live-provider dataset; coverage varies per wallet and is reflected in Data Confidence.",
    ],
  };
}

// ---------------------------------------------------------------------------
// Insider candidate leaderboard (wallets + clusters)
// ---------------------------------------------------------------------------
export interface InsiderLeaderboardRow {
  rank: number;
  entityType: "wallet" | "cluster";
  id: string;
  label: string;
  members: string[];
  memberCount: number;
  insiderPatternScore: number;
  scoreBand: string;
  qualifyingLaunchCount: number;
  earlyLaunchFrequency: number | null;
  medianMinutesAfterPool: number | null;
  launchOutcomeCounts: { up_big: number; up: number; flat: number; down: number; rug: number; unknown: number };
  recentQualifying: Array<{
    mint: string;
    symbol: string;
    poolReadyTime: number;
    firstEntryTs: number;
    minutesAfterPool: number;
    outcome: LaunchQualification["outcome"];
    priceChangeSinceEntryPct: number | null;
    peakMultipleFromEntry: number | null;
  }>;
  mostRecentActivityTs: number | null;
  relationshipSummary: string;
  relationshipEvidence: Array<{ type: string; summary: string; confidence: string; counterpart: string }>;
  confidence: "low" | "medium" | "high";
  dataConfidenceScore: number;
  clusterId: string | null;
  walletCount: number;
  dataSource: string;
}

export interface InsiderLeaderboardResult {
  generatedAt: number;
  dataSource: "synthetic" | "live";
  rows: InsiderLeaderboardRow[];
  total: number;
  limit: number;
  offset: number;
  thresholds: { insiderCandidateScore: number; minQualifyingLaunches: number };
  methodology: string[];
  limitations: string[];
}

export interface InsiderLeaderboardFilters {
  minScore?: number;
  minQualifyingLaunches?: number;
  entityType?: "all" | "wallet" | "cluster";
  minConfidence?: number;
  sort?: "insider_score" | "qualifying_launches" | "recent_activity";
  limit?: number;
  offset?: number;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1]! + s[mid]!) / 2 : s[mid]!;
}

export async function getInsiderLeaderboard(db: Db, filters: InsiderLeaderboardFilters = {}): Promise<InsiderLeaderboardResult> {
  const now = nowTs();
  const status = getDataSourceStatus();
  const minScore = filters.minScore ?? 0;
  const minQualifying = filters.minQualifyingLaunches ?? 1;
  const limit = Math.max(1, Math.min(filters.limit ?? 25, 100));
  const offset = Math.max(0, filters.offset ?? 0);
  const entityType = filters.entityType ?? "all";
  const minConfidence = filters.minConfidence ?? 0;

  const { wallets, clustersByWallet } = await loadLatestWalletSnapshots(db, DEFAULT_PROFILE_ID);
  const relationRows = await db.select().from(schema.walletRelationships);
  const clusterRows = await db.select().from(schema.walletClusters);
  const clusterById = new Map(clusterRows.map((c) => [c.id, c]));

  const scoreDetails = (row: LatestWallet, name: string): ScoreResult | undefined => {
    const input = row.scoreRow.inputSnapshot as { results?: Record<string, ScoreResult> };
    return input.results?.[name];
  };

  const rows: InsiderLeaderboardRow[] = [];

  for (const w of wallets) {
    if (w.entityType === "funding_source" || w.entityType === "program") continue;
    const earlyScore = scoreOf(w, "earlyLaunch");
    const launches = (w.analytics.launches ?? []).filter((l) => l.isQualifying);
    const dataConfidence = scoreOf(w, "dataConfidence");
    if (earlyScore < minScore || launches.length < minQualifying) continue;
    if (dataConfidence < minConfidence) continue;
    const minutes = launches.map((l) => l.minutesAfterPool).filter((n) => Number.isFinite(n));
    const outcomeCounts = { up_big: 0, up: 0, flat: 0, down: 0, rug: 0, unknown: 0 };
    for (const l of launches) outcomeCounts[l.outcome] += 1;
    // Deduplicate launch records per mint (keep the earliest entry).
    const byMint = new Map<string, LaunchQualification>();
    for (const l of launches) {
      const cur = byMint.get(l.mint);
      if (!cur || l.firstEntryTs < cur.firstEntryTs) byMint.set(l.mint, l);
    }
    const uniqueLaunches = [...byMint.values()].sort((a, b) => b.firstEntryTs - a.firstEntryTs);
    const recentQualifying = uniqueLaunches.slice(0, 5).map((l) => ({
      mint: l.mint,
      symbol: l.symbol,
      poolReadyTime: l.poolReadyTime,
      firstEntryTs: l.firstEntryTs,
      minutesAfterPool: l.minutesAfterPool,
      outcome: l.outcome,
      priceChangeSinceEntryPct: l.priceChangeSinceEntryPct,
      peakMultipleFromEntry: l.peakMultipleFromEntry,
    }));

    const rels = relationRows.filter(
      (r) => (r.fromWallet === w.wallet || r.toWallet === w.wallet) && (r.type === "sol_funding" || r.type === "shared_funder"),
    );
    const relEvidence = rels.slice(0, 6).map((r) => ({
      type: r.type,
      summary: r.summary,
      confidence: r.confidence,
      counterpart: r.fromWallet === w.wallet ? r.toWallet : r.fromWallet,
    }));
    const cluster = clustersByWallet.get(w.wallet);
    const relSummary =
      relEvidence.length > 0
        ? relEvidence[0]!.summary
        : "No direct funding relationship to another indexed wallet was found. Absence of evidence is not evidence of independence.";

    const sr = scoreDetails(w, "earlyLaunch");
    rows.push({
      rank: 0,
      entityType: "wallet",
      id: w.wallet,
      label: w.label,
      members: [w.wallet],
      memberCount: 1,
      insiderPatternScore: earlyScore,
      scoreBand: sr?.band ?? "",
      qualifyingLaunchCount: uniqueLaunches.length,
      earlyLaunchFrequency: w.analytics.behavior.earlyLaunchCount > 0 ? launches.length / Math.max(1, w.analytics.behavior.earlyLaunchCount) : null,
      medianMinutesAfterPool: median(minutes),
      launchOutcomeCounts: outcomeCounts,
      recentQualifying,
      mostRecentActivityTs: uniqueLaunches[0]?.firstEntryTs ?? w.analytics.coverage.lastIndexedTs,
      relationshipSummary: relSummary,
      relationshipEvidence: relEvidence,
      confidence: dataConfidence >= 75 ? "high" : dataConfidence >= 50 ? "medium" : "low",
      dataConfidenceScore: dataConfidence,
      clusterId: cluster?.id ?? null,
      walletCount: 1,
      dataSource: w.scoreRow.dataSource,
    });
  }

  // Cluster rows aggregate members; only clusters with at least one member having qualifying launches.
  for (const c of clusterRows) {
    const members = wallets.filter((w) => clustersByWallet.get(w.wallet)?.id === c.id);
    if (members.length === 0) continue;
    const memberRows = rows.filter((r) => r.entityType === "wallet" && members.some((m) => m.wallet === r.id));
    if (memberRows.length === 0) continue;
    const bestScore = Math.max(...memberRows.map((r) => r.insiderPatternScore));
    const avgScore = memberRows.reduce((a, r) => a + r.insiderPatternScore, 0) / memberRows.length;
    const clusterScore = Math.round(bestScore * 0.7 + avgScore * 0.3);
    if (clusterScore < minScore) continue;
    const outcomeCounts = { up_big: 0, up: 0, flat: 0, down: 0, rug: 0, unknown: 0 };
    for (const r of memberRows) {
      for (const k of Object.keys(outcomeCounts) as Array<keyof typeof outcomeCounts>) outcomeCounts[k] += r.launchOutcomeCounts[k];
    }
    const allRecent = memberRows
      .flatMap((r) => r.recentQualifying)
      .sort((a, b) => b.firstEntryTs - a.firstEntryTs)
      .slice(0, 5);
    const medians = memberRows.map((r) => r.medianMinutesAfterPool).filter((n): n is number => n !== null);
    const avgConfidence = memberRows.reduce((a, r) => a + r.dataConfidenceScore, 0) / memberRows.length;
    const clusterRow = clusterById.get(c.id);
    rows.push({
      rank: 0,
      entityType: "cluster",
      id: c.id,
      label: c.label,
      members: members.map((m) => m.wallet),
      memberCount: members.length,
      insiderPatternScore: clusterScore,
      scoreBand: `Cluster aggregate of ${memberRows.length} qualifying member wallet(s): 70% best member score + 30% average member score.`,
      qualifyingLaunchCount: memberRows.reduce((a, r) => a + r.qualifyingLaunchCount, 0),
      earlyLaunchFrequency: null,
      medianMinutesAfterPool: median(medians),
      launchOutcomeCounts: outcomeCounts,
      recentQualifying: allRecent,
      mostRecentActivityTs: allRecent[0]?.firstEntryTs ?? null,
      relationshipSummary: `${clusterRow?.summary ?? c.summary} ${c.method === "shared_funder" ? "Shared funding is a possible coordination signal, not proof of common control." : ""}`.trim(),
      relationshipEvidence: members.slice(0, 6).map((m) => ({
        type: "cluster_membership",
        summary: `${m.label} belongs to ${c.label} (${c.method}, ${c.confidence} confidence).`,
        confidence: c.confidence,
        counterpart: c.id,
      })),
      confidence: c.confidence === "high" ? "high" : c.confidence === "medium" ? "medium" : "low",
      dataConfidenceScore: avgConfidence,
      clusterId: c.id,
      walletCount: c.walletCount,
      dataSource: status.mode,
    });
  }

  const filtered = rows.filter((r) => {
    if (entityType !== "all" && r.entityType !== entityType) return false;
    if (r.qualifyingLaunchCount < minQualifying) return false;
    if (r.dataConfidenceScore < minConfidence) return false;
    return true;
  });
  const sort = filters.sort ?? "insider_score";
  filtered.sort((a, b) => {
    if (sort === "qualifying_launches") return b.qualifyingLaunchCount - a.qualifyingLaunchCount || b.insiderPatternScore - a.insiderPatternScore;
    if (sort === "recent_activity") return (b.mostRecentActivityTs ?? 0) - (a.mostRecentActivityTs ?? 0) || b.insiderPatternScore - a.insiderPatternScore;
    return b.insiderPatternScore - a.insiderPatternScore || b.qualifyingLaunchCount - a.qualifyingLaunchCount || a.id.localeCompare(b.id);
  });
  const total = filtered.length;
  const page = filtered.slice(offset, offset + limit).map((r, i) => ({ ...r, rank: offset + i + 1 }));

  return {
    generatedAt: now,
    dataSource: status.mode,
    rows: page,
    total,
    limit,
    offset,
    thresholds: {
      insiderCandidateScore: SCORE_FORMULA.thresholds.insiderCandidateScore,
      minQualifyingLaunches: SCORE_FORMULA.thresholds.minQualifyingLaunchesForInsider,
    },
    methodology: [
      "“Insider Candidate” is a behavioural label only. It describes early entries near pool launch, not possession of non-public information.",
      "The Insider Pattern (Early Launch) score combines early-entry frequency, successful launch outcomes, recurrence across launches, timing consistency and exit discipline, with small-sample shrinkage. Component explanations are attached to each wallet's score snapshot.",
      "Cluster rows aggregate qualifying member wallets (70% best member score, 30% average member score) so a cluster cannot obtain a higher score than its strongest observed wallet patterns plus supporting evidence.",
      "Shared-funder and co-activity links are inferred from observed SOL funding and transaction patterns. Alternative explanations (shared exchange withdrawal, airdrops, coincidental timing) are recorded on every relationship edge.",
    ],
    limitations: [
      "Only indexed launches and indexed wallets are observed. Many early buyers are not in the dataset.",
      "Early entries close to launch carry high risk and may be unexitable; scores do not predict launch outcomes.",
      status.mode === "synthetic" ? "Synthetic fixture dataset — not live on-chain data." : "Live-provider dataset; coverage varies per wallet and is reflected in confidence.",
    ],
  };
}

export { SCORE_FORMULA };
