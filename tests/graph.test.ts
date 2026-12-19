import { describe, expect, it } from "vitest";
import { GRAPH_VERSION, buildGraph, type GraphWalletInput } from "@/lib/graph/build";
import type { NormalizedEvent, TokenInfo } from "@/lib/domain/types";
import { syntheticAddress } from "@/lib/providers/synthetic/world";
import { ev, tokenInfo } from "./helpers";

const T0 = 1_740_000_000;
const DAY = 86_400;

const A = syntheticAddress("graph-wallet", "a");
const B = syntheticAddress("graph-wallet", "b");
const C = syntheticAddress("graph-wallet", "c");
const FUNDER = syntheticAddress("graph-wallet", "funder");
const DEST = syntheticAddress("graph-wallet", "dest");
const MINT_T2 = syntheticAddress("graph-mint", "same-launch");
const MINT_T3 = syntheticAddress("graph-mint", "sync-1");
const MINT_TOK = syntheticAddress("graph-mint", "transfer");

function solOut(wallet: string, to: string, ts: number, sig: string, lamports: string): NormalizedEvent {
  return ev({ blockTime: ts, type: "sol_transfer_out", wallet, counterparty: to, solLamports: lamports, signature: sig, source: "unit-test" });
}

function buy(wallet: string, mint: string, ts: number, sig: string): NormalizedEvent {
  return ev({
    blockTime: ts,
    type: "swap_buy",
    wallet,
    mint,
    tokenAmountRaw: "1000000",
    tokenDecimals: 6,
    solLamports: "50000000",
    solPriceUsd: "170",
    priceUsd: "1",
    signature: sig,
    dex: "raydium",
    source: "unit-test",
  });
}

function buildFixture() {
  const tokens = new Map<string, TokenInfo>([
    [MINT_T2, tokenInfo(MINT_T2, { symbol: "LAUNCH", launchTime: T0 - 1000, poolReadyTime: T0 - 1000 })],
    [MINT_T3, tokenInfo(MINT_T3, { symbol: "SYNC", launchTime: T0 - 10 * DAY, poolReadyTime: T0 - 10 * DAY })],
    [MINT_TOK, tokenInfo(MINT_TOK, { symbol: "TOK", launchTime: T0 - 10 * DAY, poolReadyTime: T0 - 10 * DAY })],
  ]);
  const tokens2 = new Map(tokens);
  const wallets: GraphWalletInput[] = [
    {
      address: FUNDER,
      label: "Shared Funder",
      entityType: "funder",
      events: [solOut(FUNDER, A, T0 - DAY, "f-a", "1000000000"), solOut(FUNDER, B, T0 - DAY + 60, "f-b", "1000000000")],
    },
    {
      address: A,
      label: "Alpha",
      entityType: "wallet",
      events: [
        buy(A, MINT_T2, T0 + 60, "a-launch"),
        buy(A, MINT_T3, T0 + 5000, "a-sync"),
        solOut(A, DEST, T0 + 600, "a-dest", "500000000"),
        ev({
          blockTime: T0 + 700,
          type: "token_transfer_out",
          wallet: A,
          counterparty: B,
          mint: MINT_TOK,
          tokenAmountRaw: "2500000",
          tokenDecimals: 6,
          signature: "a-token-b",
          source: "unit-test",
        }),
      ],
    },
    {
      address: B,
      label: "Beta",
      entityType: "wallet",
      events: [
        buy(B, MINT_T2, T0 + 120, "b-launch"),
        buy(B, MINT_T3, T0 + 5060, "b-sync"),
        solOut(B, C, T0 + 800, "b-dust", "1000000"), // 0.001 SOL -> dust, ignored
      ],
    },
    {
      address: C,
      label: "Gamma",
      entityType: "wallet",
      events: [
        solOut(C, DEST, T0 + 900, "c-dest", "500000000"),
        buy(C, MINT_T3, T0 + 20 * DAY, "c-unrelated"),
      ],
    },
  ];
  return { wallets, tokens, tokens2 };
}

