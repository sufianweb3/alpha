import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { schema } from "@/lib/db";
import {
  CALL_TYPE_LABELS,
  CALL_TYPES,
  type AnalyticsSnapshot,
  type CallOutcome,
  type CallRecord,
  type CallStatus,
  type CallTriggerWallet,
  type CallType,
  type NetworkSummary,
  type SimulationProfileParams,
  type TokenInfo,
} from "@/lib/domain/types";
import { SCORE_FORMULA } from "@/lib/scoring/formula";
import {
  CALL_ENGINE_VERSION,
  CALL_RULE_VERSION,
  evaluateCall,
  generateCallDrafts,
  type CallDraft,
  type CallRuleWallet,
} from "@/lib/calls/engine";
import type { PriceLookup } from "@/lib/accounting/engine";
import { getDataSourceStatus } from "@/lib/providers/registry";
import type { MarketLookup } from "@/lib/providers/types";
import { buildMarketLookup } from "./graph";
import { loadEventsForWallets, loadTokens, nowTs, type Db } from "./runtime";
import { DEFAULT_PROFILE_ID, getProfile } from "./profiles";

const ENTRY_CALL_TYPES: CallType[] = ["watch", "potential_entry", "entry_eligible"];
const INFORMATIONAL_CALL_TYPES: CallType[] = ["avoid", "exit_reduce", "risk_alert"];
const FINAL_STATUSES: CallStatus[] = ["missed", "rejected", "failed", "closed"];

function asPriceLookup(m: MarketLookup): PriceLookup {
  return {
    priceAt: (mint, ts) => m.priceAt(mint, ts),
    latest: (mint) => m.latest(mint),
    series: (mint, from, to, max) => m.series(mint, from, to, max),
  };
}

// ---------------------------------------------------------------------------
// Call generation
// ---------------------------------------------------------------------------
export interface GenerateCallsResult {
  generated: number;
  inserted: number;
  ruleVersion: string;
  walletsUsed: number;
}

