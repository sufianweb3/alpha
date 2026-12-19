import { z } from "zod";
import { eq } from "drizzle-orm";
import { ApiError, defineRoute, parseJsonBody } from "@/lib/api/guard";
import { schema } from "@/lib/db";
import { getDataSourceStatus } from "@/lib/providers/registry";
import { listAlertRules } from "@/lib/services/notifications";

export const GET = defineRoute({}, async ({ db, user }) => {
  const prefs = (await db.select().from(schema.userPreferences).where(eq(schema.userPreferences.userId, user.userId)).limit(1))[0] ?? null;
  const [walletWatch, clusterWatch, tokenWatch, paper, profiles, alerts] = await Promise.all([
    db.select({ id: schema.userWalletWatchlist.id }).from(schema.userWalletWatchlist).where(eq(schema.userWalletWatchlist.userId, user.userId)),
    db.select({ id: schema.userClusterWatchlist.id }).from(schema.userClusterWatchlist).where(eq(schema.userClusterWatchlist.userId, user.userId)),
    db.select({ id: schema.userTokenWatchlist.id }).from(schema.userTokenWatchlist).where(eq(schema.userTokenWatchlist.userId, user.userId)),
    db.select({ id: schema.paperPortfolios.id }).from(schema.paperPortfolios).where(eq(schema.paperPortfolios.userId, user.userId)),
    db.select({ id: schema.simulationProfiles.id }).from(schema.simulationProfiles).where(eq(schema.simulationProfiles.userId, user.userId)),
    listAlertRules(db, user.userId),
  ]);
  const status = getDataSourceStatus();
  return {
    user: {
      id: user.userId,
      anonymous: true,
      deviceCookieNote: "Personal data is tied to an anonymous httpOnly device cookie. Clearing cookies or using another browser/device starts a new empty identity.",
    },
    preferences: prefs
      ? { defaultProfileId: prefs.defaultProfileId, timezone: prefs.timezone, settings: prefs.settings, updatedAt: prefs.updatedAt.toISOString() }
      : { defaultProfileId: null, timezone: "UTC", settings: {}, updatedAt: null },
    counts: {
      walletWatch: walletWatch.length,
      clusterWatch: clusterWatch.length,
      tokenWatch: tokenWatch.length,
      paperPortfolios: paper.length,
      customProfiles: profiles.length,
      alertRules: alerts.length,
    },
    dataSource: {
      mode: status.mode,
      label: status.label,
      disclaimer: status.disclaimer,
      liveAvailable: status.liveAvailable,
      liveReason: status.liveReason,
      requestedMode: status.requestedMode,
    },
    deployment: {
      persistence: process.env.DATABASE_URL ? "postgres (DATABASE_URL)" : "embedded PGlite (.pgdata)",
      cronConfigured: Boolean(process.env.CRON_SECRET),
      simulatorVersion: (await import("@/lib/simulation/engine")).SIMULATOR_VERSION,
    },
  };
});

const putSchema = z.object({
  defaultProfileId: z.string().trim().min(1).max(64).nullable().optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
});

export const PUT = defineRoute({ bucket: "write" }, async ({ req, db, user }) => {
  const body = await parseJsonBody(req, putSchema);
  const existing = (await db.select().from(schema.userPreferences).where(eq(schema.userPreferences.userId, user.userId)).limit(1))[0];
  if (!existing) {
    throw new ApiError(409, "preferences_missing", "User preferences were not initialised.");
  }
  if (body.defaultProfileId) {
    const { listAvailableProfiles } = await import("@/lib/services/simulations");
    const available = await listAvailableProfiles(db, user.userId);
    if (!available.some((p) => p.id === body.defaultProfileId)) {
      throw new ApiError(400, "invalid_profile", `Unknown simulation profile '${body.defaultProfileId}'. Use a built-in profile or one of your custom profiles.`);
    }
  }
  const updated = await db
    .update(schema.userPreferences)
    .set({
      defaultProfileId: body.defaultProfileId !== undefined ? body.defaultProfileId : existing.defaultProfileId,
      timezone: body.timezone ?? existing.timezone,
      settings: body.settings ?? existing.settings,
      updatedAt: new Date(),
    })
    .where(eq(schema.userPreferences.userId, user.userId))
    .returning();
  const p = updated[0]!;
  return { preferences: { defaultProfileId: p.defaultProfileId, timezone: p.timezone, settings: p.settings, updatedAt: p.updatedAt.toISOString() } };
});

/** Delete all personal data for this anonymous identity (account deletion workflow). */
export const DELETE = defineRoute({ bucket: "write" }, async ({ db, user }) => {
  const uid = user.userId;
  await db.delete(schema.userWalletWatchlist).where(eq(schema.userWalletWatchlist.userId, uid));
  await db.delete(schema.userClusterWatchlist).where(eq(schema.userClusterWatchlist.userId, uid));
  await db.delete(schema.userTokenWatchlist).where(eq(schema.userTokenWatchlist.userId, uid));
  await db.delete(schema.alertRules).where(eq(schema.alertRules.userId, uid));
  await db.delete(schema.notifications).where(eq(schema.notifications.userId, uid));
  await db.delete(schema.paperPortfolios).where(eq(schema.paperPortfolios.userId, uid));
  await db.delete(schema.simulationProfiles).where(eq(schema.simulationProfiles.userId, uid));
  await db.update(schema.walletScanJobs).set({ userId: null }).where(eq(schema.walletScanJobs.userId, uid));
  await db.delete(schema.userPreferences).where(eq(schema.userPreferences.userId, uid));
  await db.delete(schema.users).where(eq(schema.users.id, uid));
  return {
    deleted: true,
    note: "Personal records (watchlist, alerts, notifications, paper portfolios, custom profiles, preferences) were deleted. Shared on-chain analytics and anonymous scan counts are retained; they contain no link to your identity.",
  };
});