describe("wallet relationship graph builder", () => {
  it("derives direct and inferred edges with cautious alternatives and never claims ownership proof", () => {
    const { wallets, tokens } = buildFixture();
    const res = buildGraph({
      wallets,
      tokens,
      valueToken: (mint) => (mint === MINT_TOK ? 5_000_000n : null),
      now: T0 + 2 * DAY,
    });
    expect(GRAPH_VERSION).toBe("graph@1.0.0");
    expect(res.generatedAt).toBe(T0 + 2 * DAY);
    expect(res.relationships.length).toBeGreaterThan(0);
    for (const e of res.relationships) {
      expect(e.alternativeExplanations.length).toBeGreaterThan(0);
      expect(e.summary.length).toBeGreaterThan(0);
      expect(e.confidenceScore).toBeGreaterThan(0);
      expect(e.observations).toBeGreaterThanOrEqual(1);
      expect(e.basis).toBe(e.type === "sol_funding" || e.type === "token_transfer" ? "direct" : "inferred");
    }

    const find = (type: string, x: string, y: string) =>
      res.relationships.find((e) => e.type === type && ((e.from === x && e.to === y) || (e.from === y && e.to === x)));

    // Direct SOL funding: 1 SOL each at $170 = 170 USD = 170,000,000 micro-USD.
    const fundA = find("sol_funding", FUNDER, A)!;
    expect(fundA).toMatchObject({ basis: "direct", direction: "directed", from: FUNDER, to: A, observations: 1, totalValueMicro: "170000000", signatures: ["f-a"] });
    expect(fundA.alternativeExplanations.length).toBeGreaterThanOrEqual(1);
    expect(fundA.summary).toMatch(/sent 1\.00 SOL/);

    // Dust (0.001 SOL) below the 0.01 SOL threshold creates no edge.
    expect(find("sol_funding", B, C)).toBeUndefined();

    // Shared funder inferred between the two funded wallets.
    const shared = find("shared_funder", A, B)!;
    expect(shared).toMatchObject({ basis: "inferred", direction: "undirected", confidence: "medium" });
    expect(shared.alternativeExplanations.join(" ")).toMatch(/exchange|service/i);
    expect(shared.summary).toMatch(/possible shared funding/i);

    // Token transfer edge valued through valueToken.
    const tt = find("token_transfer", A, B)!;
    expect(tt).toMatchObject({ basis: "direct", direction: "directed", totalValueMicro: "5000000", observations: 1 });
    expect(tt.summary).toMatch(/transferred 2\.5 TOK/);

    // Same-launch edge: both bought within 60 minutes of pool readiness.
    const launch = find("same_launch", A, B)!;
    expect(launch).toMatchObject({ basis: "inferred", observations: 1, confidence: "medium" });
    expect(launch.alternativeExplanations.join(" ")).toMatch(/public launch announcement/i);

    // Synchronized activity needs two occasions outside the launch window, so the single sync buy is not enough.
    expect(find("synchronized_activity", A, B)).toBeUndefined();

    // Common destination edge (both sent SOL to DEST) is inferred and low confidence.
    const cd = find("common_destination", A, C)!;
    expect(cd).toMatchObject({ basis: "inferred", confidence: "low", direction: "undirected" });
    expect(cd.alternativeExplanations.join(" ")).toMatch(/exchange deposit|payment processor|service/i);
    // C's purchase a day later is not synchronized with A/B.
    expect(find("common_destination", B, C)).toBeUndefined();
  });

  it("adds synchronized_activity only after repeated near-simultaneous buys outside launch windows", () => {
    const { wallets, tokens } = buildFixture();
    // Second near-simultaneous buy by A and B on a separate existing token outside the launch window.
    const mint2 = syntheticAddress("graph-mint", "sync-2");
    tokens.set(mint2, tokenInfo(mint2, { symbol: "SYNC2", launchTime: T0 - 10 * DAY, poolReadyTime: T0 - 10 * DAY }));
    const a = wallets.find((w) => w.address === A)!;
    const b = wallets.find((w) => w.address === B)!;
    a.events.push(buy(A, mint2, T0 + 2 * DAY, "a-sync-2"));
    b.events.push(buy(B, mint2, T0 + 2 * DAY + 45, "b-sync-2"));
    const res = buildGraph({ wallets, tokens, now: T0 + 3 * DAY });
    // A and B already share a same_launch edge, which takes precedence over synchronized activity.
    expect(res.relationships.some((e) => e.type === "synchronized_activity" && [e.from, e.to].includes(A) && [e.from, e.to].includes(B))).toBe(false);

    // A fresh pair with no shared launch produces the synchronized edge after two occasions.
    const D = syntheticAddress("graph-wallet", "d");
    const E = syntheticAddress("graph-wallet", "e");
    const seriesWallets: GraphWalletInput[] = [
      {
        address: D,
        entityType: "wallet",
        events: [buy(D, MINT_T3, T0 + 100, "d1"), buy(D, mint2, T0 + 2000, "d2")],
      },
      {
        address: E,
        entityType: "wallet",
        events: [buy(E, MINT_T3, T0 + 160, "e1"), buy(E, mint2, T0 + 2050, "e2")],
      },
    ];
    const sync = buildGraph({ wallets: seriesWallets, tokens, now: T0 + DAY });
    const edge = sync.relationships.find((e) => e.type === "synchronized_activity")!;
    expect(edge).toBeDefined();
    expect(edge.basis).toBe("inferred");
    expect(edge.observations).toBe(2);
    expect(edge.alternativeExplanations.join(" ")).toMatch(/Automated strategies|copy-trading|public alerts/i);
    expect(edge.summary).toMatch(/outside the launch window/);
  });

  it("clusters wallets linked by shared funding without treating the funder as a member", () => {
    const { wallets, tokens } = buildFixture();
    const res = buildGraph({ wallets, tokens, now: T0 + 2 * DAY });
    expect(res.clusters).toHaveLength(1);
    const cluster = res.clusters[0]!;
    const sortedAB = [A, B].sort();
    expect(cluster.members).toEqual(sortedAB);
    expect(cluster.clusterKey).toBe(`funding:${sortedAB.join(",")}`);
    expect(cluster.method).toBe("shared-sol-funder@1.0.0");
    expect(cluster.confidence).toBe("low"); // one shared-funder edge, no direct transfers between members
    expect(cluster.summary).toMatch(/not proof of common ownership/i);
    expect(cluster.members).not.toContain(FUNDER);
    expect(cluster.members).not.toContain(C);
    expect(cluster.evidence.fundingSources).toEqual(["Shared Funder"]);

    // A wallet with no relationship stays unclustered.
    const isolated = buildGraph({
      wallets: [{ address: C, entityType: "wallet", events: [] }],
      tokens,
      now: T0,
    });
    expect(isolated.clusters).toHaveLength(0);
    const net = isolated.networks.get(C)!;
    expect(net.clusterSize).toBe(1);
    expect(net.clusterKey).toBeNull();
    expect(net.relationshipCount).toBe(0);
    expect(net.notes[0]).toMatch(/No relationships found/);
  });

  it("summarizes each wallet's network counts and leaves ownership claims out", () => {
    const { wallets, tokens } = buildFixture();
    const res = buildGraph({ wallets, tokens, now: T0 + 2 * DAY });
    const netA = res.networks.get(A)!;
    const netB = res.networks.get(B)!;
    const netF = res.networks.get(FUNDER)!;
    const netC = res.networks.get(C)!;

    expect(netA.clusterKey).toBe(res.clusters[0]!.clusterKey);
    expect(netA.clusterSize).toBe(2);
    expect(netB.clusterKey).toBe(netA.clusterKey);
    expect(netF.clusterKey).toBeNull();
    expect(netF.clusterSize).toBe(1);
    expect(netC.clusterKey).toBeNull();

    expect(netA.fundingSourcesCount).toBe(1);
    expect(netA.totalSolReceivedFromTrackedSources).toBe("170000000");
    // A sent 0.5 SOL to DEST, which is counted as an outbound funded address.
    expect(netA.fundedWalletsCount).toBe(1);
    expect(netF.fundedWalletsCount).toBe(2);
    expect(netF.fundingSourcesCount).toBe(0);
    expect(netA.distinctCounterparties).toBeGreaterThanOrEqual(3); // FUNDER, B, C
    expect(netA.directRelationshipCount).toBeGreaterThanOrEqual(2); // sol funding from FUNDER + token transfer to B
    expect(netA.inferredRelationshipCount).toBeGreaterThanOrEqual(2); // shared funder + same launch + common destination
    expect(netA.relationshipCount).toBe(netA.directRelationshipCount + netA.inferredRelationshipCount);
    expect(netA.notes.length).toBeGreaterThan(0);
    expect(netA.notes.join(" ")).not.toMatch(/proves common ownership/i);

    // There is no edge claiming common ownership or direct funding from a non-existent source.
    expect(res.relationships.every((e) => e.from !== e.to)).toBe(true);
  });
});
