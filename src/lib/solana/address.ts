import { base58Decode } from "./base58";

/**
 * Known native / SPL programs and system accounts. A scan for one of these is resolved to
 * "non-wallet entity" instead of being treated as a human wallet. This list is deliberately
 * conservative: only long-lived, well-known mainnet-beta program IDs.
 */
export const KNOWN_NON_WALLET_ENTITIES: Record<string, { name: string; kind: string }> = {
  "11111111111111111111111111111111": { name: "System Program", kind: "program" },
  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: { name: "SPL Token Program", kind: "program" },
  TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: { name: "SPL Token-2022 Program", kind: "program" },
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: { name: "Associated Token Account Program", kind: "program" },
  ComputeBudget111111111111111111111111111111: { name: "Compute Budget Program", kind: "program" },
  SysvarRent111111111111111111111111111111111: { name: "Sysvar: Rent", kind: "sysvar" },
  BPFLoaderUpgradeab1e11111111111111111111111: { name: "BPF Upgradeable Loader", kind: "program" },
  metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s: { name: "Metaplex Token Metadata", kind: "program" },
  JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: { name: "Jupiter Aggregator v6", kind: "program" },
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": { name: "Raydium AMM v4", kind: "program" },
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P": { name: "pump.fun Program", kind: "program" },
};

export type AddressValidation =
  | { valid: true; address: string; bytes: Uint8Array }
  | { valid: false; address: string; reason: string };

const MAX_ADDRESS_LENGTH = 44;

/** Validate a Solana public key: base58 alphabet, decodes to exactly 32 bytes. */
export function validateSolanaAddress(input: string): AddressValidation {
  const address = typeof input === "string" ? input.trim() : "";
  if (address.length === 0) {
    return { valid: false, address, reason: "Address is empty." };
  }
  if (address.length < 32 || address.length > MAX_ADDRESS_LENGTH) {
    return {
      valid: false,
      address,
      reason: `A Solana address must be 32–44 base58 characters (got ${address.length}).`,
    };
  }
  let bytes: Uint8Array;
  try {
    bytes = base58Decode(address);
  } catch (error) {
    return {
      valid: false,
      address,
      reason: error instanceof Error ? error.message : "Invalid base58 encoding.",
    };
  }
  if (bytes.length !== 32) {
    return {
      valid: false,
      address,
      reason: `Decoded key is ${bytes.length} bytes; a Solana public key must be exactly 32 bytes.`,
    };
  }
  return { valid: true, address, bytes };
}

export function isValidSolanaAddress(input: string): boolean {
  return validateSolanaAddress(input).valid;
}

/** Returns a known program/sysvar description when the address is not a regular wallet. */
export function resolveNonWalletEntity(address: string): { name: string; kind: string } | null {
  return KNOWN_NON_WALLET_ENTITIES[address] ?? null;
}

/** True when the address is a valid public key and not a known program/sysvar. */
export function isScannableWalletAddress(input: string): boolean {
  return isValidSolanaAddress(input) && resolveNonWalletEntity(input.trim()) === null;
}
