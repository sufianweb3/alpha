import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { schema } from "@/lib/db";
import { isValidSolanaAddress } from "@/lib/solana/address";
import type { AnalyticsSnapshot, TokenDiscoveryRow } from "@/lib/domain/types";
import { nowTs, type Db } from "./runtime";
import { computeTokenDiscovery } from "./tokens";
import { DEFAULT_PROFILE_ID } from "./profiles";

export type WatchSource = "explorer" | "leaderboard" | "alert" | "api" | "dashboard" | "insiders" | "top_coins" | "token_detail" | "calls";
export type WatchState = "active" | "paused" | "removed";

export class WatchlistError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "WatchlistError";
    this.status = status;
  }
}

const SOURCES: WatchSource[] = ["explorer", "leaderboard", "alert", "api", "dashboard", "insiders", "top_coins", "token_detail", "calls"];

export function normalizeSource(source: string | undefined, fallback: WatchSource): WatchSource {
  return SOURCES.includes(source as WatchSource) ? (source as WatchSource) : fallback;
}

// ---------------------------------------------------------------------------
// Wallet watchlist
// ---------------------------------------------------------------------------
export async function addWalletWatch(
  db: Db,
  userId: string,
  input: { wallet: string; walletLabel?: string | null; source?: string; notes?: string | null; alertSettings?: Record<string, unknown> },
) {
  const wallet = input.wallet.trim();
  if (!isValidSolanaAddress(wallet)) throw new WatchlistError("Invalid Solana wallet address.", 400);
  const source = normalizeSource(input.source, "api");
  const now = new Date();
  const existing = await db
    .select()
    .from(schema.userWalletWatchlist)
    .where(and(eq(schema.userWalletWatchlist.userId, userId), eq(schema.userWalletWatchlist.wallet, wallet)))
    .limit(1);
  if (existing.length > 0) {
    const row = existing[0]!;
    if (row.state === "removed") {
      // Re-adding restarts tracking from now; the UI explains tracking only monitors future activity.
      const updated = await db
        .update(schema.userWalletWatchlist)
        .set({
          state: "active",
          startedAt: now,
          source,
          walletLabel: input.walletLabel ?? row.walletLabel,
          notes: input.notes ?? row.notes,
          updatedAt: now,
        })
        .where(eq(schema.userWalletWatchlist.id, row.id))
        .returning();
      return { item: updated[0]!, created: true, reactivated: true };
    }
    const updated = await db
      .update(schema.userWalletWatchlist)
      .set({
        state: "active",
        walletLabel: input.walletLabel ?? row.walletLabel,
        notes: input.notes ?? row.notes,
        alertSettings: input.alertSettings ?? row.alertSettings,
        updatedAt: now,
      })
      .where(eq(schema.userWalletWatchlist.id, row.id))
      .returning();
    return { item: updated[0]!, created: false, reactivated: false };
  }
  const inserted = await db
    .insert(schema.userWalletWatchlist)
    .values({
      userId,
      wallet,
      walletLabel: input.walletLabel ?? null,
      source,
      state: "active",
      startedAt: now,
      notes: input.notes ?? null,
      alertSettings: input.alertSettings ?? {},
    })
    .returning();
  return { item: inserted[0]!, created: true, reactivated: false };
}

export async function updateWalletWatch(
  db: Db,
  userId: string,
  wallet: string,
  patch: { state?: "active" | "paused"; notes?: string | null; alertSettings?: Record<string, unknown>; walletLabel?: string | null },
) {
  const existing = await db
    .select()
    .from(schema.userWalletWatchlist)
    .where(and(eq(schema.userWalletWatchlist.userId, userId), eq(schema.userWalletWatchlist.wallet, wallet)))
    .limit(1);
  const row = existing[0];
  if (!row || row.state === "removed") throw new WatchlistError("Wallet is not on the watchlist.", 404);
  const updated = await db
    .update(schema.userWalletWatchlist)
    .set({
      state: patch.state ?? row.state,
      notes: patch.notes !== undefined ? patch.notes : row.notes,
      alertSettings: patch.alertSettings ?? row.alertSettings,
      walletLabel: patch.walletLabel !== undefined ? patch.walletLabel : row.walletLabel,
      updatedAt: new Date(),
    })
    .where(eq(schema.userWalletWatchlist.id, row.id))
    .returning();
  return updated[0]!;
}

