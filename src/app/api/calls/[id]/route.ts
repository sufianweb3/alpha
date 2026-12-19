import { z } from "zod";
import { ApiError, defineRoute } from "@/lib/api/guard";
import { getCallDetail } from "@/lib/services/calls";

const idSchema = z.string().uuid();

export const GET = defineRoute<{ id: string }>({}, async ({ db, params }) => {
  const parsed = idSchema.safeParse(params.id);
  if (!parsed.success) throw new ApiError(404, "call_not_found", "Call not found.");
  const detail = await getCallDetail(db, parsed.data);
  if (!detail) throw new ApiError(404, "call_not_found", "Call not found.");
  return detail;
});
