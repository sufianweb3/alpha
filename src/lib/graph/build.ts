import type {
  NetworkSummary,
  NormalizedEvent,
  RelationshipEvidence,
  RelationshipType,
  TokenInfo,
} from "@/lib/domain/types";
import { EARLY_WINDOW_MINUTES } from "@/lib/scoring/formula";
import { clamp } from "@/lib/math/stats";

export const GRAPH_VERSION = "graph@1.0.0";
const DUST_SOL_LAMPORTS = 10_000_000n; // 0.01 SOL — transfers below this are dust for evidence purposes
const SOL_USD_FALLBACK_MICRO = 170_000_000n;

export interface GraphWalletInput {
  address: string;
  events: NormalizedEvent[];
  label?: string | null;
  entityType?: string | null;
}

export interface GraphBuildInput {
  wallets: GraphWalletInput[];
  tokens: Map<string, TokenInfo>;
  /** USD value of a token quantity at a timestamp (best effort for transfer evidence). */
  valueToken?: (mint: string, qtyRaw: bigint, decimals: number, ts: number) => bigint | null;
  now: number;
}

export interface ClusterDraft {
  clusterKey: string;
  label: string;
  method: string;
  confidence: "low" | "medium" | "high";
  members: string[];
  summary: string;
  evidence: Record<string, unknown>;
}

export interface NetworkDraft extends NetworkSummary {
  clusterKey: string | null;
}

export interface GraphBuildResult {
  relationships: RelationshipEvidence[];
  clusters: ClusterDraft[];
  networks: Map<string, NetworkDraft>;
  generatedAt: number;
}

interface FundingRecord {
  from: string;
  to: string;
  lamports: bigint;
  ts: number;
  signature: string;
}

