"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Bell,
  Bookmark,
  CircleDollarSign,
  Coins,
  Eye,
  FlaskConical,
  History,
  LayoutDashboard,
  Settings,
  Trophy,
  Wallet,
} from "lucide-react";

const NAV = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard, exact: true },
  { href: "/wallets", label: "Wallet Explorer", icon: Wallet },
  { href: "/traders", label: "Best Traders", icon: Trophy },
  { href: "/insiders", label: "Best Insiders", icon: Eye },
  { href: "/insider-coins", label: "Insider Coins", icon: Coins },
  { href: "/top-coins", label: "Top Coins", icon: CircleDollarSign },
  { href: "/paper", label: "Paper Trading", icon: FlaskConical },
  { href: "/calls", label: "Call History", icon: History },
  { href: "/watchlist", label: "Watchlist", icon: Bell },
  { href: "/settings", label: "Settings", icon: Settings },
];

function isActive(pathname: string, href: string, exact?: boolean): boolean {
  if (exact) return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function Sidebar() {
  const pathname = usePathname();
  return (
    <aside className="hidden md:flex md:flex-col md:sticky md:top-0 md:h-screen border-r border-line bg-surface/70">
      <Link href="/" className="flex items-center gap-2.5 px-4 h-14 border-b border-line">
        <span className="w-7 h-7 rounded-md border border-info/40 bg-info/10 flex items-center justify-center">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
            <circle cx="8" cy="8" r="5.5" stroke="#C0E8F9" strokeWidth="1.2" />
            <circle cx="8" cy="8" r="1.8" fill="#C0E8F9" />
            <path d="M8 0.5V3M8 13V15.5M0.5 8H3M13 8H15.5" stroke="#C0E8F9" strokeWidth="1.1" strokeLinecap="round" />
          </svg>
        </span>
        <span className="leading-tight">
          <span className="block text-[13px] font-semibold tracking-tight">Alpha Hunter</span>
          <span className="block text-[10px] text-faint tracking-wide">SOLANA WALLET INTELLIGENCE</span>
        </span>
      </Link>
      <nav className="flex-1 overflow-y-auto scroll-thin px-2 py-3">
        <div className="label px-2 mb-1.5">Research</div>
        {NAV.slice(0, 6).map((item) => (
          <NavItem key={item.href} item={item} active={isActive(pathname, item.href, item.exact)} />
        ))}
        <div className="label px-2 mt-4 mb-1.5">Tracking & Testing</div>
        {NAV.slice(6).map((item) => (
          <NavItem key={item.href} item={item} active={isActive(pathname, item.href, item.exact)} />
        ))}
      </nav>
      <div className="px-3 py-3 border-t border-line text-[10.5px] text-faint leading-relaxed">
        Research terminal only. No orders are placed or signed, and nothing here is financial advice.
      </div>
    </aside>
  );
}

function NavItem({ item, active }: { item: (typeof NAV)[number]; active: boolean }) {
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      className={`flex items-center gap-2.5 px-2.5 py-[7px] rounded-md text-[12.5px] transition-colors mb-0.5 ${
        active ? "bg-elevated text-ink border border-line" : "text-muted hover:text-ink hover:bg-elevated/50 border border-transparent"
      }`}
    >
      <Icon size={14} className={active ? "text-info" : "text-faint"} />
      <span className="truncate">{item.label}</span>
      {active && <span className="ml-auto w-1 h-1 rounded-full bg-info" />}
    </Link>
  );
}

export function MobileNav() {
  const pathname = usePathname();
  return (
    <nav className="md:hidden flex items-center gap-1 overflow-x-auto scroll-thin border-b border-line bg-surface/80 px-2 py-1.5">
      {NAV.map((item) => {
        const active = isActive(pathname, item.href, item.exact);
        return (
          <Link
            key={item.href}
            href={item.href}
            className={`px-2.5 py-1 rounded text-[11.5px] whitespace-nowrap ${
              active ? "bg-elevated text-ink border border-line" : "text-muted border border-transparent"
            }`}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}

