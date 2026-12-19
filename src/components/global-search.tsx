"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Search, Loader2 } from "lucide-react";

interface SearchResults {
  query: string;
  wallets: Array<{ address: string; label: string | null; entityType: string; description: string | null; url: string }>;
  tokens: Array<{ mint: string; symbol: string; name: string; url: string }>;
  clusters: Array<{ id: string; label: string; method: string; walletCount: number }>;
}

export function GlobalSearch() {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<SearchResults | null>(null);
  const [error, setError] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  useEffect(() => {
    const query = q.trim();
    if (query.length < 2) {
      setResults(null);
      setError(null);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(query)}&limit=6`, { signal: ctrl.signal });
        const json = await res.json();
        if (json.ok) setResults(json.data as SearchResults);
        else setError(json.error?.message ?? "Search failed");
      } catch (e) {
        if ((e as Error).name !== "AbortError") setError("Search failed. Try again.");
      } finally {
        setLoading(false);
      }
    }, 220);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [q]);

  const go = () => {
    const raw = q.trim();
    if (!raw) return;
    // A full Solana address goes straight to the explorer / scan page.
    if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(raw)) {
      setOpen(false);
      router.push(`/wallets/${raw}`);
    }
  };

  const hasAny = results && (results.wallets.length > 0 || results.tokens.length > 0 || results.clusters.length > 0);

  return (
    <div ref={boxRef} className="relative flex-1 max-w-xl">
      <div className="flex items-center gap-2 rounded-md border border-line bg-surface px-2.5 min-h-[34px] focus-within:border-faint">
        <Search size={13} className="text-faint shrink-0" />
        <input
          type="search"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "Enter") go();
            if (e.key === "Escape") setOpen(false);
          }}
          placeholder="Search wallet, token, cluster — or paste a Solana address…"
          className="!border-0 !bg-transparent !p-0 !min-h-0 flex-1 !text-[12px] !outline-none placeholder:text-faint"
          aria-label="Global search"
        />
        {loading && <Loader2 size={13} className="animate-spin text-faint" />}
      </div>
      {open && q.trim().length >= 2 && (
        <div className="absolute left-0 right-0 top-[38px] z-50 rounded-lg border border-line bg-elevated shadow-2xl shadow-black/60 overflow-hidden">
          {error && <div className="px-3 py-2.5 text-[12px] text-negative">{error}</div>}
          {!error && results && !hasAny && (
            <div className="px-3 py-3 text-[12px] text-muted">
              No indexed matches for “{results.query}”. If it is a wallet address, press Enter to open its scan page.
            </div>
          )}
          {results && results.wallets.length > 0 && (
            <div className="py-1.5">
              <div className="label px-3 py-1">Wallets</div>
              {results.wallets.map((w) => (
                <Link key={w.address} href={w.url} onClick={() => setOpen(false)} className="flex items-center justify-between gap-3 px-3 py-1.5 hover:bg-surface">
                  <span className="min-w-0">
                    <span className="text-[12px] text-ink">{w.label ?? w.address.slice(0, 8)}</span>
                    <span className="num block text-[10.5px] text-faint truncate">{w.address}</span>
                  </span>
                  <span className="label shrink-0">{w.entityType.replace(/_/g, " ")}</span>
                </Link>
              ))}
            </div>
          )}
          {results && results.tokens.length > 0 && (
            <div className="py-1.5 border-t border-line">
              <div className="label px-3 py-1">Tokens</div>
              {results.tokens.map((t) => (
                <Link key={t.mint} href={t.url} onClick={() => setOpen(false)} className="flex items-center justify-between gap-3 px-3 py-1.5 hover:bg-surface">
                  <span className="text-[12px] text-ink">
                    ${t.symbol} <span className="text-muted font-normal">{t.name}</span>
                  </span>
                  <span className="num text-[10.5px] text-faint shrink-0">{t.mint.slice(0, 6)}…</span>
                </Link>
              ))}
            </div>
          )}
          {results && results.clusters.length > 0 && (
            <div className="py-1.5 border-t border-line">
              <div className="label px-3 py-1">Clusters</div>
              {results.clusters.map((c) => (
                <div key={c.id} className="px-3 py-1.5 text-[12px] text-muted">
                  <span className="text-ink">{c.label}</span> · {c.walletCount} wallet(s) · {c.method.replace(/_/g, " ")}
                </div>
              ))}
            </div>
          )}
          <div className="px-3 py-1.5 border-t border-line text-[10.5px] text-faint">
            Press Enter to open a pasted address in Wallet Explorer. Searches cover only the indexed dataset.
          </div>
        </div>
      )}
    </div>
  );
}
