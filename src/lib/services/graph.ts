import { eq, inArray } from "drizzle-orm";
import { schema } from "@/lib/db";
import type { GraphData, GraphEdge, GraphNode, NetworkSummary, RelationshipEvidence } from "@/lib/domain/types";
import { buildGraph, GRAPH_VERSION, type GraphBuildResult, type NetworkDraft } from "@/lib/graph/build";
import { getProviderSet } from "@/lib/providers/registry";
import type { MarketLookup } from "@/lib/providers/types";
import { parseBigIntString } from "@/lib/math/decimal";
import { loadEventsForWallets, loadTokens, nowTs, type Db } from "./runtime";
import { getDataSourceStatus } from "@/lib/providers/registry";

/** Build a provider-backed market lookup covering [fromTs, toTs] for the requested mints. */
export async function buildMarketLookup(mints: string[], fromTs: number, toTs: number): Promise<MarketLookup> {
  const providers = await getProviderSet();
  return providers.market.createLookup([...new Set(mints)], fromTs, toTs);
}

export function makeValueToken(lookup: MarketLookup): (mint: string, qtyRaw: bigint, decimals: number, ts: number) => bigint | null {
  return (mint, qtyRaw, decimals, ts) => {
    const point = lookup.priceAt(mint, ts);
    if (!point) return null;
    try {
      const price = BigInt(Math.round(Number(point.priceUsd) * 1e12));
      if (price <= 0n) return null;
      return (qtyRaw * price) / 10n ** BigInt(decimals) / 1_000_000n;
    } catch {
      return null;
    }
  };
}

/** Recompute relationships, clusters and network summaries from all indexed events. */
export async function rebuildGraphAndClusters(db: Db): Promise<GraphBuildResult> {
  const now = nowTs();
  const status = getDataSourceStatus();
  const wallets = await db.select().from(schema.solanaWallets);
  const eventsByWallet = await loadEventsForWallets(
    db,
    wallets.map((w) => w.address),
  );
  const allEvents = [...eventsByWallet.values()].flat();
  const mints = [...new Set(allEvents.map((e) => e.mint).filter((m): m is string => Boolean(m)))];
  const tokens = await loadTokens(db, mints);
  const minTs = allEvents.length > 0 ? Math.min(...allEvents.map((e) => e.blockTime)) : now;
  const lookup = mints.length > 0 ? await buildMarketLookup(mints, minTs, now) : null;

  const result = buildGraph({
    wallets: wallets.map((w) => ({
      address: w.address,
      events: eventsByWallet.get(w.address) ?? [],
      label: w.label,
      entityType: w.entityType,
    })),
    tokens,
    now,
    valueToken: lookup ? makeValueToken(lookup) : undefined,
  });

  // Replace relationship evidence for the active dataset.
  await db.delete(schema.walletRelationships);
  for (const e of result.relationships) {
    await db.insert(schema.walletRelationships).values({
      fromWallet: e.from,
      toWallet: e.to,
      type: e.type,
      basis: e.basis,
      direction: e.direction,
      observations: e.observations,
      totalValueMicro: e.totalValueMicro,
      firstTs: e.firstTs,
      lastTs: e.lastTs,
      confidence: e.confidence,
      confidenceScore: e.confidenceScore,
      summary: e.summary,
      recurrence: e.recurrence,
      alternativeExplanations: e.alternativeExplanations,
      signatures: e.signatures,
      dataSource: status.mode,
    });
  }

  // Upsert clusters by stable key, then sync memberships.
  const clusterIdByKey = new Map<string, string>();
  for (const c of result.clusters) {
    const inserted = await db
      .insert(schema.walletClusters)
      .values({
        clusterKey: c.clusterKey,
        label: c.label,
        method: c.method,
        confidence: c.confidence,
        walletCount: c.members.length,
        summary: c.summary,
        evidence: c.evidence,
        dataSource: status.mode,
      })
      .onConflictDoUpdate({
        target: schema.walletClusters.clusterKey,
        set: {
          label: c.label,
          method: c.method,
          confidence: c.confidence,
          walletCount: c.members.length,
          summary: c.summary,
          evidence: c.evidence as Record<string, unknown>,
          dataSource: status.mode,
          updatedAt: new Date(),
        },
      })
      .returning({ id: schema.walletClusters.id });
    const clusterId = inserted[0]!.id;
    clusterIdByKey.set(c.clusterKey, clusterId);
    await db.delete(schema.walletClusterMembers).where(eq(schema.walletClusterMembers.clusterId, clusterId));
    for (const member of c.members) {
      await db.insert(schema.walletClusterMembers).values({ clusterId, wallet: member }).onConflictDoNothing();
    }
  }

  // Network summaries (with resolved cluster ids).
  for (const [wallet, network] of result.networks) {
    const resolved: NetworkDraft = {
      ...network,
      clusterId: network.clusterKey ? (clusterIdByKey.get(network.clusterKey) ?? null) : null,
    };
    result.networks.set(wallet, resolved);
    await db
      .insert(schema.walletNetworkSnapshots)
      .values({
        wallet,
        graphVersion: GRAPH_VERSION,
        dataSource: status.mode,
        network: resolved as unknown as Record<string, unknown>,
        computedAt: new Date(now * 1000),
      })
      .onConflictDoUpdate({
        target: schema.walletNetworkSnapshots.wallet,
        set: {
          graphVersion: GRAPH_VERSION,
          dataSource: status.mode,
          network: resolved as unknown as Record<string, unknown>,
          computedAt: new Date(now * 1000),
        },
      });
  }
  return result;
}

