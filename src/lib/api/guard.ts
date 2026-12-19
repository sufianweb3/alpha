import { NextResponse, type NextRequest } from "next/server";
import { ZodError, type ZodType } from "zod";
import { getDb } from "@/lib/db";
import { ensureAppReady } from "@/lib/services/bootstrap";
import { applyDeviceCookie, resolveRequestUser, type ResolvedRequestUser } from "@/lib/services/identity";
import { getDataSourceStatus } from "@/lib/providers/registry";
import type { Db } from "@/lib/services/runtime";

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type RateBucket = "scan" | "api" | "simulation" | "write";

// ---------------------------------------------------------------------------
// In-memory sliding-window rate limiter. Per-process only: on serverless/multi-instance
// deployments this is a best-effort guard; a shared store (e.g. Postgres/Redis) is required
// for strict global enforcement. Documented in SECURITY.md.
// ---------------------------------------------------------------------------
interface BucketState {
  windowStart: number;
  count: number;
}
const globalForRate = globalThis as unknown as { __alphaHunterRate?: Map<string, BucketState> };
const rateMap: Map<string, BucketState> = (globalForRate.__alphaHunterRate ??= new Map());

function limitFor(bucket: RateBucket): number {
  const env = process.env;
  const apiLimit = Math.max(1, Number(env.RATE_LIMIT_API_PER_MIN ?? 120) || 120);
  const scanLimit = Math.max(1, Number(env.RATE_LIMIT_SCAN_PER_MIN ?? 10) || 10);
  switch (bucket) {
    case "scan":
      return scanLimit;
    case "write":
      return Math.max(apiLimit, 60);
    case "simulation":
      return Math.max(10, Math.floor(apiLimit / 2));
    case "api":
    default:
      return apiLimit;
  }
}

export function clientKeyFromRequest(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]!.trim();
  const real = req.headers.get("x-real-ip");
  if (real) return real.trim();
  return "local";
}

export function checkRateLimit(key: string, bucket: RateBucket): { ok: boolean; limit: number; remaining: number; resetAt: number } {
  const limit = limitFor(bucket);
  const now = Date.now();
  const windowMs = 60_000;
  const existing = rateMap.get(key);
  if (!existing || now - existing.windowStart >= windowMs) {
    rateMap.set(key, { windowStart: now, count: 1 });
    return { ok: true, limit, remaining: limit - 1, resetAt: now + windowMs };
  }
  if (existing.count >= limit) {
    return { ok: false, limit, remaining: 0, resetAt: existing.windowStart + windowMs };
  }
  existing.count += 1;
  return { ok: true, limit, remaining: limit - existing.count, resetAt: existing.windowStart + windowMs };
}

export function resetRateLimits(): void {
  rateMap.clear();
}

// ---------------------------------------------------------------------------
// Response helpers
// ---------------------------------------------------------------------------
export interface ApiMeta {
  dataSource: "synthetic" | "live";
  dataSourceLabel: string;
  dataSourceDisclaimer: string;
  liveAvailable: boolean;
  liveReason: string | null;
  generatedAt: number;
  [key: string]: unknown;
}

export function dataSourceMeta(extra: Record<string, unknown> = {}): ApiMeta {
  const status = getDataSourceStatus();
  return {
    dataSource: status.mode,
    dataSourceLabel: status.label,
    dataSourceDisclaimer: status.disclaimer,
    liveAvailable: status.liveAvailable,
    liveReason: status.liveReason,
    generatedAt: Math.floor(Date.now() / 1000),
    ...extra,
  };
}

export function ok<T>(data: T, meta: Record<string, unknown> = {}, init?: ResponseInit): NextResponse {
  return NextResponse.json({ ok: true, data, meta: dataSourceMeta(meta) }, init);
}

export function fail(status: number, code: string, message: string, details?: unknown, extraMeta: Record<string, unknown> = {}): NextResponse {
  return NextResponse.json(
    {
      ok: false,
      error: { code, message, ...(details !== undefined ? { details } : {}) },
      meta: dataSourceMeta(extraMeta),
    },
    { status },
  );
}

