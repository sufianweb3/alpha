import { z } from "zod";
import { defineRoute, parseQuery } from "@/lib/api/guard";
import { getTraderLeaderboard } from "@/lib/services/leaderboards";

const querySchema = z.object({
  profile: z.string().trim().min(1).max(64).optional(),
  period: z.enum(["24h", "7d", "30d", "90d", "all"]).optional(),
  minClosedTrades: z.coerce.number().int().min(1).max(1000).optional(),
  minRealizedPnl: z.coerce.number().min(-1e12).max(1e12).optional(),
  archetype: z.string().trim().min(1).max(64).optional(),
  minCopyScore: z.coerce.number().min(0).max(100).optional(),
  maxCopyScore: z.coerce.number().min(0).max(100).optional(),
  minRiskScore: z.coerce.number().min(0).max(100).optional(),
  token: z.string().trim().min(1).max(64).optional(),
  dex: z.string().trim().min(1).max(64).optional(),
  excludeLowConfidence: z.union([z.boolean(), z.enum(["1", "0", "true", "false"])]).optional(),
  excludeNonCopyable: z.union([z.boolean(), z.enum(["1", "0", "true", "false"])]).optional(),
  sort: z
    .enum(["copyability", "historical_skill", "realized_pnl", "win_rate", "profit_factor", "closed_trades", "max_drawdown", "data_confidence", "simulated_return"])
    .optional(),
  dir: z.enum(["asc", "desc"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).max(100000).optional(),
});

const truthy = (v: unknown) => v === true || v === "1" || v === "true";

export const GET = defineRoute({}, async ({ db, req }) => {
  const q = parseQuery(req, querySchema);
  return getTraderLeaderboard(db, {
    profileId: q.profile,
    period: q.period,
    minClosedTrades: q.minClosedTrades,
    minRealizedPnlUsd: q.minRealizedPnl,
    archetype: q.archetype,
    minCopyScore: q.minCopyScore,
    maxCopyScore: q.maxCopyScore,
    minRiskScore: q.minRiskScore,
    token: q.token,
    dex: q.dex,
    excludeLowConfidence: truthy(q.excludeLowConfidence),
    excludeNonCopyable: truthy(q.excludeNonCopyable),
    sort: q.sort,
    sortDir: q.dir,
    limit: q.limit,
    offset: q.offset,
  });
});