export async function generateCalls(db: Db, options: { profileId?: string } = {}): Promise<GenerateCallsResult> {
  const now = nowTs();
  const status = getDataSourceStatus();
  const profileId = options.profileId ?? DEFAULT_PROFILE_ID;
  const profile = (await getProfile(db, profileId, null)) ?? (await getProfile(db, DEFAULT_PROFILE_ID, null));
  const params: SimulationProfileParams = profile!.params;
  const profileName = profile!.name;

  const walletRows = await db.select().from(schema.solanaWallets);
  const tokens = await loadTokens(db);
  const analyticsRows = await db.select().from(schema.walletAnalyticsSnapshots);
  const scoreRows = await db.select().from(schema.walletScoreSnapshots);
  const networkRows = await db.select().from(schema.walletNetworkSnapshots);
  const clusterRows = await db.select().from(schema.walletClusters);
  const clusterKeyById = new Map(clusterRows.map((c) => [c.id, c.clusterKey]));
  const clusterIdByKey = new Map(clusterRows.map((c) => [c.clusterKey, c.id]));

  // Latest analytics & score per wallet.
  const latestAnalytics = new Map<string, (typeof analyticsRows)[number]>();
  for (const r of analyticsRows) {
    const cur = latestAnalytics.get(r.wallet);
    if (!cur || r.computedAt.getTime() > cur.computedAt.getTime() || (r.computedAt.getTime() === cur.computedAt.getTime() && r.id > cur.id)) {
      latestAnalytics.set(r.wallet, r);
    }
  }
  const latestScores = new Map<string, (typeof scoreRows)[number]>();
  for (const r of scoreRows) {
    const cur = latestScores.get(r.wallet);
    if (!cur || r.computedAt.getTime() > cur.computedAt.getTime() || (r.computedAt.getTime() === cur.computedAt.getTime() && r.id > cur.id)) {
      latestScores.set(r.wallet, r);
    }
  }
  const networkByWallet = new Map<string, NetworkSummary>();
  for (const r of networkRows) {
    const n = r.network as unknown as { clusterId?: string | null; clusterKey?: string | null };
    networkByWallet.set(r.wallet, {
      relationshipCount: Number((r.network as Record<string, unknown>).relationshipCount ?? 0),
      directRelationshipCount: 0,
      inferredRelationshipCount: 0,
      distinctCounterparties: 0,
      fundingSourcesCount: 0,
      fundedWalletsCount: 0,
      totalSolReceivedFromTrackedSources: "0",
      clusterId: n.clusterId ?? (n.clusterKey ? (clusterIdByKey.get(n.clusterKey) ?? null) : null),
      clusterSize: Number((r.network as Record<string, unknown>).clusterSize ?? 1),
      sharedLaunchCount: 0,
      influenceScoreRaw: 0,
      notes: [],
    });
  }

  const addresses = walletRows.map((w) => w.address);
  const eventsByWallet = await loadEventsForWallets(db, addresses);

  const ruleWallets: CallRuleWallet[] = [];
  for (const w of walletRows) {
    const aRow = latestAnalytics.get(w.address);
    const sRow = latestScores.get(w.address);
    if (!aRow || !sRow) continue;
    const events = eventsByWallet.get(w.address) ?? [];
    if (events.length === 0) continue;
    const analytics = aRow.analytics as unknown as AnalyticsSnapshot;
    const scores = sRow.scores as Record<string, number>;
    const copyScore = Number(scores.copyTrading ?? 0);
    const earlyLaunchScore = Number(scores.earlyLaunch ?? 0);
    const botScore = Number(scores.botProbability ?? 0);
    const dataConfidence = Number(scores.dataConfidence ?? 0);
    const closedTrades = Number(analytics.metrics?.closedTrades ?? 0);
    const realizedPnlMicro = String(analytics.metrics?.realizedPnlMicro ?? "0");
    const network = networkByWallet.get(w.address);
    const clusterId = network?.clusterId ?? null;
    const clusterKey = clusterId ? (clusterKeyById.get(clusterId) ?? null) : null;
    const qualifyingLaunches = (analytics.launches ?? []).filter((l) => l.isQualifying);
    ruleWallets.push({
      wallet: w.address,
      label: w.label ?? `${w.address.slice(0, 4)}…${w.address.slice(-4)}`,
      clusterKey,
      copyScore,
      earlyLaunchScore,
      dataConfidence,
      closedTrades,
      realizedPnlMicro,
      botScore,
      isHighQualityTrader:
        copyScore >= SCORE_FORMULA.thresholds.highQualityTraderCopyScore &&
        closedTrades >= SCORE_FORMULA.thresholds.minClosedTradesForCopy &&
        botScore < 60 &&
        dataConfidence >= 50,
      isInsiderCandidate:
        earlyLaunchScore >= SCORE_FORMULA.thresholds.insiderCandidateScore && qualifyingLaunches.length >= 1,
      events,
      launches: analytics.launches ?? [],
    });
  }

  // Only consider tokens that are relevant (have events).
  const relevantMints = new Set(ruleWallets.flatMap((w) => w.events.map((e) => e.mint).filter((m): m is string => Boolean(m))));
  const tokenMap = new Map<string, TokenInfo>();
  for (const [mint, t] of tokens) if (relevantMints.has(mint)) tokenMap.set(mint, t);

  const minTs = ruleWallets.length > 0 ? Math.min(...ruleWallets.flatMap((w) => w.events.map((e) => e.blockTime))) : now;
  const marketLookup = [...relevantMints].length > 0 ? await buildMarketLookup([...relevantMints], Math.max(0, minTs - 3600), now) : null;
  const priceAt = (mint: string, ts: number): { priceUsd: string; liquidityUsd: number } | null => {
    const p = marketLookup?.priceAt(mint, ts);
    return p ? { priceUsd: p.priceUsd, liquidityUsd: Math.max(0, Number(p.liquidityUsd)) } : null;
  };

  const drafts = generateCallDrafts({
    wallets: ruleWallets,
    tokens: tokenMap,
    priceAt,
    series: marketLookup ? (mint, from, to, max) => marketLookup.series(mint, from, to, max).map((p) => ({ ts: p.ts, priceUsd: p.priceUsd, liquidityUsd: p.liquidityUsd })) : undefined,
    params,
    profileId,
    profileName,
    dataSource: status.mode,
    now,
    ruleVersion: CALL_RULE_VERSION,
  });

  let inserted = 0;
  const insertedCalls: Array<{ id: string; draft: CallDraft }> = [];
  for (const draft of drafts) {
    const clusterIds = draft.clusterKeys.map((k) => clusterIdByKey.get(k)).filter((x): x is string => Boolean(x));
    const res = await db
      .insert(schema.calls)
      .values({
        tokenMint: draft.tokenMint,
        tokenSymbol: draft.tokenSymbol,
        tokenName: draft.tokenName,
        triggerWallets: draft.triggerWallets,
        clusterIds,
        triggerType: draft.triggerType,
        triggerLabel: draft.triggerLabel,
        ruleVersion: draft.ruleVersion,
        callType: draft.callType,
        createdAtTs: draft.createdAtTs,
        firstObservableAt: draft.firstObservableAt,
        marketSnapshot: draft.marketSnapshot,
        suggestedEntryRangeUsd: draft.suggestedEntryRangeUsd,
        assumedOrderUsd: draft.assumedOrderUsd,
        expectedSlippageBps: draft.expectedSlippageBps,
        expectedFeesUsd: draft.expectedFeesUsd,
        riskFlags: draft.riskFlags,
        invalidationCondition: draft.invalidationCondition,
        exitLogic: draft.exitLogic,
        evaluationHorizonHours: draft.evaluationHorizonHours,
        confidence: draft.confidence,
        evidenceSummary: draft.evidenceSummary,
        profileId: draft.profileId,
        profileName: draft.profileName,
        profileSnapshot: draft.profileSnapshot,
        status: "detected",
        simulatorVersion: CALL_ENGINE_VERSION,
        dataSource: draft.dataSource,
        dedupeKey: draft.dedupeKey,
      })
      .onConflictDoNothing({ target: schema.calls.dedupeKey })
      .returning({ id: schema.calls.id });
    if (res.length > 0) {
      inserted += 1;
      const callId = res[0]!.id;
      insertedCalls.push({ id: callId, draft });
      const evidenceRows: Array<typeof schema.callEvidence.$inferInsert> = draft.evidenceSummary.map((line, i) => ({
        callId,
        evidenceType: i === 0 ? "trigger" : "supporting",
        reference: draft.dedupeKey,
        description: line,
        data: { index: i, triggerType: draft.triggerType, ruleVersion: draft.ruleVersion },
      }));
      evidenceRows.push({
        callId,
        evidenceType: "market_snapshot",
        reference: draft.dedupeKey,
        description: `Reference price ${draft.marketSnapshot.referencePriceUsd ?? "n/a"} USD; pool liquidity ${draft.marketSnapshot.liquidityUsd ?? "n/a"} USD at ${draft.marketSnapshot.capturedAt}. Source: ${draft.marketSnapshot.priceSource}.`,
        data: draft.marketSnapshot as unknown as Record<string, unknown>,
      });
      await db.insert(schema.callEvidence).values(evidenceRows);
      await db
        .insert(schema.callEvents)
        .values({
          callId,
          seq: 0,
          atTs: draft.createdAtTs,
          fromStatus: null,
          toStatus: "detected",
          eventType: "detected",
          detail: { triggerType: draft.triggerType, triggerLabel: draft.triggerLabel, ruleVersion: draft.ruleVersion },
        })
        .onConflictDoNothing();
    }
  }

  return { generated: drafts.length, inserted, ruleVersion: CALL_RULE_VERSION, walletsUsed: ruleWallets.length };
}

