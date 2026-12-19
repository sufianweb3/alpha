import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Lock, ShieldAlert } from "lucide-react";
import { getPageSession } from "@/lib/services/page-session";
import { getCallDetail } from "@/lib/services/calls";
import { CALL_TYPE_LABELS } from "@/lib/domain/types";
import {
  formatCompactDuration,
  formatDateTime,
  formatDuration,
  formatPct,
  formatTokenAmount,
  formatUsdMicro,
  shortAddress,
} from "@/lib/services/format";
import {
  Badge,
  Card,
  EmptyState,
  InlineLink,
  KV,
  Notice,
  Stat,
} from "@/components/ui";
import { CallStatusBadge, CallTypeBadge, ConfidenceBadge, RiskFlagList } from "@/components/domain-badges";
import { CopyButton } from "@/components/copy-button";

export const dynamic = "force-dynamic";

function Pnl({ value, compact = true }: { value: string | bigint | null | undefined; compact?: boolean }) {
  if (value === null || value === undefined) return <span className="num text-faint">—</span>;
  const v = typeof value === "bigint" ? value : BigInt(value);
  return <span className={`num ${v > 0n ? "text-positive" : v < 0n ? "text-negative" : "text-muted"}`}>{formatUsdMicro(v, { sign: true, compact })}</span>;
}