export async function removeWalletWatch(db: Db, userId: string, wallet: string): Promise<boolean> {
  const res = await db
    .update(schema.userWalletWatchlist)
    .set({ state: "removed", updatedAt: new Date() })
    .where(and(eq(schema.userWalletWatchlist.userId, userId), eq(schema.userWalletWatchlist.wallet, wallet), inArray(schema.userWalletWatchlist.state, ["active", "paused"])))
    .returning({ id: schema.userWalletWatchlist.id });
  return res.length > 0;
}

// ---------------------------------------------------------------------------
// Cluster watchlist
// ---------------------------------------------------------------------------
export async function addClusterWatch(db: Db, userId: string, input: { clusterId: string; source?: string; notes?: string | null }) {
  const existing = await db
    .select()
    .from(schema.userClusterWatchlist)
    .where(and(eq(schema.userClusterWatchlist.userId, userId), eq(schema.userClusterWatchlist.clusterId, input.clusterId)))
    .limit(1);
  if (existing.length > 0) {
    const updated = await db
      .update(schema.userClusterWatchlist)
      .set({ state: "active", startedAt: new Date(), notes: input.notes ?? existing[0]!.notes })
      .where(eq(schema.userClusterWatchlist.id, existing[0]!.id))
      .returning();
    return { item: updated[0]!, created: false };
  }
  const inserted = await db
    .insert(schema.userClusterWatchlist)
    .values({
      userId,
      clusterId: input.clusterId,
      source: normalizeSource(input.source, "insiders"),
      state: "active",
      notes: input.notes ?? null,
    })
    .returning();
  return { item: inserted[0]!, created: true };
}

export async function removeClusterWatch(db: Db, userId: string, clusterId: string): Promise<boolean> {
  const res = await db
    .update(schema.userClusterWatchlist)
    .set({ state: "removed" })
    .where(and(eq(schema.userClusterWatchlist.userId, userId), eq(schema.userClusterWatchlist.clusterId, clusterId), inArray(schema.userClusterWatchlist.state, ["active", "paused"])))
    .returning({ id: schema.userClusterWatchlist.id });
  return res.length > 0;
}

// ---------------------------------------------------------------------------
// Token watchlist
// ---------------------------------------------------------------------------
function looksLikeMint(mint: string): boolean {
  return isValidSolanaAddress(mint);
}

export async function addTokenWatch(db: Db, userId: string, input: { mint: string; symbol?: string | null; source?: string; notes?: string | null }) {
  const mint = input.mint.trim();
  if (!looksLikeMint(mint)) throw new WatchlistError("Invalid token mint address.", 400);
  const existing = await db
    .select()
    .from(schema.userTokenWatchlist)
    .where(and(eq(schema.userTokenWatchlist.userId, userId), eq(schema.userTokenWatchlist.mint, mint)))
    .limit(1);
  if (existing.length > 0) {
    const updated = await db
      .update(schema.userTokenWatchlist)
      .set({ state: "active", startedAt: new Date(), symbol: input.symbol ?? existing[0]!.symbol, notes: input.notes ?? existing[0]!.notes })
      .where(eq(schema.userTokenWatchlist.id, existing[0]!.id))
      .returning();
    return { item: updated[0]!, created: false };
  }
  const inserted = await db
    .insert(schema.userTokenWatchlist)
    .values({
      userId,
      mint,
      symbol: input.symbol ?? null,
      source: normalizeSource(input.source, "top_coins"),
      state: "active",
      notes: input.notes ?? null,
    })
    .returning();
  return { item: inserted[0]!, created: true };
}