// ---------------------------------------------------------------------------
// Call evaluation
// ---------------------------------------------------------------------------
export interface EvaluateCallsResult {
  evaluated: number;
  updated: number;
  active: number;
  closed: number;
  missed: number;
  rejected: number;
  failed: number;
  informational: number;
}

interface CallRow {
  id: string;
  tokenMint: string;
  tokenSymbol: string;
  tokenName: string;
  triggerWallets: unknown;
  clusterIds: unknown;
  triggerType: string;
  triggerLabel: string;
  ruleVersion: string;
  callType: string;
  createdAtTs: number;
  firstObservableAt: number;
  marketSnapshot: unknown;
  suggestedEntryRangeUsd: unknown;
  assumedOrderUsd: string;
  expectedSlippageBps: number;
  expectedFeesUsd: string;
  riskFlags: unknown;
  invalidationCondition: string;
  exitLogic: string;
  evaluationHorizonHours: number;
  confidence: string;
  evidenceSummary: unknown;
  profileId: string;
  profileName: string;
  profileSnapshot: unknown;
  status: string;
  simulatorVersion: string;
  dataSource: string;
  dedupeKey: string;
}

function rowToDraft(row: CallRow): CallDraft {
  return {
    tokenMint: row.tokenMint,
    tokenSymbol: row.tokenSymbol,
    tokenName: row.tokenName,
    triggerWallets: (row.triggerWallets ?? []) as CallTriggerWallet[],
    clusterKeys: [],
    triggerType: row.triggerType,
    triggerLabel: row.triggerLabel,
    ruleVersion: row.ruleVersion,
    callType: row.callType as CallType,
    createdAtTs: Number(row.createdAtTs),
    firstObservableAt: Number(row.firstObservableAt),
    marketSnapshot: row.marketSnapshot as CallRecord["marketSnapshot"],
    suggestedEntryRangeUsd: row.suggestedEntryRangeUsd as CallRecord["suggestedEntryRangeUsd"],
    assumedOrderUsd: row.assumedOrderUsd,
    expectedSlippageBps: Number(row.expectedSlippageBps),
    expectedFeesUsd: row.expectedFeesUsd,
    riskFlags: (row.riskFlags ?? []) as string[],
    invalidationCondition: row.invalidationCondition,
    exitLogic: row.exitLogic,
    evaluationHorizonHours: Number(row.evaluationHorizonHours),
    confidence: row.confidence as "low" | "medium" | "high",
    evidenceSummary: (row.evidenceSummary ?? []) as string[],
    profileId: row.profileId,
    profileName: row.profileName,
    profileSnapshot: row.profileSnapshot as SimulationProfileParams,
    dataSource: row.dataSource as "synthetic" | "live",
    dedupeKey: row.dedupeKey,
  };
}

export function callRowToDraft(row: typeof schema.calls.$inferSelect): CallDraft {
  return rowToDraft(row as unknown as CallRow);
}

