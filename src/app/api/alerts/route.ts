import { z } from "zod";
import { defineRoute, parseJsonBody } from "@/lib/api/guard";
import { ALERT_ENTITY_TYPES, ALERT_RULE_TYPES, listAlertRules, upsertAlertRule } from "@/lib/services/notifications";

export const GET = defineRoute({}, async ({ db, user }) => {
  const rules = await listAlertRules(db, user.userId);
  return { items: rules, ruleTypes: ALERT_RULE_TYPES, entityTypes: ALERT_ENTITY_TYPES };
});

const bodySchema = z.object({
  entityType: z.enum(ALERT_ENTITY_TYPES),
  entityId: z.string().trim().min(1).max(64),
  ruleType: z.enum(ALERT_RULE_TYPES),
  threshold: z.record(z.string(), z.unknown()).optional(),
  enabled: z.boolean().optional(),
});

export const POST = defineRoute({ bucket: "write" }, async ({ req, db, user }) => {
  const body = await parseJsonBody(req, bodySchema);
  const res = await upsertAlertRule(db, user.userId, body);
  return {
    rule: {
      id: res.rule.id,
      entityType: res.rule.entityType,
      entityId: res.rule.entityId,
      ruleType: res.rule.ruleType,
      threshold: res.rule.threshold,
      enabled: res.rule.enabled,
      createdAt: res.rule.createdAt.toISOString(),
    },
    created: res.created,
  };
});