function shortAddr(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

function usdMicroFromLamports(lamports: bigint, solPriceUsd: string | null): bigint {
  let price = SOL_USD_FALLBACK_MICRO;
  if (solPriceUsd) {
    const n = Number(solPriceUsd);
    if (Number.isFinite(n) && n > 0) price = BigInt(Math.round(n * 1e6));
  }
  return (lamports * price) / 1_000_000_000n;
}

function pairKey(a: string, b: string): [string, string] {
  return a <= b ? [a, b] : [b, a];
}

function edgeKey(type: RelationshipType, from: string, to: string): string {
  return `${type}:${from}:${to}`;
}

function confidenceFromScore(score: number): "low" | "medium" | "high" {
  if (score >= 0.7) return "high";
  if (score >= 0.4) return "medium";
  return "low";
}

/**
 * Derive wallet-to-wallet relationships and possible funding clusters from observed events.
 * IMPORTANT: every inferred edge carries its alternative explanations. Sharing a funder,
 * trading the same launch, or transacting together is never presented as proof of common ownership.
 */
export function buildGraph(input: GraphBuildInput): GraphBuildResult {
  const labelOf = new Map<string, string>();
  const eventsByWallet = new Map<string, NormalizedEvent[]>();
  for (const w of input.wallets) {
    labelOf.set(w.address, w.label || shortAddr(w.address));
    eventsByWallet.set(
      w.address,
      [...w.events].sort((a, b) => a.blockTime - b.blockTime || a.eventIndex - b.eventIndex || a.signature.localeCompare(b.signature)),
    );
  }
  const label = (addr: string): string => labelOf.get(addr) ?? shortAddr(addr);
  const knownWallets = new Set(eventsByWallet.keys());

  // -------------------------------------------------------------------------
  // Collect direct SOL funding, token transfers and first buys
  // -------------------------------------------------------------------------
  const fundingMap = new Map<string, FundingRecord[]>();
  const tokenTransferMap = new Map<string, { from: string; to: string; mint: string; qty: bigint; decimals: number; ts: number; signature: string }[]>();
  const firstBuyByWalletMint = new Map<string, { ts: number; signature: string; priceUsd: string | null; qtyRaw: bigint }>();
  const buyEventsByWalletMint = new Map<string, NormalizedEvent[]>();

  for (const w of input.wallets) {
    for (const e of eventsByWallet.get(w.address) ?? []) {
      if (e.type === "sol_transfer_out") {
        if (!e.counterparty) continue;
        const lamports = BigInt(e.solLamports ?? "0");
        if (lamports < DUST_SOL_LAMPORTS) continue;
        const key = `${w.address}->${e.counterparty}`;
        const list = fundingMap.get(key) ?? [];
        list.push({ from: w.address, to: e.counterparty, lamports, ts: e.blockTime, signature: e.signature });
        fundingMap.set(key, list);
      }
      if (e.type === "token_transfer_out" && e.mint && e.counterparty && e.tokenAmountRaw) {
        const qty = BigInt(e.tokenAmountRaw);
        if (qty <= 0n) continue;
        const key = `${w.address}->${e.counterparty}:${e.mint}`;
        const list = tokenTransferMap.get(key) ?? [];
        // receipt time: we only have the sender's event here; the receiver's mirrored event may carry its own time.
        list.push({
          from: w.address,
          to: e.counterparty,
          mint: e.mint,
          qty,
          decimals: e.tokenDecimals ?? input.tokens.get(e.mint)?.decimals ?? 6,
          ts: e.blockTime,
          signature: e.signature,
        });
        tokenTransferMap.set(key, list);
      }
      if (e.type === "swap_buy" && e.mint && e.tokenAmountRaw) {
        const qty = BigInt(e.tokenAmountRaw);
        if (qty <= 0n) continue;
        const key = `${w.address}|${e.mint}`;
        const existing = firstBuyByWalletMint.get(key);
        if (!existing || e.blockTime < existing.ts) {
          firstBuyByWalletMint.set(key, { ts: e.blockTime, signature: e.signature, priceUsd: e.priceUsd, qtyRaw: qty });
        }
        const list = buyEventsByWalletMint.get(key) ?? [];
        list.push(e);
        buyEventsByWalletMint.set(key, list);
      }
    }
  }

  const edges = new Map<string, RelationshipEvidence>();

  // -------------------------------------------------------------------------
  // Direct edges: SOL funding
  // -------------------------------------------------------------------------
  for (const [key, records] of fundingMap) {
    const [from, to] = key.split("->") as [string, string];
    const totalLamports = records.reduce((a, r) => a + r.lamports, 0n);
    const totalUsd = records.reduce((a, r) => a + usdMicroFromLamports(r.lamports, "170"), 0n);
    const observations = records.length;
    const valueScore = clamp(Number(totalLamports) / 1e9 / 20, 0, 1); // 20+ SOL = max
    const recurrence = records.length >= 3 ? 1 : records.length === 2 ? 0.6 : 0.2;
    const confidenceScore = 0.45 + 0.35 * valueScore + 0.2 * recurrence;
    const isFunderEntity = (input.wallets.find((w) => w.address === from)?.entityType ?? "wallet") !== "wallet";
    const evidence: RelationshipEvidence = {
      type: "sol_funding",
      basis: "direct",
      from,
      to,
      direction: "directed",
      observations,
      totalValueMicro: totalUsd.toString(),
      signatures: records.slice(-12).map((r) => r.signature),
      firstTs: Math.min(...records.map((r) => r.ts)),
      lastTs: Math.max(...records.map((r) => r.ts)),
      confidence: confidenceFromScore(confidenceScore),
      confidenceScore,
      recurrence: observations === 1 ? "single transfer" : `${observations} transfers`,
      alternativeExplanations: [
        "A SOL transfer can be a payment, OTC settlement, exchange withdrawal or shared treasury movement; it does not establish common ownership.",
        ...(isFunderEntity ? ["The sender appears to be a funding source rather than an active trader."] : []),
      ],
      summary: `${label(from)} sent ${(Number(totalLamports) / 1e9).toFixed(2)} SOL to ${label(to)} in ${observations} transfer${observations === 1 ? "" : "s"} (direct on-chain fact).`,
    };
    edges.set(edgeKey("sol_funding", from, to), evidence);
  }

  // -------------------------------------------------------------------------
  // Direct edges: token transfers
  // -------------------------------------------------------------------------
  for (const [key, records] of tokenTransferMap) {
    const first = records[0]!;
    const [from, to] = key.split(":")[0]!.split("->") as [string, string];
    const token = input.tokens.get(first.mint);
    const totalQty = records.reduce((a, r) => a + r.qty, 0n);
    let totalUsd = 0n;
    if (input.valueToken) {
      for (const r of records) totalUsd += input.valueToken(r.mint, r.qty, r.decimals, r.ts) ?? 0n;
    }
    const observations = records.length;
    const confidenceScore = observations >= 2 ? 0.85 : 0.65;
    const evidence: RelationshipEvidence = {
      type: "token_transfer",
      basis: "direct",
      from,
      to,
      direction: "directed",
      observations,
      totalValueMicro: totalUsd.toString(),
      signatures: records.slice(-12).map((r) => r.signature),
      firstTs: Math.min(...records.map((r) => r.ts)),
      lastTs: Math.max(...records.map((r) => r.ts)),
      confidence: confidenceFromScore(confidenceScore),
      confidenceScore,
      recurrence: observations === 1 ? "single transfer" : `${observations} transfers`,
      alternativeExplanations: [
        "Token transfers may be gifts, OTC deals, treasury moves, or payments for services; they do not prove common control.",
      ],
      summary: `${label(from)} transferred ${(Number(totalQty) / 10 ** first.decimals).toLocaleString("en-US", { maximumFractionDigits: 2 })} ${token?.symbol ?? shortAddr(first.mint)} to ${label(to)} (direct on-chain fact).`,
    };
    edges.set(edgeKey("token_transfer", from, to), evidence);
  }

  // -------------------------------------------------------------------------
  // Shared funder (inferred): wallets that received SOL from the same source
  // -------------------------------------------------------------------------
  const inboundFundingByWallet = new Map<string, Map<string, { lamports: bigint; records: FundingRecord[] }>>();
  for (const records of fundingMap.values()) {
    const first = records[0]!;
    if (!knownWallets.has(first.to)) continue;
    const bySource = inboundFundingByWallet.get(first.to) ?? new Map();
    const entry = bySource.get(first.from) ?? { lamports: 0n, records: [] };
    for (const r of records) {
      entry.lamports += r.lamports;
      entry.records.push(r);
    }
    bySource.set(first.from, entry);
    inboundFundingByWallet.set(first.to, bySource);
  }
  const walletsBySource = new Map<string, string[]>();
  for (const [wallet, bySource] of inboundFundingByWallet) {
    for (const source of bySource.keys()) {
      const list = walletsBySource.get(source) ?? [];
      list.push(wallet);
      walletsBySource.set(source, list);
    }
  }
  for (const [source, recipients] of walletsBySource) {
    const sorted = [...new Set(recipients)].sort();
    if (sorted.length < 2) continue;
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const [a, b] = pairKey(sorted[i]!, sorted[j]!);
        const key = edgeKey("shared_funder", a, b);
        const existing = edges.get(key);
        const recordsA = inboundFundingByWallet.get(a)?.get(source)?.records ?? [];
        const recordsB = inboundFundingByWallet.get(b)?.get(source)?.records ?? [];
        const all = [...recordsA, ...recordsB];
        const totalUsd = all.reduce((acc, r) => acc + usdMicroFromLamports(r.lamports, "170"), 0n);
        const sigs = [...new Set(all.map((r) => r.signature))].slice(0, 12);
        if (existing) {
          // second shared source strengthens the edge
          const sharedSources = Number(existing.recurrence.match(/\d+/)?.[0] ?? 1) + 1;
          const evidence: RelationshipEvidence = {
            ...existing,
            observations: existing.observations + 1,
            totalValueMicro: (BigInt(existing.totalValueMicro) + totalUsd).toString(),
            signatures: [...new Set([...existing.signatures, ...sigs])].slice(0, 12),
            firstTs: Math.min(existing.firstTs ?? Infinity, ...all.map((r) => r.ts)),
            lastTs: Math.max(existing.lastTs ?? 0, ...all.map((r) => r.ts)),
            confidence: "high",
            confidenceScore: 0.85,
            recurrence: `${sharedSources} shared funding sources`,
            summary: `${label(a)} and ${label(b)} both received SOL from ${sharedSources} common funding sources (${sharedSources}× recurrence). Possible coordination or a shared service — not proof of common ownership.`,
          };
          edges.set(key, evidence);
        } else {
          const evidence: RelationshipEvidence = {
            type: "shared_funder",
            basis: "inferred",
            from: a,
            to: b,
            direction: "undirected",
            observations: 1,
            totalValueMicro: totalUsd.toString(),
            signatures: sigs,
            firstTs: Math.min(...all.map((r) => r.ts)),
            lastTs: Math.max(...all.map((r) => r.ts)),
            confidence: "medium",
            confidenceScore: 0.55,
            recurrence: "1 shared funding source",
            alternativeExplanations: [
              "Both wallets may have withdrawn from the same exchange, bridge, or airdrop distributor.",
              "A single shared funding source is weak evidence; it does not establish common ownership or coordination.",
            ],
            summary: `${label(a)} and ${label(b)} each received SOL from ${label(source)}. Possible shared funding — could also be a common service or exchange.`,
          };
          edges.set(key, evidence);
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Same-launch & synchronized activity (inferred)
  // -------------------------------------------------------------------------
  const qualifyingBuyersByMint = new Map<string, Array<{ wallet: string; ts: number; sig: string }>>();
  for (const [key, first] of firstBuyByWalletMint) {
    const [wallet, mint] = key.split("|") as [string, string];
    const info = input.tokens.get(mint);
    if (!info || info.launchTime === null) continue;
    const poolReady = info.poolReadyTime ?? info.launchTime;
    const minutes = (first.ts - poolReady) / 60;
    if (minutes >= -0.5 && minutes <= EARLY_WINDOW_MINUTES) {
      const list = qualifyingBuyersByMint.get(mint) ?? [];
      list.push({ wallet, ts: first.ts, sig: first.signature });
      qualifyingBuyersByMint.set(mint, list);
    }
  }
  const sharedLaunchesByPair = new Map<string, Array<{ mint: string; ts: number; sigs: string[] }>>();
  for (const [mint, buyers] of qualifyingBuyersByMint) {
    const sorted = [...buyers].sort((a, b) => a.ts - b.ts);
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const [a, b] = pairKey(sorted[i]!.wallet, sorted[j]!.wallet);
        if (a === b) continue;
        const key = edgeKey("same_launch", a, b);
        const list = sharedLaunchesByPair.get(key) ?? [];
        list.push({ mint, ts: sorted[j]!.ts, sigs: [sorted[i]!.sig, sorted[j]!.sig] });
        sharedLaunchesByPair.set(key, list);
      }
    }
  }
  for (const [key, launches] of sharedLaunchesByPair) {
    const [type, a, b] = [key.split(":")[0] as RelationshipType, key.split(":")[1]!, key.split(":")[2]!];
    void type;
    const mints = [...new Set(launches.map((l) => l.mint))];
    const observations = mints.length;
    const tokensText = mints.slice(0, 5).map((m) => input.tokens.get(m)?.symbol ?? shortAddr(m)).join(", ");
    const sigs = launches.flatMap((l) => l.sigs).slice(0, 12);
    const firstTs = Math.min(...launches.map((l) => l.ts));
    const lastTs = Math.max(...launches.map((l) => l.ts));
    const score = clamp(0.35 + 0.15 * observations, 0.35, 0.85);
    edges.set(edgeKey("same_launch", a, b), {
      type: "same_launch",
      basis: "inferred",
      from: a,
      to: b,
      direction: "undirected",
      observations,
      totalValueMicro: "0",
      signatures: sigs,
      firstTs,
      lastTs,
      confidence: confidenceFromScore(score),
      confidenceScore: score,
      recurrence: `${observations} shared qualifying launch${observations === 1 ? "" : "es"}`,
      alternativeExplanations: [
        "Independent traders can react to the same public launch announcement, social signal, or on-chain alert.",
        "Co-participation does not establish coordination, shared ownership, or access to non-public information.",
      ],
      summary: `${label(a)} and ${label(b)} each bought within ${EARLY_WINDOW_MINUTES} minutes of pool readiness in ${observations} shared token launch${observations === 1 ? "" : "es"} (${tokensText}).`,
    });
  }

  // Synchronized activity: buys of the same token within 10 minutes where they are not both launch-window entries
  const allBuysByMint = new Map<string, Array<{ wallet: string; ts: number; sig: string }>>();
  for (const w of input.wallets) {
    for (const e of eventsByWallet.get(w.address) ?? []) {
      if (e.type !== "swap_buy" || !e.mint) continue;
      const list = allBuysByMint.get(e.mint) ?? [];
      list.push({ wallet: w.address, ts: e.blockTime, sig: e.signature });
      allBuysByMint.set(e.mint, list);
    }
  }
  const syncByPair = new Map<string, Array<{ mint: string; ts: number; gap: number; sigs: string[] }>>();
  for (const [mint, buys] of allBuysByMint) {
    const sorted = [...buys].sort((a, b) => a.ts - b.ts);
    const seenPairMint = new Set<string>();
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const gap = sorted[j]!.ts - sorted[i]!.ts;
        if (gap > 600) break;
        if (sorted[i]!.wallet === sorted[j]!.wallet) continue;
        const [a, b] = pairKey(sorted[i]!.wallet, sorted[j]!.wallet);
        const pm = `${a}|${b}|${mint}`;
        if (seenPairMint.has(pm)) continue;
        seenPairMint.add(pm);
        const key = edgeKey("synchronized_activity", a, b);
        const list = syncByPair.get(key) ?? [];
        list.push({ mint, ts: sorted[j]!.ts, gap, sigs: [sorted[i]!.sig, sorted[j]!.sig] });
        syncByPair.set(key, list);
      }
    }
  }
  for (const [key, hits] of syncByPair) {
    const parts = key.split(":");
    const a = parts[1]!;
    const b = parts[2]!;
    if (edges.has(edgeKey("same_launch", a, b))) {
      // Already captured by the stronger same-launch evidence; keep the same_launch edge and skip a duplicate behavioural edge.
      continue;
    }
    const mints = [...new Set(hits.map((h) => h.mint))];
    const observations = mints.length;
    if (observations < 2) continue;
    const avgGap = hits.reduce((acc, h) => acc + h.gap, 0) / hits.length;
    const score = clamp(0.3 + 0.12 * observations + (avgGap < 120 ? 0.1 : 0), 0.3, 0.75);
    edges.set(key, {
      type: "synchronized_activity",
      basis: "inferred",
      from: a,
      to: b,
      direction: "undirected",
      observations,
      totalValueMicro: "0",
      signatures: hits.flatMap((h) => h.sigs).slice(0, 12),
      firstTs: Math.min(...hits.map((h) => h.ts)),
      lastTs: Math.max(...hits.map((h) => h.ts)),
      confidence: confidenceFromScore(score),
      confidenceScore: score,
      recurrence: `${observations} synchronized buys (avg gap ${Math.round(avgGap)}s)`,
      alternativeExplanations: [
        "Automated strategies, copy-trading groups, or public alerts can produce near-simultaneous buys without coordination.",
        "Synchronization within 10 minutes is an inference from timing, not evidence of common control.",
      ],
      summary: `${label(a)} and ${label(b)} bought the same token within 10 minutes of each other on ${observations} occasions outside the launch window (avg gap ${Math.round(avgGap)}s).`,
    });
  }

  // Common destination (inferred): both sent SOL to the same destination wallet
  const outboundByDest = new Map<string, Set<string>>();
  for (const records of fundingMap.values()) {
    const first = records[0]!;
    if (!knownWallets.has(first.from)) continue;
    const set = outboundByDest.get(first.to) ?? new Set<string>();
    set.add(first.from);
    outboundByDest.set(first.to, set);
  }
  for (const [dest, senders] of outboundByDest) {
    const sorted = [...senders].sort();
    if (sorted.length < 2) continue;
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const [a, b] = pairKey(sorted[i]!, sorted[j]!);
        const key = edgeKey("common_destination", a, b);
        if (edges.has(key)) continue;
        edges.set(key, {
          type: "common_destination",
          basis: "inferred",
          from: a,
          to: b,
          direction: "undirected",
          observations: 1,
          totalValueMicro: "0",
          signatures: [],
          firstTs: null,
          lastTs: null,
          confidence: "low",
          confidenceScore: 0.3,
          recurrence: "1 common destination",
          alternativeExplanations: [
            "Sending SOL to the same address may reflect a shared exchange deposit, payment processor, or service.",
          ],
          summary: `${label(a)} and ${label(b)} both sent SOL to ${label(dest)}. Weak inferred relationship.`,
        });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Funding clusters: connected components of direct SOL funding between active wallets
  // -------------------------------------------------------------------------
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let p = parent.get(x) ?? x;
    if (p !== x) {
      p = find(p);
      parent.set(x, p);
    }
    return p;
  };
  const union = (a: string, b: string): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb);
  };
  // Active trading wallets only: entityType 'wallet'. Wallets funded directly by a shared source
  // are linked through that source's pair edges (shared_funder), which keeps the funder out of the cluster.
  for (const e of edges.values()) {
    if (e.type !== "sol_funding") continue;
    const fromW = input.wallets.find((w) => w.address === e.from);
    const toW = input.wallets.find((w) => w.address === e.to);
    // Only direct SOL transfers between two tracked active wallets join a funding cluster.
    // Both wallets sending SOL to the same external destination (e.g. an exchange deposit) is
    // common-destination evidence, not shared funding, and must not merge them.
    if (!fromW || !toW) continue;
    if ((fromW.entityType ?? "wallet") !== "wallet" || (toW.entityType ?? "wallet") !== "wallet") continue;
    if (e.observations < 1) continue;
    union(e.from, e.to);
  }
  for (const e of edges.values()) {
    if (e.type === "shared_funder" && e.confidence !== "low") union(e.from, e.to);
  }
  const groups = new Map<string, string[]>();
  for (const w of input.wallets) {
    if ((w.entityType ?? "wallet") !== "wallet") continue;
    if (!knownWallets.has(w.address)) continue;
    const root = find(w.address);
    const list = groups.get(root) ?? [];
    list.push(w.address);
    groups.set(root, list);
  }
  const clusters: ClusterDraft[] = [];
  const clusterByWallet = new Map<string, ClusterDraft>();
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const sorted = [...members].sort();
    const clusterKey = `funding:${sorted.join(",")}`;
    const clusterEdges = [...edges.values()].filter(
      (e) => sorted.includes(e.from) && sorted.includes(e.to) && (e.type === "sol_funding" || e.type === "shared_funder" || e.type === "token_transfer"),
    );
    const sharedFunderEdges = clusterEdges.filter((e) => e.type === "shared_funder");
    const directEdges = clusterEdges.filter((e) => e.type === "sol_funding");
    const confidence: ClusterDraft["confidence"] =
      sharedFunderEdges.length + directEdges.length >= 3 ? "medium" : "low";
    const sourceNames = new Set<string>();
    for (const membersList of sorted) {
      for (const src of inboundFundingByWallet.get(membersList)?.keys() ?? []) {
        // include the source only if it funded 2+ members
        if ((walletsBySource.get(src)?.length ?? 0) >= 2) sourceNames.add(label(src));
      }
    }
    const draft: ClusterDraft = {
      clusterKey,
      label: `Possible funding cluster · ${sorted.map(label).join(", ")}`,
      method: "shared-sol-funder@1.0.0",
      confidence,
      members: sorted,
      summary: `${sorted.length} wallets linked by ${sharedFunderEdges.length} shared-funder edge(s) and ${directEdges.length} direct SOL transfer(s)${sourceNames.size > 0 ? ` (funding source${sourceNames.size > 1 ? "s" : ""}: ${[...sourceNames].join(", ")})` : ""}. This is a possible funding relationship, not proof of common ownership or coordination.`,
      evidence: {
        edgeKeys: clusterEdges.map((e) => edgeKey(e.type, e.from, e.to)),
        sharedFunderEdges: sharedFunderEdges.map((e) => ({ from: e.from, to: e.to, confidence: e.confidence, observations: e.observations, summary: e.summary })),
        directEdges: directEdges.map((e) => ({ from: e.from, to: e.to, observations: e.observations, summary: e.summary })),
        fundingSources: [...sourceNames],
      },
    };
    clusters.push(draft);
    for (const m of sorted) clusterByWallet.set(m, draft);
  }
  clusters.sort((a, b) => a.clusterKey.localeCompare(b.clusterKey));

  // -------------------------------------------------------------------------
  // Network summaries
  // -------------------------------------------------------------------------
  const sharedLaunchCount = new Map<string, number>();
  for (const [mint, buyers] of qualifyingBuyersByMint) {
    const uniqueWallets = [...new Set(buyers.map((b) => b.wallet))];
    if (uniqueWallets.length < 2) continue;
    for (const w of uniqueWallets) sharedLaunchCount.set(w, (sharedLaunchCount.get(w) ?? 0) + 1);
  }
  const networks = new Map<string, NetworkDraft>();
  for (const w of input.wallets) {
    const touching = [...edges.values()].filter((e) => e.from === w.address || e.to === w.address);
    const direct = touching.filter((e) => e.basis === "direct");
    const inferred = touching.filter((e) => e.basis === "inferred");
    const counterparties = new Set<string>();
    for (const e of touching) counterparties.add(e.from === w.address ? e.to : e.from);
    const inboundFunding = touching.filter((e) => e.type === "sol_funding" && e.to === w.address);
    const outboundFunding = touching.filter((e) => e.type === "sol_funding" && e.from === w.address);
    const cluster = clusterByWallet.get(w.address) ?? null;
    networks.set(w.address, {
      relationshipCount: touching.length,
      directRelationshipCount: direct.length,
      inferredRelationshipCount: inferred.length,
      distinctCounterparties: counterparties.size,
      fundingSourcesCount: inboundFunding.length,
      fundedWalletsCount: outboundFunding.length,
      totalSolReceivedFromTrackedSources: inboundFunding.reduce((a, e) => a + BigInt(e.totalValueMicro), 0n).toString(),
      clusterId: null,
      clusterKey: cluster?.clusterKey ?? null,
      clusterSize: cluster?.members.length ?? 1,
      sharedLaunchCount: sharedLaunchCount.get(w.address) ?? 0,
      influenceScoreRaw: 0,
      notes:
        touching.length === 0
          ? ["No relationships found among currently indexed wallets. Scanning related wallets may reveal counterparties."]
          : [...new Set(touching.flatMap((e) => e.alternativeExplanations))].slice(0, 4),
    });
  }

  return {
    relationships: [...edges.values()].sort((a, b) => a.type.localeCompare(b.type) || a.from.localeCompare(b.from) || a.to.localeCompare(b.to)),
    clusters,
    networks,
    generatedAt: input.now,
  };
}
