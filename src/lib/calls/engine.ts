import type {
  CallOutcome,
  CallRecord,
  CallStatus,
  CallTriggerWallet,
  CallType,
  LaunchQualification,
  NormalizedEvent,
  SimulationProfileParams,
  TokenInfo,
} from "@/lib/domain/types";
import { CALL_TYPE_LABELS } from "@/lib/domain/types";
import type { PriceLookup } from "@/lib/accounting/engine";
import {
  divRound,
  lamportsToMicroUsd,
  parseBigIntString,
  priceToE12,
  tokenRawToUsdMicro,
  usdMicroToTokenRaw,
  usdToMicro,
  type MicroUsd,
} from "@/lib/math/decimal";
import { Rng } from "@/lib/math/prng";
import { EARLY_LAUNCH_WINDOW_MINUTES } from "@/lib/scoring/formula";

export const CALL_RULE_VERSION = "calls@1.0.0";
export const CALL_ENGINE_VERSION = "call-eval@1.0.0";

// ---------------------------------------------------------------------------
// Draft & evaluation shapes
// ---------------------------------------------------------------------------
export interface CallDraft {
  tokenMint: string;
  tokenSymbol: string;
  tokenName: string;
  triggerWallets: CallTriggerWallet[];
  /** Cluster keys at draft time; the service resolves them to cluster UUIDs. */
  clusterKeys: string[];
  triggerType: string;
  triggerLabel: string;
  ruleVersion: string;
  callType: CallType;
  createdAtTs: number;
  firstObservableAt: number;
  marketSnapshot: CallRecord["marketSnapshot"];
  suggestedEntryRangeUsd: CallRecord["suggestedEntryRangeUsd"];
  assumedOrderUsd: string;
  expectedSlippageBps: number;
  expectedFeesUsd: string;
  riskFlags: string[];
  invalidationCondition: string;
  exitLogic: string;
  evaluationHorizonHours: number;
  confidence: "low" | "medium" | "high";
  evidenceSummary: string[];
  profileId: string;
  profileName: string;
  profileSnapshot: SimulationProfileParams;
  dataSource: "synthetic" | "live";
  dedupeKey: string;
}

export interface CallLifecycleEvent {
  atTs: number;
  fromStatus: CallStatus | null;
  toStatus: CallStatus;
  eventType: string;
  detail: Record<string, unknown>;
}

export interface CallEvaluation {
  status: CallStatus;
  outcome: CallOutcome;
  events: CallLifecycleEvent[];
}

export interface CallRuleWallet {
  wallet: string;
  label: string;
  clusterKey: string | null;
  copyScore: number;
  earlyLaunchScore: number;
  dataConfidence: number;
  closedTrades: number;
  realizedPnlMicro: string;
  botScore: number;
  isHighQualityTrader: boolean;
  isInsiderCandidate: boolean;
  events: NormalizedEvent[];
  launches: LaunchQualification[];
}

export interface CallRuleInput {
  wallets: CallRuleWallet[];
  tokens: Map<string, TokenInfo>;
  priceAt: (mint: string, ts: number) => { priceUsd: string; liquidityUsd: number } | null;
  /** Token price series sampler used to detect liquidity collapses. */
  series?: (mint: string, fromTs: number, toTs: number, maxPoints?: number) => Array<{ ts: number; priceUsd: string; liquidityUsd: string }>;
  params: SimulationProfileParams;
  profileId: string;
  profileName: string;
  dataSource: "synthetic" | "live";
  now: number;
  ruleVersion?: string;
}

