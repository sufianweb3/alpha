import Link from "next/link";
import { desc, eq, sql, inArray } from "drizzle-orm";
import { ArrowRight, Activity, Radar, ShieldAlert, TrendingUp, Users } from "lucide-react";
import { schema } from "@/lib/db";
import { getPageSession } from "@/lib/services/page-session";
import { getTraderLeaderboard, getInsiderLeaderboard } from "@/lib/services/leaderboards";
import { computeTokenDiscovery } from "@/lib/services/tokens";
import { listCalls, getCallsFreshness } from "@/lib/services/calls";
import { getWatchlist } from "@/lib/services/watchlist";
import { listPaperPortfolioSummaries } from "@/lib/services/paper";
import { nowTs } from "@/lib/services/runtime";
import {
  formatCompactNumber,
  formatRelativeTime,
  formatUsdMicro,
  formatPct,
  formatRate,
  shortAddress,
} from "@/lib/services/format";
import {
  Badge,
  Card,
  CoverageBadge,
  DataTable,
  EmptyState,
  FreshnessBadge,
  Notice,
  PageHeader,
  ScoreBar,
  ScorePill,
  Stat,
  InlineLink,
} from "@/components/ui";
import {
  CallStatusBadge,
  CallTypeBadge,
  ConfidenceBadge,
  DataSourceBadge,
  RiskFlagList,
  StatusBadge,
} from "@/components/domain-badges";
import { TrackButton } from "@/components/track-button";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const { db, userId, dataSource } = await getPageSession();
  const now = nowTs();
  const today = new Date(now * 1000).toISOString().slice(0, 10);

  const [traders, insiders, insiderCoins, topCoins, calls, callsFresh, watch, paper, recentScans, todayScans] = await Promise.all([
    getTraderLeaderboard(db, { limit: 6, sort: "copyability" }),
    getInsiderLeaderboard(db, { limit: 5 }),
    computeTokenDiscovery(db, "insider_coins"),
    computeTokenDiscovery(db, "top_coins"),
    listCalls(db, { limit: 6 }),
    getCallsFreshness(db),
    userId ? getWatchlist(db, userId) : Promise.resolve(null),
    userId ? listPaperPortfolioSummaries(db, userId) : Promise.resolve([]),
    db
      .select({
        address: schema.walletScanTelemetry.walletAddress,
        outcome: schema.walletScanTelemetry.outcome,
        scannedAt: schema.walletScanTelemetry.scannedAt,
        durationMs: schema.walletScanTelemetry.durationMs,
      })
      .from(schema.walletScanTelemetry)
      .orderBy(desc(schema.walletScanTelemetry.scannedAt))
      .limit(6),
    db
      .select({ c: sql<number>`coalesce(sum(${schema.walletScanDailyStats.scans}), 0)::int` })
      .from(schema.walletScanDailyStats)
      .where(eq(schema.walletScanDailyStats.day, today)),
  ]);

  const walletCounts = await db.select({ c: sql<number>`count(*)::int` }).from(schema.solanaWallets);
  const walletTotal = Number(walletCounts[0]?.c ?? 0);
  const scanAddresses = [...new Set(recentScans.map((s) => s.address))];
  const scanWallets = scanAddresses.length
    ? await db.select().from(schema.solanaWallets).where(inArray(schema.solanaWallets.address, scanAddresses))
    : [];
  const walletLabel = new Map(scanWallets.map((w) => [w.address, w.label]));
  const scansToday = Number(todayScans[0]?.c ?? 0);

  const trackedWallets = new Set((watch?.wallets ?? []).map((w) => w.wallet));
  const trackedTokens = new Set((watch?.tokens ?? []).map((t) => t.mint));
  const trackedClusters = new Set((watch?.clusters ?? []).map((c) => c.clusterId));

  const totalTracked = (watch?.counts.wallets ?? 0) + (watch?.counts.clusters ?? 0) + (watch?.counts.tokens ?? 0);
  const paperNet = paper.reduce((a, p) => a + BigInt(p.netPnlMicro), 0n);
  const paperStart = paper.reduce((a, p) => a + BigInt(p.startingBalanceMicro), 0n);
  const paperRoi = paperStart > 0n ? Number((paperNet * 10_000n) / paperStart) / 100 : null;

  const riskCalls = calls.items.filter((c) => ["risk_alert", "exit_reduce", "avoid"].includes(c.callType));
  const highQualityCount = traders.rows.filter((r) => r.copyScore >= 55 && r.activeInPeriod).length;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Dashboard"
        title="Solana wallet intelligence"
        subtitle="Explainable wallet analytics, copyability and historical-skill rankings, relationship bubbles, paper simulations and an immutable call history — all derived from indexed on-chain history with explicit coverage."
        right={
          <>
            <DataSourceBadge mode={dataSource.mode} />
            <Badge tone="neutral"><Activity size={11} /> {callsFresh.total} calls · {callsFresh.closed} closed</Badge>
          </>
        }
      />

      {dataSource.mode !== "live" && (
        <Notice tone="warning" title="Synthetic fixture data — not live on-chain intelligence">
          {dataSource.disclaimer} Configure <span className="num">DATA_SOURCE=live</span>, <span className="num">HELIUS_API_KEY</span> and{" "}
          <span className="num">BIRDEYE_API_KEY</span> to use live providers. Every record below is clearly labelled synthetic.
        </Notice>
      )}

      <div className="grid gap-2.5 grid-cols-2 lg:grid-cols-5">
        <Stat
          label="Indexed wallets"
          value={walletTotal}
          sub={<>{highQualityCount} with fresh high-copyability activity</>}
        />
        <Stat
          label="Insider coins"
          value={insiderCoins.items.length}
          sub="Tokens with verified cluster participation"
        />
        <Stat
          label="Top coins"
          value={topCoins.items.length}
          sub="Bought by tracked high-quality traders"
        />
        <Stat
          label="Signals today"
          value={formatCompactNumber(scansToday)}
          sub={<>Anonymous wallet scans · {callsFresh.total} calls tracked</>}
        />
        <Stat
          label="Paper net PnL"
          value={paper.length === 0 ? "—" : formatUsdMicro(paperNet, { sign: true, compact: true })}
          tone={paperNet > 0n ? "positive" : paperNet < 0n ? "negative" : "neutral"}
          sub={
            paper.length === 0 ? (
              <InlineLink href="/paper">Create a paper book →</InlineLink>
            ) : (
              <>
                {paper.length} portfolio(s) · ROI {formatPct(paperRoi, { sign: true })}
              </>
            )
          }
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        {/* Top copyable traders */}
        <Card
          title={<span className="inline-flex items-center gap-1.5"><Users size={13} className="text-info" /> Newly detected high-quality trader activity</span>}
          subtitle="Ranked by Copy Trading score (historical performance ranking is separate — see Trading Skill)."
          right={<InlineLink href="/traders" className="text-[11.5px]">Full leaderboard →</InlineLink>}
          padded={false}
        >
          <div className="px-4 pb-3">
            {traders.rows.length === 0 ? (
              <EmptyState title="No scored wallets yet">Scan a wallet to populate the leaderboard.</EmptyState>
            ) : (
              <DataTable
                compact
                rows={traders.rows}
                rowKey={(r) => r.wallet}
                columns={[
                  {
                    key: "wallet",
                    header: "Wallet",
                    render: (r) => (
                      <div className="min-w-0">
                        <Link href={`/wallets/${r.wallet}`} className="text-ink hover:text-info font-medium">
                          {r.label}
                        </Link>
                        <div className="num text-[10px] text-faint">{shortAddress(r.wallet, 5)}</div>
                      </div>
                    ),
                  },
                  { key: "arch", header: "Archetype", render: (r) => <span className="text-[11px] text-muted">{r.archetype.replace(/_/g, " ")}</span> },
                  {
                    key: "copy",
                    header: "Copy score",
                    align: "right",
                    render: (r) => (
                      <div className="flex items-center justify-end gap-2">
                        <ScoreBar score={r.copyScore} />
                      </div>
                    ),
                  },
                  { key: "pnl", header: "Net realized", align: "right", render: (r) => <span className={`num ${BigInt(r.netRealizedPnlMicro) > 0n ? "text-positive" : BigInt(r.netRealizedPnlMicro) < 0n ? "text-negative" : ""}`}>{formatUsdMicro(r.netRealizedPnlMicro, { sign: true, compact: true })}</span> },
                  { key: "wr", header: "Win rate", align: "right", render: (r) => <span className="num text-muted">{formatRate(r.winRate)}</span> },
                  { key: "trades", header: "Closed", align: "right", render: (r) => <span className="num text-muted">{r.closedTrades}</span> },
                  {
                    key: "track",
                    header: "",
                    align: "right",
                    render: (r) => (
                      <TrackButton kind="wallet" id={r.wallet} label={r.label} source="dashboard" initialTracked={trackedWallets.has(r.wallet)} compact />
                    ),
                  },
                ]}
              />
            )}
          </div>
        </Card>

        {/* Insider candidates */}
        <Card
          title={<span className="inline-flex items-center gap-1.5"><Radar size={13} className="text-warning" /> New insider-candidate activity</span>}
          subtitle="Early-launch pattern evidence only — a behavioural screening flag, never proof of insider status."
          right={<InlineLink href="/insiders" className="text-[11.5px]">All candidates →</InlineLink>}
          padded={false}
        >
          <div className="px-4 pb-3">
            {insiders.rows.length === 0 ? (
              <EmptyState title="No insider candidates yet">Candidates need at least one qualifying early launch.</EmptyState>
            ) : (
              <ul className="divide-y divide-line-soft">
                {insiders.rows.slice(0, 5).map((r) => (
                  <li key={`${r.entityType}:${r.id}`} className="py-2 flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        {r.entityType === "wallet" ? (
                          <Link href={`/wallets/${r.id}`} className="text-[12px] font-medium text-ink hover:text-info truncate">{r.label}</Link>
                        ) : (
                          <span className="text-[12px] font-medium text-ink truncate">{r.label}</span>
                        )}
                        <Badge tone={r.entityType === "cluster" ? "info" : "neutral"}>{r.entityType}</Badge>
                      </div>
                      <div className="text-[10.5px] text-faint truncate mt-0.5">
                        {r.qualifyingLaunchCount} qualifying launch(es) · early-launch {Math.round(r.insiderPatternScore)} · {r.confidence} confidence
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <ScorePill score={r.insiderPatternScore} />
                      <div className="text-[10px] text-faint mt-0.5 num">{r.mostRecentActivityTs ? formatRelativeTime(r.mostRecentActivityTs, now) : "—"}</div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        {/* Insider coins */}
        <Card
          title="Insider Coins gaining verified cluster participation"
          subtitle="Raw wallet count vs independent cluster count are shown separately. Participation is not a safety or price signal."
          right={<InlineLink href="/insider-coins" className="text-[11.5px]">All insider coins →</InlineLink>}
          padded={false}
        >
          <div className="px-4 pb-3">
            {insiderCoins.items.length === 0 ? (
              <EmptyState title="No insider coins detected" />
            ) : (
              <DataTable
                compact
                rows={insiderCoins.items.slice(0, 5)}
                rowKey={(r) => r.mint}
                columns={[
                  {
                    key: "token",
                    header: "Token",
                    render: (r) => (
                      <Link href={`/tokens/${r.mint}`} className="text-ink hover:text-info font-medium">
                        ${r.symbol}
                      </Link>
                    ),
                  },
                  { key: "wallets", header: "Wallets", align: "right", render: (r) => <span className="num">{r.rawWalletCount}</span> },
                  {
                    key: "clusters",
                    header: "Clusters",
                    align: "right",
                    render: (r) => (
                      <span className="num">
                        {r.independentClusterCount}
                        {r.sameClusterOnly && <span className="text-warning text-[10px] ml-1">same-cluster</span>}
                      </span>
                    ),
                  },
                  { key: "net", header: "Net buy", align: "right", render: (r) => <span className={`num ${BigInt(r.netBuyUsdMicro) >= 0n ? "text-positive" : "text-negative"}`}>{formatUsdMicro(r.netBuyUsdMicro, { sign: true, compact: true })}</span> },
                  { key: "outcome", header: "Since first buy", align: "right", render: (r) => <span className="num text-muted">{formatPct(r.priceChangeSinceFirstBuyPct, { sign: true })}</span> },
                  {
                    key: "track",
                    header: "",
                    align: "right",
                    render: (r) => <TrackButton kind="token" id={r.mint} label={r.symbol} source="dashboard" initialTracked={trackedTokens.has(r.mint)} compact />,
                  },
                ]}
              />
            )}
          </div>
        </Card>

        {/* Top coins */}
        <Card
          title={<span className="inline-flex items-center gap-1.5"><TrendingUp size={13} className="text-positive" /> Top Coins bought by tracked top traders</span>}
          subtitle="Accumulation vs distribution is shown per token; market cap/FDV is left blank where not reliable."
          right={<InlineLink href="/top-coins" className="text-[11.5px]">All top coins →</InlineLink>}
          padded={false}
        >
          <div className="px-4 pb-3">
            {topCoins.items.length === 0 ? (
              <EmptyState title="No top coins detected" />
            ) : (
              <DataTable
                compact
                rows={topCoins.items.slice(0, 5)}
                rowKey={(r) => r.mint}
                columns={[
                  {
                    key: "token",
                    header: "Token",
                    render: (r) => (
                      <Link href={`/tokens/${r.mint}`} className="text-ink hover:text-info font-medium">
                        ${r.symbol}
                      </Link>
                    ),
                  },
                  { key: "buyers", header: "Traders", align: "right", render: (r) => <span className="num">{r.candidateWalletCount}</span> },
                  { key: "clusters", header: "Clusters", align: "right", render: (r) => <span className="num">{r.independentClusterCount}</span> },
                  { key: "net", header: "Net flow", align: "right", render: (r) => <span className={`num ${BigInt(r.netBuyUsdMicro) >= 0n ? "text-positive" : "text-negative"}`}>{formatUsdMicro(r.netBuyUsdMicro, { sign: true, compact: true })}</span> },
                  { key: "liq", header: "Liquidity", align: "right", render: (r) => <span className="num text-muted">{r.liquidityUsd !== null && Number.isFinite(Number(r.liquidityUsd)) ? formatCompactNumber(Number(r.liquidityUsd)) : "—"}</span> },
                  {
                    key: "track",
                    header: "",
                    align: "right",
                    render: (r) => <TrackButton kind="token" id={r.mint} label={r.symbol} source="dashboard" initialTracked={trackedTokens.has(r.mint)} compact />,
                  },
                ]}
              />
            )}
          </div>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        {/* Recent calls */}
        <Card
          title="Recent calls"
          subtitle="Timestamped, auditable calls with execution assumptions. Informational calls never open paper positions."
          right={<InlineLink href="/calls" className="text-[11.5px]">Call history →</InlineLink>}
          padded={false}
        >
          <div className="px-4 pb-3">
            {calls.items.length === 0 ? (
              <EmptyState title="No calls generated yet" />
            ) : (
              <ul className="divide-y divide-line-soft">
                {calls.items.map((c) => (
                  <li key={c.id} className="py-2.5 flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <CallTypeBadge type={c.callType} label={c.callTypeLabel} />
                        <Link href={`/calls/${c.id}`} className="text-[12.5px] font-semibold text-ink hover:text-info">
                          ${c.tokenSymbol}
                        </Link>
                        <span className="text-[11px] text-muted truncate">{c.triggerLabel}</span>
                      </div>
                      <div className="text-[10.5px] text-faint mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="num">{new Date(c.createdAt * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC</span>
                        <span>· {c.triggerWallets.length} wallet(s)</span>
                        <span>· {c.evidenceCount} evidence item(s)</span>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <CallStatusBadge status={c.outcome?.finalStatus ?? c.status} />
                      {c.outcome && (
                        <div className={`num text-[11px] mt-1 ${Number(c.outcome.simulatedRoiPct ?? 0) >= 0 ? "text-positive" : "text-negative"}`}>
                          {formatPct(c.outcome.simulatedRoiPct, { sign: true })} · {formatUsdMicro(c.outcome.simulatedPnlMicro, { sign: true, compact: true })}
                        </div>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>

        {/* Watchlist + paper */}
        <div className="space-y-4">
          <Card
            title="Your tracked wallets & clusters"
            subtitle="Tracking monitors future activity only; the exact tracking start time is shown on each item."
            right={<InlineLink href="/watchlist" className="text-[11.5px]">Watchlist →</InlineLink>}
          >
            {!watch ? (
              <p className="text-[12px] text-muted">
                Your anonymous device identity is being initialised. Reload in a moment to see private tracking data.
              </p>
            ) : totalTracked === 0 ? (
              <EmptyState
                title="Nothing tracked yet"
                action={<Link href="/traders" className="rounded border border-info/40 bg-info/10 px-2.5 py-1 text-[11.5px] text-info">Browse Best Traders</Link>}
              >
                Track wallets, clusters or tokens from any leaderboard or detail page. Entries are private to this browser (anonymous httpOnly device cookie).
              </EmptyState>
            ) : (
              <div className="space-y-2.5">
                <div className="flex flex-wrap gap-2 text-[11.5px]">
                  <Badge tone="info">{watch.counts.wallets} wallet(s)</Badge>
                  <Badge tone="info">{watch.counts.clusters} cluster(s)</Badge>
                  <Badge tone="info">{watch.counts.tokens} token(s)</Badge>
                </div>
                <ul className="space-y-1.5">
                  {watch.wallets.slice(0, 3).map((w) => (
                    <li key={w.wallet} className="flex items-center justify-between gap-2 text-[12px]">
                      <Link href={`/wallets/${w.wallet}`} className="text-ink hover:text-info truncate">{w.label ?? shortAddress(w.wallet, 5)}</Link>
                      <span className="num text-[10.5px] text-faint shrink-0">tracked since {formatRelativeTime(w.trackedSinceTs, now)}</span>
                    </li>
                  ))}
                  {watch.clusters.slice(0, 2).map((c) => (
                    <li key={c.clusterId} className="flex items-center justify-between gap-2 text-[12px]">
                      <span className="text-ink truncate">{c.label}</span>
                      <Badge tone={trackedClusters.has(c.clusterId) ? "info" : "neutral"}>cluster · {c.walletCount} wallets</Badge>
                    </li>
                  ))}
                  {watch.tokens.slice(0, 2).map((t) => (
                    <li key={t.mint} className="flex items-center justify-between gap-2 text-[12px]">
                      <Link href={`/tokens/${t.mint}`} className="text-ink hover:text-info truncate">${t.symbol ?? shortAddress(t.mint, 4)}</Link>
                      <span className="num text-[10.5px] text-faint shrink-0">tracked since {formatRelativeTime(t.trackedSinceTs, now)}</span>
                    </li>
                  ))}
                </ul>
                <div className="text-[10.5px] text-faint">New call signals matched since your items were tracked: {watch.recentCallSignals.length}</div>
              </div>
            )}
          </Card>

          <Card
            title="Paper-trading performance"
            subtitle="Simulated with your execution profile: order delay, fees, slippage, liquidity limits and exit rules."
            right={<InlineLink href="/paper" className="text-[11.5px]">Paper Trading →</InlineLink>}
          >
            {paper.length === 0 ? (
              <EmptyState
                title="No paper portfolios yet"
                action={<Link href="/paper" className="rounded border border-info/40 bg-info/10 px-2.5 py-1 text-[11.5px] text-info">Open Paper Trading</Link>}
              >
                Create a paper book to follow new potential-entry / entry-eligible calls forward, or explicitly replay history (labelled as backfill).
              </EmptyState>
            ) : (
              <ul className="divide-y divide-line-soft">
                {paper.slice(0, 4).map((p) => (
                  <li key={p.portfolio.id} className="py-2 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[12px] text-ink font-medium truncate">{p.portfolio.name}</div>
                      <div className="text-[10.5px] text-faint flex flex-wrap gap-x-2">
                        <span>{p.profileName}</span>
                        <span>· {p.callsFollowed} followed</span>
                        <span>· {p.openPositions} open</span>
                        {p.portfolio.trackingMode === "hindsight_replay" && <span className="text-warning">· hindsight replay</span>}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className={`num text-[12px] ${BigInt(p.netPnlMicro) > 0n ? "text-positive" : BigInt(p.netPnlMicro) < 0n ? "text-negative" : ""}`}>
                        {formatUsdMicro(p.netPnlMicro, { sign: true, compact: true })}
                      </div>
                      <div className="num text-[10.5px] text-muted">{formatPct(p.roiPct, { sign: true })} ROI</div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Recently scanned wallets" subtitle="Anonymous aggregate scan index — scan status is shared, per-device ownership is not exposed." padded={false}>
          <div className="px-4 pb-3">
            {recentScans.length === 0 ? (
              <EmptyState title="No scans recorded yet" action={<Link href="/wallets" className="rounded border border-info/40 bg-info/10 px-2.5 py-1 text-[11.5px] text-info">Scan a wallet</Link>} />
            ) : (
              <ul className="divide-y divide-line-soft">
                {recentScans.map((s, i) => {
                  const label = walletLabel.get(s.address);
                  return (
                    <li key={`${s.address}:${i}`} className="py-2 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <Link href={`/wallets/${s.address}`} className="text-[12px] text-ink hover:text-info font-medium">
                          {label ?? shortAddress(s.address, 6)}
                        </Link>
                        <div className="num text-[10px] text-faint">{shortAddress(s.address, 8)}</div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {s.durationMs !== null && <span className="num text-[10.5px] text-faint">{s.durationMs}ms</span>}
                        <StatusBadge status={s.outcome === "reused" ? "complete" : s.outcome} label={s.outcome === "reused" ? "complete (cached)" : undefined} />
                        <span className="num text-[10.5px] text-faint hidden sm:inline">{formatRelativeTime(Math.floor(s.scannedAt.getTime() / 1000), now)}</span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </Card>

        <Card
          title={<span className="inline-flex items-center gap-1.5"><ShieldAlert size={13} className="text-negative" /> Important risk alerts</span>}
          subtitle="Liquidity collapse, rug observations, exit/reduce and avoid calls. No alert is a prediction; all are timestamped observations."
          right={<InlineLink href="/calls?types=risk_alert,exit_reduce,avoid" className="text-[11.5px]">Risk calls →</InlineLink>}
          padded={false}
        >
          <div className="px-4 pb-3">
            {riskCalls.length === 0 ? (
              <EmptyState title="No active risk calls in the most recent window">
                <span className="block">Check the token lists for observed risk flags on individual tokens.</span>
              </EmptyState>
            ) : (
              <ul className="divide-y divide-line-soft">
                {riskCalls.map((c) => (
                  <li key={c.id} className="py-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <CallTypeBadge type={c.callType} label={c.callTypeLabel} />
                      <Link href={`/calls/${c.id}`} className="text-[12px] font-medium text-ink hover:text-info">${c.tokenSymbol}</Link>
                      <span className="text-[10.5px] text-faint num ml-auto">{formatRelativeTime(c.createdAt, now)}</span>
                    </div>
                    <div className="mt-1 flex items-center gap-2 flex-wrap">
                      <RiskFlagList flags={c.riskFlags} max={3} />
                      <ConfidenceBadge confidence={c.confidence} prefix="" />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-muted">
        <FreshnessBadge freshness={{ status: "fresh", ageSeconds: 0, computedAtIso: new Date(now * 1000).toISOString(), dataSource: dataSource.mode }} />
        <span>
          Dashboard rendered at {new Date(now * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC · {dataSource.label}. {callsFresh.latestCreatedAt ? `Latest call ${formatRelativeTime(callsFresh.latestCreatedAt, now)}.` : ""}
        </span>
        <span className="ml-auto inline-flex items-center gap-2">
          <InlineLink href="/settings">Methodology & data source settings <ArrowRight size={11} className="inline" /></InlineLink>
        </span>
      </div>
    </div>
  );
}