export async function evaluateCalls(db: Db, options: { callIds?: string[] } = {}): Promise<EvaluateCallsResult> {
  const now = nowTs();
  const rows = options.callIds
    ? await db.select().from(schema.calls).where(inArray(schema.calls.id, options.callIds))
    : await db.select().from(schema.calls);
  if (rows.length === 0) {
    return { evaluated: 0, updated: 0, active: 0, closed: 0, missed: 0, rejected: 0, failed: 0, informational: 0 };
  }
  const mints = [...new Set(rows.map((r) => r.tokenMint))];
  const minTs = Math.min(...rows.map((r) => Number(r.firstObservableAt)));
  const market = await buildMarketLookup(mints, Math.max(0, minTs - 3600), now);
  const prices = asPriceLookup(market);
  const tokenMap = await loadTokens(db, mints);

  const result: EvaluateCallsResult = { evaluated: 0, updated: 0, active: 0, closed: 0, missed: 0, rejected: 0, failed: 0, informational: 0 };

  for (const row of rows) {
    const draft = rowToDraft(row as unknown as CallRow);
    const token: TokenInfo = tokenMap.get(draft.tokenMint) ?? {
      mint: draft.tokenMint,
      symbol: draft.tokenSymbol,
      name: draft.tokenName,
      decimals: 6,
      launchTime: null,
    };
    const existingEvents = await db
      .select()
      .from(schema.callEvents)
      .where(eq(schema.callEvents.callId, row.id))
      .orderBy(asc(schema.callEvents.seq));
    const evaluation = evaluateCall({
      draft,
      token,
      prices,
      now,
      existingStatus: row.status as CallStatus,
    });
    result.evaluated += 1;

    // Append-only lifecycle events: only append events after a matching prefix so existing
    // recorded history is never rewritten. The initial "detected" event already exists.
    const existingComparable = existingEvents.map((e) => ({ atTs: Number(e.atTs), eventType: e.eventType, toStatus: e.toStatus }));
    const newComparable = evaluation.events.map((e) => ({ atTs: e.atTs, eventType: e.eventType, toStatus: e.toStatus }));
    const prefixMatches =
      existingComparable.length <= newComparable.length &&
      existingComparable.every((e, i) => e.atTs === newComparable[i]!.atTs && e.eventType === newComparable[i]!.eventType);
    let appended = 0;
    if (prefixMatches) {
      const toAppend = evaluation.events.slice(existingComparable.length);
      for (let i = 0; i < toAppend.length; i++) {
        const ev = toAppend[i]!;
        await db
          .insert(schema.callEvents)
          .values({
            callId: row.id,
            seq: existingEvents.length + i,
            atTs: ev.atTs,
            fromStatus: ev.fromStatus,
            toStatus: ev.toStatus,
            eventType: ev.eventType,
            detail: ev.detail,
          })
          .onConflictDoNothing();
        appended += 1;
      }
    }

    const statusChanged = evaluation.status !== row.status;
    if (statusChanged) {
      await db.update(schema.calls).set({ status: evaluation.status }).where(eq(schema.calls.id, row.id));
    }
    const outcome: CallOutcome = { ...evaluation.outcome, callId: row.id };
    const existingOutcome = await db.select().from(schema.callOutcomes).where(eq(schema.callOutcomes.callId, row.id)).limit(1);
    const outcomeChanged =
      existingOutcome.length === 0 ||
      existingOutcome[0]!.finalStatus !== outcome.finalStatus ||
      existingOutcome[0]!.simulatedPnlMicro !== outcome.simulatedPnlMicro ||
      JSON.stringify(existingOutcome[0]!.outcome) !== JSON.stringify(outcome);
    if (outcomeChanged) {
      await db
        .insert(schema.callOutcomes)
        .values({
          callId: row.id,
          finalStatus: outcome.finalStatus,
          outcome: outcome as unknown as Record<string, unknown>,
          simulatedPnlMicro: outcome.simulatedPnlMicro,
          simulatedRoiPct: outcome.simulatedRoiPct,
          evaluatedAt: new Date(now * 1000),
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: schema.callOutcomes.callId,
          set: {
            finalStatus: outcome.finalStatus,
            outcome: outcome as unknown as Record<string, unknown>,
            simulatedPnlMicro: outcome.simulatedPnlMicro,
            simulatedRoiPct: outcome.simulatedRoiPct,
            evaluatedAt: new Date(now * 1000),
            updatedAt: new Date(),
          },
        });
    }
    if (statusChanged || outcomeChanged || appended > 0) result.updated += 1;

    if (informational(draft.callType)) result.informational += 1;
    switch (evaluation.status) {
      case "active":
      case "filled":
      case "partially_filled":
      case "published":
        result.active += 1;
        break;
      case "closed":
        result.closed += 1;
        break;
      case "missed":
        result.missed += 1;
        break;
      case "rejected":
        result.rejected += 1;
        break;
      case "failed":
        result.failed += 1;
        break;
      default:
        break;
    }
  }
  return result;
}

