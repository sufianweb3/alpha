import Link from "next/link";
import type { ReactNode } from "react";
import type { SearchParams } from "@/lib/services/page-session";
import { getPageSession, param } from "@/lib/services/page-session";
import { listCalls, getCallPerformance, type CallListRow, type CallPerformanceBucket } from "@/lib/services/calls";
import { CALL_TYPES, CALL_TYPE_LABELS, type CallType } from "@/lib/domain/types";
import { formatDateTime, formatPct, formatRate, formatUsdMicro, shortAddress } from "@/lib/services/format";
import {
  Badge,
  Card,
  DataTable,
  EmptyState,
  InlineLink,
  Methodology,
  Notice,
  PageHeader,
  Stat,
} from "@/components/ui";
import { CallStatusBadge, CallTypeBadge, ConfidenceBadge, DataSourceBadge, RiskFlagList } from "@/components/domain-badges";

export const dynamic = "force-dynamic";

const STATUSES = ["active", "closed", "missed", "rejected", "failed", "invalidated", "expired"] as const;
const CONFIDENCES = ["high", "medium", "low"] as const;
const TRIGGERS: Array<{ value: string; label: string }> = [
  { value: "tracked_trader_entry", label: "Tracked trader entry" },
  { value: "independent_traders_entry", label: "Independent qualified traders entry" },
  { value: "insider_cluster_launch_activity", label: "Insider-candidate cluster launch activity" },
  { value: "insider_candidate_early_entry", label: "Insider-candidate early entry" },
  { value: "insider_candidate_distribution", label: "Insider-candidate distribution" },
  { value: "tracked_trader_exit", label: "Tracked trader exit / reduce" },
  { value: "liquidity_collapse", label: "Liquidity collapse / rug" },
];

function parseTs(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const t = Date.parse(raw.endsWith("Z") ? raw : `${raw}:00Z`);
  return Number.isFinite(t) ? Math.floor(t / 1000) : undefined;
}

function toInputValue(ts: number | undefined): string {
  if (ts === undefined) return "";
  return new Date(ts * 1000).toISOString().slice(0, 16);
}

function buildUrl(base: Record<string, string | undefined>, overrides: Record<string, string | undefined>): string {
  const merged = { ...base, ...overrides };
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(merged)) if (v !== undefined && v !== "") out.set(k, v);
  const s = out.toString();
  return s ? `/calls?${s}` : "/calls";
}

function Pnl({ micro }: { micro: string | null | undefined }) {
  if (!micro) return <span className="num text-faint">—</span>;
  const v = BigInt(micro);
  return <span className={`num ${v > 0n ? "text-positive" : v < 0n ? "text-negative" : "text-muted"}`}>{formatUsdMicro(v, { sign: true, compact: true })}</span>;
}

interface PerfRow {
  label: string;
  sub?: string;
  bucket: CallPerformanceBucket;
}

const EMPTY_BUCKET: CallPerformanceBucket = {
  calls: 0, closed: 0, wins: 0, losses: 0, winRate: null, avgRoiPct: null, medianRoiPct: null,
  totalPnlMicro: "0", avgPnlMicro: null, bestRoiPct: null, worstRoiPct: null,
  active: 0, missed: 0, rejected: 0, failed: 0, avgBenchmarkPct: null, beatBenchmarkCount: 0, benchmarkComparable: 0,
};

