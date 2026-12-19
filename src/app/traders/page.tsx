import Link from "next/link";
import type { SearchParams } from "@/lib/services/page-session";
import { param } from "@/lib/services/page-session";
import { getPageSession } from "@/lib/services/page-session";
import { getTraderLeaderboard } from "@/lib/services/leaderboards";
import { listProfiles } from "@/lib/services/profiles";
import { getWatchlist } from "@/lib/services/watchlist";
import {
  formatUsdMicro,
  formatRate,
  formatMultiple,
  formatPct,
  formatCompactDuration,
  formatRelativeTime,
  shortAddress,
} from "@/lib/services/format";
import {
  Badge,
  Card,
  CoverageBadge,
  DataTable,
  EmptyState,
  InlineLink,
  Methodology,
  Notice,
  PageHeader,
  ScoreBar,
  ScorePill,
  Stat,
} from "@/components/ui";
import { ArchetypeBadge, ConfidenceBadge, DataSourceBadge } from "@/components/domain-badges";
import { TrackButton } from "@/components/track-button";

export const dynamic = "force-dynamic";

const PERIODS = ["24h", "7d", "30d", "90d", "all"] as const;
const SORTS = [
  ["copyability", "Copy Trading score"],
  ["historical_skill", "Historical skill (Trading Skill)"],
  ["realized_pnl", "Net realized PnL"],
  ["win_rate", "Win rate"],
  ["profit_factor", "Profit factor"],
  ["closed_trades", "Completed positions"],
  ["max_drawdown", "Max drawdown (low first)"],
  ["data_confidence", "Data confidence"],
  ["simulated_return", "Copy simulation net return"],
] as const;

const COPY_BANDS: Record<string, { min?: number; max?: number; label: string }> = {
  high: { min: 75, label: "High (75–100)" },
  medium: { min: 55, max: 74.999, label: "Medium (55–74)" },
  low: { min: 35, max: 54.999, label: "Low (35–54)" },
  avoid: { max: 34.999, label: "Avoid (<35)" },
};

const RISK_BANDS: Record<string, { min?: number; label: string }> = {
  high: { min: 70, label: "Disciplined (risk ≥ 70)" },
  medium: { min: 50, label: "Moderate (risk ≥ 50)" },
  low: { min: 1, label: "Any risk evidence (risk ≥ 1)" },
};

function num(v: string | undefined): number | undefined {
  if (v === undefined || v.trim() === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function buildQuery(sp: SearchParams, overrides: Record<string, string | undefined>): string {
  const merged: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(sp)) merged[k] = Array.isArray(v) ? v[0] : v;
  for (const [k, v] of Object.entries(overrides)) {
    merged[k] = v;
  }
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(merged)) if (v !== undefined && v !== "") out.set(k, v);
  const s = out.toString();
  return s ? `?${s}` : "";
}

