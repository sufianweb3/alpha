import Link from "next/link";
import { ArrowUpRight, Layers, Users } from "lucide-react";
import type { TokenDiscoveryResult } from "@/lib/services/tokens";
import {
  formatCompactDuration,
  formatCompactNumber,
  formatDateTime,
  formatPct,
  formatRelativeTime,
  formatUsdMicro,
  shortAddress,
} from "@/lib/services/format";
import { Badge, Card, EmptyState, InlineLink, Methodology, Notice, Stat } from "@/components/ui";
import { DataSourceBadge, RiskFlagList } from "@/components/domain-badges";
import { TrackButton } from "@/components/track-button";

function numOrNull(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

export function CoinList({
  result,
  kind,
  trackedTokens,
}: {
  result: TokenDiscoveryResult;
  kind: "insider_coins" | "top_coins";
  trackedTokens: Set<string>;
}) {
  const isInsider = kind === "insider_coins";
  const now = result.computedAt;
  const totalWallets = result.items.reduce((a, r) => a + r.candidateWalletCount, 0);
  const totalClusters = result.items.reduce((a, r) => a + r.independentClusterCount, 0);
  const sameClusterOnly = result.items.filter((r) => r.sameClusterOnly).length;

  return (
    <div className="space-y-4">
      <div className="grid gap-2.5 grid-cols-2 lg:grid-cols-4">
        <Stat
          label={isInsider ? "Insider coins" : "Top coins"}
          value={result.items.length}
          sub={isInsider ? "tokens with verified cluster participation" : "tokens bought by high-quality tracked traders"}
        />
        <Stat label="Raw candidate wallets" value={totalWallets} sub="all qualifying participants before de-duplication" />
        <Stat label="Independent clusters" value={totalClusters} sub="distinct cluster groups (non-members count individually)" />
        <Stat label="Same-cluster-only tokens" value={sameClusterOnly} sub="apparent wallet count collapses to one cluster" />
      </div>

      {!isInsider && (
        <Notice tone="info" title="Top Coins ≠ a buy recommendation">
          Tokens are included because wallets that rank well on copyability or verified trading skill bought them. A token can be falling, illiquid or risky — its risk flags,
          liquidity and accumulation/distribution state are shown alongside. Market cap/FDV appear only when a reliable value was observed.
        </Notice>
      )}

      {isInsider && (
        <Notice tone="warning" title="Insider Coins ≠ safe tokens">
          A token is listed because a cluster with an early-launch pattern (Insider Candidate) or a high-skill trader participated. This is not evidence of legitimacy and not a price
          signal: many qualifying launches end flat, down or rugged. Raw wallet count is shown separately from the independent cluster count, and a single cluster trading several
          wallets does not count as independent confirmation.
        </Notice>
      )}

      {result.items.length === 0 ? (
        <EmptyState title={isInsider ? "No insider coins detected in the indexed dataset" : "No top coins detected in the indexed dataset"}>
          {isInsider
            ? "No token has verified participation from an insider-candidate wallet or early-launch cluster with sufficient data confidence yet."
            : "No token has been bought by a qualifying high-quality tracked trader yet."}
        </EmptyState>
      ) : (
        <div className="space-y-4">
          {result.items.map((r) => {
            const price = numOrNull(r.priceUsd);
            const liq = numOrNull(r.liquidityUsd);
            const mcap = numOrNull(r.marketCapUsd);
            const fdv = numOrNull(r.fdvUsd);
            const netBuy = BigInt(r.netBuyUsdMicro || "0");
            return (
              <Card key={r.mint} padded={false} className="overflow-hidden">
                <div className="p-4">
                  {/* Header */}
                  <div className="flex flex-wrap items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link href={`/tokens/${r.mint}`} className="text-[16px] font-semibold text-ink hover:text-info">
                          ${r.symbol}
                        </Link>
                        <span className="text-[12px] text-muted">{r.name}</span>
                        {r.dex && <Badge tone="neutral">{r.dex}</Badge>}
                        {r.tokenAgeSeconds !== null && <Badge tone="neutral">age {formatCompactDuration(r.tokenAgeSeconds)}</Badge>}
                        {r.sameClusterOnly && <Badge tone="warning" title="All candidate wallets belong to the same cluster">same-cluster participation only</Badge>}
                        <DataSourceBadge mode={r.dataSource} />
                      </div>
                      <div className="num text-[10.5px] text-faint mt-0.5">
                        {r.mint}
                        {r.pool ? ` · pool ${shortAddress(r.pool, 5)}` : ""}
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <RiskFlagList flags={r.riskFlags} max={6} />
                        {r.riskFlags.length === 0 && <span className="text-[11px] text-faint">No token risk flags recorded in indexed history.</span>}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Link
                        href={`/tokens/${r.mint}`}
                        className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2.5 h-8 text-[11.5px] text-muted hover:text-ink hover:border-faint"
                      >
                        Token detail <ArrowUpRight size={12} />
                      </Link>
                      <TrackButton kind="token" id={r.mint} label={r.symbol} source={isInsider ? "insider_coins" : "top_coins"} initialTracked={trackedTokens.has(r.mint)} />
                    </div>
                  </div>

                  {/* Headline facts */}
                  <div className="grid gap-2.5 grid-cols-2 md:grid-cols-3 xl:grid-cols-6 mt-4">
                    <div className="rounded-md border border-line bg-bg/60 px-3 py-2">
                      <div className="label">Price</div>
                      <div className="num text-[14px] font-semibold text-ink mt-0.5">
                        {price !== null ? (price >= 1 ? `$${price.toLocaleString("en-US", { maximumFractionDigits: 4 })}` : `$${price.toPrecision(4)}`) : "—"}
                      </div>
                      <div className="text-[10px] text-faint">latest indexed pool price</div>
                    </div>
                    <div className="rounded-md border border-line bg-bg/60 px-3 py-2">
                      <div className="label">Liquidity</div>
                      <div className="num text-[14px] font-semibold text-ink mt-0.5">{liq !== null ? formatCompactNumber(liq) : "—"}</div>
                      <div className="text-[10px] text-faint">
                        {r.liquidityChangePct24h !== null ? (
                          <span className={r.liquidityChangePct24h >= 0 ? "text-positive/90" : "text-negative/90"}>24h {formatPct(r.liquidityChangePct24h, { sign: true })}</span>
                        ) : (
                          "24h change n/a"
                        )}
                      </div>
                    </div>
                    <div className="rounded-md border border-line bg-bg/60 px-3 py-2">
                      <div className="label">Price since first tracked buy</div>
                      <div className={`num text-[14px] font-semibold mt-0.5 ${(r.priceChangeSinceFirstBuyPct ?? 0) > 0 ? "text-positive" : (r.priceChangeSinceFirstBuyPct ?? 0) < 0 ? "text-negative" : "text-ink"}`}>
                        {formatPct(r.priceChangeSinceFirstBuyPct, { sign: true })}
                      </div>
                      <div className="text-[10px] text-faint">historical observation, not forward return</div>
                    </div>
                    <div className="rounded-md border border-line bg-bg/60 px-3 py-2">
                      <div className="label">Market cap</div>
                      <div className="num text-[14px] font-semibold text-ink mt-0.5">{mcap !== null ? formatCompactNumber(mcap) : "—"}</div>
                      <div className="text-[10px] text-faint">{mcap !== null ? "observed market cap" : "not reliably observed"}</div>
                    </div>
                    <div className="rounded-md border border-line bg-bg/60 px-3 py-2">
                      <div className="label">FDV</div>
                      <div className="num text-[14px] font-semibold text-ink mt-0.5">{fdv !== null ? formatCompactNumber(fdv) : "—"}</div>
                      <div className="text-[10px] text-faint">{fdv !== null ? "observed fully-diluted valuation" : "not reliably observed"}</div>
                    </div>
                    <div className="rounded-md border border-line bg-bg/60 px-3 py-2">
                      <div className="label">Net tracked flow</div>
                      <div className={`num text-[14px] font-semibold mt-0.5 ${netBuy > 0n ? "text-positive" : netBuy < 0n ? "text-negative" : "text-ink"}`}>
                        {formatUsdMicro(netBuy, { sign: true, compact: true })}
                      </div>
                      <div className="text-[10px] text-faint">
                        {r.buyCount} buy(s) / {r.sellCount} sell(s) ·{" "}
                        {netBuy > 0n ? "net accumulation" : netBuy < 0n ? "net distribution" : "balanced"} by qualifying wallets
                      </div>
                    </div>
                  </div>

                  {/* Participation distinction */}
                  <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] mt-4">
                    <div className="rounded-md border border-info/20 bg-info/[0.04] px-3 py-2.5">
                      <div className="label mb-2 flex items-center gap-1.5"><Users size={11} /> Participation counts</div>
                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <div className="num text-[16px] font-semibold text-ink">{r.rawWalletCount}</div>
                          <div className="text-[10px] text-faint leading-tight">raw qualifying wallets</div>
                        </div>
                        <div>
                          <div className="num text-[16px] font-semibold text-ink">{r.candidateWalletCount}</div>
                          <div className="text-[10px] text-faint leading-tight">candidate wallets shown</div>
                        </div>
                        <div>
                          <div className={`num text-[16px] font-semibold inline-flex items-center gap-1 ${r.sameClusterOnly ? "text-warning" : "text-ink"}`}>
                            <Layers size={12} /> {r.independentClusterCount}
                          </div>
                          <div className="text-[10px] text-faint leading-tight">independent clusters</div>
                        </div>
                      </div>
                      <p className="text-[10.5px] text-muted mt-2 leading-snug">
                        {r.sameClusterOnly
                          ? `All ${r.rawWalletCount} raw wallet(s) belong to one cluster — treat this as a single participant, not ${r.rawWalletCount} independent confirmations.`
                          : `Independent clusters are the distinct cluster IDs among participants; wallets without a cluster count as individuals. Raw wallet count can overstate independent participation when one cluster controls several wallets.`}
                      </p>
                      <div className="grid grid-cols-2 gap-x-3 gap-y-1 mt-2 text-[10.5px]">
                        <div><span className="text-faint">Earliest entry: </span><span className="num text-muted">{r.earliestEntryTs ? formatDateTime(r.earliestEntryTs) : "—"}</span></div>
                        <div><span className="text-faint">Latest entry: </span><span className="num text-muted">{r.latestEntryTs ? formatDateTime(r.latestEntryTs) : "—"}</span></div>
                        <div><span className="text-faint">First observed launch: </span><span className="num text-muted">{r.launchTime ? formatDateTime(r.launchTime) : "—"}</span></div>
                        <div><span className="text-faint">Snapshot freshness: </span><span className="text-muted">{r.freshnessTs ? formatRelativeTime(r.freshnessTs, now) : "—"}</span></div>
                      </div>
                    </div>

                    {/* Participants */}
                    <div className="rounded-md border border-line bg-bg/60 px-3 py-2.5">
                      <div className="label mb-2">Qualifying participants ({r.participants.length})</div>
                      {r.participants.length === 0 ? (
                        <div className="text-[11.5px] text-muted">No qualifying participant detail recorded.</div>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {r.participants.map((p) => {
                            const pnl = BigInt(p.netUsdMicro || "0");
                            return (
                              <Link
                                key={`${p.wallet}:${p.firstTs}`}
                                href={`/wallets/${p.wallet}`}
                                title={`${p.label} · ${p.role.replace(/_/g, " ")} · ${p.tier.replace(/_/g, " ")}${p.score !== null ? ` · score ${Math.round(p.score)}` : ""} · ${p.buyCount} buy / ${p.sellCount} sell · net ${formatUsdMicro(pnl, { sign: true })}`}
                                className="inline-flex items-center gap-1.5 rounded border border-line bg-surface px-2 py-1 text-[11px] hover:border-info/40"
                              >
                                <span className="text-ink font-medium">{p.label}</span>
                                <span className={`num ${p.side === "accumulating" ? "text-positive" : p.side === "distributing" ? "text-negative" : "text-muted"}`}>
                                  {p.side === "accumulating" ? "accumulating" : p.side === "distributing" ? "distributing" : "mixed"}
                                </span>
                                <span className="num text-faint">{formatUsdMicro(pnl, { sign: true, compact: true })}</span>
                                {p.clusterId && <span className="text-[9.5px] text-info">cluster</span>}
                              </Link>
                            );
                          })}
                        </div>
                      )}
                      <p className="text-[10px] text-faint mt-2 leading-snug">
                        Accumulating/distributing describes each participant&apos;s observed net side on this token. A participant can be selling while others buy.
                      </p>
                    </div>
                  </div>

                  {/* Evidence */}
                  {r.evidenceSummary.length > 0 && (
                    <div className="mt-3 rounded-md border border-line bg-bg/40 px-3 py-2.5">
                      <div className="label mb-1.5">Evidence summary</div>
                      <ul className="space-y-1 text-[11.5px] text-muted leading-snug">
                        {r.evidenceSummary.map((e, i) => (
                          <li key={i} className="flex gap-1.5">
                            <span className="text-faint">•</span>
                            <span>{e}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Methodology
        title={isInsider ? "Insider Coins methodology & limitations" : "Top Coins methodology & limitations"}
        items={result.methodology}
        limitations={result.limitations}
        notes={[
          isInsider
            ? "Qualifying wallets: insider-candidate wallets (Early Launch Pattern score at/above threshold with at least one qualifying launch) or high-skill traders participating early in a launch as part of a verified cluster. Check the Evidence summary on each token."
            : "Qualifying buyers: tracked wallets with strong Copy Trading score under the default profile (≥ 70) or verified Trading Skill score ≥ 70 with acceptable risk discipline, low automation score and sufficient closed-trade sample.",
          "Candidate wallet count and independent cluster count are shown separately. Same-cluster activity is never treated as independent confirmation; clusters are collapsed to one participant.",
          "Token risk flags are observations from indexed liquidity, deployer and price data. No flag means not observed, not safe. Prices and liquidity are the latest observed synthetic/live values and may be stale.",
          "Market cap/FDV are shown only when a reliable observed value exists; otherwise left as an explicit dash.",
        ]}
      />

      <div className="text-[10.5px] text-faint flex flex-wrap items-center justify-between gap-2">
        <span>
          Computed {new Date(now * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC · {result.items.length} row(s) · source {result.dataSource}
        </span>
        <InlineLink href={isInsider ? "/insider-coins" : "/top-coins"}>Reload list</InlineLink>
      </div>
    </div>
  );
}
