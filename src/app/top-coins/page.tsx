import { getPageSession } from "@/lib/services/page-session";
import { computeTokenDiscovery } from "@/lib/services/tokens";
import { getWatchlist } from "@/lib/services/watchlist";
import { PageHeader } from "@/components/ui";
import { DataSourceBadge } from "@/components/domain-badges";
import { CoinList } from "@/components/coin-list";

export const dynamic = "force-dynamic";

export default async function TopCoinsPage() {
  const { db, userId } = await getPageSession();
  const [result, watch] = await Promise.all([
    computeTokenDiscovery(db, "top_coins"),
    userId ? getWatchlist(db, userId) : Promise.resolve(null),
  ]);
  const tracked = new Set((watch?.tokens ?? []).map((t) => t.mint));

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Token discovery"
        title="Top Coins"
        subtitle="Tokens bought by tracked top traders and high-quality wallets. Accumulation vs distribution, liquidity, risk flags and the independence of participants are shown per token. Being bought by good traders does not make a token safe or likely to rise."
        right={<DataSourceBadge mode={result.dataSource} />}
      />
      <CoinList result={result} kind="top_coins" trackedTokens={tracked} />
    </div>
  );
}
