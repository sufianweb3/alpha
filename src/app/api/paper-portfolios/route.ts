import { z } from "zod";
import { defineRoute, parseJsonBody } from "@/lib/api/guard";
import { createPaperPortfolio, listPaperPortfolioSummaries } from "@/lib/services/paper";

export const GET = defineRoute({}, async ({ db, user }) => {
  const items = await listPaperPortfolioSummaries(db, user.userId);
  return {
    items,
    note: "Paper portfolios are private to your anonymous device. Forward portfolios only follow calls first observed after creation; hindsight-replay portfolios are explicitly labelled as backfilled.",
  };
});

const bodySchema = z.object({
  name: z.string().trim().max(80).optional(),
  profileId: z.string().trim().min(1).max(64).optional(),
  startingBalanceUsd: z.number().min(100).max(100_000_000).optional(),
  backfillHistory: z.boolean().optional(),
});

export const POST = defineRoute({ bucket: "write" }, async ({ req, db, user }) => {
  const body = await parseJsonBody(req, bodySchema);
  const portfolio = await createPaperPortfolio(db, user.userId, body);
  return { portfolio };
});
