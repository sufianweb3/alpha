import { getPageSession, param, type SearchParams } from "@/lib/services/page-session";
import { listAvailableProfiles } from "@/lib/services/simulations";
import { listPaperPortfolioSummaries } from "@/lib/services/paper";
import { isValidSolanaAddress } from "@/lib/solana/address";
import { PageHeader, Notice } from "@/components/ui";
import { DataSourceBadge } from "@/components/domain-badges";
import { PaperManager } from "@/components/paper-manager";

export const dynamic = "force-dynamic";

export default async function PaperTradingPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const { db, userId, dataSource } = await getPageSession();
  const walletParam = param(sp, "wallet");
  const initialWallet = walletParam && isValidSolanaAddress(walletParam) ? walletParam : "";

  const [profiles, portfolios] = await Promise.all([
    listAvailableProfiles(db, userId),
    userId ? listPaperPortfolioSummaries(db, userId) : Promise.resolve([]),
  ]);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Simulation"
        title="Paper Trading"
        subtitle="Simulate following wallets and calls with explicit execution assumptions: detection delay, latency, order size, fees, slippage, AMM price impact, liquidity limits, exposure caps and exit rules. Paper only — nothing is signed or broadcast."
        right={<DataSourceBadge mode={dataSource.mode} />}
      />

      <Notice tone="info" title="Paper trading only — no live trading, no private keys">
        {dataSource.disclaimer} Simulation profiles describe hypothetical follower execution. Returns are model outputs on indexed historical or forward data and are not a promise of live
        performance. Forward portfolios follow only calls first observed after creation; hindsight-replay books are always labelled.
      </Notice>

      {!userId && (
        <Notice tone="warning" title="Anonymous browser identity is initialising">
          Paper portfolios and custom profiles are stored privately against this browser&apos;s anonymous httpOnly device cookie. It was not present on this first render — reload once, or
          create a portfolio and the API will initialise it. Built-in profiles and wallet simulations work immediately.
        </Notice>
      )}

      <PaperManager
        initialProfiles={profiles}
        initialPortfolios={portfolios}
        initialRuns={[]}
        initialWallet={initialWallet}
      />
    </div>
  );
}
