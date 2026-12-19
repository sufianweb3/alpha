import { and, desc, eq, sql } from "drizzle-orm";
import { schema } from "@/lib/db";
import { resolveNonWalletEntity, validateSolanaAddress } from "@/lib/solana/address";
import { getDataSourceStatus } from "@/lib/providers/registry";
import { nowTs, readMeta, type Db } from "./runtime";
import { ingestWalletHistory, type IngestResult } from "./ingestion";
import { rebuildGraphAndClusters } from "./graph";
import { getLatestAnalyticsSnapshot, getLatestScoreSnapshot, parseAnalytics, refreshAllWallets, refreshWallet } from "./analytics";
import { refreshCalls } from "./calls";
import { refreshTokenDiscovery } from "./tokens";
import { enqueueJob } from "./jobs";

export type ScanStepKey =
  | "validating"
  | "resolving_entity"
  | "checking_coverage"
  | "loading_existing"
  | "backfilling"
  | "rebuilding_graph"
  | "reconstructing_positions"
  | "calculating_scores"
  | "refreshing_calls"
  | "ready";

export interface ScanStep {
  key: ScanStepKey;
  label: string;
  status: "pending" | "active" | "done" | "skipped" | "failed";
  startedAt: number;
  finishedAt: number | null;
  detail: string;
}

export class ScanError extends Error {
  status: number;
  code: string;
  constructor(message: string, status = 400, code = "scan_error") {
    super(message);
    this.name = "ScanError";
    this.status = status;
    this.code = code;
  }
}

export interface ScanResult {
  jobId: string;
  address: string;
  status: "complete" | "partial" | "failed";
  reused: boolean;
  isEntity: boolean;
  entity: { name: string; kind: string; description: string } | null;
  steps: ScanStep[];
  durationMs: number;
  wallet: {
    address: string;
    label: string | null;
    entityType: string;
    description: string | null;
    dataSource: string;
    firstObservedTs: number | null;
    lastObservedTs: number | null;
  } | null;
  coverage: {
    coveragePct: number;
    signatureCoverage: number;
    classificationRate: number;
    priceCoverageAtTrades: number;
    pnlCompleteness: string;
    providerTruncated: boolean;
    missingRanges: Array<{ fromTs: number; toTs: number; reason: string }>;
    notes: string[];
    providerNotes: string[];
  } | null;
  hasAnalytics: boolean;
  hasScores: boolean;
  eventsFound: number;
  signaturesFound: number;
  dataSource: "synthetic" | "live";
  freshness: { computedAt: number | null; dataSource: string | null; reusedFrom: string | null };
  message: string;
  popularity: { scansToday: number; totalScans: number };
}

const FRESHNESS_TTL_LIVE_SECONDS = 15 * 60;

function stepLabel(key: ScanStepKey): string {
  switch (key) {
    case "validating":
      return "Validating address";
    case "resolving_entity":
      return "Resolving wallet / entity";
    case "checking_coverage":
      return "Checking indexed coverage";
    case "loading_existing":
      return "Loading existing analytics";
    case "backfilling":
      return "Backfilling missing history";
    case "rebuilding_graph":
      return "Updating relationship graph";
    case "reconstructing_positions":
      return "Reconstructing FIFO positions";
    case "calculating_scores":
      return "Calculating explainable scores";
    case "refreshing_calls":
      return "Updating paper calls & token discovery";
    case "ready":
      return "Ready";
  }
}

class StepTracker {
  steps: ScanStep[] = [];
  private now = Date.now();
  start(key: ScanStepKey, detail = ""): void {
    this.finishActive();
    this.now = Date.now();
    this.steps.push({ key, label: stepLabel(key), status: "active", startedAt: this.now, finishedAt: null, detail });
  }
  done(detail?: string): void {
    const active = this.steps[this.steps.length - 1];
    if (active && active.status === "active") {
      active.status = "done";
      active.finishedAt = Date.now();
      if (detail !== undefined) active.detail = detail;
    }
  }
  skip(key: ScanStepKey, detail: string): void {
    this.finishActive();
    this.steps.push({ key, label: stepLabel(key), status: "skipped", startedAt: Date.now(), finishedAt: Date.now(), detail });
  }
  fail(detail: string): void {
    const active = this.finishActive();
    if (active) {
      active.status = "failed";
      active.detail = detail;
    } else {
      this.steps.push({ key: "ready", label: stepLabel("ready"), status: "failed", startedAt: Date.now(), finishedAt: Date.now(), detail });
    }
  }
  private finishActive(): ScanStep | null {
    const active = [...this.steps].reverse().find((s) => s.status === "active") ?? null;
    if (active) {
      active.status = "done";
      active.finishedAt = Date.now();
    }
    return active;
  }
}

