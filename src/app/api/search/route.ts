import { z } from "zod";
import { defineRoute, parseQuery } from "@/lib/api/guard";
import { globalSearch } from "@/lib/services/wallets";

const querySchema = z.object({
  q: z.string().trim().min(1).max(80),
  limit: z.coerce.number().int().min(1).max(20).optional(),
});

export const GET = defineRoute({}, async ({ db, req }) => {
  const q = parseQuery(req, querySchema);
  return globalSearch(db, q.q, q.limit ?? 8);
});
