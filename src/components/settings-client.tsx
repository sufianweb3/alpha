"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Save, Trash2, UserRound } from "lucide-react";
import type { ProfileRecord } from "@/lib/services/profiles";
import { Badge, Card, DataTable, InlineLink, KV, Notice } from "@/components/ui";

export interface MeData {
  user: { id: string; anonymous: boolean; deviceCookieNote: string };
  preferences: {
    defaultProfileId: string | null;
    timezone: string;
    settings: Record<string, unknown>;
    updatedAt: string | null;
  };
  counts: {
    walletWatch: number;
    clusterWatch: number;
    tokenWatch: number;
    paperPortfolios: number;
    customProfiles: number;
    alertRules: number;
  };
  dataSource: {
    mode: string;
    label: string;
    disclaimer: string;
    liveAvailable: boolean;
    liveReason: string | null;
    requestedMode: string;
  };
  deployment: { persistence: string; cronConfigured: boolean; simulatorVersion: string };
}

async function request<T>(url: string, init?: RequestInit): Promise<{ ok: boolean; data?: T; error?: string }> {
  try {
    const res = await fetch(url, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
    const json = (await res.json().catch(() => null)) as { ok?: boolean; data?: T; error?: { message?: string } } | null;
    if (!res.ok || !json?.ok) return { ok: false, error: json?.error?.message ?? `Request failed (${res.status})` };
    return { ok: true, data: json.data };
  } catch {
    return { ok: false, error: "Network error — retry is safe" };
  }
}

export function SettingsClient({
  initialMe,
  profiles,
  notifications,
}: {
  initialMe: MeData;
  profiles: ProfileRecord[];
  notifications: Array<{ id: string; typeLabel: string; title: string; body: string; createdAt: string; read: boolean }>;
}) {
  const router = useRouter();
  const [me, setMe] = useState(initialMe);
  const [profileId, setProfileId] = useState(initialMe.preferences.defaultProfileId ?? "standard");
  const [timezone, setTimezone] = useState(initialMe.preferences.timezone ?? "UTC");
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);
  const [deleteMsg, setDeleteMsg] = useState<string | null>(null);

  const customProfiles = profiles.filter((p) => p.kind === "custom");

  const savePrefs = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveMsg(null);
    setSaveErr(null);
    const res = await request<{ preferences: MeData["preferences"] }>("/api/me", {
      method: "PUT",
      body: JSON.stringify({ defaultProfileId: profileId || null, timezone: timezone.trim() || "UTC" }),
    });
    if (res.ok && res.data) {
      setMe((cur) => ({ ...cur, preferences: res.data!.preferences }));
      setSaveMsg("Preferences saved.");
      router.refresh();
    } else {
      setSaveErr(res.error ?? "Could not save preferences");
    }
    setSaving(false);
  };

  const deleteAll = async () => {
    setDeleting(true);
    setDeleteErr(null);
    setDeleteMsg(null);
    const res = await request<{ deleted: boolean; note: string }>("/api/me", { method: "DELETE" });
    if (res.ok) {
      setDeleteMsg(res.data?.note ?? "All personal data deleted.");
      setConfirmDelete(false);
      setMe((cur) => ({
        ...cur,
        counts: { walletWatch: 0, clusterWatch: 0, tokenWatch: 0, paperPortfolios: 0, customProfiles: 0, alertRules: 0 },
        preferences: { defaultProfileId: null, timezone: "UTC", settings: {}, updatedAt: null },
      }));
      router.refresh();
    } else {
      setDeleteErr(res.error ?? "Could not delete personal data");
    }
    setDeleting(false);
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card title="Anonymous browser identity" subtitle="No account, login, email, wallet connection or private key is used in this MVP.">
          <div className="flex items-start gap-2.5 rounded-md border border-info/25 bg-info/[0.04] px-3 py-2.5">
            <UserRound size={15} className="text-info shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="text-[12px] text-ink font-medium">Device identity (internal UUID)</div>
              <div className="num text-[11px] text-muted break-all mt-0.5">{me.user.id}</div>
              <p className="text-[11px] text-muted mt-1.5 leading-relaxed">{me.user.deviceCookieNote}</p>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 mt-3">
            <StatMini label="Tracked wallets" value={me.counts.walletWatch} />
            <StatMini label="Tracked clusters" value={me.counts.clusterWatch} />
            <StatMini label="Tracked tokens" value={me.counts.tokenWatch} />
            <StatMini label="Paper portfolios" value={me.counts.paperPortfolios} />
            <StatMini label="Custom profiles" value={me.counts.customProfiles} />
            <StatMini label="Alert rules" value={me.counts.alertRules} />
          </div>
          <p className="text-[10.5px] text-faint mt-3 leading-relaxed">
            Shared on-chain analytics, wallet records, scan jobs (with userId unlinked) and anonymous aggregate scan counts are not personal data and are retained when you delete your
            identity. The httpOnly device cookie is not readable by page scripts and is sent only to this application.
          </p>
        </Card>

        <Card title="Preferences" subtitle="Default simulation profile and display timezone. These are stored with your anonymous identity.">
          <form onSubmit={savePrefs} className="space-y-3">
            <label className="flex flex-col gap-1 label">
              Default simulation / scoring profile
              <select value={profileId} onChange={(e) => setProfileId(e.target.value)}>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}{p.kind === "custom" ? " (custom)" : ""} — {p.id}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 label">
              Display timezone label
              <input type="text" value={timezone} onChange={(e) => setTimezone(e.target.value)} maxLength={64} placeholder="UTC" />
            </label>
            <p className="text-[10.5px] text-faint leading-relaxed">
              Times shown in tables and charts are always rendered in UTC for auditability; this label is informational for your workflow. Custom profiles ({customProfiles.length}) can be
              created and removed in <InlineLink href="/paper">Paper Trading</InlineLink>.
            </p>
            {saveErr && <div className="text-[11.5px] text-negative">{saveErr}</div>}
            {saveMsg && <div className="text-[11.5px] text-positive">{saveMsg}</div>}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-md border border-info/40 bg-info/10 px-3 h-[32px] text-[12px] font-semibold text-info hover:bg-info/20 disabled:opacity-50 cursor-pointer"
              >
                {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />} Save preferences
              </button>
              <span className="num text-[10.5px] text-faint">
                {me.preferences.updatedAt ? `Last updated ${new Date(me.preferences.updatedAt).toISOString().slice(0, 16).replace("T", " ")} UTC` : "Not yet customised"}
              </span>
            </div>
          </form>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Data source & deployment" subtitle="Provider mode, persistence and background job configuration for this deployment.">
          <div className="grid grid-cols-2 gap-x-4">
            <KV k="Active data source" v={<Badge tone={me.dataSource.mode === "live" ? "positive" : "warning"}>{me.dataSource.mode}</Badge>} />
            <KV k="Requested mode" v={<span className="num">{me.dataSource.requestedMode}</span>} />
            <KV k="Label" v={<span className="text-ink">{me.dataSource.label}</span>} />
            <KV k="Live providers available" v={<Badge tone={me.dataSource.liveAvailable ? "positive" : "neutral"}>{me.dataSource.liveAvailable ? "yes" : "no"}</Badge>} />
            <KV k="Persistence" v={<span>{me.deployment.persistence}</span>} />
            <KV k="Cron secret configured" v={<Badge tone={me.deployment.cronConfigured ? "positive" : "warning"}>{me.deployment.cronConfigured ? "yes" : "no"}</Badge>} />
            <KV k="Simulator version" v={<span className="num">{me.deployment.simulatorVersion}</span>} />
          </div>
          <p className="text-[11px] text-muted mt-2.5 leading-relaxed">{me.dataSource.disclaimer}</p>
          {me.dataSource.liveReason && (
            <p className="text-[10.5px] text-faint mt-1.5 leading-relaxed">
              Live provider note: {me.dataSource.liveReason}. Live mode requires DATA_SOURCE=live and valid HELIUS_API_KEY / BIRDEYE_API_KEY values; without them the app deliberately
              stays in synthetic mode rather than fabricating live data.
            </p>
          )}
        </Card>

        <Card title="Danger zone — delete personal data" subtitle="Erase watchlist, alert rules, notifications, paper portfolios, custom profiles and preferences for this anonymous identity.">
          <Notice tone="negative" title="Irreversible for this device identity">
            Deleting personal data cannot be undone. Clearing browser cookies later would also lose access to this identity&apos;s personal records. Shared analytics and scan counts are not
            deleted because they are aggregate/public-data records without a link to you.
          </Notice>
          <div className="mt-3">
            <label className="inline-flex items-start gap-2 text-[11.5px] text-muted">
              <input type="checkbox" checked={confirmDelete} onChange={(e) => setConfirmDelete(e.target.checked)} className="mt-0.5" />
              <span>I understand this permanently deletes my watchlists, alert rules, notifications, paper portfolios, custom profiles and preferences.</span>
            </label>
          </div>
          {deleteErr && <div className="mt-2 text-[11.5px] text-negative">{deleteErr}</div>}
          {deleteMsg && <div className="mt-2 rounded border border-positive/30 bg-positive/5 px-3 py-2 text-[11.5px] text-positive">{deleteMsg}</div>}
          <button
            type="button"
            disabled={!confirmDelete || deleting}
            onClick={() => void deleteAll()}
            className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-negative/40 bg-negative/10 px-3 h-[32px] text-[12px] font-semibold text-negative hover:bg-negative/20 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            {deleting ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />} Delete all personal data
          </button>
        </Card>
      </div>

      <Card title={`Recent notifications (${notifications.length})`} subtitle="Forward-only: only calls/events after tracking or alert-rule creation produce notifications." padded={false}>
        <div className="px-4 pb-3">
          {notifications.length === 0 ? (
            <div className="rounded border border-dashed border-line px-3 py-4 text-center text-[11.5px] text-muted">
              No notifications. In synthetic mode, all fixture calls predate new tracking, so none are generated until newer calls exist.
            </div>
          ) : (
            <DataTable
              compact
              rows={notifications}
              rowKey={(n) => n.id}
              columns={[
                { key: "read", header: "State", render: (n) => <Badge tone={n.read ? "neutral" : "info"}>{n.read ? "read" : "unread"}</Badge> },
                { key: "type", header: "Type", render: (n) => <span className="text-muted">{n.typeLabel}</span> },
                { key: "title", header: "Notification", render: (n) => (<div><div className="text-ink font-medium">{n.title}</div><div className="text-[10.5px] text-faint whitespace-normal max-w-[420px]">{n.body}</div></div>) },
                { key: "at", header: "Created", render: (n) => <span className="num text-[10.5px] text-faint">{new Date(n.createdAt).toISOString().slice(0, 16).replace("T", " ")} UTC</span> },
              ]}
            />
          )}
        </div>
      </Card>
    </div>
  );
}

function StatMini({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-md border border-line bg-bg/50 px-2.5 py-2">
      <div className="label">{label}</div>
      <div className="num text-[15px] font-semibold text-ink mt-0.5">{value}</div>
    </div>
  );
}