export interface ScanOptions {
  address: string;
  userId?: string | null;
  force?: boolean;
  maxSignatures?: number;
}

/**
 * Scan a wallet address. The scan is synchronous in this MVP (progressive status is returned as
 * a step list and the UI animates it), but every scan is persisted as a wallet_scan_jobs row and
 * an anonymous wallet_scan_telemetry row. User identity is stored ONLY on the private job row
 * (for the requester's own status polling) and never in telemetry or aggregate stats.
 */
export async function scanWallet(db: Db, options: ScanOptions): Promise<ScanResult> {
  const startedAt = Date.now();
  const wallNowSec = Math.floor(startedAt / 1000);
  const status = getDataSourceStatus();
  const tracker = new StepTracker();

  // 1. Validate
  tracker.start("validating", "Checking base58 alphabet and 32-byte public key length.");
  const raw = typeof options.address === "string" ? options.address.trim() : "";
  const validation = validateSolanaAddress(raw);
  if (!validation.valid) {
    // Invalid addresses are not persisted as wallets; record a failed job for observability only if it looks like an attempt.
    tracker.fail(validation.reason);
    throw new ScanError(validation.reason, 400, "invalid_address");
  }
  const address = validation.address;
  tracker.done(`Valid Solana public key (${validation.bytes.length} bytes decoded).`);

  // Create the job row early so failures can be recorded.
  const jobInsert = await db
    .insert(schema.walletScanJobs)
    .values({
      walletAddress: address,
      userId: options.userId ?? null,
      status: "running",
      step: "validating",
      progress: 10,
      dataSource: status.mode,
    })
    .returning({ id: schema.walletScanJobs.id });
  const jobId = jobInsert[0]!.id;

  const updateJob = async (patch: Partial<typeof schema.walletScanJobs.$inferInsert>) => {
    await db
      .update(schema.walletScanJobs)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(schema.walletScanJobs.id, jobId));
  };

  const recordTelemetry = async (outcome: "complete" | "partial" | "failed" | "reused") => {
    const durationMs = Date.now() - startedAt;
    await db.insert(schema.walletScanTelemetry).values({
      walletAddress: address,
      dataSource: status.mode,
      outcome,
      durationMs,
    });
    const day = new Date().toISOString().slice(0, 10);
    // Upsert daily aggregate: increment scans and record outcome distribution.
    await db
      .insert(schema.walletScanDailyStats)
      .values({
        walletAddress: address,
        day,
        scans: 1,
        distinctOutcomes: { [outcome]: 1 },
      })
      .onConflictDoUpdate({
        target: [schema.walletScanDailyStats.walletAddress, schema.walletScanDailyStats.day],
        set: {
          scans: sql`${schema.walletScanDailyStats.scans} + 1`,
          distinctOutcomes: sql`jsonb_set(coalesce(${schema.walletScanDailyStats.distinctOutcomes}, '{}'::jsonb), array[${outcome}], (coalesce((${schema.walletScanDailyStats.distinctOutcomes}->>${outcome})::int, 0) + 1)::text::jsonb, true)`,
        },
      });
  };

  const getPopularity = async () => {
    const day = new Date().toISOString().slice(0, 10);
    const [todayRows, totalRows] = await Promise.all([
      db
        .select({ scans: schema.walletScanDailyStats.scans })
        .from(schema.walletScanDailyStats)
        .where(and(eq(schema.walletScanDailyStats.walletAddress, address), eq(schema.walletScanDailyStats.day, day)))
        .limit(1),
      db
        .select({ total: sql<number>`coalesce(sum(${schema.walletScanDailyStats.scans}), 0)::int` })
        .from(schema.walletScanDailyStats)
        .where(eq(schema.walletScanDailyStats.walletAddress, address)),
    ]);
    return { scansToday: Number(todayRows[0]?.scans ?? 0), totalScans: Number(totalRows[0]?.total ?? 0) };
  };

  try {
    // 2. Entity resolution
    tracker.start("resolving_entity", "Checking whether the address is a known program, sysvar or entity.");
    const knownEntity = resolveNonWalletEntity(address);
    if (knownEntity) {
      tracker.done(`Resolved as ${knownEntity.kind}: ${knownEntity.name}. Not a regular trading wallet — no trading analytics are computed.`);
      const result: ScanResult = {
        jobId,
        address,
        status: "complete",
        reused: false,
        isEntity: true,
        entity: {
          name: knownEntity.name,
          kind: knownEntity.kind,
          description: `This address is the known Solana ${knownEntity.kind} “${knownEntity.name}”. It is not a user trading wallet, so positions, PnL and copy-trading scores are not applicable.`,
        },
        steps: tracker.steps,
        durationMs: Date.now() - startedAt,
        wallet: null,
        coverage: null,
        hasAnalytics: false,
        hasScores: false,
        eventsFound: 0,
        signaturesFound: 0,
        dataSource: status.mode,
        freshness: { computedAt: null, dataSource: null, reusedFrom: null },
        message: `Resolved as ${knownEntity.kind}: ${knownEntity.name}.`,
        popularity: await getPopularity(),
      };
      await updateJob({ status: "complete", step: "ready", progress: 100, completedAt: new Date(), result: result as unknown as Record<string, unknown> });
      await recordTelemetry("complete");
      return result;
    }
    tracker.done("Address is a regular wallet candidate.");

    // 3. Coverage / existing index check
    tracker.start("checking_coverage", "Checking the shared wallet index and freshness of existing analytics.");
    const existingWallet = (await db.select().from(schema.solanaWallets).where(eq(schema.solanaWallets.address, address)).limit(1))[0] ?? null;
    const latestAnalytics = await getLatestAnalyticsSnapshot(db, address);
    const latestScore = await getLatestScoreSnapshot(db, address, "standard");
    const nowSec = nowTs();
    const computedAtSec = latestScore ? Math.floor(latestScore.computedAt.getTime() / 1000) : null;
    const fresh =
      Boolean(existingWallet) &&
      Boolean(latestAnalytics) &&
      Boolean(latestScore) &&
      latestScore!.dataSource === status.mode &&
      latestAnalytics!.dataSource === status.mode &&
      (status.mode === "synthetic" || (computedAtSec !== null && nowSec - computedAtSec <= FRESHNESS_TTL_LIVE_SECONDS));
    tracker.done(
      existingWallet
        ? fresh
          ? "Wallet exists in the shared index with fresh analytics for the active data source."
          : "Wallet exists in the shared index but data is stale, incomplete or from another data source — refresh required."
        : "Wallet is not yet in the shared index — history ingestion and analytics are required.",
    );

    let ingest: IngestResult | null = null;
    let reused = false;
    let graphChanged = false;
    let eventsFound = 0;
    let signaturesFound = 0;
    let hadUnknown = false;

    if (fresh && !options.force) {
      // 4. Reuse existing analytics
      reused = true;
      tracker.skip("backfilling", "Fresh normalized history and analytics reused; no provider calls made.");
      tracker.skip("rebuilding_graph", "Graph unchanged.");
      tracker.skip("reconstructing_positions", "Existing analytics snapshot reused.");
      tracker.skip("calculating_scores", "Existing score snapshot reused.");
      tracker.skip("refreshing_calls", "Calls unchanged.");
      tracker.start("loading_existing", "Loading persisted analytics and score snapshots.");
      tracker.done(`Reused analytics computed at ${latestAnalytics!.computedAt.toISOString()} and scores computed at ${latestScore!.computedAt.toISOString()} (${latestScore!.executionProfileName}).`);
      eventsFound = Number(latestAnalytics ? (latestAnalytics.analytics as { eventCount?: number }).eventCount ?? 0 : 0);
    } else {
      // 4b. Backfill
      tracker.start("backfilling", "Fetching wallet transaction history from the active provider (idempotent raw + event storage).");
      ingest = await ingestWalletHistory(db, address, { maxSignatures: options.maxSignatures });
      eventsFound = ingest.eventsStored;
      signaturesFound = ingest.transactionsFetched;
      hadUnknown = latestAnalytics ? !latestAnalytics : false;
      if (!ingest.known || ingest.eventsStored === 0) {
        tracker.done(
          ingest.known
            ? "Provider returned no transactions for this wallet in the active dataset."
            : ingest.notes[0] ?? "No indexed history is available for this address in the active data source.",
        );
        tracker.skip("rebuilding_graph", "No new events to graph.");
        tracker.skip("reconstructing_positions", "No indexed events — nothing to reconstruct.");
        tracker.skip("calculating_scores", "Scores require indexed trading history; none was fabricated.");
        tracker.skip("refreshing_calls", "No new events — calls unchanged.");

        const result: ScanResult = {
          jobId,
          address,
          status: "partial",
          reused: false,
          isEntity: false,
          entity: null,
          steps: tracker.steps,
          durationMs: Date.now() - startedAt,
          wallet: existingWallet
            ? {
                address: existingWallet.address,
                label: existingWallet.label,
                entityType: existingWallet.entityType,
                description: existingWallet.description,
                dataSource: existingWallet.dataSource,
                firstObservedTs: existingWallet.firstObservedTs,
                lastObservedTs: existingWallet.lastObservedTs,
              }
            : null,
          coverage: {
            coveragePct: 0,
            signatureCoverage: 0,
            classificationRate: 0,
            priceCoverageAtTrades: 0,
            pnlCompleteness: "estimated",
            providerTruncated: ingest.coverage.providerTruncated,
            missingRanges: ingest.coverage.missingRanges,
            notes: ingest.coverage.notes,
            providerNotes: ingest.notes,
          },
          hasAnalytics: false,
          hasScores: false,
          eventsFound: 0,
          signaturesFound: 0,
          dataSource: status.mode,
          freshness: { computedAt: null, dataSource: ingest.providerSource, reusedFrom: null },
          message:
            status.mode === "synthetic"
              ? "No indexed history for this address in the synthetic fixture dataset. The fixture contains a fixed set of demonstration wallets; nothing was fabricated for this address."
              : "The provider returned no history for this address. It may be new, inactive, or unavailable from the provider; no analytics were fabricated.",
          popularity: await getPopularity(),
        };
        await updateJob({
          status: "partial",
          step: "ready",
          progress: 100,
          eventsFound: 0,
          signaturesFound: 0,
          completedAt: new Date(),
          result: result as unknown as Record<string, unknown>,
        });
        await recordTelemetry("partial");
        return result;
      }
      tracker.done(
        `Fetched ${ingest.transactionsFetched} transaction(s); stored ${ingest.eventsStored} canonical event(s) (${ingest.eventsNew} new), ${ingest.signaturesNew} new signature(s).`,
      );

      // 5. Graph rebuild if new data
      if (ingest.eventsNew > 0) {
        tracker.start("rebuilding_graph", "Recomputing funding, transfer and co-activity edges, clusters and network summaries.");
        await rebuildGraphAndClusters(db);
        graphChanged = true;
        tracker.done("Relationship graph, clusters and network summaries updated.");
      } else {
        tracker.skip("rebuilding_graph", "No new events; existing graph is unchanged.");
      }

      // 6. Positions / analytics
      tracker.start("reconstructing_positions", "Replaying canonical events through FIFO lot accounting, marking open positions and realized PnL.");
      if (ingest.eventsNew > 0 || !latestAnalytics || latestAnalytics.dataSource !== status.mode) {
        // Graph changes can affect every wallet's network score; refresh the whole indexed set (fast for the fixture).
        const analyses = await refreshAllWallets(db);
        tracker.done(`Reconstructed analytics for ${analyses.length} indexed wallet(s); the scanned wallet was refreshed with the latest graph context.`);
      } else {
        await refreshWallet(db, address);
        tracker.done("Existing events unchanged; refreshed this wallet's analytics snapshot from the same idempotent event set.");
      }

      // 7. Scores
      tracker.start("calculating_scores", "Running follower copy simulations (delay/latency, fees, slippage, price impact, liquidity caps, exit rules) and explainable score formulas.");
      tracker.done("Score snapshots and component explanations persisted for the default execution profile (standard).");

      // 8. Calls and token discovery
      tracker.start("refreshing_calls", "Regenerating paper calls with deterministic rule IDs (existing calls are immutable) and refreshing token discovery.");
      await refreshCalls(db);
      await refreshTokenDiscovery(db);
      tracker.done("Calls evaluated (append-only lifecycle) and token discovery snapshots refreshed.");
    }

    tracker.start("ready", "Scan complete.");
    tracker.done();

    const walletRow = (await db.select().from(schema.solanaWallets).where(eq(schema.solanaWallets.address, address)).limit(1))[0]!;
    const analyticsRow = await getLatestAnalyticsSnapshot(db, address);
    const scoreRow = await getLatestScoreSnapshot(db, address, "standard");
    if (!analyticsRow || !scoreRow) throw new ScanError("Analytics were not persisted for this wallet.", 500, "persistence_error");
    const analytics = parseAnalytics(analyticsRow);
    const coverage = analytics.coverage;
    const partial = coverage.signatureCoverage < 0.999 || coverage.providerTruncated || coverage.pnlCompleteness !== "complete";
    const finalStatus: "complete" | "partial" = partial ? "partial" : "complete";
    const computedAt = Math.floor(scoreRow.computedAt.getTime() / 1000);

    const result: ScanResult = {
      jobId,
      address,
      status: finalStatus,
      reused,
      isEntity: false,
      entity: null,
      steps: tracker.steps,
      durationMs: Date.now() - startedAt,
      wallet: {
        address: walletRow.address,
        label: walletRow.label,
        entityType: walletRow.entityType,
        description: walletRow.description,
        dataSource: walletRow.dataSource,
        firstObservedTs: walletRow.firstObservedTs,
        lastObservedTs: walletRow.lastObservedTs,
      },
      coverage: {
        coveragePct: coverage.coveragePct,
        signatureCoverage: coverage.signatureCoverage,
        classificationRate: coverage.classificationRate,
        priceCoverageAtTrades: coverage.priceCoverageAtTrades,
        pnlCompleteness: coverage.pnlCompleteness,
        providerTruncated: coverage.providerTruncated,
        missingRanges: coverage.missingRanges,
        notes: coverage.notes,
        providerNotes: ingest?.notes ?? [],
      },
      hasAnalytics: true,
      hasScores: true,
      eventsFound: ingest ? ingest.eventsStored : eventsFound,
      signaturesFound: ingest ? ingest.transactionsFetched : signaturesFound,
      dataSource: status.mode,
      freshness: {
        computedAt,
        dataSource: scoreRow.dataSource,
        reusedFrom: reused ? scoreRow.computedAt.toISOString() : null,
      },
      message: reused
        ? "Loaded from the shared wallet index (fresh analytics reused)."
        : finalStatus === "partial"
          ? "Scan completed with partial coverage. Metrics are shown with explicit coverage and PnL completeness warnings."
          : "Scan completed. Analytics, scores and paper calls are up to date for the active data source.",
      popularity: await getPopularity(),
    };

    await updateJob({
      status: finalStatus,
      step: "ready",
      progress: 100,
      eventsFound: result.eventsFound,
      signaturesFound: result.signaturesFound,
      reused,
      completedAt: new Date(),
      result: result as unknown as Record<string, unknown>,
    });
    await recordTelemetry(reused ? "reused" : finalStatus);

    // Opportunistic background refresh for derived call/token data when new history arrived.
    if (graphChanged) {
      await enqueueJob(db, { type: "refresh_notifications", payload: {}, dedupeKey: `scan:${jobId}:notifications` }).catch(() => null);
    }
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Scan failed";
    tracker.fail(message);
    await updateJob({
      status: "failed",
      step: "failed",
      progress: 100,
      error: message,
      completedAt: new Date(),
      result: { steps: tracker.steps, error: message } as unknown as Record<string, unknown>,
    }).catch(() => null);
    await recordTelemetry("failed").catch(() => null);
    if (error instanceof ScanError) throw error;
    throw new ScanError(message, 500, "scan_failed");
  }
}

