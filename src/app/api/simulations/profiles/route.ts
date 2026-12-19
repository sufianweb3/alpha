import { z } from "zod";
import type { SimulationProfileParams } from "@/lib/domain/types";
import { defineRoute, parseJsonBody } from "@/lib/api/guard";
import { createCustomProfile, listAvailableProfiles } from "@/lib/services/simulations";

export const GET = defineRoute({}, async ({ db, user }) => {
  const items = await listAvailableProfiles(db, user.userId);
  return {
    items,
    note: "Built-in profiles are shared; custom profiles are private to this anonymous browser identity and simulate paper trading only.",
  };
});

const bodySchema = z.object({
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(500).optional(),
  params: z.record(z.string(), z.union([z.number(), z.boolean(), z.string()])).default({}),
});

export const POST = defineRoute({ bucket: "write" }, async ({ req, db, user }) => {
  const body = await parseJsonBody(req, bodySchema);
  const profile = await createCustomProfile(db, user.userId, {
    name: body.name,
    description: body.description,
    params: body.params as unknown as Partial<SimulationProfileParams>,
  });
  return profile;
});
