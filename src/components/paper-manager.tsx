"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { FlaskConical, Loader2, Play, Plus, RefreshCw, Trash2 } from "lucide-react";
import type { PaperPerformance, PaperPortfolioSummary } from "@/lib/services/paper";
import type { RunSimulationResult } from "@/lib/services/simulations";
import type { ProfileRecord } from "@/lib/services/profiles";
import type { SimulationProfileParams, SimulationResult } from "@/lib/domain/types";
import {
  formatCompactDuration,
  formatDateTime,
  formatPct,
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
  Notice,
  Stat,
  Tabs,
} from "@/components/ui";
import { LineChart } from "@/components/charts";
import { CallStatusBadge, CallTypeBadge, RiskFlagList } from "@/components/domain-badges";

interface ApiEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: { code: string; message: string; details?: unknown };
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  let json: ApiEnvelope<T> | null = null;
  try {
    json = (await res.json()) as ApiEnvelope<T>;
  } catch {
    /* ignore */
  }
  if (!res.ok || !json?.ok) throw new Error(json?.error?.message ?? `Request failed (${res.status})`);
  return json.data as T;
}

function Pnl({ value, compact = true }: { value: string | bigint | null | undefined; compact?: boolean }) {
  if (value === null || value === undefined) return <span className="num text-faint">—</span>;
  const v = typeof value === "bigint" ? value : BigInt(value);
  return <span className={`num ${v > 0n ? "text-positive" : v < 0n ? "text-negative" : "text-muted"}`}>{formatUsdMicro(v, { sign: true, compact })}</span>;
}

type PaperTab = "portfolios" | "simulate" | "profiles";

const PARAM_ROWS: Array<{ key: keyof SimulationProfileParams; label: string; hint: string; kind: "number" | "int" | "mode" }> = [
  { key: "detectionDelaySec", label: "Detection delay (s)", hint: "Time from first observation until the follower notices the signal", kind: "number" },
  { key: "executionLatencySec", label: "Execution latency (s)", hint: "Extra delay before the simulated transaction lands", kind: "number" },
  { key: "slippageBps", label: "Slippage (bps)", hint: "Adverse fill movement applied on entries and exits", kind: "number" },
  { key: "dexFeeBps", label: "DEX fee (bps)", hint: "Pool swap fee on each simulated leg", kind: "number" },
  { key: "maxPriceImpactPct", label: "Max price impact (%)", hint: "Orders whose modeled AMM impact exceeds this are rejected", kind: "number" },
  { key: "minLiquidityUsd", label: "Min liquidity (USD)", hint: "Pools thinner than this are rejected", kind: "number" },
  { key: "minFillUsd", label: "Min fill (USD)", hint: "Orders below this notional are rejected", kind: "number" },
  { key: "maxOrderPctOfLiquidity", label: "Max order % of liquidity", hint: "Cap relative to observed pool liquidity", kind: "number" },
  { key: "maxPositionPctOfEquity", label: "Max position % of equity", hint: "Per-token concentration cap", kind: "number" },
  { key: "maxPortfolioExposurePct", label: "Max portfolio exposure %", hint: "Total deployed capital cap", kind: "number" },
  { key: "maxConcurrentPositions", label: "Max concurrent positions", hint: "Open positions cap", kind: "int" },
  { key: "percentEquity", label: "Percent equity per entry (%)", hint: "Used when sizing mode is percent", kind: "number" },
  { key: "orderSizeUsd", label: "Fixed order size (USD)", hint: "Used when sizing mode is fixed", kind: "number" },
  { key: "stopLossPct", label: "Stop loss (%)", hint: "Exit rule threshold (0 disables)", kind: "number" },
  { key: "takeProfitPct", label: "Take profit (%)", hint: "Exit rule threshold (0 disables)", kind: "number" },
  { key: "maxHoldingHours", label: "Max holding (hours)", hint: "Time stop for open positions (0 disables)", kind: "number" },
  { key: "failureRate", label: "Simulated failure rate (0..1)", hint: "Probability an attempted transaction fails on-chain", kind: "number" },
  { key: "baseFeeLamports", label: "Base network fee (lamports)", hint: "Solana signature fee per transaction", kind: "int" },
  { key: "priorityFeeLamports", label: "Priority fee (lamports)", hint: "Priority fee per transaction", kind: "int" },
  { key: "feeSolPriceUsd", label: "SOL price for fees (USD)", hint: "Modelled SOL/USD used to value network fees", kind: "number" },
];

