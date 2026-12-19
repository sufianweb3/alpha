import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { and, eq, getTableColumns, sql } from "drizzle-orm";

import { closeDb, getDb, schema, type Database } from "@/lib/db";
import { resetBootstrapCache, ensureAppReady, type BootstrapResult } from "@/lib/services/bootstrap";
import { getDataSourceStatus } from "@/lib/providers/registry";
import {
  configureSyntheticWorld,
  getSyntheticWorld,
  resetSyntheticWorldCache,
  syntheticAddress,
} from "@/lib/providers/synthetic/world";
import { resetRateLimits } from "@/lib/api/guard";
import { ensureUser, isUuid, newDeviceId } from "@/lib/services/identity";
import { ingestWalletHistory, countWalletSignatures } from "@/lib/services/ingestion";
import { ScanError, scanWallet, getWalletScanPopularity } from "@/lib/services/scan";
import {
  getWalletCoverage,
  getWalletEvents,
  getWalletGraphData,
  getWalletOverview,
  getWalletPositions,
  globalSearch,
} from "@/lib/services/wallets";
import {
  evaluateCalls,
  generateCalls,
  getCallDetail,
  getCallPerformance,
  listCalls,
  refreshCalls,
} from "@/lib/services/calls";
import {
  addClusterWatch,
  addTokenWatch,
  addWalletWatch,
  getWatchlist,
  removeWalletWatch,
  updateWalletWatch,
} from "@/lib/services/watchlist";
import {
  listAlertRules,
  listNotifications,
  markNotificationsRead,
  refreshNotifications,
  upsertAlertRule,
} from "@/lib/services/notifications";
import {
  createPaperPortfolio,
  deletePaperPortfolio,
  getPaperPortfolioPerformance,
  listPaperPortfolioSummaries,
  updatePaperPortfolio,
} from "@/lib/services/paper";
import {
  claimNextJob,
  enqueueJob,
  getJob,
  listJobs,
  runClaimedJob,
  runDueJobs,
} from "@/lib/services/jobs";
import { getInsiderLeaderboard, getTraderLeaderboard } from "@/lib/services/leaderboards";
import { computeTokenDiscovery, getLatestTokenSnapshot, getTokenDetail } from "@/lib/services/tokens";

import { POST as scanPost } from "@/app/api/wallets/scan/route";
import { GET as meGet } from "@/app/api/me/route";
import { GET as watchlistGet } from "@/app/api/watchlist/route";
import { POST as watchWalletPost } from "@/app/api/watchlist/wallets/route";
import { DELETE as watchWalletDelete, PATCH as watchWalletPatch } from "@/app/api/watchlist/wallets/[address]/route";
import { GET as callsGet } from "@/app/api/calls/route";
import { GET as callDetailGet } from "@/app/api/calls/[id]/route";
import { GET as walletGet } from "@/app/api/wallets/[address]/route";
import { GET as tradersGet } from "@/app/api/leaderboards/traders/route";
import { GET as topCoinsGet } from "@/app/api/tokens/top-coins/route";
import { GET as paperListGet, POST as paperPost } from "@/app/api/paper-portfolios/route";
import { GET as paperPerfGet } from "@/app/api/paper-portfolios/[id]/performance/route";
import { GET as profilesGet } from "@/app/api/simulations/profiles/route";

let tmpDir = "";
let db: Database;
let boot: BootstrapResult;
let savedEnv: Record<string, string | undefined> = {};
let orionAddress = "";
let gapAddress = "";
let vegaAddress = "";
let alphaMint = "";
let alphaSymbol = "";
let betaMint = "";
let anchor = 0;

const VALID_MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

async function countRows(table: unknown): Promise<number> {
  const rows = await db.select({ c: sql<number>`count(*)::int` }).from(table as never);
  return Number((rows[0] as unknown as { c?: number } | undefined)?.c ?? 0);
}

async function countEventsForWallet(wallet: string): Promise<number> {
  const rows = await db
    .select({ c: sql<number>`count(*)::int` })
    .from(schema.transactionEvents)
    .where(eq(schema.transactionEvents.wallet, wallet));
  return Number(rows[0]?.c ?? 0);
}