export function handleApiError(error: unknown): NextResponse {
  if (error instanceof ApiError) {
    const res = fail(error.status, error.code, error.message, error.details);
    if (error.status === 429) {
      res.headers.set("Retry-After", "60");
    }
    return res;
  }
  if (error instanceof ZodError) {
    return fail(400, "validation_error", "Request validation failed.", error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  }
  const statusCandidate = typeof error === "object" && error !== null && "status" in error ? Number((error as { status?: unknown }).status) : NaN;
  const codeCandidate = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : null;
  if (Number.isFinite(statusCandidate) && statusCandidate >= 400 && statusCandidate < 600) {
    const message = error instanceof Error ? error.message : "Request failed.";
    return fail(statusCandidate, codeCandidate ?? "request_error", message);
  }
  console.error("[api] unhandled error", error);
  return fail(500, "internal_error", "Unexpected server error. The request is safe to retry; if it persists, check server logs.");
}

export async function parseJsonBody<T>(req: NextRequest, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new ApiError(400, "invalid_json", "Request body must be valid JSON.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError(
      400,
      "validation_error",
      "Request validation failed.",
      parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
  }
  return parsed.data;
}

export function parseQuery<T>(req: NextRequest, schema: ZodType<T>): T {
  const params: Record<string, string> = {};
  req.nextUrl.searchParams.forEach((value, key) => {
    params[key] = value;
  });
  const parsed = schema.safeParse(params);
  if (!parsed.success) {
    throw new ApiError(
      400,
      "validation_error",
      "Query parameter validation failed.",
      parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
  }
  return parsed.data;
}

export interface RouteContext<P = Record<string, string>> {
  req: NextRequest;
  db: Db;
  user: ResolvedRequestUser;
  params: P;
  searchParams: URLSearchParams;
}

export interface RouteOptions {
  bucket?: RateBucket;
  /** When true, the anonymous user row is not created and only the rate limit + bootstrap run. */
  skipUser?: boolean;
  /** When true, skip the in-memory rate limiter (used by cron endpoints). */
  skipRateLimit?: boolean;
}

type Handler<P> = (ctx: RouteContext<P>) => Promise<unknown | NextResponse>;

/**
 * Wrap a route handler with: bootstrap, anonymous device identity, rate limiting, uniform error
 * envelopes and immutable response headers. Returned plain objects are sent as { ok, data, meta }.
 */
export function defineRoute<P extends Record<string, string> = Record<string, string>>(options: RouteOptions, handler: Handler<P>) {
  return async (req: NextRequest, routeCtx?: { params?: Promise<P> } | P): Promise<NextResponse> => {
    try {
      const bucket = options.bucket ?? "api";
      if (!options.skipRateLimit) {
        const ip = clientKeyFromRequest(req);
        const rl = checkRateLimit(`${bucket}:${ip}`, bucket);
        if (!rl.ok) {
          return fail(429, "rate_limited", `Rate limit exceeded for ${bucket} requests (${rl.limit} per minute). Retry in ${Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000))}s.`);
        }
      }
      if (!options.skipUser) {
        const db = await getDb();
        await ensureAppReady();
        const user = await resolveRequestUser(db, req);
        const rawParams = routeCtx ? await routeCtx.params : undefined;
        const params = (rawParams ?? {}) as P;
        const result = await handler({ req, db, user, params, searchParams: req.nextUrl.searchParams });
        if (result instanceof NextResponse) {
          applyDeviceCookie(result, user);
          return result;
        }
        const res = ok(result ?? null);
        applyDeviceCookie(res, user);
        return res;
      }
      const db = await getDb();
      await ensureAppReady();
      const rawParams = routeCtx ? await routeCtx.params : undefined;
      const params = (rawParams ?? {}) as P;
      const fakeUser: ResolvedRequestUser = { userId: "", deviceId: "", isNewDevice: false };
      const result = await handler({ req, db, user: fakeUser, params, searchParams: req.nextUrl.searchParams });
      if (result instanceof NextResponse) return result;
      return ok(result ?? null);
    } catch (error) {
      return handleApiError(error);
    }
  };
}

/** Standard JSON response for routes that need custom output shapes (e.g. cron). */
export function jsonRaw(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status });
}
