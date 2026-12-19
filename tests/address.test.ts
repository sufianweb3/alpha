import { describe, expect, it } from "vitest";
import { Base58Error, base58Decode, base58Encode } from "@/lib/solana/base58";
import {
  KNOWN_NON_WALLET_ENTITIES,
  isScannableWalletAddress,
  isValidSolanaAddress,
  resolveNonWalletEntity,
  validateSolanaAddress,
} from "@/lib/solana/address";
import { resetSignatures, syntheticAddress } from "./helpers";

describe("base58 codec", () => {
  it("encodes the 32-byte zero key as 32 ones (System Program)", () => {
    const encoded = base58Encode(new Uint8Array(32));
    expect(encoded).toBe("1".repeat(32));
    expect(base58Decode(encoded)).toEqual(new Uint8Array(32));
  });

  it("matches a known vector", () => {
    const bytes = new TextEncoder().encode("hello world");
    expect(base58Encode(bytes)).toBe("StV1DL6CwTryKyV");
    expect(new TextDecoder().decode(base58Decode("StV1DL6CwTryKyV"))).toBe("hello world");
  });

  it("round-trips arbitrary byte arrays including leading zeros", () => {
    const vectors = [
      new Uint8Array([0, 0, 1, 2, 3, 255]),
      Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) % 256),
      Uint8Array.from({ length: 64 }, (_, i) => (i * 91 + 7) % 256),
    ];
    for (const v of vectors) {
      expect(base58Decode(base58Encode(v))).toEqual(v);
    }
  });

  it("rejects non-alphabet characters (0, O, I, l, punctuation)", () => {
    for (const bad of ["0OIl", "abc def", "abc+def", "café"]) {
      expect(() => base58Decode(bad)).toThrow(Base58Error);
    }
  });

  it("handles empty inputs", () => {
    expect(base58Encode(new Uint8Array(0))).toBe("");
    expect(base58Decode("")).toEqual(new Uint8Array(0));
  });
});

describe("Solana address validation", () => {
  it("accepts valid 32-byte public keys", () => {
    const systemProgram = "1".repeat(32);
    expect(isValidSolanaAddress(systemProgram)).toBe(true);
    for (const name of ["orion", "vega", "north", "conduit"]) {
      const addr = syntheticAddress("wallet", name);
      const res = validateSolanaAddress(addr);
      expect(res.valid).toBe(true);
      if (res.valid) expect(res.bytes).toHaveLength(32);
    }
  });

  it("trims surrounding whitespace before validating", () => {
    const addr = syntheticAddress("wallet", "orion");
    const res = validateSolanaAddress(`  ${addr}\n`);
    expect(res.valid).toBe(true);
    if (res.valid) expect(res.address).toBe(addr);
  });

  it("rejects empty, too-short and too-long strings", () => {
    expect(validateSolanaAddress("")).toMatchObject({ valid: false, reason: expect.stringMatching(/empty/i) });
    expect(validateSolanaAddress("   ")).toMatchObject({ valid: false });
    expect(isValidSolanaAddress("abc")).toBe(false);
    expect(isValidSolanaAddress("1".repeat(45))).toBe(false);
    expect(isValidSolanaAddress("z".repeat(45))).toBe(false);
  });

  it("rejects invalid base58 characters", () => {
    const res = validateSolanaAddress("0OIl" + "1".repeat(40));
    expect(res.valid).toBe(false);
    if (!res.valid) expect(res.reason.toLowerCase()).toContain("base58");
  });

  it("rejects base58 strings that decode to fewer than 32 bytes", () => {
    // 31 increasing non-zero bytes encode to a >= 32 char string that decodes to 31 bytes.
    const payload = Uint8Array.from({ length: 31 }, (_, i) => i + 1);
    const encoded = base58Encode(payload);
    expect(encoded.length).toBeGreaterThanOrEqual(32);
    const res = validateSolanaAddress(encoded);
    expect(res.valid).toBe(false);
    if (!res.valid) expect(res.reason).toContain("31 bytes");
  });

  it("every known non-wallet entity key is itself a valid public key", () => {
    for (const key of Object.keys(KNOWN_NON_WALLET_ENTITIES)) {
      expect(isValidSolanaAddress(key)).toBe(true);
    }
  });

  it("resolves known programs/sysvars as non-wallet entities", () => {
    const system = resolveNonWalletEntity("1".repeat(32));
    expect(system).toMatchObject({ name: "System Program", kind: "program" });
    expect(isScannableWalletAddress("1".repeat(32))).toBe(false);
    expect(resolveNonWalletEntity(syntheticAddress("wallet", "orion"))).toBeNull();
    expect(isScannableWalletAddress(syntheticAddress("wallet", "orion"))).toBe(true);
    // invalid addresses are never scannable wallets
    expect(isScannableWalletAddress("not-an-address")).toBe(false);
    resetSignatures();
  });
});
