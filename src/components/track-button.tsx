"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Bookmark, BookmarkCheck, Loader2 } from "lucide-react";

type Kind = "wallet" | "token" | "cluster";

/**
 * Track / untrack button. Writes to the viewer's private anonymous watchlist via the API
 * (httpOnly device cookie). Never creates duplicate entries: repeated POSTs are idempotent.
 */
export function TrackButton({
  kind,
  id,
  label,
  source,
  initialTracked = false,
  compact = false,
  className = "",
}: {
  kind: Kind;
  id: string;
  label?: string | null;
  source: string;
  initialTracked?: boolean;
  compact?: boolean;
  className?: string;
}) {
  const router = useRouter();
  const [tracked, setTracked] = useState(initialTracked);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const toggle = async () => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      if (tracked) {
        const url = kind === "wallet" ? `/api/watchlist/wallets/${id}` : kind === "token" ? `/api/watchlist/tokens/${id}` : `/api/watchlist/clusters/${id}`;
        const res = await fetch(url, { method: "DELETE" });
        const json = await res.json();
        if (!json.ok) throw new Error(json.error?.message ?? "Could not update watchlist");
        setTracked(false);
      } else {
        const url = kind === "wallet" ? "/api/watchlist/wallets" : kind === "token" ? "/api/watchlist/tokens" : "/api/watchlist/clusters";
        const body = kind === "wallet" ? { wallet: id, walletLabel: label ?? null, source } : kind === "token" ? { mint: id, symbol: label ?? null, source } : { clusterId: id, source };
        const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        const json = await res.json();
        if (!json.ok) throw new Error(json.error?.message ?? "Could not update watchlist");
        setTracked(true);
        setNote(json.data?.trackingNote ?? null);
      }
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update watchlist");
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className={`inline-flex flex-col items-start gap-0.5 ${className}`}>
      <button
        type="button"
        onClick={toggle}
        disabled={busy}
        title={tracked ? "Tracked on this device's anonymous watchlist — click to stop tracking" : "Track on this device's anonymous watchlist (monitors future activity only)"}
        className={`inline-flex items-center gap-1 rounded border px-1.5 py-[2px] text-[11px] font-medium cursor-pointer transition-colors disabled:opacity-50 ${
          tracked ? "border-info/40 bg-info/10 text-info" : "border-line bg-elevated/50 text-muted hover:text-ink hover:border-faint"
        }`}
      >
        {busy ? <Loader2 size={11} className="animate-spin" /> : tracked ? <BookmarkCheck size={11} /> : <Bookmark size={11} />}
        {!compact && (tracked ? "Tracked" : "Track")}
      </button>
      {note && <span className="text-[10px] text-faint max-w-[220px] leading-tight">{note}</span>}
      {error && <span className="text-[10px] text-negative max-w-[220px] leading-tight">{error}</span>}
    </span>
  );
}
