import { randomUUID } from "node:crypto";
import { and, asc, eq, lte, sql } from "drizzle-orm";
import { schema } from "@/lib/db";
import type { Db } from "./runtime";

export const JOB_TYPES = ["wallet_scan", "rebuild_graph", "refresh_tokens", "generate_calls", "refresh_notifications", "refresh_wallet", "full_refresh"] as const;
export type JobType = (typeof JOB_TYPES)[number];

export const JOB_TYPE_DESCRIPTIONS: Record<JobType, string> = {
  wallet_scan: "Ingest a wallet's history and recompute its analytics/scores (same pipeline as POST /api/wallets/scan).",
  rebuild_graph: "Rebuild relationship edges, clusters and network summaries, then recompute wallet analytics and calls.",
  refresh_tokens: "Recompute insider-coins and top-coins discovery snapshots.",
  generate_calls: "Generate missing calls from current snapshots and re-evaluate call outcomes (append-only lifecycle).",
  refresh_notifications: "Evaluate watchlists and alert rules, generating deduplicated notifications.",
  refresh_wallet: "Recompute analytics and score snapshots for one wallet from already indexed events.",
  full_refresh: "Rebuild graph, recompute all wallet analytics/scores, regenerate calls and token discovery, refresh notifications.",
};

export interface EnqueueJobInput {
  type: JobType;
  payload?: Record<string, unknown>;
  dedupeKey?: string;
  runAfter?: Date;
  maxAttempts?: number;
}

