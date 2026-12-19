import { z } from "zod";
import { defineRoute, parseQuery } from "@/lib/api/guard";
import { boolString, requireAddressParam } from "@/lib/api/schemas";
import { getWalletMetrics } from "@/lib/services/wallets";

const querySchema = z.object({ includeHistory: boolString.optional() });

export const GET = defineRoute<{ address: string }>({}, async ({ db, params, req }) => {
  const address = requireAddressParam(params.address);
  const q = parseQuery(req, querySchema);
  return getWalletMetrics(db, address, { includeHistory: q.includeHistory ?? false });
});
