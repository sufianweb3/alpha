import { z } from "zod";
import { defineRoute, parseJsonBody, parseQuery } from "@/lib/api/guard";
import { boolString, intString } from "@/lib/api/schemas";
import { scanWallet } from "@/lib/services/scan";
import { enqueueJob } from "@/lib/services/jobs";

const scanBodySchema = z.object({
  address: z.string().trim().min(1, "address is required").max(64),
  force: z.boolean().optional(),
  maxSignatures: z.number().int().min(1).max(5000).optional(),
  /** When true the scan is queued as a background job and the job id is returned immediately. */
  async: z.boolean().optional(),
});

const scanQuerySchema = z.object({
  wait: boolString.optional(),
});

export const POST = defineRoute({ bucket: "scan" }, async ({ req, db, user }) => {
  const body = await parseJsonBody(req, scanBodySchema);
  parseQuery(req, scanQuerySchema);
  if (body.async) {
    const { job, deduped } = await enqueueJob(db, {
      type: "wallet_scan",
      payload: { address: body.address, userId: user.userId, force: body.force ?? false },
      dedupeKey: `scan:${body.address}:${body.force ? "force" : "cached"}`,
    });
    return { queued: true, deduped, jobId: job.id, status: job.status, address: body.address };
  }
  const result = await scanWallet(db, {
    address: body.address,
    userId: user.userId,
    force: body.force ?? false,
    maxSignatures: body.maxSignatures,
  });
  return result;
});
