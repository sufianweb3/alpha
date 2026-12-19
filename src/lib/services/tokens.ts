import { and, desc, eq, inArray } from "drizzle-orm";
import { schema } from "@/lib/db";
import type {
  AnalyticsSnapshot,
  LaunchQualification,
  NormalizedEvent,
  Position,
  TokenDiscoveryRow,
  TokenInfo,
  TokenRiskFlag,
} from "@/lib/domain/types";
import { SCORE_FORMULA } from "@/lib/scoring/formula";
import { parseBigIntString, priceToE12, tokenRawToUsdMicro } from "@/lib/math/decimal";
import { getDataSourceStatus } from "@/lib/providers/registry";
import { toNormalizedEvent, loadTokens, nowTs, type Db } from "./runtime";
import { buildMarketLookup } from "./graph";
import type { MarketLookup } from "@/lib/providers/types";

const DAY = 86_400;

interface WalletContext {
  wallet: string;
  label: string;
  clusterId: string | null;
  clusterLabel: string | null;
  copyScore: number;
  tradingSkillScore: number;
  riskScore: number;
  earlyLaunchScore: number;
  dataConfidence: number;
  botScore: number;
  closedTrades: number;
  analytics: AnalyticsSnapshot | null;
  qualifyingLaunches: LaunchQualification[];
  earlyQualifyingMints: Set<string>;
}

export interface TokenDiscoveryResult {
  kind: "insider_coins" | "top_coins";
  computedAt: number;
  dataSource: "synthetic" | "live";
  items: TokenDiscoveryRow[];
  methodology: string[];
  limitations: string[];
}

interface TokenBuildContext {
  db: Db;
  now: number;
  mode: "synthetic" | "live";
  tokens: Map<string, TokenInfo>;
  eventsByMint: Map<string, NormalizedEvent[]>;
  wallets: Map<string, WalletContext>;
  lookup: MarketLookup;
  clusters: Map<string, { id: string; label: string }>;
}

async function loadTokenBuildContext(db: Db): Promise<TokenBuildContext> {
  const now = nowTs();
  const status = getDataSourceStatus();
  const tokens = await loadTokens(db);

  // Events with a mint, ordered chronologically.
  const eventRows = await db.select().from(schema.transactionEvents).orderBy(schema.transactionEvents.blockTime, schema.transactionEvents.eventIndex);
  const eventsByMint = new Map<string, NormalizedEvent[]>();
  let minTs = now;
  for (const row of eventRows) {
    if (!row.mint) continue;
    const ev = toNormalizedEvent(row);
    const list = eventsByMint.get(row.mint) ?? [];
    list.push(ev);
    eventsByMint.set(row.mint, list);
    if (ev.blockTime < minTs) minTs = ev.blockTime;
  }

  // Latest analytics + score snapshots per wallet.
  const analyticsRows = await db.select().from(schema.walletAnalyticsSnapshots).orderBy(desc(schema.walletAnalyticsSnapshots.computedAt));
  const scoreRows = await db.select().from(schema.walletScoreSnapshots).orderBy(desc(schema.walletScoreSnapshots.computedAt));
  const latestAnalytics = new Map<string, AnalyticsSnapshot>();
  for (const r of analyticsRows) {
    if (!latestAnalytics.has(r.wallet)) latestAnalytics.set(r.wallet, r.analytics as unknown as AnalyticsSnapshot);
  }
  const latestScores = new Map<string, Record<string, number>>();
  for (const r of scoreRows) {
    if (!latestScores.has(r.wallet)) latestScores.set(r.wallet, r.scores as Record<string, number>);
  }

  const walletRows = await db.select().from(schema.solanaWallets);
  const clusterRows = await db.select().from(schema.walletClusters);
  const memberRows = await db.select().from(schema.walletClusterMembers);
  const clusterById = new Map(clusterRows.map((c) => [c.id, c]));
  const clusters = new Map(clusterRows.map((c) => [c.id, { id: c.id, label: c.label }]));
  const clusterByWallet = new Map<string, string>();
  for (const m of memberRows) clusterByWallet.set(m.wallet, m.clusterId);

  const wallets = new Map<string, WalletContext>();
  for (const w of walletRows) {
    const analytics = latestAnalytics.get(w.address) ?? null;
    const scores = latestScores.get(w.address) ?? {};
    const clusterId = clusterByWallet.get(w.address) ?? null;
    const qualifying = (analytics?.launches ?? []).filter((l) => l.isQualifying);
    wallets.set(w.address, {
      wallet: w.address,
      label: w.label ?? `${w.address.slice(0, 4)}…${w.address.slice(-4)}`,
      clusterId,
      clusterLabel: clusterId ? (clusterById.get(clusterId)?.label ?? null) : null,
      copyScore: Number(scores.copyTrading ?? 0),
      tradingSkillScore: Number(scores.tradingSkill ?? 0),
      riskScore: Number(scores.riskManagement ?? 0),
      earlyLaunchScore: Number(scores.earlyLaunch ?? 0),
      dataConfidence: Number(scores.dataConfidence ?? 0),
      botScore: Number(scores.botProbability ?? 0),
      closedTrades: Number(analytics?.metrics?.closedTrades ?? 0),
      analytics,
      qualifyingLaunches: qualifying,
      earlyQualifyingMints: new Set(qualifying.map((l) => l.mint)),
    });
  }

  const mints = [...eventsByMint.keys()];
  const lookup = mints.length > 0 ? await buildMarketLookup(mints, Math.min(minTs, now - 2 * DAY), now) : emptyLookup();
  return { db, now, mode: status.mode, tokens, eventsByMint, wallets, lookup, clusters };
}

