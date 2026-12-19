import { createHash } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { schema } from "@/lib/db";
import {
  ACCOUNTING_VERSION,
  computeAnalytics,
  emptyAnalytics,
  type PriceLookup,
} from "@/lib/accounting/engine";
import type {
  AnalyticsSnapshot,
  ScoreExplanation,
  ScoreName,
  ScoreResult,
  SimulationProfileParams,
  TokenInfo,
} from "@/lib/domain/types";
import { SCORE_NAMES } from "@/lib/domain/types";
import { runDelaySweep, simulateCopy, PROFILE_DEFAULTS, type DelaySweepPoint } from "@/lib/simulation/engine";
import { computeScores, type ScoreBundle } from "@/lib/scoring/engine";
import { SCORE_DISCLAIMER } from "@/lib/scoring/formula";
import { getDataSourceStatus } from "@/lib/providers/registry";
import { loadCoverageBase, loadTokens, loadWalletEvents, nowTs, type Db } from "./runtime";
import { buildMarketLookup, loadNetworkSummary } from "./graph";
import { DEFAULT_PROFILE_ID, getProfile } from "./profiles";

export interface WalletComputation {
  wallet: string;
  analytics: AnalyticsSnapshot;
  simulation: ReturnType<typeof simulateCopy>;
  delaySweep: DelaySweepPoint[];
  scores: ScoreBundle;
  profileId: string;
  profileName: string;
  paramsHash: string;
  analyticsVersion: string;
  dataSource: "synthetic" | "live";
  now: number;
}

export interface PersistedWalletAnalysis extends WalletComputation {
  analyticsId: string;
  snapshotId: string;
}

export function unresolvedToken(mint: string): TokenInfo {
  return {
    mint,
    symbol: `${mint.slice(0, 4)}…${mint.slice(-4)}`,
    name: "Unresolved token",
    decimals: 6,
    launchTime: null,
    poolReadyTime: null,
    rugTime: null,
    dex: null,
    deployer: null,
  };
}

export async function computeWalletAnalysis(
  db: Db,
  wallet: string,
  options: { profileId?: string; profileParams?: SimulationProfileParams; profileName?: string } = {},
): Promise<WalletComputation> {
  const now = nowTs();
  const status = getDataSourceStatus();
  const events = await loadWalletEvents(db, wallet);
  const mints = [...new Set(events.map((e) => e.mint).filter((m): m is string => Boolean(m)))];
  const tokenMap = await loadTokens(db, mints);
  for (const mint of mints) if (!tokenMap.has(mint)) tokenMap.set(mint, unresolvedToken(mint));
  const minTs = events.length > 0 ? Math.min(...events.map((e) => e.blockTime)) : now;
  const lookup: PriceLookup =
    mints.length > 0 ? await buildMarketLookup(mints, minTs, now) : { priceAt: () => null, latest: () => null, series: () => [] };
  const coverageBase = await loadCoverageBase(db, wallet);

  const analytics =
    events.length > 0
      ? computeAnalytics({
          wallet,
          events,
          tokens: tokenMap,
          prices: lookup,
          dataSource: status.mode,
          now,
          coverageBase: coverageBase ?? undefined,
        })
      : emptyAnalytics(wallet, status.mode, now, "No indexed transactions for this wallet yet.");

  const network = await loadNetworkSummary(db, wallet);
  const profileId = options.profileId ?? DEFAULT_PROFILE_ID;
  const profile = options.profileParams ? null : await getProfile(db, profileId, null);
  const params = options.profileParams ?? profile?.params ?? PROFILE_DEFAULTS;
  const profileName = options.profileName ?? profile?.name ?? "Standard follower";

  const simInput = {
    wallet,
    events,
    tokens: tokenMap,
    prices: lookup,
    profileId,
    profileName,
    params,
    dataSource: status.mode,
    now,
  };
  const simulation = simulateCopy(simInput);
  const delaySweep = runDelaySweep(simInput);
  const scores = computeScores({
    analytics,
    simulation,
    delaySweep,
    network,
    executionProfileId: profileId,
    executionProfileName: profileName,
    computedAt: now,
  });
  const paramsHash = createHash("sha256").update(JSON.stringify(params)).digest("hex").slice(0, 16);
  return {
    wallet,
    analytics,
    simulation,
    delaySweep,
    scores,
    profileId,
    profileName,
    paramsHash,
    analyticsVersion: ACCOUNTING_VERSION,
    dataSource: status.mode,
    now,
  };
}

