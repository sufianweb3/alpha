import { z } from "zod";
import { defineRoute, parseJsonBody } from "@/lib/api/guard";
import { ALERT_RULE_TYPES, deleteAlertRule, patchAlertRule } from "@/lib/services/notifications";

const patchSchema = z.object({
  enabled: z.boolean().optional(),
  threshold: z.record(z.string(), z.unknown()).optional(),
  ruleType: z.enum(ALERT_RULE_TYPES).optional(),
});

export const PATCH = defineRoute<{ id: string }>({ bucket: "write" }, async ({ req, db, user, params }) => {
  const body = await parseJsonBody(req, patchSchema);
  const rule = await patchAlertRule(db, user.userId, params.id, body);
  return {
    rule: {
      id: rule.id,
      entityType: rule.entityType,
      entityId: rule.entityId,
      ruleType: rule.ruleType,
      threshold: rule.threshold,
      enabled: rule.enabled,
    },
  };
});

export const DELETE = defineRoute<{ id: string }>({ bucket: "write" }, async ({ db, user, params }) => {
  const deleted = await deleteAlertRule(db, user.userId, params.id);
  return { deleted, id: params.id };
});
