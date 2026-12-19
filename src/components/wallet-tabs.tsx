import Link from "next/link";
import { ArrowRight, MinusCircle, PlusCircle } from "lucide-react";
import type { getWalletOverview, getWalletMetrics, getWalletPositions, getWalletEvents } from "@/lib/services/wallets";
import type { DelaySweepPoint } from "@/lib/simulation/engine";
import {
  formatUsdMicro,
  formatPct,
  formatRate,
  formatMultiple,
  formatDuration,
  formatCompactDuration,
  formatDateTime,
  formatTokenAmount,
  shortAddress,
} from "@/lib/services/format";
import {
  Badge,
  Card,
  CoverageBadge,
  DataTable,
  EmptyState,
  FreshnessBadge,
  InlineLink,
  KV,
  Methodology,
  Notice,
  ScoreBar,
  ScorePill,
  Stat,
} from "@/components/ui";
import { HBars, LineChart, ScoreRing } from "@/components/charts";
import {
  ArchetypeBadge,
  CallStatusBadge,
  CallTypeBadge,
  ConfidenceBadge,
  LaunchOutcomeBadge,
  RiskFlagList,
} from "@/components/domain-badges";

/** Compact simulation result frozen into score snapshots (see analytics.ts snapshot builder). */
interface StoredSimulation {
  paramsHash: string;
  simulatorVersion: string;
  startingBalanceMicro: string;
  endingEquityMicro: string;
  netPnlMicro: string;
  roiPct: number;
  closedTrades: number;
  unexitablePositions: number;
  attempted: number;
  filled: number;
  partial: number;
  failed: number;
  rejected: number;
  missed: number;
}

type Overview = Awaited<ReturnType<typeof getWalletOverview>>;
type Metrics = Awaited<ReturnType<typeof getWalletMetrics>>;
type PositionsResult = Awaited<ReturnType<typeof getWalletPositions>>;
type EventsResult = Awaited<ReturnType<typeof getWalletEvents>>;

function Pnl({ value, compact = true, sign = true }: { value: string | bigint | null | undefined; compact?: boolean; sign?: boolean }) {
  let big: bigint | null = null;
  try {
    big = value === null || value === undefined ? null : typeof value === "bigint" ? value : BigInt(value);
  } catch {
    big = null;
  }
  if (big === null) return <span className="num text-faint">—</span>;
  const tone = big > 0n ? "text-positive" : big < 0n ? "text-negative" : "text-muted";
  return <span className={`num ${tone}`}>{formatUsdMicro(big, { sign, compact })}</span>;
}

