import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { schema } from "@/lib/db";
import { parseBigIntString, priceToE12, tokenRawToUsdMicro } from "@/lib/math/decimal";
import { isValidSolanaAddress } from "@/lib/solana/address";
import type { Db } from "./runtime";
import { WatchlistError } from "./watchlist";

export const ALERT_RULE_TYPES = ["any_swap", "large_transfer", "cluster_accumulation", "liquidity_drop", "new_funding", "insider_launch"] as const;
export type AlertRuleType = (typeof ALERT_RULE_TYPES)[number];
export const ALERT_ENTITY_TYPES = ["wallet", "cluster", "token"] as const;
export type AlertEntityType = (typeof ALERT_ENTITY_TYPES)[number];

export const ALERT_RULE_LABELS: Record<AlertRuleType, string> = {
  any_swap: "Any call triggered by this entity",
  large_transfer: "Large transfer by / for this entity",
  cluster_accumulation: "Possible cluster accumulation activity",
  liquidity_drop: "Liquidity collapse / risk alert",
  new_funding: "New SOL funding received",
  insider_launch: "Insider-candidate launch activity",
};

export const NOTIFICATION_TYPE_LABELS: Record<string, string> = {
  tracked_wallet_call: "Tracked wallet",
  tracked_cluster_call: "Tracked cluster",
  tracked_token_call: "Tracked token",
  alert_rule: "Alert rule",
  tracking_started: "Tracking started",
};

// ---------------------------------------------------------------------------
// Alert rule CRUD
// ---------------------------------------------------------------------------
export interface AlertRuleInput {
  entityType: AlertEntityType;
  entityId: string;
  ruleType: AlertRuleType;
  threshold?: Record<string, unknown>;
  enabled?: boolean;
}

function validateRuleInput(input: Partial<AlertRuleInput>): asserts input is AlertRuleInput {
  if (!input.entityType || !ALERT_ENTITY_TYPES.includes(input.entityType)) throw new WatchlistError("entityType must be wallet, cluster or token.", 400);
  if (!input.ruleType || !ALERT_RULE_TYPES.includes(input.ruleType)) throw new WatchlistError(`ruleType must be one of: ${ALERT_RULE_TYPES.join(", ")}.`, 400);
  if (!input.entityId || typeof input.entityId !== "string") throw new WatchlistError("entityId is required.", 400);
  if ((input.entityType === "wallet" || input.entityType === "token") && !isValidSolanaAddress(input.entityId)) {
    throw new WatchlistError(`entityId must be a valid Solana address for ${input.entityType} alerts.`, 400);
  }
}

export async function upsertAlertRule(db: Db, userId: string, input: AlertRuleInput) {
  validateRuleInput(input);
  const threshold = input.threshold ?? {};
  const existing = await db
    .select()
    .from(schema.alertRules)
    .where(
      and(
        eq(schema.alertRules.userId, userId),
        eq(schema.alertRules.entityType, input.entityType),
        eq(schema.alertRules.entityId, input.entityId),
        eq(schema.alertRules.ruleType, input.ruleType),
      ),
    )
    .limit(1);
  if (existing.length > 0) {
    const updated = await db
      .update(schema.alertRules)
      .set({ threshold, enabled: input.enabled ?? true, updatedAt: new Date() })
      .where(eq(schema.alertRules.id, existing[0]!.id))
      .returning();
    return { rule: updated[0]!, created: false };
  }
  const inserted = await db
    .insert(schema.alertRules)
    .values({
      userId,
      entityType: input.entityType,
      entityId: input.entityId,
      ruleType: input.ruleType,
      threshold,
      enabled: input.enabled ?? true,
    })
    .returning();
  return { rule: inserted[0]!, created: true };
}

export async function listAlertRules(db: Db, userId: string) {
  const rows = await db.select().from(schema.alertRules).where(eq(schema.alertRules.userId, userId)).orderBy(desc(schema.alertRules.createdAt));
  return rows;
}