export async function loadNetworkSummary(db: Db, wallet: string): Promise<NetworkSummary> {
  const rows = await db.select().from(schema.walletNetworkSnapshots).where(eq(schema.walletNetworkSnapshots.wallet, wallet)).limit(1);
  if (rows.length === 0) {
    return {
      relationshipCount: 0,
      directRelationshipCount: 0,
      inferredRelationshipCount: 0,
      distinctCounterparties: 0,
      fundingSourcesCount: 0,
      fundedWalletsCount: 0,
      totalSolReceivedFromTrackedSources: "0",
      clusterId: null,
      clusterSize: 1,
      sharedLaunchCount: 0,
      influenceScoreRaw: 0,
      notes: ["No relationships found among currently indexed wallets. Scanning related wallets may reveal counterparties."],
    };
  }
  const n = rows[0]!.network as unknown as NetworkDraft;
  return {
    relationshipCount: n.relationshipCount,
    directRelationshipCount: n.directRelationshipCount,
    inferredRelationshipCount: n.inferredRelationshipCount,
    distinctCounterparties: n.distinctCounterparties,
    fundingSourcesCount: n.fundingSourcesCount,
    fundedWalletsCount: n.fundedWalletsCount,
    totalSolReceivedFromTrackedSources: n.totalSolReceivedFromTrackedSources,
    clusterId: n.clusterId ?? null,
    clusterSize: n.clusterSize,
    sharedLaunchCount: n.sharedLaunchCount,
    influenceScoreRaw: n.influenceScoreRaw,
    notes: n.notes,
  };
}