function informational(callType: CallType): boolean {
  return INFORMATIONAL_CALL_TYPES.includes(callType);
}

/** Generate missing calls from current dataset snapshots and re-evaluate all calls. */
export async function refreshCalls(db: Db, options: { profileId?: string } = {}): Promise<{ generated: GenerateCallsResult; evaluated: EvaluateCallsResult }> {
  const generated = await generateCalls(db, options);
  const evaluated = await evaluateCalls(db);
  return { generated, evaluated };
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------
export interface CallListFilters {
  types?: CallType[];
  statuses?: string[];
  tokenMint?: string;
  triggerType?: string;
  confidence?: string[];
  fromTs?: number;
  toTs?: number;
  cursor?: string | null;
  limit?: number;
  sort?: "newest" | "oldest";
}

export interface CallListRow {
  id: string;
  tokenMint: string;
  tokenSymbol: string;
  tokenName: string;
  callType: CallType;
  callTypeLabel: string;
  triggerType: string;
  triggerLabel: string;
  createdAt: number;
  firstObservableAt: number;
  status: string;
  confidence: string;
  dataSource: string;
  triggerWallets: CallTriggerWallet[];
  clusterIds: string[];
  riskFlags: string[];
  profileId: string;
  profileName: string;
  ruleVersion: string;
  evidenceCount: number;
  outcome: {
    finalStatus: string;
    simulatedPnlMicro: string;
    simulatedRoiPct: number | null;
    exitReason: string | null;
    benchmarkBuyHoldPnlPct: number | null;
    filledUsdMicro: string | null;
  } | null;
}

function encodeCursor(createdAtTs: number, id: string): string {
  return Buffer.from(`${createdAtTs}:${id}`, "utf8").toString("base64url");
}

function decodeCursor(cursor: string | null | undefined): { createdAtTs: number; id: string } | null {
  if (!cursor) return null;
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    const idx = raw.indexOf(":");
    if (idx <= 0) return null;
    const ts = Number(raw.slice(0, idx));
    const id = raw.slice(idx + 1);
    if (!Number.isFinite(ts) || !id) return null;
    return { createdAtTs: ts, id };
  } catch {
    return null;
  }
}

export async function listCalls(
  db: Db,
  filters: CallListFilters = {},
): Promise<{ items: CallListRow[]; nextCursor: string | null; total: number }> {
  const limit = Math.max(1, Math.min(filters.limit ?? 25, 100));
  const sort = filters.sort ?? "newest";
  const conds = [];
  if (filters.types && filters.types.length > 0) conds.push(inArray(schema.calls.callType, filters.types));
  if (filters.statuses && filters.statuses.length > 0) conds.push(inArray(schema.calls.status, filters.statuses));
  if (filters.tokenMint) conds.push(eq(schema.calls.tokenMint, filters.tokenMint));
  if (filters.triggerType) conds.push(eq(schema.calls.triggerType, filters.triggerType));
  if (filters.confidence && filters.confidence.length > 0) conds.push(inArray(schema.calls.confidence, filters.confidence));
  if (filters.fromTs !== undefined) conds.push(gte(schema.calls.createdAtTs, filters.fromTs));
  if (filters.toTs !== undefined) conds.push(lte(schema.calls.createdAtTs, filters.toTs));
  const totalRows = await db
    .select({ c: sql<number>`count(*)::int` })
    .from(schema.calls)
    .where(conds.length > 0 ? and(...conds) : undefined);
  const total = Number(totalRows[0]?.c ?? 0);

  const cursor = decodeCursor(filters.cursor);
  if (cursor) {
    const cursorCond =
      sort === "oldest"
        ? sql`(${schema.calls.createdAtTs} > ${cursor.createdAtTs} OR (${schema.calls.createdAtTs} = ${cursor.createdAtTs} AND ${schema.calls.id} > ${cursor.id}))`
        : sql`(${schema.calls.createdAtTs} < ${cursor.createdAtTs} OR (${schema.calls.createdAtTs} = ${cursor.createdAtTs} AND ${schema.calls.id} < ${cursor.id}))`;
    conds.push(cursorCond);
  }
  const orderBy =
    sort === "oldest"
      ? [asc(schema.calls.createdAtTs), asc(schema.calls.id)]
      : [desc(schema.calls.createdAtTs), desc(schema.calls.id)];
  const rows = await db
    .select()
    .from(schema.calls)
    .where(conds.length > 0 ? and(...conds) : undefined)
    .orderBy(...orderBy)
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const nextCursor = rows.length > limit && page.length > 0 ? encodeCursor(Number(page[page.length - 1]!.createdAtTs), page[page.length - 1]!.id) : null;

  const ids = page.map((r) => r.id);
  const outcomeRows = ids.length > 0 ? await db.select().from(schema.callOutcomes).where(inArray(schema.callOutcomes.callId, ids)) : [];
  const outcomeByCall = new Map(outcomeRows.map((o) => [o.callId, o]));
  const evidenceCounts =
    ids.length > 0
      ? await db
          .select({ callId: schema.callEvidence.callId, c: sql<number>`count(*)::int` })
          .from(schema.callEvidence)
          .where(inArray(schema.callEvidence.callId, ids))
          .groupBy(schema.callEvidence.callId)
      : [];
  const evidenceByCall = new Map(evidenceCounts.map((e) => [e.callId, Number(e.c)]));

  const items: CallListRow[] = page.map((r) => {
    const o = outcomeByCall.get(r.id);
    const outcome = o ? (o.outcome as unknown as CallOutcome) : null;
    return {
      id: r.id,
      tokenMint: r.tokenMint,
      tokenSymbol: r.tokenSymbol,
      tokenName: r.tokenName,
      callType: r.callType as CallType,
      callTypeLabel: CALL_TYPE_LABELS[r.callType as CallType] ?? r.callType,
      triggerType: r.triggerType,
      triggerLabel: r.triggerLabel,
      createdAt: Number(r.createdAtTs),
      firstObservableAt: Number(r.firstObservableAt),
      status: r.status,
      confidence: r.confidence,
      dataSource: r.dataSource,
      triggerWallets: (r.triggerWallets ?? []) as CallTriggerWallet[],
      clusterIds: (r.clusterIds ?? []) as string[],
      riskFlags: (r.riskFlags ?? []) as string[],
      profileId: r.profileId,
      profileName: r.profileName,
      ruleVersion: r.ruleVersion,
      evidenceCount: evidenceByCall.get(r.id) ?? 0,
      outcome: o
        ? {
            finalStatus: o.finalStatus,
            simulatedPnlMicro: String(o.simulatedPnlMicro),
            simulatedRoiPct: o.simulatedRoiPct,
            exitReason: outcome?.exitReason ?? null,
            benchmarkBuyHoldPnlPct: outcome?.benchmarkBuyHoldPnlPct ?? null,
            filledUsdMicro: outcome?.filledUsdMicro ?? null,
          }
        : null,
    };
  });

  return { items, nextCursor, total };
}

