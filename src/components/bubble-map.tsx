"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Download, Loader2, Maximize2, Minus, Plus, Search, X } from "lucide-react";
import type { GraphData, GraphEdge, GraphNode } from "@/lib/domain/types";
import { formatDateTime, formatUsdMicro, shortAddress } from "@/lib/services/format";

const W = 1000;
const H = 680;

const EDGE_TYPE_LABELS: Record<string, string> = {
  sol_funding: "SOL funding",
  token_transfer: "Token transfer",
  shared_funder: "Shared funder",
  common_destination: "Common destination",
  same_launch: "Same launch",
  synchronized_activity: "Synchronized activity",
  liquidity_interaction: "Liquidity interaction",
  program_interaction: "Program interaction",
  swap: "Swap (focal)",
  cluster_member: "Cluster membership",
};

const DIRECTED_TYPES = new Set(["sol_funding", "token_transfer", "common_destination"]);

const KIND_COLORS: Record<GraphNode["kind"], string> = {
  wallet: "#a0a6af",
  cluster: "#c0e8f9",
  token: "#ffd166",
  funder: "#ffd166",
};

function toneColor(score: number | null | undefined): string {
  if (score === null || score === undefined) return "#a0a6af";
  if (score >= 75) return "#cbff8c";
  if (score >= 55) return "#c0e8f9";
  if (score >= 35) return "#ffd166";
  return "#ff6b6b";
}

function hash01(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100000) / 100000;
}

interface Pos {
  x: number;
  y: number;
}

/**
 * Deterministic layout: BFS hop rings from the focal wallet, evenly spread by hash, then a
 * bounded spring/repulsion refinement. No randomness — the same graph always renders the same.
 */
function computeLayout(nodes: GraphNode[], edges: GraphEdge[], focal: string): Map<string, Pos> {
  const ids = new Set(nodes.map((n) => n.id));
  const adj = new Map<string, string[]>();
  for (const id of ids) adj.set(id, []);
  for (const e of edges) {
    if (!ids.has(e.from) || !ids.has(e.to)) continue;
    adj.get(e.from)!.push(e.to);
    adj.get(e.to)!.push(e.from);
  }
  const hop = new Map<string, number>();
  if (ids.has(focal)) {
    hop.set(focal, 0);
    const queue = [focal];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const d = hop.get(cur)!;
      if (d >= 3) continue;
      for (const nxt of adj.get(cur) ?? []) {
        if (!hop.has(nxt)) {
          hop.set(nxt, d + 1);
          queue.push(nxt);
        }
      }
    }
  }
  const rings = new Map<number, string[]>();
  for (const n of nodes) {
    const d = hop.get(n.id) ?? 2;
    if (!rings.has(d)) rings.set(d, []);
    rings.get(d)!.push(n.id);
  }
  const pos = new Map<string, Pos>();
  const cx = W / 2;
  const cy = H / 2;
  const ringRadius = [0, 120, 245, 300];
  for (const [d, list] of rings) {
    const sorted = [...list].sort((a, b) => hash01(a) - hash01(b));
    const r = ringRadius[Math.min(d, ringRadius.length - 1)]!;
    const n = sorted.length;
    sorted.forEach((id, i) => {
      if (id === focal) {
        pos.set(id, { x: cx, y: cy });
        return;
      }
      const angle = (i / Math.max(1, n)) * Math.PI * 2 + (hash01(id) - 0.5) * 0.5;
      const jitter = 0.86 + hash01(`${id}:r`) * 0.28;
      pos.set(id, { x: cx + Math.cos(angle) * r * jitter, y: cy + Math.sin(angle) * r * 0.82 * jitter });
    });
  }
  // Spring / repulsion refinement (bounded iterations, deterministic order).
  const arr = [...pos.keys()];
  const springs = edges.filter((e) => pos.has(e.from) && pos.has(e.to) && e.from !== e.to);
  for (let iter = 0; iter < 90; iter++) {
    const alpha = 0.28 * (1 - iter / 95);
    const force = new Map<string, Pos>();
    for (const id of arr) force.set(id, { x: 0, y: 0 });
    for (let i = 0; i < arr.length; i++) {
      const a = arr[i]!;
      const pa = pos.get(a)!;
      for (let j = i + 1; j < arr.length; j++) {
        const b = arr[j]!;
        const pb = pos.get(b)!;
        let dx = pa.x - pb.x;
        let dy = pa.y - pb.y;
        let dist2 = dx * dx + dy * dy;
        if (dist2 < 1) {
          dx = hash01(a + b) - 0.5;
          dy = hash01(b + a) - 0.5;
          dist2 = 0.5;
        }
        const dist = Math.sqrt(dist2);
        const repel = 5200 / dist2;
        const fx = (dx / dist) * repel;
        const fy = (dy / dist) * repel;
        const fa = force.get(a)!;
        const fb = force.get(b)!;
        fa.x += fx;
        fa.y += fy;
        fb.x -= fx;
        fb.y -= fy;
      }
    }
    for (const s of springs) {
      const pa = pos.get(s.from)!;
      const pb = pos.get(s.to)!;
      const dx = pb.x - pa.x;
      const dy = pb.y - pa.y;
      const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
      const target = s.type === "cluster_member" ? 88 : s.type === "swap" ? 120 : 135;
      const k = 0.045 * (dist - target);
      const fx = (dx / dist) * k;
      const fy = (dy / dist) * k;
      const fa = force.get(s.from)!;
      const fb = force.get(s.to)!;
      fa.x += fx;
      fa.y += fy;
      fb.x -= fx;
      fb.y -= fy;
    }
    for (const id of arr) {
      if (id === focal) continue;
      const p = pos.get(id)!;
      const f = force.get(id)!;
      // Weak gravity toward centre keeps disconnected components on screen.
      const gx = (cx - p.x) * 0.004;
      const gy = (cy - p.y) * 0.004;
      p.x = Math.max(50, Math.min(W - 50, p.x + (f.x + gx) * alpha));
      p.y = Math.max(40, Math.min(H - 45, p.y + (f.y + gy) * alpha));
    }
  }
  return pos;
}