function apiJson(method: string, url: string, body?: unknown, cookie?: string): NextRequest {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (cookie) headers.cookie = cookie;
  return new NextRequest(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

function deviceCookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  const match = /ah_device=([^;]+)/.exec(raw);
  expect(match, `expected ah_device cookie in '${raw}'`).not.toBeNull();
  return `ah_device=${match![1]}`;
}

beforeAll(async () => {
  savedEnv = {
    PGDATA_DIR: process.env.PGDATA_DIR,
    DATABASE_URL: process.env.DATABASE_URL,
    DATA_SOURCE: process.env.DATA_SOURCE,
    HELIUS_API_KEY: process.env.HELIUS_API_KEY,
    BIRDEYE_API_KEY: process.env.BIRDEYE_API_KEY,
  };
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alpha-hunter-itest-"));
  process.env.PGDATA_DIR = tmpDir;
  delete process.env.DATABASE_URL;
  process.env.DATA_SOURCE = "";
  process.env.HELIUS_API_KEY = "";
  process.env.BIRDEYE_API_KEY = "";
  resetBootstrapCache();
  resetSyntheticWorldCache();
  resetRateLimits();

  boot = await ensureAppReady();
  db = await getDb();
  const world = getSyntheticWorld();
  anchor = world.anchor;
  orionAddress = world.walletByName.get("orion")!.address;
  gapAddress = world.walletByName.get("gap")!.address;
  vegaAddress = world.walletByName.get("vega")!.address;
  alphaMint = world.tokenByKey.get("alpha")!.mint;
  alphaSymbol = world.tokenByKey.get("alpha")!.symbol;
  betaMint = world.tokenByKey.get("beta")!.mint;
}, 180_000);

afterAll(async () => {
  try {
    await closeDb();
  } catch {
    // best effort
  }
  resetBootstrapCache();
  resetSyntheticWorldCache();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  if (tmpDir) {
    for (let i = 0; i < 3; i++) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  }
});

describe("bootstrap and synthetic fixture seeding", () => {
  it(
    "seeds the deterministic synthetic world, analytics, graph, calls and token snapshots into a fresh database",
    async () => {
      expect(boot.dataSource).toBe("synthetic");
      expect(boot.seededSynthetic).toBe(true);
      expect(boot.graphRebuilt).toBe(true);
      expect(boot.walletsScored).toBe(21);
      expect(boot.events).toBe(988);
      expect(anchor).toBe(boot.epoch);

      const status = getDataSourceStatus();
      expect(status.mode).toBe("synthetic");
      expect(status.liveAvailable).toBe(false);
      expect(status.disclaimer).toMatch(/not live on-chain or market data/i);

      expect(await countRows(schema.tokenMints)).toBe(14);
      expect(await countRows(schema.solanaWallets)).toBe(21);
      expect(await countRows(schema.transactionEvents)).toBe(988);
      expect(await countRows(schema.walletAnalyticsSnapshots)).toBe(21);
      expect(await countRows(schema.walletScoreSnapshots)).toBe(21);
      expect(await countRows(schema.walletRelationships)).toBeGreaterThan(0);
      expect(await countRows(schema.walletClusters)).toBeGreaterThan(0);
      expect(await countRows(schema.calls)).toBeGreaterThanOrEqual(20);
      expect(await countRows(schema.callEvents)).toBeGreaterThan(0);
      expect(await countRows(schema.tokenMetricsSnapshots)).toBe(2);
      // No users or user-owned rows are fabricated at boot.
      expect(await countRows(schema.users)).toBe(0);
      expect(await countRows(schema.userWalletWatchlist)).toBe(0);

      // A second ready check is a no-op with the cached bootstrap.
      const again = await ensureAppReady();
      expect(again.epoch).toBe(boot.epoch);
      expect(await countRows(schema.walletScoreSnapshots)).toBe(21);
    },
    60_000,
  );
});

describe("wallet ingestion, scanning and shared index", () => {
  it("ingests the same wallet history idempotently with no duplicate signatures or events", async () => {
    const rawBefore = await countRows(schema.rawTransactions);
    const eventsBefore = await countRows(schema.transactionEvents);
    const sigsBefore = await countWalletSignatures(db, orionAddress);
    expect(sigsBefore).toBeGreaterThan(0);

    const first = await ingestWalletHistory(db, orionAddress);
    expect(first.known).toBe(true);
    expect(first.providerSource).toBe("synthetic");
    expect(first.transactionsFetched).toBe(32);
    expect(first.eventsStored).toBe(32);
    expect(first.signaturesNew).toBe(0);
    expect(first.eventsNew).toBe(0);

    const second = await ingestWalletHistory(db, orionAddress);
    expect(second.signaturesNew).toBe(0);
    expect(second.eventsNew).toBe(0);
    expect(second.eventsStored).toBe(32);

    expect(await countRows(schema.rawTransactions)).toBe(rawBefore);
    expect(await countRows(schema.transactionEvents)).toBe(eventsBefore);
    expect(await countWalletSignatures(db, orionAddress)).toBe(sigsBefore);
  });

  it("reuses fresh shared-index analytics, records anonymous scan telemetry and keeps scans on an unindexed address honest", async () => {
    const telemetryBefore = await countRows(schema.walletScanTelemetry);
    const jobsBefore = await countRows(schema.walletScanJobs);
    const eventsBefore = await countRows(schema.transactionEvents);
    const callsBefore = await countRows(schema.calls);

    // Fresh index hit: no provider calls, telemetry records the reuse.
    const reused = await scanWallet(db, { address: orionAddress });
    expect(reused.status).toBe("complete");
    expect(reused.reused).toBe(true);
    expect(reused.eventsFound).toBe(32);
    expect(reused.signaturesFound).toBe(0);
    expect(reused.hasAnalytics).toBe(true);
    expect(reused.hasScores).toBe(true);
    expect(reused.freshness.reusedFrom).not.toBeNull();
    expect(reused.steps.some((s) => s.key === "backfilling" && s.status === "skipped")).toBe(true);
    expect(await countRows(schema.walletScanTelemetry)).toBe(telemetryBefore + 1);
    expect(await countRows(schema.walletScanJobs)).toBe(jobsBefore + 1);
    const scanJobs = await db.select().from(schema.walletScanJobs).where(eq(schema.walletScanJobs.id, reused.jobId));
    expect(scanJobs).toHaveLength(1);
    expect(scanJobs[0]!.status).toBe("complete");

    // Telemetry is aggregate only: no user id column / payload on telemetry rows.
    const telemetryCols = getTableColumns(schema.walletScanTelemetry);
    expect(Object.keys(telemetryCols).join(",")).not.toMatch(/user/i);
    expect(Object.keys(telemetryCols)).toEqual(["id", "walletAddress", "dataSource", "outcome", "durationMs", "scannedAt"]);

    // Force rescan re-ingests from the provider but the canonical event/call store stays unchanged.
    const forced = await scanWallet(db, { address: orionAddress, force: true });
    expect(forced.reused).toBe(false);
    expect(forced.eventsFound).toBe(32);
    expect(forced.status).toBe("complete");
    expect(await countRows(schema.transactionEvents)).toBe(eventsBefore);
    expect(await countRows(schema.calls)).toBe(callsBefore);
    expect(forced.popularity.totalScans).toBeGreaterThanOrEqual(1);
    const popularity = await getWalletScanPopularity(db, orionAddress);
    expect(popularity.totalScans).toBeGreaterThanOrEqual(1);
    expect(popularity.lastScanAt).not.toBeNull();
    expect(popularity.scansToday).toBeGreaterThanOrEqual(1);

    // Partial-coverage fixture wallet is returned as partial, labelled with its coverage gap.
    const gap = await scanWallet(db, { address: gapAddress });
    expect(gap.status).toBe("partial");
    expect(gap.coverage?.providerTruncated).toBe(true);
    expect(gap.coverage?.signatureCoverage).toBeCloseTo(0.55, 5);
    expect(gap.coverage?.missingRanges.length).toBeGreaterThan(0);

    // Valid but unindexed address: no fabricated analytics.
    const unknown = syntheticAddress("itest-unknown", "wallet");
    const unindexed = await scanWallet(db, { address: unknown });
    expect(unindexed.status).toBe("partial");
    expect(unindexed.reused).toBe(false);
    expect(unindexed.wallet).toBeNull();
    expect(unindexed.hasAnalytics).toBe(false);
    expect(unindexed.hasScores).toBe(false);
    expect(unindexed.eventsFound).toBe(0);
    expect(unindexed.message).toMatch(/synthetic fixture dataset/i);
    expect(unindexed.message).toMatch(/nothing was fabricated/i);
    // Only a thin index/coverage marker may exist for a scanned unknown address: no events, analytics or scores.
    const unindexedRows = await db.select().from(schema.solanaWallets).where(eq(schema.solanaWallets.address, unknown));
    expect(unindexedRows.length).toBeLessThanOrEqual(1);
    if (unindexedRows[0]) {
      expect(unindexedRows[0].firstObservedTs).toBeNull();
      expect(unindexedRows[0].lastObservedTs).toBeNull();
    }
    expect(await countEventsForWallet(unknown)).toBe(0);
    expect(await db.select().from(schema.walletAnalyticsSnapshots).where(eq(schema.walletAnalyticsSnapshots.wallet, unknown))).toHaveLength(0);
    expect(await db.select().from(schema.walletScoreSnapshots).where(eq(schema.walletScoreSnapshots.wallet, unknown))).toHaveLength(0);

    // Known Solana programs resolve as entities and get no trading analytics.
    const entity = await scanWallet(db, { address: "11111111111111111111111111111111" });
    expect(entity.isEntity).toBe(true);
    expect(entity.entity?.kind).toBe("program");
    expect(entity.entity?.name).toBe("System Program");
    expect(entity.wallet).toBeNull();
    expect(entity.hasAnalytics).toBe(false);
    expect(entity.hasScores).toBe(false);
  }, 120_000);

  it("rejects invalid addresses before persistence", async () => {
    const walletsBefore = await countRows(schema.solanaWallets);
    const jobsBefore = await countRows(schema.walletScanJobs);
    await expect(scanWallet(db, { address: "not-a-solana-address" })).rejects.toMatchObject({
      status: 400,
      code: "invalid_address",
    });
    await expect(scanWallet(db, { address: "0".repeat(44) })).rejects.toBeInstanceOf(ScanError);
    expect(await countRows(schema.solanaWallets)).toBe(walletsBefore);
    expect(await countRows(schema.walletScanJobs)).toBe(jobsBefore);
  });
});

describe("wallet explorer analytics, positions and graph", () => {
  it("returns overview with explainable scores, coverage, simulation summary and network context", async () => {
    const ov = (await getWalletOverview(db, orionAddress)) as any;
    expect(ov.wallet.address).toBe(orionAddress);
    expect(ov.wallet.label).toBe("Orion");
    expect(ov.freshness.computedAt).toEqual(expect.any(Number));
    expect(ov.freshness.status).toBe("fresh");
    expect(ov.metrics.closedTrades).toBeGreaterThan(0);
    expect(ov.metrics.realizedPnlMicro).toEqual(expect.any(String));
    expect(BigInt(ov.metrics.realizedPnlMicro)).toBeGreaterThan(0n);
    expect(ov.coverage.coveragePct).toBeGreaterThan(0);
    expect(ov.coverage.coveragePct).toBeLessThanOrEqual(100);

    // Eight explainable scores with components, caps and explanations.
    expect(ov.scores.map((s: any) => s.name)).toEqual([
      "copyTrading",
      "tradingSkill",
      "riskManagement",
      "executionQuality",
      "earlyLaunch",
      "networkInfluence",
      "botProbability",
      "dataConfidence",
    ]);
    for (const s of ov.scores) {
      expect(s.score).toBeGreaterThanOrEqual(0);
      expect(s.score).toBeLessThanOrEqual(100);
      expect(Array.isArray(s.capsApplied)).toBe(true);
      expect(Array.isArray(s.components)).toBe(true);
      expect(s.components.length).toBeGreaterThan(0);
      expect(Array.isArray(s.explanation.positives)).toBe(true);
      expect(Array.isArray(s.explanation.negatives)).toBe(true);
      expect(Array.isArray(s.explanation.whatWouldChange)).toBe(true);
    }
    const copy = ov.scores.find((s: any) => s.name === "copyTrading");
    expect(copy.score).toBeGreaterThanOrEqual(50);
    expect(copy.components.some((c: any) => /simulat|delay|return|pnl/i.test(c.label))).toBe(true);
    expect(ov.recommendation.profileId).toBe("standard");
    expect(ov.recommendation.label.length).toBeGreaterThan(0);
    expect(ov.recommendation.confidence).toMatch(/high|medium|low/);

    // Compact simulation summary persisted with the score snapshot.
    expect(ov.simulation).toMatchObject({
      simulatorVersion: expect.any(String),
      startingBalanceMicro: expect.any(String),
      endingEquityMicro: expect.any(String),
      netPnlMicro: expect.any(String),
    });
    expect(ov.simulation.paramsHash).toEqual(expect.any(String));
    expect(Array.isArray(ov.delaySweep)).toBe(true);
    expect(ov.delaySweep.length).toBeGreaterThan(1);

    // Network context from the relationship graph.
    expect(ov.network).toMatchObject({ relationshipCount: expect.any(Number), clusterSize: expect.any(Number) });
    expect(ov.positionsCount.closed + ov.positionsCount.open).toBeGreaterThan(0);
  });

  it("exposes FIFO positions, closed trades, PnL treatment and pool/price association", async () => {
    const pos = (await getWalletPositions(db, orionAddress, { limit: 5 })) as any;
    expect(pos.total).toBeGreaterThan(0);
    expect(pos.items.length).toBeGreaterThan(0);
    expect(pos.items.length).toBeLessThanOrEqual(5);
    for (const p of pos.items) {
      expect(p.mint).toMatch(VALID_MINT);
      expect(p.status).toMatch(/open|closed/);
      expect(Array.isArray(p.flags)).toBe(true);
      expect(p.pnlTreatment.length).toBeGreaterThan(0);
      expect(p.token.symbol.length).toBeGreaterThan(0);
    }
    const first = pos.items[0]!;
    expect(typeof first.unknownBasisQtyRaw).toBe("string");
    expect(typeof first.realizedPnlMicro).toBe("string");
    expect(typeof first.uncertainRealizedPnlMicro).toBe("string");
    expect(pos.pnlTreatment.policy).toMatch(/FIFO/i);
    expect(pos.pnlTreatment.verifiedRealizedMicro).toBe(pos.summary.totalRealizedPnlMicro);
    expect(pos.closedTrades.items.length).toBeGreaterThan(0);
    expect(pos.closedTrades.note).toMatch(/partial exits/i);

    // Closed trades carry matched DEX/pool provenance from observed events.
    const closed = pos.closedTrades.items[0]!;
    expect(closed.dex).toBeTruthy();
    expect(closed.qtyRaw).toMatch(/^\d+$/);
    expect(closed.buySignatures.length).toBeGreaterThan(0);
    expect(typeof closed.sellSignature).toBe("string");
    expect(closed.isWin).toBe(typeof closed.pnlMicro === "string" && BigInt(closed.pnlMicro) > 0n);

    // Filtering by status/token narrows the result and closing-state totals stay consistent.
    const closedOnly = (await getWalletPositions(db, orionAddress, { status: "closed", limit: 100 })) as any;
    expect(closedOnly.items.every((p: any) => p.status === "closed")).toBe(true);
    expect(closedOnly.total).toBe(pos.summary.closed);
    const byMint = (await getWalletPositions(db, orionAddress, { token: first.mint, limit: 100 })) as any;
    expect(byMint.items.length).toBeGreaterThan(0);
    expect(byMint.items.every((p: any) => p.mint === first.mint)).toBe(true);

    // Raw events retain the observed DEX and pool fields, and price association is stored on them.
    const events = (await getWalletEvents(db, orionAddress, { group: "trade", limit: 50 })) as any;
    expect(events.items.length).toBeGreaterThan(0);
    for (const e of events.items.slice(0, 10)) {
      expect(e.mint).toMatch(VALID_MINT);
      expect(e.type).toMatch(/swap_buy|swap_sell/);
    }
    const swapRows = await db
      .select()
      .from(schema.transactionEvents)
      .where(and(eq(schema.transactionEvents.wallet, orionAddress), eq(schema.transactionEvents.type, "swap_buy")))
      .limit(5);
    expect(swapRows.length).toBeGreaterThan(0);
    for (const r of swapRows) {
      expect(r.dex).toBeTruthy();
      expect(r.pool).toBeTruthy();
      expect(r.priceUsd ?? r.solPriceUsd).toBeTruthy();
      expect(r.blockTime).toBeGreaterThan(0);
    }
  });

  it("returns coverage explanations, event history and a relationship graph without ownership claims", async () => {
    const cov = (await getWalletCoverage(db, orionAddress)) as any;
    expect(cov.coverage.coveragePct).toBeGreaterThan(0);
    expect(cov.providerBase.signatureCoverage).toBe(1);
    expect(cov.eventTypeCounts.swap_buy).toBeGreaterThan(0);
    expect(cov.explanations.unknownBasis).toMatch(/uncertain realized PnL/i);
    expect(cov.dataConfidence).toBeGreaterThan(0);

    const gapCov = (await getWalletCoverage(db, gapAddress)) as any;
    expect(gapCov.coverage.signatureCoverage).toBeCloseTo(0.55, 5);
    expect(gapCov.coverage.providerTruncated).toBe(true);

    const graph = (await getWalletGraphData(db, orionAddress, 1)) as any;
    expect(graph.wallet).toBe(orionAddress);
    expect(Array.isArray(graph.nodes)).toBe(true);
    expect(Array.isArray(graph.edges)).toBe(true);
    expect(graph.nodes.length).toBeGreaterThan(0);
    expect(graph.notes.join(" ")).toMatch(/not proof of common ownership/i);
    const evidenceEdges = graph.edges.filter((e: { evidence: unknown }) => e.evidence !== null);
    expect(evidenceEdges.length).toBeGreaterThan(0);
    for (const e of evidenceEdges.slice(0, 10)) {
      expect(e.evidence.alternativeExplanations.length).toBeGreaterThan(0);
      expect(e.from).not.toBe(e.to);
      expect(e.label.length).toBeGreaterThan(0);
    }

    const search = (await globalSearch(db, "Orion")) as any;
    expect(search.wallets.some((w: any) => w.address === orionAddress)).toBe(true);
    const searchToken = (await globalSearch(db, alphaSymbol)) as any;
    expect(searchToken.tokens.some((t: any) => t.mint === alphaMint)).toBe(true);
  });
});

describe("call generation, lifecycle monitoring and immutable history", () => {
  it("regenerates calls idempotently and evaluates them deterministically without duplicating call rows", async () => {
    const callCount = await countRows(schema.calls);
    const evidenceCount = await countRows(schema.callEvidence);
    expect(callCount).toBeGreaterThan(0);

    const gen = await generateCalls(db);
    expect(gen.inserted).toBe(0);
    expect(gen.ruleVersion).toBe("calls@1.0.0");
    expect(gen.generated).toBe(callCount);
    expect(await countRows(schema.calls)).toBe(callCount);
    expect(await countRows(schema.callEvidence)).toBe(evidenceCount);

    const ev1 = await evaluateCalls(db);
    expect(ev1.evaluated).toBe(callCount);
    const outcomeCount = await countRows(schema.callOutcomes);
    expect(outcomeCount).toBe(callCount);
    const ev2 = await evaluateCalls(db);
    expect(ev2.evaluated).toBe(callCount);
    expect(await countRows(schema.callOutcomes)).toBe(outcomeCount);

    // Lifecycle events remain append-only and numbered per call; no call row is mutated into a different call.
    const rows = await db.select().from(schema.calls).limit(5);
    for (const r of rows) {
      const events = (await db.select().from(schema.callEvents).where(eq(schema.callEvents.callId, r.id))).sort((a, b) => a.seq - b.seq);
      expect(events.length).toBeGreaterThan(0);
      expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i));
      expect(events[0]!.eventType).toBe("detected");
      expect(events[0]!.fromStatus).toBeNull();
      for (let i = 1; i < events.length; i++) {
        expect(events[i]!.fromStatus).toBe(events[i - 1]!.toStatus);
      }
      const last = events[events.length - 1]!;
      expect(r.status).toBe(last.toStatus);
    }

    const refresh = await refreshCalls(db);
    expect(refresh.generated.inserted).toBe(0);
    expect(await countRows(schema.calls)).toBe(callCount);
  }, 60_000);

  it("lists calls with type/status/cursor filters and exposes detail, benchmark outcomes and performance buckets", async () => {
    const page1 = await listCalls(db, { limit: 5 });
    expect(page1.items).toHaveLength(5);
    expect(page1.total).toBeGreaterThan(5);
    expect(page1.nextCursor).not.toBeNull();
    for (const c of page1.items) {
      expect(c.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(c.tokenMint).toMatch(VALID_MINT);
      expect(c.triggerLabel.length).toBeGreaterThan(0);
      expect(c.profileId).toBe("standard");
      expect(c.ruleVersion).toBe("calls@1.0.0");
    }
    // Newest-first ordering.
    for (let i = 1; i < page1.items.length; i++) {
      expect(page1.items[i - 1]!.createdAt).toBeGreaterThanOrEqual(page1.items[i]!.createdAt);
    }

    const page2 = await listCalls(db, { limit: 5, cursor: page1.nextCursor });
    expect(page2.items).toHaveLength(5);
    const ids1 = new Set(page1.items.map((c) => c.id));
    expect(page2.items.every((c) => !ids1.has(c.id))).toBe(true);

    const watch = await listCalls(db, { types: ["watch"], limit: 100 });
    expect(watch.items.length).toBeGreaterThan(0);
    expect(watch.items.every((c) => c.callType === "watch")).toBe(true);
    expect(watch.total).toBe(watch.items.length);

    const eligible = await listCalls(db, { types: ["entry_eligible", "potential_entry"], statuses: ["closed"], limit: 100 });
    expect(eligible.items.every((c) => c.status === "closed" && c.outcome !== null)).toBe(true);

    const byMint = await listCalls(db, { tokenMint: alphaMint, limit: 100 });
    expect(byMint.items.every((c) => c.tokenMint === alphaMint)).toBe(true);

    const ordered = await listCalls(db, { sort: "oldest", limit: 3 });
    for (let i = 1; i < ordered.items.length; i++) {
      expect(ordered.items[i - 1]!.createdAt).toBeLessThanOrEqual(ordered.items[i]!.createdAt);
    }

    // Detail with lifecycle events, evidence and outcome.
    const target = page1.items[0]!;
    const detail = (await getCallDetail(db, target.id)) as any;
    expect(detail).not.toBeNull();
    expect(detail.call.id).toBe(target.id);
    expect(detail.events.length).toBeGreaterThan(0);
    expect(detail.evidence.length).toBeGreaterThan(0);
    expect(detail.outcome.finalStatus).toBe(target.status);
    expect(typeof detail.outcome.simulatedPnlMicro).toBe("string");
    expect(Array.isArray(detail.outcome.notes)).toBe(true);
    expect(detail.call.simulatorVersion).toBe("call-eval@1.0.0");
    expect(detail.outcome.detail).toEqual(expect.any(Object));
    expect(await getCallDetail(db, "00000000-0000-4000-8000-000000000000")).toBeNull();

    // Immutable history: evaluating again does not rewrite call row identity/content.
    const snapshotBefore = JSON.stringify(detail.call);
    await evaluateCalls(db);
    const detailAfter = (await getCallDetail(db, target.id)) as any;
    expect(JSON.stringify(detailAfter.call)).toBe(snapshotBefore);

    const perf = (await getCallPerformance(db)) as any;
    const callTotal = await countRows(schema.calls);
    expect(perf.entryCalls.calls + perf.informationalCalls.calls).toBe(callTotal);
    expect(perf.entryCalls).toEqual(expect.objectContaining({ calls: expect.any(Number), winRate: expect.anything() }));
    expect(perf.byType).toEqual(expect.any(Object));
    expect(perf.byType).not.toBeInstanceOf(Array);
    expect(perf.byType.entry_eligible.calls).toBeGreaterThan(0);
    expect(perf.byType.watch.calls).toBeGreaterThan(0);
    const perfTotal = Object.values(perf.byType as Record<string, { calls: number }>).reduce((sum, b) => sum + b.calls, 0);
    expect(perfTotal).toBe(callTotal);
    expect(Object.values(perf.byTriggerType as Record<string, { triggerType: string; calls: number }>).every((b) => b.calls > 0 && b.triggerType.length > 0)).toBe(true);
    expect(perf.notes.join(" ")).toMatch(/paper|not financial advice|simulat/i);
  }, 60_000);
});

