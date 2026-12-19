import { env } from "node:process";
import type { ProviderSet } from "./types";
import { createSyntheticProviderSet } from "./synthetic/provider";

export type DataSourceMode = "synthetic" | "live";

export interface DataSourceStatus {
  mode: DataSourceMode;
  requestedMode: DataSourceMode;
  liveAvailable: boolean;
  liveReason: string | null;
  label: string;
  disclaimer: string;
}

export function requestedMode(): DataSourceMode {
  return env.DATA_SOURCE?.trim().toLowerCase() === "live" ? "live" : "synthetic";
}

export function liveAvailability(): { available: boolean; reason: string | null } {
  const helius = env.HELIUS_API_KEY?.trim();
  const birdeye = env.BIRDEYE_API_KEY?.trim();
  if (!helius && !birdeye) return { available: false, reason: "HELIUS_API_KEY and BIRDEYE_API_KEY are not configured." };
  if (!helius) return { available: false, reason: "HELIUS_API_KEY is not configured (transaction history unavailable)." };
  if (!birdeye) return { available: false, reason: "BIRDEYE_API_KEY is not configured (historical prices unavailable)." };
  return { available: true, reason: null };
}

export function getDataSourceStatus(): DataSourceStatus {
  const requested = requestedMode();
  const live = liveAvailability();
  const mode: DataSourceMode = requested === "live" && live.available ? "live" : "synthetic";
  if (mode === "live") {
    return {
      mode,
      requestedMode: requested,
      liveAvailable: true,
      liveReason: null,
      label: "Live providers (Helius + Birdeye)",
      disclaimer:
        "Live mode: on-chain data and prices come from third-party providers and may be delayed, incomplete, or misclassified. Cost basis of transfer-in inventory is unknown unless the sender is tracked.",
    };
  }
  return {
    mode: "synthetic",
    requestedMode: requested,
    liveAvailable: live.available,
    liveReason: live.reason,
    label: "Synthetic dataset (clearly labelled fixture — not live market data)",
    disclaimer:
      "Synthetic dataset: all wallets, tokens, transactions and prices in this environment are deterministic fixtures generated for demonstration and testing. They are not live on-chain or market data.",
  };
}

/**
 * Resolve the provider set for the current environment. If live mode was requested but keys are
 * missing, the app falls back to the synthetic dataset AND says so explicitly in every payload.
 */
export async function getProviderSet(): Promise<ProviderSet> {
  const status = getDataSourceStatus();
  if (status.mode === "live") {
    const { createLiveProviderSet } = await import("./live");
    return createLiveProviderSet({
      heliusApiKey: env.HELIUS_API_KEY!.trim(),
      birdeyeApiKey: env.BIRDEYE_API_KEY!.trim(),
    });
  }
  return createSyntheticProviderSet();
}

/** True when a wallet address can be resolved by the active provider set without network calls. */
export function isSyntheticMode(): boolean {
  return getDataSourceStatus().mode === "synthetic";
}