export function PaperManager({
  initialProfiles,
  initialPortfolios,
  initialRuns,
  initialWallet,
}: {
  initialProfiles: ProfileRecord[];
  initialPortfolios: PaperPortfolioSummary[];
  initialRuns: RunSimulationResult[];
  initialWallet: string;
}) {
  const [tab, setTab] = useState<PaperTab>("portfolios");
  const [profiles, setProfiles] = useState(initialProfiles);
  const [portfolios, setPortfolios] = useState(initialPortfolios);
  const [selectedId, setSelectedId] = useState<string | null>(initialPortfolios[0]?.portfolio.id ?? null);
  const [perf, setPerf] = useState<PaperPerformance | null>(null);
  const [perfError, setPerfError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create portfolio form
  const [pfName, setPfName] = useState("");
  const [pfProfile, setPfProfile] = useState(initialProfiles.find((p) => p.id === "standard")?.id ?? initialProfiles[0]?.id ?? "standard");
  const [pfBalance, setPfBalance] = useState("10000");
  const [pfBackfill, setPfBackfill] = useState(false);
  const [creatingPf, setCreatingPf] = useState(false);

  // Simulation runner
  const [simWallet, setSimWallet] = useState(initialWallet);
  const [simProfile, setSimProfile] = useState("standard");
  const [runningSim, setRunningSim] = useState(false);
  const [simResult, setSimResult] = useState<RunSimulationResult | null>(null);
  const [runs, setRuns] = useState(initialRuns);

  // Custom profile builder
  const [cpName, setCpName] = useState("");
  const [cpBase, setCpBase] = useState("standard");
  const [cpSizing, setCpSizing] = useState<"percent" | "fixed">("percent");
  const [cpMirrorSells, setCpMirrorSells] = useState(true);
  const [cpValues, setCpValues] = useState<Record<string, string>>({});
  const [savingProfile, setSavingProfile] = useState(false);

  const baseParams = useMemo(() => profiles.find((p) => p.id === cpBase)?.params ?? profiles[0]?.params ?? null, [profiles, cpBase]);
  const selectedProfile = profiles.find((p) => p.id === pfProfile) ?? profiles[0];

  const loadPerformance = useCallback(async (id: string) => {
    setPerfError(null);
    try {
      const data = await api<PaperPerformance>(`/api/paper-portfolios/${id}/performance`);
      setPerf(data);
    } catch (e) {
      setPerf(null);
      setPerfError(e instanceof Error ? e.message : "Could not load performance");
    }
  }, []);

  useEffect(() => {
    if (selectedId) void loadPerformance(selectedId);
    else setPerf(null);
  }, [selectedId, loadPerformance]);

  const refreshPortfolios = useCallback(async (preferId?: string) => {
    const data = await api<{ items: PaperPortfolioSummary[] }>("/api/paper-portfolios");
    setPortfolios(data.items);
    setSelectedId((cur) => preferId ?? (cur && data.items.some((p) => p.portfolio.id === cur) ? cur : data.items[0]?.portfolio.id ?? null));
  }, []);

  const createPortfolio = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setCreatingPf(true);
    try {
      const balance = Number(pfBalance);
      const created = await api<{ portfolio: { id: string } }>("/api/paper-portfolios", {
        method: "POST",
        body: JSON.stringify({
          name: pfName.trim() || undefined,
          profileId: pfProfile,
          startingBalanceUsd: Number.isFinite(balance) ? balance : undefined,
          backfillHistory: pfBackfill,
        }),
      });
      setPfName("");
      setPfBackfill(false);
      await refreshPortfolios(created.portfolio.id);
      setNotice(
        pfBackfill
          ? "Created a hindsight-replay portfolio. It backfills from the earliest stored call and is labelled explicitly as hindsight replay."
          : "Created a forward-only paper portfolio. It will follow entry-eligible calls created after this moment; existing historical calls are not backfilled.",
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create portfolio");
    } finally {
      setCreatingPf(false);
    }
  };

  const deletePortfolio = async (id: string) => {
    setError(null);
    setNotice(null);
    try {
      await api(`/api/paper-portfolios/${id}`, { method: "DELETE" });
      if (selectedId === id) {
        setSelectedId(null);
        setPerf(null);
      }
      await refreshPortfolios();
      setNotice("Paper portfolio deleted. Stored call history and simulation runs are unchanged.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete portfolio");
    }
  };

  const runSim = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setRunningSim(true);
    try {
      const data = await api<RunSimulationResult>("/api/simulations/run", {
        method: "POST",
        body: JSON.stringify({ wallet: simWallet.trim(), profileId: simProfile }),
      });
      setSimResult(data);
      setRuns((cur) => [data, ...cur].slice(0, 12));
    } catch (e2) {
      setError(e2 instanceof Error ? e2.message : "Simulation failed");
    } finally {
      setRunningSim(false);
    }
  };

  const createProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!cpName.trim() || cpName.trim().length < 2) {
      setError("Profile name must be at least 2 characters.");
      return;
    }
    setSavingProfile(true);
    try {
      const params: Record<string, number | boolean | string> = { sizingMode: cpSizing, mirrorTraderSells: cpMirrorSells };
      for (const row of PARAM_ROWS) {
        const raw = cpValues[row.key as string];
        if (raw === undefined || raw.trim() === "") continue;
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0) throw new Error(`${row.label} must be a non-negative number.`);
        params[row.key as string] = row.kind === "int" ? Math.round(n) : n;
      }
      const created = await api<ProfileRecord>("/api/simulations/profiles", {
        method: "POST",
        body: JSON.stringify({ name: cpName.trim(), description: "User-defined paper execution profile.", params }),
      });
      setProfiles((cur) => [...cur, created]);
      setCpName("");
      setCpValues({});
      setPfProfile(created.id);
      setSimProfile(created.id);
      setNotice(`Custom profile "${created.name}" created (${created.id}). It is private to this browser identity and can be used for portfolios and simulations.`);
    } catch (e2) {
      setError(e2 instanceof Error ? e2.message : "Could not create profile");
    } finally {
      setSavingProfile(false);
    }
  };

  const deleteProfile = async (id: string) => {
    setError(null);
    setNotice(null);
    try {
      await api(`/api/simulations/profiles/${id}`, { method: "DELETE" });
      setProfiles((cur) => cur.filter((p) => p.id !== id));
      if (pfProfile === id) setPfProfile("standard");
      if (simProfile === id) setSimProfile("standard");
      setNotice("Custom profile deleted. Existing paper portfolios that referenced it will report a profile-missing error until edited or removed.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete profile");
    }
  };

  const tabs = [
    { href: "#portfolios", label: "Paper portfolios", active: tab === "portfolios", count: portfolios.length },
    { href: "#simulate", label: "Wallet copy simulation", active: tab === "simulate" },
    { href: "#profiles", label: "Execution profiles", active: tab === "profiles", count: profiles.length },
  ];

  return (
    <div className="space-y-4">
      <div
        onClick={(e) => {
          const a = (e.target as HTMLElement).closest("a");
          if (!a) return;
          const href = a.getAttribute("href");
          if (href && href.startsWith("#")) {
            e.preventDefault();
            setTab(href.slice(1) as PaperTab);
          }
        }}
      >
        <Tabs tabs={tabs} />
      </div>

      {error && (
        <Notice tone="negative" title="Action failed">
          {error}
        </Notice>
      )}
      {notice && (
        <Notice tone="info" title="Done">
          {notice}
        </Notice>
      )}

      {tab === "portfolios" && (
        <div className="space-y-4">
          <Card title="Create a paper portfolio" subtitle="Forward books follow only entry-eligible calls created after the portfolio exists. Ticking hindsight replay explicitly backfills from the earliest stored call and labels the book as hindsight_replay.">
            <form onSubmit={createPortfolio} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 items-end">
              <label className="flex flex-col gap-1 label">
                Portfolio name
                <input type="text" value={pfName} onChange={(e) => setPfName(e.target.value)} placeholder="e.g. Standard $10k forward" maxLength={80} />
              </label>
              <label className="flex flex-col gap-1 label">
                Execution profile
                <select value={pfProfile} onChange={(e) => setPfProfile(e.target.value)}>
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}{p.kind === "custom" ? " (custom)" : ""}</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 label">
                Starting balance (USD)
                <input type="number" min={100} max={100000000} step={100} value={pfBalance} onChange={(e) => setPfBalance(e.target.value)} />
              </label>
              <label className="flex items-start gap-2 text-[11.5px] text-muted pb-1.5">
                <input type="checkbox" checked={pfBackfill} onChange={(e) => setPfBackfill(e.target.checked)} className="mt-0.5" />
                <span>
                  <span className="text-ink font-medium">Backfill history (hindsight replay)</span>
                  <span className="block text-[10.5px] text-faint leading-snug">Not tradable in real time. Off = forward-only (honest default).</span>
                </span>
              </label>
              <button
                type="submit"
                disabled={creatingPf || !selectedProfile}
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-info/40 bg-info/10 px-3 h-[32px] text-[12px] font-semibold text-info hover:bg-info/20 disabled:opacity-50 cursor-pointer"
              >
                {creatingPf ? <Loader2 size={12} className="animate-spin" /> : <Plus size={13} />} Create paper book
              </button>
            </form>
            {selectedProfile && (
              <p className="text-[10.5px] text-faint mt-2 leading-relaxed">
                Selected profile: <span className="text-muted">{selectedProfile.description}</span>
              </p>
            )}
          </Card>

          {portfolios.length === 0 ? (
            <EmptyState title="No paper portfolios yet">
              A forward book starts empty — it only follows calls generated after creation, so the first position may take time to appear. Tick <span className="text-ink">Backfill history</span> above if
              you want to replay existing calls, clearly labelled as hindsight.
            </EmptyState>
          ) : (
            <div className="grid gap-4 xl:grid-cols-[320px_minmax(0,1fr)]">
              <div className="space-y-2.5">
                {portfolios.map((p) => {
                  const active = p.portfolio.id === selectedId;
                  const net = BigInt(p.netPnlMicro);
                  return (
                    <div
                      key={p.portfolio.id}
                      className={`rounded-lg border px-3.5 py-3 transition-colors ${active ? "border-info/50 bg-info/[0.05]" : "border-line bg-surface"}`}
                    >
                      <button type="button" onClick={() => setSelectedId(p.portfolio.id)} className="w-full text-left cursor-pointer">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12.5px] font-semibold text-ink truncate">{p.portfolio.name}</span>
                          <Badge tone={p.portfolio.trackingMode === "hindsight_replay" ? "warning" : "info"}>
                            {p.portfolio.trackingMode === "hindsight_replay" ? "hindsight replay" : "forward"}
                          </Badge>
                        </div>
                        <div className="text-[10.5px] text-faint mt-0.5">
                          {p.profileName} · from {formatDateTime(p.portfolio.backfillFromTs ?? Math.floor(new Date(p.portfolio.createdAt).getTime() / 1000))}
                        </div>
                        <div className="flex items-end justify-between mt-2">
                          <div>
                            <div className="label">Net PnL</div>
                            <Pnl value={p.netPnlMicro} />
                          </div>
                          <div className="text-right">
                            <div className="label">ROI</div>
                            <div className={`num text-[13px] font-semibold ${p.roiPct > 0 ? "text-positive" : p.roiPct < 0 ? "text-negative" : "text-ink"}`}>{formatPct(p.roiPct, { sign: true })}</div>
                          </div>
                        </div>
                        <div className="text-[10.5px] text-muted mt-2">
                          {p.callsFollowed} followed · {p.openPositions} active · {p.closedPositions} closed ({p.wins}W/{p.losses}L) · {p.skipped} skipped
                        </div>
                      </button>
                      <div className="flex items-center justify-between mt-2 pt-2 border-t border-line-soft">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedId(p.portfolio.id);
                            void loadPerformance(p.portfolio.id);
                          }}
                          className="inline-flex items-center gap-1 text-[11px] text-info hover:underline cursor-pointer"
                        >
                          <RefreshCw size={10} /> Recompute / view
                        </button>
                        <button
                          type="button"
                          onClick={() => void deletePortfolio(p.portfolio.id)}
                          className="inline-flex items-center gap-1 text-[11px] text-faint hover:text-negative cursor-pointer"
                        >
                          <Trash2 size={10} /> Delete
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="min-w-0">
                {!selectedId ? (
                  <EmptyState title="Select a portfolio to view its deterministic paper performance" />
                ) : perfError ? (
                  <Notice tone="negative" title="Performance unavailable">{perfError}</Notice>
                ) : !perf ? (
                  <div className="rounded-lg border border-line bg-surface px-5 py-10 text-center text-[12px] text-muted">
                    <Loader2 size={14} className="animate-spin inline mr-2" /> Computing paper performance from immutable call history…
                  </div>
                ) : (
                  <PortfolioPerformance perf={perf} onReload={() => void loadPerformance(perf.portfolio.id)} />
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {tab === "simulate" && (
        <div className="space-y-4">
          <Card title="Run a copy-trading simulation for any wallet" subtitle="Replays the wallet's indexed events as a hypothetical follower under an execution profile: detection delay, latency, fees, slippage, AMM price impact, liquidity caps, position/exposure limits and exit rules. Paper only.">
            <form onSubmit={runSim} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_220px_auto] items-end">
              <label className="flex flex-col gap-1 label">
                Wallet address
                <input type="text" value={simWallet} onChange={(e) => setSimWallet(e.target.value)} placeholder="Solana wallet address" spellCheck={false} />
              </label>
              <label className="flex flex-col gap-1 label">
                Execution profile
                <select value={simProfile} onChange={(e) => setSimProfile(e.target.value)}>
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}{p.kind === "custom" ? " (custom)" : ""}</option>
                  ))}
                </select>
              </label>
              <button
                type="submit"
                disabled={runningSim || simWallet.trim().length < 32}
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-info/40 bg-info/10 px-3 h-[32px] text-[12px] font-semibold text-info hover:bg-info/20 disabled:opacity-50 cursor-pointer"
              >
                {runningSim ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />} Run simulation
              </button>
            </form>
            <p className="text-[10.5px] text-faint mt-2">
              Stored runs are linked to this anonymous device. Running a simulation never places, signs or broadcasts an order.
            </p>
          </Card>

          {simResult && <SimulationResultCard data={simResult} />}

          <Card title="Recent stored simulation runs" subtitle="Persisted simulator outputs; parameters are hashed so results can be reproduced with the same simulator version." padded={false}>
            <div className="px-4 pb-3">
              {runs.length === 0 ? (
                <EmptyState title="No simulations run yet">Pick a wallet and profile above to run one.</EmptyState>
              ) : (
                <DataTable
                  compact
                  rows={runs}
                  rowKey={(r) => r.runId || `${r.wallet}:${r.computedAt}:${r.profile.id}`}
                  columns={[
                    {
                      key: "wallet",
                      header: "Wallet",
                      render: (r) => (
                        <Link href={`/wallets/${r.wallet}`} className="num text-info hover:underline">{shortAddress(r.wallet, 6)}</Link>
                      ),
                    },
                    { key: "profile", header: "Profile", render: (r) => <span className="text-ink">{r.profile.name}{r.profile.kind === "ad_hoc" ? " (ad-hoc)" : ""}</span> },
                    { key: "net", header: "Net PnL", align: "right", render: (r) => <Pnl value={r.result.netPnlMicro} /> },
                    { key: "roi", header: "Net ROI", align: "right", render: (r) => <span className={`num ${r.result.roiPct > 0 ? "text-positive" : r.result.roiPct < 0 ? "text-negative" : ""}`}>{formatPct(r.result.roiPct, { sign: true })}</span> },
                    { key: "buys", header: "Filled / rejected / missed", align: "right", render: (r) => <span className="num text-muted">{r.result.filled} / {r.result.rejected} / {r.result.missed}</span> },
                    { key: "dd", header: "Max DD", align: "right", render: (r) => <span className="num text-negative">{formatPct(r.result.maxDrawdownPct)}</span> },
                    { key: "src", header: "Source", render: (r) => <Badge tone={r.dataSource === "live" ? "positive" : "warning"}>{r.dataSource}</Badge> },
                    { key: "at", header: "Computed", render: (r) => <span className="num text-[11px] text-faint">{formatDateTime(r.computedAt)}</span> },
                  ]}
                />
              )}
            </div>
          </Card>
        </div>
      )}

      {tab === "profiles" && (
        <div className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-3">
            {profiles.map((p) => (
              <Card
                key={p.id}
                title={
                  <span className="inline-flex items-center gap-2">
                    {p.name}
                    <Badge tone={p.kind === "custom" ? "info" : "neutral"}>{p.kind}</Badge>
                  </span>
                }
                subtitle={p.description}
                right={
                  p.kind === "custom" ? (
                    <button type="button" onClick={() => void deleteProfile(p.id)} className="text-faint hover:text-negative cursor-pointer" title="Delete custom profile">
                      <Trash2 size={13} />
                    </button>
                  ) : undefined
                }
              >
                <div className="grid grid-cols-2 gap-x-4 text-[10.5px]">
                  <KV k="Sizing" v={<span className="num">{p.params.sizingMode === "percent" ? `${p.params.percentEquity}% equity` : `$${p.params.orderSizeUsd} fixed`}</span>} />
                  <KV k="Detection + latency" v={<span className="num">{p.params.detectionDelaySec}s + {p.params.executionLatencySec}s</span>} />
                  <KV k="Slippage / DEX fee" v={<span className="num">{p.params.slippageBps} / {p.params.dexFeeBps} bps</span>} />
                  <KV k="Max price impact" v={<span className="num">{p.params.maxPriceImpactPct}%</span>} />
                  <KV k="Min liquidity" v={<span className="num">{formatUsdMicro(Math.round(p.params.minLiquidityUsd * 1e6), { compact: true })}</span>} />
                  <KV k="Min fill" v={<span className="num">{formatUsdMicro(Math.round(p.params.minFillUsd * 1e6), { compact: true })}</span>} />
                  <KV k="Max order % liquidity" v={<span className="num">{p.params.maxOrderPctOfLiquidity}%</span>} />
                  <KV k="Position / exposure caps" v={<span className="num">{p.params.maxPositionPctOfEquity}% / {p.params.maxPortfolioExposurePct}%</span>} />
                  <KV k="Max concurrent" v={<span className="num">{p.params.maxConcurrentPositions}</span>} />
                  <KV k="Stop / take" v={<span className="num">{p.params.stopLossPct === null ? "off" : `${p.params.stopLossPct}%`} / {p.params.takeProfitPct === null ? "off" : `${p.params.takeProfitPct}%`}</span>} />
                  <KV k="Max holding" v={<span className="num">{p.params.maxHoldingHours === null ? "horizon only" : `${p.params.maxHoldingHours}h`}</span>} />
                  <KV k="Fee model (base / priority lamports · SOL price)" v={<span className="num">{p.params.baseFeeLamports} / {p.params.priorityFeeLamports} · ${p.params.feeSolPriceUsd}</span>} />
                </div>
                <div className="text-[10px] text-faint mt-2 break-all">id {p.id} · params hash {p.paramsHash.slice(0, 18)}…</div>
              </Card>
            ))}
          </div>

          <Card title="Create a custom execution profile" subtitle="Pick a built-in profile as a base, override only the parameters you need. Unknown or out-of-range values are rejected by Zod and the normalizer.">
            <form onSubmit={createProfile} className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="flex flex-col gap-1 label">
                  Profile name
                  <input type="text" value={cpName} onChange={(e) => setCpName(e.target.value)} placeholder="e.g. Slow $250 follower" maxLength={60} />
                </label>
                <label className="flex flex-col gap-1 label">
                  Base preset
                  <select value={cpBase} onChange={(e) => setCpBase(e.target.value)}>
                    {profiles.filter((p) => p.kind === "builtin").map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 label">
                  Sizing mode
                  <select value={cpSizing} onChange={(e) => setCpSizing(e.target.value as "percent" | "fixed")}>
                    <option value="percent">Percent of equity</option>
                    <option value="fixed">Fixed USD order size</option>
                  </select>
                </label>
              </div>
              <label className="inline-flex items-center gap-2 text-[11.5px] text-muted">
                <input type="checkbox" checked={cpMirrorSells} onChange={(e) => setCpMirrorSells(e.target.checked)} />
                Mirror trader sells proportionally (disable to exit only via stop/take/time/horizon rules)
              </label>
              <div className="grid gap-3 grid-cols-2 md:grid-cols-3 xl:grid-cols-5">
                {PARAM_ROWS.map((row) => {
                  const base = baseParams ? (baseParams[row.key] as number | string | boolean) : "";
                  const val = cpValues[row.key as string];
                  return (
                    <label key={row.key as string} className="flex flex-col gap-1 label" title={row.hint}>
                      {row.label}
                      <input
                        type="number"
                        min={0}
                        step={row.kind === "int" ? 1 : "any"}
                        value={val ?? ""}
                        placeholder={`base ${String(base)}`}
                        onChange={(e) => setCpValues((cur) => ({ ...cur, [row.key as string]: e.target.value }))}
                      />
                    </label>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="inline-flex items-center gap-1.5 rounded-md border border-info/40 bg-info/10 px-3 h-[32px] text-[12px] font-semibold text-info hover:bg-info/20 disabled:opacity-50 cursor-pointer"
                >
                  {savingProfile ? <Loader2 size={12} className="animate-spin" /> : <FlaskConical size={12} />} Save custom profile
                </button>
                <span className="text-[10.5px] text-faint">Custom profiles are visible only to this anonymous browser identity. Up to the API&apos;s per-user limits apply.</span>
              </div>
            </form>
          </Card>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Portfolio performance
// ---------------------------------------------------------------------------
function PortfolioPerformance({ perf, onReload }: { perf: PaperPerformance; onReload: () => void }) {
  const [showSkipped, setShowSkipped] = useState(false);
  const net = BigInt(perf.netPnlMicro);
  const start = BigInt(perf.startingBalanceMicro);
  const equityPoints = perf.equityCurve.map((p) => ({ ts: p.ts, value: Number(BigInt(p.equityMicro)) / 1e6 }));
  const initialEq = Number(start) / 1e6;

  return (
    <div className="space-y-4">
      <Card
        padded={false}
        title={
          <span className="inline-flex flex-wrap items-center gap-2">
            {perf.portfolio.name}
            <Badge tone={perf.trackingMode === "hindsight_replay" ? "warning" : "info"}>
              {perf.trackingMode === "hindsight_replay" ? "hindsight replay — backfilled" : "forward-only book"}
            </Badge>
            <Badge tone={perf.dataSource === "live" ? "positive" : "warning"}>{perf.dataSource}</Badge>
          </span>
        }
        subtitle={
          <>
            Profile <span className="text-ink">{perf.profile.name}</span> ({perf.profile.id}) · tracked from {formatDateTime(perf.trackedFromTs)}
            {perf.trackingMode === "forward" ? " (portfolio creation time)" : " (explicit backfill start)"} · recomputed {formatDateTime(perf.generatedAt)}
          </>
        }
        right={
          <button type="button" onClick={onReload} className="inline-flex items-center gap-1 rounded border border-line bg-elevated px-2 h-7 text-[11px] text-muted hover:text-ink cursor-pointer">
            <RefreshCw size={11} /> Recompute
          </button>
        }
      >
        <div className="px-4 pb-3 space-y-3">
          {perf.trackingMode === "forward" && perf.counts.followed === 0 && (
            <Notice tone="info" title="Forward-only: no eligible calls since this portfolio started">
              This book only follows entry-eligible calls created at/after {formatDateTime(perf.trackedFromTs)}. Earlier calls ({perf.counts.callsConsidered} considered in the window) are
              excluded by design, so it shows 0 followed until new calls are generated. To evaluate existing history, create a portfolio with <span className="text-ink">Backfill history</span>{" "}
              ticked — it will be labelled as a hindsight replay.
            </Notice>
          )}
          {perf.trackingMode === "hindsight_replay" && (
            <Notice tone="warning" title="Hindsight replay — not a real-time track record">
              This book backfills calls starting {formatDateTime(perf.trackedFromTs)}, before the portfolio existed. Results benefit from hindsight in choosing the period. Treat it as a
              methodology check, not evidence that the strategy could have been traded live.
            </Notice>
          )}
          {perf.counts.excludedNonEntryCalls > 0 && (
            <div className="text-[10.5px] text-faint">
              {perf.counts.excludedNonEntryCalls} non-entry call(s) in the tracking window (watch / avoid / exit / risk alerts) are informational only and never open positions.
            </div>
          )}

          <div className="grid gap-2.5 grid-cols-2 lg:grid-cols-6">
            <Stat label="Ending equity" value={formatUsdMicro(perf.endingEquityMicro, { compact: true })} sub={`started ${formatUsdMicro(perf.startingBalanceMicro, { compact: true })}`} />
            <Stat label="Net PnL" value={<Pnl value={perf.netPnlMicro} />} tone={net > 0n ? "positive" : net < 0n ? "negative" : "neutral"} sub={`realized ${formatUsdMicro(perf.realizedPnlMicro, { sign: true, compact: true })} · open mark ${formatUsdMicro(perf.unrealizedPnlMicro, { sign: true, compact: true })}`} />
            <Stat label="ROI" value={formatPct(perf.roiPct, { sign: true })} tone={perf.roiPct > 0 ? "positive" : perf.roiPct < 0 ? "negative" : "neutral"} sub="on starting balance" />
            <Stat label="Followed / considered" value={`${perf.counts.followed} / ${perf.counts.callsConsidered}`} sub={`${perf.counts.skippedMissed} missed · ${perf.counts.skippedRejected} rejected · ${perf.counts.skippedFailed} failed`} />
            <Stat label="Closed / active" value={`${perf.counts.closed} / ${perf.counts.active}`} sub={`${perf.counts.wins}W / ${perf.counts.losses}L · win rate ${formatPct(perf.winRate, { dp: 1 })}`} />
            <Stat label="Avg closed ROI" value={formatPct(perf.avgClosedRoiPct, { sign: true })} sub={`vs buy & hold ${formatPct(perf.avgBenchmarkPct, { sign: true })}`} />
          </div>

          {equityPoints.length > 1 && (
            <div className="rounded-md border border-line bg-bg/50 px-3 pt-2 pb-1">
              <LineChart
                points={equityPoints}
                baseline={initialEq}
                title="Paper equity curve (USD, including open position marks)"
                rangeLabel={`${perf.equityCurve[0] ? formatDateTime(perf.equityCurve[0].ts) : ""} → ${perf.equityCurve[perf.equityCurve.length - 1] ? formatDateTime(perf.equityCurve[perf.equityCurve.length - 1]!.ts) : ""}`}
                yFormat={(v) => formatUsdMicro(Math.round(v * 1e6), { compact: true, sign: false })}
                xFormat={(ts) => new Date(ts * 1000).toISOString().slice(5, 16).replace("T", " ")}
                color={Number(perf.netPnlMicro) >= 0 ? "#cbff8c" : "#ff6b6b"}
                fill="rgba(203,255,140,0.07)"
                height={180}
              />
            </div>
          )}
        </div>
      </Card>

      <Card title={`Simulated positions (${perf.positions.length})`} subtitle="Each followed entry call produces one simulated position under the execution rules. Entry reference, simulated fill, fees, ROI, exit reason and buy-and-hold benchmark are reported separately." padded={false}>
        <div className="px-4 pb-3">
          {perf.positions.length === 0 ? (
            <EmptyState title="No positions followed yet">
              {perf.trackingMode === "forward" ? "No entry-eligible calls have been created since this forward portfolio started." : "No entry-eligible calls exist in the backfill window."}
            </EmptyState>
          ) : (
            <DataTable
              compact
              rows={perf.positions}
              rowKey={(p) => p.callId}
              columns={[
                {
                  key: "call",
                  header: "Call / token",
                  render: (p) => (
                    <div className="min-w-[130px]">
                      <div className="flex items-center gap-1.5">
                        <CallTypeBadge type={p.callType} label={p.callTypeLabel} />
                        <Link href={`/calls/${p.callId}`} className="text-ink hover:text-info font-medium">${p.tokenSymbol}</Link>
                      </div>
                      <div className="text-[10px] text-faint mt-0.5 max-w-[190px] truncate">{p.triggerLabel}</div>
                    </div>
                  ),
                },
                { key: "created", header: "First observed", render: (p) => <span className="num text-[10.5px] text-muted">{formatDateTime(p.firstObservableAt)}</span> },
                { key: "attempt", header: "Attempt", render: (p) => <span className="num text-[10.5px] text-faint">{p.attemptTs ? formatDateTime(p.attemptTs) : "—"}</span> },
                { key: "status", header: "Status", render: (p) => <CallStatusBadge status={p.isOpen ? "active" : p.isClosed ? "closed" : p.status} /> },
                {
                  key: "entry",
                  header: "Reference → fill",
                  align: "right",
                  render: (p) => (
                    <span className="num text-[10.5px] text-muted">
                      {p.entryReferencePriceUsd ? `$${Number(p.entryReferencePriceUsd).toPrecision(4)}` : "—"} → {p.simulatedFillPriceUsd ? `$${Number(p.simulatedFillPriceUsd).toPrecision(4)}` : "—"}
                    </span>
                  ),
                },
                { key: "filled", header: "Filled / fees", align: "right", render: (p) => (<div><span className="num">{p.filledUsdMicro ? formatUsdMicro(p.filledUsdMicro, { compact: true }) : "—"}</span><div className="num text-[10px] text-faint">fees {formatUsdMicro(p.feesMicro, { compact: true })}</div></div>) },
                { key: "exit", header: "Exit px / reason", align: "right", render: (p) => (<div><span className="num">{p.exitPriceUsd ? `$${Number(p.exitPriceUsd).toPrecision(4)}` : "—"}</span><div className="text-[10px] text-faint">{p.exitReason ? p.exitReason.replace(/_/g, " ") : p.isOpen ? "open" : "—"}</div></div>) },
                { key: "pnl", header: "Sim PnL / ROI", align: "right", render: (p) => (<div><Pnl value={p.simulatedPnlMicro} /><div className={`num text-[10.5px] ${(p.simulatedRoiPct ?? 0) > 0 ? "text-positive" : (p.simulatedRoiPct ?? 0) < 0 ? "text-negative" : "text-faint"}`}>{formatPct(p.simulatedRoiPct, { sign: true })}</div></div>) },
                { key: "bench", header: "Buy & hold", align: "right", render: (p) => <span className="num text-[11px] text-muted">{formatPct(p.benchmarkBuyHoldPnlPct, { sign: true })}</span> },
                { key: "hold", header: "Held / exit time", align: "right", render: (p) => (<div><span className="num text-[11px]">{p.holdingSeconds !== null ? formatCompactDuration(p.holdingSeconds) : "—"}</span>{p.exitTsTs && <div className="num text-[10px] text-faint">{formatDateTime(p.exitTsTs)}</div>}</div>) },
                { key: "flags", header: "Risk flags", render: (p) => <RiskFlagList flags={p.riskFlags} max={2} /> },
              ]}
            />
          )}
          {perf.positions.some((p) => p.notes.length > 0) && (
            <details className="mt-3 text-[11px] text-muted">
              <summary className="cursor-pointer text-faint hover:text-ink">Simulation notes per position</summary>
              <ul className="mt-2 space-y-1.5">
                {perf.positions.filter((p) => p.notes.length > 0).map((p) => (
                  <li key={p.callId}>
                    <span className="text-ink">${p.tokenSymbol}</span>: {p.notes.join(" · ")}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </Card>

      <Card
        title={`Skipped / not followed (${perf.skipped.length})`}
        subtitle="Calls that were seen but not entered: missed fills, rejected risk/liquidity/sizing checks or simulated transaction failures, with the exact reason."
        right={
          <button type="button" onClick={() => setShowSkipped((v) => !v)} className="text-[11px] text-info hover:underline cursor-pointer">
            {showSkipped ? "Hide" : "Show"} skipped
          </button>
        }
        padded={false}
      >
        {showSkipped && (
          <div className="px-4 pb-3">
            {perf.skipped.length === 0 ? (
              <EmptyState title="No skipped entry calls" />
            ) : (
              <DataTable
                compact
                rows={perf.skipped}
                rowKey={(p, i) => `${p.callId}:${i}`}
                columns={[
                  { key: "token", header: "Token", render: (p) => (<Link href={`/calls/${p.callId}`} className="text-ink hover:text-info font-medium">${p.tokenSymbol}</Link>) },
                  { key: "type", header: "Call", render: (p) => <CallTypeBadge type={p.callType} label={p.callTypeLabel} /> },
                  { key: "trigger", header: "Trigger", render: (p) => <span className="text-[11px] text-muted">{p.triggerLabel}</span> },
                  { key: "at", header: "Observed", render: (p) => <span className="num text-[10.5px] text-faint">{formatDateTime(p.createdAt)}</span> },
                  { key: "status", header: "Result", render: (p) => <CallStatusBadge status={p.status} /> },
                  { key: "reason", header: "Reason", render: (p) => <span className="text-[11px] text-muted whitespace-normal max-w-[420px] block">{p.reason}</span> },
                ]}
              />
            )}
          </div>
        )}
      </Card>

      <div className="rounded-lg border border-line bg-surface px-4 py-3">
        <div className="label mb-1.5">Notes & assumptions</div>
        <ul className="space-y-1 text-[11px] text-muted leading-relaxed list-disc pl-4">
          {perf.notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
          <li>{perf.freshness.coverageNote}</li>
        </ul>
        <div className="text-[10.5px] text-faint mt-2">
          Paper trading only — no orders are placed, signed or broadcast. Performance is recomputed deterministically from immutable call history; positions and exit rules follow{" "}
          <InlineLink href="/settings">simulation methodology</InlineLink>.
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Wallet simulation result
// ---------------------------------------------------------------------------
function SimulationResultCard({ data }: { data: RunSimulationResult }) {
  const r: SimulationResult = data.result;
  return (
    <Card
      padded={false}
      title={
        <span className="inline-flex flex-wrap items-center gap-2">
          Simulation result · <Link href={`/wallets/${data.wallet}`} className="num text-info hover:underline">{shortAddress(data.wallet, 6)}</Link>
          <Badge tone="neutral">{data.profile.name}</Badge>
          <Badge tone={data.dataSource === "live" ? "positive" : "warning"}>{data.dataSource}</Badge>
        </span>
      }
      subtitle={`Simulator ${r.simulatorVersion} · profile ${data.profile.id} · params hash ${data.profile.paramsHash.slice(0, 16)}… · computed ${formatDateTime(data.computedAt)} · run ${data.runId || "not persisted"}`}
    >
      <div className="px-4 pb-3 space-y-3">
        <div className="grid gap-2.5 grid-cols-2 lg:grid-cols-6">
          <Stat label="Net ROI" value={formatPct(r.roiPct, { sign: true })} tone={r.roiPct > 0 ? "positive" : r.roiPct < 0 ? "negative" : "neutral"} />
          <Stat label="Net PnL" value={<Pnl value={r.netPnlMicro} />} />
          <Stat label="Ending equity" value={formatUsdMicro(r.endingEquityMicro, { compact: true })} sub={`started ${formatUsdMicro(r.startingBalanceMicro, { compact: true })}`} />
          <Stat label="Filled / attempted buys" value={`${r.filled} / ${r.attempted}`} sub={`${r.rejected} rejected · ${r.missed} missed · ${r.failed} failed`} />
          <Stat label="Closed trades" value={r.closedTrades} sub={`${r.winningTrades}W / ${r.losingTrades}L · win rate ${formatPct(r.winRate, { dp: 1 })}`} />
          <Stat label="Max drawdown" value={formatPct(r.maxDrawdownPct)} sub={`${formatUsdMicro(r.maxDrawdownMicro, { compact: true })} peak-to-trough`} />
        </div>
        <div className="grid gap-2.5 grid-cols-2 lg:grid-cols-6">
          <Stat label="Fees (DEX + network)" value={formatUsdMicro(r.feesTotalMicro, { compact: true })} sub={`${r.trades.length} simulated order leg(s)`} />
          <Stat label="Slippage cost" value={formatUsdMicro(r.slippageCostMicro, { compact: true })} sub="vs reference price" />
          <Stat label="Price impact cost" value={formatUsdMicro(r.priceImpactCostMicro, { compact: true })} sub="AMM impact model" />
          <Stat label="Avg entry delay" value={r.avgEntryDelaySec !== null ? `${r.avgEntryDelaySec.toFixed(1)}s` : "—"} sub="signal → attempted fill" />
          <Stat label="Unexitable positions" value={r.unexitablePositions} tone={r.unexitablePositions > 0 ? "warning" : "neutral"} sub="liquidity collapsed — marked at zero realizable value" />
          <Stat label="Open positions at snapshot" value={r.openPositions.length} sub={`${r.partial} partial fill(s)`} />
        </div>

        {data.delaySweep.length > 0 && (
          <div className="rounded-md border border-line bg-bg/50 px-3 pt-2 pb-1">
            <LineChart
              points={data.delaySweep.map((p, i) => ({ ts: i, value: p.roiPct }))}
              baseline={0}
              height={150}
              xFormat={(i) => `${data.delaySweep[Math.round(i)]?.delaySec ?? 0}s delay`}
              yFormat={(v) => `${v.toFixed(1)}%`}
              title="Net ROI sensitivity to additional detection delay"
              color="#c0e8f9"
              fill="rgba(192,232,249,0.08)"
            />
            <div className="mt-2 mb-2">
              <DataTable
                compact
                rows={data.delaySweep}
                rowKey={(p) => String(p.delaySec)}
                columns={[
                  { key: "d", header: "Delay", align: "right", render: (p) => <span className="num">{p.delaySec}s</span> },
                  { key: "roi", header: "Net ROI", align: "right", render: (p) => <span className={`num ${p.roiPct > 0 ? "text-positive" : p.roiPct < 0 ? "text-negative" : ""}`}>{formatPct(p.roiPct, { sign: true })}</span> },
                  { key: "pnl", header: "Net PnL", align: "right", render: (p) => <Pnl value={p.netPnlMicro} /> },
                  { key: "buys", header: "Filled / attempted buys", align: "right", render: (p) => <span className="num text-muted">{p.filledBuys}/{p.attemptedBuys}</span> },
                  { key: "missed", header: "Missed", align: "right", render: (p) => <span className="num text-warning">{p.missedBuys}</span> },
                ]}
              />
            </div>
          </div>
        )}

        <div className="rounded-md border border-line bg-bg/40 px-3 py-2">
          <div className="label mb-1">Assumptions for this run</div>
          <ul className="space-y-1 text-[11px] text-muted leading-relaxed list-disc pl-4">
            {data.notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </div>
        {r.trades.some((t) => t.flags.length > 0 || t.reason) && (
          <details className="text-[11px] text-muted">
            <summary className="cursor-pointer text-faint hover:text-ink">Per-order simulation notes (rejections, misses, flags)</summary>
            <ul className="mt-2 space-y-1">
              {r.trades
                .filter((t) => t.flags.length > 0 || t.reason)
                .slice(0, 40)
                .map((t) => (
                  <li key={t.id}>
                    <span className={t.side === "buy" ? "text-positive" : "text-warning"}>{t.side}</span> ${t.symbol} · {t.status}
                    {t.reason ? ` — ${t.reason}` : ""}
                    {t.flags.length > 0 ? ` · flags: ${t.flags.join(", ")}` : ""}
                    <span className="num text-faint"> · {formatDateTime(t.signalTs)}</span>
                  </li>
                ))}
            </ul>
          </details>
        )}
      </div>
    </Card>
  );
}

// Re-export to keep server page imports tidy.
export type { PaperPerformance };
