import { z } from "zod";
import { defineRoute, parseQuery } from "@/lib/api/guard";
import { commaList } from "@/lib/api/schemas";
import { listCalls } from "@/lib/services/calls";
import { CALL_TYPES } from "@/lib/domain/types";

const querySchema = z.object({
  types: commaList.optional(),
  statuses: commaList.optional(),
  tokenMint: z.string().trim().min(32).max(44).optional(),
  triggerType: z.string().trim().min(1).max(64).optional(),
  confidence: commaList.optional(),
  fromTs: z.coerce.number().int().min(0).optional(),
  toTs: z.coerce.number().int().min(0).optional(),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  sort: z.enum(["newest", "oldest"]).optional(),
});

export const GET = defineRoute({}, async ({ db, req }) => {
  const q = parseQuery(req, querySchema);
  const types = q.types?.filter((t) => (CALL_TYPES as readonly string[]).includes(t));
  return listCalls(db, {
    types: types as (typeof CALL_TYPES)[number][] | undefined,
    statuses: q.statuses,
    tokenMint: q.tokenMint,
    triggerType: q.triggerType,
    confidence: q.confidence,
    fromTs: q.fromTs,
    toTs: q.toTs,
    cursor: q.cursor,
    limit: q.limit,
    sort: q.sort,
  });
});
