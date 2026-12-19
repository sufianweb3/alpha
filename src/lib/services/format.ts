/**
 * Display formatting helpers shared by services and UI. All inputs are fixed-point decimal
 * strings or micro-USD strings; no business logic lives here.
 */

export function formatUnits(raw: string | bigint | null | undefined, decimals: number, maxDp = 6): string {
  if (raw === null || raw === undefined) return "0";
  try {
    const value = typeof raw === "bigint" ? raw : BigInt(raw);
    const negative = value < 0n;
    const abs = negative ? -value : value;
    const base = 10n ** BigInt(decimals);
    const whole = abs / base;
    const frac = abs % base;
    let fracStr = frac.toString().padStart(decimals, "0").slice(0, Math.max(0, maxDp));
    fracStr = fracStr.replace(/0+$/, "");
    const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    const out = fracStr.length > 0 ? `${wholeStr}.${fracStr}` : wholeStr;
    return negative && (whole > 0n || frac > 0n) ? `-${out}` : out;
  } catch {
    return "0";
  }
}

export function formatTokenAmount(raw: string | null | undefined, decimals: number, compact = false): string {
  if (raw === null || raw === undefined || raw === "") return "—";
  try {
    const v = Number(raw) / 10 ** decimals;
    if (!Number.isFinite(v)) return "—";
    if (compact) return formatCompactNumber(v);
    if (v >= 1_000_000) return formatCompactNumber(v);
    if (v >= 1) return v.toLocaleString("en-US", { maximumFractionDigits: 2 });
    if (v === 0) return "0";
    return v.toLocaleString("en-US", { maximumSignificantDigits: 4 });
  } catch {
    return "—";
  }
}

export function formatCompactNumber(v: number): string {
  const abs = Math.abs(v);
  const sign = v < 0 ? "-" : "";
  if (abs >= 1e12) return `${sign}${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`;
  if (abs >= 1) return `${sign}${abs.toFixed(2)}`;
  if (abs === 0) return "0";
  return `${sign}${abs.toPrecision(3)}`;
}

function toMicro(value: string | bigint | number | null | undefined): bigint | null {
  if (value === null || value === undefined || value === "") return null;
  try {
    if (typeof value === "bigint") return value;
    if (typeof value === "number") return Number.isFinite(value) ? BigInt(Math.round(value)) : null;
    return BigInt(value);
  } catch {
    return null;
  }
}

/** Format a micro-USD value (string, bigint, or numeric micro-USD) as "$1,234.56" / "-$1,234.56". */
export function formatUsdMicro(
  value: string | bigint | number | null | undefined,
  options: { dp?: number; sign?: boolean; compact?: boolean; placeholder?: string } = {},
): string {
  const micro = toMicro(value);
  if (micro === null) return options.placeholder ?? "—";
  if (options.compact) {
    const n = Number(micro) / 1e6;
    const abs = Math.abs(n);
    const sign = n < 0 ? "-" : options.sign && n > 0 ? "+" : "";
    if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
    if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
    if (abs >= 1) return `${sign}$${abs.toFixed(2)}`;
    if (abs === 0) return "$0";
    return `${sign}$${abs.toFixed(4)}`;
  }
  const dp = options.dp ?? 2;
  const negative = micro < 0n;
  const abs = negative ? -micro : micro;
  const base = 1_000_000n;
  const whole = abs / base;
  const frac = abs % base;
  const fracStr = frac.toString().padStart(6, "0").slice(0, dp);
  const body = `$${whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${dp > 0 ? `.${fracStr}` : ""}`;
  if (negative) return `-${body}`;
  return options.sign && abs > 0n ? `+${body}` : body;
}

/** Format a number that represents a percentage (e.g. 12.34 => "12.34%"). */
export function formatPct(
  value: number | null | undefined,
  options: { dp?: number; sign?: boolean; placeholder?: string } = {},
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return options.placeholder ?? "—";
  const dp = options.dp ?? 2;
  const sign = value > 0 && options.sign ? "+" : "";
  return `${sign}${value.toFixed(dp)}%`;
}

/** Format a 0..1 ratio as a percentage. */
export function formatRate(value: number | null | undefined, dp = 1, placeholder = "—"): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return placeholder;
  return `${(value * 100).toFixed(dp)}%`;
}

export function formatMultiple(value: number | null | undefined, dp = 2, placeholder = "—"): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return placeholder;
  return `${value.toFixed(dp)}×`;
}

export function formatDuration(seconds: number | null | undefined, placeholder = "—"): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return placeholder;
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  return `${d}d ${h}h`;
}

export function formatCompactDuration(seconds: number | null | undefined, placeholder = "—"): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return placeholder;
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86_400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86_400)}d`;
}

export function shortAddress(address: string, chars = 4): string {
  if (address.length <= chars * 2 + 1) return address;
  return `${address.slice(0, chars)}…${address.slice(-chars)}`;
}

export function tsToIso(ts: number | null | undefined): string | null {
  if (ts === null || ts === undefined || !Number.isFinite(ts)) return null;
  return new Date(ts * 1000).toISOString();
}

export function formatDateTime(ts: number | string | Date | null | undefined, options: { seconds?: boolean } = {}): string {
  if (ts === null || ts === undefined) return "—";
  const d = ts instanceof Date ? ts : typeof ts === "string" ? new Date(ts) : new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return "—";
  const iso = d.toISOString();
  return options.seconds ? `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC` : `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

export function formatDate(ts: number | string | Date | null | undefined): string {
  if (ts === null || ts === undefined) return "—";
  const d = ts instanceof Date ? ts : typeof ts === "string" ? new Date(ts) : new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toISOString().slice(0, 10);
}

export function formatRelativeTime(ts: number | string | Date | null | undefined, nowSec?: number): string {
  if (ts === null || ts === undefined) return "—";
  const sec = ts instanceof Date ? Math.floor(ts.getTime() / 1000) : typeof ts === "string" ? Math.floor(new Date(ts).getTime() / 1000) : ts;
  if (!Number.isFinite(sec)) return "—";
  const now = nowSec ?? Math.floor(Date.now() / 1000);
  const diff = now - sec;
  if (Math.abs(diff) < 45) return "just now";
  const future = diff < 0;
  const abs = Math.abs(diff);
  const unit = abs < 3600 ? ["min", 60] : abs < 86_400 ? ["hr", 3600] : abs < 2_592_000 ? ["day", 86_400] : ["mo", 2_592_000];
  const n = Math.round(abs / (unit[1] as number));
  return `${future ? "in " : ""}${n} ${unit[0]}${n === 1 ? "" : "s"}${future ? "" : " ago"}`;
}

export function bpsToPct(bps: number): number {
  return bps / 100;
}

export function formatBps(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`;
}

/** Join class names, dropping falsy values. */
export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

export function scoreTone(score: number | null | undefined): "positive" | "info" | "warning" | "negative" | "neutral" {
  if (score === null || score === undefined) return "neutral";
  if (score >= 75) return "positive";
  if (score >= 55) return "info";
  if (score >= 35) return "warning";
  return "negative";
}

export function pnlTone(value: number | bigint | string | null | undefined): "positive" | "negative" | "neutral" {
  if (value === null || value === undefined) return "neutral";
  try {
    const v = typeof value === "bigint" ? value : BigInt(value);
    return v > 0n ? "positive" : v < 0n ? "negative" : "neutral";
  } catch {
    return "neutral";
  }
}
