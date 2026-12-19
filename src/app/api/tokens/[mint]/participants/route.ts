import { defineRoute } from "@/lib/api/guard";
import { requireAddressParam } from "@/lib/api/schemas";
import { getTokenDetail } from "@/lib/services/tokens";
import { WalletError } from "@/lib/services/wallets";

export const GET = defineRoute<{ mint: string }>({}, async ({ db, params }) => {
  const mint = requireAddressParam(params.mint, "mint");
  const detail = await getTokenDetail(db, mint);
  if (!detail) throw new WalletError("Token mint was not found in the indexed dataset.", 404, "token_not_found");
  return {
    token: { mint: detail.token.mint, symbol: detail.token.symbol, name: detail.token.name },
    computedAt: detail.computedAt,
    dataSource: detail.dataSource,
    row: detail.row,
    participants: detail.row?.participants ?? [],
    note: "Participants are indexed wallets with observed activity in this token. Cluster counts are independent-cluster counts; multiple wallets in one cluster are not independent confirmation.",
  };
});
