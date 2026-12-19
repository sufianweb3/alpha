import { describe, expect, it } from "vitest";
import {
  divRound,
  formatPrice,
  formatPriceString,
  formatScaled,
  formatUsd,
  formatUsdCompact,
  impliedPriceE12,
  lamportsToMicroUsd,
  microToUsdNumber,
  microToUsdString,
  microUsdToLamports,
  parseScaled,
  priceE12ToNumber,
  priceToE12,
  tokenRawToUsdMicro,
  usdMicroToTokenRaw,
  usdToMicro,
} from "@/lib/math/decimal";

describe("divRound", () => {
  it("rounds half away from zero for all sign combinations", () => {
    expect(divRound(5n, 2n)).toBe(3n);
    expect(divRound(-5n, 2n)).toBe(-3n);
    expect(divRound(5n, -2n)).toBe(-3n);
    expect(divRound(-5n, -2n)).toBe(3n);
    expect(divRound(4n, 2n)).toBe(2n);
    expect(divRound(1n, 3n)).toBe(0n);
    expect(divRound(-1n, 3n)).toBe(0n);
    expect(divRound(2n, 3n)).toBe(1n);
    expect(divRound(0n, 7n)).toBe(0n);
  });

  it("throws on division by zero", () => {
    expect(() => divRound(1n, 0n)).toThrow();
  });
});

describe("parseScaled", () => {
  it("parses integers, decimals, signs, leading dots and scientific notation", () => {
    expect(parseScaled("1.5", 6)).toBe(1_500_000n);
    expect(parseScaled("0.000001", 6)).toBe(1n);
    expect(parseScaled("-2.5", 6)).toBe(-2_500_000n);
    expect(parseScaled("+2.5", 6)).toBe(2_500_000n);
    expect(parseScaled(".5", 6)).toBe(500_000n);
    expect(parseScaled("1e-3", 6)).toBe(1_000n);
    expect(parseScaled("2.5E+2", 6)).toBe(250_000_000n);
    expect(parseScaled("0", 6)).toBe(0n);
    expect(parseScaled("1700000000", 0)).toBe(1_700_000_000n);
  });

  it("rounds extra fractional digits half-up", () => {
    expect(parseScaled("0.0000005", 6)).toBe(1n);
    expect(parseScaled("0.0000004", 6)).toBe(0n);
    expect(parseScaled("1.2345675", 6)).toBe(1_234_568n);
  });

  it("rejects malformed decimals", () => {
    for (const bad of ["", "   ", "abc", "1.2.3", "--1", "1e", "1e999999999999999999999999"]) {
      expect(() => parseScaled(bad, 6)).toThrow();
    }
  });
});

describe("USD formatting and parsing (6 dp)", () => {
  it("converts and formats USD amounts without float drift", () => {
    expect(usdToMicro("12.345678")).toBe(12_345_678n);
    expect(usdToMicro("0.1")).toBe(100_000n);
    expect(usdToMicro("0.2")).toBe(200_000n);
    expect(usdToMicro("0.1") + usdToMicro("0.2")).toBe(usdToMicro("0.3"));
    expect(microToUsdString(1_234_560_000n, 2, true)).toBe("1,234.56");
    expect(microToUsdString(-1_500_000n, 2, true)).toBe("-1.50");
    expect(microToUsdNumber(1_234_560_000n)).toBe(1234.56);
  });

  it("formatUsd handles negatives, sign option and rounding", () => {
    expect(formatUsd(1_234_560_000n)).toBe("$1,234.56");
    expect(formatUsd(-1_500_000n)).toBe("-$1.50");
    expect(formatUsd(1_500_000n, { sign: true })).toBe("+$1.50");
    expect(formatUsd(0n)).toBe("$0.00");
    expect(formatUsd(1_005_000n)).toBe("$1.00"); // 1.005 -> bigint is 1_005_000 exactly; dp=2 truncates display
  });

  it("formatUsdCompact scales K/M/B and keeps tiny amounts visible", () => {
    expect(formatUsdCompact(0n)).toBe("$0");
    expect(formatUsdCompact(500_000n)).toBe("$0.5000");
    expect(formatUsdCompact(2_500_000n)).toBe("$2.50");
    expect(formatUsdCompact(1_500_000_000n)).toBe("$1.5K");
    expect(formatUsdCompact(2_500_000_000_000n)).toBe("$2.50M");
    expect(formatUsdCompact(-3_000_000_000_000n)).toBe("-$3.00M");
    expect(formatUsdCompact(2_000_000_000_000_000n)).toBe("$2.00B");
  });

  it("formatScaled trims and avoids negative zero", () => {
    expect(formatScaled(1_500_000n, 6, { trim: true })).toBe("1.5");
    expect(formatScaled(0n, 6, { dp: 6, trim: true })).toBe("0");
    expect(formatScaled(0n, 6, { dp: 2 })).toBe("0.00");
  });
});