function emptyLookup(): MarketLookup {
  return { priceAt: () => null, latest: () => null, series: () => [], description: "No indexed tokens" };
}

function isInsiderCandidate(w: WalletContext | undefined): boolean {
  if (!w) return false;
  return w.earlyLaunchScore >= SCORE_FORMULA.thresholds.insiderCandidateScore && w.qualifyingLaunches.length >= 1;
}

/**
 * A "high-quality tracked trader" for token discovery is either:
 *  - strong copyability under the default profile (Copy Trading score >= 70), or
 *  - strong verified historical trading skill (Trading Skill >= 70) with acceptable risk
 *    discipline, low automation score and adequate data confidence.
 * Both paths require the minimum closed-trade sample size.
 */
function isHighQualityTrader(w: WalletContext | undefined): boolean {
  if (!w) return false;
  if (w.closedTrades < SCORE_FORMULA.thresholds.minClosedTradesForCopy) return false;
  if (w.botScore >= 60 || w.dataConfidence < 50) return false;
  const copyable = w.copyScore >= SCORE_FORMULA.thresholds.highQualityTraderCopyScore;
  const skilled = w.tradingSkillScore >= 70 && w.riskScore >= 50;
  return copyable || skilled;
}

interface ParticipantAgg {
  wallet: string;
  buyQty: bigint;
  sellQty: bigint;
  buyCount: number;
  sellCount: number;
  netUsdMicro: bigint;
  firstTs: number;
  lastTs: number;
}

function buildParticipantAggs(events: NormalizedEvent[], decimals: number, lookup: MarketLookup): ParticipantAgg[] {
  const map = new Map<string, ParticipantAgg>();
  for (const e of events) {
    if (e.type !== "swap_buy" && e.type !== "swap_sell") continue;
    if (!e.tokenAmountRaw) continue;
    const qty = parseBigIntString(e.tokenAmountRaw);
    if (qty <= 0n) continue;
    const agg = map.get(e.wallet) ?? {
      wallet: e.wallet,
      buyQty: 0n,
      sellQty: 0n,
      buyCount: 0,
      sellCount: 0,
      netUsdMicro: 0n,
      firstTs: e.blockTime,
      lastTs: e.blockTime,
    };
    const price = e.priceUsd ?? lookup.priceAt(e.mint ?? "", e.blockTime)?.priceUsd ?? null;
    let usd = 0n;
    if (price) {
      try {
        usd = tokenRawToUsdMicro(qty, priceToE12(price), decimals);
      } catch {
        usd = 0n;
      }
    }
    if (e.type === "swap_buy") {
      agg.buyQty += qty;
      agg.buyCount += 1;
      agg.netUsdMicro += usd;
    } else {
      agg.sellQty += qty;
      agg.sellCount += 1;
      agg.netUsdMicro -= usd;
    }
    agg.firstTs = Math.min(agg.firstTs, e.blockTime);
    agg.lastTs = Math.max(agg.lastTs, e.blockTime);
    map.set(e.wallet, agg);
  }
  return [...map.values()];
}

