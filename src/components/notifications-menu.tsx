"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bell, CheckCheck, RefreshCw } from "lucide-react";

interface Notif {
  id: string;
  type: string;
  typeLabel: string;
  title: string;
  body: string;
  entityType: string | null;
  entityId: string | null;
  createdAt: string;
  read: boolean;
}

export function NotificationsMenu({ initialUnread = 0 }: { initialUnread?: number }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(initialUnread);
  const [items, setItems] = useState<Notif[]>([]);
  const [loading, setLoading] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/notifications?limit=20");
      const json = await res.json();
      if (json.ok) {
        setItems(json.data.items as Notif[]);
        setUnread(json.data.unreadCount as number);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const act = async (body: Record<string, unknown>) => {
    setLoading(true);
    try {
      const res = await fetch("/api/notifications", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (json.ok) {
        setItems(json.data.items as Notif[]);
        setUnread(json.data.unreadCount as number);
        if (body.action === "refresh") router.refresh();
      }
    } finally {
      setLoading(false);
    }
  };

  const hrefFor = (n: Notif): string | null => {
    if (n.entityType === "wallet" && n.entityId) return `/wallets/${n.entityId}`;
    if (n.entityType === "token" && n.entityId) return `/tokens/${n.entityId}`;
    if (n.entityType === "cluster") return "/watchlist";
    return "/calls";
  };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="relative inline-flex items-center justify-center w-8 h-8 rounded-md border border-line bg-surface text-muted hover:text-ink cursor-pointer"
        aria-label="Notifications"
      >
        <Bell size={14} />
        {unread > 0 && (
          <span className="absolute -top-1 -right-1 min-w-[15px] h-[15px] px-1 rounded-full bg-info text-bg text-[9.5px] font-bold flex items-center justify-center">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 top-10 z-50 w-[340px] rounded-lg border border-line bg-elevated shadow-2xl shadow-black/60">
          <div className="flex items-center justify-between px-3 py-2 border-b border-line">
            <span className="text-[12px] font-semibold">Notifications</span>
            <div className="flex items-center gap-1">
              <button type="button" onClick={() => act({ action: "refresh" })} disabled={loading} className="p-1.5 rounded hover:bg-surface text-muted hover:text-ink cursor-pointer" title="Evaluate watchlist & alerts now">
                <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
              </button>
              <button type="button" onClick={() => act({ action: "mark_read", all: true })} disabled={loading || unread === 0} className="p-1.5 rounded hover:bg-surface text-muted hover:text-ink cursor-pointer disabled:opacity-40" title="Mark all read">
                <CheckCheck size={13} />
              </button>
            </div>
          </div>
          <div className="max-h-[360px] overflow-y-auto scroll-thin">
            {items.length === 0 ? (
              <div className="px-3 py-6 text-[12px] text-muted text-center leading-relaxed">
                No notifications yet. Track a wallet, cluster or token (or add an alert rule) to be notified about calls observed after tracking began.
                <div className="mt-1.5 text-faint text-[11px]">Tracking monitors future activity; earlier calls are not replayed as alerts.</div>
              </div>
            ) : (
              items.map((n) => {
                const href = hrefFor(n);
                const inner = (
                  <div className={`px-3 py-2.5 border-b border-line-soft last:border-0 hover:bg-surface ${n.read ? "opacity-65" : ""}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="label">{n.typeLabel}</span>
                      <span className="text-[10px] text-faint num">{n.createdAt.slice(0, 16).replace("T", " ")}</span>
                    </div>
                    <div className="text-[12px] text-ink mt-0.5 font-medium">{n.title}</div>
                    <div className="text-[11px] text-muted mt-0.5 leading-snug">{n.body}</div>
                  </div>
                );
                return href ? (
                  <Link key={n.id} href={href} onClick={() => setOpen(false)} className="block">
                    {inner}
                  </Link>
                ) : (
                  <div key={n.id}>{inner}</div>
                );
              })
            )}
          </div>
          <div className="px-3 py-2 border-t border-line text-[10.5px] text-faint">
            Private to this anonymous device.{" "}
            <Link href="/watchlist" onClick={() => setOpen(false)} className="text-info hover:underline">
              Manage tracking →
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
