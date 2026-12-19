import { z } from "zod";
import { defineRoute, parseJsonBody, parseQuery } from "@/lib/api/guard";
import { listNotifications, markNotificationsRead, refreshNotifications } from "@/lib/services/notifications";

const querySchema = z.object({
  unreadOnly: z.union([z.enum(["1", "0", "true", "false"])]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const GET = defineRoute({}, async ({ db, user, req }) => {
  const q = parseQuery(req, querySchema);
  const unreadOnly = q.unreadOnly === "1" || q.unreadOnly === "true";
  return listNotifications(db, user.userId, { unreadOnly, limit: q.limit });
});

const postSchema = z.object({
  action: z.enum(["refresh", "mark_read"]),
  ids: z.array(z.string().uuid()).max(200).optional(),
  all: z.boolean().optional(),
});

export const POST = defineRoute({ bucket: "write" }, async ({ req, db, user }) => {
  const body = await parseJsonBody(req, postSchema);
  if (body.action === "mark_read") {
    const updated = await markNotificationsRead(db, user.userId, { ids: body.ids, all: body.all });
    return { updated, ...(await listNotifications(db, user.userId, { limit: 30 })) };
  }
  const refreshed = await refreshNotifications(db, user.userId);
  return { refreshed, ...(await listNotifications(db, user.userId, { limit: 30 })) };
});
