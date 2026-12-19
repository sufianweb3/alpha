import Link from "next/link";
import { Activity } from "lucide-react";
import { getPageSession } from "@/lib/services/page-session";
import { listNotifications } from "@/lib/services/notifications";
import { getCallsFreshness } from "@/lib/services/calls";
import { formatRelativeTime } from "@/lib/services/format";
import { GlobalSearch } from "./global-search";
import { NotificationsMenu } from "./notifications-menu";
import { MobileNav } from "./sidebar";

export async function Topbar() {
  const { db, userId, dataSource } = await getPageSession();
  const [notif, calls] = await Promise.all([
    userId ? listNotifications(db, userId, { limit: 1 }) : Promise.resolve({ unreadCount: 0, items: [] }),
    getCallsFreshness(db),
  ]);
  const live = dataSource.mode === "live";
  return (
    <header className="sticky top-0 z-40 bg-bg/92 backdrop-blur border-b border-line">
      <div className="flex items-center gap-3 px-4 md:px-6 h-14">
        <Link href="/" className="md:hidden flex items-center gap-2 shrink-0">
          <span className="w-6 h-6 rounded border border-info/40 bg-info/10 flex items-center justify-center text-info text-[11px] font-bold">α</span>
          <span className="text-[12.5px] font-semibold">Alpha Hunter</span>
        </Link>
        <div className="hidden sm:block">
          <GlobalSearch />
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Link
            href="/settings"
            title={dataSource.disclaimer}
            className={`hidden sm:inline-flex items-center gap-1.5 rounded border px-2 py-1 text-[10.5px] font-semibold tracking-wide ${
              live ? "border-positive/35 bg-positive/10 text-positive" : "border-warning/35 bg-warning/10 text-warning"
            }`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-current" />
            {live ? "LIVE PROVIDERS" : "SYNTHETIC FIXTURE"}
          </Link>
          <span className="hidden lg:inline-flex items-center gap-1.5 label" title="Indexed calls and last signal time">
            <Activity size={11} />
            {calls.total} calls{calls.latestCreatedAt ? ` · last ${formatRelativeTime(calls.latestCreatedAt)}` : ""}
          </span>
          <NotificationsMenu initialUnread={notif.unreadCount} />
          <Link
            href="/settings"
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 h-8 text-[11.5px] text-muted hover:text-ink"
            title="Anonymous device identity & settings"
          >
            <span className="w-4 h-4 rounded-full bg-elevated border border-line flex items-center justify-center text-[9px] text-info">A</span>
            <span className="hidden sm:inline">Anonymous</span>
          </Link>
        </div>
      </div>
      <div className="sm:hidden px-4 pb-2">
        <GlobalSearch />
      </div>
      <MobileNav />
    </header>
  );
}