export async function patchAlertRule(
  db: Db,
  userId: string,
  id: string,
  patch: { enabled?: boolean; threshold?: Record<string, unknown>; ruleType?: AlertRuleType },
) {
  const existing = await db
    .select()
    .from(schema.alertRules)
    .where(and(eq(schema.alertRules.id, id), eq(schema.alertRules.userId, userId)))
    .limit(1);
  const rule = existing[0];
  if (!rule) throw new WatchlistError("Alert rule not found.", 404);
  if (patch.ruleType && !ALERT_RULE_TYPES.includes(patch.ruleType)) throw new WatchlistError("Invalid ruleType.", 400);
  const updated = await db
    .update(schema.alertRules)
    .set({
      enabled: patch.enabled ?? rule.enabled,
      threshold: patch.threshold ?? rule.threshold,
      ruleType: patch.ruleType ?? rule.ruleType,
      updatedAt: new Date(),
    })
    .where(eq(schema.alertRules.id, rule.id))
    .returning();
  return updated[0]!;
}

export async function deleteAlertRule(db: Db, userId: string, id: string): Promise<boolean> {
  const res = await db.delete(schema.alertRules).where(and(eq(schema.alertRules.id, id), eq(schema.alertRules.userId, userId))).returning({ id: schema.alertRules.id });
  return res.length > 0;
}

// ---------------------------------------------------------------------------
// Notification generation
// ---------------------------------------------------------------------------
export interface RefreshNotificationsResult {
  evaluatedUsers: number;
  inserted: number;
}

/** Refresh notifications for one user (or all users when userId is omitted). Idempotent via dedupeKey. */
export async function refreshNotifications(db: Db, userId?: string): Promise<RefreshNotificationsResult> {
  const users = userId
    ? await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.id, userId))
    : await db.select({ id: schema.users.id }).from(schema.users);
  let inserted = 0;
  for (const u of users) {
    const res = await refreshNotificationsForUser(db, u.id);
    inserted += res;
  }
  return { evaluatedUsers: users.length, inserted };
}

