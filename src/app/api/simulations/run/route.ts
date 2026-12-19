import { z } from "zod";
import type { SimulationProfileParams } from "@/lib/domain/types";
import { defineRoute, parseJsonBody } from "@/lib/api/guard";
import { solanaAddressSchema } from "@/lib/api/schemas";
import { runSimulationForWallet } from "@/lib/services/simulations";

const paramValue = z.union([z.number(), z.boolean(), z.string()]);
const bodySchema = z.object({
  wallet: solanaAddressSchema,
  profileId: z.string().trim().min(1).max(64).optional(),
  params: z.record(z.string(), paramValue).optional(),
});

export const POST = defineRoute({ bucket: "simulation" }, async ({ req, db, user }) => {
  const body = await parseJsonBody(req, bodySchema);
  return runSimulationForWallet(db, {
    wallet: body.wallet,
    profileId: body.profileId,
    params: body.params as unknown as Partial<SimulationProfileParams> | undefined,
    userId: user.userId,
    persist: true,
  });
});