function perfCols(): Array<{ key: string; header: string; align?: "right"; render: (row: PerfRow) => ReactNode }> {
  return [
    {
      key: "bucket",
      header: "Bucket",
      render: (b) => (
        <div>
          <div className="text-ink font-medium">{b.label}</div>
          {b.sub && <div className="text-[10px] text-faint">{b.sub}</div>}
        </div>
      ),
    },
    { key: "calls", header: "Calls", align: "right", render: (b) => <span className="num">{b.bucket.calls}</span> },
    { key: "closed", header: "Closed", align: "right", render: (b) => <span className="num">{b.bucket.closed}</span> },
    { key: "wl", header: "W / L", align: "right", render: (b) => <span className="num"><span className="text-positive">{b.bucket.wins}</span> / <span className="text-negative">{b.bucket.losses}</span></span> },
    { key: "wr", header: "Win rate", align: "right", render: (b) => <span className="num">{formatRate(b.bucket.winRate)}</span> },
    { key: "avgRoi", header: "Avg ROI", align: "right", render: (b) => <span className={`num ${(b.bucket.avgRoiPct ?? 0) > 0 ? "text-positive" : (b.bucket.avgRoiPct ?? 0) < 0 ? "text-negative" : "text-muted"}`}>{formatPct(b.bucket.avgRoiPct, { sign: true })}</span> },
    { key: "medianRoi", header: "Median ROI", align: "right", render: (b) => <span className="num text-muted">{formatPct(b.bucket.medianRoiPct, { sign: true })}</span> },
    { key: "pnl", header: "Total sim PnL", align: "right", render: (b) => <Pnl micro={b.bucket.totalPnlMicro} /> },
    { key: "best", header: "Best / worst", align: "right", render: (b) => <span className="num text-[11px] text-muted">{formatPct(b.bucket.bestRoiPct, { sign: true })} / {formatPct(b.bucket.worstRoiPct, { sign: true })}</span> },
    { key: "active", header: "Active / missed / rejected / failed", align: "right", render: (b) => <span className="num text-muted">{b.bucket.active} / {b.bucket.missed} / {b.bucket.rejected} / {b.bucket.failed}</span> },
    { key: "bench", header: "Avg buy&hold · beat", align: "right", render: (b) => <span className="num text-[11px] text-muted">{formatPct(b.bucket.avgBenchmarkPct, { sign: true })} · {b.bucket.beatBenchmarkCount}/{b.bucket.benchmarkComparable}</span> },
  ];
}

