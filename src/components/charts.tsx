import type { ReactNode } from "react";

const AXIS = "#6c727c";
const GRID = "#1f2226";

export interface ChartPoint {
  ts: number;
  value: number;
}

function niceTicks(min: number, max: number, count = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0];
  if (min === max) return [min];
  const span = max - min;
  const rawStep = span / Math.max(1, count);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const step = (norm >= 5 ? 10 : norm >= 2 ? 5 : norm >= 1 ? 2 : 1) * mag;
  const start = Math.ceil(min / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= max + step * 0.001; v += step) ticks.push(Number(v.toFixed(10)));
  return ticks;
}

/**
 * Line / area chart with explicit metric label, units and time range caption. All data comes
 * from persisted snapshots; this component only draws it.
 */
export function LineChart({
  points,
  height = 190,
  yFormat = (v) => v.toFixed(0),
  xFormat = (ts) => new Date(ts * 1000).toISOString().slice(5, 10),
  color = "var(--color-info)",
  fill = "rgba(192,232,249,0.10)",
  title,
  rangeLabel,
  emptyLabel = "No data points for this range yet.",
  baseline,
}: {
  points: ChartPoint[];
  height?: number;
  yFormat?: (v: number) => string;
  xFormat?: (ts: number) => string;
  color?: string;
  fill?: string;
  title?: ReactNode;
  rangeLabel?: string;
  emptyLabel?: string;
  baseline?: number;
}) {
  const W = 680;
  const H = height;
  const padL = 54;
  const padR = 10;
  const padT = 12;
  const padB = 22;
  const usable = points.filter((p) => Number.isFinite(p.ts) && Number.isFinite(p.value));
  if (usable.length === 0) {
    return (
      <div className="border border-dashed border-line rounded-md px-4 py-8 text-center text-[12px] text-muted">{emptyLabel}</div>
    );
  }
  const sorted = [...usable].sort((a, b) => a.ts - b.ts);
  const values = sorted.map((p) => p.value);
  const dataMin = Math.min(...values);
  const dataMax = Math.max(...values);
  const lo = baseline !== undefined ? Math.min(dataMin, baseline) : dataMin;
  const hi = baseline !== undefined ? Math.max(dataMax, baseline) : dataMax;
  const pad = hi === lo ? Math.max(1, Math.abs(hi) * 0.1) : (hi - lo) * 0.08;
  const min = lo - pad;
  const max = hi + pad;
  const t0 = sorted[0]!.ts;
  const t1 = sorted[sorted.length - 1]!.ts;
  const x = (ts: number) => padL + (t1 === t0 ? 0.5 : (ts - t0) / (t1 - t0)) * (W - padL - padR);
  const y = (v: number) => padT + (1 - (v - min) / (max - min)) * (H - padT - padB);
  const linePath = sorted.map((p, i) => `${i === 0 ? "M" : "L"}${x(p.ts).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const areaPath = `${linePath} L${x(sorted[sorted.length - 1]!.ts).toFixed(1)},${(H - padB).toFixed(1)} L${x(sorted[0]!.ts).toFixed(1)},${(H - padB).toFixed(1)} Z`;
  const ticks = niceTicks(min, max, 4);
  const xTickCount = Math.min(5, Math.max(2, sorted.length));
  const xTicks: number[] = [];
  for (let i = 0; i < xTickCount; i++) xTicks.push(t0 + ((t1 - t0) * i) / (xTickCount - 1));

  return (
    <figure className="min-w-0">
      {(title || rangeLabel) && (
        <figcaption className="flex items-baseline justify-between gap-3 mb-1.5">
          {title && <span className="text-[11.5px] text-muted">{title}</span>}
          {rangeLabel && <span className="label">{rangeLabel}</span>}
        </figcaption>
      )}
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto block" role="img" aria-label={typeof title === "string" ? title : "Line chart"}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} stroke={GRID} strokeWidth={1} />
            <text x={padL - 7} y={y(t) + 3} textAnchor="end" fontSize={9.5} fill={AXIS} fontFamily="ui-monospace, monospace">
              {yFormat(t)}
            </text>
          </g>
        ))}
        {baseline !== undefined && baseline >= min && baseline <= max && (
          <line x1={padL} x2={W - padR} y1={y(baseline)} y2={y(baseline)} stroke="#3a3f46" strokeDasharray="3 3" strokeWidth={1} />
        )}
        <path d={areaPath} fill={fill} />
        <path d={linePath} fill="none" stroke={color} strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" />
        {sorted.length <= 40 &&
          sorted.map((p, i) => <circle key={i} cx={x(p.ts)} cy={y(p.value)} r={2.1} fill="#0b0c0e" stroke={color} strokeWidth={1.3} />)}
        {xTicks.map((t, i) => (
          <text
            key={i}
            x={x(t)}
            y={H - 6}
            textAnchor={i === 0 ? "start" : i === xTicks.length - 1 ? "end" : "middle"}
            fontSize={9.5}
            fill={AXIS}
            fontFamily="ui-monospace, monospace"
          >
            {xFormat(t)}
          </text>
        ))}
      </svg>
    </figure>
  );
}

export function HBars({
  items,
  format = (v) => v.toFixed(1),
  emptyLabel = "Nothing to show.",
  maxRows = 12,
}: {
  items: Array<{ label: ReactNode; value: number; sub?: ReactNode; tone?: "positive" | "negative" | "info" | "neutral"; title?: string }>;
  format?: (v: number) => string;
  emptyLabel?: string;
  maxRows?: number;
}) {
  if (items.length === 0) return <div className="text-[12px] text-muted py-4 text-center border border-dashed border-line rounded-md">{emptyLabel}</div>;
  const shown = items.slice(0, maxRows);
  const maxAbs = Math.max(...shown.map((i) => Math.abs(i.value)), 1e-9);
  const colorOf = (tone?: string, value?: number) => {
    if (tone === "positive") return "bg-positive";
    if (tone === "negative") return "bg-negative";
    if (tone === "info") return "bg-info";
    if (tone === "neutral") return "bg-faint";
    return (value ?? 0) >= 0 ? "bg-positive" : "bg-negative";
  };
  return (
    <ul className="space-y-1.5">
      {shown.map((item, i) => (
        <li key={i} title={item.title} className="grid grid-cols-[minmax(64px,120px)_1fr_auto] items-center gap-2.5">
          <span className="text-[11.5px] text-muted truncate">{item.label}</span>
          <span className="h-[7px] bg-elevated rounded-sm overflow-hidden relative">
            <span
              className={`absolute inset-y-0 left-0 rounded-sm ${colorOf(item.tone, item.value)}`}
              style={{ width: `${Math.max(2, (Math.abs(item.value) / maxAbs) * 100)}%` }}
            />
          </span>
          <span className="num text-[11.5px] text-right min-w-[64px]">
            {format(item.value)}
            {item.sub && <span className="text-faint ml-1.5 text-[10.5px]">{item.sub}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function ScoreRing({ score, size = 72, label }: { score: number; size?: number; label?: string }) {
  const r = (size - 8) / 2;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, score));
  const color = clamped >= 75 ? "var(--color-positive)" : clamped >= 55 ? "var(--color-info)" : clamped >= 35 ? "var(--color-warning)" : "var(--color-negative)";
  return (
    <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#23262b" strokeWidth={5} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={5} strokeLinecap="round" strokeDasharray={`${(clamped / 100) * c} ${c}`} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="num text-[18px] font-semibold leading-none">{Math.round(clamped)}</span>
        {label && <span className="label text-[8.5px] mt-0.5">{label}</span>}
      </div>
    </div>
  );
}
