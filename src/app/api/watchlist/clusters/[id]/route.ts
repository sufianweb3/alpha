import { z } from "zod";
import { defineRoute } from "@/lib/api/guard";
import { removeClusterWatch } from "@/lib/services/watchlist";

const idSchema = z.string().uuid("Cluster id must be a UUID");

export const DELETE = defineRoute<{ id: string }>({ bucket: "write" }, async ({ db, user, params }) => {
  const parsed = idSchema.safeParse(params.id);
  if (!parsed.success) return { removed: false, clusterId: params.id, note: "Not a valid cluster id." };
  const removed = await removeClusterWatch(db, user.userId, parsed.data);
  return { removed, clusterId: parsed.data };
});
