import Link from "next/link";
import type { ReactNode } from "react";

export type Tone = "neutral" | "positive" | "info" | "warning" | "negative";

const toneText: Record<Tone, string> = {
  neutral: "text-muted",
  positive: "text-positive",
  info: "text-info",
  warning: "text-warning",
  negative: "text-negative",
};

const toneBadge: Record<Tone, string> = {
  neutral: "border-line bg-elevated/60 text-muted",
  positive: "border-positive/30 bg-positive/10 text-positive",
  info: "border-info/30 bg-info/10 text-info",
  warning: "border-warning/35 bg-warning/10 text-warning",
  negative: "border-negative/35 bg-negative/10 text-negative",
};

export function toneTextClass(tone: Tone): string {
  return toneText[tone];
}

export function Card({
  children,
  title,
  subtitle,
  right,
  className = "",
  id,
  padded = true,
}: {
  children: ReactNode;
  title?: ReactNode;
  subtitle?: ReactNode;
  right?: ReactNode;
  className?: string;
  id?: string;
  padded?: boolean;
}) {
  return (
    <section id={id} className={`border border-line bg-surface rounded-lg ${className}`}>
      {(title || right) && (
        <header className="flex items-start justify-between gap-3 px-4 pt-3.5 pb-2.5">
          <div className="min-w-0">
            {title && <h2 className="text-[13px] font-semibold tracking-tight text-ink">{title}</h2>}
            {subtitle && <p className="text-[11.5px] text-muted mt-0.5 leading-snug">{subtitle}</p>}
          </div>
          {right && <div className="shrink-0 flex items-center gap-2">{right}</div>}
        </header>
      )}
      <div className={padded ? "px-4 pb-4" : ""}>{children}</div>
    </section>
  );
}

export function PageHeader({
  eyebrow,
  title,
  subtitle,
  right,
}: {
  eyebrow?: string;
  title: string;
  subtitle?: ReactNode;
  right?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between mb-5">
      <div className="min-w-0">
        {eyebrow && <div className="label mb-1">{eyebrow}</div>}
        <h1 className="text-[22px] font-semibold tracking-tight leading-tight text-ink">{title}</h1>
        {subtitle && <p className="text-[12.5px] text-muted mt-1.5 max-w-3xl leading-relaxed">{subtitle}</p>}
      </div>
      {right && <div className="flex flex-wrap items-center gap-2 shrink-0">{right}</div>}
    </div>
  );
}

