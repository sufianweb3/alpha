import { asc, eq, or, isNull } from "drizzle-orm";
import { schema } from "@/lib/db";
import type { SimulationProfileParams } from "@/lib/domain/types";
import { PROFILE_DEFAULTS, normalizeProfileParams, hashParams } from "@/lib/simulation/engine";
import type { Db } from "./runtime";

export const DEFAULT_PROFILE_ID = "standard";
export const PROFILE_IDS = ["conservative", "standard", "aggressive"] as const;

export interface ProfileRecord {
  id: string;
  userId: string | null;
  name: string;
  kind: "builtin" | "custom";
  description: string;
  params: SimulationProfileParams;
  paramsHash: string;
}

export const BUILTIN_PROFILES: Array<{ id: string; name: string; description: string; params: SimulationProfileParams }> = [
  {
    id: "conservative",
    name: "Conservative follower",
    description:
      "Fixed $100 paper orders, slower detection (10s + 3s latency), higher liquidity floor ($100k), tighter price-impact and impact-adjusted fill limits. Fewer fills, lower capacity risk.",
    params: normalizeProfileParams({
      ...PROFILE_DEFAULTS,
      sizingMode: "fixed",
      orderSizeUsd: 100,
      maxPositionPctOfEquity: 3,
      maxConcurrentPositions: 8,
      maxPortfolioExposurePct: 30,
      detectionDelaySec: 10,
      executionLatencySec: 3,
      slippageBps: 80,
      maxPriceImpactPct: 2,
      minLiquidityUsd: 100_000,
      minFillUsd: 50,
      maxOrderPctOfLiquidity: 0.3,
      stopLossPct: 30,
      takeProfitPct: 100,
      maxHoldingHours: 120,
    }),
  },
  {
    id: "standard",
    name: "Standard follower",
    description:
      "10% of paper equity per entry (capped at 25% per token and 75% portfolio exposure), 5s detection + 2s latency, $50k liquidity floor, 60 bps slippage, 30 bps DEX fee, 35% stop-loss, +120% take-profit, 7-day time stop.",
    params: normalizeProfileParams(PROFILE_DEFAULTS),
  },
  {
    id: "aggressive",
    name: "Aggressive follower",
    description:
      "20% of paper equity per entry (capped at 50% per token, full exposure), 2s + 1s latency, $25k liquidity floor, 40 bps slippage, wider stops (+/- 50% / +200%), 72h time stop. More fills and more risk.",
    params: normalizeProfileParams({
      ...PROFILE_DEFAULTS,
      percentEquity: 20,
      maxPositionPctOfEquity: 50,
      maxPortfolioExposurePct: 100,
      detectionDelaySec: 2,
      executionLatencySec: 1,
      slippageBps: 40,
      maxPriceImpactPct: 5,
      minLiquidityUsd: 25_000,
      minFillUsd: 100,
      maxOrderPctOfLiquidity: 1,
      stopLossPct: 50,
      takeProfitPct: 200,
      maxHoldingHours: 72,
    }),
  },
];

export async function seedFormulaAndProfiles(db: Db): Promise<void> {
  const { SCORE_FORMULA, SCORE_FORMULA_ID } = await import("@/lib/scoring/formula");
  await db
    .insert(schema.scoreFormulaVersions)
    .values({
      id: SCORE_FORMULA_ID,
      version: "1.0.0",
      description:
        "Initial explainable score formulas: 7-component Copy Trading score with caps, skill/risk/execution/early-launch/network/bot/data-confidence components, shrinkage adjustments.",
      config: SCORE_FORMULA as unknown as Record<string, unknown>,
      active: true,
    })
    .onConflictDoNothing({ target: schema.scoreFormulaVersions.id });
  for (const p of BUILTIN_PROFILES) {
    await db
      .insert(schema.simulationProfiles)
      .values({
        id: p.id,
        userId: null,
        name: p.name,
        kind: "builtin",
        description: p.description,
        params: p.params as unknown as Record<string, unknown>,
      })
      .onConflictDoUpdate({
        target: schema.simulationProfiles.id,
        set: {
          name: p.name,
          description: p.description,
          params: p.params as unknown as Record<string, unknown>,
          updatedAt: new Date(),
        },
      });
  }
}

export function toProfileRecord(row: typeof schema.simulationProfiles.$inferSelect): ProfileRecord {
  const params = normalizeProfileParams((row.params ?? {}) as Partial<SimulationProfileParams>);
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    kind: row.kind === "custom" ? "custom" : "builtin",
    description: row.description,
    params,
    paramsHash: hashParams(params),
  };
}

export async function listProfiles(db: Db, userId: string | null): Promise<ProfileRecord[]> {
  const rows = await db
    .select()
    .from(schema.simulationProfiles)
    .where(userId ? or(isNull(schema.simulationProfiles.userId), eq(schema.simulationProfiles.userId, userId)) : isNull(schema.simulationProfiles.userId))
    .orderBy(asc(schema.simulationProfiles.createdAt));
  // Builtin profiles first in a fixed order, then custom profiles.
  const builtinOrder = new Map(PROFILE_IDS.map((id, i) => [id, i] as const));
  return rows
    .map(toProfileRecord)
    .sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "builtin" ? -1 : 1;
      if (a.kind === "builtin") return (builtinOrder.get(a.id as never) ?? 99) - (builtinOrder.get(b.id as never) ?? 99);
      return a.name.localeCompare(b.name);
    });
}

export async function getProfile(db: Db, profileId: string, userId: string | null = null): Promise<ProfileRecord | null> {
  const rows = await db.select().from(schema.simulationProfiles).where(eq(schema.simulationProfiles.id, profileId)).limit(1);
  const row = rows[0];
  if (!row) return null;
  if (row.userId !== null && row.userId !== userId) return null;
  return toProfileRecord(row);
}