export interface CallDetail {
  call: CallRecord & { status: CallStatus; insertedAt: string; dataSource: string; simulatorVersion: string };
  outcome: CallOutcome | null;
  events: Array<{
    seq: number;
    atTs: number;
    fromStatus: string | null;
    toStatus: string;
    eventType: string;
    detail: Record<string, unknown>;
    recordedAt: string;
  }>;
  evidence: Array<{
    id: string;
    evidenceType: string;
    reference: string | null;
    description: string;
    data: Record<string, unknown>;
  }>;
  token: { mint: string; symbol: string | null; name: string | null; decimals: number | null };
}

export async function getCallDetail(db: Db, id: string): Promise<CallDetail | null> {
  const rows = await db.select().from(schema.calls).where(eq(schema.calls.id, id)).limit(1);
  const r = rows[0];
  if (!r) return null;
  const [outcomeRows, eventRows, evidenceRows, tokenRows] = await Promise.all([
    db.select().from(schema.callOutcomes).where(eq(schema.callOutcomes.callId, id)).limit(1),
    db.select().from(schema.callEvents).where(eq(schema.callEvents.callId, id)).orderBy(asc(schema.callEvents.seq)),
    db.select().from(schema.callEvidence).where(eq(schema.callEvidence.callId, id)),
    db.select().from(schema.tokenMints).where(eq(schema.tokenMints.mint, r.tokenMint)).limit(1),
  ]);
  const call: CallDetail["call"] = {
    id: r.id,
    tokenMint: r.tokenMint,
    tokenSymbol: r.tokenSymbol,
    tokenName: r.tokenName,
    clusterIds: (r.clusterIds ?? []) as string[],
    triggerWallets: (r.triggerWallets ?? []) as CallTriggerWallet[],
    triggerType: r.triggerType,
    triggerLabel: r.triggerLabel,
    ruleVersion: r.ruleVersion,
    callType: r.callType as CallType,
    createdAt: Number(r.createdAtTs),
    firstObservableAt: Number(r.firstObservableAt),
    marketSnapshot: r.marketSnapshot as CallRecord["marketSnapshot"],
    suggestedEntryRangeUsd: r.suggestedEntryRangeUsd as CallRecord["suggestedEntryRangeUsd"],
    assumedOrderUsd: r.assumedOrderUsd,
    expectedSlippageBps: Number(r.expectedSlippageBps),
    expectedFeesUsd: r.expectedFeesUsd,
    riskFlags: (r.riskFlags ?? []) as string[],
    invalidationCondition: r.invalidationCondition,
    exitLogic: r.exitLogic,
    evaluationHorizonHours: Number(r.evaluationHorizonHours),
    confidence: r.confidence as "low" | "medium" | "high",
    evidenceSummary: (r.evidenceSummary ?? []) as string[],
    profileId: r.profileId,
    profileName: r.profileName,
    profileSnapshot: r.profileSnapshot as SimulationProfileParams,
    status: r.status as CallStatus,
    simulatorVersion: r.simulatorVersion,
    dataSource: r.dataSource,
    dedupeKey: r.dedupeKey,
    insertedAt: r.insertedAt.toISOString(),
  };
  return {
    call,
    outcome: outcomeRows[0] ? (outcomeRows[0].outcome as unknown as CallOutcome) : null,
    events: eventRows.map((e) => ({
      seq: e.seq,
      atTs: Number(e.atTs),
      fromStatus: e.fromStatus,
      toStatus: e.toStatus,
      eventType: e.eventType,
      detail: (e.detail ?? {}) as Record<string, unknown>,
      recordedAt: e.recordedAt.toISOString(),
    })),
    evidence: evidenceRows.map((e) => ({
      id: e.id,
      evidenceType: e.evidenceType,
      reference: e.reference,
      description: e.description,
      data: (e.data ?? {}) as Record<string, unknown>,
    })),
    token: tokenRows[0]
      ? { mint: tokenRows[0].mint, symbol: tokenRows[0].symbol, name: tokenRows[0].name, decimals: tokenRows[0].decimals }
      : { mint: r.tokenMint, symbol: r.tokenSymbol, name: r.tokenName, decimals: null },
  };
}