// ---------------------------------------------------------------------------
// Graph neighborhood (bubble map data)
// ---------------------------------------------------------------------------
export async function getWalletGraph(db: Db, wallet: string, depth = 1): Promise<GraphData> {
  const status = getDataSourceStatus();
  const walletRows = await db.select().from(schema.solanaWallets);
  const walletInfo = new Map(walletRows.map((w) => [w.address, w]));
  const relRows = await db.select().from(schema.walletRelationships);
  const targets = new Set<string>([wallet]);
  // depth expansion over wallet-wallet relationships
  for (let d = 0; d < Math.max(1, Math.min(depth, 2)); d++) {
    for (const r of relRows) {
      if (targets.has(r.fromWallet)) targets.add(r.toWallet);
      if (targets.has(r.toWallet)) targets.add(r.fromWallet);
    }
  }
  const edges: GraphEdge[] = [];
  const nodes = new Map<string, GraphNode>();
  const clusters = new Map<string, GraphData["clusters"][number]>();

  const clusterRows = await db.select().from(schema.walletClusters);
  const clusterById = new Map(clusterRows.map((c) => [c.id, c]));
  const memberships = await db
    .select()
    .from(schema.walletClusterMembers)
    .where(inArray(schema.walletClusterMembers.wallet, [...targets]));
  const clusterByWallet = new Map<string, typeof clusterRows[number]>();
  for (const m of memberships) {
    if (targets.has(m.wallet)) {
      const c = clusterById.get(m.clusterId);
      if (c) clusterByWallet.set(m.wallet, c);
    }
  }

  const snapshotRows = await db
    .select({
      wallet: schema.walletScoreSnapshots.wallet,
      scores: schema.walletScoreSnapshots.scores,
      computedAt: schema.walletScoreSnapshots.computedAt,
    })
    .from(schema.walletScoreSnapshots);
  const latestAt = new Map<string, number>();
  const copyScoreByWallet = new Map<string, number>();
  for (const s of snapshotRows) {
    const at = s.computedAt.getTime();
    if ((latestAt.get(s.wallet) ?? -1) > at) continue;
    latestAt.set(s.wallet, at);
    const scores = s.scores as Record<string, number>;
    copyScoreByWallet.set(s.wallet, scores.copyTrading ?? 0);
  }

  const addWalletNode = (address: string): void => {
    if (nodes.has(address)) return;
    const info = walletInfo.get(address);
    nodes.set(address, {
      id: address,
      kind: info?.entityType === "funding_source" ? "funder" : "wallet",
      label: info?.label ?? `${address.slice(0, 4)}…${address.slice(-4)}`,
      sublabel: info?.entityType === "funding_source" ? "Funding source" : (info?.description ?? undefined),
      score: copyScoreByWallet.get(address) ?? null,
      valueMicro: undefined,
    });
  };

  for (const r of relRows) {
    if (depth >= 2) {
      if (!targets.has(r.fromWallet) || !targets.has(r.toWallet)) continue;
    } else if (r.fromWallet !== wallet && r.toWallet !== wallet) {
      continue;
    }
    addWalletNode(r.fromWallet);
    addWalletNode(r.toWallet);
    const evidence: RelationshipEvidence = {
      type: r.type as RelationshipEvidence["type"],
      basis: r.basis as RelationshipEvidence["basis"],
      from: r.fromWallet,
      to: r.toWallet,
      direction: r.direction as RelationshipEvidence["direction"],
      observations: r.observations,
      totalValueMicro: String(r.totalValueMicro),
      signatures: r.signatures,
      firstTs: r.firstTs === null ? null : Number(r.firstTs),
      lastTs: r.lastTs === null ? null : Number(r.lastTs),
      confidence: r.confidence as RelationshipEvidence["confidence"],
      confidenceScore: r.confidenceScore,
      recurrence: r.recurrence,
      alternativeExplanations: r.alternativeExplanations,
      summary: r.summary,
    };
    edges.push({
      id: `${r.type}:${r.fromWallet}:${r.toWallet}`,
      from: r.fromWallet,
      to: r.toWallet,
      type: evidence.type,
      basis: evidence.basis,
      weight: Math.max(1, r.observations),
      valueMicro: String(r.totalValueMicro),
      observations: r.observations,
      confidence: evidence.confidence,
      firstTs: r.firstTs === null ? null : Number(r.firstTs),
      lastTs: r.lastTs === null ? null : Number(r.lastTs),
      signatures: r.signatures,
      evidence,
      label: r.summary,
    });
  }

  // Cluster nodes and membership edges for wallets in the neighborhood.
  for (const [address, cluster] of clusterByWallet) {
    const nodeId = `cluster:${cluster.id}`;
    if (!clusters.has(cluster.id)) {
      const members = await db
        .select({ wallet: schema.walletClusterMembers.wallet })
        .from(schema.walletClusterMembers)
        .where(eq(schema.walletClusterMembers.clusterId, cluster.id));
      clusters.set(cluster.id, {
        id: cluster.id,
        label: cluster.label,
        members: members.map((m) => m.wallet),
        method: cluster.method,
        confidence: cluster.confidence,
        summary: cluster.summary,
      });
      nodes.set(nodeId, {
        id: nodeId,
        kind: "cluster",
        label: cluster.label,
        sublabel: `${cluster.walletCount} wallet(s) · ${cluster.confidence} confidence`,
        risk: cluster.confidence === "high" ? 70 : cluster.confidence === "medium" ? 45 : 25,
      });
    }
    addWalletNode(address);
    edges.push({
      id: `member:${cluster.id}:${address}`,
      from: address,
      to: nodeId,
      type: "cluster_member",
      basis: "inferred",
      weight: 1,
      valueMicro: "0",
      observations: 1,
      confidence: cluster.confidence as GraphEdge["confidence"],
      firstTs: null,
      lastTs: null,
      signatures: [],
      evidence: null,
      label: `Possible funding cluster membership (${cluster.method})`,
    });
  }

  // One-hop wallet→token swaps for bubble context around the focal wallet.
  const focusEvents = await loadEventsForWallets(db, [wallet]);
  const tokenQty = new Map<string, bigint>();
  for (const e of focusEvents.get(wallet) ?? []) {
    if ((e.type === "swap_buy" || e.type === "swap_sell") && e.mint && e.tokenAmountRaw) {
      const qty = parseBigIntString(e.tokenAmountRaw);
      tokenQty.set(e.mint, (tokenQty.get(e.mint) ?? 0n) + (e.type === "swap_buy" ? qty : -qty));
    }
  }
  const focusMints = [...tokenQty.keys()];
  if (focusMints.length > 0) {
    const tokenRows = await db.select().from(schema.tokenMints).where(inArray(schema.tokenMints.mint, focusMints));
    for (const t of tokenRows) {
      const nodeId = `token:${t.mint}`;
      nodes.set(nodeId, {
        id: nodeId,
        kind: "token",
        label: `$${t.symbol}`,
        sublabel: t.name,
      });
      edges.push({
        id: `swap:${wallet}:${t.mint}`,
        from: wallet,
        to: nodeId,
        type: "swap",
        basis: "direct",
        weight: 1,
        valueMicro: "0",
        observations: 1,
        confidence: "high",
        firstTs: null,
        lastTs: null,
        signatures: [],
        evidence: null,
        label: `Observed swaps in ${t.symbol} (net position ${tokenQty.get(t.mint)?.toString() ?? "0"} raw units)`,
      });
    }
  }

  // Cap: keep the visible graph focused on wallet/cluster structure plus the focal node's tokens.
  void status;
  return { nodes: [...nodes.values()], edges, clusters: [...clusters.values()] };
}