export async function removeTokenWatch(db: Db, userId: string, mint: string): Promise<boolean> {
  const res = await db
    .update(schema.userTokenWatchlist)
    .set({ state: "removed" })
    .where(and(eq(schema.userTokenWatchlist.userId, userId), eq(schema.userTokenWatchlist.mint, mint), inArray(schema.userTokenWatchlist.state, ["active", "paused"])))
    .returning({ id: schema.userTokenWatchlist.id });
  return res.length > 0;
}

// ---------------------------------------------------------------------------
// Combined view with enrichment
// ---------------------------------------------------------------------------
export interface WatchlistWalletItem {
  wallet: string;
  label: string | null;
  source: string;
  state: string;
  startedAt: string;
  notes: string | null;
  alertSettings: Record<string, unknown>;
  copyScore: number | null;
  tradingSkillScore: number | null;
  earlyLaunchScore: number | null;
  dataConfidenceScore: number | null;
  recommendationLabel: string | null;
  recommendation: string | null;
  clusterId: string | null;
  clusterLabel: string | null;
  lastActiveTs: number | null;
  coveragePct: number | null;
  realizedPnlMicro: string | null;
  closedTrades: number | null;
  computedAt: string | null;
  /**
   * Honest tracking boundary: only activity observed at/after startedAt is monitored while
   * tracked. Historical analytics shown alongside were computed from indexed history before
   * tracking began and were NOT monitored live.
   */
  trackedSinceTs: number;
  monitoredEventsSinceStart: number;
}