export interface JobRow {
  id: string;
  type: string;
  dedupeKey: string;
  payload: Record<string, unknown>;
  status: string;
  attempts: number;
  maxAttempts: number;
  progress: number;
  step: string | null;
  runAfter: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function toJobRow(r: typeof schema.backgroundJobs.$inferSelect): JobRow {
  return { ...r, payload: r.payload ?? {} };
}

/**
 * Enqueue a background job. If a pending (queued/running) job with the same dedupe key exists it
 * is returned instead of inserting a duplicate. Completed/failed jobs never block a new run:
 * the dedupe key is suffixed so the unique index is preserved while a new job is created.
 */
export async function enqueueJob(db: Db, input: EnqueueJobInput): Promise<{ job: JobRow; deduped: boolean }> {
  const baseKey = input.dedupeKey ?? `${input.type}:${randomUUID()}`;
  const pending = await db
    .select()
    .from(schema.backgroundJobs)
    .where(and(eq(schema.backgroundJobs.dedupeKey, baseKey), sql`${schema.backgroundJobs.status} in ('queued','running')`))
    .limit(1);
  if (pending.length > 0) return { job: toJobRow(pending[0]!), deduped: true };

  const existingAny = await db.select({ id: schema.backgroundJobs.id }).from(schema.backgroundJobs).where(eq(schema.backgroundJobs.dedupeKey, baseKey)).limit(1);
  const dedupeKey = existingAny.length > 0 ? `${baseKey}#${randomUUID().slice(0, 8)}` : baseKey;
  const inserted = await db
    .insert(schema.backgroundJobs)
    .values({
      type: input.type,
      dedupeKey,
      payload: input.payload ?? {},
      status: "queued",
      maxAttempts: input.maxAttempts ?? 4,
      runAfter: input.runAfter ?? new Date(),
    })
    .returning();
  return { job: toJobRow(inserted[0]!), deduped: false };
}

/** Atomically claim the next due job. Stale running jobs (lease > 10 min) are re-queued first. */
export async function claimNextJob(db: Db): Promise<JobRow | null> {
  const now = new Date();
  const leaseCutoff = new Date(now.getTime() - 10 * 60_000);
  await db
    .update(schema.backgroundJobs)
    .set({ status: "queued", updatedAt: now, startedAt: null, lastError: "lease expired; re-queued" })
    .where(and(eq(schema.backgroundJobs.status, "running"), lte(schema.backgroundJobs.startedAt, leaseCutoff)));

  for (let attempt = 0; attempt < 5; attempt++) {
    const candidates = await db
      .select()
      .from(schema.backgroundJobs)
      .where(and(eq(schema.backgroundJobs.status, "queued"), lte(schema.backgroundJobs.runAfter, now)))
      .orderBy(asc(schema.backgroundJobs.createdAt))
      .limit(1);
    const candidate = candidates[0];
    if (!candidate) return null;
    const claimed = await db
      .update(schema.backgroundJobs)
      .set({ status: "running", startedAt: new Date(), attempts: candidate.attempts + 1, updatedAt: new Date(), step: "running" })
      .where(and(eq(schema.backgroundJobs.id, candidate.id), eq(schema.backgroundJobs.status, "queued")))
      .returning();
    if (claimed.length > 0) return toJobRow(claimed[0]!);
  }
  return null;
}

export class JobError extends Error {
  retryable: boolean;
  constructor(message: string, retryable = true) {
    super(message);
    this.name = "JobError";
    this.retryable = retryable;
  }
}

async function executeJob(db: Db, job: JobRow): Promise<Record<string, unknown>> {
  const payload = job.payload;
  switch (job.type as JobType) {
    case "refresh_tokens": {
      const { refreshTokenDiscovery } = await import("./tokens");
      const res = await refreshTokenDiscovery(db);
      return { insider: res.insider.items.length, top: res.top.items.length };
    }
    case "generate_calls": {
      const { refreshCalls } = await import("./calls");
      const res = await refreshCalls(db);
      return { generated: res.generated.generated, inserted: res.generated.inserted, evaluated: res.evaluated.evaluated };
    }
    case "refresh_notifications": {
      const { refreshNotifications } = await import("./notifications");
      const res = await refreshNotifications(db);
      return { evaluatedUsers: res.evaluatedUsers, inserted: res.inserted };
    }
    case "rebuild_graph": {
      const { rebuildGraphAndClusters } = await import("./graph");
      const { refreshAllWallets } = await import("./analytics");
      const { refreshCalls } = await import("./calls");
      const graph = await rebuildGraphAndClusters(db);
      const analyses = await refreshAllWallets(db);
      const calls = await refreshCalls(db);
      return { edges: graph.relationships.length, clusters: graph.clusters.length, wallets: analyses.length, callsInserted: calls.generated.inserted };
    }
    case "refresh_wallet": {
      const wallet = typeof payload.wallet === "string" ? payload.wallet : null;
      if (!wallet) throw new JobError("refresh_wallet payload requires wallet", false);
      const { refreshWallet } = await import("./analytics");
      const res = await refreshWallet(db, wallet);
      return { wallet, copyScore: res.scores.results.copyTrading.score };
    }
    case "wallet_scan": {
      const address = typeof payload.address === "string" ? payload.address : null;
      if (!address) throw new JobError("wallet_scan payload requires address", false);
      const { scanWallet } = await import("./scan");
      const res = await scanWallet(db, {
        address,
        userId: typeof payload.userId === "string" ? payload.userId : null,
        force: payload.force === true,
      });
      return { status: res.status, reused: res.reused, address: res.address };
    }
    case "full_refresh": {
      const { rebuildGraphAndClusters } = await import("./graph");
      const { refreshAllWallets } = await import("./analytics");
      const { refreshCalls } = await import("./calls");
      const { refreshTokenDiscovery } = await import("./tokens");
      const { refreshNotifications } = await import("./notifications");
      const graph = await rebuildGraphAndClusters(db);
      const analyses = await refreshAllWallets(db);
      const calls = await refreshCalls(db);
      const tokens = await refreshTokenDiscovery(db);
      const notifications = await refreshNotifications(db);
      return {
        edges: graph.relationships.length,
        wallets: analyses.length,
        callsInserted: calls.generated.inserted,
        callsEvaluated: calls.evaluated.evaluated,
        insiderCoins: tokens.insider.items.length,
        topCoins: tokens.top.items.length,
        notificationsInserted: notifications.inserted,
      };
    }
    default:
      throw new JobError(`Unknown job type: ${job.type}`, false);
  }
}

export async function runClaimedJob(db: Db, job: JobRow): Promise<JobRow> {
  try {
    const result = await executeJob(db, job);
    const updated = await db
      .update(schema.backgroundJobs)
      .set({ status: "done", progress: 100, step: "done", finishedAt: new Date(), updatedAt: new Date(), lastError: null, payload: { ...job.payload, _result: result } })
      .where(eq(schema.backgroundJobs.id, job.id))
      .returning();
    return toJobRow(updated[0]!);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const retryable = !(error instanceof JobError) || error.retryable;
    const exhausted = !retryable || job.attempts >= job.maxAttempts;
    const backoffMs = Math.min(15 * 60_000, 30_000 * Math.pow(2, Math.max(0, job.attempts - 1)));
    const updated = await db
      .update(schema.backgroundJobs)
      .set({
        status: exhausted ? "dead" : "queued",
        step: exhausted ? "failed" : "retry_scheduled",
        lastError: message.slice(0, 2000),
        runAfter: exhausted ? job.runAfter : new Date(Date.now() + backoffMs),
        finishedAt: exhausted ? new Date() : null,
        updatedAt: new Date(),
      })
      .where(eq(schema.backgroundJobs.id, job.id))
      .returning();
    return toJobRow(updated[0]!);
  }
}

export interface RunDueJobsResult {
  claimed: number;
  done: number;
  failed: number;
  results: Array<{ id: string; type: string; status: string; lastError: string | null; payload: Record<string, unknown> }>;
}

/** Claim and run up to `limit` due jobs (used by /api/jobs/run and tests). */
export async function runDueJobs(db: Db, limit = 5): Promise<RunDueJobsResult> {
  const result: RunDueJobsResult = { claimed: 0, done: 0, failed: 0, results: [] };
  for (let i = 0; i < Math.max(1, Math.min(limit, 25)); i++) {
    const job = await claimNextJob(db);
    if (!job) break;
    result.claimed += 1;
    const finished = await runClaimedJob(db, job);
    if (finished.status === "done") result.done += 1;
    else result.failed += 1;
    result.results.push({ id: finished.id, type: finished.type, status: finished.status, lastError: finished.lastError, payload: finished.payload });
  }
  return result;
}

export async function getJob(db: Db, id: string): Promise<JobRow | null> {
  const rows = await db.select().from(schema.backgroundJobs).where(eq(schema.backgroundJobs.id, id)).limit(1);
  return rows[0] ? toJobRow(rows[0]) : null;
}

export async function listJobs(db: Db, options: { status?: string; limit?: number } = {}): Promise<JobRow[]> {
  const limit = Math.max(1, Math.min(options.limit ?? 25, 100));
  const rows = options.status
    ? await db.select().from(schema.backgroundJobs).where(eq(schema.backgroundJobs.status, options.status)).orderBy(asc(schema.backgroundJobs.createdAt)).limit(limit)
    : await db.select().from(schema.backgroundJobs).orderBy(asc(schema.backgroundJobs.createdAt)).limit(limit);
  return rows.map(toJobRow);
}
