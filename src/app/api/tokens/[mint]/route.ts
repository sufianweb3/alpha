import { defineRoute } from "@/lib/api/guard";
import { requireAddressParam } from "@/lib/api/schemas";
import { getTokenDetail } from "@/lib/services/tokens";
import { WalletError } from "@/lib/services/wallets";

export const GET = defineRoute<{ mint: string }>({}, async ({ db, params }) => {
  const mint = requireAddressParam(params.mint, "mint");
  const detail = await getTokenDetail(db, mint);
  if (!detail) throw new WalletError("Token mint was not found in the indexed dataset. Scan a wallet that traded it first.", 404, "token_not_found");
  return detail;
});
