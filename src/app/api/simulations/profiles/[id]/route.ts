import { z } from "zod";
import type { SimulationProfileParams } from "@/lib/domain/types";
import { defineRoute, parseJsonBody } from "@/lib/api/guard";
import { deleteCustomProfile, updateCustomProfile } from "@/lib/services/simulations";

const paramValue = z.union([z.number(), z.boolean(), z.string()]);
const patchSchema = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  description: z.string().trim().max(500).optional(),
  params: z.record(z.string(), paramValue).optional(),
});

export const PATCH = defineRoute<{ id: string }>({ bucket: "write" }, async ({ req, db, user, params }) => {
  const body = await parseJsonBody(req, patchSchema);
  return updateCustomProfile(db, user.userId, params.id, {
    name: body.name,
    description: body.description,
    params: body.params as unknown as Partial<SimulationProfileParams> | undefined,
  });
});

export const DELETE = defineRoute<{ id: string }>({ bucket: "write" }, async ({ db, user, params }) => {
  const deleted = await deleteCustomProfile(db, user.userId, params.id);
  return { deleted, id: params.id };
});
