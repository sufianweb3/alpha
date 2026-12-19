import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { Sidebar } from "@/components/sidebar";
import { Topbar } from "@/components/topbar";

export const metadata: Metadata = {
  title: {
    default: "Alpha Hunter — Solana Wallet Intelligence",
    template: "%s · Alpha Hunter",
  },
  description:
    "Solana wallet intelligence and copy-trading analytics: explainable wallet scores, FIFO PnL, relationship bubbles, paper simulations and immutable call history.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="bg-bg text-ink antialiased">
        <div className="min-h-screen md:grid md:grid-cols-[216px_minmax(0,1fr)]">
          <Sidebar />
          <div className="min-w-0 flex flex-col min-h-screen">
            <Topbar />
            <main className="flex-1 w-full max-w-[1560px] mx-auto px-4 md:px-6 py-5">{children}</main>
            <footer className="border-t border-line px-4 md:px-6 py-3 text-[10.5px] text-faint flex flex-col md:flex-row md:items-center md:justify-between gap-1.5">
              <span>
                Alpha Hunter is an analytical research terminal. Scores, simulations and calls are estimates, not guarantees or financial advice. Paper-only — no orders are placed, signed or broadcast.
              </span>
              <span className="num shrink-0">FIFO · micro-USD accounting · v0.1</span>
            </footer>
          </div>
        </div>
      </body>
    </html>
  );
}
