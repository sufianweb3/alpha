import { and, desc, eq, gte, ilike, inArray, lte, or, sql } from "drizzle-orm";
import { schema } from "@/lib/db";
import type {
  AnalyticsSnapshot,
  CoverageSummary,
  Position,
  ScoreName,
  ScoreResult,
  TokenInfo,
} from "@/lib/domain/types";
import { SCORE_LABELS, SCORE_NAMES } from "@/lib/domain/types";
import { getDataSourceStatus } from "@/lib/providers/registry";
import {
  getLatestAnalyticsSnapshot,
  getLatestScoreSnapshot,
  parseAnalytics,
  parseScores,
  type StoredScoreExplanation,
} from "./analytics";
import { loadNetworkSummary, getWalletGraph, makeValueToken } from "./graph";
import { buildMarketLookup } from "./graph";
import { loadTokens, nowTs, toNormalizedEvent, type Db } from "./runtime";
import { getWalletScanPopularity } from "./scan";
import { DEFAULT_PROFILE_ID } from "./profiles";
import { formatUnits } from "./format";

export class WalletError extends Error {
  status: number;
  code: string;
  constructor(message: string, status = 404, code = "wallet_not_found") {
    super(message);
    this.name = "WalletError";
    this.status = status;
    this.code = code;
  }
}

export interface FreshnessInfo {
  computedAt: number | null;
  computedAtIso: string | null;
  dataSource: string | null;
  now: number;
  ageSeconds: number | null;
  status: "fresh" | "aging" | "stale" | "unknown";
  freshnessWindowSeconds: number | null;
}

export function computeFreshness(computedAt: number | null, dataSource: string | null, now: number): FreshnessInfo {
  if (computedAt === null) {
    return { computedAt: null, computedAtIso: null, dataSource, now, ageSeconds: null, status: "unknown", freshnessWindowSeconds: dataSource === "synthetic" ? null : 900 };
  }
  const age = Math.max(0, now - computedAt);
  let status: FreshnessInfo["status"] = "fresh";
  if (dataSource === "synthetic") {
    status = "fresh";
  } else if (age > 3600) {
    status = "stale";
  } else if (age > 900) {
    status = "aging";
  }
  return {
    computedAt,
    computedAtIso: new Date(computedAt * 1000).toISOString(),
    dataSource,
    now,
    ageSeconds: age,
    status,
    freshnessWindowSeconds: dataSource === "synthetic" ? null : 900,
  };
}

export interface TokenRef {
  mint: string;
  symbol: string;
  name: string;
}