function buildRiskFlags(
  token: TokenInfo | undefined,
  latestLiquidityUsd: number | null,
  now: number,
  topHolderShare: number | null,
  firstBuyTs: number | null,
  latestPriceUsd: number | null,
): TokenRiskFlag[] {
  const flags: TokenRiskFlag[] = [];
  if (!token) return flags;
  const launch = token.poolReadyTime ?? token.launchTime ?? null;
  if (token.rugTime !== null && token.rugTime !== undefined) {
    flags.push({
      code: "liquidity_removed",
      severity: "high",
      label: "Liquidity collapse recorded",
      detail: `Dataset records a pool liquidity collapse at ${new Date(token.rugTime * 1000).toISOString().slice(0, 10)}.`,
    });
  }
  if (latestLiquidityUsd !== null) {
    if (latestLiquidityUsd < 25_000) {
      flags.push({ code: "liquidity_thin", severity: "high", label: "Very thin pool", detail: `Latest observed pool liquidity ≈ $${Math.round(latestLiquidityUsd).toLocaleString("en-US")}.` });
    } else if (latestLiquidityUsd < 100_000) {
      flags.push({ code: "liquidity_thin", severity: "medium", label: "Thin pool", detail: `Latest observed pool liquidity ≈ $${Math.round(latestLiquidityUsd).toLocaleString("en-US")}.` });
    }
  }
  if (launch !== null && now - launch < 7 * DAY) {
    flags.push({
      code: "recent_launch",
      severity: now - launch < 2 * DAY ? "high" : "medium",
      label: "Recently launched",
      detail: `Pool has existed for ~${((now - launch) / 3600).toFixed(1)}h; little history to judge behaviour.`,
    });
  }
  if (topHolderShare !== null && topHolderShare > 0.6) {
    flags.push({
      code: "concentrated_holders",
      severity: "medium",
      label: "Concentrated tracked holdings",
      detail: `Largest indexed tracked holder accounts for ~${Math.round(topHolderShare * 100)}% of tracked open supply.`,
    });
  }
  if (token.rugTime !== null && token.rugTime !== undefined && latestPriceUsd !== null && firstBuyTs !== null && token.rugTime <= now) {
    flags.push({
      code: "price_collapse",
      severity: "high",
      label: "Price collapsed after launch",
      detail: "The token traded at a small fraction of its early price after the recorded liquidity collapse.",
    });
  }
  return flags;
}

