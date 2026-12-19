import { defineRoute } from "@/lib/api/guard";
import { getWatchlist } from "@/lib/services/watchlist";

export const GET = defineRoute({}, async ({ db, user }) => {
  return getWatchlist(db, user.userId);
});