function mergeGraphs(base: GraphData, extra: GraphData | null): GraphData {
  if (!extra) return base;
  const nodes = new Map<string, GraphNode>();
  for (const n of base.nodes) nodes.set(n.id, n);
  for (const n of extra.nodes) if (!nodes.has(n.id)) nodes.set(n.id, n);
  const edges = new Map<string, GraphEdge>();
  for (const e of base.edges) edges.set(e.id, e);
  for (const e of extra.edges) if (!edges.has(e.id)) edges.set(e.id, e);
  const clusters = new Map<string, GraphData["clusters"][number]>();
  for (const c of [...base.clusters, ...extra.clusters]) clusters.set(c.id, c);
  return { nodes: [...nodes.values()], edges: [...edges.values()], clusters: [...clusters.values()] };
}

export function BubbleMap({ focal, focalLabel, initial, initialDepth }: { focal: string; focalLabel: string; initial: GraphData; initialDepth: 1 | 2 }) {
  const [extra, setExtra] = useState<GraphData | null>(null);
  const [depth, setDepth] = useState<1 | 2>(initialDepth);
  const [fetching, setFetching] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [edgeTypes, setEdgeTypes] = useState<Set<string>>(new Set(Object.keys(EDGE_TYPE_LABELS)));
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [minValueUsd, setMinValueUsd] = useState("");
  const [hideDust, setHideDust] = useState(false);
  const [hideLowConfidence, setHideLowConfidence] = useState(false);
  const [sizeBy, setSizeBy] = useState<"score" | "volume" | "degree">("score");
  const [transform, setTransform] = useState({ k: 1, tx: 0, ty: 0 });
  const [hover, setHover] = useState<{ x: number; y: number; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);

  const data = useMemo(() => mergeGraphs(initial, extra), [initial, extra]);
  const nodeById = useMemo(() => new Map(data.nodes.map((n) => [n.id, n])), [data.nodes]);

  const clusterOfWallet = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of data.clusters) for (const w of c.members) m.set(w, c.id);
    return m;
  }, [data.clusters]);

  // Structural graph after collapsing clusters: member wallets of a collapsed cluster are hidden (focal stays).
  const structural = useMemo(() => {
    const hidden = new Set<string>();
    for (const c of data.clusters) {
      if (!collapsed.has(c.id)) continue;
      for (const w of c.members) if (w !== focal) hidden.add(w);
    }
    const nodes = data.nodes.filter((n) => !hidden.has(n.id));
    const nodeIds = new Set(nodes.map((n) => n.id));
    const edges = data.edges.filter((e) => nodeIds.has(e.from) && nodeIds.has(e.to));
    return { nodes, edges };
  }, [data, collapsed, focal]);

  const layout = useMemo(() => computeLayout(structural.nodes, structural.edges, focal), [structural, focal]);

  const nowTs = Math.floor(Date.now() / 1000);
  const fromTs = fromDate ? Math.floor(new Date(`${fromDate}T00:00:00Z`).getTime() / 1000) : null;
  const toTs = toDate ? Math.floor(new Date(`${toDate}T23:59:59Z`).getTime() / 1000) : null;
  const minValueMicro = minValueUsd.trim() !== "" && Number.isFinite(Number(minValueUsd)) ? Math.max(0, Number(minValueUsd)) * 1e6 : null;

  const visibleEdges = useMemo(() => {
    return structural.edges.filter((e) => {
      if (!edgeTypes.has(e.type)) return false;
      if (hideLowConfidence && e.basis === "inferred" && e.confidence === "low") return false;
      let value = 0;
      try {
        value = Number(BigInt(e.valueMicro || "0"));
      } catch {
        value = 0;
      }
      if (value > 0) {
        if (hideDust && value < 100 * 1e6) return false;
        if (minValueMicro !== null && value < minValueMicro) return false;
        if (fromTs !== null && (e.lastTs === null || e.lastTs < fromTs)) return false;
        if (toTs !== null && (e.firstTs === null || e.firstTs > toTs)) return false;
      }
      return true;
    });
  }, [structural.edges, edgeTypes, hideLowConfidence, hideDust, minValueMicro, fromTs, toTs]);

  const visibleNodeIds = useMemo(() => {
    const incident = new Set<string>([focal]);
    for (const e of visibleEdges) {
      incident.add(e.from);
      incident.add(e.to);
    }
    const ids = new Set<string>();
    for (const n of structural.nodes) {
      const hasAnyStructuralEdge = structural.edges.some((e) => e.from === n.id || e.to === n.id);
      if (n.id === focal || incident.has(n.id) || !hasAnyStructuralEdge) ids.add(n.id);
    }
    return ids;
  }, [structural, visibleEdges, focal]);

  const visibleNodes = useMemo(() => structural.nodes.filter((n) => visibleNodeIds.has(n.id)), [structural.nodes, visibleNodeIds]);
  const hiddenEdgeCount = structural.edges.length - visibleEdges.length;

  const degree = useMemo(() => {
    const d = new Map<string, number>();
    for (const e of visibleEdges) {
      d.set(e.from, (d.get(e.from) ?? 0) + 1);
      d.set(e.to, (d.get(e.to) ?? 0) + 1);
    }
    return d;
  }, [visibleEdges]);

  const radiusOf = useCallback(
    (n: GraphNode): number => {
      const base = n.kind === "cluster" ? 15 : n.kind === "token" ? 8.5 : n.kind === "funder" ? 11 : 10;
      if (sizeBy === "score" && n.kind === "wallet") return base + ((n.score ?? 35) / 100) * 10;
      if (sizeBy === "volume") {
        const usd = Number(n.valueMicro ?? 0) / 1e6;
        return base + Math.min(13, Math.log10(Math.max(10, usd)) * 2.6);
      }
      if (sizeBy === "degree") return base + Math.min(12, (degree.get(n.id) ?? 0) * 0.9);
      return base;
    },
    [sizeBy, degree],
  );

  const searchMatches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return new Set<string>();
    const out = new Set<string>();
    for (const n of visibleNodes) {
      if (n.id.toLowerCase().includes(q) || n.label.toLowerCase().includes(q) || (n.sublabel ?? "").toLowerCase().includes(q)) out.add(n.id);
    }
    return out;
  }, [search, visibleNodes]);

  const edgeTypesPresent = useMemo(() => {
    const s = new Set<string>();
    for (const e of structural.edges) s.add(e.type);
    return Object.keys(EDGE_TYPE_LABELS).filter((t) => s.has(t));
  }, [structural.edges]);

  const selectNode = (id: string, additive: boolean) => {
    setSelected((prev) => {
      if (additive) {
        if (prev.includes(id)) return prev.filter((x) => x !== id);
        return [...prev, id].slice(-8);
      }
      return [id];
    });
  };

  const changeDepth = async (d: 1 | 2) => {
    if (d === depth) return;
    setFetching(true);
    setError(null);
    try {
      const res = await fetch(`/api/wallets/${focal}/graph?depth=${d}`);
      const json = await res.json();
      if (json.ok) {
        setExtra(json.data as GraphData);
        setDepth(d);
      } else setError(json.error?.message ?? "Could not load graph depth.");
    } catch {
      setError("Network error while loading graph depth. Retry is safe.");
    } finally {
      setFetching(false);
    }
  };

  const expandNode = async (node: GraphNode) => {
    if (node.kind !== "wallet" || node.id === focal || expanded.has(node.id)) return;
    setFetching(true);
    setError(null);
    try {
      const res = await fetch(`/api/wallets/${node.id}/graph?depth=1`);
      const json = await res.json();
      if (!json.ok) {
        setError(json.error?.message ?? "This wallet has not been scanned, so its neighborhood cannot be expanded.");
        return;
      }
      const g = json.data as GraphData;
      setExtra((prev) => mergeGraphs(prev ?? { nodes: [], edges: [], clusters: [] }, g));
      setExpanded((prev) => new Set(prev).add(node.id));
    } catch {
      setError("Network error while expanding the node. Retry is safe.");
    } finally {
      setFetching(false);
    }
  };

  const focusNode = (id: string) => {
    const p = layout.get(id);
    if (!p) return;
    const k = Math.max(transform.k, 1.35);
    setTransform({ k, tx: W / 2 - p.x * k, ty: H / 2 - p.y * k });
  };

  const resetView = () => setTransform({ k: 1, tx: 0, ty: 0 });

  // Wheel zoom (non-passive listener so preventDefault works).
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      const rect = svg.getBoundingClientRect();
      const px = ((ev.clientX - rect.left) / rect.width) * W;
      const py = ((ev.clientY - rect.top) / rect.height) * H;
      setTransform((t) => {
        const factor = ev.deltaY < 0 ? 1.12 : 0.89;
        const k = Math.max(0.3, Math.min(5, t.k * factor));
        const ratio = k / t.k;
        return { k, tx: px - (px - t.tx) * ratio, ty: py - (py - t.ty) * ratio };
      });
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, []);

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const target = e.target as Element;
    if (target.closest("[data-node-id]")) return;
    (e.currentTarget as SVGSVGElement).setPointerCapture(e.pointerId);
    dragRef.current = { x: e.clientX, y: e.clientY, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const scale = W / rect.width;
    const dx = (e.clientX - drag.x) * scale;
    const dy = (e.clientY - drag.y) * scale;
    if (Math.abs(dx) + Math.abs(dy) > 1.5) drag.moved = true;
    drag.x = e.clientX;
    drag.y = e.clientY;
    setTransform((t) => ({ ...t, tx: t.tx + dx, ty: t.ty + dy }));
  };
  const onPointerUp = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag && !drag.moved) setSelected([]);
  };

  const zoomBy = (factor: number) => {
    setTransform((t) => {
      const k = Math.max(0.3, Math.min(5, t.k * factor));
      const ratio = k / t.k;
      return { k, tx: W / 2 - (W / 2 - t.tx) * ratio, ty: H / 2 - (H / 2 - t.ty) * ratio };
    });
  };

  const exportJson = () => {
    const payload = {
      focalWallet: focal,
      exportedAt: new Date().toISOString(),
      dataSource: "see API meta (synthetic fixture or live providers)",
      filters: {
        depth,
        edgeTypes: [...edgeTypes],
        fromDate: fromDate || null,
        toDate: toDate || null,
        minValueUsd: minValueUsd || null,
        hideDust,
        hideLowConfidence,
        collapsedClusters: [...collapsed],
        expandedWallets: [...expanded],
      },
      nodes: visibleNodes,
      edges: visibleEdges,
    };
    download(`alpha-hunter-graph-${focal.slice(0, 8)}.json`, JSON.stringify(payload, null, 2), "application/json");
  };
  const exportCsv = () => {
    const header = ["edge_id", "type", "basis", "from", "from_label", "to", "to_label", "confidence", "observations", "value_micro_usd", "first_ts", "last_ts", "label"];
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [header.join(",")];
    for (const e of visibleEdges) {
      lines.push(
        [
          e.id,
          e.type,
          e.basis,
          e.from,
          nodeById.get(e.from)?.label ?? "",
          e.to,
          nodeById.get(e.to)?.label ?? "",
          e.confidence,
          e.observations,
          e.valueMicro,
          e.firstTs ?? "",
          e.lastTs ?? "",
          e.label,
        ]
          .map(esc)
          .join(","),
      );
    }
    download(`alpha-hunter-graph-${focal.slice(0, 8)}.csv`, lines.join("\n"), "text/csv");
  };

  const primaryId = selected.length > 0 ? selected[selected.length - 1]! : null;
  const primary = primaryId ? nodeById.get(primaryId) ?? null : null;
  const primaryEdges = primaryId ? visibleEdges.filter((e) => e.from === primaryId || e.to === primaryId) : [];
  const primaryIsCluster = primary?.kind === "cluster" && primary.id.startsWith("cluster:");
  const primaryClusterId = primaryIsCluster ? primary!.id.slice("cluster:".length) : null;

  const toggleSet = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, value: string) => {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      return next;
    });
  };

  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_330px]">
      <div className="border border-line bg-surface rounded-lg overflow-hidden min-w-0">
        {/* Toolbar */}
        <div className="p-3 border-b border-line space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 rounded border border-line bg-bg px-2 h-[30px] min-w-[170px] flex-1 max-w-[260px]">
              <Search size={12} className="text-faint" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && searchMatches.size > 0) {
                    const first = [...searchMatches][0]!;
                    selectNode(first, false);
                    focusNode(first);
                  }
                }}
                placeholder="Find node in graph…"
                className="!border-0 !bg-transparent !p-0 !min-h-0 flex-1 !text-[12px] !outline-none"
                aria-label="Search within graph"
              />
              {search && (
                <button type="button" onClick={() => setSearch("")} className="text-faint hover:text-ink cursor-pointer" aria-label="Clear graph search">
                  <X size={12} />
                </button>
              )}
            </div>
            <label className="flex items-center gap-1.5 text-[11.5px] text-muted">
              Depth
              <select value={depth} onChange={(e) => void changeDepth(Number(e.target.value) as 1 | 2)} disabled={fetching} className="!min-h-[30px]">
                <option value={1}>1-hop</option>
                <option value={2}>2-hop</option>
              </select>
            </label>
            <label className="flex items-center gap-1.5 text-[11.5px] text-muted">
              Node size
              <select value={sizeBy} onChange={(e) => setSizeBy(e.target.value as typeof sizeBy)} className="!min-h-[30px]">
                <option value="score">Score</option>
                <option value="volume">Value</option>
                <option value="degree">Activity</option>
              </select>
            </label>
            <div className="ml-auto flex items-center gap-1">
              {fetching && <Loader2 size={13} className="animate-spin text-info mr-1" />}
              <button type="button" onClick={() => zoomBy(1.2)} className="w-7 h-7 rounded border border-line bg-bg text-muted hover:text-ink inline-flex items-center justify-center cursor-pointer" title="Zoom in">
                <Plus size={13} />
              </button>
              <button type="button" onClick={() => zoomBy(0.83)} className="w-7 h-7 rounded border border-line bg-bg text-muted hover:text-ink inline-flex items-center justify-center cursor-pointer" title="Zoom out">
                <Minus size={13} />
              </button>
              <button type="button" onClick={resetView} className="w-7 h-7 rounded border border-line bg-bg text-muted hover:text-ink inline-flex items-center justify-center cursor-pointer" title="Reset zoom / pan">
                <Maximize2 size={12} />
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
            <div>
              <div className="label mb-1">Edge types</div>
              <div className="flex flex-wrap gap-x-3 gap-y-1 max-w-[520px]">
                {edgeTypesPresent.map((t) => (
                  <label key={t} className="inline-flex items-center gap-1.5 text-[11px] text-muted whitespace-nowrap">
                    <input type="checkbox" checked={edgeTypes.has(t)} onChange={() => toggleSet(setEdgeTypes, t)} />
                    {EDGE_TYPE_LABELS[t] ?? t}
                  </label>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-1 text-[10.5px] text-faint">
                From (UTC)
                <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="!min-h-[28px] !py-0.5" />
              </label>
              <label className="flex flex-col gap-1 text-[10.5px] text-faint">
                To (UTC)
                <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="!min-h-[28px] !py-0.5" />
              </label>
              <label className="flex flex-col gap-1 text-[10.5px] text-faint">
                Min value (USD)
                <input type="number" min={0} step="100" value={minValueUsd} onChange={(e) => setMinValueUsd(e.target.value)} placeholder="0" className="w-[92px] !min-h-[28px] !py-0.5 num" />
              </label>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-muted pb-1.5" title="Hide value-bearing edges under $100 (dust)">
                <input type="checkbox" checked={hideDust} onChange={(e) => setHideDust(e.target.checked)} /> Hide dust &lt; $100
              </label>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-muted pb-1.5" title="Hide inferred edges with low confidence">
                <input type="checkbox" checked={hideLowConfidence} onChange={(e) => setHideLowConfidence(e.target.checked)} /> Hide low-confidence inferred
              </label>
            </div>
            <div className="ml-auto flex items-center gap-1.5 pb-1">
              <button type="button" onClick={exportJson} className="inline-flex items-center gap-1 rounded border border-line bg-bg px-2 h-7 text-[11px] text-muted hover:text-ink cursor-pointer">
                <Download size={11} /> JSON
              </button>
              <button type="button" onClick={exportCsv} className="inline-flex items-center gap-1 rounded border border-line bg-bg px-2 h-7 text-[11px] text-muted hover:text-ink cursor-pointer">
                <Download size={11} /> CSV
              </button>
            </div>
          </div>
          {error && <div className="text-[11.5px] text-negative">{error}</div>}
        </div>

        {/* Canvas */}
        <div className="relative bg-bg grid-bg">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${W} ${H}`}
            className="w-full h-[520px] md:h-[640px] block cursor-grab active:cursor-grabbing touch-none select-none"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            role="img"
            aria-label={`Relationship bubble map centered on ${focalLabel}`}
          >
            <defs>
              <marker id="arrow-direct" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 0 L 10 5 L 0 10 z" fill="#5b626c" />
              </marker>
              <marker id="arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M 0 0 L 10 5 L 0 10 z" fill="#c0e8f9" />
              </marker>
            </defs>
            <g transform={`translate(${transform.tx},${transform.ty}) scale(${transform.k})`}>
              {/* Edges */}
              {visibleEdges.map((e) => {
                const a = layout.get(e.from);
                const b = layout.get(e.to);
                if (!a || !b) return null;
                const highlighted = primaryId !== null && (e.from === primaryId || e.to === primaryId);
                const dim = primaryId !== null && !highlighted;
                const useArrow = DIRECTED_TYPES.has(e.type) || (e.type === "swap" && e.from === focal);
                const [from, to] = useArrow ? [a, b] : [a, b];
                const stroke = highlighted ? "#c0e8f9" : e.basis === "inferred" ? "#4a515b" : "#59616c";
                const width = 1 + Math.min(3, Math.log10(Math.max(1, e.observations)) * 1.4);
                return (
                  <line
                    key={e.id}
                    x1={from.x}
                    y1={from.y}
                    x2={to.x}
                    y2={to.y}
                    stroke={stroke}
                    strokeWidth={highlighted ? width + 0.8 : width}
                    strokeOpacity={dim ? 0.13 : 0.75}
                    strokeDasharray={e.basis === "inferred" ? "4 3" : undefined}
                    markerEnd={useArrow ? `url(#${highlighted ? "arrow-active" : "arrow-direct"})` : undefined}
                    pointerEvents="none"
                  />
                );
              })}
              {/* Nodes */}
              {visibleNodes.map((n) => {
                const p = layout.get(n.id);
                if (!p) return null;
                const r = radiusOf(n);
                const isFocal = n.id === focal;
                const isSelected = selected.includes(n.id);
                const isMatch = searchMatches.has(n.id);
                const isDim = primaryId !== null && !isSelected && !primaryEdges.some((e) => e.from === n.id || e.to === n.id);
                const stroke = isSelected ? "#c0e8f9" : isFocal ? "#fff3eb" : n.kind === "wallet" ? toneColor(n.score) : KIND_COLORS[n.kind];
                const fill = n.kind === "cluster" ? "#16202a" : isFocal ? "#1a1b1e" : "#111214";
                const title = `${n.label}${n.sublabel ? ` — ${n.sublabel}` : ""}${n.kind === "wallet" ? ` · copy score ${n.score ?? "n/a"}` : ""}`;
                return (
                  <g
                    key={n.id}
                    data-node-id={n.id}
                    transform={`translate(${p.x},${p.y})`}
                    opacity={isDim ? 0.45 : 1}
                    className="cursor-pointer"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      selectNode(n.id, ev.shiftKey || ev.metaKey || ev.ctrlKey);
                    }}
                    onDoubleClick={(ev) => {
                      ev.stopPropagation();
                      if (n.kind === "wallet" && n.id !== focal) void expandNode(n);
                      if (n.kind === "cluster") toggleSet(setCollapsed, n.id.slice("cluster:".length));
                    }}
                    onMouseMove={(ev) => {
                      const rect = svgRef.current?.getBoundingClientRect();
                      if (!rect) return;
                      setHover({ x: ev.clientX - rect.left, y: ev.clientY - rect.top, text: title });
                    }}
                    onMouseLeave={() => setHover(null)}
                  >
                    <title>{title}</title>
                    {isSelected && <circle r={r + 5} fill="none" stroke="#c0e8f9" strokeWidth={1.3} strokeDasharray="3 2" />}
                    {isFocal && <circle r={r + 4} fill="none" stroke="#fff3eb" strokeOpacity={0.28} strokeWidth={1} />}
                    {isMatch && !isSelected && <circle r={r + 4} fill="none" stroke="#ffd166" strokeWidth={1.4} />}
                    {n.kind === "token" ? (
                      <rect x={-r} y={-r} width={r * 2} height={r * 2} transform="rotate(45)" fill={fill} stroke={stroke} strokeWidth={1.5} />
                    ) : n.kind === "cluster" ? (
                      <rect x={-r} y={-r} width={r * 2} height={r * 2} rx={5} fill={fill} stroke={stroke} strokeWidth={1.6} strokeDasharray={collapsed.has(n.id.slice("cluster:".length)) ? "3 2" : undefined} />
                    ) : n.kind === "funder" ? (
                      <polygon points={hexPoints(r)} fill={fill} stroke={stroke} strokeWidth={1.5} />
                    ) : (
                      <circle r={r} fill={fill} stroke={stroke} strokeWidth={isFocal ? 2.2 : 1.6} />
                    )}
                    {n.kind === "cluster" && (
                      <text textAnchor="middle" y={3.5} fontSize={11} fontWeight={700} fill="#c0e8f9" fontFamily="ui-monospace, monospace" pointerEvents="none">
                        {collapsed.has(n.id.slice("cluster:".length)) ? (data.clusters.find((c) => c.id === n.id.slice("cluster:".length))?.members.length ?? 0) : "C"}
                      </text>
                    )}
                    {n.kind === "funder" && (
                      <text textAnchor="middle" y={3.5} fontSize={9} fontWeight={700} fill="#ffd166" pointerEvents="none">
                        F
                      </text>
                    )}
                    <text
                      textAnchor="middle"
                      y={r + 13}
                      fontSize={10}
                      fill={isSelected ? "#fff3eb" : "#a0a6af"}
                      pointerEvents="none"
                      style={{ paintOrder: "stroke", stroke: "#08090a", strokeWidth: 3 }}
                    >
                      {n.label.length > 20 ? `${n.label.slice(0, 19)}…` : n.label}
                    </text>
                  </g>
                );
              })}
            </g>
          </svg>

          {hover && (
            <div className="pointer-events-none absolute z-10 rounded border border-line bg-elevated px-2 py-1 text-[11px] text-ink shadow-lg" style={{ left: Math.min(hover.x + 12, 620), top: Math.max(4, hover.y - 30) }}>
              {hover.text}
            </div>
          )}

          <div className="absolute left-3 bottom-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded border border-line bg-bg/85 px-2.5 py-1.5 text-[10.5px] text-muted">
            <LegendDot color="#fff3eb" label="Focal wallet" />
            <LegendDot color="#cbff8c" label="Wallet (score tone)" />
            <LegendDot color="#c0e8f9" label="Cluster" square />
            <LegendDot color="#ffd166" label="Token / funder" diamond />
            <span className="inline-flex items-center gap-1"><span className="w-4 border-t border-dashed border-[#59616c]" /> inferred</span>
            <span className="inline-flex items-center gap-1"><span className="w-4 border-t border-[#59616c]" /> direct</span>
          </div>
          <div className="absolute right-3 top-3 rounded border border-line bg-bg/85 px-2 py-1 text-[10.5px] text-muted num">
            {visibleNodes.length} nodes · {visibleEdges.length} edges{hiddenEdgeCount > 0 ? ` · ${hiddenEdgeCount} hidden by filters` : ""}
          </div>
        </div>
        <div className="px-3 py-2 border-t border-line text-[10.5px] text-faint flex flex-wrap gap-x-4 gap-y-1">
          <span>Drag to pan · scroll to zoom · click to select · Shift/⌘-click to multi-select · double-click wallet to expand · double-click cluster to collapse</span>
          <span>Edges without timestamps (swap / cluster membership) are structural and ignore date filters.</span>
        </div>
      </div>

      {/* Side panel */}
      <aside className="border border-line bg-surface rounded-lg p-3.5 min-w-0">
        {selected.length === 0 ? (
          <div className="text-[12px] text-muted leading-relaxed">
            <div className="text-[13px] font-semibold text-ink mb-1.5">Evidence panel</div>
            Select a node to inspect its metrics, connecting edges and evidence. Every inferred edge lists its basis, confidence, observations,
            recurrence and alternative explanations. Shared funding or co-activity is a possible relationship signal, not proof of common ownership.
            {searchMatches.size > 0 && (
              <div className="mt-3">
                <div className="label mb-1">Matches for “{search.trim()}” ({searchMatches.size})</div>
                <ul className="space-y-1">
                  {[...searchMatches].slice(0, 12).map((id) => {
                    const n = nodeById.get(id)!;
                    return (
                      <li key={id}>
                        <button type="button" onClick={() => { selectNode(id, false); focusNode(id); }} className="text-left text-info hover:underline text-[12px] cursor-pointer">
                          {n.label} <span className="num text-faint text-[10.5px]">{shortAddress(n.id, 5)}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="label">Selected ({selected.length})</div>
              <button type="button" onClick={() => setSelected([])} className="text-[11px] text-muted hover:text-ink cursor-pointer">Clear</button>
            </div>
            {selected.length > 1 && (
              <div className="flex flex-wrap gap-1.5">
                {selected.map((id) => (
                  <button key={id} type="button" onClick={() => selectNode(id, false)} className={`rounded border px-1.5 py-0.5 text-[10.5px] cursor-pointer ${id === primaryId ? "border-info/50 bg-info/10 text-info" : "border-line bg-elevated text-muted hover:text-ink"}`}>
                    {nodeById.get(id)?.label ?? id}
                  </button>
                ))}
              </div>
            )}
            {primary && (
              <>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[14px] font-semibold">{primary.label}</span>
                    <span className="rounded border border-line bg-elevated px-1.5 py-[1px] text-[10px] text-muted uppercase">{primary.kind}</span>
                    {primary.kind === "wallet" && primary.id !== focal && <TrackMini wallet={primary.id} label={primary.label} />}
                  </div>
                  {primary.sublabel && <div className="text-[11.5px] text-muted mt-0.5">{primary.sublabel}</div>}
                  {primary.id.length > 20 && <div className="num text-[10.5px] text-faint mt-1 break-all">{primary.id.replace(/^cluster:/, "")}</div>}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  {primary.score !== null && primary.score !== undefined && (
                    <div className="rounded border border-line bg-bg px-2.5 py-2 col-span-2">
                      <div className="label">Copy Trading score</div>
                      <div className="num text-[18px] font-semibold mt-0.5" style={{ color: toneColor(primary.score) }}>{Math.round(primary.score)}</div>
                    </div>
                  )}
                  {primary.valueMicro && primary.valueMicro !== "0" && (
                    <div className="rounded border border-line bg-bg px-2.5 py-2">
                      <div className="label">Edge value</div>
                      <div className="num text-[12.5px] mt-0.5">{formatUsdMicro(primary.valueMicro, { compact: true })}</div>
                    </div>
                  )}
                  <div className="rounded border border-line bg-bg px-2.5 py-2">
                    <div className="label">Visible edges</div>
                    <div className="num text-[12.5px] mt-0.5">{primaryEdges.length}</div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {primary.kind === "wallet" && (
                    <Link href={`/wallets/${primary.id}`} className="rounded border border-info/40 bg-info/10 px-2 py-1 text-[11px] text-info hover:bg-info/20">Open wallet detail →</Link>
                  )}
                  {primary.kind === "token" && (
                    <Link href={`/tokens/${primary.id.slice("token:".length)}`} className="rounded border border-info/40 bg-info/10 px-2 py-1 text-[11px] text-info hover:bg-info/20">Open token detail →</Link>
                  )}
                  {primary.kind === "cluster" && (
                    <Link href="/insiders" className="rounded border border-info/40 bg-info/10 px-2 py-1 text-[11px] text-info hover:bg-info/20">View insider candidates →</Link>
                  )}
                  {primary.kind === "wallet" && primary.id !== focal && (
                    <button
                      type="button"
                      disabled={expanded.has(primary.id) || fetching}
                      onClick={() => void expandNode(primary)}
                      className="rounded border border-line bg-elevated px-2 py-1 text-[11px] text-muted hover:text-ink disabled:opacity-45 cursor-pointer"
                    >
                      {expanded.has(primary.id) ? "Expanded ✓" : "Expand node (1-hop)"}
                    </button>
                  )}
                  {primaryIsCluster && primaryClusterId && (
                    <button
                      type="button"
                      onClick={() => toggleSet(setCollapsed, primaryClusterId)}
                      className="rounded border border-line bg-elevated px-2 py-1 text-[11px] text-muted hover:text-ink cursor-pointer"
                    >
                      {collapsed.has(primaryClusterId) ? "Expand cluster" : "Collapse cluster"}
                    </button>
                  )}
                  <button type="button" onClick={() => focusNode(primary.id)} className="rounded border border-line bg-elevated px-2 py-1 text-[11px] text-muted hover:text-ink cursor-pointer">
                    Center
                  </button>
                </div>

                {primaryIsCluster && primaryClusterId && (
                  <div className="text-[11px] text-muted leading-relaxed">
                    {data.clusters.find((c) => c.id === primaryClusterId)?.summary ?? ""}
                  </div>
                )}

                <div>
                  <div className="label mb-1.5">Connections & evidence ({primaryEdges.length})</div>
                  {primaryEdges.length === 0 ? (
                    <div className="text-[11.5px] text-muted">No visible edges after filters.</div>
                  ) : (
                    <ul className="space-y-2 max-h-[420px] overflow-y-auto scroll-thin pr-1">
                      {primaryEdges.map((e) => {
                        const otherId = e.from === primary.id ? e.to : e.from;
                        const other = nodeById.get(otherId);
                        return (
                          <li key={e.id} className="rounded border border-line bg-bg px-2.5 py-2">
                            <div className="flex items-center justify-between gap-2">
                              <button type="button" onClick={() => selectNode(otherId, false)} className="text-left text-[12px] text-ink hover:text-info truncate cursor-pointer">
                                {e.from === primary.id ? "→" : "←"} {other?.label ?? shortAddress(otherId, 6)}
                              </button>
                              <span className="rounded border border-line px-1.5 py-[1px] text-[10px] text-muted shrink-0">{EDGE_TYPE_LABELS[e.type] ?? e.type}</span>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5">
                              <span className={`rounded border px-1.5 py-[1px] text-[10px] ${e.basis === "direct" ? "border-positive/30 bg-positive/10 text-positive" : "border-warning/30 bg-warning/10 text-warning"}`}>
                                {e.basis === "direct" ? "Direct on-chain fact" : "Inferred"}
                              </span>
                              <span className={`rounded border px-1.5 py-[1px] text-[10px] ${e.confidence === "high" ? "border-positive/30 text-positive" : e.confidence === "medium" ? "border-info/30 text-info" : "border-line text-muted"}`}>
                                {e.confidence} confidence
                              </span>
                              <span className="text-[10.5px] text-faint num">{e.observations} obs</span>
                              {e.valueMicro !== "0" && <span className="text-[10.5px] text-faint num">{formatUsdMicro(e.valueMicro, { compact: true })}</span>}
                            </div>
                            <div className="text-[11px] text-muted mt-1 leading-snug">{e.label}</div>
                            {e.evidence && (
                              <details className="mt-1 text-[10.5px] text-muted">
                                <summary className="cursor-pointer text-faint hover:text-ink">Evidence details</summary>
                                <div className="mt-1 space-y-0.5 leading-snug">
                                  <div>First / last observed: {formatDateTime(e.evidence.firstTs)} → {formatDateTime(e.evidence.lastTs)}</div>
                                  <div>Recurrence: {e.evidence.recurrence}</div>
                                  {e.evidence.signatures.length > 0 && (
                                    <div className="break-all">
                                      Signatures ({e.evidence.signatures.length}): <span className="num">{e.evidence.signatures.slice(0, 3).join(", ")}{e.evidence.signatures.length > 3 ? "…" : ""}</span>
                                    </div>
                                  )}
                                  {e.evidence.alternativeExplanations.length > 0 && (
                                    <div>
                                      <span className="text-warning/80">Alternative explanations:</span> {e.evidence.alternativeExplanations.join("; ")}
                                    </div>
                                  )}
                                </div>
                              </details>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}

function LegendDot({ color, label, square, diamond }: { color: string; label: string; square?: boolean; diamond?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        className={`inline-block w-2.5 h-2.5 ${square ? "rounded-[2px]" : diamond ? "rotate-45" : "rounded-full"}`}
        style={{ border: `1.5px solid ${color}`, background: "#111214" }}
      />
      {label}
    </span>
  );
}

function hexPoints(r: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i - Math.PI / 2;
    pts.push(`${(Math.cos(a) * r).toFixed(1)},${(Math.sin(a) * r).toFixed(1)}`);
  }
  return pts.join(" ");
}

function download(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Compact track toggle for the graph evidence panel (reuses the watchlist API). */
function TrackMini({ wallet, label }: { wallet: string; label: string }) {
  const [state, setState] = useState<"idle" | "busy" | "tracked" | "error">("idle");
  if (state === "tracked") return <span className="rounded border border-info/40 bg-info/10 px-1.5 py-[1px] text-[10px] text-info">Tracked ✓</span>;
  return (
    <button
      type="button"
      disabled={state === "busy"}
      onClick={async () => {
        setState("busy");
        try {
          const res = await fetch("/api/watchlist/wallets", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ wallet, walletLabel: label, source: "explorer" }),
          });
          const json = await res.json();
          setState(json.ok ? "tracked" : "error");
        } catch {
          setState("error");
        }
      }}
      className="rounded border border-line bg-elevated px-1.5 py-[1px] text-[10px] text-muted hover:text-ink cursor-pointer disabled:opacity-50"
      title="Track this wallet on your anonymous watchlist (monitors future activity)"
    >
      {state === "error" ? "Retry track" : state === "busy" ? "Tracking…" : "Track"}
    </button>
  );
}
