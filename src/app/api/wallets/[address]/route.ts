import { defineRoute } from "@/lib/api/guard";
import { requireAddressParam } from "@/lib/api/schemas";
import { getWalletOverview } from "@/lib/services/wallets";

export const GET = defineRoute<{ address: string }>({}, async ({ db, user, params }) => {
  const address = requireAddressParam(params.address);
  return getWalletOverview(db, address, user.userId || null);
});
