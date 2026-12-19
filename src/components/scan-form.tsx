"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, CheckCircle2, CircleAlert, Loader2, ShieldAlert, XCircle } from "lucide-react";

interface ScanStep {
  key: string;
  label: string;
  status: "pending" | "active" | "done" | "skipped" | "failed";
  detail: string;
}

interface ScanResult {
  jobId: string;
  address: string;
  status: "complete" | "partial" | "failed";
  reused: boolean;
  isEntity: boolean;
  entity: { name: string; kind: string; description: string } | null;
  steps: ScanStep[];
  durationMs: number;
  coverage: { coveragePct: number; signatureCoverage: number; pnlCompleteness: string } | null;
  hasAnalytics: boolean;
  eventsFound: number;
  signaturesFound: number;
  dataSource: string;
  message: string;
  popularity: { scansToday: number; totalScans: number };
}

const PROGRESS_STEPS = [
  "Validating address",
  "Resolving wallet / entity",
  "Checking indexed coverage",
  "Loading existing analytics",
  "Backfilling missing history",
  "Updating relationship graph",
  "Reconstructing FIFO positions",
  "Calculating explainable scores",
  "Updating paper calls & token discovery",
  "Ready",
];

/** Small "force refresh" action for an already-indexed wallet page. */
export function RescanButton({ address }: { address: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <span className="inline-flex items-center gap-1.5">
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setMsg(null);
          try {
            const res = await fetch("/api/wallets/scan", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ address, force: true }),
            });
            const json = await res.json();
            if (json.ok) {
              setMsg("Refreshed");
              router.refresh();
            } else {
              setMsg(json.error?.message ?? "Refresh failed");
            }
          } catch {
            setMsg("Network error — retry is safe");
          } finally {
            setBusy(false);
          }
        }}
        className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 h-8 text-[11.5px] text-muted hover:text-ink hover:border-faint disabled:opacity-50 cursor-pointer"
        title="Re-fetch history and recompute analytics, positions and scores for this wallet"
      >
        {busy ? <Loader2 size={12} className="animate-spin" /> : <ShieldAlert size={12} />}
        {busy ? "Refreshing…" : "Force refresh"}
      </button>
      {msg && <span className="text-[10.5px] text-faint">{msg}</span>}
    </span>
  );
}

