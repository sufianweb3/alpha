import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { ArrowLeft, CircleAlert } from "lucide-react";
import { schema } from "@/lib/db";
import { getPageSession, param, type SearchParams } from "@/lib/services/page-session";
import { isValidSolanaAddress, resolveNonWalletEntity } from "@/lib/solana/address";
import {
  getWalletOverview,
  getWalletMetrics,
  getWalletPositions,
  getWalletEvents,
  getWalletGraphData,
  WalletError,
} from "@/lib/services/wallets";
import { listCalls } from "@/lib/services/calls";
import {
  formatDateTime,
  formatRelativeTime,
  shortAddress,
} from "@/lib/services/format";
import {
  Badge,
  Card,
  CoverageBadge,
  FreshnessBadge,
  InlineLink,
  Notice,
  PageHeader,
  Tabs,
} from "@/components/ui";
import { BubbleMap } from "@/components/bubble-map";
import { CopyButton } from "@/components/copy-button";
import { DataSourceBadge } from "@/components/domain-badges";
import { RescanButton, ScanForm } from "@/components/scan-form";
import { TrackButton } from "@/components/track-button";
import {
  OverviewTab,
  PerformanceTab,
  PositionsTab,
  TokensTab,
  RelationshipsTab,
  ActivityTab,
  WalletCallsTab,
} from "@/components/wallet-tabs";

export const dynamic = "force-dynamic";

const TABS = [
  { key: "overview", label: "Overview" },
  { key: "performance", label: "Performance" },
  { key: "positions", label: "Positions & Trades" },
  { key: "tokens", label: "Tokens" },
  { key: "bubble", label: "Bubble Map" },
  { key: "relationships", label: "Relationships" },
  { key: "activity", label: "Activity" },
  { key: "calls", label: "Calls" },
] as const;

type TabKey = (typeof TABS)[number]["key"];

function normalizeTab(raw: string | undefined): TabKey {
  return (TABS.find((t) => t.key === raw)?.key ?? "overview") as TabKey;
}

