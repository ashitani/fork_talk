import { convertMuse } from "../server/import-muse.ts";
import { sample } from "./sample.ts";
import { MARGIN, type EdgePath, type Layout, type Rect, type Sizes } from "../src/layout/layout.ts";
import type { Widths } from "../src/layout/fit.ts";
import type { Structure } from "../src/layout/structure.ts";
import type { Chapter, GraphEdge, GraphNode } from "../src/types.ts";

export function seedGraph() {
  const d = convertMuse(sample());
  return {
    nodes: d.nodes.map((n) => ({ ...n, mapId: 1 })) as GraphNode[],
    edges: d.edges as GraphEdge[],
    chapters: d.chapters.map((c, i) => ({ id: i + 1, ...c })) as Chapter[],
  };
}

export function fakeSizes(s: Structure, edges: GraphEdge[], widths: Widths = { head: 440, card: 340, gap: 48 }): Sizes {
  const lines = (t: string, per: number) => Math.max(1, Math.ceil(t.length / per));
  return {
    cards: new Map([...s.nodes.values()].map((n) => {
      const w = s.groups.has(n.id) ? widths.head : widths.card;
      const per = w / 18;
      const base = 56 + 26 * lines(n.label, per);
      return [n.id, { w, h: [base, base + 24 * lines(n.gist, per), 56 + 26 * lines(n.title, per) + 24 * lines(n.body, per)] }];
    })),
    frameLabels: new Map([...s.groups.keys()].map((g) => [g, 40 + 14 * s.nodes.get(g)!.label.length])),
    edgeLabels: new Map(edges.map((e) => [e.id, e.label ? 14 + 12 * e.label.length : 0])),
    gap: widths.gap,
  };
}

const EPS = 0.01;
export const overlaps = (a: Rect, b: Rect) =>
  a.x + a.w > b.x + EPS && b.x + b.w > a.x + EPS && a.y + a.h > b.y + EPS && b.y + b.h > a.y + EPS;

const crosses = (e: EdgePath, r: Rect) => e.points.slice(1).some((q, i) => {
  const p = e.points[i];
  return overlaps({ x: Math.min(p.x, q.x) - 0.02, y: Math.min(p.y, q.y) - 0.02, w: Math.abs(p.x - q.x) + 0.04, h: Math.abs(p.y - q.y) + 0.04 }, r);
});

/** バッジ・重なり表現・大枠ラベル・辺ラベルまで含めた重なりを列挙する */
export function findOverlaps(l: Layout, opts = { extraEdges: true }): string[] {
  const out: string[] = [];
  const items: { name: string; r: Rect }[] = [];
  for (const n of l.nodes.values()) {
    if (n.presence < 0.01) continue;
    const m = MARGIN * n.presence;
    items.push({ name: `node${n.id}`, r: { x: n.x - m, y: n.y - m, w: n.w + 2 * m, h: n.h + 2 * m } });
  }
  for (const f of l.frames) if (f.opacity > 0.01) items.push({ name: `frameLabel${f.id}`, r: f.label });
  for (const e of l.edges) if (e.label && e.label.opacity * e.opacity > 0.01 && (opts.extraEdges || e.kind !== "merge")) items.push({ name: `edgeLabel${e.id}`, r: e.label });
  items.forEach((a, i) => items.slice(i + 1).forEach((b) => { if (overlaps(a.r, b.r)) out.push(`${a.name}×${b.name}`); }));
  l.frames.forEach((a, i) => l.frames.slice(i + 1).forEach((b) => { if (overlaps(a, b)) out.push(`frame${a.id}×frame${b.id}`); }));
  for (const e of l.edges) {
    if (e.opacity < 0.01 || (!opts.extraEdges && e.kind === "merge")) continue;
    for (const n of l.nodes.values()) {
      if (n.id === e.fromId || n.id === e.toId || n.presence < 0.01) continue;
      if (crosses(e, n)) out.push(`edge${e.id}×node${n.id}`);
    }
    e.points.slice(1).forEach((q, i) => {
      const p = e.points[i];
      if (Math.abs(p.x - q.x) > EPS && Math.abs(p.y - q.y) > EPS) out.push(`edge${e.id} 斜め`);
    });
  }
  return out;
}