// ---------------------------------------------------------------------------
// Performance aggregates
// ---------------------------------------------------------------------------
export interface CallPerformanceBucket {
  calls: number;
  closed: number;
  wins: number;
  losses: number;
  winRate: number | null;
  avgRoiPct: number | null;
  medianRoiPct: number | null;
  totalPnlMicro: string;
  avgPnlMicro: string | null;
  bestRoiPct: number | null;
  worstRoiPct: number | null;
  active: number;
  missed: number;
  rejected: number;
  failed: number;
  avgBenchmarkPct: number | null;
  beatBenchmarkCount: number;
  benchmarkComparable: number;
}

export interface CallPerformance {
  generatedAt: number;
  dataSource: string;
  entryCalls: CallPerformanceBucket;
  informationalCalls: CallPerformanceBucket;
  byType: Record<string, CallPerformanceBucket>;
  byTriggerType: Record<string, CallPerformanceBucket & { triggerType: string }>;
  notes: string[];
}

function emptyBucket(): { bucket: CallPerformanceBucket; rois: number[]; pnls: bigint[]; benchmarks: number[]; beat: number } {
  return {
    bucket: {
      calls: 0,
      closed: 0,
      wins: 0,
      losses: 0,
      winRate: null,
      avgRoiPct: null,
      medianRoiPct: null,
      totalPnlMicro: "0",
      avgPnlMicro: null,
      bestRoiPct: null,
      worstRoiPct: null,
      active: 0,
      missed: 0,
      rejected: 0,
      failed: 0,
      avgBenchmarkPct: null,
      beatBenchmarkCount: 0,
      benchmarkComparable: 0,
    },
    rois: [],
    pnls: [],
    benchmarks: [],
    beat: 0,
  };
}

function finalizeBucket(acc: ReturnType<typeof emptyBucket>): CallPerformanceBucket {
  const b = acc.bucket;
  if (acc.rois.length > 0) {
    const sorted = [...acc.rois].sort((a, b2) => a - b2);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
    b.avgRoiPct = acc.rois.reduce((a, x) => a + x, 0) / acc.rois.length;
    b.medianRoiPct = median;
    b.bestRoiPct = Math.max(...acc.rois);
    b.worstRoiPct = Math.min(...acc.rois);
  }
  if (acc.pnls.length > 0) {
    const total = acc.pnls.reduce((a, x) => a + x, 0n);
    b.totalPnlMicro = total.toString();
    b.avgPnlMicro = (total / BigInt(acc.pnls.length)).toString();
  }
  if (b.closed > 0) b.winRate = b.wins / b.closed;
  if (acc.benchmarks.length > 0) {
    b.avgBenchmarkPct = acc.benchmarks.reduce((a, x) => a + x, 0) / acc.benchmarks.length;
    b.beatBenchmarkCount = acc.beat;
    b.benchmarkComparable = acc.benchmarks.length;
  }
  return b;
}

