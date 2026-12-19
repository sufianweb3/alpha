import { defineRoute } from "@/lib/api/guard";
import { requireAddressParam } from "@/lib/api/schemas";
import { removeTokenWatch } from "@/lib/services/watchlist";

export const DELETE = defineRoute<{ mint: string }>({ bucket: "write" }, async ({ db, user, params }) => {
  const mint = requireAddressParam(params.mint, "mint");
  const removed = await removeTokenWatch(db, user.userId, mint);
  return { removed, mint };
});
