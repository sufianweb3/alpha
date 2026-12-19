import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, or } from "drizzle-orm";
import { schema } from "@/lib/db";
import {
  PROFILE_DEFAULTS,
  SIMULATOR_VERSION,
  hashParams,
  normalizeProfileParams,
  runDelaySweep,
  simulateCopy,
  type DelaySweepPoint,
} from "@/lib/simulation/engine";
import type { SimulationProfileParams, SimulationResult } from "@/lib/domain/types";
import { getDataSourceStatus } from "@/lib/providers/registry";
import { computeWalletAnalysis } from "./analytics";
import { buildMarketLookup } from "./graph";
import { getProfile, listProfiles, PROFILE_IDS, toProfileRecord, type ProfileRecord } from "./profiles";
import { loadCoverageBase, loadTokens, loadWalletEvents, nowTs, type Db } from "./runtime";

export class SimulationError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "SimulationError";
    this.status = status;
  }
}

export { listProfiles };

/** Fields that identify a profile; users cannot change `id`, `kind` or `userId` through the API. */
export interface CustomProfileInput {
  name: string;
  description?: string;
  params: Partial<SimulationProfileParams>;
}

export async function createCustomProfile(db: Db, userId: string, input: CustomProfileInput): Promise<ProfileRecord> {
  const name = input.name.trim();
  if (name.length < 2 || name.length > 60) throw new SimulationError("Profile name must be 2–60 characters.", 400);
  // Validate param keys against the allowed set (unknown keys rejected, not silently dropped).
  const allowed = new Set(Object.keys(PROFILE_DEFAULTS));
  for (const key of Object.keys(input.params ?? {})) {
    if (!allowed.has(key)) throw new SimulationError(`Unknown profile parameter: ${key}`, 400);
  }
  const params = normalizeProfileParams({ ...PROFILE_DEFAULTS, ...input.params });
  const id = `custom_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const inserted = await db
    .insert(schema.simulationProfiles)
    .values({
      id,
      userId,
      name,
      kind: "custom",
      description: input.description?.slice(0, 500) ?? "User-defined paper execution profile.",
      params: params as unknown as Record<string, unknown>,
    })
    .returning();
  return toProfileRecord(inserted[0]!);
}

export async function updateCustomProfile(db: Db, userId: string, id: string, input: Partial<CustomProfileInput>): Promise<ProfileRecord> {
  const rows = await db.select().from(schema.simulationProfiles).where(eq(schema.simulationProfiles.id, id)).limit(1);
  const row = rows[0];
  if (!row) throw new SimulationError("Profile not found.", 404);
  if (row.kind !== "custom" || row.userId !== userId) throw new SimulationError("Only your own custom profiles can be modified; built-in profiles are read-only.", 403);
  const allowed = new Set(Object.keys(PROFILE_DEFAULTS));
  for (const key of Object.keys(input.params ?? {})) {
    if (!allowed.has(key)) throw new SimulationError(`Unknown profile parameter: ${key}`, 400);
  }
  const current = row.params as Partial<SimulationProfileParams>;
  const params = normalizeProfileParams({ ...PROFILE_DEFAULTS, ...current, ...(input.params ?? {}) });
  const updated = await db
    .update(schema.simulationProfiles)
    .set({
      name: input.name?.trim() ? input.name.trim().slice(0, 60) : row.name,
      description: input.description !== undefined ? input.description.slice(0, 500) : row.description,
      params: params as unknown as Record<string, unknown>,
      updatedAt: new Date(),
    })
    .where(eq(schema.simulationProfiles.id, id))
    .returning();
  return toProfileRecord(updated[0]!);
}

export async function deleteCustomProfile(db: Db, userId: string, id: string): Promise<boolean> {
  const rows = await db.select().from(schema.simulationProfiles).where(eq(schema.simulationProfiles.id, id)).limit(1);
  const row = rows[0];
  if (!row) return false;
  if (row.kind !== "custom" || row.userId !== userId) throw new SimulationError("Only your own custom profiles can be deleted; built-in profiles are read-only.", 403);
  const res = await db.delete(schema.simulationProfiles).where(eq(schema.simulationProfiles.id, id)).returning({ id: schema.simulationProfiles.id });
  return res.length > 0;
}

export async function listAvailableProfiles(db: Db, userId: string | null): Promise<ProfileRecord[]> {
  return listProfiles(db, userId);
}

export interface RunSimulationResult {
  runId: string;
  wallet: string;
  profile: { id: string; name: string; params: SimulationProfileParams; paramsHash: string; kind: string };
  result: SimulationResult;
  delaySweep: DelaySweepPoint[];
  dataSource: "synthetic" | "live";
  dataSourceLabel: string;
  computedAt: number;
  freshness: { analyticsComputedAt: number | null; coveragePct: number | null };
  notes: string[];
}

export async function runSimulationForWallet(
  db: Db,
  input: { wallet: string; profileId?: string; params?: Partial<SimulationProfileParams>; persist?: boolean; userId?: string | null },
): Promise<RunSimulationResult> {
  const now = nowTs();
  const status = getDataSourceStatus();
  let profile: ProfileRecord | null = null;
  let profileId = input.profileId ?? "standard";
  let profileName = "Standard follower";
  let params: SimulationProfileParams;
  let kind = "builtin";
  if (input.params) {
    const allowed = new Set(Object.keys(PROFILE_DEFAULTS));
    for (const key of Object.keys(input.params)) if (!allowed.has(key)) throw new SimulationError(`Unknown profile parameter: ${key}`, 400);
    params = normalizeProfileParams({ ...PROFILE_DEFAULTS, ...input.params });
    profileId = "ad_hoc";
    profileName = "Ad-hoc parameters";
    kind = "ad_hoc";
  } else {
    profile = await getProfile(db, profileId, input.userId ?? null);
    if (!profile) throw new SimulationError(`Simulation profile '${profileId}' was not found.`, 404);
    profileId = profile.id;
    profileName = profile.name;
    params = profile.params;
    kind = profile.kind;
  }

  const events = await loadWalletEvents(db, input.wallet);
  if (events.length === 0) {
    throw new SimulationError("No indexed events exist for this wallet. Scan the wallet before running a copy simulation.", 404);
  }
  const mints = [...new Set(events.map((e) => e.mint).filter((m): m is string => Boolean(m)))];
  const tokenMap = await loadTokens(db, mints);
  for (const mint of mints) {
    if (!tokenMap.has(mint)) {
      tokenMap.set(mint, { mint, symbol: `${mint.slice(0, 4)}…`, name: "Unresolved token", decimals: 6, launchTime: null });
    }
  }
  const minTs = Math.min(...events.map((e) => e.blockTime));
  const lookup = await buildMarketLookup(mints, minTs, now);
  const simInput = {
    wallet: input.wallet,
    events,
    tokens: tokenMap,
    prices: lookup,
    profileId,
    profileName,
    params,
    dataSource: status.mode,
    now,
  };
  const result = simulateCopy(simInput);
  const delaySweep = runDelaySweep(simInput);
  const paramsHash = hashParams(params);

  let runId = "";
  if (input.persist !== false) {
    const inserted = await db
      .insert(schema.simulationRuns)
      .values({
        wallet: input.wallet,
        profileId,
        profileName,
        profileParams: params as unknown as Record<string, unknown>,
        simulatorVersion: SIMULATOR_VERSION,
        dataSource: status.mode,
        paramsHash,
        endingEquityMicro: result.endingEquityMicro,
        netPnlMicro: result.netPnlMicro,
        results: { result, delaySweep } as unknown as Record<string, unknown>,
      })
      .returning({ id: schema.simulationRuns.id });
    runId = inserted[0]!.id;
  }

  const coverage = await loadCoverageBase(db, input.wallet);
  const comp = await computeWalletAnalysis(db, input.wallet, { profileId, profileParams: params, profileName });

  return {
    runId,
    wallet: input.wallet,
    profile: { id: profileId, name: profileName, params, paramsHash, kind },
    result,
    delaySweep,
    dataSource: status.mode,
    dataSourceLabel: status.label,
    computedAt: now,
    freshness: { analyticsComputedAt: comp.analytics.computedAt, coveragePct: comp.analytics.coverage.coveragePct },
    notes: [
      "Paper simulation only. No orders are placed, signed or broadcast.",
      `Simulator ${SIMULATOR_VERSION}: entries are attempted at first observable signal + detection delay + execution latency; modeled costs include slippage, DEX fees, AMM price impact, Solana base + priority fees, and deterministic simulated transaction failures.`,
      "Positions that cannot be exited because liquidity collapses are marked unexitable at zero realizable value rather than at the last quoted price.",
      result.params.sizingMode === "percent"
        ? `Sizing: ${result.params.percentEquity}% of current paper equity per entry, capped at ${result.params.maxPositionPctOfEquity}% per token, ${result.params.maxPortfolioExposurePct}% portfolio exposure, ${result.params.maxConcurrentPositions} concurrent positions.`
        : `Sizing: fixed $${result.params.orderSizeUsd} per entry, capped at ${result.params.maxPositionPctOfEquity}% per token, ${result.params.maxPortfolioExposurePct}% portfolio exposure, ${result.params.maxConcurrentPositions} concurrent positions.`,
    ],
  };
}

export async function listSimulationRuns(db: Db, options: { wallet?: string; limit?: number } = {}) {
  const limit = Math.max(1, Math.min(options.limit ?? 20, 50));
  const rows = options.wallet
    ? await db.select().from(schema.simulationRuns).where(eq(schema.simulationRuns.wallet, options.wallet)).orderBy(desc(schema.simulationRuns.createdAt)).limit(limit)
    : await db.select().from(schema.simulationRuns).orderBy(desc(schema.simulationRuns.createdAt)).limit(limit);
  return rows.map((r) => ({
    id: r.id,
    wallet: r.wallet,
    profileId: r.profileId,
    profileName: r.profileName,
    simulatorVersion: r.simulatorVersion,
    dataSource: r.dataSource,
    paramsHash: r.paramsHash,
    endingEquityMicro: String(r.endingEquityMicro),
    netPnlMicro: String(r.netPnlMicro),
    createdAt: r.createdAt.toISOString(),
  }));
}

export { PROFILE_IDS, isNull, or, and };
