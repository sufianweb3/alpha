import { z } from "zod";
import { defineRoute, parseQuery } from "@/lib/api/guard";
import { getCallPerformance } from "@/lib/services/calls";
import { CALL_TYPES } from "@/lib/domain/types";

const querySchema = z.object({
  fromTs: z.coerce.number().int().min(0).optional(),
  toTs: z.coerce.number().int().min(0).optional(),
  callType: z.enum(CALL_TYPES).optional(),
});

export const GET = defineRoute({}, async ({ db, req }) => {
  const q = parseQuery(req, querySchema);
  return getCallPerformance(db, q);
});
