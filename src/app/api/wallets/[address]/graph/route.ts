import { z } from "zod";
import { defineRoute, parseQuery } from "@/lib/api/guard";
import { requireAddressParam } from "@/lib/api/schemas";
import { getWalletGraphData } from "@/lib/services/wallets";

const querySchema = z.object({ depth: z.coerce.number().int().min(1).max(2).optional() });

export const GET = defineRoute<{ address: string }>({}, async ({ db, params, req }) => {
  const address = requireAddressParam(params.address);
  const q = parseQuery(req, querySchema);
  return getWalletGraphData(db, address, q.depth ?? 1);
});
