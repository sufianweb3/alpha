import { and, eq, sql } from "drizzle-orm";
import { getPageSession } from "@/lib/services/page-session";
import { schema } from "@/lib/db";
import { listAvailableProfiles } from "@/lib/services/simulations";
import { listAlertRules, listNotifications } from "@/lib/services/notifications";
import { listJobs, JOB_TYPE_DESCRIPTIONS, type JobType } from "@/lib/services/jobs";
import { SIMULATOR_VERSION } from "@/lib/simulation/engine";
import { formatDateTime } from "@/lib/services/format";
import { Badge, Card, EmptyState, InlineLink, Methodology, Notice, PageHeader } from "@/components/ui";
import { DataSourceBadge } from "@/components/domain-badges";
import { SettingsClient, type MeData } from "@/components/settings-client";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const { db, userId, dataSource } = await getPageSession();
  const status = dataSource;

  if (!userId) {
    return (
      <div className="space-y-5">
        <PageHeader eyebrow="Configuration" title="Settings" right={<DataSourceBadge mode={status.mode} />} />
        <Notice tone="warning" title="Anonymous browser identity is initialising">
          Reload this page once to create/read your anonymous httpOnly device identity. No login is required.
        </Notice>
      </div>
    );
  }

  const [
    profiles,
    prefsRows,
    walletWatch,
    clusterWatch,
    tokenWatch,
    paper,
    customProfiles,
    alertRules,
    notifications,
    jobs,
  ] = await Promise.all([
    listAvailableProfiles(db, userId),
    db.select().from(schema.userPreferences).where(eq(schema.userPreferences.userId, userId)).limit(1),
    db.select({ c: sql<number>`count(*)::int` }).from(schema.userWalletWatchlist).where(and(eq(schema.userWalletWatchlist.userId, userId), sql`${schema.userWalletWatchlist.state} in ('active','paused')`)),
    db.select({ c: sql<number>`count(*)::int` }).from(schema.userClusterWatchlist).where(and(eq(schema.userClusterWatchlist.userId, userId), sql`${schema.userClusterWatchlist.state} in ('active','paused')`)),
    db.select({ c: sql<number>`count(*)::int` }).from(schema.userTokenWatchlist).where(and(eq(schema.userTokenWatchlist.userId, userId), sql`${schema.userTokenWatchlist.state} in ('active','paused')`)),
    db.select({ c: sql<number>`count(*)::int` }).from(schema.paperPortfolios).where(eq(schema.paperPortfolios.userId, userId)),
    db.select({ c: sql<number>`count(*)::int` }).from(schema.simulationProfiles).where(eq(schema.simulationProfiles.userId, userId)),
    listAlertRules(db, userId),
    listNotifications(db, userId, { limit: 15 }),
    listJobs(db, { limit: 8 }),
  ]);

  const prefs = prefsRows[0] ?? null;
  const me: MeData = {
    user: {
      id: userId,
      anonymous: true,
      deviceCookieNote: "Personal data is tied to an anonymous httpOnly device cookie. Clearing cookies or using another browser/device starts a new empty identity.",
    },
    preferences: prefs
      ? { defaultProfileId: prefs.defaultProfileId, timezone: prefs.timezone, settings: (prefs.settings ?? {}) as Record<string, unknown>, updatedAt: prefs.updatedAt.toISOString() }
      : { defaultProfileId: null, timezone: "UTC", settings: {}, updatedAt: null },
    counts: {
      walletWatch: Number(walletWatch[0]?.c ?? 0),
      clusterWatch: Number(clusterWatch[0]?.c ?? 0),
      tokenWatch: Number(tokenWatch[0]?.c ?? 0),
      paperPortfolios: Number(paper[0]?.c ?? 0),
      customProfiles: Number(customProfiles[0]?.c ?? 0),
      alertRules: alertRules.length,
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
      simulatorVersion: SIMULATOR_VERSION,
    },
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Configuration & transparency"
        title="Settings"
        subtitle="Your anonymous device identity, preferences, data-source and deployment status, personal-data deletion, background jobs and methodology documentation."
        right={<DataSourceBadge mode={status.mode} />}
      />

      <SettingsClient
        initialMe={me}
        profiles={profiles.map((p) => ({ ...p }))}
        notifications={notifications.items.map((n) => ({ id: n.id, typeLabel: n.typeLabel, title: n.title, body: n.body, createdAt: n.createdAt, read: n.read }))}
      />

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Background jobs (latest 8)" subtitle="Durable job queue processed by /api/jobs/run (Vercel cron every minute when CRON_SECRET is configured). No private keys are ever stored or used." padded={false}>
          <div className="px-4 pb-3">
            {jobs.length === 0 ? (
              <EmptyState title="No background jobs recorded yet">
                Jobs are enqueued by wallet scans and refresh operations, or manually via the jobs API.
              </EmptyState>
            ) : (
              <ul className="divide-y divide-line-soft">
                {jobs.map((j) => (
                  <li key={j.id} className="py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={j.status === "done" ? "positive" : j.status === "failed" || j.status === "dead" ? "negative" : j.status === "running" ? "info" : "neutral"}>{j.status}</Badge>
                      <span className="text-[12px] font-medium text-ink">{j.type.replace(/_/g, " ")}</span>
                      <span className="num text-[10px] text-faint">attempt {j.attempts}/{j.maxAttempts}</span>
                      <span className="num text-[10px] text-faint ml-auto">{formatDateTime(j.createdAt, { seconds: true })}</span>
                    </div>
                    <div className="text-[10.5px] text-faint mt-0.5">{JOB_TYPE_DESCRIPTIONS[j.type as JobType] ?? j.type}</div>
                    {j.step && <div className="text-[10.5px] text-muted mt-0.5">Step: {j.step}{j.progress ? ` (${j.progress}%)` : ""}</div>}
                    {j.lastError && <div className="text-[10.5px] text-negative mt-0.5 break-all">Last error: {j.lastError}</div>}
                  </li>
                ))}
              </ul>
            )}
            <div className="text-[10.5px] text-faint mt-2">
              Operational endpoints: <InlineLink href="/api/jobs">/api/jobs</InlineLink> · <InlineLink href="/api/me">/api/me</InlineLink>. Jobs run asynchronously; this list is shared operational state and contains no personal data.
            </div>
          </div>
        </Card>

        <div className="space-y-4">
          <Card title="Methodology library" subtitle="Canonical root documentation in the repository explains every formula, assumption and limitation.">
            <ul className="grid sm:grid-cols-2 gap-2 text-[11.5px]">
              {[
                ["ARCHITECTURE.md", "System design, data flow, storage model"],
                ["SCORING_METHODOLOGY.md", "Eight scores, weights, shrinkage, caps, bands"],
                ["SIMULATION_METHODOLOGY.md", "Fees, slippage, impact, liquidity, delays, exits"],
                ["DATA_DICTIONARY.md", "Tables, columns, units, enums"],
                ["PROVIDER_MATRIX.md", "What each provider supplies and fallbacks"],
                ["SECURITY.md", "Auth model, rate limits, secrets, abuse controls"],
                ["TESTING.md", "Test suites and how to verify"],
                ["IMPLEMENTATION_PLAN.md", "Phases and what is delivered"],
                ["CHANGELOG.md", "Milestones delivered"],
              ].map(([file, desc]) => (
                <li key={file} className="rounded border border-line bg-bg/50 px-2.5 py-2">
                  <div className="num text-[11px] text-info">{file}</div>
                  <div className="text-[10.5px] text-faint mt-0.5 leading-snug">{desc}</div>
                </li>
              ))}
            </ul>
          </Card>

          <Card title="Data source detail" subtitle="What is synthetic and what would change with live keys.">
            <div className="grid grid-cols-2 gap-x-4">
              <div><div className="label">Mode</div><div className="mt-0.5"><DataSourceBadge mode={status.mode} /></div></div>
              <div><div className="label">Requested</div><div className="num text-[12px] text-ink mt-0.5">{status.requestedMode}</div></div>
              <div><div className="label">Live available</div><div className="mt-0.5"><Badge tone={status.liveAvailable ? "positive" : "warning"}>{status.liveAvailable ? "yes" : "no"}</Badge></div></div>
              <div><div className="label">Cron secret</div><div className="mt-0.5"><Badge tone={me.deployment.cronConfigured ? "positive" : "warning"}>{me.deployment.cronConfigured ? "configured" : "not set"}</Badge></div></div>
            </div>
            {status.liveReason && <p className="text-[11px] text-muted mt-2.5 leading-relaxed">{status.liveReason}</p>}
            <p className="text-[10.5px] text-faint mt-2 leading-relaxed">
              Live mode requires <span className="num text-muted">DATA_SOURCE=live</span>, <span className="num text-muted">HELIUS_API_KEY</span> and <span className="num text-muted">BIRDEYE_API_KEY</span>.
              Any missing key keeps the application in labelled synthetic mode. Live providers are adapter implementations; verify them against your own keys and rate limits before production use.
            </p>
          </Card>
        </div>
      </div>

      <Methodology
        title="MVP scope, safety boundaries & disclaimers"
        items={[
          "Research and paper-trading analytics only. No live trading, no order placement, no signing, no private keys, no seed phrases, no exchange API keys.",
          "No LLM is used to compute any score, classification or call. Every number is a deterministic formula from stored, indexed data and has a formula version.",
          "Scores describe observed historical behaviour under stated assumptions. They are estimates with uncertainty, not predictions or personalised financial advice.",
          "“Insider Candidate” flags an early-entry behaviour pattern; it is never proof that a person or wallet traded on non-public information. Relationship and cluster edges list alternative explanations.",
          "Token risk flags and discovery lists (Insider Coins, Top Coins) are observations, not safety ratings or buy signals.",
          "Synthetic fixture data is always labelled and must never be presented as live on-chain intelligence.",
          "Forward-only monitoring and paper books never backdate alerts or performance; hindsight replays are explicitly labelled.",
          "Only protocol/RPC, market data and public on-chain information is collected. No personal data, KYC or end-user trading credentials are requested.",
        ]}
      />

      <div className="text-[10.5px] text-faint">
        Settings render at {formatDateTime(Math.floor(Date.now() / 1000))} UTC · <InlineLink href="/api/me">GET /api/me</InlineLink> ·{" "}
        <InlineLink href="/api/jobs/run">POST /api/jobs/run</InlineLink> (requires CRON_SECRET outside development)
      </div>
    </div>
  );
}
