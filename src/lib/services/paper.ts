import { and, asc, desc, eq } from "drizzle-orm";
import { schema } from "@/lib/db";
import {
  CALL_TYPE_LABELS,
  type CallOutcome,
  type CallType,
  type SimulationProfileParams,
  type TokenInfo,
} from "@/lib/domain/types";
import { evaluateCall } from "@/lib/calls/engine";
import { divRound, usdToMicro } from "@/lib/math/decimal";
import { getDataSourceStatus } from "@/lib/providers/registry";
import { buildMarketLookup } from "./graph";
import { loadTokens, nowTs, type Db } from "./runtime";
import { DEFAULT_PROFILE_ID, getProfile } from "./profiles";
import { callRowToDraft } from "./calls";

export class PaperError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "PaperError";
    this.status = status;
  }
}

const ENTRY_CALL_TYPES: CallType[] = ["potential_entry", "entry_eligible"];
const EXCLUDED_NOTE = "Only potential_entry and entry_eligible calls are followed by paper portfolios. Watch, avoid, exit/reduce and risk-alert calls are informational for paper books.";

export interface PaperPortfolioRow {
  id: string;
  userId: string;
  name: string;
  profileId: string;
  startingBalanceMicro: string;
  backfillFromTs: number | null;
  createdAt: string;
  updatedAt: string;
  trackingMode: "forward" | "hindsight_replay";
}

function toRow(r: typeof schema.paperPortfolios.$inferSelect): PaperPortfolioRow {
  return {
    id: r.id,
    userId: r.userId,
    name: r.name,
    profileId: r.profileId,
    startingBalanceMicro: String(r.startingBalanceMicro),
    backfillFromTs: r.backfillFromTs === null ? null : Number(r.backfillFromTs),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    trackingMode: r.backfillFromTs === null ? "forward" : "hindsight_replay",
  };
}

