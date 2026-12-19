import { getPageSession } from "@/lib/services/page-session";
import { computeTokenDiscovery } from "@/lib/services/tokens";
import { getWatchlist } from "@/lib/services/watchlist";
import { PageHeader } from "@/components/ui";
import { DataSourceBadge } from "@/components/domain-badges";
import { CoinList } from "@/components/coin-list";

export const dynamic = "force-dynamic";

export default async function InsiderCoinsPage() {
  const { db, userId } = await getPageSession();
  const [result, watch] = await Promise.all([
    computeTokenDiscovery(db, "insider_coins"),
    userId ? getWatchlist(db, userId) : Promise.resolve(null),
  ]);
  const tracked = new Set((watch?.tokens ?? []).map((t) => t.mint));

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Token discovery"
        title="Insider Coins"
        subtitle="Tokens with verified participation from early-launch candidates or high-skill cluster members, ranked by evidence — not by expected return. Raw wallet counts are separated from independent cluster counts so one cluster cannot look like many buyers."
        right={<DataSourceBadge mode={result.dataSource} />}
      />
      <CoinList result={result} kind="insider_coins" trackedTokens={tracked} />
    </div>
  );
}