describe("watchlist persistence, anonymous identity and forward-only notifications", () => {
  it("creates anonymous users keyed by device id and scopes user data per identity", async () => {
    const d1 = newDeviceId();
    const d2 = newDeviceId();
    expect(isUuid(d1)).toBe(true);
    expect(isUuid("not-a-uuid")).toBe(false);
    const u1 = await ensureUser(db, d1);
    const u1again = await ensureUser(db, d1);
    const u2 = await ensureUser(db, d2);
    expect(u1).toBe(u1again);
    expect(u1).not.toBe(u2);
    expect(isUuid(u1)).toBe(true);
  });

  it("persists wallet, cluster and token watchlist entries with forward tracking boundaries", async () => {
    const userA = await ensureUser(db, newDeviceId());
    const userB = await ensureUser(db, newDeviceId());

    const added = await addWalletWatch(db, userA, {
      wallet: orionAddress,
      walletLabel: "Orion star",
      source: "explorer",
      notes: "watching",
      alertSettings: { minUsd: 250 },
    });
    expect(added.created).toBe(true);
    expect(added.item.state).toBe("active");
    expect(added.item.walletLabel).toBe("Orion star");

    const again = await addWalletWatch(db, userA, { wallet: orionAddress, walletLabel: "Orion renamed", source: "leaderboard" });
    expect(again.created).toBe(false);
    expect(again.reactivated).toBe(false);
    expect(again.item.source).toBe("explorer");
    expect(again.item.walletLabel).toBe("Orion renamed");

    const gw = await addWalletWatch(db, userA, { wallet: vegaAddress, source: "unknown-source" });
    expect(gw.item.source).toBe("api");

    const paused = await updateWalletWatch(db, userA, vegaAddress, { state: "paused", notes: "pause note" });
    expect(paused.state).toBe("paused");
    expect(paused.notes).toBe("pause note");

    await expect(addWalletWatch(db, userA, { wallet: "garbage" })).rejects.toMatchObject({ status: 400 });

    // Cluster + token watches.
    const clusterRows = await db.select().from(schema.walletClusters).limit(1);
    expect(clusterRows.length).toBe(1);
    const clusterAdd = await addClusterWatch(db, userA, { clusterId: clusterRows[0]!.id, source: "insiders", notes: "cluster note" });
    expect(clusterAdd.created).toBe(true);
    const clusterAgain = await addClusterWatch(db, userA, { clusterId: clusterRows[0]!.id, source: "insiders" });
    expect(clusterAgain.created).toBe(false);

    const tokenAdd = await addTokenWatch(db, userA, { mint: alphaMint, symbol: alphaSymbol, source: "top_coins", notes: "token note" });
    expect(tokenAdd.created).toBe(true);
    await expect(addTokenWatch(db, userA, { mint: "bad-mint" })).rejects.toMatchObject({ status: 400 });

    const wl = (await getWatchlist(db, userA)) as any;
    expect(wl.counts).toMatchObject({ wallets: expect.any(Number), clusters: 1, tokens: 1 });
    const wallets = wl.wallets as any[];
    expect(wallets).toHaveLength(2);
    const orionItem = wallets.find((w) => w.wallet === orionAddress)!;
    expect(orionItem).toMatchObject({
      label: "Orion renamed",
      source: "explorer",
      state: "active",
      notes: "watching",
      alertSettings: { minUsd: 250 },
      copyScore: expect.any(Number),
      recommendationLabel: expect.any(String),
      trackedSinceTs: expect.any(Number),
      monitoredEventsSinceStart: expect.any(Number),
    });
    expect(orionItem.startedAt).toEqual(expect.any(String));
    // The whole fixture history predates tracking; nothing is presented as monitored.
    const startedSec = Math.floor(new Date(orionItem.startedAt).getTime() / 1000);
    expect(orionItem.trackedSinceTs).toBe(startedSec);
    expect(new Date(orionItem.startedAt).getTime()).toBeGreaterThan(anchor * 1000 - 5 * 60 * 1000);
    expect(wl.tokens[0]).toMatchObject({ mint: alphaMint, symbol: alphaSymbol, state: "active", source: "top_coins" });
    expect(wl.clusters[0]).toMatchObject({ clusterId: clusterRows[0]!.id, state: "active", source: "insiders" });
    // Forward tracking: historical calls were not observed after tracking started.
    expect(wl.recentCallSignals).toEqual([]);

    // Another user sees nothing from user A.
    const wlB = (await getWatchlist(db, userB)) as any;
    expect(wlB.wallets).toHaveLength(0);
    expect(wlB.clusters).toHaveLength(0);
    expect(wlB.tokens).toHaveLength(0);

    // Removal is soft-state, reactivation restarts tracking now (forward-only), not the old startedAt.
    expect(await removeWalletWatch(db, userA, orionAddress)).toBe(true);
    expect(await removeWalletWatch(db, userA, orionAddress)).toBe(false);
    const afterRemove = (await getWatchlist(db, userA)) as any;
    expect(afterRemove.wallets.map((w: any) => w.wallet)).toEqual([vegaAddress]);

    const readded = await addWalletWatch(db, userA, { wallet: orionAddress, walletLabel: "Orion again" });
    expect(readded.created).toBe(true);
    expect(readded.reactivated).toBe(true);
    expect(readded.item.startedAt.getTime()).toBeGreaterThanOrEqual(new Date(orionItem.startedAt).getTime());

    // Pausing keeps the entry visible as paused.
    const wl2 = (await getWatchlist(db, userA)) as any;
    expect(wl2.wallets.find((w: any) => w.wallet === vegaAddress).state).toBe("paused");
  });

  it("evaluates alert rules and notifications forward-only with dedupe and read state", async () => {
    const userId = await ensureUser(db, newDeviceId());
    await addWalletWatch(db, userId, { wallet: vegaAddress, source: "explorer" });

    // Existing historical calls must not back-fill notifications for a newly tracked wallet.
    const first = await refreshNotifications(db, userId);
    expect(first.inserted).toBe(0);
    expect((await listNotifications(db, userId, {})).items).toHaveLength(0);

    // any_swap rule on a historical trigger wallet also yields no retrospective alerts.
    const swapRule = await upsertAlertRule(db, userId, {
      entityType: "wallet",
      entityId: vegaAddress,
      ruleType: "any_swap",
      enabled: true,
    });
    expect(swapRule.created).toBe(true);
    const second = await refreshNotifications(db, userId);
    expect(second.inserted).toBe(0);

    // A new observation after rule creation does notify (injected event for an unwatched test wallet).
    const notifWallet = syntheticAddress("itest-notify", "wallet");
    const rule = await upsertAlertRule(db, userId, {
      entityType: "wallet",
      entityId: notifWallet,
      ruleType: "large_transfer",
      threshold: { minUsd: 1 },
      enabled: true,
    });
    expect(rule.created).toBe(true);
    await db.insert(schema.transactionEvents).values({
      chain: "solana",
      signature: "itest-notify-signature",
      eventIndex: 0,
      wallet: notifWallet,
      type: "token_transfer_in",
      mint: alphaMint,
      tokenAmountRaw: "1000000000",
      tokenDecimals: 6,
      solLamports: "0",
      feeLamports: "0",
      priceUsd: "1",
      solPriceUsd: null,
      dex: null,
      pool: null,
      counterparty: orionAddress,
      slot: 1,
      blockTime: anchor + 3600,
      source: "itest",
      confidence: 1,
    });
    const third = await refreshNotifications(db, userId);
    expect(third.inserted).toBe(1);
    const list = await listNotifications(db, userId, {});
    expect(list.items).toHaveLength(1);
    expect(list.unreadCount).toBe(1);
    const n = list.items[0] as any;
    expect(n.type).toBe("alert_rule");
    expect(n.title).toMatch(/Large transfer/i);
    expect(n.entityType).toBe("wallet");
    expect(n.entityId).toBe(notifWallet);
    expect(n.readAt).toBeNull();
    const notifRows = await db.select().from(schema.notifications).where(eq(schema.notifications.id, n.id));
    expect(notifRows).toHaveLength(1);
    expect(notifRows[0]!.dedupeKey).toBe(`rule:${rule.rule.id}:transfer:itest-notify-signature:0`);
    expect(notifRows[0]!.userId).toBe(userId);

    // Idempotent refresh: same event is not re-notified.
    const fourth = await refreshNotifications(db, userId);
    expect(fourth.inserted).toBe(0);
    expect((await listNotifications(db, userId, {})).items).toHaveLength(1);

    // Mark read + unread filter.
    const marked = await markNotificationsRead(db, userId, { ids: [n.id] });
    expect(marked).toBe(1);
    expect((await listNotifications(db, userId, { unreadOnly: true })).items).toHaveLength(0);
    expect((await listNotifications(db, userId, { limit: 10 })).unreadCount).toBe(0);

    // Rules can be listed and disabled; disabled rules stop matching.
    const rules = await listAlertRules(db, userId);
    expect(rules.length).toBe(2);
    const disabled = await upsertAlertRule(db, userId, {
      entityType: "wallet",
      entityId: notifWallet,
      ruleType: "large_transfer",
      threshold: { minUsd: 1 },
      enabled: false,
    });
    expect(disabled.created).toBe(false);
    expect(disabled.rule.enabled).toBe(false);
  });
});

