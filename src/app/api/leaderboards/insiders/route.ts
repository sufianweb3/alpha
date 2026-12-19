import { z } from "zod";
import { defineRoute, parseQuery } from "@/lib/api/guard";
import { getInsiderLeaderboard } from "@/lib/services/leaderboards";

const querySchema = z.object({
  minScore: z.coerce.number().min(0).max(100).optional(),
  minQualifyingLaunches: z.coerce.number().int().min(1).max(100).optional(),
  entityType: z.enum(["all", "wallet", "cluster"]).optional(),
  minConfidence: z.coerce.number().min(0).max(100).optional(),
  sort: z.enum(["insider_score", "qualifying_launches", "recent_activity"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).max(100000).optional(),
});

export const GET = defineRoute({}, async ({ db, req }) => {
  const q = parseQuery(req, querySchema);
  return getInsiderLeaderboard(db, q);
});