export default async function TradersPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const { db, userId } = await getPageSession();

  const profileParam = param(sp, "profile");
  const periodRaw = param(sp, "period");
  const period = (PERIODS as readonly string[]).includes(periodRaw ?? "") ? (periodRaw as (typeof PERIODS)[number]) : "all";
  const sortRaw = param(sp, "sort");
  const sort = (SORTS.some(([k]) => k === sortRaw) ? sortRaw : "copyability") as (typeof SORTS)[number][0];
  const dirRaw = param(sp, "dir");
  const dir = dirRaw === "asc" ? "asc" : dirRaw === "desc" ? "desc" : sort === "max_drawdown" ? "asc" : "desc";
  const copyBand = param(sp, "copyBand") ?? "";
  const riskBand = param(sp, "riskBand") ?? "";
  const newRising = param(sp, "new") === "1";
  const archetypeParam = param(sp, "archetype") ?? "";
  const minClosed = num(param(sp, "minClosed"));
  const minPnl = num(param(sp, "minPnl"));
  const token = param(sp, "token")?.trim() || undefined;
  const dex = param(sp, "dex")?.trim() || undefined;
  const excludeLowConfidence = param(sp, "excludeLowConfidence") === "1";
  const excludeNonCopyable = param(sp, "excludeNonCopyable") === "1";
  const pageNum = Math.max(1, Math.floor(num(param(sp, "page")) ?? 1));
  const pageSize = 25;

  const profiles = await listProfiles(db, userId ?? null);
  const profileId = profiles.some((p) => p.id === profileParam) ? profileParam! : "standard";

  const band = COPY_BANDS[copyBand];
  const risk = RISK_BANDS[riskBand];

  const [board, facetBoard, watch] = await Promise.all([
    getTraderLeaderboard(db, {
      profileId,
      period,
      minClosedTrades: minClosed,
      minRealizedPnlUsd: minPnl,
      archetype: archetypeParam || undefined,
      minCopyScore: band?.min,
      maxCopyScore: band?.max,
      minRiskScore: risk?.min,
      token,
      dex,
      excludeLowConfidence,
      excludeNonCopyable,
      sort,
      sortDir: dir,
      limit: pageSize,
      offset: (pageNum - 1) * pageSize,
    }),
    getTraderLeaderboard(db, { limit: 100, minClosedTrades: 1 }),
    userId ? getWatchlist(db, userId) : Promise.resolve(null),
  ]);

  const tracked = new Set((watch?.wallets ?? []).map((w) => w.wallet));
  const archetypes = [...new Set(facetBoard.rows.map((r) => r.archetype))].sort();
  let rows = board.rows;
  if (newRising) {
    rows = rows.filter((r) => r.activeInPeriod && (r.simulatedNetReturnPct ?? 0) > 0);
  }
  const profileMismatch = board.rows.some((r) => r.simulationProfileId !== profileId);
  const totalPages = Math.max(1, Math.ceil(board.total / pageSize));
  const hasFilters = Boolean(
    profileParam || period !== "all" || minClosed !== undefined || minPnl !== undefined || archetypeParam || copyBand || riskBand || token || dex || excludeLowConfidence || excludeNonCopyable || newRising || sort !== "copyability",
  );

  const presets: Array<{ label: string; href: string; active: boolean }> = [
    { label: "Best copyability", href: `/traders${buildQuery({}, { sort: "copyability" })}`, active: sort === "copyability" && !copyBand && !newRising && period === "all" },
    { label: "Best historical skill", href: `/traders${buildQuery({}, { sort: "historical_skill" })}`, active: sort === "historical_skill" && !newRising },
    { label: "New / rising (active 7d, positive sim return)", href: `/traders${buildQuery({}, { period: "7d", new: "1", sort: "simulated_return" })}`, active: newRising },
    { label: "High data confidence only", href: `/traders${buildQuery({}, { excludeLowConfidence: "1", minClosed: "5" })}`, active: excludeLowConfidence },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Leaderboards"
        title="Best Traders"
        subtitle="Copyability ranking and historical performance ranking are deliberately separated. Copy Trading score ranks how realistically a follower could have copied this wallet after delays, fees, slippage and liquidity limits; Trading Skill rank measures historical results shrunk toward neutral for small samples."
        right={<DataSourceBadge mode={board.dataSource} />}
      />

      <div className="flex flex-wrap gap-1.5">
        {presets.map((p) => (
          <Link
            key={p.label}
            href={p.href}
            className={`rounded-full border px-3 py-1 text-[11.5px] transition-colors ${
              p.active ? "border-info/50 bg-info/10 text-info" : "border-line bg-surface text-muted hover:text-ink"
            }`}
          >
            {p.label}
          </Link>
        ))}
      </div>

      <Card title="Filters" subtitle="All filters apply to the ranking cohort before ranks and pagination are computed.">
        <form method="get" action="/traders" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
          <label className="flex flex-col gap-1 label">
            Execution profile
            <select name="profile" defaultValue={profileId}>
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>{p.name}{p.kind === "custom" ? " (custom)" : ""}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 label">
            Period
            <select name="period" defaultValue={period}>
              {PERIODS.map((p) => (
                <option key={p} value={p}>{p === "all" ? "All-time snapshot" : `Active in last ${p}`}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 label">
            Min completed positions
            <input type="number" name="minClosed" min={1} max={1000} defaultValue={minClosed ?? ""} placeholder="5 (default)" />
          </label>
          <label className="flex flex-col gap-1 label">
            Min realized PnL (USD)
            <input type="number" name="minPnl" step="100" defaultValue={minPnl ?? ""} placeholder="any" />
          </label>
          <label className="flex flex-col gap-1 label">
            Archetype
            <select name="archetype" defaultValue={archetypeParam}>
              <option value="">Any archetype</option>
              {archetypes.map((a) => (
                <option key={a} value={a}>{a.replace(/_/g, " ")}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 label">
            Copyability band
            <select name="copyBand" defaultValue={copyBand}>
              <option value="">Any Copy Trading score</option>
              {Object.entries(COPY_BANDS).map(([k, v]) => (
                <option key={k} value={k}>{v.label}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 label">
            Risk band
            <select name="riskBand" defaultValue={riskBand}>
              <option value="">Any risk score</option>
              {Object.entries(RISK_BANDS).map(([k, v]) => (
                <option key={k} value={k}>{v.label}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 label">
            Token (symbol or mint)
            <input type="text" name="token" defaultValue={token ?? ""} placeholder="e.g. alpha" />
          </label>
          <label className="flex flex-col gap-1 label">
            DEX
            <input type="text" name="dex" defaultValue={dex ?? ""} placeholder="e.g. raydium" />
          </label>
          <label className="flex flex-col gap-1 label">
            Sort by
            <select name="sort" defaultValue={sort}>
              {SORTS.map(([k, label]) => (
                <option key={k} value={k}>{label}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 label">
            Direction
            <select name="dir" defaultValue={dir}>
              <option value="desc">Descending (best first)</option>
              <option value="asc">Ascending</option>
            </select>
          </label>
          <div className="flex flex-col gap-1.5 justify-end pb-1">
            <label className="inline-flex items-center gap-1.5 text-[11.5px] text-muted">
              <input type="checkbox" name="excludeLowConfidence" value="1" defaultChecked={excludeLowConfidence} /> Exclude low-confidence
            </label>
            <label className="inline-flex items-center gap-1.5 text-[11.5px] text-muted" title="Require Copy Trading score at/above the high-quality threshold">
              <input type="checkbox" name="excludeNonCopyable" value="1" defaultChecked={excludeNonCopyable} /> Exclude non-copyable styles
            </label>
            <label className="inline-flex items-center gap-1.5 text-[11.5px] text-muted" title="Active in the selected period with positive simulated net return">
              <input type="checkbox" name="new" value="1" defaultChecked={newRising} /> New / rising only
            </label>
          </div>
          <div className="flex items-center gap-2 sm:col-span-2 lg:col-span-4 xl:col-span-6">
            <button type="submit" className="rounded border border-info/40 bg-info/10 px-3 h-[32px] text-[12px] text-info font-semibold cursor-pointer hover:bg-info/20">Apply filters</button>
            <Link href="/traders" className="rounded border border-line bg-elevated px-3 h-[32px] inline-flex items-center text-[12px] text-muted hover:text-ink">Reset</Link>
            <span className="text-[11px] text-faint ml-auto num">{board.total} wallet(s) in ranked cohort</span>
          </div>
        </form>
      </Card>

      {newRising && (
        <Notice tone="info" title="New / rising view">
          Showing wallets active within the last {period === "all" ? "snapshot window" : period} whose stored copy simulation has a positive net return. Because period-scoped analytics snapshots are not yet enabled, performance columns remain all-time snapshot values — only the activity flag is period-scoped.
        </Notice>
      )}
      {profileMismatch && (
        <Notice tone="warning" title="Profile snapshots unavailable for some wallets">
          Some rows were scored under a different execution profile (shown per row in the <span className="text-ink">Profile</span> column) because no persisted score snapshot exists for <span className="num">{profileId}</span> yet. Use Paper Trading → run simulation, or force-refresh a wallet, to compute profile-specific snapshots.
        </Notice>
      )}
      {excludeNonCopyable && (
        <div className="text-[11px] text-faint">
          Excluding non-copyable styles requires Copy Trading score at or above the high-quality threshold. {archetypeParam ? `Archetype filter: ${archetypeParam}.` : ""}
        </div>
      )}

      <div className="grid gap-2.5 grid-cols-2 lg:grid-cols-4">
        <Stat label="Ranked wallets" value={board.total} sub={`min ${minClosed ?? 5} completed positions`} />
        <Stat label="Highest Copy Trading score" value={board.rows.length > 0 ? Math.round(Math.max(...board.rows.map((r) => r.copyScore))) : "—"} sub="copyability, not historical return" />
        <Stat label="Highest Trading Skill score" value={board.rows.length > 0 ? Math.round(Math.max(...board.rows.map((r) => r.tradingSkillScore))) : "—"} sub="shrunk historical performance" />
        <Stat label="Period" value={period === "all" ? "All-time" : period} sub={`Profile: ${profiles.find((p) => p.id === profileId)?.name ?? profileId}`} />
      </div>

      <Card
        title="Trader leaderboard"
        subtitle="Ranks are computed within the filtered cohort. Copyability rank and historical-skill rank are independent of the column sort."
        padded={false}
        right={
          <span className="label">
            Page {pageNum} / {totalPages}
          </span>
        }
      >
        <div className="px-4 pb-3">
          {board.rows.length === 0 ? (
            <EmptyState title="No wallets match these filters" action={<Link href="/traders" className="rounded border border-info/40 bg-info/10 px-2.5 py-1 text-[11.5px] text-info">Reset filters</Link>}>
              {hasFilters ? "Relax the filters — or scan more wallets from Wallet Explorer." : "No wallet meets the minimum completed-positions threshold yet."}
            </EmptyState>
          ) : rows.length === 0 ? (
            <EmptyState title="No rows pass the New / rising condition in this cohort">
              Widen the period or clear the New / rising checkbox.
            </EmptyState>
          ) : (
            <DataTable
              rows={rows}
              rowKey={(r) => r.wallet}
              columns={[
                {
                  key: "rank",
                  header: "#",
                  render: (r) => (
                    <div className="num">
                      <div className="text-ink font-semibold">{r.rank}</div>
                      <div className="text-[9.5px] text-faint leading-tight mt-0.5">copy #{r.ranks.copyability}</div>
                      <div className="text-[9.5px] text-faint leading-tight">skill #{r.ranks.historicalSkill}</div>
                    </div>
                  ),
                },
                {
                  key: "wallet",
                  header: "Wallet & archetype",
                  render: (r) => (
                    <div className="min-w-[180px] max-w-[250px]">
                      <Link href={`/wallets/${r.wallet}`} className="text-ink hover:text-info font-semibold text-[12.5px]">
                        {r.label}
                      </Link>
                      <div className="num text-[10px] text-faint">{shortAddress(r.wallet, 5)}{r.clusterId ? ` · cluster ${r.clusterSize} wallets` : ""}</div>
                      <div className="flex flex-wrap items-center gap-1 mt-1">
                        <ArchetypeBadge archetype={r.archetype} />
                        {r.tags.slice(0, 3).map((t) => (
                          <Badge key={t} tone="neutral">{t}</Badge>
                        ))}
                      </div>
                      {!r.activeInPeriod && period !== "all" && <div className="text-[10px] text-warning mt-1">not active in {period}</div>}
                    </div>
                  ),
                },
                {
                  key: "copy",
                  header: "Copy Trading",
                  align: "right",
                  render: (r) => (
                    <div className="min-w-[100px]">
                      <ScoreBar score={r.copyScore} />
                      <div className="text-[9.5px] text-faint mt-0.5">{r.copyBand.replace(/_/g, " ")}</div>
                    </div>
                  ),
                },
                {
                  key: "skill",
                  header: "Trading Skill",
                  align: "right",
                  render: (r) => (
                    <div className="min-w-[92px]">
                      <ScoreBar score={r.tradingSkillScore} />
                      <div className="text-[9.5px] text-faint mt-0.5">hist. rank #{r.ranks.historicalSkill}</div>
                    </div>
                  ),
                },
                {
                  key: "pnl",
                  header: "Net realized PnL",
                  align: "right",
                  render: (r) => {
                    const v = BigInt(r.netRealizedPnlMicro);
                    return (
                      <div>
                        <span className={`num ${v > 0n ? "text-positive" : v < 0n ? "text-negative" : "text-muted"}`}>{formatUsdMicro(v, { sign: true, compact: true })}</span>
                        {r.netUnrealizedPnlMicro && <div className="num text-[9.5px] text-faint">open mark {formatUsdMicro(r.netUnrealizedPnlMicro, { sign: true, compact: true })}</div>}
                      </div>
                    );
                  },
                },
                { key: "wr", header: "Position win rate", align: "right", render: (r) => <span className="num">{formatRate(r.winRate)}</span> },
                { key: "pf", header: "Profit factor", align: "right", render: (r) => <span className="num">{formatMultiple(r.profitFactor)}</span> },
                { key: "dd", header: "Max drawdown", align: "right", render: (r) => <span className="num text-negative">{formatPct(r.maxDrawdownPct)}</span> },
                { key: "closed", header: "Completed pos.", align: "right", render: (r) => <span className="num">{r.closedTrades}</span> },
                { key: "hold", header: "Avg hold", align: "right", render: (r) => <span className="num text-muted">{formatCompactDuration(r.averageHoldingSeconds)}</span> },
                {
                  key: "sim",
                  header: "Copy sim net return",
                  align: "right",
                  render: (r) => (
                    <div>
                      <span className={`num ${(r.simulatedNetReturnPct ?? 0) > 0 ? "text-positive" : (r.simulatedNetReturnPct ?? 0) < 0 ? "text-negative" : "text-muted"}`}>
                        {formatPct(r.simulatedNetReturnPct, { sign: true })}
                      </span>
                      <div className="num text-[9.5px] text-faint">{formatUsdMicro(r.simulatedNetPnlMicro, { sign: true, compact: true })}</div>
                      <div className="text-[9px] text-faint">profile {r.simulationProfileId}</div>
                    </div>
                  ),
                },
                {
                  key: "conf",
                  header: "Data confidence",
                  align: "right",
                  render: (r) => (
                    <div>
                      <ScorePill score={r.dataConfidenceScore} />
                      <div className="mt-0.5"><CoverageBadge pct={r.coveragePct} label="cov" /></div>
                    </div>
                  ),
                },
                { key: "active", header: "Last active", align: "right", render: (r) => <span className="num text-[10.5px] text-faint">{formatRelativeTime(r.lastActiveTs)}</span> },
                {
                  key: "track",
                  header: "",
                  align: "right",
                  render: (r) => <TrackButton kind="wallet" id={r.wallet} label={r.label} source="leaderboard" initialTracked={tracked.has(r.wallet)} compact />,
                },
              ]}
            />
          )}

          {board.total > pageSize && (
            <div className="mt-3 flex items-center justify-between gap-2">
              {pageNum > 1 ? (
                <Link href={`/traders${buildQuery(sp, { page: String(pageNum - 1) })}`} className="rounded border border-line bg-elevated px-3 py-1.5 text-[11.5px] text-muted hover:text-ink">← Previous</Link>
              ) : <span />}
              <span className="text-[11px] text-faint num">
                Rows {(pageNum - 1) * pageSize + 1}–{Math.min(pageNum * pageSize, board.total)} of {board.total}
              </span>
              {pageNum < totalPages ? (
                <Link href={`/traders${buildQuery(sp, { page: String(pageNum + 1) })}`} className="rounded border border-line bg-elevated px-3 py-1.5 text-[11.5px] text-muted hover:text-ink">Next →</Link>
              ) : <span />}
            </div>
          )}
          <div className="mt-3 text-[10.5px] text-faint leading-snug">
            Click a wallet label to open Wallet Explorer. <InlineLink href="/calls">Call History</InlineLink> shows timestamped calls generated from tracked entries. Scores are research
            estimates and not financial advice. Latest computed score: {formatRelativeTime(board.generatedAt)}.
          </div>
        </div>
      </Card>

      <Methodology
        title="Copy Trading / Trading Skill methodology & limitations"
        items={board.methodology}
        limitations={board.limitations}
        notes={[
          "Copy Trading score blends paper-simulated follower performance under the selected execution profile with delay resilience, capacity, drawdown control, transparency and data confidence; low-confidence inputs cap the score.",
          "Trading Skill is shrunk toward a neutral prior for small closed-trade samples, so a 1–2 trade wallet cannot dominate the ranking.",
          "A high historical-return wallet may still be non-copyable (tiny liquidity, sub-second latency, bot-like cadence, concentrated bets). That is why the two ranks differ.",
          "Filters: copyability band maps to Copy Trading score ranges; risk band maps to the Risk Management score; New / rising = active in the selected period with positive stored simulated return.",
        ]}
      />
    </div>
  );
}
