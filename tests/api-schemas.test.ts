import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ZodError, z } from "zod";
import {
  ApiError,
  checkRateLimit,
  clientKeyFromRequest,
  dataSourceMeta,
  fail,
  handleApiError,
  ok,
  parseJsonBody,
  parseQuery,
  resetRateLimits,
} from "@/lib/api/guard";
import {
  DATA_SOURCES,
  PERIODS,
  boolString,
  commaList,
  intString,
  paginationSchema,
  requireAddressParam,
  solanaAddressSchema,
} from "@/lib/api/schemas";
import { syntheticAddress } from "@/lib/providers/synthetic/world";
import { isValidSolanaAddress } from "@/lib/solana/address";

const VALID = syntheticAddress("api-test", "wallet-1");
const VALID_2 = syntheticAddress("api-test", "wallet-2");

describe("shared API validation schemas", () => {
  it("accepts only valid 32-byte base58 Solana addresses and trims whitespace", () => {
    expect(solanaAddressSchema.parse(`  ${VALID}  `)).toBe(VALID);
    expect(isValidSolanaAddress(VALID)).toBe(true);
    for (const bad of ["", "abc", "0".repeat(44), "O".repeat(44), `${VALID}${VALID}`, "not a solana address at all"]) {
      expect(solanaAddressSchema.safeParse(bad).success, bad).toBe(false);
    }
  });

  it("coerces boolean query strings with a strict allow-list", () => {
    for (const truthy of [true, "1", "true", "yes"]) expect(boolString.parse(truthy)).toBe(true);
    for (const falsy of [false, "0", "false", "no"]) expect(boolString.parse(falsy)).toBe(false);
    expect(boolString.safeParse("maybe").success).toBe(false);
    expect(boolString.safeParse("TRUE").success).toBe(false);
  });

  it("parses comma lists, trims entries and removes blanks", () => {
    expect(commaList.parse("a, b ,,c,")).toEqual(["a", "b", "c"]);
    expect(commaList.parse("")).toEqual([]);
  });

  it("bounds integer strings with intString", () => {
    const schema = intString(1, 10);
    expect(schema.parse("5")).toBe(5);
    expect(schema.parse(10)).toBe(10);
    expect(schema.safeParse("0").success).toBe(false);
    expect(schema.safeParse("11").success).toBe(false);
    expect(schema.safeParse("2.5").success).toBe(false);
    expect(schema.safeParse("abc").success).toBe(false);
  });

  it("validates pagination params and shared enums", () => {
    const pagination = z.object(paginationSchema);
    expect(pagination.parse({ limit: "25", cursor: "abc" })).toEqual({ limit: 25, cursor: "abc" });
    expect(pagination.parse({})).toEqual({});
    expect(pagination.safeParse({ limit: "0" }).success).toBe(false);
    expect(pagination.safeParse({ limit: "201" }).success).toBe(false);
    expect(pagination.safeParse({ cursor: "" }).success).toBe(false);
    expect(DATA_SOURCES).toEqual(["synthetic", "live"]);
    expect(PERIODS).toEqual(["24h", "7d", "30d", "90d", "all"]);
  });

  it("validates and URL-decodes path address params with ApiError(400)", () => {
    expect(requireAddressParam(VALID)).toBe(VALID);
    expect(requireAddressParam(encodeURIComponent(VALID))).toBe(VALID);
    expect(requireAddressParam(VALID, "mint")).toBe(VALID);
    let error: unknown;
    try {
      requireAddressParam("not-an-address", "wallet");
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 400, code: "invalid_address" });
    expect((error as Error).message).toMatch(/'wallet'/);
  });
});

