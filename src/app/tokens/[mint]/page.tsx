import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getPageSession } from "@/lib/services/page-session";
import { getTokenDetail } from "@/lib/services/tokens";
import { getWatchlist } from "@/lib/services/watchlist";
import {
  formatCompactDuration,
  formatCompactNumber,
  formatDateTime,
  formatPct,
  formatRelativeTime,
  formatTokenAmount,
  formatUsdMicro,
  shortAddress,
} from "@/lib/services/format";
import {
  Badge,
  Card,
  DataTable,
  EmptyState,
  InlineLink,
  KV,
  Methodology,
  Notice,
  PageHeader,
  ScorePill,
  Stat,
} from "@/components/ui";
import { DataSourceBadge, RiskFlagList } from "@/components/domain-badges";
import { CopyButton } from "@/components/copy-button";
import { TrackButton } from "@/components/track-button";

export const dynamic = "force-dynamic";

function numOrNull(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

export default async function TokenDetailPage({ params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  const { db, userId } = await getPageSession();
  const [detail, watch] = await Promise.all([
    getTokenDetail(db, mint),
    userId ? getWatchlist(db, userId) : Promise.resolve(null),
  ]);
  if (!detail) notFound();

  const { token, row } = detail;
  const tracked = (watch?.tokens ?? []).some((t) => t.mint === mint);
  const now = detail.computedAt;
  const price = numOrNull(row?.priceUsd);
  const liq = numOrNull(row?.liquidityUsd);
  const mcap = numOrNull(row?.marketCapUsd);
  const fdv = numOrNull(row?.fdvUsd);
  const netBuy = row ? BigInt(row.netBuyUsdMicro || "0") : 0n;

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 label mb-1">
            <Link href="/insider-coins" className="inline-flex items-center gap-1 hover:text-ink"><ArrowLeft size={11} /> Insider Coins</Link>
            <span>·</span>
            <Link href="/top-coins" className="hover:text-ink">Top Coins</Link>
          </div>
          <h1 className="text-[22px] font-semibold tracking-tight text-ink flex flex-wrap items-center gap-2">
            ${token.symbol}
            <span className="text-[13px] font-normal text-muted">{token.name}</span>
            {token.dex && <Badge tone="neutral">{token.dex}</Badge>}
            <DataSourceBadge mode={row?.dataSource ?? detail.dataSource} />
          </h1>
          <div className="flex flex-wrap items-center gap-2 mt-1.5">
            <span className="num text-[11px] text-muted break-all">{token.mint}</span>
            <CopyButton text={token.mint} label="Copy mint" />
          </div>
          <div className="flex flex-wrap items-center gap-1.5 mt-2">
            {token.rugTime !== null && <Badge tone="negative">rug observed {formatDateTime(token.rugTime)}</Badge>}
            {row ? <RiskFlagList flags={row.riskFlags} max={8} /> : <Badge tone="neutral">no discovery classification</Badge>}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <TrackButton kind="token" id={mint} label={token.symbol} source="token_detail" initialTracked={tracked} />
        </div>
      </div>

      <Notice tone="warning" title="Token participation is not a safety or price signal">
        Being held or bought by strong traders or early-launch candidates does not imply the token is safe, legitimate or likely to appreciate. Observed risk flags, liquidity, supply
        concentration and participant independence are listed below. Nothing on this page is financial advice.
      </Notice>

      <div className="grid gap-2.5 grid-cols-2 lg:grid-cols-6">
        <Stat label="Price" value={price !== null ? (price >= 1 ? `$${price.toLocaleString("en-US", { maximumFractionDigits: 4 })}` : `$${price.toPrecision(4)}`) : "—"} sub={row?.freshnessTs ? `snapshot ${formatRelativeTime(row.freshnessTs, now)}` : "latest observed pool price"} />
        <Stat label="Liquidity" value={liq !== null ? formatCompactNumber(liq) : "—"} sub={row?.liquidityChangePct24h !== null && row?.liquidityChangePct24h !== undefined ? `24h ${formatPct(row.liquidityChangePct24h, { sign: true })}` : "24h change n/a"} tone={row?.liquidityChangePct24h !== null && row?.liquidityChangePct24h !== undefined && row.liquidityChangePct24h < -30 ? "negative" : "neutral"} />
        <Stat label="Market cap" value={mcap !== null ? formatCompactNumber(mcap) : "—"} sub={mcap !== null ? "observed" : "not reliably observed"} />
        <Stat label="FDV" value={fdv !== null ? formatCompactNumber(fdv) : "—"} sub={fdv !== null ? "observed" : "not reliably observed"} />
        <Stat label="Net qualifying flow" value={row ? formatUsdMicro(netBuy, { sign: true, compact: true }) : "—"} tone={!row ? "neutral" : netBuy > 0n ? "positive" : netBuy < 0n ? "negative" : "neutral"} sub={row ? `${row.buyCount} buy(s) / ${row.sellCount} sell(s)` : "no qualifying participants"} />
        <Stat label="Price since first tracked buy" value={formatPct(row?.priceChangeSinceFirstBuyPct, { sign: true })} tone={(row?.priceChangeSinceFirstBuyPct ?? 0) > 0 ? "positive" : (row?.priceChangeSinceFirstBuyPct ?? 0) < 0 ? "negative" : "neutral"} sub="historical, not a forecast" />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card title="Token facts" subtitle="Identity, launch timeline and risk notes recorded in the registry.">
          <div className="grid grid-cols-2 gap-x-4">
            <KV k="Symbol / name" v={<span className="text-ink">${token.symbol} · {token.name}</span>} />
            <KV k="Decimals" v={<span className="num">{token.decimals}</span>} />
            <KV k="Launch time" v={<span className="num text-[11.5px]">{token.launchTime ? formatDateTime(token.launchTime) : "—"}</span>} />
            <KV k="Pool ready" v={<span className="num text-[11.5px]">{token.poolReadyTime ? formatDateTime(token.poolReadyTime) : "—"}</span>} />
            <KV k="Rug observed" v={token.rugTime ? <Badge tone="negative">{formatDateTime(token.rugTime)}</Badge> : <Badge tone="neutral">no rug observed in indexed history</Badge>} />
            <KV k="Primary DEX" v={<span>{token.dex ?? "—"}</span>} />
            <KV k="Pool" v={<span className="num text-[11px] break-all">{row?.pool ?? "—"}</span>} />
            <KV k="Deployer" v={token.deployer ? <Link href={`/wallets/${token.deployer}`} className="num text-[11px] text-info hover:underline">{shortAddress(token.deployer, 7)}</Link> : <span className="text-faint">—</span>} />
            <KV k="Token age at snapshot" v={<span className="num">{row?.tokenAgeSeconds !== null && row?.tokenAgeSeconds !== undefined ? formatCompactDuration(row.tokenAgeSeconds) : "—"}</span>} />
            <KV k="Registry source" v={<span className="num text-[11px]">{token.source}</span>} />
          </div>
          {token.riskNotes.length > 0 && (
            <div className="mt-3 rounded-md border border-warning/30 bg-warning/5 px-3 py-2">
              <div className="label text-warning mb-1">Risk notes</div>
              <ul className="space-y-1 text-[11.5px] text-muted list-disc pl-4 leading-snug">
                {token.riskNotes.map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            </div>
          )}
        </Card>

        <Card title="Participation & independence" subtitle="Raw wallet count versus independent cluster count; same-cluster activity is one participant, not confirmation.">
          {!row ? (
            <EmptyState title="No discovery classification for this token yet">
              The token exists in the registry but no qualifying buyer/seller or early-launch cluster has been observed with sufficient data. It may still appear in raw call history.
            </EmptyState>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <Stat label="Raw wallets" value={row.rawWalletCount} sub="qualifying wallets" />
                <Stat label="Candidate wallets" value={row.candidateWalletCount} sub="shown in list" />
                <Stat label="Independent clusters" value={row.independentClusterCount} sub="clusters + unclustered wallets" tone={row.sameClusterOnly ? "warning" : "neutral"} />
                <Stat label="Net buy" value={formatUsdMicro(netBuy, { sign: true, compact: true })} tone={netBuy > 0n ? "positive" : netBuy < 0n ? "negative" : "neutral"} sub="all qualifying participants" />
              </div>
              {row.sameClusterOnly && (
                <div className="mt-3 rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-[11.5px] text-warning">
                  All qualifying wallets belong to the same cluster. Treat participation as one entity, not {row.rawWalletCount} independent buyers.
                </div>
              )}
              <div className="grid grid-cols-2 gap-x-4 mt-3">
                <KV k="Earliest tracked entry" v={<span className="num text-[11.5px]">{row.earliestEntryTs ? formatDateTime(row.earliestEntryTs) : "—"}</span>} />
                <KV k="Latest tracked entry" v={<span className="num text-[11.5px]">{row.latestEntryTs ? formatDateTime(row.latestEntryTs) : "—"}</span>} />
                <KV k="Buy / sell events" v={<span className="num">{row.buyCount} / {row.sellCount}</span>} />
                <KV k="Valuation fields" v={<span className="text-[11px]">{mcap !== null || fdv !== null ? "observed values shown above" : "left blank — not reliable observed values"}</span>} />
              </div>
              {row.evidenceSummary.length > 0 && (
                <div className="mt-3">
                  <div className="label mb-1.5">Evidence summary</div>
                  <ul className="space-y-1 text-[11.5px] text-muted leading-snug list-disc pl-4">
                    {row.evidenceSummary.map((e, i) => (
                      <li key={i}>{e}</li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </Card>
      </div>

      <Card title={`Tracked participants (${row?.participants.length ?? 0})`} subtitle="Wallets with qualifying participation, their observed side (accumulating / distributing / mixed), tier, cluster membership and net USD flow." padded={false}>
        <div className="px-4 pb-3">
          {!row || row.participants.length === 0 ? (
            <EmptyState title="No qualifying participants recorded" />
          ) : (
            <DataTable
              rows={row.participants}
              rowKey={(p) => `${p.wallet}:${p.firstTs}`}
              columns={[
                {
                  key: "wallet",
                  header: "Wallet",
                  render: (p) => (
                    <div>
                      <Link href={`/wallets/${p.wallet}`} className="text-ink hover:text-info font-medium">{p.label}</Link>
                      <div className="num text-[10px] text-faint">{shortAddress(p.wallet, 5)}</div>
                    </div>
                  ),
                },
                { key: "role", header: "Role", render: (p) => <Badge tone={p.role === "insider_candidate" ? "warning" : p.role === "buyer" ? "positive" : "negative"}>{p.role.replace(/_/g, " ")}</Badge> },
                { key: "side", header: "Observed side", render: (p) => <Badge tone={p.side === "accumulating" ? "positive" : p.side === "distributing" ? "negative" : "neutral"}>{p.side}</Badge> },
                { key: "tier", header: "Tier", render: (p) => <span className="text-[11px] text-muted">{p.tier.replace(/_/g, " ")}</span> },
                { key: "score", header: "Score", align: "right", render: (p) => <ScorePill score={p.score} /> },
                { key: "buys", header: "Buys / sells", align: "right", render: (p) => <span className="num text-muted">{p.buyCount} / {p.sellCount}</span> },
                { key: "net", header: "Net USD", align: "right", render: (p) => { const v = BigInt(p.netUsdMicro || "0"); return <span className={`num ${v > 0n ? "text-positive" : v < 0n ? "text-negative" : ""}`}>{formatUsdMicro(v, { sign: true, compact: true })}</span>; } },
                { key: "qty", header: "Net qty (raw)", align: "right", render: (p) => <span className="num text-[10.5px] text-faint">{p.netQtyRaw}</span> },
                { key: "window", header: "First → last", render: (p) => <span className="num text-[10.5px] text-faint">{formatDateTime(p.firstTs)} → {formatDateTime(p.lastTs)}</span> },
                { key: "cluster", header: "Cluster", render: (p) => (p.clusterId ? <Badge tone="info">{p.clusterId.replace(/^cluster_/, "").slice(0, 10)}</Badge> : <span className="text-faint text-[11px]">none</span>) },
              ]}
            />
          )}
        </div>
      </Card>

      <Card title={`Current & historical holders in indexed wallets (${detail.holders.length})`} subtitle="Reconstructed FIFO inventory across all indexed wallets holding or having held this token." padded={false}>
        <div className="px-4 pb-3">
          {detail.holders.length === 0 ? (
            <EmptyState title="No indexed wallet has a reconstructed position in this token" />
          ) : (
            <DataTable
              rows={detail.holders}
              rowKey={(h) => h.wallet}
              columns={[
                {
                  key: "wallet",
                  header: "Wallet",
                  render: (h) => (
                    <div>
                      <Link href={`/wallets/${h.wallet}?tab=tokens`} className="text-ink hover:text-info font-medium">{h.label}</Link>
                      <div className="num text-[10px] text-faint">{shortAddress(h.wallet, 5)}</div>
                    </div>
                  ),
                },
                { key: "status", header: "Position", render: (h) => <Badge tone={h.status === "open" ? "info" : "neutral"}>{h.status}</Badge> },
                { key: "qty", header: "Open qty", align: "right", render: (h) => <span className="num">{BigInt(h.openQtyRaw) === 0n ? "0" : formatTokenAmount(h.openQtyRaw, token.decimals)}</span> },
                { key: "cost", header: "Open cost basis", align: "right", render: (h) => <span className="num">{formatUsdMicro(h.costBasisOpenMicro, { compact: true })}</span> },
                { key: "realized", header: "Realized PnL", align: "right", render: (h) => { const v = BigInt(h.realizedPnlMicro); return <span className={`num ${v > 0n ? "text-positive" : v < 0n ? "text-negative" : ""}`}>{formatUsdMicro(v, { sign: true, compact: true })}</span>; } },
                { key: "unreal", header: "Unrealized PnL", align: "right", render: (h) => (h.unrealizedPnlMicro === null ? <span className="num text-warning text-[11px]">unpriced</span> : (() => { const v = BigInt(h.unrealizedPnlMicro); return <span className={`num ${v > 0n ? "text-positive" : v < 0n ? "text-negative" : ""}`}>{formatUsdMicro(v, { sign: true, compact: true })}</span>; })()) },
                { key: "flags", header: "Flags", render: (h) => <RiskFlagList flags={h.flags} max={2} /> },
              ]}
            />
          )}
        </div>
      </Card>

      <Methodology
        title="Token detail notes & limitations"
        items={[
          "Token facts come from the indexed registry; prices, liquidity and valuation snapshots are the latest observed values and carry the snapshot timestamp shown.",
          "Holders are derived from FIFO-reconstructed positions of indexed wallets only — not the full on-chain holder distribution. Absence of a holder here does not mean they do not hold the token.",
          "Risk flags are observations from indexed events (liquidity, deployer, price). Their absence does not imply safety.",
          "Participant flow is aggregated from qualifying wallets only and may not represent overall market activity.",
        ]}
        notes={[
          "Discovery list classification is recomputed on request from stored events and latest analytics snapshots; synthetic data is clearly labelled.",
          "Use the Wallet Explorer on any holder to inspect their evidence, coverage and copyability.",
        ]}
      />

      <div className="text-[10.5px] text-faint">
        Computed {formatDateTime(detail.computedAt)} · snapshot {formatRelativeTime(detail.computedAt, now)} · <InlineLink href={`/api/tokens/${mint}`}>Open JSON API</InlineLink>
      </div>
    </div>
  );
}