const HOUR = 3_600;
const DAY = 86_400;
const HEALTHY_LIQUIDITY_USD = 50_000;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function shortAddress(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

function priceNumber(priceUsd: string | null | undefined): number | null {
  if (!priceUsd) return null;
  const n = Number(priceUsd);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function utcDay(ts: number): string {
  return new Date(ts * 1000).toISOString().slice(0, 10);
}

function assumedOrderUsd(params: SimulationProfileParams): number {
  if (params.sizingMode === "fixed") return params.orderSizeUsd;
  return (params.startingBalanceUsd * params.percentEquity) / 100;
}

function iso(ts: number): string {
  return new Date(ts * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

// ---------------------------------------------------------------------------
// Rule generation
// ---------------------------------------------------------------------------
interface EntryEvent {
  wallet: CallRuleWallet;
  event: NormalizedEvent;
  qty: bigint;
  ts: number;
}

export function generateCallDrafts(input: CallRuleInput): CallDraft[] {
  const { wallets, tokens, priceAt, params, now } = input;
  const ruleVersion = input.ruleVersion ?? CALL_RULE_VERSION;
  const drafts = new Map<string, CallDraft>();
  const tokenInfo = (mint: string): TokenInfo =>
    tokens.get(mint) ?? { mint, symbol: `${mint.slice(0, 4)}…${mint.slice(-4)}`, name: "Unresolved token", decimals: 6, launchTime: null };

  const snapshotAt = (mint: string, ts: number): CallRecord["marketSnapshot"] => {
    const ref = priceAt(mint, ts);
    const token = tokens.get(mint);
    const notes: string[] = [];
    if (!ref) notes.push("No executable pool price was available at the observation time.");
    return {
      referencePriceUsd: ref?.priceUsd ?? null,
      liquidityUsd: ref ? String(Math.round(ref.liquidityUsd)) : null,
      pool: token?.dex ?? null,
      dex: token?.dex ?? null,
      priceSource: input.dataSource === "synthetic" ? "synthetic price model (fixture, not market data)" : "provider market data (see provider matrix)",
      capturedAt: ts,
      notes,
    };
  };
  const orderUsd = assumedOrderUsd(params);
  const feeMicro = (() => {
    const solPrice = usdToMicro(params.feeSolPriceUsd);
    return (
      lamportsToMicroUsd(BigInt(Math.round(params.priorityFeeLamports)), solPrice) +
      lamportsToMicroUsd(BigInt(Math.round(params.baseFeeLamports)), solPrice)
    );
  })();
  const feeText = (Number(feeMicro) / 1e6).toFixed(2);
  const expectedFeesUsd = (Number(feeMicro) / 1e6 + (orderUsd * (params.dexFeeBps + params.slippageBps)) / 10_000).toFixed(2);

  const baseDraft = (
    partial: Pick<
      CallDraft,
      | "tokenMint"
      | "triggerWallets"
      | "clusterKeys"
      | "triggerType"
      | "triggerLabel"
      | "callType"
      | "createdAtTs"
      | "riskFlags"
      | "invalidationCondition"
      | "exitLogic"
      | "confidence"
      | "evidenceSummary"
      | "dedupeKey"
    > & { firstObservableAt?: number; evaluationHorizonHours?: number; orderUsd?: number },
  ): CallDraft => {
    const token = tokenInfo(partial.tokenMint);
    const ts = partial.firstObservableAt ?? partial.createdAtTs;
    const order = partial.orderUsd ?? orderUsd;
    const snap = snapshotAt(partial.tokenMint, ts);
    const refPrice = priceNumber(snap.referencePriceUsd);
    return {
      tokenMint: token.mint,
      tokenSymbol: token.symbol,
      tokenName: token.name,
      triggerWallets: partial.triggerWallets,
      clusterKeys: partial.clusterKeys,
      triggerType: partial.triggerType,
      triggerLabel: partial.triggerLabel,
      ruleVersion,
      callType: partial.callType,
      createdAtTs: partial.createdAtTs,
      firstObservableAt: ts,
      marketSnapshot: snap,
      suggestedEntryRangeUsd:
        refPrice !== null
          ? {
              lowUsd: (refPrice * (1 - params.slippageBps / 10_000 - 0.01)).toPrecision(6),
              highUsd: (refPrice * (1 + params.slippageBps / 10_000 + 0.03)).toPrecision(6),
            }
          : null,
      assumedOrderUsd: order.toFixed(2),
      expectedSlippageBps: params.slippageBps,
      expectedFeesUsd,
      riskFlags: partial.riskFlags,
      invalidationCondition: partial.invalidationCondition,
      exitLogic: partial.exitLogic,
      evaluationHorizonHours: partial.evaluationHorizonHours ?? params.evaluationHorizonHours,
      confidence: partial.confidence,
      evidenceSummary: partial.evidenceSummary,
      profileId: input.profileId,
      profileName: input.profileName,
      profileSnapshot: params,
      dataSource: input.dataSource,
      dedupeKey: partial.dedupeKey,
    };
  };

  const confidenceFromData = (scores: number[]): "low" | "medium" | "high" => {
    const avg = scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
    if (avg >= 80) return "high";
    if (avg >= 60) return "medium";
    return "low";
  };
  const clusterKeyOf = (w: CallRuleWallet): string => w.clusterKey ?? `solo:${w.wallet}`;

  // Precompute position initiation / exit events per HQ trader.
  const entryByWallet = new Map<string, EntryEvent[]>();
  const exitByWallet = new Map<string, Array<{ event: NormalizedEvent; closedQty: bigint; remaining: bigint }>>();
  for (const w of wallets) {
    const running = new Map<string, bigint>();
    const entries: EntryEvent[] = [];
    const exits: Array<{ event: NormalizedEvent; closedQty: bigint; remaining: bigint }> = [];
    for (const e of w.events) {
      if (!e.mint || !e.tokenAmountRaw) continue;
      const qty = parseBigIntString(e.tokenAmountRaw);
      if (qty <= 0n) continue;
      if (e.type === "swap_buy") {
        const before = running.get(e.mint) ?? 0n;
        running.set(e.mint, before + qty);
        if (before === 0n) entries.push({ wallet: w, event: e, qty, ts: e.blockTime });
      } else if (e.type === "swap_sell") {
        const before = running.get(e.mint) ?? 0n;
        const after = before > qty ? before - qty : 0n;
        running.set(e.mint, after);
        if (before > 0n && after === 0n) exits.push({ event: e, closedQty: qty, remaining: after });
      }
    }
    entryByWallet.set(w.wallet, entries);
    exitByWallet.set(w.wallet, exits);
  }

  const standardExitLogic = `Paper exit rules (${input.profileName}): stop-loss −${params.stopLossPct ?? "off"}%, take-profit +${params.takeProfitPct ?? "off"}%, time stop ${params.maxHoldingHours ?? "off"}h, evaluation horizon ${params.evaluationHorizonHours}h. Entry simulated at first observable time + ${params.detectionDelaySec}s detection + ${params.executionLatencySec}s latency with modeled slippage, price impact, DEX fees and Solana fees.`;

  // -------------------------------------------------------------------------
  // Rule 1 — tracked high-quality trader initiates a position
  // -------------------------------------------------------------------------
  const hq = wallets.filter((w) => w.isHighQualityTrader);
  const hqEntryByMint = new Map<string, EntryEvent[]>();
  for (const w of hq) {
    for (const entry of entryByWallet.get(w.wallet) ?? []) {
      const mint = entry.event.mint!;
      const list = hqEntryByMint.get(mint) ?? [];
      list.push(entry);
      hqEntryByMint.set(mint, list);
      const token = tokens.get(mint);
      if (!token) continue;
      if (token.launchTime !== null && entry.ts < token.launchTime - 60) continue; // data sanity
      const ref = priceAt(mint, entry.ts);
      const liq = ref?.liquidityUsd ?? 0;
      const riskFlags: string[] = [];
      if (liq > 0 && liq < HEALTHY_LIQUIDITY_USD) riskFlags.push("thin_pool_liquidity");
      if (token.rugTime !== null && token.rugTime !== undefined && token.rugTime > entry.ts) riskFlags.push("later_liquidity_collapse_in_dataset");
      if (token.launchTime !== null && entry.ts - token.launchTime < DAY) riskFlags.push("recent_launch");
      if (entry.wallet.botScore >= 60) riskFlags.push("trigger_wallet_automation_signals");
      const callType: CallType = entry.wallet.copyScore >= 80 ? "entry_eligible" : "potential_entry";
      const dedupeKey = `trader_entry:${entry.wallet.wallet}:${entry.event.signature}:${mint}`;
      drafts.set(
        dedupeKey,
        baseDraft({
          tokenMint: mint,
          triggerWallets: [{ wallet: entry.wallet.wallet, label: entry.wallet.label, role: "trigger", copyScore: entry.wallet.copyScore }],
          clusterKeys: entry.wallet.clusterKey ? [entry.wallet.clusterKey] : [],
          triggerType: "tracked_trader_entry",
          triggerLabel: `Tracked trader ${entry.wallet.label} initiated a position in $${token.symbol}`,
          callType,
          createdAtTs: entry.ts,
          firstObservableAt: entry.ts,
          riskFlags,
          invalidationCondition: `Triggered wallet exits its ${token.symbol} position, pool liquidity falls below $${params.minLiquidityUsd.toLocaleString("en-US")}, or the token's liquidity collapses before paper entry.`,
          exitLogic: standardExitLogic,
          confidence: confidenceFromData([entry.wallet.dataConfidence]),
          evidenceSummary: [
            `${entry.wallet.label} (${shortAddress(entry.wallet.wallet)}) bought ${token.symbol} at ${iso(entry.ts)}; transaction ${entry.event.signature.slice(0, 12)}…`,
            `Copy Trading score ${entry.wallet.copyScore}/100; closed trades observed: ${entry.wallet.closedTrades}; data confidence ${entry.wallet.dataConfidence}/100.`,
            ref
              ? `Observed pool liquidity at signal time: $${Math.round(liq).toLocaleString("en-US")}; reference price $${Number(ref.priceUsd).toPrecision(6)}.`
              : "No pool price was observable at signal time.",
          ],
          dedupeKey,
        }),
      );
    }
  }

  // -------------------------------------------------------------------------
  // Rule 2 — multiple independent high-quality traders enter the same token
  // -------------------------------------------------------------------------
  for (const [mint, entries] of hqEntryByMint) {
    const sorted = [...entries].sort((a, b) => a.ts - b.ts);
    const token = tokens.get(mint);
    if (!token) continue;
    for (let i = 0; i < sorted.length; i++) {
      const windowStart = sorted[i]!;
      const windowEnd = windowStart.ts + DAY;
      const inWindow = sorted.filter((e) => e.ts >= windowStart.ts && e.ts <= windowEnd);
      const outsideLaunchWindow = inWindow.filter((e) => !(token.launchTime !== null && e.ts - token.launchTime <= HOUR));
      const byCluster = new Map<string, EntryEvent>();
      for (const e of outsideLaunchWindow) {
        const key = clusterKeyOf(e.wallet);
        if (!byCluster.has(key)) byCluster.set(key, e);
      }
      if (byCluster.size < 2) continue;
      // Trigger at the moment the second independent cluster entered.
      const clusterEntries = [...byCluster.values()].sort((a, b) => a.ts - b.ts);
      const triggerTs = clusterEntries[1]!.ts;
      const active = clusterEntries.filter((e) => e.ts <= triggerTs);
      const triggerEvent = active[active.length - 1]!;
      const callType: CallType = byCluster.size >= 3 ? "entry_eligible" : "potential_entry";
      const dedupeKey = `multi_trader_entry:${mint}:${windowStart.event.signature}:${byCluster.size >= 3 ? 3 : 2}`;
      if (drafts.has(dedupeKey)) continue;
      if (active.length > 4) continue;
      const ref = priceAt(mint, triggerTs);
      const liq = ref?.liquidityUsd ?? 0;
      drafts.set(
        dedupeKey,
        baseDraft({
          tokenMint: mint,
          triggerWallets: active.map((e, idx) => ({
            wallet: e.wallet.wallet,
            label: e.wallet.label,
            role: idx === active.length - 1 ? "trigger" : "co_participant",
            copyScore: e.wallet.copyScore,
          })),
          clusterKeys: [...byCluster.keys()].filter((k) => !k.startsWith("solo:")),
          triggerType: "independent_traders_entry",
          triggerLabel: `${byCluster.size} independent tracked traders entered $${token.symbol} within 24h`,
          callType,
          createdAtTs: triggerTs,
          firstObservableAt: triggerTs,
          riskFlags: [
            ...(liq > 0 && liq < HEALTHY_LIQUIDITY_USD ? ["thin_pool_liquidity"] : []),
            ...(token.rugTime && token.rugTime > triggerTs ? ["later_liquidity_collapse_in_dataset"] : []),
          ],
          invalidationCondition: `All triggering traders exit, or pool liquidity falls below $${params.minLiquidityUsd.toLocaleString("en-US")} before paper entry.`,
          exitLogic: standardExitLogic,
          confidence: confidenceFromData(active.map((e) => e.wallet.dataConfidence)),
          evidenceSummary: active.map(
            (e) =>
              `${e.wallet.label} (${shortAddress(e.wallet.wallet)}) initiated a position in ${token.symbol} at ${iso(e.ts)}${e.wallet.clusterKey ? " — possible funding-cluster member (cluster membership is not proof of coordination)" : " — no shared-funder edge among indexed wallets"}.`,
          ),
          dedupeKey,
        }),
      );
      break; // one multi-trader call per token window family is sufficient for the MVP
    }
  }

  // -------------------------------------------------------------------------
  // Rule 3 — Insider-candidate early entry near pool launch
  // -------------------------------------------------------------------------
  const insiderCandidates = wallets.filter((w) => w.isInsiderCandidate);
  for (const token of tokens.values()) {
    const poolReady = token.poolReadyTime ?? token.launchTime;
    if (poolReady === null || poolReady === undefined) continue;
    const earlyBuys: Array<{ w: CallRuleWallet; e: NormalizedEvent; ts: number }> = [];
    for (const w of insiderCandidates) {
      for (const entry of entryByWallet.get(w.wallet) ?? []) {
        if (entry.event.mint !== token.mint) continue;
        const minutes = (entry.ts - poolReady) / 60;
        if (minutes >= -0.5 && minutes <= EARLY_LAUNCH_WINDOW_MINUTES) earlyBuys.push({ w, e: entry.event, ts: entry.ts });
      }
    }
    if (earlyBuys.length === 0) continue;
    const sorted = earlyBuys.sort((a, b) => a.ts - b.ts);
    const first = sorted[0]!;
    const firstTs = first.ts;
    const clusterCounts = new Map<string, number>();
    for (const b of sorted) {
      if (!b.w.clusterKey) continue;
      clusterCounts.set(b.w.clusterKey, (clusterCounts.get(b.w.clusterKey) ?? 0) + 1);
    }
    const sameClusterMembers = sorted.filter((b) => b.w.clusterKey && (clusterCounts.get(b.w.clusterKey) ?? 0) >= 2);
    const clusterMode = sameClusterMembers.length >= 2;
    const triggers = clusterMode ? sameClusterMembers : sorted;
    const triggerClusters = [...new Set(triggers.map((b) => b.w.clusterKey).filter((k): k is string => Boolean(k)))];
    const independentClusters = new Set(triggers.map((b) => clusterKeyOf(b.w)));
    const ref = priceAt(token.mint, firstTs);
    const liq = ref?.liquidityUsd ?? 0;
    const dedupeKey = `insider_launch:${token.mint}:${clusterMode ? "cluster" : "independent"}:${first.e.signature}`;
    if (drafts.has(dedupeKey)) continue;
    const modeLabel = clusterMode
      ? `Possible insider-candidate cluster activity in $${token.symbol} at launch`
      : `Insider candidate${triggers.length > 1 ? "s" : ""} bought $${token.symbol} within ${EARLY_LAUNCH_WINDOW_MINUTES} min of pool readiness`;
    drafts.set(
      dedupeKey,
      baseDraft({
        tokenMint: token.mint,
        triggerWallets: triggers.slice(0, 6).map((b, idx) => ({
          wallet: b.w.wallet,
          label: b.w.label,
          role: "insider_candidate",
          earlyLaunchScore: b.w.earlyLaunchScore,
          copyScore: b.w.copyScore,
          clusterId: b.w.clusterKey,
        })),
        clusterKeys: triggerClusters,
        triggerType: clusterMode ? "insider_cluster_launch_activity" : "insider_candidate_early_entry",
        triggerLabel: modeLabel,
        callType: "watch",
        createdAtTs: firstTs,
        firstObservableAt: firstTs,
        riskFlags: [
          "early_launch_high_risk",
          "insider_pattern_is_behavioural_inference_only",
          ...(independentClusters.size > 1 && triggers.length > independentClusters.size ? ["same_cluster_only"] : []),
          ...(liq > 0 && liq < HEALTHY_LIQUIDITY_USD ? ["thin_liquidity_at_launch"] : []),
          ...(ref ? [] : ["no_launch_price_observed"]),
        ],
        invalidationCondition:
          "Price falls below the stop-loss, triggering candidates distribute, or pool liquidity collapses before paper entry. Early entries near launch are not evidence of non-public information.",
        exitLogic: standardExitLogic,
        confidence: confidenceFromData(triggers.map((b) => b.w.dataConfidence)),
        evidenceSummary: [
          `${triggers.length} insider candidate${triggers.length === 1 ? "" : "s"} (${independentClusters.size} independent cluster${independentClusters.size === 1 ? "" : "s"}) entered $${token.symbol} within ${EARLY_LAUNCH_WINDOW_MINUTES} minutes of pool readiness at ${iso(poolReady)}.`,
          ...triggers.slice(0, 4).map(
            (b) =>
              `${b.w.label} bought at +${((b.ts - poolReady) / 60).toFixed(1)} min (early-launch score ${b.w.earlyLaunchScore})${b.w.clusterKey ? "; possible shared-funder cluster member" : ""}.`,
          ),
          `Cluster count is independent confirmation only at the cluster level: raw wallets ${triggers.length}, independent clusters ${independentClusters.size}. This is a behavioural pattern, not proof of insider information.`,
          ref
            ? `Pool liquidity at first candidate entry: $${Math.round(liq).toLocaleString("en-US")}; a follower order of $${assumedOrderUsd(params).toFixed(0)} faces modeled impact, slippage and fees.`
            : "Pool liquidity was not yet observable at the first candidate entry.",
        ],
        dedupeKey,
      }),
    );

    // Rule 4b — candidate distribution after the early entries → "avoid" informational call
    if (clusterMode || triggers.length >= 1) {
      const triggerWallets = new Set(triggers.map((b) => b.w.wallet));
      let firstSell: { wallet: CallRuleWallet; e: NormalizedEvent; ts: number } | null = null;
      for (const w of wallets) {
        if (!triggerWallets.has(w.wallet)) continue;
        for (const e of w.events) {
          if (e.type === "swap_sell" && e.mint === token.mint && e.blockTime > firstTs) {
            if (!firstSell || e.blockTime < firstSell.ts) firstSell = { wallet: w, e, ts: e.blockTime };
          }
        }
      }
      if (firstSell) {
        const avoidKey = `insider_distribution:${token.mint}:${firstSell.e.signature}`;
        drafts.set(
          avoidKey,
          baseDraft({
            tokenMint: token.mint,
            triggerWallets: [
              { wallet: firstSell.wallet.wallet, label: firstSell.wallet.label, role: "insider_candidate", earlyLaunchScore: firstSell.wallet.earlyLaunchScore, copyScore: firstSell.wallet.copyScore },
            ],
            clusterKeys: triggerClusters,
            triggerType: "insider_candidate_distribution",
            triggerLabel: `Early-launch candidate${firstSell.wallet.label ? ` ${firstSell.wallet.label}` : ""} began selling $${token.symbol}`,
            callType: "avoid",
            createdAtTs: firstSell.ts,
            firstObservableAt: firstSell.ts,
            riskFlags: ["distribution_after_early_entry", "insider_pattern_is_behavioural_inference_only"],
            invalidationCondition: "Informational avoid signal tied to candidate distribution; no paper entry is taken.",
            exitLogic: "No paper entry. Benchmark tracks buy-and-hold from this signal over 24h for reference only.",
            evaluationHorizonHours: 24,
            confidence: confidenceFromData([firstSell.wallet.dataConfidence]),
            evidenceSummary: [
              `${firstSell.wallet.label} (early-launch candidate) sold $${token.symbol} at ${iso(firstSell.ts)} after an early entry at ${iso(firstTs)}.`,
              "Distribution by a candidate does not prove insider activity; it is a caution flag generated by the same behavioural pattern rules.",
            ],
            dedupeKey: avoidKey,
          }),
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // Rule 5 — tracked trader exits an observed position (exit / reduce)
  // -------------------------------------------------------------------------
  const observedEntryMints = new Set([...hqEntryByMint.keys()]);
  for (const w of hq) {
    for (const exit of exitByWallet.get(w.wallet) ?? []) {
      const mint = exit.event.mint!;
      if (!observedEntryMints.has(mint)) continue;
      const token = tokens.get(mint);
      if (!token) continue;
      // Only emit an exit call if the platform had published an entry call for this token before the exit.
      const hadEntryCall = [...drafts.values()].some(
        (d) => d.tokenMint === mint && d.createdAtTs < exit.event.blockTime && (d.callType === "entry_eligible" || d.callType === "potential_entry" || d.callType === "watch"),
      );
      if (!hadEntryCall) continue;
      const dedupeKey = `trader_exit:${mint}:${exit.event.signature}`;
      if (drafts.has(dedupeKey)) continue;
      drafts.set(
        dedupeKey,
        baseDraft({
          tokenMint: mint,
          triggerWallets: [{ wallet: w.wallet, label: w.label, role: "trigger", copyScore: w.copyScore }],
          clusterKeys: w.clusterKey ? [w.clusterKey] : [],
          triggerType: "tracked_trader_exit",
          triggerLabel: `Tracked trader ${w.label} exited $${token.symbol}`,
          callType: "exit_reduce",
          createdAtTs: exit.event.blockTime,
          firstObservableAt: exit.event.blockTime,
          riskFlags: ["position_exit_signal"],
          invalidationCondition: "Exit signal is informational; no new paper entry is opened on it.",
          exitLogic: "No new entry. If mirroring, sell the same proportional quantity on the next executable price. Benchmark compares against holding for 24h.",
          evaluationHorizonHours: 24,
          confidence: confidenceFromData([w.dataConfidence]),
          evidenceSummary: [
            `${w.label} sold its remaining ${token.symbol} position at ${iso(exit.event.blockTime)} (transaction ${exit.event.signature.slice(0, 12)}…).`,
            `Exit is reported after the platform observed the signal (+${params.detectionDelaySec}s detection + ${params.executionLatencySec}s latency in paper profiles).`,
          ],
          dedupeKey,
        }),
      );
    }
  }

  // -------------------------------------------------------------------------
  // Rule 6 — token risk alert on liquidity collapse
  // -------------------------------------------------------------------------
  const collapseByMint = new Map<string, { ts: number; detail: string }>();
  for (const token of tokens.values()) {
    if (token.rugTime !== null && token.rugTime !== undefined) {
      collapseByMint.set(token.mint, {
        ts: token.rugTime,
        detail: `Dataset marks a liquidity collapse for $${token.symbol} at ${iso(token.rugTime)}.`,
      });
      continue;
    }
    if (!input.series) continue;
    const launch = token.poolReadyTime ?? token.launchTime;
    if (launch === null || launch === undefined) continue;
    const points = input.series(token.mint, launch, now, 240);
    let peakLiq = 0;
    let peakTs = launch;
    for (const p of points) {
      const liq = Number(p.liquidityUsd);
      if (liq > peakLiq) {
        peakLiq = liq;
        peakTs = p.ts;
      }
      if (peakLiq >= 20_000 && liq < Math.max(5_000, peakLiq * 0.2) && p.ts - peakTs >= 1800) {
        collapseByMint.set(token.mint, {
          ts: p.ts,
          detail: `Pool liquidity for $${token.symbol} fell from ~$${Math.round(peakLiq).toLocaleString("en-US")} to ~$${Math.round(liq).toLocaleString("en-US")}.`,
        });
        break;
      }
    }
  }
  for (const [mint, collapse] of collapseByMint) {
    const token = tokens.get(mint);
    if (!token) continue;
    const holders: CallTriggerWallet[] = [];
    for (const w of wallets) {
      let qty = 0n;
      for (const e of w.events) {
        if (e.mint !== mint || !e.tokenAmountRaw || e.blockTime > collapse.ts) continue;
        if (e.type === "swap_buy") qty += parseBigIntString(e.tokenAmountRaw);
        else if (e.type === "swap_sell") qty -= parseBigIntString(e.tokenAmountRaw);
      }
      if (qty > 0n) holders.push({ wallet: w.wallet, label: w.label, role: "trigger", copyScore: w.copyScore });
    }
    const dedupeKey = `risk_alert:liquidity_collapse:${mint}`;
    drafts.set(
      dedupeKey,
      baseDraft({
        tokenMint: mint,
        triggerWallets: holders.slice(0, 8),
        clusterKeys: [...new Set(wallets.filter((w) => holders.some((h) => h.wallet === w.wallet) && w.clusterKey).map((w) => w.clusterKey!))],
        triggerType: "liquidity_collapse",
        triggerLabel: `Liquidity collapse detected in $${token.symbol}`,
        callType: "risk_alert",
        createdAtTs: collapse.ts,
        firstObservableAt: collapse.ts,
        riskFlags: ["liquidity_collapse", "unexitable_risk", "no_new_entry"],
        invalidationCondition: "Risk alert stands while liquidity remains impaired; no new paper entry is opened.",
        exitLogic: "No new entry. Open paper positions are attempted to be exited; if the pool cannot absorb the exit at a viable price the position is marked unexitable at zero realizable value.",
        evaluationHorizonHours: 24,
        confidence: "high",
        evidenceSummary: [
          collapse.detail,
          holders.length > 0
            ? `${holders.length} indexed wallet(s) still held the token at the collapse time under FIFO reconstruction, including ${holders.slice(0, 4).map((h) => h.label ?? shortAddress(h.wallet)).join(", ")}.`
            : "No indexed wallet was holding the token at the collapse time.",
          "Liquidity collapses can make positions unexitable; paper simulations model an exit-liquidity limit rather than assuming a sale at the last quoted price.",
        ],
        dedupeKey,
      }),
    );
  }

  return [...drafts.values()].sort((a, b) => a.createdAtTs - b.createdAtTs || a.dedupeKey.localeCompare(b.dedupeKey));
}

// ---------------------------------------------------------------------------
// Call evaluation (paper execution + lifecycle)
// ---------------------------------------------------------------------------
export interface CallEvaluationInput {
  draft: CallDraft;
  token: TokenInfo;
  prices: PriceLookup;
  now: number;
  /** Existing events already appended for this call (for incremental lifecycle append). */
  existingStatus?: CallStatus | null;
}

function signedMicro(value: bigint): string {
  return value.toString();
}

export function lifecycleEvent(
  atTs: number,
  fromStatus: CallStatus | null,
  toStatus: CallStatus,
  eventType: string,
  detail: Record<string, unknown> = {},
): CallLifecycleEvent {
  return { atTs, fromStatus, toStatus, eventType, detail };
}

export function evaluateCall(input: CallEvaluationInput): CallEvaluation {
  const { draft, token, prices, now } = input;
  const params = draft.profileSnapshot;
  const events: CallLifecycleEvent[] = [];
  const firstObs = draft.firstObservableAt;
  const detectedAt = draft.createdAtTs;
  const evaluatedAt = Math.max(detectedAt, Math.min(now, detectedAt + 1));
  const publishedAt = Math.max(evaluatedAt, Math.min(now, detectedAt + 2));
  events.push(
    lifecycleEvent(detectedAt, null, "detected", "detected", {
      triggerType: draft.triggerType,
      triggerLabel: draft.triggerLabel,
      ruleVersion: draft.ruleVersion,
    }),
  );
  events.push(
    lifecycleEvent(evaluatedAt, "detected", "evaluated", "evaluated", {
      callType: draft.callType,
      riskFlags: draft.riskFlags,
      profileId: draft.profileId,
      summary: "Risk and execution checks evaluated; paper-only recommendation, no order was placed or signed.",
    }),
  );
  events.push(
    lifecycleEvent(publishedAt, "evaluated", "published", "published", {
      note: draft.firstObservableAt + 2 < now ? "Backfilled from observed on-chain history and evaluated against historical prices (hindsight paper evaluation)." : "Published for paper monitoring.",
    }),
  );

  const emptyOutcome = (finalStatus: CallStatus, notes: string[], detail: Record<string, unknown> = {}, pnl: bigint = 0n, extra: Partial<CallOutcome> = {}): CallOutcome => ({
    callId: "",
    finalStatus,
    entryReferencePriceUsd: null,
    simulatedFillPriceUsd: null,
    exitPriceUsd: null,
    simulatedPnlMicro: signedMicro(pnl),
    simulatedRoiPct: null,
    feesMicro: "0",
    qtyRaw: null,
    filledUsdMicro: null,
    holdingSeconds: null,
    exitReason: null,
    evaluatedAt: now,
    benchmarkBuyHoldPnlPct: null,
    notes,
    detail: { callType: draft.callType, triggerType: draft.triggerType, ...detail },
    ...extra,
  });

  const priceAtE12 = (mint: string, ts: number): { price: bigint; liquidityUsd: number } | null => {
    const p = prices.priceAt(mint, ts);
    if (!p) return null;
    try {
      const price = priceToE12(p.priceUsd);
      if (price <= 0n) return null;
      return { price, liquidityUsd: Math.max(0, Number(p.liquidityUsd)) };
    } catch {
      return null;
    }
  };

  const buyHoldBenchmark = (fromTs: number, toTs: number): number | null => {
    const a = prices.priceAt(token.mint, fromTs);
    const b = prices.priceAt(token.mint, toTs);
    if (!a || !b) return null;
    const pa = Number(a.priceUsd);
    const pb = Number(b.priceUsd);
    if (!(pa > 0) || !(pb > 0)) return null;
    return (pb / pa - 1) * 100;
  };

  // -------------------------------------------------------------------------
  // Informational calls: exit / avoid / risk alert → no paper entry
  // -------------------------------------------------------------------------
  if (draft.callType === "exit_reduce" || draft.callType === "avoid" || draft.callType === "risk_alert") {
    const horizonEnd = Math.min(now, firstObs + draft.evaluationHorizonHours * HOUR);
    const benchmark = horizonEnd > firstObs ? buyHoldBenchmark(firstObs, horizonEnd) : null;
    const status: CallStatus = "closed";
    events.push(
      lifecycleEvent(Math.min(now, firstObs + 1), "published", "closed", "closed_informational", {
        note: "Informational call: no paper entry is opened; benchmark shown for reference only.",
        horizonEnd,
      }),
    );
    const notes = [
      draft.callType === "risk_alert"
        ? "Risk alert — not an entry call; excluded from entry win rate and paper PnL statistics."
        : draft.callType === "exit_reduce"
          ? "Exit / reduce signal — no new paper entry; benchmark compares against holding for the horizon."
          : "Avoid signal — no paper entry; benchmark compares against holding for the horizon.",
      benchmark !== null
        ? `Buy-and-hold benchmark from signal to horizon: ${benchmark.toFixed(2)}% (${benchmark < 0 ? "price fell" : "price rose"}).`
        : "Buy-and-hold benchmark unavailable (missing price).",
    ];
    return {
      status,
      outcome: emptyOutcome(status, notes, { lifecycle: "informational", benchmarkFromTs: firstObs, benchmarkToTs: horizonEnd }, 0n, {
        benchmarkBuyHoldPnlPct: benchmark,
      }),
      events,
    };
  }

  // -------------------------------------------------------------------------
  // Entry-type calls: simulate the paper order and its exit
  // -------------------------------------------------------------------------
  const delaySec = params.detectionDelaySec + params.executionLatencySec;
  const attemptTs = firstObs + delaySec;
  const startMicro = usdToMicro(params.startingBalanceUsd);
  const solPriceMicro = usdToMicro(params.feeSolPriceUsd);
  const priorityFeeMicro = lamportsToMicroUsd(BigInt(Math.round(params.priorityFeeLamports)), solPriceMicro);
  const baseFeeMicro = lamportsToMicroUsd(BigInt(Math.round(params.baseFeeLamports)), solPriceMicro);
  const txFeeMicro = priorityFeeMicro + baseFeeMicro;

  const requestedMicro =
    params.sizingMode === "fixed" ? usdToMicro(params.orderSizeUsd) : divRound(startMicro * BigInt(Math.round(params.percentEquity * 100)), 10_000n);
  const horizonEnd = attemptTs + Math.round(draft.evaluationHorizonHours * HOUR);

  if (attemptTs > now) {
    return {
      status: "published",
      outcome: emptyOutcome("published", ["Awaiting the paper execution window (detection + latency delay has not elapsed yet)."], {
        scheduledAttemptTs: attemptTs,
      }),
      events,
    };
  }

  const benchmarkEnd = Math.min(now, horizonEnd);
  const benchmark = buyHoldBenchmark(firstObs, benchmarkEnd);

  // 1. Reference market at follower execution time
  const entryRef = priceAtE12(token.mint, attemptTs);
  if (!entryRef) {
    events.push(lifecycleEvent(attemptTs, "published", "missed", "paper_missed", { reason: "no_market_price_at_execution_time" }));
    return {
      status: "missed",
      outcome: emptyOutcome("missed", ["Paper entry missed: no executable pool price at the attempt time."], { attemptTs }, 0n, {
        benchmarkBuyHoldPnlPct: benchmark,
      }),
      events,
    };
  }
  const entryRefUsd = Number(entryRef.price) / 1e12;
  const entryRefText = entryRef.price.toString();

  if (entryRef.liquidityUsd < Math.max(1000, params.minLiquidityUsd)) {
    const reason = `pool_liquidity_below_profile_minimum (${Math.round(entryRef.liquidityUsd)} < ${params.minLiquidityUsd})`;
    events.push(lifecycleEvent(attemptTs, "published", "missed", "paper_missed", { reason, liquidityUsd: entryRef.liquidityUsd }));
    return {
      status: "missed",
      outcome: emptyOutcome("missed", [`Paper entry missed: ${reason}.`], { attemptTs, reason }, 0n, {
        entryReferencePriceUsd: entryRefUsd.toPrecision(12),
        benchmarkBuyHoldPnlPct: benchmark,
      }),
      events,
    };
  }

  // 2. Position sizing limits
  const maxPositionMicro = divRound(startMicro * BigInt(Math.round(params.maxPositionPctOfEquity * 100)), 10_000n);
  let orderMicro = requestedMicro < maxPositionMicro ? requestedMicro : maxPositionMicro;
  // 3. Liquidity cap → partial fill
  const liquidityCapMicro = (BigInt(Math.round(entryRef.liquidityUsd * 1e6)) * BigInt(Math.round(params.maxOrderPctOfLiquidity * 100))) / 10_000n;
  let partiallyFilled = false;
  if (orderMicro > liquidityCapMicro) {
    if (liquidityCapMicro < usdToMicro(params.minFillUsd)) {
      const reason = "order_exceeds_pool_liquidity_cap";
      events.push(lifecycleEvent(attemptTs, "published", "rejected", "paper_rejected", { reason, liquidityCapUsd: Number(liquidityCapMicro) / 1e6 }));
      return {
        status: "rejected",
        outcome: emptyOutcome("rejected", [`Paper entry rejected: ${reason} and the feasible size is below the minimum fill.`], { attemptTs, reason }, 0n, {
          entryReferencePriceUsd: entryRefUsd.toPrecision(12),
          benchmarkBuyHoldPnlPct: benchmark,
        }),
        events,
      };
    }
    orderMicro = liquidityCapMicro;
    partiallyFilled = true;
  }
  if (orderMicro < usdToMicro(params.minFillUsd)) {
    const reason = "below_minimum_fill";
    events.push(lifecycleEvent(attemptTs, "published", "rejected", "paper_rejected", { reason }));
    return {
      status: "rejected",
      outcome: emptyOutcome("rejected", [`Paper entry rejected: modeled order size is below the minimum fill ($${params.minFillUsd}).`], { attemptTs, reason }, 0n, {
        entryReferencePriceUsd: entryRefUsd.toPrecision(12),
        benchmarkBuyHoldPnlPct: benchmark,
      }),
      events,
    };
  }
  // 4. Price impact limit
  const impact = clamp(Number(orderMicro) / 1e6 / Math.max(1, entryRef.liquidityUsd / 2), 0.0001, 0.99);
  if (impact * 100 > params.maxPriceImpactPct) {
    const reason = `price_impact_above_limit (${(impact * 100).toFixed(2)}% > ${params.maxPriceImpactPct}%)`;
    events.push(lifecycleEvent(attemptTs, "published", "rejected", "paper_rejected", { reason }));
    return {
      status: "rejected",
      outcome: emptyOutcome("rejected", [`Paper entry rejected: ${reason}.`], { attemptTs, reason }, 0n, {
        entryReferencePriceUsd: entryRefUsd.toPrecision(12),
        benchmarkBuyHoldPnlPct: benchmark,
      }),
      events,
    };
  }
  // 5. Deterministic simulated transaction failure
  const rng = new Rng(`call:${draft.dedupeKey}:${params.detectionDelaySec}:${params.executionLatencySec}`);
  if (params.failureRate > 0 && rng.next() < params.failureRate) {
    events.push(lifecycleEvent(attemptTs, "published", "failed", "paper_failed", { reason: "simulated_transaction_failure", feeUsdMicro: txFeeMicro.toString() }));
    return {
      status: "failed",
      outcome: emptyOutcome(
        "failed",
        ["Paper entry failed: simulated Solana transaction failure. Network + priority fees were still consumed."],
        { attemptTs, reason: "simulated_transaction_failure" },
        -txFeeMicro,
        { feesMicro: txFeeMicro.toString(), entryReferencePriceUsd: entryRefUsd.toPrecision(12), benchmarkBuyHoldPnlPct: benchmark },
      ),
      events,
    };
  }

  // 6. Fill
  const slipRate = params.slippageBps / 10_000;
  const dexFeeRate = params.dexFeeBps / 10_000;
  const fillMultiplier = 1 + impact + slipRate + dexFeeRate;
  const fillPrice = divRound(entryRef.price * BigInt(Math.round(fillMultiplier * 1_000_000)), 1_000_000n);
  const qtyRaw = usdMicroToTokenRaw(orderMicro, fillPrice, token.decimals);
  const entryCostMicro = orderMicro + txFeeMicro;
  const fillStatus: CallStatus = partiallyFilled ? "partially_filled" : "filled";
  events.push(
    lifecycleEvent(attemptTs, "published", fillStatus, partiallyFilled ? "paper_partial_fill" : "paper_fill", {
      requestedUsd: (Number(requestedMicro) / 1e6).toFixed(2),
      filledUsd: (Number(orderMicro) / 1e6).toFixed(2),
      referencePriceUsd: entryRefUsd.toPrecision(12),
      fillPriceUsd: (Number(fillPrice) / 1e12).toPrecision(12),
      priceImpactPct: impact * 100,
      slippageBps: params.slippageBps,
      dexFeeBps: params.dexFeeBps,
      feesUsd: (Number(txFeeMicro) / 1e6).toFixed(2),
      qtyRaw: qtyRaw.toString(),
    }),
  );
  events.push(lifecycleEvent(attemptTs, fillStatus, "active", "monitoring", { note: "Paper position open; monitoring stop-loss, take-profit, time stop and horizon." }));

  const fillPriceUsd = Number(fillPrice) / 1e12;
  const stopPrice = params.stopLossPct !== null ? fillPriceUsd * (1 - params.stopLossPct / 100) : null;
  const takeProfitPrice = params.takeProfitPct !== null ? fillPriceUsd * (1 + params.takeProfitPct / 100) : null;
  const timeStopTs = params.maxHoldingHours !== null ? attemptTs + Math.round(params.maxHoldingHours * HOUR) : null;

  interface ExitSim {
    ts: number;
    exitRefPrice: number;
    exitRefPriceE12: bigint;
    liquidityUsd: number;
    reason: string;
    extraSlippageBps: number;
  }
  const exitWith = (exit: ExitSim): CallEvaluation => {
    const notional = Number(tokenRawToUsdMicro(qtyRaw, exit.exitRefPriceE12, token.decimals));
    const sellImpact = clamp(notional / 1e6 / Math.max(1, exit.liquidityUsd / 2), 0.001, 0.5);
    const sellSlip = (params.slippageBps + exit.extraSlippageBps) / 10_000;
    const effMult = Math.max(1 - sellImpact - sellSlip - dexFeeRate, 0.01);
    const gross = divRound(tokenRawToUsdMicro(qtyRaw, exit.exitRefPriceE12, token.decimals) * BigInt(Math.round(effMult * 1_000_000)), 1_000_000n);
    const netProceeds = gross - txFeeMicro;
    const pnl = netProceeds - entryCostMicro;
    const totalFees = txFeeMicro * 2n;
    const exitPrice = (exit.exitRefPrice * effMult);
    events.push(
      lifecycleEvent(exit.ts, "active", "closed", "closed", {
        exitReason: exit.reason,
        exitReferencePriceUsd: exit.exitRefPrice.toPrecision(12),
        effectiveExitPriceUsd: exitPrice.toPrecision(12),
        proceedsUsd: (Number(netProceeds) / 1e6).toFixed(2),
        realizedPnlUsd: (Number(pnl) / 1e6).toFixed(2),
        holdSeconds: exit.ts - attemptTs,
      }),
    );
    const holdingSeconds = exit.ts - attemptTs;
    return {
      status: "closed",
      events,
      outcome: {
        callId: "",
        finalStatus: "closed",
        entryReferencePriceUsd: entryRefUsd.toPrecision(12),
        simulatedFillPriceUsd: fillPriceUsd.toPrecision(12),
        exitPriceUsd: exitPrice.toPrecision(12),
        simulatedPnlMicro: pnl.toString(),
        simulatedRoiPct: (Number(pnl) / Number(entryCostMicro)) * 100,
        feesMicro: totalFees.toString(),
        qtyRaw: qtyRaw.toString(),
        filledUsdMicro: orderMicro.toString(),
        holdingSeconds,
        exitReason: exit.reason,
        evaluatedAt: now,
        benchmarkBuyHoldPnlPct: buyHoldBenchmark(firstObs, exit.ts),
        notes: [
          `Paper entry at $${fillPriceUsd.toPrecision(6)} (reference $${entryRefUsd.toPrecision(6)}, impact ${(impact * 100).toFixed(2)}%, slippage ${params.slippageBps} bps, DEX fee ${params.dexFeeBps} bps).`,
          `Exit on ${exit.reason} at $${exitPrice.toPrecision(6)} effective after ${sellSlip * 10_000 + 100} bps total exit slippage and modeled impact (${(sellImpact * 100).toFixed(2)}%).`,
          `Net paper PnL includes $${(Number(totalFees) / 1e6).toFixed(2)} in Solana fees and DEX fees embedded in fill prices.`,
        ],
        detail: {
          callType: draft.callType,
          attemptTs,
          exitTs: exit.ts,
          stopPriceUsd: stopPrice,
          takeProfitPriceUsd: takeProfitPrice,
          entryImpactPct: impact * 100,
          exitImpactPct: sellImpact * 100,
          profileId: draft.profileId,
          delayedObservation: exit.ts - attemptTs,
        },
      },
    };
  };

  // 7. Monitor price path from attemptTs to min(now, horizonEnd)
  const monitorEnd = Math.min(now, horizonEnd);
  const span = Math.max(0, horizonEnd - attemptTs);
  const step = Math.max(300, Math.ceil(span / 96));
  const checkpoints: number[] = [];
  for (let t = attemptTs + step; t < monitorEnd; t += step) checkpoints.push(t);
  checkpoints.push(monitorEnd);
  let lastRef: { price: bigint; liquidityUsd: number; ts: number } | null = null;
  for (const t of checkpoints) {
    const ref = priceAtE12(token.mint, t);
    if (!ref || ref.liquidityUsd < 1000) {
      // Exit not viable: pool has no executable liquidity. Mark unexitable at zero realizable value.
      const pnl = -entryCostMicro;
      const refPrice = ref ? Number(ref.price) / 1e12 : null;
      events.push(
        lifecycleEvent(t, "active", "closed", "exit_failed", {
          reason: "unexitable_no_liquidity",
          liquidityUsd: ref?.liquidityUsd ?? null,
          note: "Exit order could not be filled: pool liquidity collapsed or price is unavailable. Position carried at zero realizable value.",
        }),
      );
      events.push(
        lifecycleEvent(t, "active", "closed", "closed", {
          exitReason: "unexitable_no_liquidity",
          realizedPnlUsd: (Number(pnl) / 1e6).toFixed(2),
        }),
      );
      return {
        status: "closed",
        events,
        outcome: {
          callId: "",
          finalStatus: "closed",
          entryReferencePriceUsd: entryRefUsd.toPrecision(12),
          simulatedFillPriceUsd: fillPriceUsd.toPrecision(12),
          exitPriceUsd: null,
          simulatedPnlMicro: pnl.toString(),
          simulatedRoiPct: (Number(pnl) / Number(entryCostMicro)) * 100,
          feesMicro: txFeeMicro.toString(),
          qtyRaw: qtyRaw.toString(),
          filledUsdMicro: orderMicro.toString(),
          holdingSeconds: t - attemptTs,
          exitReason: "unexitable_no_liquidity",
          evaluatedAt: now,
          benchmarkBuyHoldPnlPct: refPrice !== null ? buyHoldBenchmark(firstObs, t) : null,
          notes: [
            "Paper position could not be exited: pool liquidity collapsed below executable levels or the price feed disappeared.",
            "The position is marked at zero realizable value (full loss of entry cost) rather than at the last quoted price.",
            refPrice !== null ? `Last observed reference price $${refPrice.toPrecision(6)} was not treated as an executable exit.` : "No price was available at the exit attempt.",
          ],
          detail: { callType: draft.callType, attemptTs, exitTs: t, unexitable: true, profileId: draft.profileId, liquidityUsdAtExit: ref?.liquidityUsd ?? null },
        },
      };
    }
    lastRef = { ...ref, ts: t };
    const p = Number(ref.price) / 1e12;
    const isHorizon = t >= horizonEnd;
    if (stopPrice !== null && p <= stopPrice) {
      return exitWith({ ts: t, exitRefPrice: p, exitRefPriceE12: ref.price, liquidityUsd: ref.liquidityUsd, reason: "stop_loss", extraSlippageBps: 150 });
    }
    if (takeProfitPrice !== null && p >= takeProfitPrice) {
      return exitWith({ ts: t, exitRefPrice: p, exitRefPriceE12: ref.price, liquidityUsd: ref.liquidityUsd, reason: "take_profit", extraSlippageBps: 0 });
    }
    if (timeStopTs !== null && t >= timeStopTs) {
      return exitWith({ ts: t, exitRefPrice: p, exitRefPriceE12: ref.price, liquidityUsd: ref.liquidityUsd, reason: "time_stop", extraSlippageBps: 0 });
    }
    if (isHorizon) {
      return exitWith({ ts: t, exitRefPrice: p, exitRefPriceE12: ref.price, liquidityUsd: ref.liquidityUsd, reason: "horizon", extraSlippageBps: 0 });
    }
  }

  // 8. Still open at "now": marked to market, not counted as a win
  const mark = priceAtE12(token.mint, now) ?? lastRef;
  const marketValue = mark && mark.liquidityUsd >= 1000 ? tokenRawToUsdMicro(qtyRaw, mark.price, token.decimals) : 0n;
  const unrealized = marketValue - entryCostMicro;
  const markPrice = mark && mark.liquidityUsd >= 1000 ? Number(mark.price) / 1e12 : null;
  events.push(
    lifecycleEvent(now, "active", "active", "mark",
      markPrice !== null
        ? { markPriceUsd: markPrice.toPrecision(12), unrealizedPnlUsd: (Number(unrealized) / 1e6).toFixed(2), note: "Open paper position marked to the latest executable price; not counted as a win." }
        : { note: "Open paper position has no executable price at evaluation time; carried at zero realizable value." },
    ),
  );
  return {
    status: "active",
    events,
    outcome: {
      callId: "",
      finalStatus: "active",
      entryReferencePriceUsd: entryRefUsd.toPrecision(12),
      simulatedFillPriceUsd: fillPriceUsd.toPrecision(12),
      exitPriceUsd: markPrice !== null ? markPrice.toPrecision(12) : null,
      simulatedPnlMicro: unrealized.toString(),
      simulatedRoiPct: (Number(unrealized) / Number(entryCostMicro)) * 100,
      feesMicro: txFeeMicro.toString(),
      qtyRaw: qtyRaw.toString(),
      filledUsdMicro: orderMicro.toString(),
      holdingSeconds: now - attemptTs,
      exitReason: null,
      evaluatedAt: now,
      benchmarkBuyHoldPnlPct: benchmark,
      notes: [
        "Paper position is still open at the evaluation time; unrealized mark-to-market is reported separately from realized paper PnL and is not counted as a win.",
        markPrice !== null
          ? `Mark price $${markPrice.toPrecision(6)}; entry cost $${(Number(entryCostMicro) / 1e6).toFixed(2)} including fees.`
          : "No executable mark price is available; the open position is carried at zero realizable value.",
      ],
      detail: {
        callType: draft.callType,
        attemptTs,
        horizonEnd,
        stopPriceUsd: stopPrice,
        takeProfitPriceUsd: takeProfitPrice,
        profileId: draft.profileId,
        partiallyFilled,
      },
    },
  };
}

export function callTypeLabel(type: CallType): string {
  return CALL_TYPE_LABELS[type];
}

export { HOUR, DAY, iso as formatCallTime };
