import { NextResponse, type NextRequest } from "next/server";
import { runDueJobs } from "@/lib/services/jobs";
import { getDb } from "@/lib/db";
import { ensureAppReady } from "@/lib/services/bootstrap";
import { dataSourceMeta, fail } from "@/lib/api/guard";

export const dynamic = "force-dynamic";

function authorize(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return process.env.NODE_ENV !== "production";
  const auth = req.headers.get("authorization");
  if (auth === `Bearer ${secret}`) return true;
  const header = req.headers.get("x-cron-secret");
  if (header === secret) return true;
  return false;
}

/**
 * Job runner. Triggered by Vercel Cron (GET with `Authorization: Bearer $CRON_SECRET`) or by an
 * operator with the same secret. In non-production environments without CRON_SECRET it is open
 * for local development. Claims and runs due jobs from the database-backed queue.
 */
async function handle(req: NextRequest): Promise<NextResponse> {
  if (!authorize(req)) {
    return fail(401, "unauthorized", "Missing or invalid cron secret. Set Authorization: Bearer <CRON_SECRET>.");
  }
  try {
    const db = await getDb();
    await ensureAppReady();
    const limitParam = Number(req.nextUrl.searchParams.get("limit") ?? "5");
    const limit = Number.isFinite(limitParam) ? Math.max(1, Math.min(Math.floor(limitParam), 25)) : 5;
    const result = await runDueJobs(db, limit);
    return NextResponse.json({ ok: true, data: result, meta: dataSourceMeta() });
  } catch (error) {
    console.error("[jobs/run] failed", error);
    return fail(500, "job_runner_error", "The job runner failed before completing. It is safe to retry.");
  }
}

export const GET = handle;
export const POST = handle;