describe("paper portfolios (forward vs hindsight replay)", () => {
  it("keeps forward portfolios empty for pre-existing calls and labels hindsight replay explicitly", async () => {
    const userId = await ensureUser(db, newDeviceId());
    const callCountBefore = await countRows(schema.calls);

    const forward = await createPaperPortfolio(db, userId, { name: "Forward book", startingBalanceUsd: 5_000 });
    expect(forward.trackingMode).toBe("forward");
    expect(forward.backfillFromTs).toBeNull();
    expect(forward.startingBalanceMicro).toBe("5000000000");
    const fwdPerf = (await getPaperPortfolioPerformance(db, userId, forward.id)) as any;
    expect(fwdPerf.trackingMode).toBe("forward");
    expect(fwdPerf.portfolio.id).toBe(forward.id);
    expect(fwdPerf.counts.callsConsidered).toBe(0);
    expect(fwdPerf.counts.followed).toBe(0);
    expect(fwdPerf.positions).toHaveLength(0);
    expect(fwdPerf.counts.excludedNonEntryCalls).toBeGreaterThan(0);
    expect(fwdPerf.netPnlMicro).toBe("0");
    expect(fwdPerf.endingEquityMicro).toBe(fwdPerf.startingBalanceMicro);
    expect(fwdPerf.notes[0]).toMatch(/Forward tracking/i);
    expect(fwdPerf.notes.join(" ")).toMatch(/Paper simulation only/i);
    // Same parameters still simulate calls that arrive after creation (no calls exist yet in that window).
    expect(fwdPerf.profile.params.orderSizeUsd).toBeGreaterThan(0);

    const back = await createPaperPortfolio(db, userId, { name: "Backfill book", startingBalanceUsd: 10_000, backfillHistory: true });
    expect(back.trackingMode).toBe("hindsight_replay");
    expect(back.backfillFromTs).not.toBeNull();
    const backPerf = (await getPaperPortfolioPerformance(db, userId, back.id)) as any;
    expect(backPerf.trackingMode).toBe("hindsight_replay");
    expect(backPerf.trackedFromTs).toBe(back.backfillFromTs);
    expect(backPerf.counts.callsConsidered).toBeGreaterThan(0);
    expect(backPerf.counts.followed).toBeGreaterThan(0);
    expect(backPerf.positions.length).toBeGreaterThan(0);
    expect(backPerf.positions.length + backPerf.skipped.length).toBe(backPerf.counts.followed + backPerf.counts.skippedMissed + backPerf.counts.skippedRejected + backPerf.counts.skippedFailed);
    expect(backPerf.counts.wins + backPerf.counts.losses).toBeLessThanOrEqual(backPerf.counts.closed);
    expect(backPerf.notes[0]).toMatch(/Hindsight replay \(backfilled\)/i);
    expect(backPerf.notes[0]).toMatch(/not live paper tracking/i);
    expect(backPerf.endingEquityMicro).toBe((BigInt(backPerf.startingBalanceMicro) + BigInt(backPerf.netPnlMicro)).toString());
    expect(backPerf.netPnlMicro).toBe((BigInt(backPerf.realizedPnlMicro) + BigInt(backPerf.unrealizedPnlMicro)).toString());
    expect(Array.isArray(backPerf.equityCurve)).toBe(true);
    expect(backPerf.equityCurve.length).toBeGreaterThan(0);
    for (const p of backPerf.positions) {
      expect(p.simulatedPnlMicro).toMatch(/^-?\d+$/);
      expect(p.notes.length).toBeGreaterThan(0);
      expect(p.riskFlags).toEqual(expect.any(Array));
    }
    expect(backPerf.winRate === null || (backPerf.winRate >= 0 && backPerf.winRate <= 1)).toBe(true);

    // Running paper analytics never writes to or mutates the immutable call history.
    expect(await countRows(schema.calls)).toBe(callCountBefore);
    const detailBefore = JSON.stringify(((await getCallDetail(db, backPerf.positions[0].callId)) as any).call);
    await getPaperPortfolioPerformance(db, userId, back.id);
    expect(JSON.stringify(((await getCallDetail(db, backPerf.positions[0].callId)) as any).call)).toBe(detailBefore);

    // Summaries list both portfolios with tracking mode and equity.
    const summaries = (await listPaperPortfolioSummaries(db, userId)) as any[];
    expect(summaries).toHaveLength(2);
    for (const s of summaries) {
      expect(s.portfolio.trackingMode).toMatch(/forward|hindsight_replay/);
      expect(s.endingEquityMicro).toEqual(expect.any(String));
      expect(s.startingBalanceMicro).toEqual(expect.any(String));
    }

    // Ownership: another user cannot read, edit or delete the portfolio.
    const other = await ensureUser(db, newDeviceId());
    expect(await getPaperPortfolioPerformance(db, other, back.id)).toBeNull();
    await expect(updatePaperPortfolio(db, other, back.id, { name: "hijack" })).rejects.toMatchObject({ status: 404 });
    expect(await deletePaperPortfolio(db, other, back.id)).toBe(false);
    expect(await deletePaperPortfolio(db, userId, forward.id)).toBe(true);
    expect(await getPaperPortfolioPerformance(db, userId, forward.id)).toBeNull();

    // Validation on inputs.
    await expect(createPaperPortfolio(db, userId, { startingBalanceUsd: 50 })).rejects.toMatchObject({ status: 400 });
    await expect(createPaperPortfolio(db, userId, { profileId: "does-not-exist" })).rejects.toMatchObject({ status: 404 });
  }, 60_000);
});

