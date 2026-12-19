import { defineRoute } from "@/lib/api/guard";
import { computeTokenDiscovery } from "@/lib/services/tokens";

export const GET = defineRoute({}, async ({ db }) => {
  return computeTokenDiscovery(db, "top_coins");
});
