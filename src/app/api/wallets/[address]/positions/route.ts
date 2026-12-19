import { z } from "zod";
import { defineRoute, parseQuery } from "@/lib/api/guard";
import { requireAddressParam } from "@/lib/api/schemas";
import { getWalletPositions } from "@/lib/services/wallets";

const querySchema = z.object({
  status: z.enum(["open", "closed", "all"]).optional(),
  outcome: z.enum(["winning", "losing", "all"]).optional(),
  token: z.string().trim().min(1).max(64).optional(),
  fromTs: z.coerce.number().int().min(0).optional(),
  toTs: z.coerce.number().int().min(0).optional(),
  sort: z.enum(["realized_desc", "first_entry_desc", "last_activity_desc", "cost_desc"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  cursor: z.string().max(500).optional(),
});

export const GET = defineRoute<{ address: string }>({}, async ({ db, params, req }) => {
  const address = requireAddressParam(params.address);
  const q = parseQuery(req, querySchema);
  return getWalletPositions(db, address, q);
});
