import Link from "next/link";
import type { SearchParams } from "@/lib/services/page-session";
import { getPageSession, param } from "@/lib/services/page-session";
import { getInsiderLeaderboard } from "@/lib/services/leaderboards";
import { getWatchlist } from "@/lib/services/watchlist";
import { formatDateTime, formatMultiple, formatPct, formatRate, formatRelativeTime, shortAddress } from "@/lib/services/format";
import {
  Badge,
  Card,
  EmptyState,
  InlineLink,
  Methodology,
  Notice,
  PageHeader,
  ScoreBar,
  Stat,
} from "@/components/ui";
import { ConfidenceBadge, DataSourceBadge, LaunchOutcomeBadge } from "@/components/domain-badges";
import { TrackButton } from "@/components/track-button";

export const dynamic = "force-dynamic";

function buildQuery(sp: SearchParams, overrides: Record<string, string | undefined>): string {
  const merged: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(sp)) merged[k] = Array.isArray(v) ? v[0] : v;
  for (const [k, v] of Object.entries(overrides)) merged[k] = v;
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(merged)) if (v !== undefined && v !== "") out.set(k, v);
  const s = out.toString();
  return s ? `?${s}` : "";
}

function intOrUndefined(v: string | undefined): number | undefined {
  if (v === undefined || v.trim() === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? Math.floor(n) : undefined;
}

export default async function InsidersPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const { db, userId } = await getPageSession();

  const minScore = intOrUndefined(param(sp, "minScore"));
  const minQualifying = intOrUndefined(param(sp, "minQualifying"));
  const entityRaw = param(sp, "entityType");
  const entityType = entityRaw === "wallet" || entityRaw === "cluster" ? entityRaw : "all";
  const minConfidence = intOrUndefined(param(sp, "minConfidence"));
  const sortRaw = param(sp, "sort");
  const sort = sortRaw === "qualifying_launches" || sortRaw === "recent_activity" ? sortRaw : "insider_score";
  const pageNum = Math.max(1, Math.floor(intOrUndefined(param(sp, "page")) ?? 1));
  const pageSize = 10;

  const [board, watch] = await Promise.all([
    getInsiderLeaderboard(db, {
      minScore,
      minQualifyingLaunches: minQualifying,
      entityType,
      minConfidence,
      sort,
      limit: pageSize,
      offset: (pageNum - 1) * pageSize,
    }),
    userId ? getWatchlist(db, userId) : Promise.resolve(null),
  ]);

  const trackedWallets = new Set((watch?.wallets ?? []).map((w) => w.wallet));
  const trackedClusters = new Set((watch?.clusters ?? []).map((c) => c.clusterId));
  const totalPages = Math.max(1, Math.ceil(board.total / pageSize));
  const now = board.generatedAt;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Leaderboards"
        title="Best Insider Candidates"
        subtitle="A cautious screening leaderboard for wallets and clusters whose observed behaviour resembles early-launch participation: entries very close to pool readiness, repeated across launches, with documented outcomes and relationship evidence."
        right={<DataSourceBadge mode={board.dataSource} />}
      />

      <Notice tone="warning" title="“Insider Candidate” is a behavioural flag — never an accusation">
        The label describes an observed early-entry pattern near token launch. It does not mean the wallet possesses non-public information, broke any rule, or will
        profit. Early entries are high-risk and frequently unexitable. Shared funding or co-activity is a possible relationship signal with alternative explanations
        (shared exchange withdrawals, airdrops, coincidental timing). Nothing here is financial advice.
      </Notice>

      <Card title="Filters" subtitle={`Thresholds displayed: candidate score guidance ${board.thresholds.insiderCandidateScore}+, qualifying launches guidance ${board.thresholds.minQualifyingLaunches}+. Defaults show every wallet/cluster with at least one qualifying launch and let you tighten.`}>
        <form method="get" action="/insiders" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <label className="flex flex-col gap-1 label">
            Entity type
            <select name="entityType" defaultValue={entityType}>
              <option value="all">Wallets & clusters</option>
              <option value="wallet">Wallets only</option>
              <option value="cluster">Clusters only</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 label">
            Minimum insider pattern score
            <input type="number" name="minScore" min={0} max={100} defaultValue={minScore ?? ""} placeholder="any (0)" />
          </label>
          <label className="flex flex-col gap-1 label">
            Minimum qualifying launches
            <input type="number" name="minQualifying" min={1} max={100} defaultValue={minQualifying ?? ""} placeholder="1" />
          </label>
          <label className="flex flex-col gap-1 label">
            Minimum data confidence
            <input type="number" name="minConfidence" min={0} max={100} defaultValue={minConfidence ?? ""} placeholder="any (0)" />
          </label>
          <label className="flex flex-col gap-1 label">
            Sort by
            <select name="sort" defaultValue={sort}>
              <option value="insider_score">Insider pattern score</option>
              <option value="qualifying_launches">Qualifying launches</option>
              <option value="recent_activity">Most recent activity</option>
            </select>
          </label>
          <div className="flex items-center gap-2 sm:col-span-2 lg:col-span-5">
            <button type="submit" className="rounded border border-info/40 bg-info/10 px-3 h-[32px] text-[12px] text-info font-semibold cursor-pointer hover:bg-info/20">Apply filters</button>
            <Link href="/insiders" className="rounded border border-line bg-elevated px-3 h-[32px] inline-flex items-center text-[12px] text-muted hover:text-ink">Reset</Link>
            <span className="text-[11px] text-faint ml-auto num">{board.total} candidate row(s) in filtered cohort</span>
          </div>
        </form>
      </Card>

      <div className="grid gap-2.5 grid-cols-2 lg:grid-cols-4">
        <Stat label="Candidate rows" value={board.total} sub={`${board.rows.filter((r) => r.entityType === "wallet").length} wallets / ${board.rows.filter((r) => r.entityType === "cluster").length} clusters on this page`} />
        <Stat label="Top score on page" value={board.rows.length > 0 ? Math.round(board.rows[0]!.insiderPatternScore) : "—"} sub="early-launch pattern (0–100)" />
        <Stat label="Qualifying launches (page)" value={board.rows.reduce((a, r) => a + r.qualifyingLaunchCount, 0)} sub="early entries near pool readiness" />
        <Stat label="Rug outcomes (page)" value={board.rows.reduce((a, r) => a + r.launchOutcomeCounts.rug, 0)} sub="observed rug outcomes among qualifying launches" />
      </div>

      {board.rows.length === 0 ? (
        <EmptyState title="No insider candidates match these filters">
          Wallets need at least one qualifying early launch. Relax the minimum score, qualifying launches or confidence filters.
        </EmptyState>
      ) : (
        <div className="space-y-3">
          {board.rows.map((r) => {
            const tracked = r.entityType === "wallet" ? trackedWallets.has(r.id) : trackedClusters.has(r.id);
            const outcomes = r.launchOutcomeCounts;
            return (
              <Card key={`${r.entityType}:${r.id}`} padded={false} className="overflow-hidden">
                <div className="grid gap-0 xl:grid-cols-[minmax(0,1fr)_minmax(0,340px)]">
                  <div className="p-4 min-w-0">
                    <div className="flex flex-wrap items-start gap-3">
                      <div className="w-8 shrink-0 text-center">
                        <div className="num text-[16px] font-semibold text-ink leading-none">#{r.rank}</div>
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {r.entityType === "wallet" ? (
                            <Link href={`/wallets/${r.id}`} className="text-[14px] font-semibold text-ink hover:text-info">{r.label}</Link>
                          ) : (
                            <span className="text-[14px] font-semibold text-ink">{r.label}</span>
                          )}
                          <Badge tone={r.entityType === "cluster" ? "info" : "neutral"}>{r.entityType === "cluster" ? `cluster · ${r.walletCount} wallets` : "wallet"}</Badge>
                          <ConfidenceBadge confidence={r.confidence} />
                          <Badge tone="neutral">data confidence {Math.round(r.dataConfidenceScore)}</Badge>
                          {r.clusterId && r.entityType === "wallet" && <Badge tone="info">cluster member</Badge>}
                          {r.dataSource === "synthetic" && <Badge tone="warning">synthetic</Badge>}
                        </div>
                        <div className="num text-[10.5px] text-faint mt-0.5">
                          {r.entityType === "wallet" ? shortAddress(r.id, 6) : `${r.members.length} member wallet(s)`} · most recent qualifying activity {formatRelativeTime(r.mostRecentActivityTs, now)}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 mt-2">
                          <div className="flex items-center gap-2">
                            <span className="label">Insider pattern</span>
                            <div className="w-[130px]"><ScoreBar score={r.insiderPatternScore} /></div>
                          </div>
                          <span className="text-[11px] text-muted">{r.qualifyingLaunchCount} qualifying launch(es)</span>
                          {r.earlyLaunchFrequency !== null && <span className="text-[11px] text-muted">· early-launch frequency {formatRate(r.earlyLaunchFrequency)}</span>}
                          {r.medianMinutesAfterPool !== null && <span className="text-[11px] text-muted">· median {r.medianMinutesAfterPool.toFixed(1)} min after pool</span>}
                        </div>
                        {r.entityType === "cluster" && (
                          <div className="flex flex-wrap gap-1.5 mt-2">
                            {r.members.map((m) => (
                              <Link key={m} href={`/wallets/${m}`} className="rounded border border-line bg-bg px-1.5 py-0.5 text-[10.5px] num text-muted hover:text-ink">{shortAddress(m, 4)}</Link>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="shrink-0">
                        {r.entityType === "wallet" ? (
                          <TrackButton kind="wallet" id={r.id} label={r.label} source="insiders" initialTracked={tracked} />
                        ) : (
                          <TrackButton kind="cluster" id={r.id} label={r.label} source="insiders" initialTracked={tracked} />
                        )}
                        {r.entityType === "wallet" && (
                          <div className="mt-2 text-right">
                            <InlineLink href={`/wallets/${r.id}?tab=tokens`} className="text-[11px]">Analyse wallet →</InlineLink>
                          </div>
                        )}
                      </div>
                    </div>

                    {r.scoreBand && (
                      <div className="mt-3 rounded border border-line bg-bg px-2.5 py-1.5 text-[11px] text-muted leading-snug">
                        <span className="text-ink">Score band: </span>{r.scoreBand}
                      </div>
                    )}

                    {/* Launch outcomes */}
                    <div className="mt-3">
                      <div className="label mb-1.5">Token outcomes among qualifying launches</div>
                      <div className="flex flex-wrap gap-1.5">
                        {(["up_big", "up", "flat", "down", "rug", "unknown"] as const).map((k) => (
                          <span key={k} className="inline-flex items-center gap-1.5 rounded border border-line bg-bg px-2 py-1">
                            <LaunchOutcomeBadge outcome={k} />
                            <span className="num text-[11.5px] text-ink">{outcomes[k]}</span>
                          </span>
                        ))}
                      </div>
                    </div>

                    {/* Recent qualifying launches */}
                    <div className="mt-3">
                      <div className="label mb-1.5">Most recent qualifying launches</div>
                      {r.recentQualifying.length === 0 ? (
                        <div className="text-[11.5px] text-muted">No recent qualifying launch details.</div>
                      ) : (
                        <div className="overflow-x-auto scroll-thin">
                          <table className="w-full text-[11.5px] min-w-max">
                            <thead>
                              <tr className="border-b border-line text-left">
                                <th className="label py-1.5 pr-3">Token</th>
                                <th className="label py-1.5 pr-3">Pool ready</th>
                                <th className="label py-1.5 pr-3">First entry</th>
                                <th className="label py-1.5 pr-3 text-right">After pool</th>
                                <th className="label py-1.5 pr-3">Outcome</th>
                                <th className="label py-1.5 pr-3 text-right">Since entry</th>
                                <th className="label py-1.5 text-right">Peak multiple</th>
                              </tr>
                            </thead>
                            <tbody>
                              {r.recentQualifying.map((l, i) => (
                                <tr key={`${l.mint}:${i}`} className="border-b border-line-soft last:border-0">
                                  <td className="py-1.5 pr-3">
                                    <Link href={`/tokens/${l.mint}`} className="text-ink hover:text-info font-medium">${l.symbol}</Link>
                                  </td>
                                  <td className="py-1.5 pr-3 num text-faint">{formatDateTime(l.poolReadyTime)}</td>
                                  <td className="py-1.5 pr-3 num text-muted">{formatDateTime(l.firstEntryTs)}</td>
                                  <td className="py-1.5 pr-3 num text-right">{l.minutesAfterPool.toFixed(1)}m</td>
                                  <td className="py-1.5 pr-3"><LaunchOutcomeBadge outcome={l.outcome} /></td>
                                  <td className={`py-1.5 pr-3 num text-right ${(l.priceChangeSinceEntryPct ?? 0) > 0 ? "text-positive" : (l.priceChangeSinceEntryPct ?? 0) < 0 ? "text-negative" : "text-muted"}`}>
                                    {formatPct(l.priceChangeSinceEntryPct, { sign: true })}
                                  </td>
                                  <td className="py-1.5 num text-right text-muted">{formatMultiple(l.peakMultipleFromEntry)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Relationship evidence column */}
                  <aside className="border-t xl:border-t-0 xl:border-l border-line bg-bg/40 p-4 min-w-0">
                    <div className="label mb-1.5">Relationship evidence summary</div>
                    <p className="text-[11.5px] text-muted leading-relaxed">{r.relationshipSummary}</p>
                    {r.relationshipEvidence.length > 0 ? (
                      <ul className="mt-2.5 space-y-2">
                        {r.relationshipEvidence.map((e, i) => (
                          <li key={i} className="rounded border border-line bg-surface px-2.5 py-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[10.5px] label">{e.type.replace(/_/g, " ")}</span>
                              <Badge tone={e.confidence === "high" ? "positive" : e.confidence === "medium" ? "info" : "neutral"}>{e.confidence}</Badge>
                            </div>
                            <div className="text-[11px] text-muted mt-1 leading-snug">{e.summary}</div>
                            <div className="text-[10.5px] text-faint mt-1">
                              Counterpart:{" "}
                              {e.counterpart.length >= 32 && !e.counterpart.startsWith("cluster") ? (
                                <Link href={`/wallets/${e.counterpart}`} className="num text-info hover:underline">{shortAddress(e.counterpart, 5)}</Link>
                              ) : (
                                <span className="num">{shortAddress(e.counterpart, 8)}</span>
                              )}
                            </div>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-[11px] text-faint mt-2">No relationship evidence was found in the indexed dataset. Absence of evidence is not evidence of independence.</p>
                    )}
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      <Link href={`/insider-coins`} className="rounded border border-line bg-surface px-2 py-1 text-[10.5px] text-muted hover:text-ink">Insider Coins →</Link>
                      {r.entityType === "wallet" && (
                        <Link href={`/wallets/${r.id}?tab=relationships`} className="rounded border border-line bg-surface px-2 py-1 text-[10.5px] text-muted hover:text-ink">Relationships tab →</Link>
                      )}
                    </div>
                    <p className="text-[10px] text-faint mt-2.5 leading-snug">
                      Confidence reflects data confidence of the underlying wallet snapshot. Cluster rows are aggregate patterns (70% best member + 30% average member), not proof
                      of coordination.
                    </p>
                  </aside>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {board.total > pageSize && (
        <div className="flex items-center justify-between gap-2">
          {pageNum > 1 ? (
            <Link href={`/insiders${buildQuery(sp, { page: String(pageNum - 1) })}`} className="rounded border border-line bg-elevated px-3 py-1.5 text-[11.5px] text-muted hover:text-ink">← Previous</Link>
          ) : <span />}
          <span className="text-[11px] text-faint num">Page {pageNum} of {totalPages} · {board.total} rows</span>
          {pageNum < totalPages ? (
            <Link href={`/insiders${buildQuery(sp, { page: String(pageNum + 1) })}`} className="rounded border border-line bg-elevated px-3 py-1.5 text-[11.5px] text-muted hover:text-ink">Next →</Link>
          ) : <span />}
        </div>
      )}

      <Methodology title="Insider-candidate methodology & limitations" items={board.methodology} limitations={board.limitations} />
      <div className="text-[11px] text-faint">Scores are research estimates from indexed history. Not investment advice and not an allegation of wrongdoing.</div>
    </div>
  );
}
