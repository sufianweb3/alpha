import { Badge, type Tone } from "./ui";
import { CALL_TYPE_LABELS, type CallType, type TokenRiskFlag } from "@/lib/domain/types";

const CALL_TYPE_TONE: Record<string, Tone> = {
  watch: "info",
  potential_entry: "positive",
  entry_eligible: "positive",
  avoid: "negative",
  exit_reduce: "warning",
  risk_alert: "negative",
};

export function CallTypeBadge({ type, label }: { type: string; label?: string }) {
  const text = label ?? CALL_TYPE_LABELS[type as CallType] ?? type;
  return <Badge tone={CALL_TYPE_TONE[type] ?? "neutral"}>{text}</Badge>;
}

const STATUS_TONE: Record<string, Tone> = {
  detected: "neutral",
  evaluated: "info",
  published: "info",
  filled: "positive",
  partially_filled: "positive",
  missed: "warning",
  rejected: "negative",
  failed: "negative",
  active: "info",
  closed: "positive",
  invalidated: "negative",
  expired: "neutral",
  complete: "positive",
  partial: "warning",
  queued: "neutral",
  running: "info",
  done: "positive",
  dead: "negative",
};

export function CallStatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONE[status] ?? "neutral"}>{status.replace(/_/g, " ")}</Badge>;
}

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  return <Badge tone={STATUS_TONE[status] ?? "neutral"}>{label ?? status.replace(/_/g, " ")}</Badge>;
}

export function ConfidenceBadge({ confidence, prefix = "" }: { confidence: string | null | undefined; prefix?: string }) {
  if (!confidence) return <Badge tone="neutral">confidence n/a</Badge>;
  const tone: Tone = confidence === "high" ? "positive" : confidence === "medium" ? "info" : confidence === "low" ? "warning" : "neutral";
  return (
    <Badge tone={tone}>
      {prefix}
      {confidence} confidence
    </Badge>
  );
}

const RISK_FLAG_TONE: Record<string, Tone> = {
  rug_pull: "negative",
  rugged: "negative",
  liquidity_collapse: "negative",
  liquidity_removed: "negative",
  deployer_sold: "negative",
  high_concentration: "warning",
  wash_trading_suspected: "warning",
  suspicious_deployer: "warning",
  low_liquidity: "warning",
  new_token: "info",
  unknown_basis: "warning",
  oversold_unknown_basis: "warning",
  unpriced: "neutral",
};

const RISK_FLAG_LABELS: Record<string, string> = {
  rug_pull: "Rug pull (observed)",
  rugged: "Rugged (observed)",
  liquidity_collapse: "Liquidity collapse",
  liquidity_removed: "Liquidity removed",
  deployer_sold: "Deployer sold",
  high_concentration: "High concentration",
  wash_trading_suspected: "Possible wash trading",
  suspicious_deployer: "Suspicious deployer",
  low_liquidity: "Low liquidity",
  new_token: "New token",
  unknown_basis: "Unknown cost basis",
  oversold_unknown_basis: "Sold more than known basis",
  unpriced: "Missing price",
};

export function riskFlagLabel(flag: string): string {
  return RISK_FLAG_LABELS[flag] ?? flag.replace(/_/g, " ");
}

export function RiskFlagList({ flags, max = 4 }: { flags: Array<string | TokenRiskFlag>; max?: number }) {
  if (flags.length === 0) return <span className="text-faint">-</span>;
  const norm = flags.map((f) =>
    typeof f === "string"
      ? { code: f, label: riskFlagLabel(f), title: f, tone: RISK_FLAG_TONE[f] ?? "warning" as Tone }
      : {
          code: f.code,
          label: f.label,
          title: f.detail,
          tone: (f.severity === "high" ? "negative" : f.severity === "medium" ? "warning" : "info") as Tone,
        },
  );
  const shown = norm.slice(0, max);
  return (
    <span className="inline-flex flex-wrap gap-1">
      {shown.map((f, i) => (
        <Badge key={`${f.code}:${i}`} tone={f.tone} title={f.title}>
          {f.label}
        </Badge>
      ))}
      {norm.length > max && <Badge tone="neutral">+{norm.length - max}</Badge>}
    </span>
  );
}

export function ArchetypeBadge({ archetype }: { archetype: string }) {
  return <Badge tone="info">{archetype.replace(/_/g, " ")}</Badge>;
}

const OUTCOME_TONE: Record<string, Tone> = {
  up_big: "positive",
  up: "positive",
  flat: "neutral",
  down: "negative",
  rug: "negative",
  unknown: "neutral",
};

const OUTCOME_LABELS: Record<string, string> = {
  up_big: "Up big",
  up: "Up",
  flat: "Flat",
  down: "Down",
  rug: "Rug",
  unknown: "Unknown",
};

export function LaunchOutcomeBadge({ outcome }: { outcome: string }) {
  return <Badge tone={OUTCOME_TONE[outcome] ?? "neutral"}>{OUTCOME_LABELS[outcome] ?? outcome}</Badge>;
}

export function DataSourceBadge({ mode }: { mode: string }) {
  const live = mode === "live";
  return <Badge tone={live ? "positive" : "warning"}>{live ? "Live providers" : "Synthetic fixture"}</Badge>;
}
