import { z } from "zod";
import { defineRoute, parseQuery } from "@/lib/api/guard";
import { commaList, requireAddressParam } from "@/lib/api/schemas";
import { getWalletEvents } from "@/lib/services/wallets";

const querySchema = z.object({
  types: commaList.optional(),
  group: z.enum(["trade", "transfer", "liquidity", "other", "all"]).optional(),
  mint: z.string().trim().min(1).max(64).optional(),
  dex: z.string().trim().min(1).max(64).optional(),
  fromTs: z.coerce.number().int().min(0).optional(),
  toTs: z.coerce.number().int().min(0).optional(),
  minNotionalUsd: z.coerce.number().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  cursor: z.string().max(500).optional(),
});

export const GET = defineRoute<{ address: string }>({}, async ({ db, params, req }) => {
  const address = requireAddressParam(params.address);
  const q = parseQuery(req, querySchema);
  return getWalletEvents(db, address, q);
});