async function loadWalletBase(db: Db, address: string) {
  const walletRows = await db.select().from(schema.solanaWallets).where(eq(schema.solanaWallets.address, address)).limit(1);
  const wallet = walletRows[0];
  if (!wallet) throw new WalletError("Wallet has not been scanned or indexed yet. Scan it first with POST /api/wallets/scan.", 404, "wallet_not_found");
  const [analyticsRow, scoreRow] = await Promise.all([getLatestAnalyticsSnapshot(db, address), getLatestScoreSnapshot(db, address, DEFAULT_PROFILE_ID)]);
  return { wallet, analyticsRow, scoreRow };
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------
export async function getWalletOverview(db: Db, address: string, viewerId?: string | null) {
  const now = nowTs();
  const status = getDataSourceStatus();
  const { wallet, analyticsRow, scoreRow } = await loadWalletBase(db, address);
  const analytics = analyticsRow ? parseAnalytics(analyticsRow) : null;
  const score = scoreRow ? parseScores(scoreRow) : null;
  const [network, popularity, clusterRows, memberships, watch] = await Promise.all([
    loadNetworkSummary(db, address),
    getWalletScanPopularity(db, address),
    db.select().from(schema.walletClusters),
    db.select().from(schema.walletClusterMembers).where(eq(schema.walletClusterMembers.wallet, address)),
    viewerId
      ? db
          .select()
          .from(schema.userWalletWatchlist)
          .where(and(eq(schema.userWalletWatchlist.userId, viewerId), eq(schema.userWalletWatchlist.wallet, address)))
          .limit(1)
      : Promise.resolve([]),
  ]);
  const clusterById = new Map(clusterRows.map((c) => [c.id, c]));
  const membership = memberships[0] ? clusterById.get(memberships[0].clusterId) : null;
  const clusterMembers = memberships[0]
    ? await db.select().from(schema.walletClusterMembers).where(eq(schema.walletClusterMembers.clusterId, memberships[0].clusterId))
    : [];
  const closedTrades = analytics?.closedTrades ?? [];
  const computedAt = scoreRow ? Math.floor(scoreRow.computedAt.getTime() / 1000) : null;

  // Score list with explanations
  const scoreList = scoreRow && score
    ? SCORE_NAMES.map((name) => ({
        name,
        label: SCORE_LABELS[name],
        score: score.scores[name],
        band: score.results[name]?.band ?? score.explanations[name]?.band ?? "",
        confidence: score.results[name]?.confidence ?? score.explanations[name]?.confidence ?? "low",
        capsApplied: score.results[name]?.capsApplied ?? score.explanations[name]?.capsApplied ?? [],
        rawScore: score.results[name]?.rawScore ?? null,
        adjustment: score.results[name]?.adjustment ?? null,
        formulaVersion: score.results[name]?.formulaVersion ?? scoreRow.formulaVersion,
        explanation: score.results[name]?.explanation ?? {
          positives: score.explanations[name]?.positives ?? [],
          negatives: score.explanations[name]?.negatives ?? [],
          whatWouldChange: score.explanations[name]?.whatWouldChange ?? [],
        },
        components: score.results[name]?.components ?? [],
      }))
    : [];

  return {
    wallet: {
      address: wallet.address,
      label: wallet.label,
      entityType: wallet.entityType,
      description: wallet.description,
      dataSource: wallet.dataSource,
      firstObservedTs: wallet.firstObservedTs,
      lastObservedTs: wallet.lastObservedTs,
      inFixture: wallet.inFixture,
    },
    freshness: computeFreshness(computedAt, analyticsRow?.dataSource ?? null, now),
    analyticsVersion: analyticsRow?.analyticsVersion ?? null,
    formulaVersion: scoreRow?.formulaVersion ?? null,
    dataSource: status.mode,
    dataSourceLabel: status.label,
    coverage: analytics?.coverage ?? null,
    metrics: analytics?.metrics ?? null,
    behavior: analytics?.behavior ?? null,
    launches: analytics?.launches ?? [],
    positionsCount: {
      open: analytics?.positions.filter((p) => p.status === "open").length ?? 0,
      closed: analytics?.positions.filter((p) => p.status === "closed").length ?? 0,
      closedTrades: closedTrades.length,
      wins: analytics?.metrics.winningTrades ?? 0,
      losses: analytics?.metrics.losingTrades ?? 0,
    },
    scores: scoreList,
    recommendation: scoreRow
      ? {
          key: scoreRow.recommendation,
          label: scoreRow.recommendationLabel,
          confidence: scoreRow.confidence,
          confidenceScore: scoreRow.confidenceScore,
          profileId: scoreRow.executionProfileId,
          profileName: scoreRow.executionProfileName,
        }
      : null,
    simulation: scoreRow ? (scoreRow.inputSnapshot as { simulation?: Record<string, unknown>; delaySweep?: unknown }).simulation ?? null : null,
    delaySweep: scoreRow ? (scoreRow.inputSnapshot as { delaySweep?: unknown }).delaySweep ?? null : null,
    network,
    cluster: membership
      ? {
          id: membership.id,
          label: membership.label,
          method: membership.method,
          confidence: membership.confidence,
          walletCount: membership.walletCount,
          summary: membership.summary,
          members: clusterMembers.map((m) => m.wallet),
          membershipNote: "Cluster membership is inferred from funding and co-activity evidence; it is not proof of common control.",
        }
      : null,
    tracked: watch[0] ? { state: watch[0].state, startedAt: watch[0].startedAt.toISOString(), source: watch[0].source, notes: watch[0].notes, trackingNote: "Tracking monitors future activity from the startedAt time; earlier analytics were not monitored live." } : null,
    scan: {
      popularity,
      note: "Scan counts are aggregate and anonymous; no user identity is exposed.",
    },
    explorerUrl: `/wallets/${wallet.address}`,
    computedAt: analytics?.computedAt ?? null,
  };
}

// ---------------------------------------------------------------------------
// Metrics & score snapshots
// ---------------------------------------------------------------------------
export async function getWalletMetrics(db: Db, address: string, options: { includeHistory?: boolean } = {}) {
  const now = nowTs();
  const { wallet, analyticsRow, scoreRow } = await loadWalletBase(db, address);
  if (!analyticsRow || !scoreRow) throw new WalletError("Analytics have not been computed for this wallet yet.", 404, "analytics_not_found");
  const analytics = parseAnalytics(analyticsRow);
  const score = parseScores(scoreRow);
  const scoreList = SCORE_NAMES.map((name) => {
    const r: ScoreResult | undefined = score.results[name];
    const ex: StoredScoreExplanation | undefined = score.explanations[name];
    return {
      name,
      label: SCORE_LABELS[name],
      score: score.scores[name],
      band: r?.band ?? ex?.band ?? "",
      confidence: r?.confidence ?? ex?.confidence ?? "low",
      formulaVersion: r?.formulaVersion ?? scoreRow.formulaVersion,
      rawScore: r?.rawScore ?? null,
      adjustment: r?.adjustment ?? null,
      capsApplied: r?.capsApplied ?? ex?.capsApplied ?? [],
      explanation: r?.explanation ?? { positives: ex?.positives ?? [], negatives: ex?.negatives ?? [], whatWouldChange: ex?.whatWouldChange ?? [] },
      components: r?.components ?? [],
    };
  });
  const input = scoreRow.inputSnapshot as { simulation?: Record<string, unknown>; delaySweep?: unknown; network?: unknown };
  let history: Array<{ snapshotId: string; computedAt: string; formulaVersion: string; profileId: string; scores: Record<string, number>; recommendationLabel: string }> = [];
  if (options.includeHistory) {
    const rows = await db
      .select({
        id: schema.walletScoreSnapshots.id,
        computedAt: schema.walletScoreSnapshots.computedAt,
        formulaVersion: schema.walletScoreSnapshots.formulaVersion,
        profileId: schema.walletScoreSnapshots.executionProfileId,
        scores: schema.walletScoreSnapshots.scores,
        recommendationLabel: schema.walletScoreSnapshots.recommendationLabel,
      })
      .from(schema.walletScoreSnapshots)
      .where(eq(schema.walletScoreSnapshots.wallet, address))
      .orderBy(desc(schema.walletScoreSnapshots.computedAt))
      .limit(10);
    history = rows.map((r) => ({ snapshotId: r.id, computedAt: r.computedAt.toISOString(), formulaVersion: r.formulaVersion, profileId: r.profileId, scores: r.scores as Record<string, number>, recommendationLabel: r.recommendationLabel }));
  }
  return {
    wallet: { address: wallet.address, label: wallet.label, entityType: wallet.entityType },
    freshness: computeFreshness(Math.floor(scoreRow.computedAt.getTime() / 1000), scoreRow.dataSource, now),
    analyticsComputedAt: analyticsRow.computedAt.toISOString(),
    analyticsVersion: analyticsRow.analyticsVersion,
    profile: { id: scoreRow.executionProfileId, name: scoreRow.executionProfileName },
    formulaVersion: scoreRow.formulaVersion,
    recommendation: {
      key: scoreRow.recommendation,
      label: scoreRow.recommendationLabel,
      confidence: scoreRow.confidence,
      confidenceScore: scoreRow.confidenceScore,
      disclaimer: (scoreRow.inputSnapshot as { disclaimer?: string }).disclaimer ?? null,
    },
    scores: scoreList,
    metrics: analytics.metrics,
    behavior: analytics.behavior,
    pnlByToken: analytics.pnlByToken,
    pnlByDex: analytics.pnlByDex,
    pnlByPeriod: analytics.pnlByPeriod,
    equityCurve: analytics.equityCurve,
    concentration: analytics.metrics.concentration,
    coverage: analytics.coverage,
    simulation: input.simulation ?? null,
    delaySweep: input.delaySweep ?? null,
    history,
    pnlTreatment: {
      policy: "FIFO unified lots. Buys create lots with cost including buy fees. Sells realize PnL only for known-basis quantity. Transfer-in / airdrop / mint inventory has unknown basis; proceeds from selling it are tracked separately as uncertainRealizedMicro and excluded from verified PnL.",
      transferredBasisNote: "Unrealized PnL uses the latest observed executable pool price (or marks unpriced positions explicitly).",
      verifiedRealizedMicro: analytics.metrics.realizedPnlMicro,
      uncertainRealizedMicro: analytics.metrics.uncertainRealizedMicro,
      unrealizedMicro: analytics.metrics.unrealizedPnlMicro,
    },
    scoreSnapshots: history,
  };
}

// ---------------------------------------------------------------------------
// Positions
// ---------------------------------------------------------------------------
export interface PositionFilters {
  status?: "open" | "closed" | "all";
  outcome?: "winning" | "losing" | "all";
  token?: string;
  fromTs?: number;
  toTs?: number;
  sort?: "realized_desc" | "first_entry_desc" | "last_activity_desc" | "cost_desc";
  limit?: number;
  cursor?: string | null;
}

function encodeOffsetCursor(offset: number): string {
  return Buffer.from(`o:${offset}`, "utf8").toString("base64url");
}
function decodeOffsetCursor(cursor: string | null | undefined): number {
  if (!cursor) return 0;
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    if (!raw.startsWith("o:")) return 0;
    const n = Number(raw.slice(2));
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

function positionMatchesOutcome(p: Position, outcome: "winning" | "losing"): boolean {
  if (p.isWin !== null) return outcome === "winning" ? p.isWin : !p.isWin;
  if (p.unrealizedPnlMicro === null) return false;
  const u = BigInt(p.unrealizedPnlMicro);
  return outcome === "winning" ? u > 0n : u < 0n;
}

function positionNotionalMicro(p: Position): bigint {
  try {
    return BigInt(p.costBasisOpenMicro) + BigInt(p.realizedPnlMicro) + BigInt(p.uncertainRealizedPnlMicro);
  } catch {
    return 0n;
  }
}

export async function getWalletPositions(db: Db, address: string, filters: PositionFilters = {}) {
  const now = nowTs();
  const { analyticsRow } = await loadWalletBase(db, address);
  if (!analyticsRow) throw new WalletError("No analytics snapshot exists for this wallet yet.", 404, "analytics_not_found");
  const analytics = parseAnalytics(analyticsRow);
  const tokens = await loadTokens(db, [...new Set(analytics.positions.map((p) => p.mint))]);
  const statusFilter = filters.status ?? "all";
  const outcomeFilter = filters.outcome ?? "all";
  const tokenFilter = filters.token?.toLowerCase();
  const limit = Math.max(1, Math.min(filters.limit ?? 50, 200));

  const enriched = (p: Position) => ({
    ...p,
    token: tokens.get(p.mint) ?? { mint: p.mint, symbol: p.symbol, name: p.name, decimals: 6, launchTime: null, dex: null, deployer: null },
    notionalMicro: positionNotionalMicro(p).toString(),
    pnlTreatment:
      p.status === "open"
        ? "Unrealized PnL marked at latest observed pool price; realized PnL uses FIFO known-basis lots only."
        : "Closed position realized PnL uses FIFO known-basis lots; uncertain-basis proceeds are reported separately.",
  });

  const rows = analytics.positions
    .filter((p) => statusFilter === "all" || p.status === statusFilter)
    .filter((p) => outcomeFilter === "all" || positionMatchesOutcome(p, outcomeFilter))
    .filter((p) => !tokenFilter || p.mint.toLowerCase() === tokenFilter || p.symbol.toLowerCase() === tokenFilter)
    .filter((p) => filters.fromTs === undefined || (p.lastActivityTs !== null && p.lastActivityTs >= filters.fromTs))
    .filter((p) => filters.toTs === undefined || (p.firstEntryTs !== null && p.firstEntryTs <= filters.toTs));

  const sort = filters.sort ?? "last_activity_desc";
  rows.sort((a, b) => {
    switch (sort) {
      case "realized_desc":
        return bigCompare(BigInt(b.realizedPnlMicro), BigInt(a.realizedPnlMicro));
      case "first_entry_desc":
        return (b.firstEntryTs ?? 0) - (a.firstEntryTs ?? 0);
      case "cost_desc":
        return bigCompare(BigInt(b.costBasisOpenMicro), BigInt(a.costBasisOpenMicro));
      case "last_activity_desc":
      default:
        return (b.lastActivityTs ?? 0) - (a.lastActivityTs ?? 0);
    }
  });
  const offset = decodeOffsetCursor(filters.cursor);
  const page = rows.slice(offset, offset + limit);
  const nextCursor = offset + limit < rows.length ? encodeOffsetCursor(offset + limit) : null;

  const trades = analytics.closedTrades
    .filter((t) => !tokenFilter || t.mint.toLowerCase() === tokenFilter || t.symbol.toLowerCase() === tokenFilter)
    .filter((t) => filters.fromTs === undefined || t.exitTs >= filters.fromTs)
    .filter((t) => filters.toTs === undefined || t.entryTs <= filters.toTs)
    .sort((a, b) => b.exitTs - a.exitTs);
  const tradeLimit = Math.min(limit, 100);

  return {
    fetchedAt: now,
    filters: { status: statusFilter, outcome: outcomeFilter, token: filters.token ?? null, fromTs: filters.fromTs ?? null, toTs: filters.toTs ?? null, sort },
    freshness: computeFreshness(Math.floor(analyticsRow.computedAt.getTime() / 1000), analyticsRow.dataSource, now),
    items: page.map(enriched),
    total: rows.length,
    nextCursor,
    summary: {
      open: analytics.positions.filter((p) => p.status === "open").length,
      closed: analytics.positions.filter((p) => p.status === "closed").length,
      totalRealizedPnlMicro: analytics.metrics.realizedPnlMicro,
      totalUnrealizedPnlMicro: analytics.metrics.unrealizedPnlMicro,
      uncertainRealizedMicro: analytics.metrics.uncertainRealizedMicro,
      feesMicro: analytics.metrics.feesMicro,
    },
    closedTrades: {
      items: trades.slice(0, tradeLimit),
      total: trades.length,
      note: "A closed trade is the known-basis quantity matched by one sell event. Partial exits from a position appear as separate closed trades.",
    },
    pnlTreatment: {
      policy: "FIFO unified lots; known-basis quantities only for verified PnL. Uncertain-basis proceeds are separated.",
      verifiedRealizedMicro: analytics.metrics.realizedPnlMicro,
      uncertainRealizedMicro: analytics.metrics.uncertainRealizedMicro,
      unrealizedMicro: analytics.metrics.unrealizedPnlMicro,
    },
  };
}

function bigCompare(a: bigint, b: bigint): number {
  return a > b ? 1 : a < b ? -1 : 0;
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------
export interface WalletEventFilters {
  types?: string[];
  group?: "trade" | "transfer" | "liquidity" | "other" | "all";
  mint?: string;
  dex?: string;
  fromTs?: number;
  toTs?: number;
  minNotionalUsd?: number;
  limit?: number;
  cursor?: string | null;
}

const TRADE_TYPES = ["swap_buy", "swap_sell"];
const TRANSFER_TYPES = ["token_transfer_in", "token_transfer_out", "sol_transfer_in", "sol_transfer_out", "airdrop"];
const LIQUIDITY_TYPES = ["liquidity_add", "liquidity_remove"];

function eventGroup(type: string): "trade" | "transfer" | "liquidity" | "other" {
  if (TRADE_TYPES.includes(type)) return "trade";
  if (TRANSFER_TYPES.includes(type)) return "transfer";
  if (LIQUIDITY_TYPES.includes(type)) return "liquidity";
  return "other";
}

const EVENT_TYPE_LABELS: Record<string, string> = {
  swap_buy: "Buy (swap)",
  swap_sell: "Sell (swap)",
  token_transfer_in: "Token transfer in",
  token_transfer_out: "Token transfer out",
  sol_transfer_in: "SOL transfer in",
  sol_transfer_out: "SOL transfer out",
  mint: "Token mint",
  burn: "Token burn",
  airdrop: "Airdrop",
  liquidity_add: "Liquidity add (excluded from trading inventory)",
  liquidity_remove: "Liquidity remove (excluded from trading inventory)",
  account_create: "Account create",
  fee: "Fee",
  program_interaction: "Program interaction",
  unknown: "Unknown / unclassified",
};

function encodeEventCursor(c: { blockTime: number; slot: number; signature: string; eventIndex: number }): string {
  return Buffer.from(JSON.stringify(c), "utf8").toString("base64url");
}
function decodeEventCursor(cursor: string | null | undefined): { blockTime: number; slot: number; signature: string; eventIndex: number } | null {
  if (!cursor) return null;
  try {
    const raw = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as Record<string, unknown>;
    if (typeof raw.blockTime !== "number" || typeof raw.slot !== "number" || typeof raw.signature !== "string" || typeof raw.eventIndex !== "number") return null;
    return { blockTime: raw.blockTime, slot: raw.slot, signature: raw.signature, eventIndex: raw.eventIndex };
  } catch {
    return null;
  }
}

export async function getWalletEvents(db: Db, address: string, filters: WalletEventFilters = {}) {
  const now = nowTs();
  const { wallet } = await loadWalletBase(db, address);
  const limit = Math.max(1, Math.min(filters.limit ?? 50, 200));
  const conds = [eq(schema.transactionEvents.wallet, address)];
  if (filters.types && filters.types.length > 0) conds.push(inArray(schema.transactionEvents.type, filters.types));
  if (filters.group && filters.group !== "all") {
    const group = filters.group;
    const allowed = group === "trade" ? TRADE_TYPES : group === "transfer" ? TRANSFER_TYPES : group === "liquidity" ? LIQUIDITY_TYPES : null;
    if (allowed) conds.push(inArray(schema.transactionEvents.type, allowed));
    else if (group === "other") conds.push(sql`${schema.transactionEvents.type} not in ('swap_buy','swap_sell','token_transfer_in','token_transfer_out','sol_transfer_in','sol_transfer_out','airdrop','liquidity_add','liquidity_remove')`);
  }
  if (filters.mint) conds.push(eq(schema.transactionEvents.mint, filters.mint));
  if (filters.dex) conds.push(eq(schema.transactionEvents.dex, filters.dex));
  if (filters.fromTs !== undefined) conds.push(gte(schema.transactionEvents.blockTime, filters.fromTs));
  if (filters.toTs !== undefined) conds.push(lte(schema.transactionEvents.blockTime, filters.toTs));
  const cursor = decodeEventCursor(filters.cursor);
  if (cursor) {
    conds.push(
      sql`(${schema.transactionEvents.blockTime}, ${schema.transactionEvents.slot}, ${schema.transactionEvents.signature}, ${schema.transactionEvents.eventIndex}) < (${cursor.blockTime}, ${cursor.slot}, ${cursor.signature}, ${cursor.eventIndex})`,
    );
  }

  const rawRows = await db
    .select()
    .from(schema.transactionEvents)
    .where(and(...conds))
    .orderBy(desc(schema.transactionEvents.blockTime), desc(schema.transactionEvents.slot), desc(schema.transactionEvents.signature), desc(schema.transactionEvents.eventIndex))
    .limit(limit + 1);
  const hasMore = rawRows.length > limit;
  const pageRows = rawRows.slice(0, limit);
  const events = pageRows.map(toNormalizedEvent);
  const mints = [...new Set(events.map((e) => e.mint).filter((m): m is string => Boolean(m)))];
  const tokens = await loadTokens(db, mints);
  const minTs = events.length > 0 ? Math.min(...events.map((e) => e.blockTime)) : now;
  const lookup = mints.length > 0 ? await buildMarketLookup(mints, minTs, now) : null;

  const items = [];
  for (const row of pageRows) {
    const e = toNormalizedEvent(row);
    const token = e.mint ? tokens.get(e.mint) ?? null : null;
    const decimals = e.tokenDecimals ?? token?.decimals ?? 6;
    const price = e.priceUsd && Number(e.priceUsd) > 0 ? e.priceUsd : (e.mint ? lookup?.priceAt(e.mint, e.blockTime)?.priceUsd ?? null : null);
    let notionalMicro: string | null = null;
    if (e.tokenAmountRaw && price && Number(price) > 0) {
      try {
        const p = Math.round(Number(price) * 1e12);
        if (p > 0) {
          const micro = (BigInt(e.tokenAmountRaw) * BigInt(p)) / 10n ** BigInt(decimals) / 1_000_000n;
          notionalMicro = micro.toString();
        }
      } catch {
        notionalMicro = null;
      }
    } else if (e.solLamports && e.solPriceUsd) {
      try {
        notionalMicro = ((BigInt(e.solLamports) * BigInt(Math.round(Number(e.solPriceUsd) * 1e6))) / 1_000_000_000n).toString();
      } catch {
        notionalMicro = null;
      }
    }
    const notionalUsd = notionalMicro !== null ? Number(notionalMicro) / 1e6 : null;
    if (filters.minNotionalUsd !== undefined && (notionalUsd === null || notionalUsd < filters.minNotionalUsd)) continue;
    items.push({
      id: row.id,
      signature: e.signature,
      eventIndex: e.eventIndex,
      slot: e.slot,
      blockTime: e.blockTime,
      blockTimeIso: new Date(e.blockTime * 1000).toISOString(),
      type: e.type,
      typeLabel: EVENT_TYPE_LABELS[e.type] ?? e.type,
      group: eventGroup(e.type),
      mint: e.mint,
      token: token ? { symbol: token.symbol, name: token.name, decimals: token.decimals } : null,
      tokenAmountRaw: e.tokenAmountRaw,
      tokenAmount: e.tokenAmountRaw !== null ? formatUnits(e.tokenAmountRaw, decimals) : null,
      tokenDecimals: decimals,
      solAmount: e.solLamports !== null ? formatUnits(e.solLamports, 9) : null,
      feeSol: e.feeLamports !== null ? formatUnits(e.feeLamports, 9) : null,
      priorityFeeSol: e.priorityFeeLamports !== null ? formatUnits(e.priorityFeeLamports, 9) : null,
      priceUsd: price,
      notionalUsdMicro: notionalMicro,
      notionalUsd,
      valueNote: notionalMicro === null ? "No reliable USD price was observable at this event time; notional is left empty." : null,
      dex: e.dex,
      pool: e.pool,
      counterparty: e.counterparty,
      source: e.source,
      confidence: e.confidence,
    });
  }
  const last = pageRows[pageRows.length - 1];
  return {
    wallet: { address: wallet.address, label: wallet.label },
    fetchedAt: now,
    filters: {
      types: filters.types ?? [],
      group: filters.group ?? "all",
      mint: filters.mint ?? null,
      dex: filters.dex ?? null,
      fromTs: filters.fromTs ?? null,
      toTs: filters.toTs ?? null,
      minNotionalUsd: filters.minNotionalUsd ?? null,
      limit,
    },
    items,
    count: items.length,
    nextCursor: hasMore && last ? encodeEventCursor({ blockTime: Number(last.blockTime), slot: Number(last.slot), signature: last.signature, eventIndex: last.eventIndex }) : null,
    note: "Events are newest-first and cursor-paginated. Notional values are estimates using the observed event price or the market lookup price at block time; they are not execution prices.",
  };
}

// ---------------------------------------------------------------------------
// Coverage & graph passthrough
// ---------------------------------------------------------------------------
export async function getWalletCoverage(db: Db, address: string) {
  const now = nowTs();
  const { wallet, analyticsRow, scoreRow } = await loadWalletBase(db, address);
  const analytics = analyticsRow ? parseAnalytics(analyticsRow) : null;
  const coverage: CoverageSummary | null = analytics?.coverage ?? null;
  const baseRows = await db.select().from(schema.dataCoverage).where(eq(schema.dataCoverage.wallet, address)).limit(1);
  const base = baseRows[0]?.coverage ?? null;
  const eventCounts = await db
    .select({ type: schema.transactionEvents.type, c: sql<number>`count(*)::int` })
    .from(schema.transactionEvents)
    .where(eq(schema.transactionEvents.wallet, address))
    .groupBy(schema.transactionEvents.type);
  const computedAt = analyticsRow ? Math.floor(analyticsRow.computedAt.getTime() / 1000) : null;
  return {
    wallet: { address: wallet.address, label: wallet.label, entityType: wallet.entityType },
    freshness: computeFreshness(computedAt, analyticsRow?.dataSource ?? null, now),
    scoreFreshness: computeFreshness(scoreRow ? Math.floor(scoreRow.computedAt.getTime() / 1000) : null, scoreRow?.dataSource ?? null, now),
    coverage,
    providerBase: base,
    eventTypeCounts: Object.fromEntries(eventCounts.map((r) => [r.type, Number(r.c)])),
    dataConfidence: scoreRow ? Number((scoreRow.scores as Record<string, number>).dataConfidence ?? 0) : null,
    explanations: {
      coveragePct: "Weighted composite: 50% provider signature coverage, 20% event classification rate, 20% price coverage at trades × price history coverage, 10% absence of unknown-basis inventory penalties.",
      signatureCoverage: "Fraction of the wallet's signatures the provider reported with complete block time and slot metadata; partial history lowers this below 1.",
      pnlCompleteness: "complete = verified FIFO basis for all inventory; partial = some inventory came from transfers/airdrops without observable cost basis; estimated = no priced trades.",
      unknownBasis: "Transferred-in, airdropped or minted tokens have no observable cost. Their sale proceeds are tracked as uncertain realized PnL and excluded from verified PnL.",
    },
    notes: coverage?.notes ?? [],
  };
}

export async function getWalletGraphData(db: Db, address: string, depth = 1) {
  await loadWalletBase(db, address);
  const graph = await getWalletGraph(db, address, depth);
  return {
    wallet: address,
    depth: Math.max(1, Math.min(depth, 2)),
    fetchedAt: nowTs(),
    ...graph,
    notes: [
      "Edge types: SOL funding, tracked token transfers, shared funder, same-token launch, synchronized activity and common destination. Inferred edges include alternative explanations on their evidence.",
      "Cluster membership edges indicate possible shared funding; they are not proof of common ownership or coordination.",
      "Token nodes are limited to tokens the focal wallet swapped; no market-wide graph is implied.",
    ],
  };
}

// ---------------------------------------------------------------------------
// Global search
// ---------------------------------------------------------------------------
export async function globalSearch(db: Db, query: string, limit = 8) {
  const q = query.trim();
  if (q.length === 0) return { query: q, wallets: [], tokens: [], clusters: [] };
  const likeQ = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  const [walletRows, tokenRows, clusterRows] = await Promise.all([
    db
      .select()
      .from(schema.solanaWallets)
      .where(or(ilike(schema.solanaWallets.address, likeQ), ilike(schema.solanaWallets.label, likeQ), ilike(schema.solanaWallets.description, likeQ)))
      .limit(limit),
    db
      .select()
      .from(schema.tokenMints)
      .where(or(ilike(schema.tokenMints.mint, likeQ), ilike(schema.tokenMints.symbol, likeQ), ilike(schema.tokenMints.name, likeQ)))
      .limit(limit),
    db
      .select()
      .from(schema.walletClusters)
      .where(or(ilike(schema.walletClusters.label, likeQ), ilike(schema.walletClusters.summary, likeQ)))
      .limit(limit),
  ]);
  return {
    query: q,
    wallets: walletRows.map((w) => ({ address: w.address, label: w.label, entityType: w.entityType, description: w.description, url: `/wallets/${w.address}` })),
    tokens: tokenRows.map((t) => ({ mint: t.mint, symbol: t.symbol, name: t.name, dex: t.dex, riskNotes: t.riskNotes, url: `/tokens/${t.mint}` })),
    clusters: clusterRows.map((c) => ({ id: c.id, label: c.label, method: c.method, confidence: c.confidence, walletCount: c.walletCount })),
  };
}

export { getWalletGraph, makeValueToken };
