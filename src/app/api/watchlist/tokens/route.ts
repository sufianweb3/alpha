import { z } from "zod";
import { defineRoute, parseJsonBody } from "@/lib/api/guard";
import { addTokenWatch } from "@/lib/services/watchlist";

const bodySchema = z.object({
  mint: z.string().trim().min(32).max(44),
  symbol: z.string().trim().max(20).nullish(),
  source: z.string().trim().max(32).optional(),
  notes: z.string().trim().max(2000).nullish(),
});

export const POST = defineRoute({ bucket: "write" }, async ({ req, db, user }) => {
  const body = await parseJsonBody(req, bodySchema);
  const res = await addTokenWatch(db, user.userId, { mint: body.mint, symbol: body.symbol ?? null, source: body.source, notes: body.notes ?? null });
  return {
    item: { id: res.item.id, mint: res.item.mint, symbol: res.item.symbol, source: res.item.source, state: res.item.state, startedAt: res.item.startedAt.toISOString(), notes: res.item.notes },
    created: res.created,
    trackingNote: "Tracking a token monitors future calls for this mint from startedAt onward. It is not a safety, price or purchase endorsement.",
  };
});