export async function getWatchlist(db: Db, userId: string) {
  const [walletRows, clusterRows, tokenRows, scoreRows, analyticsRows, walletMeta, clusterMeta, memberRows, callRows, eventCounts] = await Promise.all([
    db.select().from(schema.userWalletWatchlist).where(and(eq(schema.userWalletWatchlist.userId, userId), inArray(schema.userWalletWatchlist.state, ["active", "paused"]))).orderBy(desc(schema.userWalletWatchlist.startedAt)),
    db.select().from(schema.userClusterWatchlist).where(and(eq(schema.userClusterWatchlist.userId, userId), inArray(schema.userClusterWatchlist.state, ["active", "paused"]))).orderBy(desc(schema.userClusterWatchlist.startedAt)),
    db.select().from(schema.userTokenWatchlist).where(and(eq(schema.userTokenWatchlist.userId, userId), inArray(schema.userTokenWatchlist.state, ["active", "paused"]))).orderBy(desc(schema.userTokenWatchlist.startedAt)),
    db.select().from(schema.walletScoreSnapshots).where(eq(schema.walletScoreSnapshots.executionProfileId, DEFAULT_PROFILE_ID)).orderBy(desc(schema.walletScoreSnapshots.computedAt)),
    db.select().from(schema.walletAnalyticsSnapshots).orderBy(desc(schema.walletAnalyticsSnapshots.computedAt)),
    db.select().from(schema.solanaWallets),
    db.select().from(schema.walletClusters),
    db.select().from(schema.walletClusterMembers),
    db.select().from(schema.calls).orderBy(desc(schema.calls.createdAtTs)),
    db
      .select({ wallet: schema.transactionEvents.wallet, c: sql<number>`count(*)::int` })
      .from(schema.transactionEvents)
      .groupBy(schema.transactionEvents.wallet),
  ]);

  const scoreByWallet = new Map<string, (typeof scoreRows)[number]>();
  for (const r of scoreRows) if (!scoreByWallet.has(r.wallet)) scoreByWallet.set(r.wallet, r);
  const analyticsByWallet = new Map<string, AnalyticsSnapshot>();
  for (const r of analyticsRows) if (!analyticsByWallet.has(r.wallet)) analyticsByWallet.set(r.wallet, r.analytics as unknown as AnalyticsSnapshot);
  const walletInfo = new Map(walletMeta.map((w) => [w.address, w]));
  const clusterInfo = new Map(clusterMeta.map((c) => [c.id, c]));
  const clusterByWallet = new Map(memberRows.map((m) => [m.wallet, m.clusterId]));
  const eventsByWallet = new Map(eventCounts.map((e) => [e.wallet, Number(e.c)]));

  const wallets: WatchlistWalletItem[] = walletRows.map((r) => {
    const startedTs = Math.floor(r.startedAt.getTime() / 1000);
    const s = scoreByWallet.get(r.wallet);
    const a = analyticsByWallet.get(r.wallet);
    const scores = (s?.scores ?? {}) as Record<string, number>;
    const clusterId = clusterByWallet.get(r.wallet) ?? null;
    const meta = walletInfo.get(r.wallet);
    return {
      wallet: r.wallet,
      label: r.walletLabel ?? meta?.label ?? null,
      source: r.source,
      state: r.state,
      startedAt: r.startedAt.toISOString(),
      notes: r.notes,
      alertSettings: r.alertSettings ?? {},
      copyScore: s ? Number(scores.copyTrading ?? 0) : null,
      tradingSkillScore: s ? Number(scores.tradingSkill ?? 0) : null,
      earlyLaunchScore: s ? Number(scores.earlyLaunch ?? 0) : null,
      dataConfidenceScore: s ? Number(scores.dataConfidence ?? 0) : null,
      recommendationLabel: s?.recommendationLabel ?? null,
      recommendation: s?.recommendation ?? null,
      clusterId,
      clusterLabel: clusterId ? (clusterInfo.get(clusterId)?.label ?? null) : null,
      lastActiveTs: meta?.lastObservedTs ?? null,
      coveragePct: a?.coverage.coveragePct ?? null,
      realizedPnlMicro: a?.metrics.realizedPnlMicro ?? null,
      closedTrades: a?.metrics.closedTrades ?? null,
      computedAt: s ? s.computedAt.toISOString() : null,
      trackedSinceTs: startedTs,
      monitoredEventsSinceStart: 0,
    } as WatchlistWalletItem;
  });

  // New calls since tracking started that involve a tracked wallet/cluster/token.
  const callNotifications: Array<{
    callId: string;
    tokenSymbol: string;
    callType: string;
    triggerLabel: string;
    createdAt: number;
    matchedEntityType: "wallet" | "cluster" | "token";
    matchedEntityId: string;
  }> = [];
  const newestCallByWallet = new Map<string, number>();
  for (const c of callRows) {
    const created = Number(c.createdAtTs);
    const triggers = (c.triggerWallets ?? []) as Array<{ wallet: string }>;
    for (const r of walletRows) {
      const startedTs = Math.floor(r.startedAt.getTime() / 1000);
      if (created >= startedTs && triggers.some((t) => t.wallet === r.wallet)) {
        if (!newestCallByWallet.has(r.wallet)) newestCallByWallet.set(r.wallet, created);
        callNotifications.push({ callId: c.id, tokenSymbol: c.tokenSymbol, callType: c.callType, triggerLabel: c.triggerLabel, createdAt: created, matchedEntityType: "wallet", matchedEntityId: r.wallet });
      }
    }
    for (const r of clusterRows) {
      const startedTs = Math.floor(r.startedAt.getTime() / 1000);
      if (created >= startedTs && ((c.clusterIds ?? []) as string[]).includes(r.clusterId)) {
        callNotifications.push({ callId: c.id, tokenSymbol: c.tokenSymbol, callType: c.callType, triggerLabel: c.triggerLabel, createdAt: created, matchedEntityType: "cluster", matchedEntityId: r.clusterId });
      }
    }
    for (const r of tokenRows) {
      const startedTs = Math.floor(r.startedAt.getTime() / 1000);
      if (created >= startedTs && c.tokenMint === r.mint) {
        callNotifications.push({ callId: c.id, tokenSymbol: c.tokenSymbol, callType: c.callType, triggerLabel: c.triggerLabel, createdAt: created, matchedEntityType: "token", matchedEntityId: r.mint });
      }
    }
  }
  callNotifications.sort((a, b) => b.createdAt - a.createdAt);

  // Cluster enrichment
  const clusterWatch = clusterRows.map((r) => {
    const c = clusterInfo.get(r.clusterId);
    const members = memberRows.filter((m) => m.clusterId === r.clusterId).map((m) => m.wallet);
    const memberScores = members.map((m) => Number((scoreByWallet.get(m)?.scores as Record<string, number> | undefined)?.earlyLaunch ?? 0));
    const insights = members
      .map((m) => ({ wallet: m, label: walletInfo.get(m)?.label ?? m, copyScore: scoreByWallet.get(m) ? Number((scoreByWallet.get(m)!.scores as Record<string, number>).copyTrading ?? 0) : null, earlyLaunchScore: scoreByWallet.get(m) ? Number((scoreByWallet.get(m)!.scores as Record<string, number>).earlyLaunch ?? 0) : null }))
      .sort((a, b) => (b.earlyLaunchScore ?? 0) - (a.earlyLaunchScore ?? 0));
    return {
      clusterId: r.clusterId,
      label: c?.label ?? "Unknown / removed cluster",
      clusterLabel: c?.label ?? null,
      method: c?.method ?? null,
      confidence: c?.confidence ?? null,
      walletCount: c?.walletCount ?? members.length,
      summary: c?.summary ?? null,
      maxEarlyLaunchScore: memberScores.length > 0 ? Math.max(...memberScores) : null,
      avgEarlyLaunchScore: memberScores.length > 0 ? memberScores.reduce((a, b) => a + b, 0) / memberScores.length : null,
      members: insights,
      source: r.source,
      state: r.state,
      startedAt: r.startedAt.toISOString(),
      notes: r.notes,
      trackedSinceTs: Math.floor(r.startedAt.getTime() / 1000),
    };
  });

  // Token enrichment (compute discovery fresh; dataset is small in synthetic mode).
  const tokenDiscoveryMap = new Map<string, TokenDiscoveryRow>();
  const insiderMints = new Set<string>();
  if (tokenRows.length > 0) {
    const [top, insider] = await Promise.all([computeTokenDiscovery(db, "top_coins"), computeTokenDiscovery(db, "insider_coins")]);
    for (const row of [...top.items, ...insider.items]) tokenDiscoveryMap.set(row.mint, row);
    for (const row of insider.items) insiderMints.add(row.mint);
  }
  const tokenWatch = tokenRows.map((r) => {
    const row = tokenDiscoveryMap.get(r.mint) ?? null;
    return {
      mint: r.mint,
      symbol: r.symbol ?? row?.symbol ?? null,
      name: row?.name ?? null,
      source: r.source,
      state: r.state,
      startedAt: r.startedAt.toISOString(),
      notes: r.notes,
      trackedSinceTs: Math.floor(r.startedAt.getTime() / 1000),
      discovery: row,
      isInsiderCoin: insiderMints.has(r.mint),
    };
  });

  return {
    generatedAt: nowTs(),
    wallets,
    clusters: clusterWatch,
    tokens: tokenWatch,
    recentCallSignals: callNotifications.slice(0, 20),
    counts: { wallets: wallets.length, clusters: clusterWatch.length, tokens: tokenWatch.length },
  };
}

export function watchlistSummary(items: { wallets: number; clusters: number; tokens: number }): string {
  return `${items.wallets} wallet(s), ${items.clusters} cluster(s), ${items.tokens} token(s) tracked`;
}