export async function getCallPerformance(db: Db, filters: { fromTs?: number; toTs?: number; callType?: CallType } = {}): Promise<CallPerformance> {
  const status = getDataSourceStatus();
  const conds = [];
  if (filters.fromTs !== undefined) conds.push(gte(schema.calls.createdAtTs, filters.fromTs));
  if (filters.toTs !== undefined) conds.push(lte(schema.calls.createdAtTs, filters.toTs));
  if (filters.callType) conds.push(eq(schema.calls.callType, filters.callType));
  const rows = await db
    .select({
      id: schema.calls.id,
      callType: schema.calls.callType,
      triggerType: schema.calls.triggerType,
      status: schema.calls.status,
      firstObservableAt: schema.calls.firstObservableAt,
    })
    .from(schema.calls)
    .where(conds.length > 0 ? and(...conds) : undefined);
  const outcomeRows = await db.select().from(schema.callOutcomes);
  const outcomeByCall = new Map(outcomeRows.map((o) => [o.callId, o.outcome as unknown as CallOutcome]));

  const entryAcc = emptyBucket();
  const infoAcc = emptyBucket();
  const typeAccs = new Map<string, ReturnType<typeof emptyBucket>>();
  const triggerAccs = new Map<string, ReturnType<typeof emptyBucket>>();
  for (const t of CALL_TYPES) typeAccs.set(t, emptyBucket());

  const add = (acc: ReturnType<typeof emptyBucket>, callType: CallType, status: string, outcome: CallOutcome | undefined) => {
    acc.bucket.calls += 1;
    if (status === "active" || status === "published" || status === "filled" || status === "partially_filled") acc.bucket.active += 1;
    else if (status === "missed") acc.bucket.missed += 1;
    else if (status === "rejected") acc.bucket.rejected += 1;
    else if (status === "failed") acc.bucket.failed += 1;
    const isEntry = ENTRY_CALL_TYPES.includes(callType);
    if (isEntry && status === "closed" && outcome) {
      acc.bucket.closed += 1;
      const pnl = BigInt(outcome.simulatedPnlMicro || "0");
      acc.pnls.push(pnl);
      if (pnl > 0n) acc.bucket.wins += 1;
      else acc.bucket.losses += 1;
      if (outcome.simulatedRoiPct !== null && Number.isFinite(outcome.simulatedRoiPct)) acc.rois.push(outcome.simulatedRoiPct);
      if (outcome.benchmarkBuyHoldPnlPct !== null && outcome.simulatedRoiPct !== null) {
        acc.benchmarks.push(outcome.benchmarkBuyHoldPnlPct);
        if (outcome.simulatedRoiPct > outcome.benchmarkBuyHoldPnlPct) acc.beat += 1;
      }
    } else if (!isEntry && outcome && outcome.benchmarkBuyHoldPnlPct !== null && status === "closed") {
      acc.benchmarks.push(outcome.benchmarkBuyHoldPnlPct);
    }
  };

  for (const r of rows) {
    const type = r.callType as CallType;
    const outcome = outcomeByCall.get(r.id);
    const isEntry = ENTRY_CALL_TYPES.includes(type);
    add(isEntry ? entryAcc : infoAcc, type, r.status, outcome);
    add(typeAccs.get(type)!, type, r.status, outcome);
    const trig = triggerAccs.get(r.triggerType) ?? emptyBucket();
    add(trig, type, r.status, outcome);
    triggerAccs.set(r.triggerType, trig);
  }

  const byType: Record<string, CallPerformanceBucket> = {};
  for (const [k, v] of typeAccs) byType[k] = finalizeBucket(v);
  const byTriggerType: Record<string, CallPerformanceBucket & { triggerType: string }> = {};
  for (const [k, v] of triggerAccs) byTriggerType[k] = { ...finalizeBucket(v), triggerType: k };

  return {
    generatedAt: nowTs(),
    dataSource: status.mode,
    entryCalls: finalizeBucket(entryAcc),
    informationalCalls: finalizeBucket(infoAcc),
    byType,
    byTriggerType,
    notes: [
      "Informational calls (watch/avoid/exit/risk alerts) never open a paper entry and are excluded from entry win rate and PnL statistics.",
      "Calls with no executable entry (missed, rejected, failed) remain in the call history and are counted in their status buckets; they are not silently dropped.",
      "Hindsight evaluation: calls generated from observed history are evaluated against historical prices using the configured paper execution delays, fees, slippage and exit rules.",
      status.mode === "synthetic" ? "Synthetic fixture dataset — outcomes are not live trading results." : "Live-data call outcomes depend on provider completeness; see coverage notes.",
    ],
  };
}

/** Counts for dashboard/header freshness. */
export async function getCallsFreshness(db: Db): Promise<{ total: number; latestCreatedAt: number | null; active: number; closed: number }> {
  const rows = await db
    .select({
      total: sql<number>`count(*)::int`,
      latest: sql<number | null>`max(${schema.calls.createdAtTs})::bigint`,
      active: sql<number>`sum(case when ${schema.calls.status} in ('active','filled','partially_filled','published') then 1 else 0 end)::int`,
      closed: sql<number>`sum(case when ${schema.calls.status} = 'closed' then 1 else 0 end)::int`,
    })
    .from(schema.calls);
  const r = rows[0];
  return {
    total: Number(r?.total ?? 0),
    latestCreatedAt: r?.latest === null || r?.latest === undefined ? null : Number(r.latest),
    active: Number(r?.active ?? 0),
    closed: Number(r?.closed ?? 0),
  };
}