export async function createPaperPortfolio(
  db: Db,
  userId: string,
  input: { name?: string; profileId?: string; startingBalanceUsd?: number; backfillHistory?: boolean },
): Promise<PaperPortfolioRow> {
  const profileId = input.profileId ?? DEFAULT_PROFILE_ID;
  const profile = await getProfile(db, profileId, userId);
  if (!profile) throw new PaperError(`Simulation profile '${profileId}' was not found.`, 404);
  const startingBalanceUsd = input.startingBalanceUsd ?? 10_000;
  if (!Number.isFinite(startingBalanceUsd) || startingBalanceUsd < 100 || startingBalanceUsd > 100_000_000) {
    throw new PaperError("startingBalanceUsd must be between 100 and 100,000,000.", 400);
  }
  const name = (input.name ?? "Default paper book").trim().slice(0, 80) || "Default paper book";
  const now = new Date();
  let backfillFromTs: number | null = null;
  if (input.backfillHistory) {
    // Explicit hindsight replay: start from the earliest observed call in the dataset.
    const earliest = await db.select({ ts: schema.calls.createdAtTs }).from(schema.calls).orderBy(asc(schema.calls.createdAtTs)).limit(1);
    backfillFromTs = earliest.length > 0 ? Number(earliest[0]!.ts) : Math.floor(Date.now() / 1000);
  }
  const existing = await db.select({ id: schema.paperPortfolios.id }).from(schema.paperPortfolios).where(eq(schema.paperPortfolios.userId, userId));
  if (existing.length >= 10) throw new PaperError("A user can keep at most 10 paper portfolios in this MVP.", 400);
  const inserted = await db
    .insert(schema.paperPortfolios)
    .values({
      userId,
      name,
      profileId,
      startingBalanceMicro: usdToMicro(startingBalanceUsd).toString(),
      backfillFromTs,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return toRow(inserted[0]!);
}

export async function listPaperPortfolios(db: Db, userId: string): Promise<PaperPortfolioRow[]> {
  const rows = await db.select().from(schema.paperPortfolios).where(eq(schema.paperPortfolios.userId, userId)).orderBy(desc(schema.paperPortfolios.createdAt));
  return rows.map(toRow);
}

export async function updatePaperPortfolio(
  db: Db,
  userId: string,
  id: string,
  patch: { name?: string; profileId?: string },
): Promise<PaperPortfolioRow> {
  const rows = await db.select().from(schema.paperPortfolios).where(and(eq(schema.paperPortfolios.id, id), eq(schema.paperPortfolios.userId, userId))).limit(1);
  const row = rows[0];
  if (!row) throw new PaperError("Paper portfolio not found.", 404);
  if (patch.profileId) {
    const profile = await getProfile(db, patch.profileId, userId);
    if (!profile) throw new PaperError(`Simulation profile '${patch.profileId}' was not found.`, 404);
  }
  const updated = await db
    .update(schema.paperPortfolios)
    .set({
      name: patch.name !== undefined ? patch.name.trim().slice(0, 80) || row.name : row.name,
      profileId: patch.profileId ?? row.profileId,
      updatedAt: new Date(),
    })
    .where(eq(schema.paperPortfolios.id, id))
    .returning();
  return toRow(updated[0]!);
}

export async function deletePaperPortfolio(db: Db, userId: string, id: string): Promise<boolean> {
  const res = await db.delete(schema.paperPortfolios).where(and(eq(schema.paperPortfolios.id, id), eq(schema.paperPortfolios.userId, userId))).returning({ id: schema.paperPortfolios.id });
  return res.length > 0;
}

export interface PaperPositionRow {
  callId: string;
  tokenMint: string;
  tokenSymbol: string;
  tokenName: string;
  callType: CallType;
  callTypeLabel: string;
  triggerLabel: string;
  createdAt: number;
  firstObservableAt: number;
  attemptTs: number | null;
  status: string;
  isOpen: boolean;
  isClosed: boolean;
  entryReferencePriceUsd: string | null;
  simulatedFillPriceUsd: string | null;
  exitPriceUsd: string | null;
  qtyRaw: string | null;
  filledUsdMicro: string | null;
  feesMicro: string;
  simulatedPnlMicro: string;
  simulatedRoiPct: number | null;
  exitReason: string | null;
  exitTsTs: number | null;
  holdingSeconds: number | null;
  benchmarkBuyHoldPnlPct: number | null;
  notes: string[];
  riskFlags: string[];
}

export interface PaperSkippedRow {
  callId: string;
  tokenSymbol: string;
  callType: CallType;
  callTypeLabel: string;
  triggerLabel: string;
  createdAt: number;
  status: string;
  reason: string;
}

export interface PaperPerformance {
  portfolio: PaperPortfolioRow;
  profile: { id: string; name: string; params: SimulationProfileParams };
  generatedAt: number;
  dataSource: "synthetic" | "live";
  trackingMode: "forward" | "hindsight_replay";
  trackedFromTs: number;
  startingBalanceMicro: string;
  endingEquityMicro: string;
  realizedPnlMicro: string;
  unrealizedPnlMicro: string;
  netPnlMicro: string;
  roiPct: number;
  counts: {
    callsConsidered: number;
    followed: number;
    closed: number;
    wins: number;
    losses: number;
    active: number;
    skippedMissed: number;
    skippedRejected: number;
    skippedFailed: number;
    excludedNonEntryCalls: number;
  };
  winRate: number | null;
  avgClosedRoiPct: number | null;
  avgBenchmarkPct: number | null;
  positions: PaperPositionRow[];
  skipped: PaperSkippedRow[];
  equityCurve: Array<{ ts: number; label: string; equityMicro: string; realizedMicro: string; unrealizedMicro: string }>;
  freshness: { computedAt: number; coverageNote: string };
  notes: string[];
}

/**
 * Compute a paper portfolio's performance by deterministically evaluating every eligible call
 * observed during the portfolio's tracking window under the portfolio's execution profile.
 * Evaluation is reproducible (same simulator + call rules) and does not mutate call history.
 */
export async function getPaperPortfolioPerformance(db: Db, userId: string, portfolioId: string): Promise<PaperPerformance | null> {
  const rows = await db.select().from(schema.paperPortfolios).where(and(eq(schema.paperPortfolios.id, portfolioId), eq(schema.paperPortfolios.userId, userId))).limit(1);
  const row = rows[0];
  if (!row) return null;
  const portfolio = toRow(row);
  const profile = await getProfile(db, row.profileId, userId);
  if (!profile) throw new PaperError("The portfolio's simulation profile no longer exists.", 409);
  const params = profile.params;
  const now = nowTs();
  const status = getDataSourceStatus();

  const createdAtTs = Math.floor(row.createdAt.getTime() / 1000);
  const trackedFromTs = row.backfillFromTs === null ? createdAtTs : Number(row.backfillFromTs);
  const allCalls = await db.select().from(schema.calls).orderBy(asc(schema.calls.createdAtTs));

  const excluded = allCalls.filter((c) => !ENTRY_CALL_TYPES.includes(c.callType as CallType)).length;
  const windowCalls = allCalls.filter((c) => Number(c.createdAtTs) >= trackedFromTs && ENTRY_CALL_TYPES.includes(c.callType as CallType));

  const positions: PaperPositionRow[] = [];
  const skipped: PaperSkippedRow[] = [];
  const startMicro = BigInt(String(row.startingBalanceMicro));
  const solPriceMicro = usdToMicro(params.feeSolPriceUsd);
  void solPriceMicro;
  void divRound;

  if (windowCalls.length > 0) {
    const mints = [...new Set(windowCalls.map((c) => c.tokenMint))];
    const minTs = Math.min(...windowCalls.map((c) => Number(c.firstObservableAt)));
    const market = await buildMarketLookup(mints, Math.max(0, minTs - 3600), now);
    const prices = {
      priceAt: (mint: string, ts: number) => market.priceAt(mint, ts),
      latest: (mint: string) => market.latest(mint),
      series: (mint: string, from: number, to: number, max?: number) => market.series(mint, from, to, max),
    };
    const tokenMap = await loadTokens(db, mints);
    const fallbackToken = (mint: string, symbol: string, name: string): TokenInfo => ({ mint, symbol, name, decimals: 6, launchTime: null });

    for (const c of windowCalls) {
      const draft = { ...callRowToDraft(c), profileId: profile.id, profileName: profile.name, profileSnapshot: params };
      const token = tokenMap.get(c.tokenMint) ?? fallbackToken(c.tokenMint, c.tokenSymbol, c.tokenName);
      const evaluation = evaluateCall({ draft, token, prices, now });
      const o: CallOutcome = evaluation.outcome;
      const attemptTs = typeof o.detail.attemptTs === "number" ? o.detail.attemptTs : null;
      const exitTs = typeof o.detail.exitTs === "number" ? o.detail.exitTs : null;
      const isClosed = evaluation.status === "closed";
      const isOpen = ["active", "published", "filled", "partially_filled"].includes(evaluation.status);
      if (evaluation.status === "missed" || evaluation.status === "rejected" || evaluation.status === "failed") {
        skipped.push({
          callId: c.id,
          tokenSymbol: c.tokenSymbol,
          callType: c.callType as CallType,
          callTypeLabel: CALL_TYPE_LABELS[c.callType as CallType] ?? c.callType,
          triggerLabel: c.triggerLabel,
          createdAt: Number(c.createdAtTs),
          status: evaluation.status,
          reason: o.notes[0] ?? `Paper entry ${evaluation.status}.`,
        });
        continue;
      }
      positions.push({
        callId: c.id,
        tokenMint: c.tokenMint,
        tokenSymbol: c.tokenSymbol,
        tokenName: c.tokenName,
        callType: c.callType as CallType,
        callTypeLabel: CALL_TYPE_LABELS[c.callType as CallType] ?? c.callType,
        triggerLabel: c.triggerLabel,
        createdAt: Number(c.createdAtTs),
        firstObservableAt: Number(c.firstObservableAt),
        attemptTs,
        status: evaluation.status,
        isOpen,
        isClosed,
        entryReferencePriceUsd: o.entryReferencePriceUsd,
        simulatedFillPriceUsd: o.simulatedFillPriceUsd,
        exitPriceUsd: o.exitPriceUsd,
        qtyRaw: o.qtyRaw,
        filledUsdMicro: o.filledUsdMicro,
        feesMicro: o.feesMicro,
        simulatedPnlMicro: o.simulatedPnlMicro,
        simulatedRoiPct: o.simulatedRoiPct,
        exitReason: o.exitReason,
        exitTsTs: exitTs,
        holdingSeconds: o.holdingSeconds,
        benchmarkBuyHoldPnlPct: o.benchmarkBuyHoldPnlPct,
        notes: o.notes,
        riskFlags: (c.riskFlags ?? []) as string[],
      });
    }
  }

  // Aggregate realized / unrealized and build equity curve from closed exits.
  let realized = 0n;
  let unrealized = 0n;
  const closed = positions.filter((p) => p.isClosed);
  const open = positions.filter((p) => p.isOpen);
  for (const p of closed) realized += BigInt(p.simulatedPnlMicro || "0");
  for (const p of open) unrealized += BigInt(p.simulatedPnlMicro || "0");
  const startingTs = row.backfillFromTs === null ? createdAtTs : trackedFromTs;
  const curve: PaperPerformance["equityCurve"] = [
    { ts: startingTs, label: "Start", equityMicro: startMicro.toString(), realizedMicro: "0", unrealizedMicro: "0" },
  ];
  const orderedClosed = [...closed].sort((a, b) => (a.exitTsTs ?? a.attemptTs ?? a.createdAt) - (b.exitTsTs ?? b.attemptTs ?? b.createdAt));
  let cum = 0n;
  for (const p of orderedClosed) {
    const pnl = BigInt(p.simulatedPnlMicro || "0");
    cum += pnl;
    curve.push({
      ts: p.exitTsTs ?? p.attemptTs ?? p.createdAt,
      label: `Exit ${p.tokenSymbol} (${p.exitReason ?? p.status})`,
      equityMicro: (startMicro + cum + unrealized).toString(),
      realizedMicro: cum.toString(),
      unrealizedMicro: unrealized.toString(),
    });
  }
  if (open.length > 0) {
    curve.push({ ts: now, label: "Mark to market (open positions)", equityMicro: (startMicro + cum + unrealized).toString(), realizedMicro: cum.toString(), unrealizedMicro: unrealized.toString() });
  }

  const wins = closed.filter((p) => BigInt(p.simulatedPnlMicro || "0") > 0n).length;
  const losses = closed.length - wins;
  const closedRois = closed.map((p) => p.simulatedRoiPct).filter((n): n is number => n !== null && Number.isFinite(n));
  const benchmarks = positions.map((p) => p.benchmarkBuyHoldPnlPct).filter((n): n is number => n !== null && Number.isFinite(n));
  const net = realized + unrealized;
  const ending = startMicro + net;
  const skippedMissed = skipped.filter((s) => s.status === "missed").length;
  const skippedRejected = skipped.filter((s) => s.status === "rejected").length;
  const skippedFailed = skipped.filter((s) => s.status === "failed").length;

  return {
    portfolio,
    profile: { id: profile.id, name: profile.name, params },
    generatedAt: now,
    dataSource: status.mode,
    trackingMode: row.backfillFromTs === null ? "forward" : "hindsight_replay",
    trackedFromTs,
    startingBalanceMicro: startMicro.toString(),
    endingEquityMicro: ending.toString(),
    realizedPnlMicro: realized.toString(),
    unrealizedPnlMicro: unrealized.toString(),
    netPnlMicro: net.toString(),
    roiPct: Number(startMicro) > 0 ? (Number(net) / Number(startMicro)) * 100 : 0,
    counts: {
      callsConsidered: allCalls.filter((c) => Number(c.createdAtTs) >= trackedFromTs).length,
      followed: positions.length,
      closed: closed.length,
      wins,
      losses,
      active: open.length,
      skippedMissed,
      skippedRejected,
      skippedFailed,
      excludedNonEntryCalls: excluded,
    },
    winRate: closed.length > 0 ? wins / closed.length : null,
    avgClosedRoiPct: closedRois.length > 0 ? closedRois.reduce((a, b) => a + b, 0) / closedRois.length : null,
    avgBenchmarkPct: benchmarks.length > 0 ? benchmarks.reduce((a, b) => a + b, 0) / benchmarks.length : null,
    positions: [...positions].sort((a, b) => b.createdAt - a.createdAt),
    skipped: skipped.sort((a, b) => b.createdAt - a.createdAt),
    equityCurve: curve,
    freshness: {
      computedAt: now,
      coverageNote: "Paper performance is recomputed deterministically from call history and the provider's price lookup each time it is requested; it is not persisted as account equity.",
    },
    notes: [
      row.backfillFromTs === null
        ? `Forward tracking: this portfolio only follows calls first observed at/after ${new Date(createdAtTs * 1000).toISOString()}. Activity before that was not monitored.`
        : `Hindsight replay (backfilled): this portfolio applies its rules to calls from ${new Date(trackedFromTs * 1000).toISOString()} onward using the current profile parameters. It is a historical replay, not live paper tracking.`,
      "Paper simulation only. No orders were placed, signed or broadcast; no real funds are involved.",
      "Every followed call is simulated with detection delay + execution latency, modeled slippage, DEX fees, price impact, Solana fees, liquidity caps and the profile's exit rules. Positions marked unexitable are carried at zero realizable value.",
      EXCLUDED_NOTE,
      status.mode === "synthetic" ? "Synthetic fixture prices and calls — not live market data." : "Live-provider prices; coverage and freshness vary by token.",
    ],
  };
}

export interface PaperPortfolioSummary {
  portfolio: PaperPortfolioRow;
  profileName: string;
  startingBalanceMicro: string;
  endingEquityMicro: string;
  netPnlMicro: string;
  roiPct: number;
  openPositions: number;
  closedPositions: number;
  wins: number;
  losses: number;
  callsFollowed: number;
  skipped: number;
}

export async function listPaperPortfolioSummaries(db: Db, userId: string): Promise<PaperPortfolioSummary[]> {
  const portfolios = await listPaperPortfolios(db, userId);
  const out: PaperPortfolioSummary[] = [];
  for (const p of portfolios) {
    const perf = await getPaperPortfolioPerformance(db, userId, p.id);
    if (!perf) continue;
    out.push({
      portfolio: p,
      profileName: perf.profile.name,
      startingBalanceMicro: perf.startingBalanceMicro,
      endingEquityMicro: perf.endingEquityMicro,
      netPnlMicro: perf.netPnlMicro,
      roiPct: perf.roiPct,
      openPositions: perf.counts.active,
      closedPositions: perf.counts.closed,
      wins: perf.counts.wins,
      losses: perf.counts.losses,
      callsFollowed: perf.counts.followed,
      skipped: perf.counts.skippedMissed + perf.counts.skippedRejected + perf.counts.skippedFailed,
    });
  }
  return out;
}