function scoreInputHash(comp: WalletComputation): string {
  return createHash("sha256")
    .update(comp.analytics.wallet)
    .update(comp.analyticsVersion)
    .update(comp.scores.formulaVersion)
    .update(comp.profileId)
    .update(comp.paramsHash)
    .update(JSON.stringify(comp.analytics.metrics))
    .digest("hex");
}

export async function persistWalletAnalysis(db: Db, comp: WalletComputation): Promise<PersistedWalletAnalysis> {
  const analyticsInsert = await db
    .insert(schema.walletAnalyticsSnapshots)
    .values({
      wallet: comp.wallet,
      analyticsVersion: comp.analyticsVersion,
      dataSource: comp.dataSource,
      inputHash: scoreInputHash(comp),
      analytics: comp.analytics as unknown as Record<string, unknown>,
      computedAt: new Date(comp.now * 1000),
    })
    .returning({ id: schema.walletAnalyticsSnapshots.id });
  const analyticsId = analyticsInsert[0]!.id;

  const results = comp.scores.results;
  const scoreNumbers: Record<string, number> = {};
  const explanations: Record<string, unknown> = {};
  const components: Record<string, unknown> = {};
  for (const name of SCORE_NAMES) {
    const r: ScoreResult = results[name];
    scoreNumbers[name] = r.score;
    explanations[name] = {
      band: r.band,
      confidence: r.confidence,
      capsApplied: r.capsApplied,
      rawScore: r.rawScore ?? null,
      adjustment: r.adjustment ?? null,
      formulaVersion: r.formulaVersion,
      ...r.explanation,
    } satisfies StoredScoreExplanation;
    components[name] = r.components;
  }

  const snapshotInsert = await db
    .insert(schema.walletScoreSnapshots)
    .values({
      wallet: comp.wallet,
      formulaVersion: comp.scores.formulaVersion,
      executionProfileId: comp.profileId,
      executionProfileName: comp.profileName,
      inputAnalyticsId: analyticsId,
      dataSource: comp.dataSource,
      scores: scoreNumbers,
      recommendation: comp.scores.recommendation,
      recommendationLabel: comp.scores.recommendationLabel,
      confidence: comp.scores.confidence,
      confidenceScore: comp.scores.confidenceScore,
      explanations,
      components,
      inputSnapshot: {
        formulaVersion: comp.scores.formulaVersion,
        disclaimer: SCORE_DISCLAIMER,
        executionProfileId: comp.profileId,
        executionProfileName: comp.profileName,
        paramsHash: comp.paramsHash,
        simulation: {
          paramsHash: comp.simulation.paramsHash,
          simulatorVersion: comp.simulation.simulatorVersion,
          startingBalanceMicro: comp.simulation.startingBalanceMicro,
          endingEquityMicro: comp.simulation.endingEquityMicro,
          netPnlMicro: comp.simulation.netPnlMicro,
          roiPct: comp.simulation.roiPct,
          closedTrades: comp.simulation.closedTrades,
          unexitablePositions: comp.simulation.unexitablePositions,
          attempted: comp.simulation.attempted,
          filled: comp.simulation.filled,
          partial: comp.simulation.partial,
          failed: comp.simulation.failed,
          rejected: comp.simulation.rejected,
          missed: comp.simulation.missed,
        },
        delaySweep: comp.delaySweep,
        coverage: comp.analytics.coverage,
        metrics: comp.analytics.metrics,
        results,
      },
      computedAt: new Date(comp.now * 1000),
    })
    .returning({ id: schema.walletScoreSnapshots.id });
  const snapshotId = snapshotInsert[0]!.id;

  const componentRows = SCORE_NAMES.flatMap((name) =>
    results[name].components.map((c) => ({
      snapshotId,
      scoreName: name,
      componentKey: c.key,
      label: c.label,
      normalized: c.normalized,
      weight: c.weight,
      contribution: c.contribution,
      raw: c.raw === null || c.raw === undefined ? null : String(c.raw),
      evidence: c.evidence ?? null,
    })),
  );
  if (componentRows.length > 0) {
    await db.insert(schema.walletScoreComponents).values(componentRows);
  }
  return { ...comp, analyticsId, snapshotId };
}