function buildDiscoveryRow(ctx: TokenBuildContext, mint: string, prefer: "insider" | "trader"): TokenDiscoveryRow | null {
  const token = ctx.tokens.get(mint);
  const events = ctx.eventsByMint.get(mint) ?? [];
  const tradeEvents = events.filter((e) => e.type === "swap_buy" || e.type === "swap_sell");
  if (tradeEvents.length === 0) return null;
  const decimals = token?.decimals ?? 6;
  const aggs = buildParticipantAggs(tradeEvents, decimals, ctx.lookup);
  if (aggs.length === 0) return null;

  const participants: TokenDiscoveryRow["participants"] = aggs.map((agg) => {
    const w = ctx.wallets.get(agg.wallet);
    const earlyHere = w ? w.earlyQualifyingMints.has(mint) : false;
    const insider = earlyHere || isInsiderCandidate(w);
    const trader = isHighQualityTrader(w);
    const tier: "high_quality_trader" | "insider_candidate" = prefer === "insider" ? (insider ? "insider_candidate" : "high_quality_trader") : trader ? "high_quality_trader" : "insider_candidate";
    const netQty = agg.buyQty - agg.sellQty;
    const side = netQty > 0n && agg.sellCount === 0 ? "accumulating" : netQty < 0n || agg.sellQty > agg.buyQty ? "distributing" : netQty > 0n ? "accumulating" : "mixed";
    return {
      wallet: agg.wallet,
      label: w?.label ?? `${agg.wallet.slice(0, 4)}…${agg.wallet.slice(-4)}`,
      role: prefer === "insider" && insider ? "insider_candidate" : agg.buyCount >= agg.sellCount ? "buyer" : "seller",
      side,
      netQtyRaw: netQty.toString(),
      netUsdMicro: agg.netUsdMicro.toString(),
      buyCount: agg.buyCount,
      sellCount: agg.sellCount,
      firstTs: agg.firstTs,
      lastTs: agg.lastTs,
      clusterId: w?.clusterId ?? null,
      tier: prefer === "insider" ? (insider ? "insider_candidate" : "high_quality_trader") : trader ? "high_quality_trader" : "insider_candidate",
      score: prefer === "insider" ? (insider ? w!.earlyLaunchScore : null) : trader ? w!.copyScore : null,
    };
  });

  // Participant score for the non-primary tier: expose the relevant score for UI chips.
  for (const p of participants) {
    const w = ctx.wallets.get(p.wallet);
    if (!w) continue;
    if (p.tier === "high_quality_trader" && w.copyScore < SCORE_FORMULA.thresholds.highQualityTraderCopyScore) {
      p.score = w.tradingSkillScore;
    }
  }

  // Candidate wallets for the row are chosen explicitly per kind.
  const candidateParticipants = participants.filter((p) => {
    const w = ctx.wallets.get(p.wallet);
    if (prefer === "insider") return isInsiderCandidate(w) && (w?.earlyQualifyingMints.has(mint) ?? false);
    return isHighQualityTrader(w);
  });

  const clusterKeys = new Set<string>();
  for (const p of candidateParticipants) {
    clusterKeys.add(p.clusterId ? `cluster:${p.clusterId}` : `solo:${p.wallet}`);
  }
  const rawWalletCount = new Set(participants.map((p) => p.wallet)).size;
  const candidateWalletCount = candidateParticipants.length;
  const independentClusterCount = clusterKeys.size;
  const sameClusterOnly = candidateWalletCount > 1 && independentClusterCount <= 1;

  const latest = ctx.lookup.latest(mint);
  const prev24 = ctx.lookup.priceAt(mint, ctx.now - DAY);
  const latestPriceUsd = latest ? Number(latest.priceUsd) : null;
  const latestLiquidityUsd = latest ? Number(latest.liquidityUsd) : null;
  const prevLiqUsd = prev24 ? Number(prev24.liquidityUsd) : null;
  const liquidityChangePct24h = latestLiquidityUsd !== null && prevLiqUsd !== null && prevLiqUsd > 0 ? ((latestLiquidityUsd - prevLiqUsd) / prevLiqUsd) * 100 : null;

  const buyEvents = tradeEvents.filter((e) => e.type === "swap_buy");
  const sellEvents = tradeEvents.filter((e) => e.type === "swap_sell");
  const earliestEntryTs = buyEvents.length > 0 ? Math.min(...buyEvents.map((e) => e.blockTime)) : null;
  const latestEntryTs = buyEvents.length > 0 ? Math.max(...buyEvents.map((e) => e.blockTime)) : null;

  let priceChangeSinceFirstBuyPct: number | null = null;
  if (earliestEntryTs !== null && latestPriceUsd !== null) {
    const firstPrice = ctx.lookup.priceAt(mint, earliestEntryTs);
    const firstPriceNum = firstPrice ? Number(firstPrice.priceUsd) : null;
    if (firstPriceNum !== null && firstPriceNum > 0) priceChangeSinceFirstBuyPct = (latestPriceUsd / firstPriceNum - 1) * 100;
  }

  // Holder concentration from latest FIFO analytics snapshots.
  const openByWallet: Array<{ wallet: string; qty: bigint }> = [];
  let totalOpen = 0n;
  for (const w of ctx.wallets.values()) {
    const positions = w.analytics?.positions ?? [];
    const pos = positions.find((p) => p.mint === mint && p.status === "open");
    if (pos) {
      const qty = parseBigIntString(pos.openQtyRaw);
      if (qty > 0n) {
        openByWallet.push({ wallet: w.wallet, qty });
        totalOpen += qty;
      }
    }
  }
  let topShare: number | null = null;
  if (totalOpen > 0n && openByWallet.length > 0) {
    const top = openByWallet.map((x) => x.qty).sort((a, b) => (a > b ? -1 : a < b ? 1 : 0))[0]!;
    topShare = Number((top * 10_000n) / totalOpen) / 10_000;
  }

  const riskFlags = buildRiskFlags(token, latestLiquidityUsd, ctx.now, topShare, earliestEntryTs, latestPriceUsd);

  // Total buy/sell counts & net buy USD (across all indexed participants).
  let buyCount = 0;
  let sellCount = 0;
  let netBuyUsdMicro = 0n;
  for (const a of aggs) {
    buyCount += a.buyCount;
    sellCount += a.sellCount;
    netBuyUsdMicro += a.netUsdMicro;
  }

  const candidateLabel = prefer === "insider" ? "insider candidate" : "high-quality trader";
  const clusterLabel = prefer === "insider" ? "independent candidate cluster" : "independent trader cluster";
  const evidenceSummary: string[] = [
    `${candidateWalletCount} ${candidateLabel}${candidateWalletCount === 1 ? "" : "s"} across ${independentClusterCount} ${clusterLabel}${independentClusterCount === 1 ? "" : "s"} ${candidateWalletCount === 0 ? "qualify" : "participate"} in $${token?.symbol ?? mint.slice(0, 6)} (raw trading wallets: ${rawWalletCount}).`,
    sameClusterOnly
      ? "All qualifying wallets belong to the same possible funding cluster — this is NOT independent confirmation; treat as a single signal."
      : independentClusterCount > 1
        ? "Qualifying wallets span multiple independent clusters or unclustered wallets; cluster membership is inferred from funding/co-activity evidence, not proof of coordination."
        : "Only one qualifying wallet is present in the indexed dataset; this is a single-wallet signal.",
  ];
  if (earliestEntryTs !== null) {
    evidenceSummary.push(
      `First indexed buy at ${new Date(earliestEntryTs * 1000).toISOString().replace("T", " ").slice(0, 19)} UTC; price since first buy ${priceChangeSinceFirstBuyPct === null ? "unavailable" : `${priceChangeSinceFirstBuyPct.toFixed(2)}%`}.`,
    );
  }
  if (token?.launchTime !== null && token?.launchTime !== undefined) {
    const poolReady = token.poolReadyTime ?? token.launchTime;
    if (prefer === "insider" && poolReady !== null && poolReady !== undefined) {
      const early = candidateParticipants.filter((p) => {
        const launch = (w: WalletContext | undefined) => w?.qualifyingLaunches.find((l) => l.mint === mint);
        const q = launch(ctx.wallets.get(p.wallet));
        return q ? p.firstTs - (q.poolReadyTime ?? poolReady) <= 3600 : false;
      });
      evidenceSummary.push(
        `Early-launch pattern: candidate wallets first bought within the first 60 minutes of pool readiness; ${early.length} of ${candidateWalletCount} candidates were early on this token. Early entries are behavioural inference only and not evidence of non-public information.`,
      );
    }
  }
  if (riskFlags.length > 0) evidenceSummary.push(`Risk flags: ${riskFlags.map((f) => f.label).join(", ")}.`);

  return {
    mint,
    symbol: token?.symbol ?? mint.slice(0, 6),
    name: token?.name ?? "Unresolved token",
    launchTime: token?.poolReadyTime ?? token?.launchTime ?? null,
    pool: latest?.pool ?? null,
    dex: token?.dex ?? latest?.dex ?? null,
    priceUsd: latest?.priceUsd ?? null,
    liquidityUsd: latest?.liquidityUsd ?? null,
    liquidityChangePct24h,
    priceChangeSinceFirstBuyPct,
    marketCapUsd: null,
    fdvUsd: null,
    tokenAgeSeconds: token?.launchTime !== null && token?.launchTime !== undefined ? Math.max(0, ctx.now - token.launchTime) : null,
    candidateWalletCount,
    independentClusterCount,
    rawWalletCount,
    sameClusterOnly,
    earliestEntryTs,
    latestEntryTs,
    participants,
    buyCount,
    sellCount,
    netBuyUsdMicro: netBuyUsdMicro.toString(),
    riskFlags,
    evidenceSummary,
    freshnessTs: latest ? latest.ts : ctx.now,
    dataSource: ctx.mode,
  };
}

