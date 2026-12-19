import { z } from "zod";
import { isValidSolanaAddress } from "@/lib/solana/address";
import { ApiError } from "./guard";

export const solanaAddressSchema = z
  .string()
  .trim()
  .min(32, "Address is too short to be a Solana public key.")
  .max(44, "Address is too long to be a Solana public key.")
  .refine((v) => isValidSolanaAddress(v), "Invalid Solana public key (base58, 32 bytes).");

export const paginationSchema = {
  limit: z.coerce.number().int().min(1).max(200).optional(),
  cursor: z.string().min(1).max(500).optional(),
};

export const intString = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
export const boolString = z
  .union([z.boolean(), z.enum(["1", "0", "true", "false", "yes", "no"])])
  .transform((v) => v === true || v === "1" || v === "true" || v === "yes");

export const commaList = z
  .string()
  .transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean));

export function requireAddressParam(address: string, label = "address"): string {
  const trimmed = decodeURIComponent(address ?? "").trim();
  if (!isValidSolanaAddress(trimmed)) {
    throw new ApiError(400, "invalid_address", `The '${label}' path parameter must be a valid Solana public key.`);
  }
  return trimmed;
}

export const DATA_SOURCES = ["synthetic", "live"] as const;
export const PERIODS = ["24h", "7d", "30d", "90d", "all"] as const;
