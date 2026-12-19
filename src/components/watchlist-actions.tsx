"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus, Trash2 } from "lucide-react";

async function callApi(url: string, init?: RequestInit): Promise<{ ok: boolean; message?: string }> {
  try {
    const res = await fetch(url, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
    let json: { ok?: boolean; error?: { message?: string } } | null = null;
    try {
      json = await res.json();
    } catch {
      /* ignore */
    }
    if (!res.ok || !json?.ok) return { ok: false, message: json?.error?.message ?? `Request failed (${res.status})` };
    return { ok: true };
  } catch {
    return { ok: false, message: "Network error — retry is safe" };
  }
}

export function RemoveWatchButton({
  kind,
  id,
  label,
  compact = false,
}: {
  kind: "wallet" | "cluster" | "token";
  id: string;
  label?: string;
  compact?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const base = kind === "wallet" ? "wallets" : kind === "cluster" ? "clusters" : "tokens";
  return (
    <span className="inline-flex items-center gap-1.5">
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          const res = await callApi(`/api/watchlist/${base}/${encodeURIComponent(id)}`, { method: "DELETE" });
          if (res.ok) {
            router.refresh();
          } else {
            setError(res.message ?? "Could not remove");
            setBusy(false);
          }
        }}
        className={`inline-flex items-center gap-1 text-[11px] text-faint hover:text-negative disabled:opacity-50 cursor-pointer ${compact ? "" : "rounded border border-line bg-surface px-2 h-7"}`}
        title={`Stop tracking ${label ?? id}. Historical records are kept; future monitoring stops.`}
      >
        {busy ? <Loader2 size={11} className="animate-spin" /> : <Trash2 size={11} />}
        {compact ? "Remove" : "Stop tracking"}
      </button>
      {error && <span className="text-[10px] text-negative">{error}</span>}
    </span>
  );
}

export function AddClusterWatchForm({ options }: { options: Array<{ id: string; label: string; walletCount: number }> }) {
  const router = useRouter();
  const [clusterId, setClusterId] = useState(options[0]?.id ?? "");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  if (options.length === 0) {
    return <p className="text-[11.5px] text-faint">No clusters are available in the indexed dataset to track.</p>;
  }

  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        setOkMsg(null);
        const res = await callApi("/api/watchlist/clusters", {
          method: "POST",
          body: JSON.stringify({ clusterId, source: "watchlist_page", notes: notes.trim() || undefined }),
        });
        if (res.ok) {
          setNotes("");
          setOkMsg("Cluster tracked. Monitoring starts now — only calls involving this cluster created after this moment count as signals.");
          router.refresh();
        } else {
          setError(res.message ?? "Could not track cluster");
        }
        setBusy(false);
      }}
      className="flex flex-wrap items-end gap-2.5"
    >
      <label className="flex flex-col gap-1 label">
        Cluster
        <select value={clusterId} onChange={(e) => setClusterId(e.target.value)} className="min-w-[240px]">
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label} — {o.walletCount} wallet(s)
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 label flex-1 min-w-[200px]">
        Notes (optional)
        <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} placeholder="Why are you tracking this cluster?" />
      </label>
      <button
        type="submit"
        disabled={busy || !clusterId}
        className="inline-flex items-center gap-1.5 rounded-md border border-info/40 bg-info/10 px-3 h-[32px] text-[12px] font-semibold text-info hover:bg-info/20 disabled:opacity-50 cursor-pointer"
      >
        {busy ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />} Track cluster
      </button>
      {error && <span className="text-[11px] text-negative w-full">{error}</span>}
      {okMsg && <span className="text-[11px] text-positive w-full">{okMsg}</span>}
    </form>
  );
}

const ALERT_RULES: Array<{ value: string; label: string }> = [
  { value: "any_swap", label: "Any swap by this wallet/token" },
  { value: "large_transfer", label: "Large transfer" },
  { value: "cluster_accumulation", label: "Cluster accumulation" },
  { value: "liquidity_drop", label: "Liquidity drop" },
  { value: "new_funding", label: "New funding / relationship" },
  { value: "insider_launch", label: "Insider-candidate early launch" },
];

export function AlertRuleForm({ defaultEntityType = "wallet", defaultEntityId = "" }: { defaultEntityType?: "wallet" | "cluster" | "token"; defaultEntityId?: string }) {
  const router = useRouter();
  const [entityType, setEntityType] = useState<"wallet" | "cluster" | "token">(defaultEntityType);
  const [entityId, setEntityId] = useState(defaultEntityId);
  const [ruleType, setRuleType] = useState("new_call");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        setOkMsg(null);
        const res = await callApi("/api/alerts", {
          method: "POST",
          body: JSON.stringify({ entityType, entityId: entityId.trim(), ruleType, enabled: true }),
        });
        if (res.ok) {
          setOkMsg("Alert rule saved. It only fires for matching calls/events recorded after the rule is created.");
          router.refresh();
        } else {
          setError(res.message ?? "Could not save alert rule");
        }
        setBusy(false);
      }}
      className="flex flex-wrap items-end gap-2.5"
    >
      <label className="flex flex-col gap-1 label">
        Entity type
        <select value={entityType} onChange={(e) => setEntityType(e.target.value as "wallet" | "cluster" | "token")}>
          <option value="wallet">Wallet</option>
          <option value="cluster">Cluster</option>
          <option value="token">Token</option>
        </select>
      </label>
      <label className="flex flex-col gap-1 label flex-1 min-w-[240px]">
        Entity ID (wallet address, cluster UUID or token mint)
        <input type="text" value={entityId} onChange={(e) => setEntityId(e.target.value)} placeholder="Paste an ID or copy one from a tracked item" spellCheck={false} />
      </label>
      <label className="flex flex-col gap-1 label">
        Alert on
        <select value={ruleType} onChange={(e) => setRuleType(e.target.value)}>
          {ALERT_RULES.map((r) => (
            <option key={r.value} value={r.value}>{r.label}</option>
          ))}
        </select>
      </label>
      <button
        type="submit"
        disabled={busy || entityId.trim().length < 1}
        className="inline-flex items-center gap-1.5 rounded-md border border-info/40 bg-info/10 px-3 h-[32px] text-[12px] font-semibold text-info hover:bg-info/20 disabled:opacity-50 cursor-pointer"
      >
        {busy ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />} Add alert rule
      </button>
      {error && <span className="text-[11px] text-negative w-full">{error}</span>}
      {okMsg && <span className="text-[11px] text-positive w-full">{okMsg}</span>}
    </form>
  );
}