export async function computeTokenDiscovery(db: Db, kind: "insider_coins" | "top_coins"): Promise<TokenDiscoveryResult> {
  const ctx = await loadTokenBuildContext(db);
  const rows: TokenDiscoveryRow[] = [];
  for (const mint of ctx.eventsByMint.keys()) {
    const row = buildDiscoveryRow(ctx, mint, kind === "insider_coins" ? "insider" : "trader");
    if (!row) continue;
    if (kind === "insider_coins") {
      // Insider coins require at least one insider candidate who entered early on this token.
      const insidersHere = row.participants.filter((p) => {
        const w = ctx.wallets.get(p.wallet);
        return isInsiderCandidate(w) && (w?.earlyQualifyingMints.has(row.mint) ?? false);
      });
      if (insidersHere.length === 0) continue;
    }
    rows.push(row);
  }

  if (kind === "insider_coins") {
    rows.sort(
      (a, b) =>
        b.independentClusterCount - a.independentClusterCount ||
        b.candidateWalletCount - a.candidateWalletCount ||
        (b.latestEntryTs ?? 0) - (a.latestEntryTs ?? 0),
    );
  } else {
    rows.sort((a, b) => {
      const an = Number(a.netBuyUsdMicro) / 1e6;
      const bn = Number(b.netBuyUsdMicro) / 1e6;
      return b.candidateWalletCount - a.candidateWalletCount || bn - an || (b.latestEntryTs ?? 0) - (a.latestEntryTs ?? 0);
    });
  }

  return {
    kind,
    computedAt: ctx.now,
    dataSource: ctx.mode,
    items: rows,
    methodology:
      kind === "insider_coins"
        ? [
            "A token appears here when at least one insider-candidate wallet (Early Launch Score ≥ 70 with at least one qualifying early entry) bought within the first 60 minutes of pool readiness in the indexed dataset.",
            "Independent candidate clusters count distinct possible funding clusters (shared-funder/co-activity evidence) plus unclustered candidates. Raw wallet counts are shown separately and never presented as independent confirmation.",
            "“Insider candidate” describes an observable behavioural pattern near launches; it is not evidence of non-public information or wrongdoing.",
          ]
        : [
            "Top Coins ranks indexed tokens with observable trading by the number of high-quality trader wallets (Copy Trading score ≥ 70, ≥ 5 closed trades, low automation score, adequate data confidence) active in the token, then by net buy USD of indexed participants.",
            "Independent cluster counts are inferred from funding/co-activity edges and are shown alongside raw wallet counts. Same-cluster-only signals are flagged.",
            "Market cap and FDV are left empty because supply data is not indexed in this MVP; nothing is estimated or fabricated.",
          ],
    limitations: [
      "Only wallets scanned and indexed in this dataset are observed; holder and participant counts are lower bounds.",
      "Synthetic dataset: fixture tokens and wallets, not live market data." ,
    ],
  };
}

