import { cookies } from "next/headers";
import { getDb } from "@/lib/db";
import { ensureAppReady } from "./bootstrap";
import { DEVICE_COOKIE, ensureUser, isUuid } from "./identity";
import { getDataSourceStatus } from "@/lib/providers/registry";
import type { Db } from "./runtime";

export interface PageSession {
  db: Db;
  userId: string | null;
  dataSource: ReturnType<typeof getDataSourceStatus>;
}

/**
 * Resolve the viewer for a Server Component render. Uses the anonymous device cookie set by
 * middleware. When the cookie is absent (first document request before middleware response is
 * stored, or non-browser clients) pages render with `userId: null` and personal sections show an
 * explanatory empty state; the cookie is established on the next request/API call.
 */
export async function getPageSession(): Promise<PageSession> {
  const db = await getDb();
  await ensureAppReady();
  const store = await cookies();
  const raw = store.get(DEVICE_COOKIE)?.value;
  let userId: string | null = null;
  if (isUuid(raw)) {
    userId = await ensureUser(db, raw);
  }
  return { db, userId, dataSource: getDataSourceStatus() };
}

export type SearchParams = Record<string, string | string[] | undefined>;

export function param(sp: SearchParams, key: string): string | undefined {
  const v = sp[key];
  if (Array.isArray(v)) return v[0];
  return v;
}

export function numParam(sp: SearchParams, key: string): number | undefined {
  const raw = param(sp, key);
  if (raw === undefined || raw === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

export function boolParam(sp: SearchParams, key: string): boolean {
  const raw = param(sp, key);
  return raw === "1" || raw === "true" || raw === "on";
}