export default async function CallDetailPage({ params: routeParams }: { params: Promise<{ id: string }> }) {
  const { id } = await routeParams;
  const { db } = await getPageSession();
  const detail = await getCallDetail(db, id);
  if (!detail) notFound();

  const { call, outcome, events, evidence, token } = detail;
  const params = call.profileSnapshot;
  const isEntry = call.callType === "potential_entry" || call.callType === "entry_eligible";

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 label mb-1">
            <Link href="/calls" className="inline-flex items-center gap-1 hover:text-ink"><ArrowLeft size={11} /> Call History</Link>
            <span>/</span>
            <span className="num normal-case tracking-normal">{call.id}</span>
          </div>
          <h1 className="text-[22px] font-semibold tracking-tight text-ink flex flex-wrap items-center gap-2">
            <CallTypeBadge type={call.callType} label={CALL_TYPE_LABELS[call.callType]} />
            <span>${call.tokenSymbol}</span>
            <span className="text-[13px] font-normal text-muted">{call.tokenName}</span>
            <CallStatusBadge status={outcome?.finalStatus ?? call.status} />
            <Badge tone={call.dataSource === "live" ? "positive" : "warning"}>{call.dataSource}</Badge>
          </h1>
          <div className="text-[12px] text-muted mt-1.5">{call.triggerLabel}</div>
          <div className="flex flex-wrap items-center gap-2 mt-2">
            <ConfidenceBadge confidence={call.confidence} />
            <Badge tone="neutral">rule {call.ruleVersion}</Badge>
            <Badge tone="neutral">profile {call.profileName} ({call.profileId})</Badge>
            <span className="num text-[10.5px] text-faint">simulator {call.simulatorVersion}</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2 shrink-0">
          <Link href={`/tokens/${call.tokenMint}`} className="rounded-md border border-line bg-surface px-2.5 h-8 inline-flex items-center text-[11.5px] text-muted hover:text-ink">Token page →</Link>
          <Link href="/paper" className="rounded-md border border-line bg-surface px-2.5 h-8 inline-flex items-center text-[11.5px] text-muted hover:text-ink">Paper trading →</Link>
        </div>
      </div>

      <Notice tone="neutral" title="Immutable call record">
        This call was recorded at creation with its rule version, market snapshot, trigger wallets, execution assumptions, profile parameters and evidence references. Later evaluation adds an
        outcome and lifecycle events; it never rewrites the call or its history. {isEntry ? "Entry calls are eligible to open simulated paper positions in portfolios whose tracking window includes this call." : "Informational calls never open paper positions."}
      </Notice>

      {/* Outcome */}
      {outcome ? (
        <Card
          title="Evaluated outcome (paper simulation)"
          subtitle={`Final status ${outcome.finalStatus} · evaluated ${formatDateTime(outcome.evaluatedAt)}${outcome.exitReason ? ` · exit reason ${outcome.exitReason.replace(/_/g, " ")}` : ""}`}
          padded={false}
        >
          <div className="px-4 pb-3 space-y-3">
            <div className="grid gap-2.5 grid-cols-2 lg:grid-cols-6">
              <Stat label="Simulated PnL" value={<Pnl value={outcome.simulatedPnlMicro} />} tone={BigInt(outcome.simulatedPnlMicro) > 0n ? "positive" : BigInt(outcome.simulatedPnlMicro) < 0n ? "negative" : "neutral"} sub="net of fees, slippage, impact" />
              <Stat label="Simulated ROI" value={formatPct(outcome.simulatedRoiPct, { sign: true })} tone={(outcome.simulatedRoiPct ?? 0) > 0 ? "positive" : (outcome.simulatedRoiPct ?? 0) < 0 ? "negative" : "neutral"} sub="on filled notional" />
              <Stat label="Buy & hold benchmark" value={formatPct(outcome.benchmarkBuyHoldPnlPct, { sign: true })} sub="same window, no execution costs" />
              <Stat label="Fees paid" value={formatUsdMicro(outcome.feesMicro, { compact: true })} sub="DEX + network + priority" />
              <Stat label="Filled notional" value={outcome.filledUsdMicro ? formatUsdMicro(outcome.filledUsdMicro, { compact: true }) : "—"} sub={outcome.qtyRaw ? `${formatTokenAmount(outcome.qtyRaw, token?.decimals ?? 6)} ${call.tokenSymbol}` : "no fill"} />
              <Stat label="Holding period" value={outcome.holdingSeconds !== null ? formatCompactDuration(outcome.holdingSeconds) : "—"} sub={outcome.exitReason ? outcome.exitReason.replace(/_/g, " ") : "not applicable"} />
            </div>

            <div className="grid gap-x-6 gap-y-0 md:grid-cols-2">
              <KV k="Entry reference price" v={<span className="num">{outcome.entryReferencePriceUsd ? `$${Number(outcome.entryReferencePriceUsd).toPrecision(6)}` : "—"}</span>} />
              <KV k="Simulated fill price" v={<span className="num">{outcome.simulatedFillPriceUsd ? `$${Number(outcome.simulatedFillPriceUsd).toPrecision(6)}` : "—"}</span>} />
              <KV k="Exit price" v={<span className="num">{outcome.exitPriceUsd ? `$${Number(outcome.exitPriceUsd).toPrecision(6)}` : "—"}</span>} />
              <KV k="Exit reason" v={<span>{outcome.exitReason ? outcome.exitReason.replace(/_/g, " ") : "—"}</span>} />
            </div>

            {outcome.notes.length > 0 && (
              <div className="rounded-md border border-line bg-bg/50 px-3 py-2">
                <div className="label mb-1">Evaluation notes</div>
                <ul className="space-y-1 text-[11.5px] text-muted leading-relaxed list-disc pl-4">
                  {outcome.notes.map((n, i) => (
                    <li key={i}>{n}</li>
                  ))}
                </ul>
              </div>
            )}

            <details className="text-[11px] text-muted">
              <summary className="cursor-pointer text-faint hover:text-ink">Raw outcome detail (JSON: prices, liquidity path, fill attempts, exit path)</summary>
              <pre className="mt-2 max-h-[340px] overflow-auto scroll-thin rounded border border-line bg-bg p-3 text-[10.5px] leading-relaxed num whitespace-pre-wrap break-all">{JSON.stringify(outcome.detail, null, 2)}</pre>
            </details>
          </div>
        </Card>
      ) : (
        <Notice tone="info" title="No outcome evaluated yet">
          {isEntry
            ? "This entry call has not been evaluated yet. Evaluation runs as part of the calls refresh job and produces an outcome plus lifecycle events when fills, exits or expiry can be determined."
            : "Informational calls are not given an executable entry or simulated PnL. They remain as timestamped observations for the record."}
        </Notice>
      )}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
        <div className="space-y-4">
          <Card title="Call thesis & execution assumptions" subtitle="These assumptions were stored with the call at creation and are used by the deterministic evaluator.">
            <div className="grid grid-cols-2 gap-x-4">
              <KV k="Created (trigger observed)" v={<span className="num text-[11.5px] text-ink">{formatDateTime(call.createdAt, { seconds: true })}</span>} />
              <KV k="First observable at" v={<span className="num text-[11.5px] text-ink">{formatDateTime(call.firstObservableAt, { seconds: true })}</span>} />
              <KV k="Record inserted" v={<span className="num text-[11px]">{formatDateTime(call.insertedAt, { seconds: true })}</span>} />
              <KV k="Evaluation horizon" v={<span className="num">{call.evaluationHorizonHours}h</span>} />
              <KV k="Trigger type" v={<span className="num text-[11px]">{call.triggerType}</span>} />
              <KV k="Assumed order size" v={<span className="num">${Number(call.assumedOrderUsd).toLocaleString("en-US", { maximumFractionDigits: 2 })}</span>} />
              <KV k="Expected slippage" v={<span className="num">{call.expectedSlippageBps} bps</span>} />
              <KV k="Expected fees" v={<span className="num">${Number(call.expectedFeesUsd).toLocaleString("en-US", { maximumFractionDigits: 4 })}</span>} />
              <KV
                k="Suggested entry range"
                v={
                  call.suggestedEntryRangeUsd ? (
                    <span className="num text-[11.5px]">${Number(call.suggestedEntryRangeUsd.lowUsd).toPrecision(5)} – ${Number(call.suggestedEntryRangeUsd.highUsd).toPrecision(5)}</span>
                  ) : (
                    <span className="text-faint text-[11px]">none (not an entry call)</span>
                  )
                }
              />
              <KV k="Risk flags" v={<RiskFlagList flags={call.riskFlags} max={5} />} />
            </div>

            <div className="mt-3 grid gap-2.5">
              <div className="rounded-md border border-negative/25 bg-negative/[0.04] px-3 py-2">
                <div className="label text-negative mb-0.5">Invalidation condition (recorded)</div>
                <div className="text-[11.5px] text-muted leading-relaxed">{call.invalidationCondition}</div>
              </div>
              <div className="rounded-md border border-line bg-bg/50 px-3 py-2">
                <div className="label mb-0.5">Exit logic (recorded)</div>
                <div className="text-[11.5px] text-muted leading-relaxed">{call.exitLogic}</div>
              </div>
            </div>

            {call.evidenceSummary.length > 0 && (
              <div className="mt-3">
                <div className="label mb-1.5">Evidence summary at creation</div>
                <ul className="space-y-1 text-[11.5px] text-muted leading-relaxed list-disc pl-4">
                  {call.evidenceSummary.map((e, i) => (
                    <li key={i}>{e}</li>
                  ))}
                </ul>
              </div>
            )}
          </Card>

          <Card title="Market snapshot at call time" subtitle="Observed pool state used as the reference for entry assumptions. Snapshot values are not execution prices.">
            <div className="grid grid-cols-2 gap-x-4">
              <KV k="Reference price" v={<span className="num text-ink">{call.marketSnapshot.referencePriceUsd ? `$${Number(call.marketSnapshot.referencePriceUsd).toPrecision(6)}` : "not reliably observed"}</span>} />
              <KV k="Liquidity" v={<span className="num">{call.marketSnapshot.liquidityUsd ? formatUsdMicro(Math.round(Number(call.marketSnapshot.liquidityUsd) * 1e6), { compact: true }) : "—"}</span>} />
              <KV k="DEX" v={<span>{call.marketSnapshot.dex ?? "—"}</span>} />
              <KV k="Pool" v={<span className="num text-[11px] break-all">{call.marketSnapshot.pool ?? "—"}</span>} />
              <KV k="Price source" v={<span className="num text-[11px]">{call.marketSnapshot.priceSource}</span>} />
              <KV k="Captured at" v={<span className="num text-[11.5px]">{formatDateTime(call.marketSnapshot.capturedAt, { seconds: true })}</span>} />
            </div>
            {call.marketSnapshot.notes.length > 0 && (
              <ul className="mt-2.5 space-y-1 text-[11px] text-muted leading-relaxed list-disc pl-4">
                {call.marketSnapshot.notes.map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            )}
            <div className="mt-3 text-[11px] text-muted">
              Token registry: <InlineLink href={`/tokens/${call.tokenMint}`}>${token?.symbol ?? call.tokenSymbol}</InlineLink>{" "}
              <span className="num text-faint">({shortAddress(call.tokenMint, 8)})</span>
              {token?.decimals !== null && token?.decimals !== undefined ? ` · decimals ${token.decimals}` : ""}
            </div>
          </Card>
        </div>

        <div className="space-y-4">
          {/* Trigger wallets */}
          <Card title={`Trigger wallets & clusters (${call.triggerWallets.length})`} subtitle="Wallets whose observed activity produced this call. Scores are as known when the call was generated.">
            {call.triggerWallets.length === 0 ? (
              <EmptyState title="No trigger wallet recorded" />
            ) : (
              <ul className="divide-y divide-line-soft">
                {call.triggerWallets.map((w, i) => (
                  <li key={`${w.wallet}:${i}`} className="py-2.5 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link href={`/wallets/${w.wallet}`} className="text-[12.5px] font-medium text-ink hover:text-info">{w.label ?? shortAddress(w.wallet, 6)}</Link>
                      <Badge tone={w.role === "trigger" ? "info" : w.role === "insider_candidate" ? "warning" : "neutral"}>{w.role.replace(/_/g, " ")}</Badge>
                      {w.clusterId && <Badge tone="info">cluster member</Badge>}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 mt-1">
                      <span className="num text-[10.5px] text-faint break-all">{w.wallet}</span>
                      <CopyButton text={w.wallet} label="Copy" />
                    </div>
                    {(w.copyScore !== undefined || w.earlyLaunchScore !== undefined) && (
                      <div className="text-[10.5px] text-muted mt-1">
                        {w.copyScore !== undefined ? `Copy Trading score ${Math.round(w.copyScore)} · ` : ""}
                        {w.earlyLaunchScore !== undefined ? `Early Launch score ${Math.round(w.earlyLaunchScore)}` : ""}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {call.clusterIds.length > 0 && (
              <div className="mt-3 pt-3 border-t border-line">
                <div className="label mb-1.5">Cluster IDs referenced</div>
                <div className="flex flex-wrap gap-1.5">
                  {call.clusterIds.map((c) => (
                    <Badge key={c} tone="info">{c}</Badge>
                  ))}
                </div>
                <p className="text-[10.5px] text-faint mt-1.5">Cluster membership is inferred from relationship evidence and is not proof of common ownership or coordination.</p>
              </div>
            )}
          </Card>

          {/* Profile snapshot */}
          <Card title="Execution profile snapshot" subtitle="Frozen simulation parameters used to evaluate this call. Later profile edits do not alter stored calls.">
            <div className="grid grid-cols-2 gap-x-4">
              <KV k="Profile" v={<span className="text-ink">{call.profileName} <span className="num text-faint">({call.profileId})</span></span>} />
              <KV k="Sizing" v={<span className="num">{params.sizingMode === "percent" ? `${params.percentEquity}% equity` : `$${params.orderSizeUsd} fixed`}</span>} />
              <KV k="Detection + latency" v={<span className="num">{params.detectionDelaySec}s + {params.executionLatencySec}s</span>} />
              <KV k="Slippage / DEX fee" v={<span className="num">{params.slippageBps} / {params.dexFeeBps} bps</span>} />
              <KV k="Max price impact" v={<span className="num">{params.maxPriceImpactPct}%</span>} />
              <KV k="Min liquidity" v={<span className="num">{formatUsdMicro(Math.round(params.minLiquidityUsd * 1e6), { compact: true })}</span>} />
              <KV k="Min fill" v={<span className="num">{formatUsdMicro(Math.round(params.minFillUsd * 1e6), { compact: true })}</span>} />
              <KV k="Max order % liquidity" v={<span className="num">{params.maxOrderPctOfLiquidity}%</span>} />
              <KV k="Max position / exposure" v={<span className="num">{params.maxPositionPctOfEquity}% / {params.maxPortfolioExposurePct}%</span>} />
              <KV k="Max concurrent" v={<span className="num">{params.maxConcurrentPositions}</span>} />
              <KV k="Stop / take profit" v={<span className="num">{params.stopLossPct === null ? "off" : `${params.stopLossPct}%`} / {params.takeProfitPct === null ? "off" : `${params.takeProfitPct}%`}</span>} />
              <KV k="Max holding" v={<span className="num">{params.maxHoldingHours === null ? "horizon only" : `${params.maxHoldingHours}h`}</span>} />
              <KV k="Mirror trader sells" v={<span className="num">{params.mirrorTraderSells ? "yes" : "no"}</span>} />
              <KV k="Success rate (1 − failureRate)" v={<span className="num">{((1 - params.failureRate) * 100).toFixed(1)}%</span>} />
              <KV k="Base / priority fee (lamports)" v={<span className="num">{params.baseFeeLamports} / {params.priorityFeeLamports}</span>} />
              <KV k="SOL price for fees" v={<span className="num">${params.feeSolPriceUsd}</span>} />
              <KV k="Evaluation horizon" v={<span className="num">{params.evaluationHorizonHours}h</span>} />
            </div>
          </Card>

          {/* Lifecycle events */}
          <Card title={`Lifecycle events (${events.length})`} subtitle="Append-only status transition log, ordered by sequence." padded={false}>
            <div className="px-4 pb-3">
              {events.length === 0 ? (
                <EmptyState title="No lifecycle events recorded" />
              ) : (
                <ol className="relative border-l border-line ml-1.5 space-y-3">
                  {events.map((ev) => (
                    <li key={ev.seq} className="pl-4 relative">
                      <span className="absolute -left-[4.5px] top-1.5 w-2 h-2 rounded-full bg-info" />
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="num text-[10.5px] text-faint">#{ev.seq}</span>
                        <span className="text-[12px] text-ink font-medium">{ev.eventType.replace(/_/g, " ")}</span>
                        {ev.fromStatus && <Badge tone="neutral">{ev.fromStatus.replace(/_/g, " ")}</Badge>}
                        <span className="text-faint text-[10.5px]">→</span>
                        <CallStatusBadge status={ev.toStatus} />
                        <span className="num text-[10.5px] text-faint ml-auto">{formatDateTime(ev.atTs, { seconds: true })}</span>
                      </div>
                      {Object.keys(ev.detail ?? {}).length > 0 && (
                        <pre className="mt-1.5 rounded border border-line bg-bg px-2.5 py-2 text-[10px] leading-relaxed num text-muted whitespace-pre-wrap break-all max-h-[160px] overflow-auto scroll-thin">{JSON.stringify(ev.detail, null, 2)}</pre>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </Card>

          {/* Evidence */}
          <Card title={`Evidence references (${evidence.length})`} subtitle="Stored proof pointers (signatures, snapshots, explainability computations) that justify this call." padded={false}>
            <div className="px-4 pb-3">
              {evidence.length === 0 ? (
                <EmptyState title="No evidence rows stored" />
              ) : (
                <ul className="divide-y divide-line-soft">
                  {evidence.map((e) => (
                    <li key={e.id} className="py-2.5 first:pt-0 last:pb-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone="neutral">{e.evidenceType.replace(/_/g, " ")}</Badge>
                        {e.reference && <span className="num text-[10.5px] text-faint break-all">{e.reference}</span>}
                      </div>
                      <div className="text-[11.5px] text-muted mt-1 leading-snug">{e.description}</div>
                      {Object.keys(e.data ?? {}).length > 0 && (
                        <details className="mt-1 text-[10.5px] text-muted">
                          <summary className="cursor-pointer text-faint hover:text-ink">Evidence data</summary>
                          <pre className="mt-1.5 rounded border border-line bg-bg px-2.5 py-2 text-[10px] leading-relaxed num whitespace-pre-wrap break-all max-h-[160px] overflow-auto scroll-thin">{JSON.stringify(e.data, null, 2)}</pre>
                        </details>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Card>
        </div>
      </div>

      <div className="rounded-lg border border-line bg-surface px-4 py-3 text-[11px] text-muted leading-relaxed">
        <span className="text-warning font-semibold inline-flex items-center gap-1"><ShieldAlert size={12} /> Risk disclaimer:</span> Calls are algorithmic observations and paper-trading
        simulations for research. They are not financial advice, not an order, and not a guarantee of liquidity or future price. A call can be wrong, missed, rejected or unexitable.
        {call.callType === "potential_entry" || call.callType === "entry_eligible" ? " Entry calls are only actionable in the paper simulator under the displayed profile assumptions." : " This informational call never opens a paper position."}
      </div>

      <div className="text-[10.5px] text-faint">
        <Lock size={10} className="inline mr-1" /> Stored call <span className="num">{call.id}</span> · dedupeKey <span className="num">{call.dedupeKey}</span> ·{" "}
        <InlineLink href={`/api/calls/${call.id}`}>JSON API</InlineLink> · <InlineLink href="/calls">Back to Call History</InlineLink>
        {outcome && outcome.holdingSeconds !== null ? ` · held ${formatDuration(outcome.holdingSeconds)}` : ""}
      </div>
    </div>
  );
}