export async function persistTokenSnapshot(db: Db, result: TokenDiscoveryResult): Promise<void> {
  const { ACCOUNTING_VERSION } = await import("@/lib/accounting/engine");
  await db.insert(schema.tokenMetricsSnapshots).values({
    kind: result.kind,
    data: { items: result.items, methodology: result.methodology, limitations: result.limitations, computedAt: result.computedAt, dataSource: result.dataSource } as unknown as Record<string, unknown>,
    analyticsVersion: ACCOUNTING_VERSION,
    computedAt: new Date(result.computedAt * 1000),
  });
}

export interface TokenDetailResult {
  token: TokenInfo & { riskNotes: string[]; source: string };
  row: TokenDiscoveryRow | null;
  holders: Array<{
    wallet: string;
    label: string;
    clusterId: string | null;
    openQtyRaw: string;
    costBasisOpenMicro: string;
    unrealizedPnlMicro: string | null;
    realizedPnlMicro: string;
    status: Position["status"];
    flags: Position["flags"];
  }>;
  computedAt: number;
  dataSource: "synthetic" | "live";
}

export async function getTokenDetail(db: Db, mint: string): Promise<TokenDetailResult | null> {
  const tokenRows = await db.select().from(schema.tokenMints).where(eq(schema.tokenMints.mint, mint)).limit(1);
  const t = tokenRows[0];
  if (!t) return null;
  const token: TokenDetailResult["token"] = {
    mint: t.mint,
    symbol: t.symbol,
    name: t.name,
    decimals: t.decimals,
    launchTime: t.launchTime === null ? null : Number(t.launchTime),
    poolReadyTime: t.poolReadyTime === null ? null : Number(t.poolReadyTime),
    rugTime: t.rugTime === null ? null : Number(t.rugTime),
    dex: t.dex,
    deployer: t.deployer,
    riskNotes: t.riskNotes ?? [],
    source: t.source,
  };

  const ctx = await loadTokenBuildContext(db);
  // Ensure the token is injectable even if it has no events (then row is null).
  if (!ctx.tokens.has(mint)) ctx.tokens.set(mint, token);
  const insiderRow = buildDiscoveryRow(ctx, mint, "insider");
  const traderRow = buildDiscoveryRow(ctx, mint, "trader");
  const row = traderRow ?? insiderRow;

  const holders: TokenDetailResult["holders"] = [];
  for (const w of ctx.wallets.values()) {
    const positions = w.analytics?.positions ?? [];
    const pos = positions.find((p) => p.mint === mint);
    if (!pos) continue;
    holders.push({
      wallet: w.wallet,
      label: w.label,
      clusterId: w.clusterId,
      openQtyRaw: pos.openQtyRaw,
      costBasisOpenMicro: pos.costBasisOpenMicro,
      unrealizedPnlMicro: pos.unrealizedPnlMicro,
      realizedPnlMicro: pos.realizedPnlMicro,
      status: pos.status,
      flags: pos.flags,
    });
  }
  holders.sort((a, b) => {
    const aq = BigInt(a.openQtyRaw);
    const bq = BigInt(b.openQtyRaw);
    return aq > bq ? -1 : aq < bq ? 1 : 0;
  });

  void token;
  return {
    token,
    row: row ? { ...row, participants: row.participants } : null,
    holders,
    computedAt: ctx.now,
    dataSource: ctx.mode,
  };
}

/** Latest persisted discovery snapshot for a kind, if any. */
export async function getLatestTokenSnapshot(db: Db, kind: "insider_coins" | "top_coins") {
  const rows = await db
    .select()
    .from(schema.tokenMetricsSnapshots)
    .where(eq(schema.tokenMetricsSnapshots.kind, kind))
    .orderBy(desc(schema.tokenMetricsSnapshots.computedAt))
    .limit(1);
  return rows[0] ?? null;
}

export async function refreshTokenDiscovery(db: Db): Promise<{ insider: TokenDiscoveryResult; top: TokenDiscoveryResult }> {
  const insider = await computeTokenDiscovery(db, "insider_coins");
  const top = await computeTokenDiscovery(db, "top_coins");
  await persistTokenSnapshot(db, insider);
  await persistTokenSnapshot(db, top);
  return { insider, top };
}