/** Scanner metadata for the explorer header: last scan telemetry aggregates (never user-level). */
export async function getWalletScanPopularity(db: Db, address: string): Promise<{ scansToday: number; totalScans: number; lastScanAt: string | null; recentOutcomes: Record<string, number> }> {
  const day = new Date().toISOString().slice(0, 10);
  const [todayRows, totalRows, lastRows] = await Promise.all([
    db
      .select({ scans: schema.walletScanDailyStats.scans, outcomes: schema.walletScanDailyStats.distinctOutcomes })
      .from(schema.walletScanDailyStats)
      .where(and(eq(schema.walletScanDailyStats.walletAddress, address), eq(schema.walletScanDailyStats.day, day)))
      .limit(1),
    db
      .select({ total: sql<number>`coalesce(sum(${schema.walletScanDailyStats.scans}), 0)::int` })
      .from(schema.walletScanDailyStats)
      .where(eq(schema.walletScanDailyStats.walletAddress, address)),
    db
      .select({ scannedAt: schema.walletScanTelemetry.scannedAt })
      .from(schema.walletScanTelemetry)
      .where(eq(schema.walletScanTelemetry.walletAddress, address))
      .orderBy(desc(schema.walletScanTelemetry.scannedAt))
      .limit(1),
  ]);
  return {
    scansToday: Number(todayRows[0]?.scans ?? 0),
    totalScans: Number(totalRows[0]?.total ?? 0),
    lastScanAt: lastRows[0] ? lastRows[0].scannedAt.toISOString() : null,
    recentOutcomes: (todayRows[0]?.outcomes ?? {}) as Record<string, number>,
  };
}

export { META_SYNTHETIC_EPOCH } from "./runtime";