describe("price precision (12 dp)", () => {
  it("parses and formats prices", () => {
    expect(priceToE12("0.004")).toBe(4_000_000_000n);
    expect(priceE12ToNumber(priceToE12("123.456789012345"))).toBeCloseTo(123.456789012345, 9);
    expect(formatPrice(priceToE12("123.456"))).toBe("$123.46");
    expect(formatPrice(priceToE12("0.004"))).toBe("$0.0040");
    expect(formatPrice(priceToE12("0.00001234"))).toBe("$0.00001234");
    expect(formatPrice(0n)).toBe("$0");
    expect(formatPrice(null)).toBe("N/A");
    expect(formatPriceString("0.004")).toBe("$0.0040");
    expect(formatPriceString(null)).toBe("N/A");
    expect(formatPriceString("not-a-number")).toBe("N/A");
  });

  it("keeps sub-cent precision that floats would lose", () => {
    // 0.1 + 0.2 style issue in token raw units at 12dp
    const p = priceToE12("0.000000000001");
    expect(p).toBe(1n);
    expect(priceToE12("10.000000000001") - priceToE12("10")).toBe(1n);
  });
});

describe("token <-> USD conversions", () => {
  it("prices raw token units at 6 decimals", () => {
    expect(tokenRawToUsdMicro(1_000_000n, priceToE12("2.5"), 6)).toBe(2_500_000n);
    expect(tokenRawToUsdMicro(1n, priceToE12("1"), 6)).toBe(1n); // 1 raw unit (1e-6 token) at $1 = 1 micro-USD
    expect(tokenRawToUsdMicro(1n, priceToE12("0.4"), 6)).toBe(0n); // 0.4 micro-USD rounds to 0
    expect(tokenRawToUsdMicro(10n, priceToE12("0.5"), 6)).toBe(5n); // 10 raw = 0.00001 token * $0.5 = 5 micro
  });

  it("converts USD to raw token quantity", () => {
    expect(usdMicroToTokenRaw(2_500_000n, priceToE12("2.5"), 6)).toBe(1_000_000n);
    expect(usdMicroToTokenRaw(1_000_000n, priceToE12("0.5"), 6)).toBe(2_000_000n);
    expect(() => usdMicroToTokenRaw(1_000_000n, 0n, 6)).toThrow();
  });

  it("respects token decimals other than 6", () => {
    // 9-decimal token: 1 token = 1e9 raw, priced at $3 -> 3e6 micro USD
    expect(tokenRawToUsdMicro(1_000_000_000n, priceToE12("3"), 9)).toBe(3_000_000n);
    expect(usdMicroToTokenRaw(3_000_000n, priceToE12("3"), 9)).toBe(1_000_000_000n);
  });

  it("impliedPriceE12 recovers the unit price", () => {
    expect(impliedPriceE12(2_500_000n, 1_000_000n, 6)).toBe(priceToE12("2.5"));
    expect(impliedPriceE12(100_100_000n, 10_000_000n, 6)).toBe(10_010_000_000_000n); // $10.01 per token (E12)
    expect(() => impliedPriceE12(1n, 0n, 6)).toThrow();
  });
});

describe("SOL lamports conversions", () => {
  it("values SOL fees and transfers using the SOL/USD price", () => {
    expect(lamportsToMicroUsd(1_000_000_000n, 170_000_000n)).toBe(170_000_000n);
    expect(lamportsToMicroUsd(5_000n, 170_000_000n)).toBe(850n); // 0.000005 SOL * $170 = $0.00085 = 850 micro-USD
    expect(lamportsToMicroUsd(300_000n, 170_000_000n)).toBe(51_000n); // $0.051 priority fee
    expect(lamportsToMicroUsd(1_000_000_000n, 170_000_000n)).toBe(170_000_000n);
    expect(microUsdToLamports(170_000_000n, 170_000_000n)).toBe(1_000_000_000n);
    expect(microUsdToLamports(51_000n, 170_000_000n)).toBe(300_000n);
    expect(microUsdToLamports(1_000_000n, 0n)).toBe(0n);
  });
});