describe("background jobs: dedupe, retry, backoff, lease recovery", () => {
  it("dedupes pending jobs by key and runs due jobs to completion with result summaries", async () => {
    const a = await enqueueJob(db, { type: "refresh_tokens", payload: {}, dedupeKey: "itest:tokens" });
    expect(a.deduped).toBe(false);
    expect(a.job.status).toBe("queued");
    expect(a.job.attempts).toBe(0);
    const b = await enqueueJob(db, { type: "refresh_tokens", payload: {}, dedupeKey: "itest:tokens" });
    expect(b.deduped).toBe(true);
    expect(b.job.id).toBe(a.job.id);

    const claimed = await claimNextJob(db);
    expect(claimed?.id).toBe(a.job.id);
    expect(claimed?.status).toBe("running");
    expect(claimed?.attempts).toBe(1);
    const done = await runClaimedJob(db, claimed!);
    expect(done.status).toBe("done");
    expect(done.step).toBe("done");
    expect(done.lastError).toBeNull();
    const result = (done.payload as { _result?: { top?: number; insider?: number } })._result;
    expect(result?.top).toBe(14);
    expect(result?.insider).toBe(8);

    // A completed job no longer blocks a new run of the same logical key.
    const c = await enqueueJob(db, { type: "refresh_tokens", payload: {}, dedupeKey: "itest:tokens" });
    expect(c.deduped).toBe(false);
    expect(c.job.id).not.toBe(a.job.id);
    const run = await runDueJobs(db, 5);
    expect(run.claimed).toBe(1);
    expect(run.done).toBe(1);
    expect(run.failed).toBe(0);
    expect((await getJob(db, c.job.id))?.status).toBe("done");

    const listed = await listJobs(db, { status: "done", limit: 10 });
    expect(listed.some((j) => j.id === c.job.id)).toBe(true);
  });

  it("marks non-retryable failures dead immediately and retries transient failures with exponential backoff until exhausted", async () => {
    // Non-retryable: missing payload field -> JobError(retryable=false) -> dead on first attempt.
    const bad = await enqueueJob(db, { type: "refresh_wallet", payload: {}, dedupeKey: "itest:bad-payload" });
    const claimedBad = await claimNextJob(db);
    expect(claimedBad?.id).toBe(bad.job.id);
    const dead = await runClaimedJob(db, claimedBad!);
    expect(dead.status).toBe("dead");
    expect(dead.step).toBe("failed");
    expect(dead.lastError).toMatch(/requires wallet/);
    expect(dead.attempts).toBe(1);

    // Retryable: invalid address makes the scan throw; job is re-queued with backoff until attempts exhaust.
    const flaky = await enqueueJob(db, { type: "wallet_scan", payload: { address: "bad-address" }, dedupeKey: "itest:flaky", maxAttempts: 3 });
    let current = await claimNextJob(db);
    expect(current?.id).toBe(flaky.job.id);
    let after = await runClaimedJob(db, current!);
    expect(after.status).toBe("queued");
    expect(after.step).toBe("retry_scheduled");
    expect(after.attempts).toBe(1);
    expect(after.lastError).toMatch(/base58/i);
    expect(after.runAfter.getTime()).toBeGreaterThan(Date.now());

    // Backoff is respected: not claimable immediately.
    expect(await claimNextJob(db)).toBeNull();

    // Attempt 2: make it due.
    await db.update(schema.backgroundJobs).set({ runAfter: new Date(Date.now() - 1000) }).where(eq(schema.backgroundJobs.id, flaky.job.id));
    current = await claimNextJob(db);
    expect(current?.id).toBe(flaky.job.id);
    expect(current?.attempts).toBe(2);
    after = await runClaimedJob(db, current!);
    expect(after.status).toBe("queued");
    expect(after.attempts).toBe(2);
    const secondBackoff = after.runAfter.getTime() - Date.now();
    expect(secondBackoff).toBeGreaterThan(20_000); // 60s backoff on attempt 2 (allowing clock skew)

    // Attempt 3 reaches maxAttempts -> dead.
    await db.update(schema.backgroundJobs).set({ runAfter: new Date(Date.now() - 1000) }).where(eq(schema.backgroundJobs.id, flaky.job.id));
    current = await claimNextJob(db);
    expect(current?.attempts).toBe(3);
    after = await runClaimedJob(db, current!);
    expect(after.status).toBe("dead");
    expect(after.step).toBe("failed");
    expect(after.attempts).toBe(3);
    expect(after.lastError).toMatch(/base58/i);
  }, 60_000);

  it("recovers a stale running job lease by re-queueing and resuming it on the next claim", async () => {
    const job = await enqueueJob(db, { type: "refresh_tokens", payload: {}, dedupeKey: "itest:lease" });
    const claimed = await claimNextJob(db);
    expect(claimed?.id).toBe(job.job.id);
    // Simulate a crashed worker: still marked running with a stale startedAt.
    await db
      .update(schema.backgroundJobs)
      .set({ startedAt: new Date(Date.now() - 20 * 60_000) })
      .where(eq(schema.backgroundJobs.id, job.job.id));
    const resumed = await claimNextJob(db);
    expect(resumed?.id).toBe(job.job.id);
    expect(resumed?.attempts).toBe(2);
    expect(resumed?.lastError).toMatch(/lease expired/i);
    const done = await runClaimedJob(db, resumed!);
    expect(done.status).toBe("done");
    expect(done.lastError).toBeNull();
    expect(done.attempts).toBe(2);
  });
});

