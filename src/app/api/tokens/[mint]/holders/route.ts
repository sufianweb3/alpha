import { defineRoute } from "@/lib/api/guard";
import { requireAddressParam } from "@/lib/api/schemas";
import { getTokenDetail } from "@/lib/services/tokens";
import { WalletError } from "@/lib/services/wallets";

export const GET = defineRoute<{ mint: string }>({}, async ({ db, params }) => {
  const mint = requireAddressParam(params.mint, "mint");
  const detail = await getTokenDetail(db, mint);
  if (!detail) throw new WalletError("Token mint was not found in the indexed dataset.", 404, "token_not_found");
  return {
    token: { mint: detail.token.mint, symbol: detail.token.symbol, name: detail.token.name, decimals: detail.token.decimals, launchTime: detail.token.launchTime, poolReadyTime: detail.token.poolReadyTime, rugTime: detail.token.rugTime, dex: detail.token.dex },
    computedAt: detail.computedAt,
    dataSource: detail.dataSource,
    holders: detail.holders,
    note: "Holders are indexed wallets with a reconstructed position (open or closed) in this token. This is not the full on-chain holder set and does not include wallet balances outside the indexed dataset.",
  };
});
