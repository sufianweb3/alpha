/**
 * Fixed-point decimal helpers. All monetary accounting uses bigint:
 *   - USD amounts: 6 decimal places ("micro-USD")
 *   - token prices: 12 decimal places ("price E12") so sub-cent meme prices stay precise
 *   - SOL prices: 6 decimal places (micro-USD per SOL)
 * Token quantities stay bigint raw units alongside their decimals.
 *
 * No floating point is used for accounting, PnL, or fees.
 */
export const USD_DECIMALS = 6;
export const PRICE_DECIMALS = 12;
export const USD_SCALE = 10n ** BigInt(USD_DECIMALS);
export const PRICE_SCALE = 10n ** BigInt(PRICE_DECIMALS);
export const LAMPORTS_PER_SOL = 1_000_000_000n;

export type MicroUsd = bigint;
export type PriceE12 = bigint;

function pow10(n: number): bigint {
  if (n < 0) throw new RangeError("pow10 requires a non-negative exponent");
  return 10n ** BigInt(n);
}

/** Round-half-away-from-zero division for bigint numerators/denominators. */
export function divRound(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new RangeError("Division by zero");
  const negative = numerator < 0n !== denominator < 0n;
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  const q = n / d;
  const r = n % d;
  const rounded = r * 2n >= d ? q + 1n : q;
  return negative ? -rounded : rounded;
}