export function ScanForm({ initialAddress = "", compact = false, autoStart = false }: { initialAddress?: string; compact?: boolean; autoStart?: boolean }) {
  const router = useRouter();
  const [address, setAddress] = useState(initialAddress);
  const [force, setForce] = useState(false);
  const [running, setRunning] = useState(false);
  const [stage, setStage] = useState(0);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timers = useRef<ReturnType<typeof setInterval>[]>([]);
  const autoRan = useRef(false);

  const stopTimers = () => {
    for (const t of timers.current) clearInterval(t);
    timers.current = [];
  };

  const startProgress = () => {
    setStage(0);
    const t = setInterval(() => {
      setStage((s) => Math.min(s + 1, PROGRESS_STEPS.length - 2));
    }, 260);
    timers.current.push(t);
  };

  const submit = async (addr?: string) => {
    const target = (addr ?? address).trim();
    if (!target) {
      setError("Paste a Solana wallet address to scan.");
      return;
    }
    setRunning(true);
    setResult(null);
    setError(null);
    startProgress();
    try {
      const res = await fetch("/api/wallets/scan", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: target, force }),
      });
      const json = await res.json();
      stopTimers();
      if (!json.ok) {
        setError(json.error?.message ?? "Scan failed. Retry is safe.");
        return;
      }
      const data = json.data as ScanResult;
      setResult(data);
      setStage(PROGRESS_STEPS.length);
      if (data.hasAnalytics) router.refresh();
    } catch {
      stopTimers();
      setError("Network error while scanning. Retrying is safe; no partial wallet state is created.");
    } finally {
      stopTimers();
      setRunning(false);
    }
  };

  // Auto-run once when arriving from a pasted address that is not indexed yet.
  useEffect(() => {
    if (!autoStart || autoRan.current) return;
    if (!initialAddress.trim()) return;
    autoRan.current = true;
    void submit(initialAddress);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart, initialAddress]);

  const statusIcon = (s: ScanStep["status"]) => {
    if (s === "done") return <CheckCircle2 size={12} className="text-positive" />;
    if (s === "skipped") return <span className="w-3 h-3 rounded-full border border-faint inline-block" />;
    if (s === "failed") return <XCircle size={12} className="text-negative" />;
    if (s === "active") return <Loader2 size={12} className="animate-spin text-info" />;
    return <span className="w-3 h-3 rounded-full border border-line inline-block" />;
  };

  return (
    <div className="w-full">
      <form
        className="flex flex-col sm:flex-row gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <input
          type="text"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          spellCheck={false}
          autoComplete="off"
          placeholder="Paste a Solana wallet address (base58, 32-byte public key)…"
          className={`flex-1 !text-[12.5px] num ${compact ? "" : "!min-h-[38px] !px-3"}`}
          aria-label="Solana wallet address"
        />
        <label className="flex items-center gap-1.5 text-[11.5px] text-muted whitespace-nowrap px-1" title="Ignore fresh cached analytics and re-fetch/rebuild">
          <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
          Force refresh
        </label>
        <button
          type="submit"
          disabled={running}
          className="inline-flex items-center justify-center gap-1.5 rounded-md border border-info/40 bg-info/15 px-3.5 min-h-[38px] text-[12.5px] font-semibold text-info hover:bg-info/20 disabled:opacity-50 cursor-pointer"
        >
          {running ? <Loader2 size={13} className="animate-spin" /> : <ShieldAlert size={13} />}
          {running ? "Scanning…" : "Scan wallet"}
        </button>
      </form>

      {error && (
        <div className="mt-2.5 rounded-md border border-negative/35 bg-negative/5 px-3 py-2 text-[12px] text-negative flex items-start gap-2">
          <CircleAlert size={13} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {running && (
        <div className="mt-3 rounded-lg border border-line bg-surface p-3">
          <div className="label mb-2">Scan pipeline · step {Math.min(stage + 1, PROGRESS_STEPS.length)} of {PROGRESS_STEPS.length}</div>
          <ol className="space-y-1">
            {PROGRESS_STEPS.map((label, i) => (
              <li key={label} className={`flex items-center gap-2 text-[12px] ${i < stage ? "text-muted" : i === stage ? "text-ink" : "text-faint"}`}>
                {i < stage ? <CheckCircle2 size={12} className="text-positive" /> : i === stage ? <Loader2 size={12} className="animate-spin text-info" /> : <span className="w-3 h-3 rounded-full border border-line inline-block" />}
                {label}
              </li>
            ))}
          </ol>
        </div>
      )}

      {result && (
        <div className="mt-3 rounded-lg border border-line bg-surface overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 px-3.5 py-2.5 border-b border-line">
            {result.status === "complete" ? (
              <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-positive"><CheckCircle2 size={13} /> Scan complete</span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-warning"><CircleAlert size={13} /> Partial coverage</span>
            )}
            {result.reused && <span className="rounded border border-info/30 bg-info/10 px-1.5 py-[1px] text-[10.5px] text-info">Reused cached analytics</span>}
            <span className="label ml-auto">{(result.durationMs / 1000).toFixed(2)}s · {result.dataSource} · job {result.jobId.slice(0, 8)}</span>
          </div>
          <div className="px-3.5 py-3">
            <p className="text-[12px] text-muted leading-relaxed">{result.message}</p>
            <ol className="mt-3 space-y-1.5">
              {result.steps.map((s, i) => (
                <li key={i} className="flex items-start gap-2 text-[12px]">
                  <span className="mt-[2px]">{statusIcon(s.status)}</span>
                  <span className="min-w-0">
                    <span className={s.status === "skipped" ? "text-faint" : "text-ink"}>{s.label}</span>
                    {s.status === "skipped" && <span className="label ml-1.5">skipped</span>}
                    {s.detail && <span className="block text-[11px] text-muted leading-snug">{s.detail}</span>}
                  </span>
                </li>
              ))}
            </ol>
            {result.isEntity && result.entity && (
              <div className="mt-3 rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-[12px] text-muted">
                <span className="text-warning font-semibold">{result.entity.name}</span> — {result.entity.description}
              </div>
            )}
            {result.hasAnalytics && (
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <Link href={`/wallets/${result.address}`} className="inline-flex items-center gap-1.5 rounded-md border border-info/40 bg-info/15 px-3 py-1.5 text-[12px] font-semibold text-info hover:bg-info/20">
                  Open wallet analysis <ArrowRight size={12} />
                </Link>
                <span className="text-[11px] text-muted">
                  Coverage {result.coverage ? `${Math.round(result.coverage.coveragePct)}%` : "—"} · {result.eventsFound} canonical event(s) · PnL completeness {result.coverage?.pnlCompleteness ?? "—"}
                </span>
              </div>
            )}
            {!result.hasAnalytics && !result.isEntity && (
              <div className="mt-2 text-[11px] text-faint">
                No trading analytics were computed and nothing was fabricated for this address.
              </div>
            )}
            <div className="mt-2 text-[10.5px] text-faint">Anonymous scan count for this wallet: {result.popularity.scansToday} today · {result.popularity.totalScans} total (aggregate only).</div>
          </div>
        </div>
      )}
    </div>
  );
}
