import { z } from "zod";
import { defineRoute, parseJsonBody } from "@/lib/api/guard";
import { addClusterWatch } from "@/lib/services/watchlist";

const bodySchema = z.object({
  clusterId: z.string().uuid("clusterId must be a UUID"),
  source: z.string().trim().max(32).optional(),
  notes: z.string().trim().max(2000).nullish(),
});

export const POST = defineRoute({ bucket: "write" }, async ({ req, db, user }) => {
  const body = await parseJsonBody(req, bodySchema);
  const res = await addClusterWatch(db, user.userId, { clusterId: body.clusterId, source: body.source, notes: body.notes ?? null });
  return {
    item: { id: res.item.id, clusterId: res.item.clusterId, source: res.item.source, state: res.item.state, startedAt: res.item.startedAt.toISOString(), notes: res.item.notes },
    created: res.created,
    trackingNote: "Tracking a cluster monitors future calls that involve any wallet currently in the cluster, from startedAt onward.",
  };
});