describe("request parsing helpers", () => {
  const schema = z.object({ address: solanaAddressSchema, amount: z.number().min(1).max(100) });

  function jsonRequest(url: string, body: string, headers: Record<string, string> = {}): NextRequest {
    return new NextRequest(url, { method: "POST", body, headers: { "content-type": "application/json", ...headers } });
  }

  it("parses and validates JSON bodies", async () => {
    const req = jsonRequest("http://localhost/api/test", JSON.stringify({ address: VALID, amount: 10 }));
    await expect(parseJsonBody(req, schema)).resolves.toEqual({ address: VALID, amount: 10 });
  });

  it("rejects malformed JSON and schema failures with structured ApiError details", async () => {
    await expect(parseJsonBody(jsonRequest("http://localhost/api/test", "{not json"), schema)).rejects.toMatchObject({
      status: 400,
      code: "invalid_json",
    });
    await expect(parseJsonBody(jsonRequest("http://localhost/api/test", JSON.stringify({ address: "bad", amount: 500 })), schema)).rejects.toMatchObject({
      status: 400,
      code: "validation_error",
      details: expect.arrayContaining([
        expect.objectContaining({ path: "address" }),
        expect.objectContaining({ path: "amount" }),
      ]),
    });
  });

  it("parses query strings, coercing numbers and applying defaults", () => {
    const query = z.object({ limit: z.coerce.number().int().min(1).max(100).optional(), wait: boolString.optional() });
    const req = new NextRequest("http://localhost/api/test?limit=30&wait=yes&ignored=x");
    expect(parseQuery(req, query)).toEqual({ limit: 30, wait: true });
  });

  it("rejects invalid query params with validation_error details", () => {
    const query = z.object({ limit: z.coerce.number().int().min(1).max(100) });
    const req = new NextRequest("http://localhost/api/test?limit=500");
    let caught: unknown;
    try {
      parseQuery(req, query);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect(caught).toMatchObject({ status: 400, code: "validation_error" });
    expect((caught as ApiError).details).toEqual([expect.objectContaining({ path: "limit" })]);
  });
});

describe("rate limiting and client identity", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    resetRateLimits();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    resetRateLimits();
  });

  it("enforces per-key sliding-window limits and recovers after the window", () => {
    vi.stubEnv("RATE_LIMIT_API_PER_MIN", "3");
    const first = checkRateLimit("ip1", "api");
    expect(first).toMatchObject({ ok: true, limit: 3, remaining: 2 });
    expect(checkRateLimit("ip1", "api")).toMatchObject({ ok: true, remaining: 1 });
    expect(checkRateLimit("ip1", "api")).toMatchObject({ ok: true, remaining: 0 });
    const blocked = checkRateLimit("ip1", "api");
    expect(blocked).toMatchObject({ ok: false, remaining: 0 });
    expect(blocked.resetAt).toBeGreaterThan(Date.now() - 1000);
    // Other keys and buckets are independent.
    expect(checkRateLimit("ip2", "api").ok).toBe(true);
    expect(checkRateLimit("ip1", "scan").ok).toBe(true);

    // Pretend the window has passed.
    const realNow = Date.now;
    vi.spyOn(Date, "now").mockReturnValue(realNow() + 61_000);
    try {
      expect(checkRateLimit("ip1", "api").ok).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("uses separate limits for scan and simulation buckets and floors writes at 60", () => {
    vi.stubEnv("RATE_LIMIT_SCAN_PER_MIN", "2");
    vi.stubEnv("RATE_LIMIT_API_PER_MIN", "4");
    expect(checkRateLimit("k1", "scan").limit).toBe(2); // consumes request 1 of 2
    expect(checkRateLimit("k1", "scan").ok).toBe(true); // request 2 of 2
    expect(checkRateLimit("k1", "scan").ok).toBe(false); // request 3 is blocked
    expect(checkRateLimit("k1", "simulation").limit).toBe(10); // max(10, floor(4/2))
    expect(checkRateLimit("k1", "write").limit).toBe(60); // max(4, 60)
  });

  it("derives a stable client key from proxy headers", () => {
    const forwarded = new NextRequest("http://localhost/api/x", { headers: { "x-forwarded-for": "203.0.113.5, 10.0.0.1" } });
    expect(clientKeyFromRequest(forwarded)).toBe("203.0.113.5");
    const real = new NextRequest("http://localhost/api/x", { headers: { "x-real-ip": "198.51.100.9" } });
    expect(clientKeyFromRequest(real)).toBe("198.51.100.9");
    const local = new NextRequest("http://localhost/api/x");
    expect(clientKeyFromRequest(local)).toBe("local");
  });
});

describe("response envelopes and error handling", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("DATA_SOURCE", "");
    vi.stubEnv("HELIUS_API_KEY", "");
    vi.stubEnv("BIRDEYE_API_KEY", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("wraps success payloads with dataset provenance metadata", async () => {
    const res = ok({ hello: "world" }, { extra: 1 });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data).toEqual({ hello: "world" });
    expect(body.meta).toMatchObject({
      dataSource: "synthetic",
      liveAvailable: false,
      extra: 1,
      generatedAt: expect.any(Number),
    });
    expect(body.meta.dataSourceDisclaimer).toMatch(/synthetic/i);
    expect(body.meta.dataSourceLabel).toMatch(/Synthetic/i);
  });

  it("builds failure envelopes with the requested status and optional details", async () => {
    const res = fail(422, "nope", "Bad input", { field: "x" });
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body).toMatchObject({ ok: false, error: { code: "nope", message: "Bad input", details: { field: "x" } } });
    expect(body.error).not.toHaveProperty("details", undefined);
  });

  it("maps ApiError, ZodError, HTTP-ish errors and unknown errors to uniform envelopes", async () => {
    const apiRes = handleApiError(new ApiError(404, "not_found", "Missing", { id: "x" }));
    expect(apiRes.status).toBe(404);
    expect(await apiRes.json()).toMatchObject({ ok: false, error: { code: "not_found", message: "Missing", details: { id: "x" } } });

    const limited = handleApiError(new ApiError(429, "rate_limited", "Slow down"));
    expect(limited.headers.get("Retry-After")).toBe("60");
    expect(limited.status).toBe(429);

    const parsed = z.object({ a: z.number() }).safeParse({ a: "x" });
    expect(parsed.success).toBe(false);
    const zodRes = handleApiError(parsed.error as ZodError);
    expect(zodRes.status).toBe(400);
    const zodBody = await zodRes.json();
    expect(zodBody.error.code).toBe("validation_error");
    expect(zodBody.error.details).toEqual([expect.objectContaining({ path: "a" })]);

    const httpish = handleApiError(Object.assign(new Error("Teapot"), { status: 418, code: "teapot" }));
    expect(httpish.status).toBe(418);
    expect(await httpish.json()).toMatchObject({ ok: false, error: { code: "teapot", message: "Teapot" } });

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const internal = handleApiError(new Error("kaboom"));
      expect(internal.status).toBe(500);
      const body = await internal.json();
      expect(body).toMatchObject({ ok: false, error: { code: "internal_error" } });
      expect(body.error.message).not.toContain("kaboom");
      expect(errSpy).toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
  });

  it("reports live mode metadata when requested without keys as synthetic with a reason", () => {
    vi.stubEnv("DATA_SOURCE", "live");
    const meta = dataSourceMeta();
    expect(meta.dataSource).toBe("synthetic");
    expect(meta.liveAvailable).toBe(false);
    expect(meta.liveReason).toMatch(/not configured/i);
  });
});