async function refreshNotificationsForUser(db: Db, userId: string): Promise<number> {
  const [walletWatch, clusterWatch, tokenWatch, rules, calls, clustersMembers, existingNotifs] = await Promise.all([
    db.select().from(schema.userWalletWatchlist).where(and(eq(schema.userWalletWatchlist.userId, userId), eq(schema.userWalletWatchlist.state, "active"))),
    db.select().from(schema.userClusterWatchlist).where(and(eq(schema.userClusterWatchlist.userId, userId), eq(schema.userClusterWatchlist.state, "active"))),
    db.select().from(schema.userTokenWatchlist).where(and(eq(schema.userTokenWatchlist.userId, userId), eq(schema.userTokenWatchlist.state, "active"))),
    db.select().from(schema.alertRules).where(and(eq(schema.alertRules.userId, userId), eq(schema.alertRules.enabled, true))),
    db.select().from(schema.calls).orderBy(desc(schema.calls.createdAtTs)).limit(500),
    db.select().from(schema.walletClusterMembers),
    db.select({ dedupeKey: schema.notifications.dedupeKey }).from(schema.notifications).where(eq(schema.notifications.userId, userId)),
  ]);
  const existingKeys = new Set(existingNotifs.map((n) => n.dedupeKey));
  const clusterOf = new Map(clustersMembers.map((m) => [m.wallet, m.clusterId]));
  const toInsert: Array<typeof schema.notifications.$inferInsert> = [];

  const push = (n: Omit<typeof schema.notifications.$inferInsert, "userId">) => {
    const key = `${userId}:${n.dedupeKey}`;
    if (existingKeys.has(n.dedupeKey)) return;
    if (toInsert.some((x) => x.dedupeKey === n.dedupeKey)) return;
    existingKeys.add(n.dedupeKey);
    void key;
    toInsert.push({ ...n, userId });
  };

  const callTitle = (c: typeof calls[number]) => `${c.callType.replace(/_/g, " ")} · $${c.tokenSymbol}`;
  const callBody = (c: typeof calls[number], prefix: string) =>
    `${prefix} ${c.triggerLabel} (${new Date(Number(c.createdAtTs) * 1000).toISOString().replace("T", " ").slice(0, 16)} UTC). Paper-only signal; not financial advice.`;

  // Tracked wallets, clusters and tokens: only calls observed at/after tracking started.
  for (const c of calls) {
    const created = Number(c.createdAtTs);
    const triggers = (c.triggerWallets ?? []) as Array<{ wallet: string; label?: string }>;
    const cClusters = (c.clusterIds ?? []) as string[];
    for (const w of walletWatch) {
      const startedTs = Math.floor(w.startedAt.getTime() / 1000);
      if (created < startedTs) continue;
      const hit = triggers.find((t) => t.wallet === w.wallet);
      if (!hit) continue;
      push({
        type: "tracked_wallet_call",
        title: callTitle(c),
        body: callBody(c, `Tracked wallet ${w.walletLabel ?? w.wallet.slice(0, 6)}: `),
        entityType: "wallet",
        entityId: w.wallet,
        evidence: { callId: c.id, callType: c.callType, status: c.status, triggerType: c.triggerType, trackedSinceTs: startedTs },
        dedupeKey: `call:${c.id}:tracked_wallet:${w.wallet}`,
        createdAt: new Date(),
      });
    }
    for (const cl of clusterWatch) {
      const startedTs = Math.floor(cl.startedAt.getTime() / 1000);
      if (created < startedTs) continue;
      if (!cClusters.includes(cl.clusterId)) continue;
      push({
        type: "tracked_cluster_call",
        title: callTitle(c),
        body: callBody(c, `Tracked cluster ${cl.clusterLabel ?? cl.clusterId}: `),
        entityType: "cluster",
        entityId: cl.clusterId,
        evidence: { callId: c.id, callType: c.callType, status: c.status, triggerType: c.triggerType, trackedSinceTs: startedTs },
        dedupeKey: `call:${c.id}:tracked_cluster:${cl.clusterId}`,
        createdAt: new Date(),
      });
    }
    for (const t of tokenWatch) {
      const startedTs = Math.floor(t.startedAt.getTime() / 1000);
      if (created < startedTs) continue;
      if (c.tokenMint !== t.mint) continue;
      push({
        type: "tracked_token_call",
        title: callTitle(c),
        body: callBody(c, `Tracked token $${t.symbol ?? c.tokenSymbol}: `),
        entityType: "token",
        entityId: t.mint,
        evidence: { callId: c.id, callType: c.callType, status: c.status, triggerType: c.triggerType, trackedSinceTs: startedTs },
        dedupeKey: `call:${c.id}:tracked_token:${t.mint}`,
        createdAt: new Date(),
      });
    }

    // Alert rules evaluated against calls.
    for (const rule of rules) {
      const ruleCreated = Math.floor(rule.createdAt.getTime() / 1000);
      if (created < ruleCreated && created < Math.floor((rule.updatedAt.getTime() - 60_000) / 1000)) continue;
      let matched = false;
      const ruleHitWallet = (wallet: string): boolean => {
        if (rule.entityType === "wallet") return wallet === rule.entityId;
        if (rule.entityType === "cluster") return clusterOf.get(wallet) === rule.entityId;
        return false;
      };
      const triggerWallets = triggers.map((t) => t.wallet);
      switch (rule.ruleType as AlertRuleType) {
        case "any_swap":
          matched =
            rule.entityType === "token"
              ? c.tokenMint === rule.entityId && triggers.length > 0
              : triggerWallets.some(ruleHitWallet) || (rule.entityType === "cluster" && cClusters.includes(rule.entityId));
          break;
        case "liquidity_drop":
          matched =
            c.triggerType === "liquidity_collapse" &&
            (rule.entityType === "token" ? c.tokenMint === rule.entityId : triggerWallets.some(ruleHitWallet) || cClusters.includes(rule.entityId));
          break;
        case "insider_launch":
          matched =
            ["insider_candidate_early_entry", "insider_cluster_launch_activity", "insider_candidate_distribution"].includes(c.triggerType) &&
            (rule.entityType === "token" ? c.tokenMint === rule.entityId : triggerWallets.some(ruleHitWallet) || cClusters.includes(rule.entityId));
          break;
        case "cluster_accumulation":
          matched =
            ["independent_traders_entry", "insider_cluster_launch_activity", "insider_candidate_early_entry", "tracked_trader_entry", "insider_candidate_distribution"].includes(c.triggerType) &&
            (rule.entityType === "cluster"
              ? cClusters.includes(rule.entityId) || triggerWallets.some(ruleHitWallet)
              : rule.entityType === "wallet"
                ? triggerWallets.includes(rule.entityId)
                : c.tokenMint === rule.entityId);
          break;
        default:
          matched = false;
      }
      if (!matched) continue;
      push({
        type: "alert_rule",
        title: `Alert · ${ALERT_RULE_LABELS[rule.ruleType as AlertRuleType]} · $${c.tokenSymbol}`,
        body: `${c.triggerLabel}. Trigger type: ${c.triggerType}; confidence: ${c.confidence}. ${c.callType === "risk_alert" ? "Risk alert — no paper entry." : "Paper-only call signal; not financial advice."}`,
        entityType: rule.entityType,
        entityId: rule.entityId,
        evidence: { callId: c.id, ruleId: rule.id, ruleType: rule.ruleType, callType: c.callType, triggerType: c.triggerType, threshold: rule.threshold },
        dedupeKey: `rule:${rule.id}:call:${c.id}`,
        createdAt: new Date(),
      });
    }
  }

  // Rule "new_funding": relationships with SOL funding to a wallet first observed after rule creation.
  const fundingRules = rules.filter((r) => r.ruleType === "new_funding" && r.entityType === "wallet");
  if (fundingRules.length > 0) {
    const rels = await db.select().from(schema.walletRelationships).where(inArray(schema.walletRelationships.toWallet, fundingRules.map((r) => r.entityId)));
    for (const rule of fundingRules) {
      const since = Math.floor(rule.createdAt.getTime() / 1000);
      for (const r of rels) {
        if (r.toWallet !== rule.entityId) continue;
        if (r.lastTs === null || Number(r.lastTs) < since) continue;
        push({
          type: "alert_rule",
          title: `Alert · New funding · ${r.toWallet.slice(0, 6)}…`,
          body: `${r.summary} First observed ${new Date(Number(r.firstTs ?? r.lastTs) * 1000).toISOString().slice(0, 10)}.`,
          entityType: "wallet",
          entityId: rule.entityId,
          evidence: { ruleId: rule.id, ruleType: rule.ruleType, relationshipType: r.type, confidence: r.confidence },
          dedupeKey: `rule:${rule.id}:funding:${r.id}`,
          createdAt: new Date(),
        });
      }
    }
  }

  // Rule "large_transfer": wallet / token transfers at/above threshold USD after rule creation.
  const transferRules = rules.filter((r) => r.ruleType === "large_transfer");
  if (transferRules.length > 0) {
    for (const rule of transferRules) {
      const since = Math.floor(rule.createdAt.getTime() / 1000);
      const minUsd = Number((rule.threshold as { minUsd?: number }).minUsd ?? 1_000);
      const events = await db
        .select()
        .from(schema.transactionEvents)
        .where(
          and(
            gte(schema.transactionEvents.blockTime, since),
            inArray(schema.transactionEvents.type, ["token_transfer_in", "token_transfer_out", "sol_transfer_in", "sol_transfer_out", "airdrop"]),
            rule.entityType === "wallet" ? eq(schema.transactionEvents.wallet, rule.entityId) : sql`true`,
          ),
        )
        .limit(200);
      for (const e of events) {
        if (rule.entityType === "token" && e.mint !== rule.entityId) continue;
        let usd = 0;
        if (e.mint && e.tokenAmountRaw && e.tokenDecimals !== null) {
          const price = e.priceUsd ?? e.solPriceUsd;
          if (price) {
            try {
              usd = Number(tokenRawToUsdMicro(parseBigIntString(e.tokenAmountRaw), priceToE12(price), e.tokenDecimals)) / 1e6;
            } catch {
              usd = 0;
            }
          }
        } else if (e.solLamports && e.solPriceUsd) {
          usd = (Number(e.solLamports) / 1e9) * Number(e.solPriceUsd);
        }
        if (usd < minUsd) continue;
        push({
          type: "alert_rule",
          title: `Alert · Large transfer ≈ $${Math.round(usd).toLocaleString("en-US")}`,
          body: `${e.type.replace(/_/g, " ")} involving ${e.wallet.slice(0, 6)}…${e.wallet.slice(-4)} at ${new Date(Number(e.blockTime) * 1000).toISOString().replace("T", " ").slice(0, 16)} UTC (threshold $${minUsd.toLocaleString("en-US")}).`,
          entityType: rule.entityType,
          entityId: rule.entityId,
          evidence: { ruleId: rule.id, ruleType: rule.ruleType, signature: e.signature, usd: Math.round(usd), threshold: minUsd },
          dedupeKey: `rule:${rule.id}:transfer:${e.signature}:${e.eventIndex}`,
          createdAt: new Date(),
        });
      }
    }
  }

  if (toInsert.length > 0) {
    await db.insert(schema.notifications).values(toInsert).onConflictDoNothing();
  }
  return toInsert.length;
}

