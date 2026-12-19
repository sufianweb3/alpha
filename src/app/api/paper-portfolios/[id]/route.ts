import { defineRoute } from "@/lib/api/guard";
import { deletePaperPortfolio } from "@/lib/services/paper";

export const DELETE = defineRoute<{ id: string }>({ bucket: "write" }, async ({ db, user, params }) => {
  const deleted = await deletePaperPortfolio(db, user.userId, params.id);
  return { deleted, id: params.id };
});