describe("leaderboards, token discovery and token detail", () => {
  it("ranks copy-trading traders and insider candidates with methodology and sample thresholds", async () => {
    const traders = (await getTraderLeaderboard(db, {})) as any;
    expect(traders.dataSource).toBe("synthetic");
    expect(traders.profileId).toBe("standard");
    expect(traders.rows.length).toBeGreaterThan(0);
    expect(traders.total).toBeGreaterThanOrEqual(traders.rows.length);
    expect(traders.methodology.join(" ")).toMatch(/at least 5 completed/i);
    expect(traders.limitations.length).toBeGreaterThan(0);
    expect(traders.rows.map((r: any) => r.rank)).toEqual(traders.rows.map((_: unknown, i: number) => i + 1));
    for (const r of traders.rows) {
      expect(r.wallet).toMatch(VALID_MINT);
      expect(r.closedTrades ?? r.metrics?.closedTrades ?? 0).toBeGreaterThanOrEqual(0);
      expect(r.copyScore).toBeGreaterThanOrEqual(0);
      expect(r.copyScore).toBeLessThanOrEqual(100);
      expect(r.dataSource).toBe("synthetic");
    }
    const orionRow = traders.rows.find((r: any) => r.wallet === orionAddress) as any;
    expect(orionRow).toBeDefined();
    expect(orionRow.copyScore).toBeGreaterThanOrEqual(50);

    const filtered = (await getTraderLeaderboard(db, { minCopyScore: 99, limit: 10 })) as any;
    expect(filtered.rows.every((r: any) => r.copyScore >= 99)).toBe(true);
    expect(filtered.total).toBeLessThanOrEqual(traders.total);
    const limited = (await getTraderLeaderboard(db, { limit: 2, offset: 1 })) as any;
    expect(limited.rows).toHaveLength(2);
    expect(limited.rows[0].wallet).toBe(traders.rows[1].wallet);

    const insiders = (await getInsiderLeaderboard(db, {})) as any;
    expect(insiders.rows.length).toBeGreaterThan(0);
    expect(insiders.methodology.join(" ")).toMatch(/behavioural label only/i);
    expect(insiders.methodology.join(" ")).toMatch(/not possession of non-public information/i);
    expect(insiders.limitations.length).toBeGreaterThan(0);
    for (const r of insiders.rows) {
      expect(r.entityType).toMatch(/wallet|cluster/);
      expect(r.insiderPatternScore).toBeGreaterThanOrEqual(0);
      expect(r.insiderPatternScore).toBeLessThanOrEqual(100);
      expect(r.members.length).toBeGreaterThan(0);
      expect(r.recentQualifying.length).toBeGreaterThan(0);
      expect(r.recentQualifying.length).toBeLessThanOrEqual(5);
    }
    expect(insiders.rows.some((r: any) => r.entityType === "wallet")).toBe(true);
    expect(insiders.rows.some((r: any) => r.entityType === "cluster")).toBe(true);
  });

  it("computes insider coins and top coins with raw wallet and independent cluster counts and shares a snapshot", async () => {
    const insider = await computeTokenDiscovery(db, "insider_coins");
    expect(insider.kind).toBe("insider_coins");
    expect(insider.dataSource).toBe("synthetic");
    expect(insider.items.length).toBeGreaterThan(0);
    expect(insider.methodology.length).toBeGreaterThan(0);
    expect(insider.limitations.length).toBeGreaterThan(0);
    for (const item of insider.items) {
      expect(item.mint).toMatch(VALID_MINT);
      expect(item.rawWalletCount).toBeGreaterThanOrEqual(item.independentClusterCount);
      expect(item.independentClusterCount).toBeGreaterThanOrEqual(0);
      expect(item.candidateWalletCount).toBeGreaterThanOrEqual(0);
      expect(item.candidateWalletCount).toBeLessThanOrEqual(item.rawWalletCount + item.candidateWalletCount);
      expect(item.participants.length).toBeGreaterThan(0);
      expect(item.dataSource).toBe("synthetic");
      expect(item.evidenceSummary.length).toBeGreaterThan(0);
    }

    const top = await computeTokenDiscovery(db, "top_coins");
    expect(top.kind).toBe("top_coins");
    expect(top.items).toHaveLength(14);
    for (const item of top.items) {
      expect(item.mint).toMatch(VALID_MINT);
      expect(item.rawWalletCount).toBeGreaterThanOrEqual(item.independentClusterCount);
      expect(item.priceUsd === null || Number(item.priceUsd) > 0).toBe(true);
      expect(item.participants.length).toBeGreaterThan(0);
      // No safety or "guaranteed" language in discovery evidence.
      expect(item.evidenceSummary.join(" ")).not.toMatch(/guaranteed|safe to buy|will pump/i);
      expect(item.riskFlags).toEqual(expect.any(Array));
    }
    const clusterSplit = top.items.find((i) => i.rawWalletCount > i.independentClusterCount);
    expect(clusterSplit).toBeDefined();

    const snapshot = await getLatestTokenSnapshot(db, "top_coins");
    expect(snapshot).not.toBeNull();
    expect(snapshot!.kind).toBe("top_coins");
    const snapData = snapshot!.data as { items?: unknown[]; dataSource?: string; computedAt?: number; methodology?: string[] };
    expect((snapData.items ?? []).length).toBe(14);
    expect(snapData.dataSource).toBe("synthetic");
    expect(snapData.computedAt).toEqual(expect.any(Number));
    expect((snapData.methodology ?? []).length).toBeGreaterThan(0);

    // Token detail includes metadata, the discovery row and holder/participant breakdown.
    const detail = (await getTokenDetail(db, alphaMint)) as any;
    expect(detail).not.toBeNull();
    expect(detail.token.mint).toBe(alphaMint);
    expect(detail.token.symbol).toBe(alphaSymbol);
    expect(detail.row).not.toBeNull();
    expect(detail.row.mint).toBe(alphaMint);
    expect(detail.holders.length).toBeGreaterThan(0);
    expect(await getTokenDetail(db, syntheticAddress("itest-token", "missing"))).toBeNull();
  }, 60_000);
});