export default async function CallsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const { db } = await getPageSession();

  const multi = (key: string): string[] => {
    const raw = sp[key];
    return (Array.isArray(raw) ? raw : raw ? [raw] : [])
      .flatMap((s) => s.split(","))
      .map((s) => s.trim())
      .filter(Boolean);
  };
  const typesRaw = multi("types").filter((s): s is CallType => (CALL_TYPES as readonly string[]).includes(s));
  const types = typesRaw.length > 0 ? [...new Set(typesRaw)] : undefined;
  const statusesRaw = multi("statuses").filter((s) => (STATUSES as readonly string[]).includes(s));
  const statuses = statusesRaw.length > 0 ? [...new Set(statusesRaw)] : undefined;
  const confidenceRaw = multi("confidence").filter((s) => (CONFIDENCES as readonly string[]).includes(s));
  const confidence = confidenceRaw.length > 0 ? [...new Set(confidenceRaw)] : undefined;
  const triggerType = param(sp, "triggerType") || undefined;
  const tokenMint = param(sp, "tokenMint")?.trim() || undefined;
  const fromTs = parseTs(param(sp, "from"));
  const toTs = parseTs(param(sp, "to"));
  const sort = param(sp, "sort") === "oldest" ? "oldest" : "newest";
  const cursor = param(sp, "cursor") || null;
  const pageSize = 25;
  const walletFilter = param(sp, "wallet")?.trim() || undefined;

  const [list, perf] = await Promise.all([
    listCalls(db, {
      types,
      statuses,
      confidence,
      triggerType,
      tokenMint,
      fromTs,
      toTs,
      sort,
      cursor: walletFilter ? null : cursor,
      limit: walletFilter ? 100 : pageSize,
    }),
    getCallPerformance(db, { fromTs, toTs }),
  ]);

  const baseParams: Record<string, string | undefined> = {
    types: types?.join(","),
    statuses: statuses?.join(","),
    confidence: confidence?.join(","),
    triggerType,
    tokenMint,
    from: param(sp, "from"),
    to: param(sp, "to"),
    sort: sort === "newest" ? undefined : sort,
    wallet: walletFilter,
  };

  const items: CallListRow[] = walletFilter
    ? list.items.filter((c) => c.triggerWallets.some((w) => w.wallet === walletFilter))
    : list.items;
  const totalShown = walletFilter ? items.length : list.total;
  const activeFilterCount = [types, statuses, confidence, triggerType, tokenMint, fromTs, toTs, walletFilter].filter(Boolean).length;

  const triggerOptions = [...new Map([...TRIGGERS, ...Object.values(perf.byTriggerType).map((b) => ({ value: b.triggerType, label: b.triggerType.replace(/_/g, " ") }))].map((t) => [t.value, t])).values()];

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Audit trail"
        title="Call History"
        subtitle="Every generated call is an immutable, timestamped record with rule version, trigger evidence and — for entry calls — a simulated paper outcome under explicit execution assumptions. Informational calls never open paper positions."
        right={<DataSourceBadge mode={perf.dataSource} />}
      />

      <Notice tone="neutral" title="How to read call outcomes">
        Outcomes are paper simulations evaluated on observed history after the call&apos;s first observable timestamp, including detection delay, fees, slippage, price impact, liquidity limits and
        exit rules. They are not live fills and not proof a follower would have achieved them. Missed, rejected and failed entries stay in history and are counted, never hidden.
      </Notice>

      {/* Performance summary */}
      <div className="grid gap-2.5 grid-cols-2 lg:grid-cols-6">
        <Stat label="Entry calls" value={perf.entryCalls.calls} sub="potential_entry + entry_eligible" />
        <Stat label="Informational calls" value={perf.informationalCalls.calls} sub="watch / avoid / exit / risk alerts" />
        <Stat label="Entry closed" value={perf.entryCalls.closed} sub={`${perf.entryCalls.wins}W / ${perf.entryCalls.losses}L · win rate ${formatRate(perf.entryCalls.winRate)}`} />
        <Stat label="Entry avg / median ROI" value={formatPct(perf.entryCalls.avgRoiPct, { sign: true })} sub={`median ${formatPct(perf.entryCalls.medianRoiPct, { sign: true })}`} tone={(perf.entryCalls.avgRoiPct ?? 0) > 0 ? "positive" : (perf.entryCalls.avgRoiPct ?? 0) < 0 ? "negative" : "neutral"} />
        <Stat label="Entry total sim PnL" value={<Pnl micro={perf.entryCalls.totalPnlMicro} />} sub={`avg ${formatUsdMicro(perf.entryCalls.avgPnlMicro, { sign: true, compact: true })} per closed`} />
        <Stat label="Active / not filled" value={`${perf.entryCalls.active} / ${perf.entryCalls.missed + perf.entryCalls.rejected + perf.entryCalls.failed}`} sub={`${perf.entryCalls.missed} missed · ${perf.entryCalls.rejected} rejected · ${perf.entryCalls.failed} failed`} />
      </div>

      <Card title="Performance by call type" subtitle="Filterable by the date window below. Entry call statistics exclude informational calls." padded={false}>
        <div className="px-4 pb-3">
          <DataTable
            compact
            rows={[
              { label: "All entry calls (potential_entry + entry_eligible)", sub: "eligible to open a paper position", bucket: perf.entryCalls },
              { label: "All informational calls", sub: "never open positions", bucket: perf.informationalCalls },
              ...CALL_TYPES.map((t) => ({ label: CALL_TYPE_LABELS[t], sub: t, bucket: perf.byType[t] ?? EMPTY_BUCKET })),
            ]}
            rowKey={(r) => r.label}
            columns={perfCols()}
          />
          {(types || tokenMint || triggerType || confidence || statuses) && (
            <div className="text-[10.5px] text-faint mt-2">
              The table above aggregates all calls in the current date window; the table below is filtered by the active filters (type, status, trigger, confidence, token, wallet).
            </div>
          )}
        </div>
      </Card>

      <Card title="Filter calls" subtitle="Cursor-paginated newest-first (or oldest-first). The performance cards respect the date window only.">
        <form method="get" action="/calls" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
          <fieldset className="flex flex-col gap-1 label sm:col-span-2">
            <legend>Call types (none = all)</legend>
            <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1">
              {CALL_TYPES.map((t) => (
                <label key={t} className="inline-flex items-center gap-1.5 text-[11.5px] text-muted normal-case tracking-normal">
                  <input type="checkbox" name="types" value={t} defaultChecked={types?.includes(t) ?? false} /> {CALL_TYPE_LABELS[t]}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="flex flex-col gap-1 label">
            <legend>Statuses</legend>
            <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1">
              {STATUSES.map((s) => (
                <label key={s} className="inline-flex items-center gap-1.5 text-[11.5px] text-muted normal-case tracking-normal">
                  <input type="checkbox" name="statuses" value={s} defaultChecked={statuses?.includes(s) ?? false} /> {s}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="flex flex-col gap-1 label">
            <legend>Confidence</legend>
            <div className="flex flex-col gap-1 mt-1">
              {CONFIDENCES.map((c) => (
                <label key={c} className="inline-flex items-center gap-1.5 text-[11.5px] text-muted normal-case tracking-normal">
                  <input type="checkbox" name="confidence" value={c} defaultChecked={confidence?.includes(c) ?? false} /> {c}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="flex flex-col gap-1 label">
            Trigger type
            <select name="triggerType" defaultValue={triggerType ?? ""}>
              <option value="">Any trigger</option>
              {triggerOptions.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 label">
            Token mint
            <input type="text" name="tokenMint" defaultValue={tokenMint ?? ""} placeholder="exact mint address" />
          </label>
          <label className="flex flex-col gap-1 label">
            Wallet involved (trigger wallet)
            <input type="text" name="wallet" defaultValue={walletFilter ?? ""} placeholder="wallet address" />
          </label>
          <label className="flex flex-col gap-1 label">
            Created from (UTC)
            <input type="datetime-local" name="from" defaultValue={toInputValue(fromTs)} />
          </label>
          <label className="flex flex-col gap-1 label">
            Created to (UTC)
            <input type="datetime-local" name="to" defaultValue={toInputValue(toTs)} />
          </label>
          <label className="flex flex-col gap-1 label">
            Sort
            <select name="sort" defaultValue={sort}>
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
            </select>
          </label>
          <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-4 xl:col-span-6">
            <button type="submit" className="rounded border border-info/40 bg-info/10 px-3 h-[32px] text-[12px] text-info font-semibold hover:bg-info/20 cursor-pointer">Apply filters</button>
            <Link href="/calls" className="rounded border border-line bg-elevated px-3 h-[32px] inline-flex items-center text-[12px] text-muted hover:text-ink">Reset</Link>
            <span className="text-[11px] text-faint ml-auto num">
              {totalShown} matching call(s){activeFilterCount > 0 ? ` · ${activeFilterCount} filter group(s) active` : ""}
            </span>
          </div>
        </form>
      </Card>

      <Card
        title={`Calls (${items.length} shown of ${totalShown})`}
        subtitle={
          walletFilter
            ? `Filtered in-page to calls triggered by ${shortAddress(walletFilter, 6)} from the latest ${list.items.length} calls scanned. Remove the wallet filter for full cursor pagination.`
            : "Newest first unless changed. Times are UTC. Open a call for full evidence, market snapshot and outcome."
        }
        padded={false}
        right={cursor ? <InlineLink href={buildUrl(baseParams, { cursor: undefined })} className="text-[11px]">Back to first page</InlineLink> : undefined}
      >
        <div className="px-4 pb-3">
          {items.length === 0 ? (
            <EmptyState title="No calls match these filters" action={<Link href="/calls" className="rounded border border-info/40 bg-info/10 px-2.5 py-1 text-[11.5px] text-info">Reset filters</Link>}>
              {activeFilterCount > 0 ? "Relax a filter or widen the date window." : "No calls have been generated yet. Calls appear as tracked-wallet entries, cluster accumulation and risk events are detected."}
            </EmptyState>
          ) : (
            <DataTable
              rows={items}
              rowKey={(c) => c.id}
              columns={[
                {
                  key: "time",
                  header: "Created / first observable",
                  render: (c) => (
                    <div>
                      <div className="num text-[11.5px] text-ink">{formatDateTime(c.createdAt, { seconds: true })}</div>
                      <div className="num text-[10px] text-faint">obs {formatDateTime(c.firstObservableAt, { seconds: true })}</div>
                    </div>
                  ),
                },
                {
                  key: "call",
                  header: "Call / token",
                  render: (c) => (
                    <div className="min-w-[150px] max-w-[260px] whitespace-normal">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <CallTypeBadge type={c.callType} label={c.callTypeLabel} />
                        <Link href={`/calls/${c.id}`} className="text-ink hover:text-info font-semibold">${c.tokenSymbol}</Link>
                        {c.dataSource === "synthetic" && <Badge tone="warning">synthetic</Badge>}
                      </div>
                      <div className="text-[11px] text-muted mt-0.5 leading-snug">{c.triggerLabel}</div>
                      <div className="text-[10px] text-faint mt-0.5 leading-snug">{c.profileName} · {c.evidenceCount} evidence reference(s) · rule {c.ruleVersion}</div>
                    </div>
                  ),
                },
                {
                  key: "wallets",
                  header: "Trigger wallets",
                  render: (c) => (
                    <div className="min-w-[150px] max-w-[230px]">
                      <div className="flex flex-wrap gap-1">
                        {c.triggerWallets.slice(0, 4).map((w, i) => (
                          <Link key={`${w.wallet}:${i}`} href={`/wallets/${w.wallet}`} title={`${w.wallet} · ${w.role}`} className="rounded border border-line bg-bg px-1.5 py-0.5 text-[10.5px] text-muted hover:text-info hover:border-info/40">
                            {w.label ?? shortAddress(w.wallet, 4)}
                            <span className="text-faint"> · {w.role.replace(/_/g, " ")}</span>
                          </Link>
                        ))}
                        {c.triggerWallets.length > 4 && <span className="text-[10px] text-faint">+{c.triggerWallets.length - 4}</span>}
                      </div>
                      {c.clusterIds.length > 0 && <div className="text-[10px] text-info mt-1">{c.clusterIds.length} cluster(s) involved</div>}
                    </div>
                  ),
                },
                { key: "conf", header: "Confidence", render: (c) => <ConfidenceBadge confidence={c.confidence} prefix="" /> },
                { key: "status", header: "Status", render: (c) => <CallStatusBadge status={c.outcome?.finalStatus ?? c.status} /> },
                {
                  key: "outcome",
                  header: "Sim ROI / PnL",
                  align: "right",
                  render: (c) =>
                    c.outcome ? (
                      <div>
                        <div className={`num text-[12px] font-semibold ${(c.outcome.simulatedRoiPct ?? 0) > 0 ? "text-positive" : (c.outcome.simulatedRoiPct ?? 0) < 0 ? "text-negative" : "text-muted"}`}>
                          {formatPct(c.outcome.simulatedRoiPct, { sign: true })}
                        </div>
                        <div className="num text-[10.5px] text-faint">{formatUsdMicro(c.outcome.simulatedPnlMicro, { sign: true, compact: true })}</div>
                        {c.outcome.exitReason && <div className="text-[10px] text-faint">{c.outcome.exitReason.replace(/_/g, " ")}</div>}
                      </div>
                    ) : (
                      <span className="text-[10.5px] text-faint">informational — no entry</span>
                    ),
                },
                { key: "bench", header: "Buy & hold", align: "right", render: (c) => <span className="num text-[11px] text-muted">{formatPct(c.outcome?.benchmarkBuyHoldPnlPct, { sign: true })}</span> },
                { key: "flags", header: "Risk flags", render: (c) => <RiskFlagList flags={c.riskFlags} max={2} /> },
                {
                  key: "rule",
                  header: "Rule / evidence",
                  render: (c) => (
                    <div>
                      <div className="num text-[10.5px] text-faint">{c.ruleVersion}</div>
                      <div className="text-[10.5px] text-faint">{c.evidenceCount} evidence</div>
                      <Link href={`/calls/${c.id}`} className="text-[11px] text-info hover:underline">Open call →</Link>
                    </div>
                  ),
                },
              ]}
            />
          )}

          {!walletFilter && list.nextCursor && (
            <div className="mt-3 flex items-center justify-between">
              <span className="text-[11px] text-faint">Showing the {items.length} next call(s) in {sort} order.</span>
              <Link href={buildUrl(baseParams, { cursor: list.nextCursor })} className="rounded border border-line bg-elevated px-3 py-1.5 text-[11.5px] text-muted hover:text-ink">
                Next page →
              </Link>
            </div>
          )}
          {walletFilter && (
            <div className="mt-3 text-[10.5px] text-faint">
              Wallet filter active ({shortAddress(walletFilter, 6)}) — scanned the latest {list.items.length} call(s).{" "}
              <InlineLink href={buildUrl(baseParams, { wallet: undefined, cursor: undefined })}>Remove wallet filter</InlineLink>
            </div>
          )}
        </div>
      </Card>

      {Object.keys(perf.byTriggerType).length > 0 && (
        <Card title="Performance by trigger type" subtitle="How calls from each signal source performed when entry-eligible; informational triggers show their counts and status buckets." padded={false}>
          <div className="px-4 pb-3">
            <DataTable
              compact
              rows={Object.values(perf.byTriggerType).map((b) => ({ label: b.triggerType.replace(/_/g, " "), sub: b.triggerType, bucket: b }))}
              rowKey={(r) => r.sub}
              columns={perfCols()}
            />
          </div>
        </Card>
      )}

      <Methodology
        title="Call history notes & limitations"
        items={perf.notes}
        limitations={[
          "Paper outcomes are hypothetical simulations on indexed price history, not achieved fills. Real execution would face MEV, failed transactions, latency and liquidity not fully captured by any model.",
          "Past simulated performance of call rules does not guarantee future results. Many entry calls can be missed or rejected in fast or thin markets.",
          "Synthetic fixture calls are clearly labelled and are not live on-chain signals.",
        ]}
        notes={[
          "Every call stores ruleVersion, profileSnapshot, trigger evidence references and market snapshot at creation. Call history rows are never mutated by paper portfolios; paper performance is recomputed from calls.",
          "Use the filter by wallet to see calls involving a specific trigger wallet, or open a wallet's Calls tab.",
        ]}
      />
    </div>
  );
}
