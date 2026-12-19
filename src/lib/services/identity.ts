import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import type { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { schema } from "@/lib/db";
import type { Db } from "./runtime";

export const DEVICE_COOKIE = "ah_device";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string | null | undefined): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function newDeviceId(): string {
  return randomUUID();
}

/**
 * Anonymous device-cookie identity. There is no email/password login in this MVP: the browser
 * holds a random httpOnly device id and all personal records (watchlist, alerts, notes, paper
 * portfolios) are scoped to that anonymous user id. Personal data is never returned by shared
 * endpoints and no personal data is written to scan telemetry.
 */
export async function ensureUser(db: Db, deviceId: string): Promise<string> {
  const id = isUuid(deviceId) ? deviceId : newDeviceId();
  await db.insert(schema.users).values({ id, isAnonymous: true }).onConflictDoNothing({ target: schema.users.id });
  await db
    .insert(schema.userPreferences)
    .values({ userId: id })
    .onConflictDoNothing({ target: schema.userPreferences.userId });
  return id;
}

export function readDeviceIdFromRequest(request: NextRequest): string | null {
  const raw = request.cookies.get(DEVICE_COOKIE)?.value;
  return isUuid(raw) ? raw : null;
}

export interface ResolvedRequestUser {
  userId: string;
  deviceId: string;
  isNewDevice: boolean;
}

/** Resolve (or mint) the anonymous user for an API request. Does not set the cookie itself. */
export async function resolveRequestUser(db: Db, request: NextRequest): Promise<ResolvedRequestUser> {
  const existing = readDeviceIdFromRequest(request);
  const deviceId = existing ?? newDeviceId();
  const userId = await ensureUser(db, deviceId);
  return { userId, deviceId, isNewDevice: existing === null };
}

/** Attach the device cookie to a response when a new anonymous device was minted. */
export function applyDeviceCookie<T extends NextResponse>(response: T, user: ResolvedRequestUser): T {
  if (user.isNewDevice || response.cookies.get(DEVICE_COOKIE)?.value !== user.deviceId) {
    response.cookies.set({
      name: DEVICE_COOKIE,
      value: user.deviceId,
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: COOKIE_MAX_AGE,
    });
  }
  return response;
}

export interface SessionUser {
  userId: string;
  deviceId: string;
}

/**
 * For Server Components: read the device id set by middleware. Returns null when the cookie is
 * absent (should not happen after middleware runs, but treated defensively). Read-only: it never
 * creates rows during render.
 */
export async function getSessionUser(db: Db): Promise<SessionUser | null> {
  const store = await cookies();
  const deviceId = store.get(DEVICE_COOKIE)?.value;
  if (!isUuid(deviceId)) return null;
  const rows = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.id, deviceId)).limit(1);
  if (rows.length === 0) return null;
  return { userId: deviceId, deviceId };
}

export async function ensureSessionUserFromCookies(db: Db): Promise<SessionUser | null> {
  const session = await getSessionUser(db);
  if (session) return session;
  return null;
}