export async function listNotifications(db: Db, userId: string, options: { unreadOnly?: boolean; limit?: number } = {}) {
  const limit = Math.max(1, Math.min(options.limit ?? 30, 100));
  const conds = [eq(schema.notifications.userId, userId)];
  if (options.unreadOnly) conds.push(isNull(schema.notifications.readAt));
  const rows = await db
    .select()
    .from(schema.notifications)
    .where(and(...conds))
    .orderBy(desc(schema.notifications.createdAt))
    .limit(limit);
  const unread = await db
    .select({ c: sql<number>`count(*)::int` })
    .from(schema.notifications)
    .where(and(eq(schema.notifications.userId, userId), isNull(schema.notifications.readAt)));
  return {
    items: rows.map((r) => ({
      id: r.id,
      type: r.type,
      typeLabel: NOTIFICATION_TYPE_LABELS[r.type] ?? r.type,
      title: r.title,
      body: r.body,
      entityType: r.entityType,
      entityId: r.entityId,
      evidence: r.evidence,
      createdAt: r.createdAt.toISOString(),
      readAt: r.readAt ? r.readAt.toISOString() : null,
      read: r.readAt !== null,
    })),
    unreadCount: Number(unread[0]?.c ?? 0),
  };
}

export async function markNotificationsRead(db: Db, userId: string, options: { ids?: string[]; all?: boolean }): Promise<number> {
  if (options.all) {
    const res = await db
      .update(schema.notifications)
      .set({ readAt: new Date() })
      .where(and(eq(schema.notifications.userId, userId), isNull(schema.notifications.readAt)))
      .returning({ id: schema.notifications.id });
    return res.length;
  }
  if (!options.ids || options.ids.length === 0) return 0;
  const res = await db
    .update(schema.notifications)
    .set({ readAt: new Date() })
    .where(and(eq(schema.notifications.userId, userId), inArray(schema.notifications.id, options.ids), isNull(schema.notifications.readAt)))
    .returning({ id: schema.notifications.id });
  return res.length;
}