/** Parse a decimal or scientific-notation string/number into a scaled bigint. */
export function parseScaled(value: string | number, scale: number): bigint {
  let s = typeof value === "number" ? value.toString() : value.trim();
  if (s.length === 0) throw new TypeError("Cannot parse empty decimal string");
  let sign = 1n;
  if (s[0] === "-") {
    sign = -1n;
    s = s.slice(1);
  } else if (s[0] === "+") {
    s = s.slice(1);
  }
  let exponent = 0;
  const eIdx = s.search(/[eE]/);
  if (eIdx >= 0) {
    exponent = Number.parseInt(s.slice(eIdx + 1), 10);
    if (!Number.isFinite(exponent)) throw new TypeError(`Invalid exponent in "${value}"`);
    s = s.slice(0, eIdx);
  }
  const dot = s.indexOf(".");
  let intPart = s;
  let fracPart = "";
  if (dot >= 0) {
    intPart = s.slice(0, dot);
    fracPart = s.slice(dot + 1);
  }
  if (intPart === "" && fracPart === "") throw new TypeError(`Invalid decimal "${value}"`);
  const digitsStr = (intPart === "" ? "0" : intPart) + fracPart;
  if (!/^\d+$/.test(digitsStr)) throw new TypeError(`Invalid decimal "${value}"`);
  const digits = BigInt(digitsStr);
  const power = exponent - fracPart.length + scale;
  const abs = power >= 0 ? digits * pow10(power) : divRound(digits, pow10(-power));
  return sign * abs;
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Format a scaled bigint as a decimal string. `dp` controls maximum fraction digits. */
export function formatScaled(
  value: bigint,
  scale: number,
  options: { dp?: number; trim?: boolean; grouping?: boolean } = {},
): string {
  const { dp = scale, trim = false, grouping = false } = options;
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const base = pow10(scale);
  let whole = abs / base;
  const frac = abs % base;
  let fracStr = frac.toString().padStart(scale, "0").slice(0, Math.min(dp, scale));
  if (trim) fracStr = fracStr.replace(/0+$/, "");
  const wholeStr = grouping ? groupThousands(whole.toString()) : whole.toString();
  const out = fracStr.length > 0 ? `${wholeStr}.${fracStr}` : wholeStr;
  return negative && (whole > 0n || frac > 0n) ? `-${out}` : out;
}

// ---------------------------------------------------------------------------
// USD (6 dp)
// ---------------------------------------------------------------------------
export function usdToMicro(value: string | number): MicroUsd {
  return parseScaled(value, USD_DECIMALS);
}

export function microToUsdString(micro: MicroUsd, dp = 2, grouping = false): string {
  return formatScaled(micro, USD_DECIMALS, { dp, grouping });
}

export function microToUsdNumber(micro: MicroUsd): number {
  return Number(microToUsdString(micro, USD_DECIMALS));
}

/** "$1,234.56" style formatting. Negative values render as "-$1,234.56". */
export function formatUsd(micro: MicroUsd, options: { dp?: number; sign?: boolean } = {}): string {
  const { dp = 2, sign = false } = options;
  const negative = micro < 0n;
  const abs = negative ? -micro : micro;
  const body = `$${formatScaled(abs, USD_DECIMALS, { dp, grouping: true })}`;
  if (negative) return `-${body}`;
  return sign ? `+${body}` : body;
}

/** Compact USD for chart axes and dense cells. */
export function formatUsdCompact(micro: MicroUsd): string {
  const value = microToUsdNumber(micro);
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  if (abs >= 1) return `${sign}$${abs.toFixed(2)}`;
  if (abs === 0) return "$0";
  return `${sign}$${abs.toFixed(4)}`;
}

// ---------------------------------------------------------------------------
// Prices (12 dp)
// ---------------------------------------------------------------------------
export function priceToE12(value: string | number): PriceE12 {
  return parseScaled(value, PRICE_DECIMALS);
}

export function priceE12ToString(price: PriceE12, dp = PRICE_DECIMALS): string {
  return formatScaled(price, PRICE_DECIMALS, { dp });
}

export function priceE12ToNumber(price: PriceE12): number {
  return Number(priceE12ToString(price));
}

/** Human-friendly token price for UI (adapts precision to magnitude). */
export function formatPrice(price: PriceE12 | null | undefined): string {
  if (price === null || price === undefined) return "N/A";
  const value = priceE12ToNumber(price);
  if (value === 0) return "$0";
  if (value >= 1) return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (value >= 0.001) return `$${value.toFixed(4)}`;
  if (value >= 0.000001) return `$${value.toFixed(8)}`;
  return `$${value.toExponential(3)}`;
}

export function formatPriceString(value: string | null | undefined): string {
  if (value === null || value === undefined) return "N/A";
  try {
    return formatPrice(priceToE12(value));
  } catch {
    return "N/A";
  }
}

// ---------------------------------------------------------------------------
// Token <-> USD conversions
// ---------------------------------------------------------------------------
/** USD micro value of `raw` token units (bigint) at `priceE12` per whole token. */
export function tokenRawToUsdMicro(raw: bigint, priceE12: PriceE12, decimals: number): MicroUsd {
  return divRound(raw * priceE12, pow10(decimals + USD_DECIMALS));
}

/** Token raw units purchasable with `micro` USD at `priceE12`. */
export function usdMicroToTokenRaw(micro: MicroUsd, priceE12: PriceE12, decimals: number): bigint {
  if (priceE12 <= 0n) throw new RangeError("Cannot convert USD to tokens with a non-positive price");
  return divRound(micro * pow10(decimals + USD_DECIMALS), priceE12);
}

/** Executed price (E12) implied by SOL value and token quantity: unit price = value / qty. */
export function impliedPriceE12(
  usdMicro: MicroUsd,
  tokenRaw: bigint,
  decimals: number,
): PriceE12 {
  if (tokenRaw <= 0n) throw new RangeError("Token quantity must be positive");
  return divRound(usdMicro * pow10(decimals + PRICE_DECIMALS), tokenRaw * USD_SCALE);
}

// ---------------------------------------------------------------------------
// SOL
// ---------------------------------------------------------------------------
export function lamportsToMicroUsd(lamports: bigint, solPriceMicroUsd: MicroUsd): MicroUsd {
  return divRound(lamports * solPriceMicroUsd, LAMPORTS_PER_SOL);
}

export function microUsdToLamports(micro: MicroUsd, solPriceMicroUsd: MicroUsd): bigint {
  if (solPriceMicroUsd <= 0n) return 0n;
  return divRound(micro * LAMPORTS_PER_SOL, solPriceMicroUsd);
}

// ---------------------------------------------------------------------------
// Token quantities
// ---------------------------------------------------------------------------
export function tokenRawToUiString(raw: bigint, decimals: number): string {
  return formatScaled(raw, decimals, { trim: true });
}

export function tokenRawToNumber(raw: bigint, decimals: number): number {
  return Number(tokenRawToUiString(raw, decimals));
}

export function uiToTokenRaw(ui: string | number, decimals: number): bigint {
  return parseScaled(ui, decimals);
}

export function bpsToRatioMicro(bps: number): bigint {
  // basis points expressed in micro-ratio (1 = 1_000_000)
  return BigInt(Math.round(bps * 100));
}

export function applyBps(micro: MicroUsd, bps: number): MicroUsd {
  return divRound(micro * BigInt(Math.round(bps)), 10_000n);
}

export function parseBigIntString(value: string | null | undefined): bigint {
  if (value === null || value === undefined) return 0n;
  const s = value.trim();
  if (!/^-?\d+$/.test(s)) return 0n;
  return BigInt(s);
}
