import Link from "next/link";
import { sql } from "drizzle-orm";
import { Search } from "lucide-react";
import { schema } from "@/lib/db";
import { getPageSession, param, type SearchParams } from "@/lib/services/page-session";
import { loadLatestWalletSnapshots } from "@/lib/services/leaderboards";
import { getWatchlist } from "@/lib/services/watchlist";
import { formatUsdMicro, formatRate, formatRelativeTime, shortAddress } from "@/lib/services/format";
import { getDataSourceStatus } from "@/lib/providers/registry";
import {
  Badge,
  Card,
  CoverageBadge,
  DataTable,
  EmptyState,
  Notice,
  PageHeader,
  ScoreBar,
  ScorePill,
  Stat,
} from "@/components/ui";
import { DataSourceBadge } from "@/components/domain-badges";
import { ScanForm } from "@/components/scan-form";
import { TrackButton } from "@/components/track-button";
import { nowTs } from "@/lib/services/runtime";

export const dynamic = "force-dynamic";

export default async function WalletsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const q = (param(sp, "q") ?? "").trim().toLowerCase();
  const { db, userId, dataSource } = await getPageSession();
  const status = getDataSourceStatus();
  const now = nowTs();

  const [{ wallets }, watch, scanAgg, eventCount, pool] = await Promise.all([
    loadLatestWalletSnapshots(db, "standard"),
    userId ? getWatchlist(db, userId) : Promise.resolve(null),
    db
      .select({ wallet: schema.walletScanDailyStats.walletAddress, total: sql<number>`coalesce(sum(${schema.walletScanDailyStats.scans}), 0)::int` })
      .from(schema.walletScanDailyStats)
      .groupBy(schema.walletScanDailyStats.walletAddress),
    db.select({ c: sql<number>`count(*)::int` }).from(schema.transactionEvents),
    db
      .select({ wallet: schema.solanaWallets.address, label: schema.solanaWallets.label, entityType: schema.solanaWallets.entityType })
      .from(schema.solanaWallets)
      .where(sql`${schema.solanaWallets.entityType} in ('funding_source','program')`),
  ]);

  const scanByWallet = new Map(scanAgg.map((s) => [s.wallet, Number(s.total)]));
  const tracked = new Set((watch?.wallets ?? []).map((w) => w.wallet));
  const filtered = wallets.filter((w) => {
    if (!q) return true;
    return w.label.toLowerCase().includes(q) || w.wallet.toLowerCase().includes(q) || w.entityType.toLowerCase().includes(q);
  });
  filtered.sort((a, b) => b.copyScore - a.copyScore);
  const avgCoverage =
    wallets.length > 0 ? wallets.reduce((a, w) => a + (w.analytics.coverage?.coveragePct ?? 0), 0) / wallets.length : 0;
  const totalScans = scanAgg.reduce((a, s) => a + Number(s.total), 0);
  const popular = [...wallets].sort((a, b) => (scanByWallet.get(b.wallet) ?? 0) - (scanByWallet.get(a.wallet) ?? 0)).slice(0, 6);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Wallet Explorer"
        title="Scan and analyse any Solana wallet"
        subtitle="Paste a wallet address to validate it, resolve entities, load or backfill indexed coverage, reconstruct FIFO positions and compute explainable scores. Scanning is idempotent per wallet; cached fresh analytics are reused unless you force a refresh."
        right={<DataSourceBadge mode={dataSource.mode} />}
      />

      <Card title="Scan a wallet" subtitle="Base58 Solana address (32-byte public key). Programs, system accounts and funding entities are detected and reported as entities rather than fabricated wallets.">
        <ScanForm />
      </Card>

      {dataSource.mode !== "live" && (
        <Notice tone="warning" title="Synthetic fixture dataset">
          {status.disclaimer} Unknown addresses are not fabricated: they return an explicit <span className="num">partial</span> / not-indexed result with zero events unless the address belongs to the synthetic fixture.
        </Notice>
      )}

      <div className="grid gap-2.5 grid-cols-2 lg:grid-cols-5">
        <Stat label="Indexed wallets" value={wallets.length} sub="with analytics & scores" />
        <Stat label="Canonical events" value={Number(eventCount[0]?.c ?? 0)} sub="classified on-chain events" />
        <Stat label="Average coverage" value={`${avgCoverage.toFixed(1)}%`} sub="weighted signature + price + classification" />
        <Stat label="Anonymous scans" value={totalScans} sub="aggregate counts, never linked to you" />
        <Stat label="Non-wallet entities" value={pool.length} sub="funders, programs & system accounts" />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_300px]">
        <Card
          title="Indexed wallets"
          subtitle={
            <>
              {filtered.length} of {wallets.length} wallet(s) shown. Scores shown use the default <span className="num">standard</span> execution profile.
            </>
          }
          padded={false}
          right={
            <form method="get" action="/wallets" className="flex items-center gap-1.5">
              <div className="flex items-center gap-1.5 rounded border border-line bg-bg px-2 h-[30px]">
                <Search size={12} className="text-faint" />
                <input
                  type="search"
                  name="q"
                  defaultValue={param(sp, "q") ?? ""}
                  placeholder="Filter by label, address, type…"
                  className="!border-0 !bg-transparent !p-0 !min-h-0 w-[180px] !text-[12px] !outline-none"
                  aria-label="Filter wallets"
                />
              </div>
              <button type="submit" className="rounded border border-line bg-elevated px-2 h-[30px] text-[11.5px] text-muted hover:text-ink cursor-pointer">
                Filter
              </button>
            </form>
          }
        >
          <div className="px-4 pb-3">
            {filtered.length === 0 ? (
              <EmptyState title={wallets.length === 0 ? "No wallets indexed yet" : "No wallets match this filter"}>
                {wallets.length === 0 ? "Use the scan form above to index a wallet." : "Clear the filter to see all indexed wallets."}
              </EmptyState>
            ) : (
              <DataTable
                rows={filtered}
                rowKey={(w) => w.wallet}
                columns={[
                  {
                    key: "wallet",
                    header: "Wallet",
                    render: (w) => (
                      <div className="min-w-0">
                        <Link href={`/wallets/${w.wallet}`} className="text-ink hover:text-info font-medium">
                          {w.label}
                        </Link>
                        <div className="num text-[10px] text-faint">
                          {shortAddress(w.wallet, 6)} · {w.entityType.replace(/_/g, " ")}
                        </div>
                      </div>
                    ),
                  },
                  { key: "arch", header: "Archetype", render: (w) => <Badge tone="neutral">{w.analytics.behavior.archetype.replace(/_/g, " ")}</Badge> },
                  { key: "copy", header: "Copy Trading", render: (w) => <ScoreBar score={w.copyScore} /> },
                  { key: "skill", header: "Trading Skill", render: (w) => <ScorePill score={Number((w.scoreRow.scores as Record<string, number>).tradingSkill ?? 0)} /> },
                  {
                    key: "pnl",
                    header: "Net realized",
                    align: "right",
                    render: (w) => {
                      const v = BigInt(w.analytics.metrics.realizedPnlMicro);
                      return <span className={`num ${v > 0n ? "text-positive" : v < 0n ? "text-negative" : ""}`}>{formatUsdMicro(v, { sign: true, compact: true })}</span>;
                    },
                  },
                  { key: "wr", header: "Win rate", align: "right", render: (w) => <span className="num text-muted">{formatRate(w.analytics.metrics.winRate)}</span> },
                  { key: "trades", header: "Closed", align: "right", render: (w) => <span className="num text-muted">{w.analytics.metrics.closedTrades}</span> },
                  { key: "cov", header: "Coverage", render: (w) => <CoverageBadge pct={w.analytics.coverage?.coveragePct} /> },
                  { key: "active", header: "Last active", render: (w) => <span className="num text-[11px] text-faint">{formatRelativeTime(w.analytics.coverage?.lastIndexedTs ?? null, now)}</span> },
                  {
                    key: "track",
                    header: "",
                    align: "right",
                    render: (w) => <TrackButton kind="wallet" id={w.wallet} label={w.label} source="explorer" initialTracked={tracked.has(w.wallet)} compact />,
                  },
                ]}
              />
            )}
          </div>
        </Card>

        <div className="space-y-4">
          <Card title="Most scanned (anonymous)" subtitle="Shared scan index: counts show demand for a wallet, not its quality.">
            {popular.length === 0 ? (
              <p className="text-[12px] text-muted">No scans yet.</p>
            ) : (
              <ul className="space-y-2">
                {popular.map((w, i) => (
                  <li key={w.wallet} className="flex items-center gap-2 text-[12px]">
                    <span className="num text-faint text-[10.5px] w-3">{i + 1}</span>
                    <Link href={`/wallets/${w.wallet}`} className="text-ink hover:text-info truncate flex-1">{w.label}</Link>
                    <span className="num text-[11px] text-muted">{scanByWallet.get(w.wallet) ?? 0} scans</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Non-wallet entities" subtitle="Programs, system accounts and funding sources resolved during entity detection.">
            {pool.length === 0 ? (
              <p className="text-[12px] text-muted">None indexed.</p>
            ) : (
              <ul className="space-y-1.5">
                {pool.map((p) => (
                  <li key={p.wallet} className="text-[12px] flex items-center justify-between gap-2">
                    <span className="text-ink truncate">{p.label ?? shortAddress(p.wallet, 6)}</span>
                    <Badge tone="neutral">{p.entityType.replace(/_/g, " ")}</Badge>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-[10.5px] text-faint mt-2 leading-relaxed">
              Known programs (e.g. the System Program) are reported as entities. A wallet is never assigned trading metrics just because it was scanned.
            </p>
          </Card>
        </div>
      </div>
    </div>
  );
}