describe("HTTP API routes end-to-end (envelopes, cookies, validation, pagination)", () => {
  it("scans via POST /api/wallets/scan, issues an anonymous device cookie and validates bad input", async () => {
    const res = await scanPost(apiJson("POST", "http://localhost:3000/api/wallets/scan", { address: orionAddress, force: false }), undefined);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data.address).toBe(orionAddress);
    expect(body.data.reused).toBe(true);
    expect(body.meta.dataSource).toBe("synthetic");
    expect(body.meta.dataSourceDisclaimer).toMatch(/not live on-chain or market data/i);
    const cookie = deviceCookieFrom(res);
    const cookieUuid = cookie.slice("ah_device=".length);
    expect(isUuid(cookieUuid)).toBe(true);

    const bad = await scanPost(apiJson("POST", "http://localhost:3000/api/wallets/scan", { address: "bad" }), undefined);
    expect(bad.status).toBe(400);
    const badBody = await bad.json();
    expect(badBody.ok).toBe(false);
    expect(badBody.error.code).toBe("invalid_address");
    expect(badBody.meta.dataSource).toBe("synthetic");

    const invalidJson = await scanPost(
      new NextRequest("http://localhost:3000/api/wallets/scan", { method: "POST", headers: { "content-type": "application/json" }, body: "{oops" }),
      undefined,
    );
    expect(invalidJson.status).toBe(400);
    expect((await invalidJson.json()).error.code).toBe("invalid_json");

    // Reuse the device cookie on /api/me: same anonymous user.
    const me1 = await meGet(new NextRequest("http://localhost:3000/api/me", { headers: { cookie } }), undefined);
    expect(me1.status).toBe(200);
    const me1Body = await me1.json();
    expect(me1Body.ok).toBe(true);
    expect(me1Body.data.user.anonymous).toBe(true);
    expect(isUuid(me1Body.data.user.id)).toBe(true);
    expect(me1Body.data.dataSource.mode).toBe("synthetic");
    expect(me1Body.data.deployment.simulatorVersion).toEqual(expect.any(String));
    const me2 = await meGet(new NextRequest("http://localhost:3000/api/me", { headers: { cookie } }), undefined);
    expect((await me2.json()).data.user.id).toBe(me1Body.data.user.id);
  });

  it("persists watchlist operations per device via the API", async () => {
    const scan = await scanPost(apiJson("POST", "http://localhost:3000/api/wallets/scan", { address: orionAddress }), undefined);
    const cookie = deviceCookieFrom(scan);

    const add = await watchWalletPost(
      apiJson("POST", "http://localhost:3000/api/watchlist/wallets", { wallet: orionAddress, walletLabel: "API Orion", source: "explorer" }, cookie),
      undefined,
    );
    expect(add.status).toBe(200);
    const addBody = await add.json();
    expect(addBody.ok).toBe(true);
    expect(addBody.data.created).toBe(true);
    expect(addBody.data.item.wallet).toBe(orionAddress);
    expect(addBody.data.trackingNote).toMatch(/future activity/i);

    const list = await watchlistGet(new NextRequest("http://localhost:3000/api/watchlist", { headers: { cookie } }), undefined);
    const listBody = await list.json();
    expect(listBody.ok).toBe(true);
    expect(listBody.data.wallets.map((w: any) => w.wallet)).toContain(orionAddress);
    expect(listBody.data.counts.wallets).toBe(1);

    const paused = await watchWalletPatch(
      apiJson("PATCH", `http://localhost:3000/api/watchlist/wallets/${orionAddress}`, { state: "paused", notes: "later" }, cookie),
      { params: Promise.resolve({ address: orionAddress }) },
    );
    expect(paused.status).toBe(200);
    expect((await paused.json()).data.item.state).toBe("paused");

    const removed = await watchWalletDelete(
      new NextRequest(`http://localhost:3000/api/watchlist/wallets/${orionAddress}`, { method: "DELETE", headers: { cookie } }),
      { params: Promise.resolve({ address: orionAddress }) },
    );
    expect(removed.status).toBe(200);
    expect((await removed.json()).data.removed).toBe(true);

    const after = await watchlistGet(new NextRequest("http://localhost:3000/api/watchlist", { headers: { cookie } }), undefined);
    expect((await after.json()).data.wallets).toHaveLength(0);

    // A different device does not see or mutate the first device's watchlist.
    const otherScan = await scanPost(apiJson("POST", "http://localhost:3000/api/wallets/scan", { address: orionAddress }), undefined);
    const otherCookie = deviceCookieFrom(otherScan);
    expect(otherCookie).not.toBe(cookie);
    const otherList = await watchlistGet(new NextRequest("http://localhost:3000/api/watchlist", { headers: { cookie: otherCookie } }), undefined);
    expect((await otherList.json()).data.wallets).toHaveLength(0);

    // Invalid wallet path / body validation envelopes.
    const badAddr = await watchWalletPatch(
      apiJson("PATCH", "http://localhost:3000/api/watchlist/wallets/not-an-address", { state: "paused" }, cookie),
      { params: Promise.resolve({ address: "not-an-address" }) },
    );
    expect(badAddr.status).toBe(400);
    expect((await badAddr.json()).error.code).toBe("invalid_address");
    const badBody = await watchWalletPost(apiJson("POST", "http://localhost:3000/api/watchlist/wallets", { wallet: "x" }, cookie), undefined);
    expect(badBody.status).toBe(400);
  });

  it("serves wallet, call and leaderboard endpoints with validation and cursor pagination", async () => {
    const scan = await scanPost(apiJson("POST", "http://localhost:3000/api/wallets/scan", { address: orionAddress }), undefined);
    const cookie = deviceCookieFrom(scan);

    const overview = await walletGet(new NextRequest(`http://localhost:3000/api/wallets/${orionAddress}`, { headers: { cookie } }), {
      params: Promise.resolve({ address: orionAddress }),
    });
    expect(overview.status).toBe(200);
    const ovBody = await overview.json();
    expect(ovBody.data.wallet.address).toBe(orionAddress);
    expect(ovBody.data.scores.length).toBe(8);
    expect(ovBody.meta.dataSource).toBe("synthetic");

    const badWallet = await walletGet(new NextRequest("http://localhost:3000/api/wallets/nope"), { params: Promise.resolve({ address: "nope" }) });
    expect(badWallet.status).toBe(400);
    expect((await badWallet.json()).error.code).toBe("invalid_address");

    const calls1 = await callsGet(new NextRequest("http://localhost:3000/api/calls?limit=3&types=watch,exit_reduce&sort=newest"), undefined);
    expect(calls1.status).toBe(200);
    const c1 = await calls1.json();
    expect(c1.data.items).toHaveLength(3);
    expect(c1.data.items.every((c: any) => ["watch", "exit_reduce"].includes(c.callType))).toBe(true);
    expect(c1.data.nextCursor).toEqual(expect.any(String));
    const calls2 = await callsGet(new NextRequest(`http://localhost:3000/api/calls?limit=3&types=watch,exit_reduce&cursor=${encodeURIComponent(c1.data.nextCursor)}`), undefined);
    const c2 = await calls2.json();
    expect(c2.data.items.length).toBeGreaterThan(0);
    expect(c2.data.items.some((c: any) => c1.data.items.some((x: any) => x.id === c.id))).toBe(false);

    const badCalls = await callsGet(new NextRequest("http://localhost:3000/api/calls?limit=9999"), undefined);
    expect(badCalls.status).toBe(400);
    expect((await badCalls.json()).error.code).toBe("validation_error");

    const callId = c1.data.items[0].id;
    const detail = await callDetailGet(new NextRequest(`http://localhost:3000/api/calls/${callId}`), { params: Promise.resolve({ id: callId }) });
    expect(detail.status).toBe(200);
    expect((await detail.json()).data.call.id).toBe(callId);
    const missing = await callDetailGet(new NextRequest("http://localhost:3000/api/calls/not-a-uuid"), { params: Promise.resolve({ id: "not-a-uuid" }) });
    expect(missing.status).toBe(404);
    expect((await missing.json()).error.code).toBe("call_not_found");

    const traders = await tradersGet(new NextRequest("http://localhost:3000/api/leaderboards/traders?limit=3&sort=copyability"), undefined);
    expect(traders.status).toBe(200);
    const tBody = await traders.json();
    expect(tBody.data.rows).toHaveLength(3);
    expect(tBody.data.rows[0].rank).toBe(1);
    const badTraders = await tradersGet(new NextRequest("http://localhost:3000/api/leaderboards/traders?sort=nonsense"), undefined);
    expect(badTraders.status).toBe(400);

    const top = await topCoinsGet(new NextRequest("http://localhost:3000/api/tokens/top-coins"), undefined);
    expect(top.status).toBe(200);
    expect((await top.json()).data.items).toHaveLength(14);
  }, 60_000);

  it("creates paper portfolios and reads performance and simulation profiles through the API", async () => {
    const scan = await scanPost(apiJson("POST", "http://localhost:3000/api/wallets/scan", { address: orionAddress }), undefined);
    const cookie = deviceCookieFrom(scan);

    const create = await paperPost(
      apiJson("POST", "http://localhost:3000/api/paper-portfolios", { name: "API replay", startingBalanceUsd: 2000, backfillHistory: true }, cookie),
      undefined,
    );
    expect(create.status).toBe(200);
    const created = await create.json();
    expect(created.ok).toBe(true);
    expect(created.data.portfolio.trackingMode).toBe("hindsight_replay");
    expect(created.data.portfolio.startingBalanceMicro).toBe("2000000000");
    const id = created.data.portfolio.id as string;

    const perf = await paperPerfGet(new NextRequest(`http://localhost:3000/api/paper-portfolios/${id}/performance`, { headers: { cookie } }), {
      params: Promise.resolve({ id }),
    });
    expect(perf.status).toBe(200);
    const perfBody = await perf.json();
    expect(perfBody.data.trackingMode).toBe("hindsight_replay");
    expect(perfBody.data.positions.length).toBeGreaterThan(0);
    expect(perfBody.data.notes[0]).toMatch(/Hindsight replay/i);

    const list = await paperListGet(new NextRequest("http://localhost:3000/api/paper-portfolios", { headers: { cookie } }), undefined);
    expect((await list.json()).data.items.some((s: any) => s.portfolio.id === id)).toBe(true);

    // Another device gets 404 for this portfolio.
    const otherScan = await scanPost(apiJson("POST", "http://localhost:3000/api/wallets/scan", { address: orionAddress }), undefined);
    const otherCookie = deviceCookieFrom(otherScan);
    const forbidden = await paperPerfGet(new NextRequest(`http://localhost:3000/api/paper-portfolios/${id}/performance`, { headers: { cookie: otherCookie } }), {
      params: Promise.resolve({ id }),
    });
    expect(forbidden.status).toBe(404);

    const badCreate = await paperPost(apiJson("POST", "http://localhost:3000/api/paper-portfolios", { startingBalanceUsd: 1 }, cookie), undefined);
    expect(badCreate.status).toBe(400);
    expect((await badCreate.json()).error.code).toBe("validation_error");

    const profiles = await profilesGet(new NextRequest("http://localhost:3000/api/simulations/profiles", { headers: { cookie } }), undefined);
    expect(profiles.status).toBe(200);
    const pBody = await profiles.json();
    const ids = pBody.data.items.map((p: any) => p.id);
    expect(ids).toEqual(expect.arrayContaining(["conservative", "standard", "aggressive"]));
    expect(pBody.data.note).toMatch(/paper trading only/i);
  }, 60_000);
});