/** Compute and persist analytics + score snapshots for one wallet. */
export async function refreshWallet(db: Db, wallet: string): Promise<PersistedWalletAnalysis> {
  const comp = await computeWalletAnalysis(db, wallet);
  return persistWalletAnalysis(db, comp);
}

/** Recompute every indexed wallet. Used after graph rebuilds / ingestions. */
export async function refreshAllWallets(db: Db): Promise<PersistedWalletAnalysis[]> {
  const wallets = await db.select({ address: schema.solanaWallets.address }).from(schema.solanaWallets);
  const out: PersistedWalletAnalysis[] = [];
  for (const w of wallets) {
    out.push(await refreshWallet(db, w.address));
  }
  return out;
}

export async function getLatestAnalyticsSnapshot(db: Db, wallet: string) {
  const rows = await db
    .select()
    .from(schema.walletAnalyticsSnapshots)
    .where(eq(schema.walletAnalyticsSnapshots.wallet, wallet))
    .orderBy(desc(schema.walletAnalyticsSnapshots.computedAt), desc(schema.walletAnalyticsSnapshots.id))
    .limit(1);
  return rows[0] ?? null;
}

export async function getLatestScoreSnapshot(db: Db, wallet: string, profileId?: string) {
  const rows = await db
    .select()
    .from(schema.walletScoreSnapshots)
    .where(
      profileId
        ? and(eq(schema.walletScoreSnapshots.wallet, wallet), eq(schema.walletScoreSnapshots.executionProfileId, profileId))
        : eq(schema.walletScoreSnapshots.wallet, wallet),
    )
    .orderBy(desc(schema.walletScoreSnapshots.computedAt), desc(schema.walletScoreSnapshots.id))
    .limit(1);
  return rows[0] ?? null;
}

export type ScoreSnapshotRow = NonNullable<Awaited<ReturnType<typeof getLatestScoreSnapshot>>>;
export type AnalyticsSnapshotRow = NonNullable<Awaited<ReturnType<typeof getLatestAnalyticsSnapshot>>>;

export function parseAnalytics(row: AnalyticsSnapshotRow): AnalyticsSnapshot {
  return row.analytics as unknown as AnalyticsSnapshot;
}

export type StoredScoreExplanation = ScoreExplanation & {
  band: string;
  confidence: string;
  capsApplied: string[];
  rawScore: number | null;
  adjustment: string | null;
  formulaVersion: string;
};

export function parseScores(row: ScoreSnapshotRow): {
  scores: Record<ScoreName, number>;
  results: Record<ScoreName, ScoreResult>;
  explanations: Record<string, StoredScoreExplanation>;
} {
  const input = row.inputSnapshot as { results?: Record<ScoreName, ScoreResult> };
  const results = (input.results ?? {}) as Record<ScoreName, ScoreResult>;
  return {
    scores: row.scores as Record<ScoreName, number>,
    results,
    explanations: (row.explanations ?? {}) as unknown as Record<string, StoredScoreExplanation>,
  };
}
