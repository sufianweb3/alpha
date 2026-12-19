import { z } from "zod";
import { defineRoute, parseJsonBody } from "@/lib/api/guard";
import { addWalletWatch } from "@/lib/services/watchlist";

const bodySchema = z.object({
  wallet: z.string().trim().min(1).max(64),
  walletLabel: z.string().trim().max(80).nullish(),
  source: z.string().trim().max(32).optional(),
  notes: z.string().trim().max(2000).nullish(),
  alertSettings: z.record(z.string(), z.unknown()).optional(),
});

export const POST = defineRoute({ bucket: "write" }, async ({ req, db, user }) => {
  const body = await parseJsonBody(req, bodySchema);
  const res = await addWalletWatch(db, user.userId, {
    wallet: body.wallet,
    walletLabel: body.walletLabel ?? null,
    source: body.source,
    notes: body.notes ?? null,
    alertSettings: body.alertSettings,
  });
  return {
    item: {
      id: res.item.id,
      wallet: res.item.wallet,
      walletLabel: res.item.walletLabel,
      source: res.item.source,
      state: res.item.state,
      startedAt: res.item.startedAt.toISOString(),
      notes: res.item.notes,
      alertSettings: res.item.alertSettings,
    },
    created: res.created,
    reactivated: res.reactivated,
    trackingNote: "Tracking monitors future activity from startedAt. Historical analytics shown for this wallet were not monitored live before that time.",
  };
});