export function Badge({
  children,
  tone = "neutral",
  title,
  className = "",
}: {
  children: ReactNode;
  tone?: Tone;
  title?: string;
  className?: string;
}) {
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-[1px] text-[10.5px] font-medium leading-4 whitespace-nowrap ${toneBadge[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function Stat({
  label,
  value,
  sub,
  tone = "neutral",
  className = "",
}: {
  label: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  tone?: Tone;
  className?: string;
}) {
  return (
    <div className={`border border-line bg-surface rounded-lg px-3.5 py-3 min-w-0 ${className}`}>
      <div className="label">{label}</div>
      <div className={`num text-[17px] font-semibold mt-1 leading-tight truncate ${tone === "neutral" ? "text-ink" : toneText[tone]}`}>{value}</div>
      {sub && <div className="text-[11px] text-muted mt-0.5 leading-snug">{sub}</div>}
    </div>
  );
}

export function ScorePill({ score, suffix = "" }: { score: number | null | undefined; suffix?: string }) {
  if (score === null || score === undefined) return <span className="num text-faint">—</span>;
  const tone: Tone = score >= 75 ? "positive" : score >= 55 ? "info" : score >= 35 ? "warning" : "negative";
  return (
    <span className={`num inline-flex items-center rounded px-1.5 py-0.5 text-[12px] font-semibold border ${toneBadge[tone]}`}>
      {Math.round(score)}
      {suffix}
    </span>
  );
}

export function toneForScore(score: number | null | undefined): Tone {
  if (score === null || score === undefined) return "neutral";
  return score >= 75 ? "positive" : score >= 55 ? "info" : score >= 35 ? "warning" : "negative";
}

export function ScoreBar({ score, showValue = true }: { score: number | null | undefined; showValue?: boolean }) {
  const v = score === null || score === undefined ? 0 : Math.max(0, Math.min(100, score));
  const tone = toneForScore(score);
  const bg: Record<Tone, string> = {
    neutral: "bg-faint",
    positive: "bg-positive",
    info: "bg-info",
    warning: "bg-warning",
    negative: "bg-negative",
  };
  return (
    <div className="flex items-center gap-2 min-w-[110px]">
      <div className="h-[5px] flex-1 rounded-full bg-elevated overflow-hidden">
        <div className={`h-full rounded-full ${bg[tone]}`} style={{ width: `${v}%` }} />
      </div>
      {showValue && <span className="num text-[11.5px] w-7 text-right text-ink">{score === null || score === undefined ? "—" : Math.round(score)}</span>}
    </div>
  );
}

export function Notice({
  tone = "info",
  title,
  children,
  className = "",
}: {
  tone?: Tone;
  title?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const border: Record<Tone, string> = {
    neutral: "border-line",
    positive: "border-positive/25",
    info: "border-info/25",
    warning: "border-warning/30",
    negative: "border-negative/30",
  };
  return (
    <div className={`rounded-md border ${border[tone]} bg-surface px-3.5 py-2.5 text-[12px] leading-relaxed ${className}`}>
      {title && <div className={`font-semibold mb-0.5 ${tone === "neutral" ? "text-ink" : toneText[tone]}`}>{title}</div>}
      <div className="text-muted">{children}</div>
    </div>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="border border-dashed border-line rounded-lg px-5 py-8 text-center bg-surface/40">
      <div className="text-[13px] font-semibold text-ink">{title}</div>
      {children && <div className="text-[12px] text-muted mt-1.5 max-w-xl mx-auto leading-relaxed">{children}</div>}
      {action && <div className="mt-3.5 flex justify-center gap-2">{action}</div>}
    </div>
  );
}

export function Divider({ className = "" }: { className?: string }) {
  return <div className={`h-px bg-line ${className}`} />;
}

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  empty,
  rowClassName,
  compact = false,
}: {
  columns: Array<{
    key: string;
    header: ReactNode;
    align?: "left" | "right" | "center";
    className?: string;
    render: (row: T, index: number) => ReactNode;
  }>;
  rows: T[];
  rowKey: (row: T, index: number) => string;
  empty?: ReactNode;
  rowClassName?: (row: T, index: number) => string;
  compact?: boolean;
}) {
  if (rows.length === 0) return <>{empty ?? null}</>;
  const alignCls = (a?: string) => (a === "right" ? "text-right" : a === "center" ? "text-center" : "text-left");
  return (
    <div className="overflow-x-auto scroll-thin -mx-4 px-4">
      <table className="w-full min-w-max text-[12px]">
        <thead>
          <tr className="border-b border-line">
            {columns.map((c) => (
              <th
                key={c.key}
                className={`label font-semibold py-2 pr-4 whitespace-nowrap ${alignCls(c.align)} ${c.className ?? ""}`}
              >
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={rowKey(row, i)} className={`border-b border-line-soft last:border-0 hover:bg-elevated/40 ${rowClassName?.(row, i) ?? ""}`}>
              {columns.map((c) => (
                <td
                  key={c.key}
                  className={`${compact ? "py-1.5" : "py-2"} pr-4 align-top whitespace-nowrap ${alignCls(c.align)} ${c.className ?? ""}`}
                >
                  {c.render(row, i)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Tabs({
  tabs,
  className = "",
}: {
  tabs: Array<{ href: string; label: string; active: boolean; count?: number | string }>;
  className?: string;
}) {
  return (
    <nav className={`flex items-center gap-0.5 overflow-x-auto scroll-thin border-b border-line ${className}`}>
      {tabs.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          scroll={false}
          className={`px-3 py-2 text-[12px] font-medium border-b-2 -mb-px whitespace-nowrap transition-colors ${
            t.active ? "border-info text-ink" : "border-transparent text-muted hover:text-ink"
          }`}
        >
          {t.label}
          {t.count !== undefined && <span className="num ml-1.5 text-[10.5px] text-faint">{t.count}</span>}
        </Link>
      ))}
    </nav>
  );
}

export function Methodology({
  items,
  limitations,
  title = "Methodology & limitations",
  notes,
}: {
  items: string[];
  limitations?: string[];
  title?: string;
  notes?: string[];
}) {
  return (
    <details className="group border border-line bg-surface rounded-lg px-4 py-3 text-[12px]">
      <summary className="cursor-pointer select-none list-none flex items-center justify-between gap-3 text-muted hover:text-ink">
        <span className="font-medium">{title}</span>
        <span className="text-faint text-[11px] group-open:hidden">Show</span>
        <span className="text-faint text-[11px] hidden group-open:inline">Hide</span>
      </summary>
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <div>
          <div className="label mb-1.5">How this is computed</div>
          <ul className="space-y-1.5 text-muted leading-relaxed">
            {items.map((t, i) => (
              <li key={i} className="flex gap-2">
                <span className="text-faint num text-[10px] mt-1">{String(i + 1).padStart(2, "0")}</span>
                <span>{t}</span>
              </li>
            ))}
          </ul>
        </div>
        {(limitations?.length || notes?.length) && (
          <div>
            <div className="label mb-1.5">Limitations & disclaimers</div>
            <ul className="space-y-1.5 text-muted leading-relaxed">
              {(limitations ?? []).map((t, i) => (
                <li key={i} className="flex gap-2">
                  <span className="text-warning/70 mt-[3px] text-[9px]">▲</span>
                  <span>{t}</span>
                </li>
              ))}
              {(notes ?? []).map((t, i) => (
                <li key={`n${i}`} className="flex gap-2">
                  <span className="text-faint mt-[3px] text-[9px]">●</span>
                  <span>{t}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </details>
  );
}

export function FreshnessBadge({
  freshness,
  compact = false,
}: {
  freshness: {
    status: string;
    ageSeconds: number | null;
    computedAtIso: string | null;
    dataSource: string | null;
  };
  compact?: boolean;
}) {
  const tone: Tone = freshness.status === "fresh" ? "positive" : freshness.status === "aging" ? "warning" : freshness.status === "stale" ? "negative" : "neutral";
  const label = freshness.status === "fresh" ? "Fresh" : freshness.status === "aging" ? "Aging" : freshness.status === "stale" ? "Stale" : "Unknown freshness";
  const age =
    freshness.ageSeconds === null
      ? ""
      : freshness.ageSeconds < 60
        ? `${freshness.ageSeconds}s ago`
        : freshness.ageSeconds < 3600
          ? `${Math.round(freshness.ageSeconds / 60)}m ago`
          : freshness.ageSeconds < 86_400
            ? `${Math.round(freshness.ageSeconds / 3600)}h ago`
            : `${Math.round(freshness.ageSeconds / 86_400)}d ago`;
  return (
    <Badge tone={tone} title={`Computed ${freshness.computedAtIso ?? "never"}${freshness.dataSource ? ` from ${freshness.dataSource}` : ""}`}>
      <span className="w-1.5 h-1.5 rounded-full bg-current inline-block" />
      {compact ? `${label}${age ? ` · ${age}` : ""}` : `${label}${age ? ` · ${age}` : ""}`}
    </Badge>
  );
}

export function CoverageBadge({ pct, label = "Coverage" }: { pct: number | null | undefined; label?: string }) {
  if (pct === null || pct === undefined) return <Badge tone="neutral">{label} unknown</Badge>;
  const tone: Tone = pct >= 90 ? "positive" : pct >= 70 ? "info" : pct >= 50 ? "warning" : "negative";
  return (
    <Badge tone={tone}>
      {label} {Math.round(pct)}%
    </Badge>
  );
}

export function Fmt({ children, tone = "neutral", className = "" }: { children: ReactNode; tone?: Tone; className?: string }) {
  return <span className={`num ${tone === "neutral" ? "" : toneText[tone]} ${className}`}>{children}</span>;
}

export function PnlText({ value, children, signed = false }: { value: number | bigint | string | null | undefined; children: ReactNode; signed?: boolean }) {
  let v: bigint | null = null;
  try {
    v = value === null || value === undefined ? null : typeof value === "bigint" ? value : BigInt(value);
  } catch {
    v = null;
  }
  const tone: Tone = v === null ? "neutral" : v > 0n ? "positive" : v < 0n ? "negative" : "neutral";
  void signed;
  return <span className={`num ${toneText[tone]}`}>{children}</span>;
}

export function InlineLink({ href, children, className = "" }: { href: string; children: ReactNode; className?: string }) {
  return (
    <Link href={href} className={`text-info hover:underline underline-offset-2 ${className}`}>
      {children}
    </Link>
  );
}

export function KV({ k, v, mono = false }: { k: ReactNode; v: ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5 border-b border-line-soft last:border-0">
      <span className="text-[11.5px] text-muted">{k}</span>
      <span className={`text-[12px] text-ink text-right ${mono ? "num" : ""}`}>{v}</span>
    </div>
  );
}
