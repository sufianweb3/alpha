import { z } from "zod";
import { defineRoute, parseQuery } from "@/lib/api/guard";
import { listJobs } from "@/lib/services/jobs";

const querySchema = z.object({
  status: z.enum(["queued", "running", "done", "dead"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const GET = defineRoute({ bucket: "api" }, async ({ db, req }) => {
  const q = parseQuery(req, querySchema);
  const jobs = await listJobs(db, { status: q.status, limit: q.limit ?? 25 });
  return {
    items: jobs.map((j) => ({
      id: j.id,
      type: j.type,
      status: j.status,
      step: j.step,
      attempts: j.attempts,
      maxAttempts: j.maxAttempts,
      createdAt: j.createdAt.toISOString(),
      startedAt: j.startedAt ? j.startedAt.toISOString() : null,
      finishedAt: j.finishedAt ? j.finishedAt.toISOString() : null,
      lastError: j.lastError,
    })),
    note: "Background job queue (operational view). Payloads are omitted; user ids never appear here.",
  };
});