function buildHref(base: Record<string, string | undefined>, extra: Record<string, string | undefined> = {}): string {
  const merged = { ...base, ...extra };
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(merged)) if (v !== undefined && v !== "") sp.set(k, v);
  const s = sp.toString();
  return s ? `?${s}` : "";
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------
export function OverviewTab({ overview, metrics }: { overview: Overview; metrics: Metrics }) {
  const m = overview.metrics;
  const cov = overview.coverage;
  const copyScore = overview.scores.find((s) => s.name === "copyTrading");
  const skillScore = overview.scores.find((s) => s.name === "tradingSkill");
  const sim = (overview.simulation ?? null) as StoredSimulation | null;
  const frontier = (overview.delaySweep ?? []) as DelaySweepPoint[];
  const equityPoints = metrics.equityCurve.map((p) => ({ ts: p.ts, value: Number(BigInt(p.realizedMicro)) / 1e6 }));

  return (
    <div className="space-y-4">
      {!m || !cov ? (
        <EmptyState title="Analytics snapshot missing">This wallet has no computed analytics yet. Use Force refresh.</EmptyState>
      ) : (
        <>
          {/* Recommendation & headline scores */}
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
            <Card
              title="Explainable scores"
              subtitle={
                <>
                  Formula <span className="num">{metrics.formulaVersion}</span> · profile{" "}
                  <span className="text-ink">{metrics.profile.name}</span> ({metrics.profile.id}) · computed{" "}
                  {formatDateTime(Math.floor(new Date(metrics.analyticsComputedAt).getTime() / 1000))}
                </>
              }
            >
              <div className="flex flex-wrap items-center gap-5">
                <div className="flex items-center gap-3.5">
                  <ScoreRing score={copyScore?.score ?? 0} size={76} label="COPY" />
                  <div>
                    <div className="label">Copy Trading score</div>
                    <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                      <Badge tone="info">{copyScore?.band || overview.recommendation?.label || "—"}</Badge>
                      {copyScore && <ConfidenceBadge confidence={copyScore.confidence} />}
                    </div>
                    <div className="text-[11px] text-muted mt-1.5 max-w-[260px] leading-snug">
                      Historical performance ranking is reported separately as Trading Skill ({Math.round(skillScore?.score ?? 0)}). Copyability also accounts for
                      execution, risk, automation and data confidence.
                    </div>
                  </div>
                </div>
                <div className="min-w-[190px] flex-1 border-l border-line pl-5 space-y-1.5">
                  {overview.recommendation && (
                    <>
                      <div className="label">Screening recommendation</div>
                      <div className="text-[14px] font-semibold text-ink">{overview.recommendation.label}</div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <ConfidenceBadge confidence={overview.recommendation.confidence} />
                        <span className="num text-[11px] text-muted">confidence {Math.round(overview.recommendation.confidenceScore)}/100</span>
                      </div>
                      <div className="text-[10.5px] text-faint leading-snug">
                        Informational screening label for paper tracking only — not financial advice and not an order instruction.
                      </div>
                    </>
                  )}
                </div>
              </div>
              {m.winRateNote && <div className="mt-3 text-[11px] text-warning/90 leading-snug">{m.winRateNote}</div>}
              {m.profitFactorNote && <div className="mt-1 text-[11px] text-warning/90 leading-snug">{m.profitFactorNote}</div>}
            </Card>

            <Card title="Data quality & freshness" subtitle="Coverage, completeness and provider provenance for this wallet.">
              <div className="grid grid-cols-2 gap-x-4">
                <KV k="Freshness" v={<FreshnessBadge freshness={overview.freshness} />} />
                <KV k="Coverage" v={<CoverageBadge pct={cov.coveragePct} />} />
                <KV k="PnL completeness" v={<Badge tone={cov.pnlCompleteness === "complete" ? "positive" : cov.pnlCompleteness === "partial" ? "warning" : "negative"}>{cov.pnlCompleteness}</Badge>} />
                <KV k="Signature coverage" v={<span className="num">{formatRate(cov.signatureCoverage)}</span>} />
                <KV k="Classification rate" v={<span className="num">{formatRate(cov.classificationRate)}</span>} />
                <KV k="Price at trades" v={<span className="num">{formatRate(cov.priceCoverageAtTrades)}</span>} />
                <KV k="Events stored" v={<span className="num">{cov.eventsStored} ({cov.tradeEvents} trades)</span>} />
                <KV k="Signatures inspected" v={<span className="num">{cov.signaturesInspected}</span>} />
                <KV k="Unknown-basis events" v={<span className="num">{cov.unknownBasisEventCount}</span>} />
                <KV k="Source" v={<span className="text-[11.5px]">{cov.source}</span>} />
              </div>
              {cov.notes.length > 0 && (
                <ul className="mt-3 space-y-1 text-[11px] text-muted list-disc pl-4">
                  {cov.notes.map((n, i) => (
                    <li key={i}>{n}</li>
                  ))}
                </ul>
              )}
              {cov.missingRanges.length > 0 && (
                <div className="mt-2.5 rounded border border-warning/30 bg-warning/5 px-2.5 py-2 text-[11px] text-warning">
                  {cov.missingRanges.length} missing range(s) reported by the provider — metrics below are partial for those periods.
                </div>
              )}
              {overview.recommendation && (
                <p className="mt-3 text-[10.5px] text-faint leading-relaxed">
                  Data Confidence is part of every score: low coverage or unknown-basis inventory caps or discounts scores rather than hiding them.
                </p>
              )}
            </Card>
          </div>

          {/* Metrics */}
          <div className="grid gap-2.5 grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
            <Stat
              label="Verified realized PnL"
              value={<Pnl value={m.realizedPnlMicro} />}
              tone={BigInt(m.realizedPnlMicro) > 0n ? "positive" : BigInt(m.realizedPnlMicro) < 0n ? "negative" : "neutral"}
              sub="FIFO known-basis lots, net of fees"
            />
            <Stat
              label="Unrealized PnL"
              value={<Pnl value={m.unrealizedPnlMicro} />}
              tone={m.unrealizedPnlMicro ? (BigInt(m.unrealizedPnlMicro) > 0n ? "positive" : BigInt(m.unrealizedPnlMicro) < 0n ? "negative" : "neutral") : "neutral"}
              sub="Open positions at latest observed price"
            />
            <Stat label="Uncertain realized" value={<Pnl value={m.uncertainRealizedMicro} />} sub="Proceeds from unknown-basis inventory — excluded from verified PnL" />
            <Stat label="ROI on capital deployed" value={formatPct(m.roiOnDeployed)} sub={`Deployed ${formatUsdMicro(m.capitalDeployedMicro, { compact: true })}`} />
            <Stat label="ROI on peak capital" value={formatPct(m.roiOnPeakCapital)} sub={`Peak ${formatUsdMicro(m.peakCapitalMicro, { compact: true })}`} />
            <Stat label="Fees" value={<Pnl value={m.feesMicro} compact sign={false} />} sub="Attributable buy/sell fees" />
            <Stat label="Win rate" value={formatRate(m.winRate)} sub={`${m.winningTrades}W / ${m.losingTrades}L of ${m.closedTrades} closed trades`} />
            <Stat label="Profit factor" value={formatMultiple(m.profitFactor)} sub={m.profitFactorReliable ? `Gross +${formatUsdMicro(m.grossProfitMicro, { compact: true })} / −${formatUsdMicro(m.grossLossMicro, { compact: true })}` : "Not shown as reliable — sample too small"} />
            <Stat label="Max drawdown" value={formatPct(m.maxDrawdownPct)} sub={`${formatUsdMicro(m.maxDrawdownMicro, { compact: true })} peak-to-trough realized`} />
            <Stat label="Closed trades" value={m.closedTrades} sub={`${m.openPositions} open position(s) · ${m.tradeCount} trades`} />
            <Stat label="Avg holding time" value={formatCompactDuration(m.avgHoldingSeconds)} sub={`Median ${formatCompactDuration(m.medianHoldingSeconds)}`} />
            <Stat label="Expectancy / trade" value={<Pnl value={m.expectancyMicro} />} sub={`Avg win ${formatUsdMicro(m.avgWinMicro, { compact: true })} · avg loss ${formatUsdMicro(m.avgLossMicro, { compact: true })}`} />
          </div>

          <div className="grid gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
            <Card
              title="Realized equity curve"
              subtitle="Cumulative verified realized PnL (known-basis FIFO, net of fees) at each trade event. Unrealized marks are not drawn here."
            >
              <LineChart
                points={equityPoints}
                baseline={0}
                title="Cumulative realized PnL (USD)"
                rangeLabel={metrics.equityCurve.length > 0 ? `${formatDateTime(metrics.equityCurve[0]!.ts)} → ${formatDateTime(metrics.equityCurve[metrics.equityCurve.length - 1]!.ts)}` : undefined}
                yFormat={(v) => formatUsdMicro(Math.round(v * 1e6), { compact: true, sign: false })}
                xFormat={(ts) => new Date(ts * 1000).toISOString().slice(5, 10)}
                color="#cbff8c"
                fill="rgba(203,255,140,0.08)"
                emptyLabel="No priced trade events to plot yet."
              />
            </Card>

            <div className="space-y-4">
              <Card title="Behavioral archetype" subtitle="Heuristic classification from trade timing, sizing, frequency and token diversity.">
                <div className="flex flex-wrap items-center gap-2">
                  <ArchetypeBadge archetype={overview.behavior?.archetype ?? "unknown"} />
                  <Badge tone="neutral">confidence {Math.round((overview.behavior?.archetypeConfidence ?? 0) * 100)}%</Badge>
                  {(overview.behavior?.tags ?? []).map((t) => (
                    <Badge key={t} tone="neutral">{t}</Badge>
                  ))}
                </div>
                {overview.behavior && (
                  <div className="grid grid-cols-2 gap-x-4 mt-3">
                    <KV k="Trades / day" v={<span className="num">{overview.behavior.tradesPerDay.toFixed(2)}</span>} />
                    <KV k="Active days" v={<span className="num">{overview.behavior.activeDays}</span>} />
                    <KV k="Distinct tokens" v={<span className="num">{overview.behavior.distinctTokens}</span>} />
                    <KV k="Distinct DEXes" v={<span className="num">{overview.behavior.distinctDexes}</span>} />
                    <KV k="Buy share" v={<span className="num">{formatRate(overview.behavior.buyShare)}</span>} />
                    <KV k="Trades under 60s hold" v={<span className="num">{formatRate(overview.behavior.tradesUnder60sShare)}</span>} />
                    <KV k="Median trade size" v={<span className="num">{formatUsdMicro(overview.behavior.medianTradeSizeMicro, { compact: true })}</span>} />
                    <KV k="Early launches" v={<span className="num">{overview.behavior.earlyLaunchCount}</span>} />
                  </div>
                )}
                <p className="text-[10.5px] text-faint mt-2.5 leading-snug">
                  Archetypes are descriptive tags, not verdicts about identity or intent. Bot/automation evidence lowers copyability when a reactive strategy could not be followed.
                </p>
              </Card>

              <Card
                title="Paper-copy simulation (stored snapshot)"
                subtitle={sim ? `Stored snapshot · simulator ${sim.simulatorVersion} · params ${sim.paramsHash.slice(0, 12)}…` : "No simulation snapshot stored."}
                right={<InlineLink href={`/paper?wallet=${overview.wallet.address}`} className="text-[11.5px]">Run custom →</InlineLink>}
              >
                {!sim ? (
                  <p className="text-[12px] text-muted">No simulation was stored with this score snapshot.</p>
                ) : (
                  <>
                    <div className="grid grid-cols-3 gap-2">
                      <Stat label="Sim net ROI" value={formatPct(sim.roiPct, { sign: true })} tone={sim.roiPct > 0 ? "positive" : sim.roiPct < 0 ? "negative" : "neutral"} />
                      <Stat label="Sim net PnL" value={<Pnl value={sim.netPnlMicro} />} />
                      <Stat label="Closed / filled" value={`${sim.closedTrades} / ${sim.filled}`} sub={`${sim.rejected} rejected · ${sim.missed} missed · ${sim.failed} failed · ${sim.partial} partial`} />
                    </div>
                    <div className="grid grid-cols-2 gap-x-4 mt-3">
                      <KV k="Starting equity" v={<span className="num">{formatUsdMicro(sim.startingBalanceMicro, { compact: true })}</span>} />
                      <KV k="Ending equity" v={<span className="num">{formatUsdMicro(sim.endingEquityMicro, { compact: true })}</span>} />
                      <KV k="Attempted orders" v={<span className="num">{sim.attempted}</span>} />
                      <KV k="Unexitable positions" v={<span className="num">{sim.unexitablePositions}</span>} />
                      <KV k="Params hash" v={<span className="num text-[10.5px] break-all">{sim.paramsHash.slice(0, 18)}…</span>} />
                      <KV k="Fee / slippage detail" v={<span className="text-[10.5px] text-muted">not kept in the compact score snapshot — re-run in Paper Trading for dollar detail.</span>} />
                    </div>
                    {frontier.length > 0 && (
                      <div className="mt-3">
                        <div className="label mb-1.5">Entry-delay sensitivity</div>
                        <div className="flex flex-wrap gap-1.5">
                          {frontier.map((p) => (
                            <span key={p.delaySec} className="rounded border border-line bg-bg px-2 py-1 text-[10.5px] num">
                              <span className="text-faint">{p.delaySec}s</span>{" "}
                              <span className={p.roiPct > 0 ? "text-positive" : p.roiPct < 0 ? "text-negative" : "text-muted"}>{formatPct(p.roiPct, { sign: true })}</span>
                              <span className="text-faint"> · {p.filledBuys}/{p.attemptedBuys} filled</span>
                            </span>
                          ))}
                        </div>
                        <p className="text-[10.5px] text-faint mt-1.5 leading-snug">
                          Re-running the same simulator with longer detection/execution delays shows how quickly copyable edge decays once stale entries can no longer fill.
                        </p>
                      </div>
                    )}
                  </>
                )}
              </Card>
            </div>
          </div>

          {/* Score explainability */}
          <Card title="All eight scores with components & explanations" subtitle="Every score is a deterministic weighted formula (no LLM). Low-confidence inputs cap or discount the result and are shown explicitly." padded={false}>
            <div className="px-4 pb-4 grid gap-3 lg:grid-cols-2">
              {overview.scores.map((s) => (
                <div key={s.name} className="rounded-md border border-line bg-bg/60 px-3.5 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[13px] font-semibold text-ink">{s.label}</span>
                        <Badge tone="neutral">{s.band.replace(/_/g, " ")}</Badge>
                        <ConfidenceBadge confidence={s.confidence} />
                      </div>
                      <div className="text-[10.5px] text-faint mt-1 num">
                        {s.formulaVersion}
                        {s.rawScore !== null && s.rawScore !== undefined ? ` · raw ${Math.round(s.rawScore)}` : ""}
                        {s.adjustment ? ` · adjustment ${s.adjustment}` : ""}
                      </div>
                    </div>
                    <div className="text-right shrink-0 flex items-center gap-2">
                      <div className="w-[92px]"><ScoreBar score={s.score} /></div>
                    </div>
                  </div>
                  {s.capsApplied.length > 0 && (
                    <div className="mt-2 rounded border border-warning/30 bg-warning/5 px-2 py-1 text-[10.5px] text-warning leading-snug">
                      Cap applied: {s.capsApplied.join("; ")}
                    </div>
                  )}
                  {s.components.length > 0 && (
                    <div className="mt-2.5">
                      <div className="label mb-1">Components</div>
                      <ul className="space-y-1">
                        {s.components.map((c) => (
                          <li key={c.key} className="grid grid-cols-[minmax(90px,150px)_1fr_auto] items-center gap-2 text-[11px]">
                            <span className="text-muted truncate" title={c.label}>{c.label}</span>
                            <span className="h-[5px] rounded-full bg-elevated overflow-hidden">
                              <span className="block h-full rounded-full bg-info/80" style={{ width: `${Math.max(0, Math.min(100, c.normalized))}%` }} />
                            </span>
                            <span className="num text-faint text-[10.5px] whitespace-nowrap" title={c.evidence}>
                              ×{(c.weight * 100).toFixed(0)}% → {c.contribution.toFixed(1)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <div className="mt-2.5 grid gap-1.5 text-[11px] leading-snug">
                    {s.explanation.positives.length === 0 && s.explanation.negatives.length === 0 && s.explanation.whatWouldChange.length === 0 ? (
                      <span className="text-faint">No explanation entries recorded.</span>
                    ) : (
                      <>
                        {s.explanation.positives.map((t, i) => (
                          <div key={`p${i}`} className="flex gap-1.5 text-positive/90"><PlusCircle size={11} className="mt-[2px] shrink-0" /><span>{t}</span></div>
                        ))}
                        {s.explanation.negatives.map((t, i) => (
                          <div key={`n${i}`} className="flex gap-1.5 text-warning/90"><MinusCircle size={11} className="mt-[2px] shrink-0" /><span>{t}</span></div>
                        ))}
                        {s.explanation.whatWouldChange.map((t, i) => (
                          <div key={`w${i}`} className="flex gap-1.5 text-muted"><ArrowRight size={11} className="mt-[2px] shrink-0 text-faint" /><span>{t}</span></div>
                        ))}
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </Card>

          <div className="grid gap-4 lg:grid-cols-3">
            <Card title="PnL by token" subtitle="Realized PnL, trades and volume.">
              <HBars
                items={metrics.pnlByToken.map((b) => ({ label: `$${b.label || b.key.slice(0, 5)}`, value: Number(BigInt(b.realizedPnlMicro)) / 1e6, sub: `${b.trades} trades`, title: `${formatUsdMicro(b.realizedPnlMicro, { sign: true })} · volume ${formatUsdMicro(b.volumeMicro, { compact: true })}` }))}
                format={(v) => formatUsdMicro(Math.round(v * 1e6), { compact: true, sign: true })}
                emptyLabel="No token PnL yet."
              />
            </Card>
            <Card title="PnL by DEX" subtitle="Where the realized PnL was generated.">
              <HBars
                items={metrics.pnlByDex.map((b) => ({ label: b.label || b.key, value: Number(BigInt(b.realizedPnlMicro)) / 1e6, sub: `${b.trades} trades` }))}
                format={(v) => formatUsdMicro(Math.round(v * 1e6), { compact: true, sign: true })}
                emptyLabel="No DEX PnL yet."
              />
            </Card>
            <Card title="PnL by period" subtitle="Realized PnL grouped by calendar period (UTC).">
              <HBars
                items={metrics.pnlByPeriod.map((b) => ({ label: b.label, value: Number(BigInt(b.realizedPnlMicro)) / 1e6, sub: `${b.trades} trades` }))}
                format={(v) => formatUsdMicro(Math.round(v * 1e6), { compact: true, sign: true })}
                emptyLabel="No period PnL yet."
              />
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Concentration & risk notes" subtitle="Concentration is descriptive; high concentration lowers Risk Management.">
              <div className="grid grid-cols-2 gap-x-4">
                <KV k="Top token profit share" v={<span className="num">{formatRate(m.concentration.topTokenProfitShare)}</span>} />
                <KV k="Top token volume share" v={<span className="num">{formatRate(m.concentration.topTokenVolumeShare)}</span>} />
                <KV k="Token HHI" v={<span className="num">{m.concentration.tokenHhi.toFixed(3)}</span>} />
                <KV k="Distinct tokens" v={<span className="num">{m.concentration.distinctTokens}</span>} />
                <KV k="Max consecutive wins" v={<span className="num">{m.maxConsecutiveWins}</span>} />
                <KV k="Max consecutive losses" v={<span className="num">{m.maxConsecutiveLosses}</span>} />
                <KV k="Avg MFE / MAE" v={<span className="num">{formatPct(m.avgMfePct)} / {formatPct(m.avgMaePct)}</span>} />
                <KV k="Avg capture ratio" v={<span className="num">{formatRate(m.avgCaptureRatio)}</span>} />
                <KV k="Trades per day" v={<span className="num">{m.tradesPerDay !== null ? m.tradesPerDay.toFixed(2) : "—"}</span>} />
                <KV k="Unknown-basis events" v={<span className="num">{m.unknownBasisEvents}</span>} />
              </div>
              <div className="mt-3 rounded border border-line bg-bg px-3 py-2 text-[11px] text-muted leading-relaxed">
                <span className="text-ink font-medium">PnL treatment: </span>
                {metrics.pnlTreatment.policy}
              </div>
            </Card>

            <Card title="Coverage detail" subtitle="Coverage and completeness are first-class outputs, not hidden assumptions.">
              <div className="grid grid-cols-2 gap-x-4">
                <KV k="Window" v={<span className="num text-[11px]">{formatDateTime(cov.firstIndexedTs)} → {formatDateTime(cov.lastIndexedTs)}</span>} />
                <KV k="Price history coverage" v={<span className="num">{formatRate(cov.priceHistoryCoverage)}</span>} />
                <KV k="Non-trade events" v={<span className="num">{cov.nonTradeEvents}</span>} />
                <KV k="Provider truncated" v={<Badge tone={cov.providerTruncated ? "warning" : "positive"}>{cov.providerTruncated ? "yes" : "no"}</Badge>} />
                <KV k="Data source" v={<span>{overview.dataSourceLabel}</span>} />
                <KV k="Analytics version" v={<span className="num">{overview.analyticsVersion ?? "—"}</span>} />
              </div>
              <p className="mt-2 text-[11px] text-muted leading-relaxed">
                Coverage is a weighted composite (signature coverage, classification, price availability, unknown-basis penalty). Full details in{" "}
                <InlineLink href={`/wallets/${overview.wallet.address}?tab=activity`}>Activity</InlineLink> and the methodology drawer below.
              </p>
              <div className="mt-3">
                <Methodology
                  title="Methodology & limitations (wallet analysis)"
                  items={[
                    "FIFO unified lots. Buys add lots at (token cost + attributable buy fee); sells consume oldest lots first and realize PnL only for known-basis quantity.",
                    "Transferred-in, airdropped or minted tokens carry unknown cost basis. Selling them moves proceeds into uncertainRealizedMicro, excluded from verified realized PnL.",
                    "A closed trade = one sell event's matched known-basis slices. Partial exits from the same position appear as separate closed trades (win rate uses these).",
                    "ROI denominators are capital deployed and peak capital, not an assumed fixed account size. Max drawdown is measured on the realized equity curve.",
                    "Scores are deterministic weighted formulas with caps and confidence discounts; they are research estimates, not guarantees or advice.",
                    "Synthetic fixture data is not live on-chain history and must never be presented as such.",
                  ]}
                  limitations={[
                    "Unobserved history (truncated providers, pre-indexing activity) can bias return and skill metrics.",
                    "Notional event values are estimates from observed pool prices, not execution prices.",
                    "Cluster membership and inferred relationships are probabilistic and carry alternative explanations.",
                  ]}
                />
              </div>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Performance
// ---------------------------------------------------------------------------
export function PerformanceTab({ metrics, overview }: { metrics: Metrics; overview: Overview }) {
  const m = metrics.metrics;
  const sim = (overview.simulation ?? null) as StoredSimulation | null;
  const frontier = (overview.delaySweep ?? []) as DelaySweepPoint[];
  return (
    <div className="space-y-4">
      {metrics.equityCurve.length > 0 ? (
        <Card title="Realized equity curve" subtitle="Verified realized PnL after fees (known-basis FIFO). Unrealized marks are excluded from this curve.">
          <LineChart
            points={metrics.equityCurve.map((p) => ({ ts: p.ts, value: Number(BigInt(p.realizedMicro)) / 1e6 }))}
            baseline={0}
            title="Cumulative realized PnL (USD)"
            rangeLabel={`${formatDateTime(metrics.equityCurve[0]!.ts)} → ${formatDateTime(metrics.equityCurve[metrics.equityCurve.length - 1]!.ts)}`}
            yFormat={(v) => formatUsdMicro(Math.round(v * 1e6), { compact: true, sign: false })}
            xFormat={(ts) => new Date(ts * 1000).toISOString().slice(5, 10)}
            color="#cbff8c"
            fill="rgba(203,255,140,0.08)"
          />
        </Card>
      ) : (
        <EmptyState title="No equity curve yet">No priced trade events were available for this wallet.</EmptyState>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Performance breakdown" subtitle={`Profile ${metrics.profile.name} · formula ${metrics.formulaVersion}`}>
          <div className="grid grid-cols-2 gap-x-4">
            <KV k="Verified realized PnL" v={<Pnl value={m.realizedPnlMicro} />} />
            <KV k="Unrealized PnL" v={<Pnl value={m.unrealizedPnlMicro} />} />
            <KV k="Total PnL (verified + unrealized)" v={<Pnl value={m.totalPnlMicro} />} />
            <KV k="Uncertain realized (excluded)" v={<Pnl value={m.uncertainRealizedMicro} />} />
            <KV k="Gross profit" v={<span className="num text-positive">{formatUsdMicro(m.grossProfitMicro, { compact: true })}</span>} />
            <KV k="Gross loss" v={<span className="num text-negative">{formatUsdMicro(m.grossLossMicro, { compact: true })}</span>} />
            <KV k="Net PnL" v={<Pnl value={m.netPnlMicro} />} />
            <KV k="Fees" v={<span className="num">{formatUsdMicro(m.feesMicro, { compact: true })}</span>} />
            <KV k="Capital deployed" v={<span className="num">{formatUsdMicro(m.capitalDeployedMicro, { compact: true })}</span>} />
            <KV k="Peak capital" v={<span className="num">{formatUsdMicro(m.peakCapitalMicro, { compact: true })}</span>} />
            <KV k="ROI on deployed" v={<span className="num">{formatPct(m.roiOnDeployed)}</span>} />
            <KV k="ROI on peak capital" v={<span className="num">{formatPct(m.roiOnPeakCapital)}</span>} />
            <KV k="Win rate" v={<span className="num">{formatRate(m.winRate)}</span>} />
            <KV k="Profit factor" v={<span className="num">{formatMultiple(m.profitFactor)}</span>} />
            <KV k="Payoff ratio" v={<span className="num">{formatMultiple(m.payoffRatio)}</span>} />
            <KV k="Expectancy" v={<Pnl value={m.expectancyMicro} />} />
            <KV k="Avg win / avg loss" v={<span className="num">{formatUsdMicro(m.avgWinMicro, { compact: true })} / {formatUsdMicro(m.avgLossMicro, { compact: true })}</span>} />
            <KV k="Median win / median loss" v={<span className="num">{formatUsdMicro(m.medianWinMicro, { compact: true })} / {formatUsdMicro(m.medianLossMicro, { compact: true })}</span>} />
            <KV k="Avg holding" v={<span className="num">{formatDuration(m.avgHoldingSeconds)}</span>} />
            <KV k="Median holding" v={<span className="num">{formatDuration(m.medianHoldingSeconds)}</span>} />
            <KV k="Max drawdown" v={<span className="num text-negative">{formatUsdMicro(m.maxDrawdownMicro, { compact: true })} ({formatPct(m.maxDrawdownPct)})</span>} />
            <KV k="Avg trade size" v={<span className="num">{formatUsdMicro(m.avgTradeSizeMicro, { compact: true })}</span>} />
            <KV k="Avg MFE / MAE" v={<span className="num">{formatPct(m.avgMfePct)} / {formatPct(m.avgMaePct)}</span>} />
            <KV k="Avg capture ratio" v={<span className="num">{formatRate(m.avgCaptureRatio)}</span>} />
          </div>
          {m.winRateNote && <div className="mt-3 text-[11px] text-warning/90">{m.winRateNote}</div>}
          {m.profitFactorNote && <div className="mt-1 text-[11px] text-warning/90">{m.profitFactorNote}</div>}
        </Card>

        <div className="space-y-4">
          <Card title="PnL attribution" subtitle="Realized PnL by token, DEX and period.">
            <div className="space-y-4">
              <div>
                <div className="label mb-1.5">By token</div>
                <HBars
                  items={metrics.pnlByToken.map((b) => ({ label: `$${b.label || b.key.slice(0, 5)}`, value: Number(BigInt(b.realizedPnlMicro)) / 1e6, sub: `${b.trades}` }))}
                  format={(v) => formatUsdMicro(Math.round(v * 1e6), { compact: true, sign: true })}
                  emptyLabel="No token PnL"
                />
              </div>
              <div>
                <div className="label mb-1.5">By DEX</div>
                <HBars
                  items={metrics.pnlByDex.map((b) => ({ label: b.label || b.key, value: Number(BigInt(b.realizedPnlMicro)) / 1e6, sub: `${b.trades}` }))}
                  format={(v) => formatUsdMicro(Math.round(v * 1e6), { compact: true, sign: true })}
                  emptyLabel="No DEX PnL"
                />
              </div>
              <div>
                <div className="label mb-1.5">By period</div>
                <HBars
                  items={metrics.pnlByPeriod.map((b) => ({ label: b.label, value: Number(BigInt(b.realizedPnlMicro)) / 1e6, sub: `${b.trades}` }))}
                  format={(v) => formatUsdMicro(Math.round(v * 1e6), { compact: true, sign: true })}
                  emptyLabel="No period PnL"
                />
              </div>
            </div>
          </Card>

          <Card title="Entry-delay sensitivity (copyability)" subtitle="How the stored simulation's return changes when the same calls are followed with longer delays.">
            {frontier.length === 0 ? (
              <p className="text-[12px] text-muted">No delay sweep was stored with the latest score snapshot.</p>
            ) : (
              <>
                <LineChart
                  points={frontier.map((p, i) => ({ ts: i, value: p.roiPct }))}
                  baseline={0}
                  height={150}
                  xFormat={(i) => `${frontier[Math.round(i)]?.delaySec ?? 0}s`}
                  yFormat={(v) => `${v.toFixed(1)}%`}
                  title="Simulated net ROI by entry delay"
                  color="#c0e8f9"
                  fill="rgba(192,232,249,0.08)"
                />
                <div className="mt-2">
                  <DataTable
                    compact
                    rows={frontier}
                    rowKey={(p) => String(p.delaySec)}
                    columns={[
                      { key: "delay", header: "Delay", align: "right", render: (p) => <span className="num">{p.delaySec}s</span> },
                      { key: "roi", header: "Net ROI", align: "right", render: (p) => <span className={`num ${p.roiPct > 0 ? "text-positive" : p.roiPct < 0 ? "text-negative" : ""}`}>{formatPct(p.roiPct, { sign: true })}</span> },
                      { key: "pnl", header: "Net PnL", align: "right", render: (p) => <Pnl value={p.netPnlMicro} /> },
                      { key: "buys", header: "Filled / attempted", align: "right", render: (p) => <span className="num text-muted">{p.filledBuys}/{p.attemptedBuys}</span> },
                      { key: "missed", header: "Missed", align: "right", render: (p) => <span className="num text-warning">{p.missedBuys}</span> },
                    ]}
                  />
                </div>
                {sim && (
                  <p className="text-[11px] text-muted mt-2 leading-relaxed">
                    Stored simulation snapshot (simulator {sim.simulatorVersion}, params {sim.paramsHash.slice(0, 12)}…): net ROI {formatPct(sim.roiPct, { sign: true })}, net PnL {formatUsdMicro(sim.netPnlMicro, { sign: true })},{" "}
                    {sim.closedTrades} closed trade(s), {sim.unexitablePositions} unexitable position(s), {sim.attempted} attempted order(s). Fee, slippage, price-impact and per-trade detail is not
                    kept in this compact score snapshot — re-run the wallet in Paper Trading to inspect the full trade ledger.
                  </p>
                )}
              </>
            )}
          </Card>
        </div>
      </div>

      <Card title="Score snapshot history" subtitle="Recent persisted score snapshots for this wallet across profiles (newest first, max 10)." padded={false}>
        <div className="px-4 pb-3">
          {metrics.history.length === 0 ? (
            <EmptyState title="No snapshot history" />
          ) : (
            <DataTable
              compact
              rows={metrics.history}
              rowKey={(h) => h.snapshotId}
              columns={[
                { key: "at", header: "Computed", render: (h) => <span className="num text-[11px]">{formatDateTime(h.computedAt)}</span> },
                { key: "profile", header: "Profile", render: (h) => <Badge tone="neutral">{h.profileId}</Badge> },
                { key: "formula", header: "Formula", render: (h) => <span className="num text-[10.5px] text-faint">{h.formulaVersion}</span> },
                { key: "copy", header: "Copy", align: "right", render: (h) => <ScorePill score={h.scores.copyTrading} /> },
                { key: "skill", header: "Skill", align: "right", render: (h) => <ScorePill score={h.scores.tradingSkill} /> },
                { key: "risk", header: "Risk", align: "right", render: (h) => <ScorePill score={h.scores.riskManagement} /> },
                { key: "early", header: "Early", align: "right", render: (h) => <ScorePill score={h.scores.earlyLaunch} /> },
                { key: "conf", header: "Data conf.", align: "right", render: (h) => <ScorePill score={h.scores.dataConfidence} /> },
                { key: "label", header: "Recommendation", render: (h) => <span className="text-[11px] text-muted">{h.recommendationLabel}</span> },
              ]}
            />
          )}
        </div>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Positions & trades
// ---------------------------------------------------------------------------
export function PositionsTab({
  address,
  result,
  status,
  outcome,
  sort,
  isFiltered,
}: {
  address: string;
  result: PositionsResult;
  status: string;
  outcome: string;
  sort: string;
  isFiltered: boolean;
}) {
  const base = { tab: "positions" };
  return (
    <div className="space-y-4">
      <Card
        title="Filters"
        subtitle="Positions are reconstructed per token with FIFO lots. Filters apply to positions; closed-trade history is filtered by token/date only."
      >
        <form method="get" action={`/wallets/${address}`} className="flex flex-wrap items-end gap-2.5">
          <input type="hidden" name="tab" value="positions" />
          <label className="flex flex-col gap-1 label">
            Status
            <select name="status" defaultValue={status} className="!text-[12px]">
              <option value="all">All</option>
              <option value="open">Open</option>
              <option value="closed">Closed</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 label">
            Outcome
            <select name="outcome" defaultValue={outcome} className="!text-[12px]">
              <option value="all">All</option>
              <option value="winning">Winning</option>
              <option value="losing">Losing</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 label">
            Sort
            <select name="sort" defaultValue={sort} className="!text-[12px]">
              <option value="last_activity_desc">Last activity</option>
              <option value="realized_desc">Realized PnL</option>
              <option value="first_entry_desc">First entry</option>
              <option value="cost_desc">Open cost basis</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 label">
            Token (mint or symbol)
            <input type="text" name="token" placeholder="e.g. alpha / mint" className="w-[150px] !text-[12px]" />
          </label>
          <button type="submit" className="rounded border border-info/40 bg-info/10 px-3 h-[30px] text-[12px] text-info font-medium cursor-pointer">Apply</button>
          <Link href={`/wallets/${address}?tab=positions`} className="rounded border border-line bg-elevated px-3 h-[30px] inline-flex items-center text-[12px] text-muted hover:text-ink">Reset</Link>
        </form>
      </Card>

      <div className="grid gap-2.5 grid-cols-2 lg:grid-cols-5">
        <Stat label="Open positions" value={result.summary.open} />
        <Stat label="Closed positions" value={result.summary.closed} />
        <Stat label="Verified realized PnL" value={<Pnl value={result.summary.totalRealizedPnlMicro} />} sub="excludes uncertain-basis proceeds" />
        <Stat label="Uncertain realized" value={<Pnl value={result.summary.uncertainRealizedMicro} />} sub="unknown-basis inventory sales" />
        <Stat label="Unrealized PnL" value={<Pnl value={result.summary.totalUnrealizedPnlMicro} />} sub="at latest observed pool price" />
      </div>

      <Notice tone="neutral" title="PnL treatment">
        {result.pnlTreatment.policy} Verified realized {formatUsdMicro(result.pnlTreatment.verifiedRealizedMicro, { sign: true })}, uncertain realized{" "}
        {formatUsdMicro(result.pnlTreatment.uncertainRealizedMicro, { sign: true })}, unrealized {formatUsdMicro(result.pnlTreatment.unrealizedMicro, { sign: true })}.
      </Notice>

      <Card
        title={`Positions (${result.items.length} of ${result.total})`}
        subtitle="Per-token FIFO inventory with open qty, cost basis, realized/unrealized PnL and flags."
        padded={false}
      >
        <div className="px-4 pb-3">
          {result.items.length === 0 ? (
            <EmptyState title={isFiltered ? "No positions match these filters" : "No positions reconstructed for this wallet"} />
          ) : (
            <DataTable
              rows={result.items}
              rowKey={(p) => p.mint}
              columns={[
                {
                  key: "token",
                  header: "Token",
                  render: (p) => (
                    <div className="min-w-0">
                      <Link href={`/tokens/${p.mint}`} className="text-ink hover:text-info font-medium">${p.symbol}</Link>
                      <div className="text-[10px] text-faint truncate max-w-[130px]">{p.name}</div>
                    </div>
                  ),
                },
                { key: "status", header: "Status", render: (p) => <Badge tone={p.status === "open" ? "info" : "neutral"}>{p.status}</Badge> },
                {
                  key: "qty",
                  header: "Open qty",
                  align: "right",
                  render: (p) => (
                    <div>
                      <span className="num">{formatTokenAmount(p.openQtyRaw, p.token.decimals)}</span>
                      {p.unknownBasisQtyRaw !== "0" && <div className="text-[10px] text-warning num">+{formatTokenAmount(p.unknownBasisQtyRaw, p.token.decimals)} unknown basis</div>}
                    </div>
                  ),
                },
                { key: "avg", header: "Avg entry / exit", align: "right", render: (p) => <span className="num text-[11px] text-muted">{p.averageEntryPrice ? `$${Number(p.averageEntryPrice).toPrecision(4)}` : "—"} / {p.averageExitPrice ? `$${Number(p.averageExitPrice).toPrecision(4)}` : "—"}</span> },
                { key: "cost", header: "Open cost", align: "right", render: (p) => <span className="num">{formatUsdMicro(p.costBasisOpenMicro, { compact: true })}</span> },
                { key: "realized", header: "Realized PnL", align: "right", render: (p) => <Pnl value={p.realizedPnlMicro} /> },
                { key: "uncertain", header: "Uncertain", align: "right", render: (p) => <Pnl value={p.uncertainRealizedPnlMicro} /> },
                { key: "unrealized", header: "Unrealized", align: "right", render: (p) => (p.unrealizedPnlMicro === null ? <span className="num text-warning text-[11px]">unpriced</span> : <Pnl value={p.unrealizedPnlMicro} />) },
                { key: "fees", header: "Fees", align: "right", render: (p) => <span className="num text-faint">{formatUsdMicro(p.feesMicro, { compact: true })}</span> },
                { key: "trades", header: "Trades", align: "right", render: (p) => <span className="num text-muted">{p.tradeCount} <span className="text-faint">({p.closedTradeCount} closed)</span></span> },
                { key: "holding", header: "Last activity", align: "right", render: (p) => <span className="num text-[11px] text-faint">{formatDateTime(p.lastActivityTs)}</span> },
                { key: "flags", header: "Flags", render: (p) => <RiskFlagList flags={p.flags} max={2} /> },
              ]}
            />
          )}
          {result.nextCursor && (
            <div className="mt-3">
              <Link
                href={`/wallets/${address}${buildHref(base, { status: status !== "all" ? status : undefined, outcome: outcome !== "all" ? outcome : undefined, sort: sort !== "last_activity_desc" ? sort : undefined, cursor: result.nextCursor })}`}
                className="inline-flex items-center gap-1 rounded border border-line bg-elevated px-3 py-1.5 text-[11.5px] text-muted hover:text-ink"
              >
                Next page <ArrowRight size={11} />
              </Link>
            </div>
          )}
          <div className="mt-2 text-[10.5px] text-faint leading-snug">
            PnL notes: {result.items[0]?.pnlTreatment ?? "Unrealized PnL marked at latest observed pool prices; realized PnL uses FIFO known-basis lots only."}
          </div>
        </div>
      </Card>

      <Card
        title={`Closed trades (${result.closedTrades.total})`}
        subtitle={result.closedTrades.note}
        padded={false}
      >
        <div className="px-4 pb-3">
          {result.closedTrades.items.length === 0 ? (
            <EmptyState title="No closed trades in this window" />
          ) : (
            <DataTable
              rows={result.closedTrades.items}
              rowKey={(t) => t.id}
              columns={[
                { key: "token", header: "Token", render: (t) => <span className="font-medium text-ink">${t.symbol}</span> },
                { key: "entry", header: "Entry", render: (t) => <span className="num text-[11px] text-muted">{formatDateTime(t.entryTs)}</span> },
                { key: "exit", header: "Exit", render: (t) => <span className="num text-[11px] text-muted">{formatDateTime(t.exitTs)}</span> },
                { key: "holding", header: "Held", align: "right", render: (t) => <span className="num text-muted">{formatCompactDuration(t.holdingSeconds)}</span> },
                { key: "entryPx", header: "Entry px", align: "right", render: (t) => <span className="num text-muted">${Number(t.entryPrice).toPrecision(4)}</span> },
                { key: "exitPx", header: "Exit px", align: "right", render: (t) => <span className="num text-muted">${Number(t.exitPrice).toPrecision(4)}</span> },
                { key: "cost", header: "Cost incl. fee", align: "right", render: (t) => <span className="num">{formatUsdMicro(t.costMicro, { compact: true })}</span> },
                { key: "proceeds", header: "Proceeds net", align: "right", render: (t) => <span className="num">{formatUsdMicro(t.proceedsMicro, { compact: true })}</span> },
                { key: "pnl", header: "PnL", align: "right", render: (t) => <Pnl value={t.pnlMicro} /> },
                { key: "ret", header: "Return", align: "right", render: (t) => <span className={`num ${t.returnPct >= 0 ? "text-positive" : "text-negative"}`}>{formatPct(t.returnPct, { sign: true })}</span> },
                { key: "mfe", header: "MFE / MAE", align: "right", render: (t) => <span className="num text-[11px] text-faint">{formatPct(t.mfePct)} / {formatPct(t.maePct)}</span> },
                { key: "dex", header: "DEX", render: (t) => <span className="text-[11px] text-muted">{t.dex ?? "—"}</span> },
                { key: "sig", header: "Sell sig", render: (t) => <span className="num text-[10px] text-faint" title={t.sellSignature}>{shortAddress(t.sellSignature, 5)}</span> },
              ]}
            />
          )}
          {result.closedTrades.total > result.closedTrades.items.length && (
            <div className="mt-2 text-[10.5px] text-faint">Showing the {result.closedTrades.items.length} most recent of {result.closedTrades.total} closed trades in this filter window.</div>
          )}
        </div>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------
export function TokensTab({ overview, positions }: { overview: Overview; positions: PositionsResult }) {
  const launches = overview.launches;
  return (
    <div className="space-y-4">
      <Card title={`Token inventory (${positions.items.length})`} subtitle="Every token touched by priced trading activity, with its reconstructed inventory state." padded={false}>
        <div className="px-4 pb-3">
          {positions.items.length === 0 ? (
            <EmptyState title="No token positions" />
          ) : (
            <DataTable
              rows={positions.items}
              rowKey={(p) => p.mint}
              columns={[
                {
                  key: "token",
                  header: "Token",
                  render: (p) => (
                    <div>
                      <Link href={`/tokens/${p.mint}`} className="text-ink hover:text-info font-medium">${p.symbol}</Link>
                      <div className="num text-[10px] text-faint">{shortAddress(p.mint, 6)}</div>
                    </div>
                  ),
                },
                { key: "status", header: "Status", render: (p) => <Badge tone={p.status === "open" ? "info" : "neutral"}>{p.status}</Badge> },
                { key: "bought", header: "Bought / sold", align: "right", render: (p) => <span className="num text-[11px] text-muted">{formatTokenAmount(p.totalBoughtRaw, p.token.decimals, true)} / {formatTokenAmount(p.totalSoldRaw, p.token.decimals, true)}</span> },
                { key: "open", header: "Open qty", align: "right", render: (p) => <span className="num">{formatTokenAmount(p.openQtyRaw, p.token.decimals)}</span> },
                { key: "entry", header: "First entry", align: "right", render: (p) => <span className="num text-[11px] text-faint">{formatDateTime(p.firstEntryTs)}</span> },
                { key: "pnl", header: "Realized", align: "right", render: (p) => <Pnl value={p.realizedPnlMicro} /> },
                { key: "unreal", header: "Unrealized", align: "right", render: (p) => (p.unrealizedPnlMicro === null ? <span className="text-faint">—</span> : <Pnl value={p.unrealizedPnlMicro} />) },
                { key: "flags", header: "Flags", render: (p) => <RiskFlagList flags={p.flags} max={2} /> },
              ]}
            />
          )}
        </div>
      </Card>

      <Card
        title={`Early-launch qualifications (${launches.filter((l) => l.isQualifying).length} qualifying of ${launches.length})`}
        subtitle="A launch qualifies when the wallet entered within the early window and inside the first-N-buyers threshold after pool readiness. Outcomes are observed price changes, not predictions."
        padded={false}
      >
        <div className="px-4 pb-3">
          {launches.length === 0 ? (
            <EmptyState title="No launch qualification records" />
          ) : (
            <DataTable
              rows={launches}
              rowKey={(l) => `${l.mint}:${l.firstEntryTs}`}
              columns={[
                {
                  key: "token",
                  header: "Token",
                  render: (l) => (
                    <Link href={`/tokens/${l.mint}`} className="text-ink hover:text-info font-medium">${l.symbol}</Link>
                  ),
                },
                { key: "qual", header: "Qualifies", render: (l) => (l.isQualifying ? <Badge tone="positive">qualifying</Badge> : <Badge tone="neutral">not qualifying</Badge>) },
                { key: "pool", header: "Pool ready", align: "right", render: (l) => <span className="num text-[11px] text-muted">{formatDateTime(l.poolReadyTime)}</span> },
                { key: "entry", header: "First entry", align: "right", render: (l) => <span className="num text-[11px] text-muted">{formatDateTime(l.firstEntryTs)}</span> },
                { key: "after", header: "After pool", align: "right", render: (l) => <span className="num">{l.minutesAfterPool.toFixed(1)}m</span> },
                { key: "entryPx", header: "Entry price", align: "right", render: (l) => <span className="num text-muted">{l.entryPriceUsd ? `$${Number(l.entryPriceUsd).toPrecision(4)}` : "—"}</span> },
                { key: "peak", header: "Peak multiple", align: "right", render: (l) => <span className="num">{formatMultiple(l.peakMultipleFromEntry)}</span> },
                { key: "change", header: "Change since entry", align: "right", render: (l) => <span className={`num ${(l.priceChangeSinceEntryPct ?? 0) > 0 ? "text-positive" : (l.priceChangeSinceEntryPct ?? 0) < 0 ? "text-negative" : "text-muted"}`}>{formatPct(l.priceChangeSinceEntryPct, { sign: true })}</span> },
                { key: "outcome", header: "Outcome", render: (l) => <LaunchOutcomeBadge outcome={l.outcome} /> },
                { key: "reason", header: "Reasoning", render: (l) => <span className="text-[11px] text-muted block max-w-[300px] whitespace-normal leading-snug">{l.reasoning}</span> },
              ]}
            />
          )}
        </div>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Relationships
// ---------------------------------------------------------------------------
export function RelationshipsTab({
  overview,
  graph,
}: {
  overview: Overview;
  graph: {
    nodes: Array<{ id: string; label: string; kind: string }>;
    edges: Array<{
      id: string;
      from: string;
      to: string;
      type: string;
      basis: string;
      valueMicro: string;
      observations: number;
      confidence: string;
      firstTs: number | null;
      lastTs: number | null;
      label: string;
      evidence: {
        recurrence: string;
        alternativeExplanations: string[];
        signatures: string[];
        summary: string;
      } | null;
    }>;
    clusters: Array<{ id: string; label: string; members: string[]; method: string; confidence: string; summary: string }>;
  };
}) {
  const network = overview.network;
  const labelOf = new Map(graph.nodes.map((n) => [n.id, n.label]));
  const relEdges = graph.edges.filter((e) => e.type !== "swap" && e.type !== "cluster_member");
  const direct = relEdges.filter((e) => e.basis === "direct");
  const inferred = relEdges.filter((e) => e.basis !== "direct");
  return (
    <div className="space-y-4">
      <div className="grid gap-2.5 grid-cols-2 lg:grid-cols-5">
        <Stat label="Relationships" value={network.relationshipCount} sub={`${network.directRelationshipCount} direct · ${network.inferredRelationshipCount} inferred`} />
        <Stat label="Distinct counterparties" value={network.distinctCounterparties} />
        <Stat label="Funding sources" value={network.fundingSourcesCount} sub={`${network.fundedWalletsCount} funded wallet(s)`} />
        <Stat label="Shared launches" value={network.sharedLaunchCount} sub="same-launch co-participation" />
        <Stat
          label="Cluster"
          value={overview.cluster ? overview.cluster.label : "None"}
          sub={overview.cluster ? `${overview.cluster.walletCount} wallet(s) · ${overview.cluster.method.replace(/_/g, " ")} · ${overview.cluster.confidence} confidence` : "No cluster assigned from indexed evidence"}
        />
      </div>

      <Notice tone="warning" title="Relationships are evidence, not identity proof">
        A shared funder, transfer or synchronized trade can reflect a shared exchange, custody service, airdrop or unrelated behaviour. Every inferred edge lists
        alternative explanations. Cluster membership is probabilistic and never proves common ownership or insider status.
      </Notice>

      {overview.cluster && (
        <Card title={`Cluster: ${overview.cluster.label}`} subtitle={overview.cluster.summary}>
          <div className="flex flex-wrap gap-2">
            {overview.cluster.members.map((m) => (
              <Link key={m} href={`/wallets/${m}`} className={`rounded border px-2 py-1 text-[11.5px] num ${m === overview.wallet.address ? "border-info/50 bg-info/10 text-info" : "border-line bg-bg text-muted hover:text-ink"}`}>
                {m === overview.wallet.address ? "This wallet" : shortAddress(m, 5)}
              </Link>
            ))}
          </div>
          <p className="text-[10.5px] text-faint mt-2.5">{overview.cluster.membershipNote}</p>
        </Card>
      )}

      <Card title={`Relationship edges (${relEdges.length})`} subtitle="Direct on-chain facts are separated from inferred behavioural/statistical edges. Open an edge for recurrence and alternative explanations." padded={false}>
        <div className="px-4 pb-3">
          {relEdges.length === 0 ? (
            <EmptyState title="No relationship edges found in the indexed neighborhood">
              Absence of evidence is not evidence of independence — the counterparties may simply not be indexed yet.
            </EmptyState>
          ) : (
            <ul className="divide-y divide-line-soft">
              {[...direct, ...inferred].map((e) => {
                const other = e.from === overview.wallet.address ? e.to : e.from;
                return (
                  <li key={e.id} className="py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={e.basis === "direct" ? "positive" : "warning"}>{e.basis === "direct" ? "Direct on-chain fact" : "Inferred"}</Badge>
                      <Badge tone="neutral">{e.type.replace(/_/g, " ")}</Badge>
                      <Badge tone={e.confidence === "high" ? "positive" : e.confidence === "medium" ? "info" : "neutral"}>{e.confidence} confidence</Badge>
                      <span className="num text-[11px] text-faint">{e.observations} observation(s)</span>
                      {e.valueMicro !== "0" && <span className="num text-[11px] text-faint">{formatUsdMicro(e.valueMicro, { compact: true })}</span>}
                      <span className="num text-[10.5px] text-faint ml-auto">{formatDateTime(e.firstTs)} → {formatDateTime(e.lastTs)}</span>
                    </div>
                    <div className="mt-1.5 text-[12px] text-ink">
                      {e.from === overview.wallet.address ? "→" : "←"}{" "}
                      {other.startsWith("token:") ? (
                        <Link href={`/tokens/${other.slice("token:".length)}`} className="text-info hover:underline">{labelOf.get(other) ?? other}</Link>
                      ) : (
                        <Link href={`/wallets/${other}`} className="text-info hover:underline">{labelOf.get(other) ?? shortAddress(other, 5)}</Link>
                      )}
                    </div>
                    <div className="text-[11px] text-muted mt-0.5 leading-snug">{e.label || e.evidence?.summary}</div>
                    {e.evidence && (
                      <details className="mt-1 text-[11px] text-muted">
                        <summary className="cursor-pointer text-faint hover:text-ink">Evidence details</summary>
                        <div className="mt-1 space-y-0.5 leading-snug">
                          <div>Recurrence: {e.evidence.recurrence}</div>
                          {e.evidence.signatures.length > 0 && (
                            <div className="break-all">Signatures ({e.evidence.signatures.length}): <span className="num">{e.evidence.signatures.slice(0, 4).join(", ")}{e.evidence.signatures.length > 4 ? "…" : ""}</span></div>
                          )}
                          {e.evidence.alternativeExplanations.length > 0 && (
                            <div><span className="text-warning/80">Alternative explanations:</span> {e.evidence.alternativeExplanations.join("; ")}</div>
                          )}
                        </div>
                      </details>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Card>

      <div className="text-[11px] text-muted">
        Open the <InlineLink href={`/wallets/${overview.wallet.address}?tab=bubble`}>Bubble Map</InlineLink> for the interactive graph with depth, edge-type, date and value filters.
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Activity
// ---------------------------------------------------------------------------
export function ActivityTab({
  address,
  result,
  group,
}: {
  address: string;
  result: EventsResult;
  group: string;
}) {
  const groups: Array<{ key: string; label: string }> = [
    { key: "all", label: "All events" },
    { key: "trade", label: "Trades" },
    { key: "transfer", label: "Transfers & airdrops" },
    { key: "liquidity", label: "Liquidity (excluded)" },
    { key: "other", label: "Other" },
  ];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-1.5">
        {groups.map((g) => (
          <Link
            key={g.key}
            href={`/wallets/${address}?tab=activity&group=${g.key}`}
            className={`rounded border px-2.5 py-1 text-[11.5px] ${group === g.key ? "border-info/40 bg-info/10 text-info" : "border-line bg-surface text-muted hover:text-ink"}`}
          >
            {g.label}
          </Link>
        ))}
        <span className="ml-auto text-[11px] text-faint">Newest first · cursor paginated · {result.count} shown</span>
      </div>

      <Notice tone="neutral" title="Canonical event log">
        {result.note} Liquidity add/remove events are shown for completeness but excluded from trading inventory and PnL.
      </Notice>

      <Card title="Canonical events" padded={false}>
        <div className="px-4 pb-3">
          {result.items.length === 0 ? (
            <EmptyState title="No events in this view">No canonical events match this group filter.</EmptyState>
          ) : (
            <DataTable
              rows={result.items}
              rowKey={(e) => e.id}
              rowClassName={(e) => (e.type === "liquidity_add" || e.type === "liquidity_remove" ? "opacity-70" : "")}
              columns={[
                { key: "time", header: "Time (UTC)", render: (e) => <span className="num text-[11px] text-muted whitespace-nowrap">{formatDateTime(e.blockTime, { seconds: true })}</span> },
                {
                  key: "type",
                  header: "Event type",
                  render: (e) => (
                    <div>
                      <span className="text-[12px] text-ink">{e.typeLabel}</span>
                      <div className="label mt-0.5">{e.group}</div>
                    </div>
                  ),
                },
                {
                  key: "token",
                  header: "Token",
                  render: (e) =>
                    e.mint ? (
                      <div>
                        <Link href={`/tokens/${e.mint}`} className="text-ink hover:text-info">{e.token ? `$${e.token.symbol}` : shortAddress(e.mint, 5)}</Link>
                        {e.token && <div className="num text-[10px] text-faint">{shortAddress(e.mint, 5)}</div>}
                      </div>
                    ) : (
                      <span className="text-faint">—</span>
                    ),
                },
                {
                  key: "amount",
                  header: "Amount",
                  align: "right",
                  render: (e) => (
                    <div>
                      {e.tokenAmount !== null && <div className="num">{e.tokenAmount}{e.token ? ` ${e.token.symbol}` : ""}</div>}
                      {e.solAmount !== null && <div className="num text-muted">{Number(e.solAmount).toFixed(4)} SOL</div>}
                      {e.tokenAmount === null && e.solAmount === null && <span className="text-faint">—</span>}
                    </div>
                  ),
                },
                {
                  key: "notional",
                  header: "Est. notional",
                  align: "right",
                  render: (e) =>
                    e.notionalUsdMicro !== null ? (
                      <div>
                        <span className="num">{formatUsdMicro(e.notionalUsdMicro, { compact: true })}</span>
                        {e.priceUsd && <div className="num text-[10px] text-faint">@ ${Number(e.priceUsd).toPrecision(4)}</div>}
                      </div>
                    ) : (
                      <span className="text-[10.5px] text-faint" title={e.valueNote ?? undefined}>no reliable price</span>
                    ),
                },
                { key: "dex", header: "DEX / pool", render: (e) => <span className="text-[11px] text-muted">{e.dex ?? "—"}{e.pool ? <span className="block num text-[10px] text-faint">{shortAddress(e.pool, 5)}</span> : null}</span> },
                {
                  key: "sig",
                  header: "Signature",
                  render: (e) => (
                    <span className="num text-[10.5px] text-faint" title={`${e.signature}\nsource: ${e.source}\nconfidence: ${e.confidence}`}>
                      {shortAddress(e.signature, 5)}
                      <span className="block text-[9.5px]">{e.source}</span>
                    </span>
                  ),
                },
              ]}
            />
          )}
          {result.nextCursor && (
            <div className="mt-3">
              <Link
                href={`/wallets/${address}?tab=activity&group=${group}&cursor=${encodeURIComponent(result.nextCursor)}`}
                className="inline-flex items-center gap-1 rounded border border-line bg-elevated px-3 py-1.5 text-[11.5px] text-muted hover:text-ink"
              >
                Next page <ArrowRight size={11} />
              </Link>
            </div>
          )}
          <div className="mt-2 text-[10.5px] text-faint">
            Filters in view: group {result.filters.group}{result.filters.mint ? ` · mint ${shortAddress(result.filters.mint, 5)}` : ""}{result.filters.dex ? ` · dex ${result.filters.dex}` : ""}
          </div>
        </div>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Calls involving this wallet
// ---------------------------------------------------------------------------
export function WalletCallsTab({
  address,
  items,
  total,
}: {
  address: string;
  items: Array<{
    id: string;
    tokenMint: string;
    tokenSymbol: string;
    callType: string;
    callTypeLabel: string;
    triggerType: string;
    triggerLabel: string;
    createdAt: number;
    firstObservableAt: number;
    status: string;
    confidence: string;
    ruleVersion: string;
    evidenceCount: number;
    triggerWallets: Array<{ wallet: string; role: string; label?: string }>;
    outcome: { finalStatus: string; simulatedPnlMicro: string; simulatedRoiPct: number | null; benchmarkBuyHoldPnlPct: number | null; exitReason: string | null } | null;
  }>;
  total: number;
}) {
  return (
    <div className="space-y-4">
      <Notice tone="neutral" title="Calls triggered by this wallet">
        Each call is an immutable, timestamped record with its rule version, trigger evidence and — for entry calls — a simulated paper outcome. If this wallet is on your watchlist, only calls
        created after you started tracking generate notifications; earlier calls are listed here for context.
      </Notice>
      <Card title={`Calls (${items.length} of ${total})`} subtitle="Filtered from stored calls where this wallet appears as trigger or co-participant." padded={false}>
        <div className="px-4 pb-3">
          {items.length === 0 ? (
            <EmptyState title="No calls reference this wallet yet">
              Calls are generated for tracked high-quality entries, insider-candidate cluster accumulation, exits and risk events. A wallet may legitimately have no calls.
            </EmptyState>
          ) : (
            <ul className="divide-y divide-line-soft">
              {items.map((c) => (
                <li key={c.id} className="py-2.5 flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <CallTypeBadge type={c.callType} label={c.callTypeLabel} />
                      <Link href={`/calls/${c.id}`} className="text-[12.5px] font-semibold text-ink hover:text-info">${c.tokenSymbol}</Link>
                      <span className="text-[11px] text-muted">{c.triggerLabel}</span>
                      <ConfidenceBadge confidence={c.confidence} />
                    </div>
                    <div className="num text-[10.5px] text-faint mt-1 flex flex-wrap gap-x-2">
                      <span>created {formatDateTime(c.createdAt)}</span>
                      <span>· first observable {formatDateTime(c.firstObservableAt)}</span>
                      <span>· rule {c.ruleVersion}</span>
                      <span>· {c.evidenceCount} evidence</span>
                    </div>
                    <div className="text-[10.5px] text-faint mt-0.5">
                      Trigger wallets: {c.triggerWallets.map((t) => `${t.label ?? shortAddress(t.wallet, 4)} (${t.role.replace(/_/g, " ")})`).join(", ")}
                      {c.triggerWallets.some((t) => t.wallet === address) ? " — this wallet is a trigger" : ""}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <CallStatusBadge status={c.outcome?.finalStatus ?? c.status} />
                    {c.outcome && (
                      <div className="mt-1">
                        <div className={`num text-[11px] ${(c.outcome.simulatedRoiPct ?? 0) >= 0 ? "text-positive" : "text-negative"}`}>
                          {formatPct(c.outcome.simulatedRoiPct, { sign: true })}
                        </div>
                        <div className="num text-[10px] text-faint">{formatUsdMicro(c.outcome.simulatedPnlMicro, { sign: true, compact: true })}</div>
                        {c.outcome.benchmarkBuyHoldPnlPct !== null && (
                          <div className="num text-[10px] text-faint">buy&amp;hold {formatPct(c.outcome.benchmarkBuyHoldPnlPct, { sign: true })}</div>
                        )}
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {total > items.length && (
            <div className="mt-2 text-[10.5px] text-faint">
              Showing first {items.length} of {total}. See the full <InlineLink href={`/calls?wallet=${address}`}>Call History</InlineLink> for pagination.
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
