import { z } from "zod";
import { defineRoute, parseJsonBody } from "@/lib/api/guard";
import { requireAddressParam } from "@/lib/api/schemas";
import { removeWalletWatch, updateWalletWatch } from "@/lib/services/watchlist";

const patchSchema = z.object({
  state: z.enum(["active", "paused"]).optional(),
  notes: z.string().trim().max(2000).nullish(),
  walletLabel: z.string().trim().max(80).nullish(),
});

export const PATCH = defineRoute<{ address: string }>({ bucket: "write" }, async ({ req, db, user, params }) => {
  const address = requireAddressParam(params.address);
  const body = await parseJsonBody(req, patchSchema);
  const updated = await updateWalletWatch(db, user.userId, address, {
    state: body.state,
    notes: body.notes,
    walletLabel: body.walletLabel,
  });
  return {
    item: {
      id: updated.id,
      wallet: updated.wallet,
      walletLabel: updated.walletLabel,
      state: updated.state,
      startedAt: updated.startedAt.toISOString(),
      notes: updated.notes,
      alertSettings: updated.alertSettings,
    },
  };
});

export const DELETE = defineRoute<{ address: string }>({ bucket: "write" }, async ({ db, user, params }) => {
  const address = requireAddressParam(params.address);
  const removed = await removeWalletWatch(db, user.userId, address);
  return { removed, wallet: address };
});