export default async function WalletDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ address: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { address } = await params;
  const sp = await searchParams;
  const { db, userId } = await getPageSession();

  // 1) Address validation — invalid addresses never enter wallet state.
  if (!isValidSolanaAddress(address)) {
    return (
      <div className="space-y-4 max-w-3xl">
        <PageHeader eyebrow="Wallet Explorer" title="Invalid Solana wallet address" />
        <Notice tone="negative" title="Address validation failed">
          <span className="num break-all">{address}</span> is not a valid base58-encoded 32-byte Solana public key. No wallet record or partial state was created. Check for
          typos, truncation or an address from another chain, then try again.
        </Notice>
        <Card title="Scan a different address">
          <ScanForm />
        </Card>
        <Link href="/wallets" className="inline-flex items-center gap-1.5 text-[12px] text-info hover:underline"><ArrowLeft size={12} /> Back to Wallet Explorer</Link>
      </div>
    );
  }

  // 2) Indexed wallet with computed analytics?
  const walletRows = await db.select().from(schema.solanaWallets).where(eq(schema.solanaWallets.address, address)).limit(1);
  const walletRow = walletRows[0];
  const analyticsRows = await db
    .select({ id: schema.walletAnalyticsSnapshots.id })
    .from(schema.walletAnalyticsSnapshots)
    .where(eq(schema.walletAnalyticsSnapshots.wallet, address))
    .limit(1);
  const indexed = Boolean(walletRow && analyticsRows.length > 0);

  if (!indexed) {
    const entity = resolveNonWalletEntity(address);
    return (
      <div className="space-y-4 max-w-3xl">
        <PageHeader
          eyebrow="Wallet Explorer"
          title={entity ? `Known non-wallet entity: ${entity.name}` : "Wallet not indexed yet"}
          subtitle={
            entity
              ? "This address resolves to a known program, system account or entity rather than a trading wallet. Scanning reports it as an entity and computes no fabricated trading metrics."
              : "This wallet has no analytics snapshot yet. The scan pipeline below validates the address, resolves entities, checks coverage, backfills history, reconstructs FIFO positions and computes scores."
          }
        />
        {entity && (
          <Notice tone="warning" title="Entity detected before scanning">
            <span className="text-ink font-medium">{entity.name}</span> ({entity.kind}) — no trading analytics are fabricated for programs or system entities.
          </Notice>
        )}
        <Card title="Scan pipeline (runs automatically)" subtitle="States: validating → entity resolution → coverage → analytics → backfill → positions → scores → calls → ready.">
          <ScanForm initialAddress={address} autoStart />
        </Card>
        <Link href="/wallets" className="inline-flex items-center gap-1.5 text-[12px] text-info hover:underline"><ArrowLeft size={12} /> Back to Wallet Explorer</Link>
      </div>
    );
  }

  const tab = normalizeTab(param(sp, "tab"));

  let overview: Awaited<ReturnType<typeof getWalletOverview>>;
  try {
    overview = await getWalletOverview(db, address, userId);
  } catch (e) {
    if (e instanceof WalletError && e.status === 404) notFound();
    throw e;
  }

  const tabLinks = TABS.map((t) => ({
    href: `/wallets/${address}?tab=${t.key}`,
    label: t.label,
    active: t.key === tab,
  }));

  const depthParam = param(sp, "depth");
  const graphDepth: 1 | 2 = depthParam === "2" ? 2 : 1;

  let content: ReactNode = null;
  if (tab === "overview") {
    const metrics = await getWalletMetrics(db, address);
    content = <OverviewTab overview={overview} metrics={metrics} />;
  } else if (tab === "performance") {
    const metrics = await getWalletMetrics(db, address, { includeHistory: true });
    content = <PerformanceTab metrics={metrics} overview={overview} />;
  } else if (tab === "positions") {
    const statusRaw = param(sp, "status");
    const outcomeRaw = param(sp, "outcome");
    const sortRaw = param(sp, "sort");
    const token = param(sp, "token") || undefined;
    const cursor = param(sp, "cursor") || undefined;
    const status = statusRaw === "open" || statusRaw === "closed" ? statusRaw : "all";
    const outcome = outcomeRaw === "winning" || outcomeRaw === "losing" ? outcomeRaw : "all";
    const sort =
      sortRaw === "realized_desc" || sortRaw === "first_entry_desc" || sortRaw === "cost_desc"
        ? sortRaw
        : "last_activity_desc";
    const result = await getWalletPositions(db, address, { status, outcome, sort, token, cursor, limit: 50 });
    const isFiltered = Boolean(status !== "all" || outcome !== "all" || sort !== "last_activity_desc" || token);
    content = <PositionsTab address={address} result={result} status={status} outcome={outcome} sort={sort} isFiltered={isFiltered} />;
  } else if (tab === "tokens") {
    const positions = await getWalletPositions(db, address, { limit: 200 });
    content = <TokensTab overview={overview} positions={positions} />;
  } else if (tab === "bubble") {
    const graph = await getWalletGraphData(db, address, graphDepth);
    content = (
      <div className="space-y-3">
        <Notice tone="info" title="Relationship bubble map">
          Edges encode SOL funding, token transfers, shared funders, common destinations, same-launch participation, synchronized activity and cluster membership. Direct on-chain edges are
          drawn solid; inferred edges are dashed with confidence and alternative explanations in the evidence panel. Use the toolbar to filter, expand nodes, collapse clusters and export
          CSV/JSON.
        </Notice>
        <div className="flex items-center gap-2 text-[11.5px] text-muted">
          <span className="label">Depth</span>
          <Link href={`/wallets/${address}?tab=bubble&depth=1`} className={`rounded border px-2 py-0.5 ${graphDepth === 1 ? "border-info/40 bg-info/10 text-info" : "border-line bg-surface text-muted hover:text-ink"}`}>1-hop</Link>
          <Link href={`/wallets/${address}?tab=bubble&depth=2`} className={`rounded border px-2 py-0.5 ${graphDepth === 2 ? "border-info/40 bg-info/10 text-info" : "border-line bg-surface text-muted hover:text-ink"}`}>2-hop</Link>
          <span className="text-faint">· {graph.nodes.length} nodes · {graph.edges.length} edges · {graph.clusters.length} cluster(s)</span>
        </div>
        <BubbleMap
          focal={address}
          focalLabel={overview.wallet.label ?? shortAddress(address, 6)}
          initial={{ nodes: graph.nodes, edges: graph.edges, clusters: graph.clusters }}
          initialDepth={graphDepth}
        />
        <details className="border border-line bg-surface rounded-lg px-4 py-3 text-[11.5px] text-muted">
          <summary className="cursor-pointer text-ink font-medium">Graph notes & limitations</summary>
          <ul className="mt-2 space-y-1 list-disc pl-4">
            {graph.notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </details>
      </div>
    );
  } else if (tab === "relationships") {
    const graph = await getWalletGraphData(db, address, 2);
    content = <RelationshipsTab overview={overview} graph={graph} />;
  } else if (tab === "activity") {
    const groupRaw = param(sp, "group");
    const group = ["all", "trade", "transfer", "liquidity", "other"].includes(groupRaw ?? "") ? (groupRaw as "all" | "trade" | "transfer" | "liquidity" | "other") : "all";
    const cursor = param(sp, "cursor") || undefined;
    const result = await getWalletEvents(db, address, { group, cursor, limit: 50 });
    content = <ActivityTab address={address} result={result} group={group} />;
  } else if (tab === "calls") {
    const all = await listCalls(db, { limit: 100 });
    const involving = all.items.filter((c) => c.triggerWallets.some((t) => t.wallet === address));
    content = <WalletCallsTab address={address} items={involving} total={involving.length} />;
  }

  const tracked = Boolean(overview.tracked && overview.tracked.state !== "removed");
  const scoreCopy = overview.scores.find((s) => s.name === "copyTrading")?.score ?? null;

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 label mb-1">
            <Link href="/wallets" className="inline-flex items-center gap-1 hover:text-ink"><ArrowLeft size={11} /> Wallet Explorer</Link>
            <span>/</span>
            <span>{overview.wallet.entityType.replace(/_/g, " ")}</span>
          </div>
          <h1 className="text-[22px] font-semibold tracking-tight leading-tight text-ink flex flex-wrap items-center gap-2">
            {overview.wallet.label ?? shortAddress(address, 6)}
            <Badge tone="neutral">{overview.wallet.entityType.replace(/_/g, " ")}</Badge>
            {overview.cluster && <Badge tone="info">cluster: {overview.cluster.label}</Badge>}
            {overview.wallet.dataSource === "synthetic" && <Badge tone="warning">synthetic</Badge>}
          </h1>
          <div className="flex flex-wrap items-center gap-2 mt-1.5">
            <span className="num text-[11.5px] text-muted break-all">{address}</span>
            <CopyButton text={address} label="Copy address" />
          </div>
          {overview.wallet.description && <p className="text-[12px] text-muted mt-1.5 max-w-3xl leading-relaxed">{overview.wallet.description}</p>}
          <div className="flex flex-wrap items-center gap-2 mt-2.5">
            <FreshnessBadge freshness={overview.freshness} />
            <CoverageBadge pct={overview.coverage?.coveragePct} />
            {overview.coverage && (
              <Badge tone={overview.coverage.pnlCompleteness === "complete" ? "positive" : overview.coverage.pnlCompleteness === "partial" ? "warning" : "negative"}>
                PnL completeness: {overview.coverage.pnlCompleteness}
              </Badge>
            )}
            {scoreCopy !== null && <Badge tone="info">Copy Trading {Math.round(scoreCopy)}</Badge>}
            <span className="num text-[10.5px] text-faint">
              indexed {formatDateTime(overview.wallet.firstObservedTs)} → last active {formatRelativeTime(overview.wallet.lastObservedTs)} · scans {overview.scan.popularity.totalScans}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <TrackButton kind="wallet" id={address} label={overview.wallet.label} source="explorer" initialTracked={tracked} />
          <RescanButton address={address} />
        </div>
      </div>

      {overview.tracked && (
        <div className="rounded-md border border-info/25 bg-info/5 px-3.5 py-2 text-[11.5px] text-muted leading-relaxed">
          <span className="text-info font-semibold">Tracked since {overview.tracked.startedAt}</span> ({overview.tracked.source}, state {overview.tracked.state}). {overview.tracked.trackingNote}
        </div>
      )}

      {overview.dataSource !== "live" && (
        <div className="rounded-md border border-warning/25 bg-warning/5 px-3.5 py-2 text-[11.5px] text-muted flex flex-wrap items-center gap-2">
          <CircleAlert size={12} className="text-warning shrink-0" />
          <span>{overview.dataSourceLabel}</span>
          <DataSourceBadge mode={overview.dataSource} />
          <span className="text-faint">All metrics on this page are synthetic fixture results, not live on-chain performance.</span>
        </div>
      )}

      <Tabs tabs={tabLinks} />

      {content}

      <div className="text-[10.5px] text-faint flex flex-wrap items-center justify-between gap-2 pt-1">
        <span>
          Wallet analysis version <span className="num">{overview.analyticsVersion ?? "—"}</span> · formula <span className="num">{overview.formulaVersion ?? "—"}</span> · access via API{" "}
          <span className="num">/api/wallets/{shortAddress(address, 5)}</span>
        </span>
        <InlineLink href="/settings">Scoring methodology & data sources</InlineLink>
      </div>
    </div>
  );
}
