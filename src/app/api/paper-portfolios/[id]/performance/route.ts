import { defineRoute } from "@/lib/api/guard";
import { getPaperPortfolioPerformance, PaperError } from "@/lib/services/paper";

export const GET = defineRoute<{ id: string }>({}, async ({ db, user, params }) => {
  const perf = await getPaperPortfolioPerformance(db, user.userId, params.id);
  if (!perf) throw new PaperError("Paper portfolio not found for this device.", 404);
  return perf;
});
