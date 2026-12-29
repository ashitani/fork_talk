import { describe, expect, it } from "vitest";
import { computeLayout, offsetForHops, ZOOM_MAX, type Layout } from "../src/layout/layout.ts";
import { fitWidths, type Widths } from "../src/layout/fit.ts";
import { buildStructure, hopsFrom } from "../src/layout/structure.ts";
import type { Chapter, Direction, GraphEdge, GraphNode } from "../src/types.ts";
import { fakeSizes, findOverlaps, seedGraph } from "./helpers.ts";

const DIRS: Direction[] = ["vertical", "list", "horizontal"];
const setup = (nodes: GraphNode[], edges: GraphEdge[], chapters: Chapter[], widths?: Widths) => {
  const structure = buildStructure(nodes, edges, chapters);
  const sizes = fakeSizes(structure, edges, widths);
  return (zoom: number, direction: Direction = "vertical", focus = nodes[0].id, settle = 1): Layout => {
    const hops = hopsFrom(structure, focus);
    const offsets = new Map(nodes.map((n) => [n.id, offsetForHops(hops.get(n.id))]));
    return computeLayout({ structure, sizes, direction, zoom, offsets, settle });
  };
};
const visible = (l: Layout) => [...l.nodes.values()].filter((n) => n.presence > 0.5).map((n) => n.id);

const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe("見本のマップ", () => {
  const g = seedGraph();
  const at = setup(g.nodes, g.edges, g.chapters);

  it("遠景は章4つだけが、等間隔の一直線に並ぶ", () => {
    for (const dir of DIRS) for (const n of g.nodes) {
      const l = at(0, dir, n.id);
      expect(visible(l).sort((a, b) => a - b)).toEqual([1, 9, 10, 11]);
      const boxes = [1, 9, 10, 11].map((id) => l.nodes.get(id)!);
      const mid = boxes.map((b) => (dir !== "horizontal" ? b.x + b.w / 2 : b.y + b.h / 2));
      const gaps = boxes.slice(1).map((b, i) => (dir !== "horizontal" ? b.y - boxes[i].y - boxes[i].h : b.x - boxes[i].x - boxes[i].w));
      for (const m of mid) expect(m).toBeCloseTo(mid[0], 5);
      for (const x of gaps) expect(x).toBeCloseTo(gaps[0], 5);
    }
  });

  it("中景と近景では全ノードが見える", () => {
    for (const n of g.nodes) for (const z of [1, 2]) expect(visible(at(z, "vertical", n.id))).toHaveLength(17);
  });

  it("本流は一直線", () => {
    const l = at(1);
    for (const id of [2, 16, 6, 7, 8, 9, 15, 10, 11]) {
      const n = l.nodes.get(id)!;
      expect(n.x + n.w / 2).toBeCloseTo(0, 5);
    }
  });

  it("全ズーム・全中心・縦横・操作中と静止時のどれでも重ならない", () => {
    const bad = new Set<string>();
    for (const dir of DIRS) for (const n of g.nodes) for (const settle of [0, 0.5, 1]) {
      for (let z = 0; z <= ZOOM_MAX + 1e-9; z += 0.05) {
        for (const o of findOverlaps(at(z, dir, n.id, settle))) bad.add(`${dir} z=${z.toFixed(2)} s=${settle} ${o}`);
      }
    }
    expect([...bad].slice(0, 10)).toEqual([]);
  });

  it("ズームに対して連続に動き、急に跳ばない", () => {
    for (const dir of DIRS) {
      let prev = at(0, dir, 6, 0);
      for (let z = 0.005; z <= ZOOM_MAX; z += 0.005) {
        const l = at(z, dir, 6, 0);
        for (const [id, n] of l.nodes) {
          // 隣との相対位置で比べる（全体の伸びは除く）
          const p = prev.nodes.get(id)!;
          expect(Math.abs(n.w - p.w) + Math.abs(n.h - p.h)).toBeLessThan(40);
        }
        prev = l;
      }
    }
  });
});

describe("ランダムなマップ", () => {
  it("分岐・脇の章・独立ノードがあっても重ならない", () => {
    const bad: string[] = [];
    for (let seed = 1; seed <= 150; seed++) {
      const r = random(seed);
      const size = 1 + Math.floor(r() * 35);
      const nodes: GraphNode[] = [];
      const edges: GraphEdge[] = [];
      const chapters: Chapter[] = [];
      for (let id = 1; id <= size; id++) {
        const text = (n: number) => "あ".repeat(1 + Math.floor(r() * n));
        nodes.push({ id, mapId: 1, title: text(40), role: null, label: text(16), gist: text(40), body: text(200), kind: "claim", level: 1 + Math.floor(r() * 3), origin: "original" });
        if (id > 1 && r() < 0.95) edges.push({ id, fromId: r() < 0.6 ? id - 1 : 1 + Math.floor(r() * (id - 1)), toId: id, kind: r() < 0.6 ? "flow" : "branch", label: r() < 0.4 ? text(6) : "" });
        if (id > 3 && r() < 0.12) edges.push({ id: 1000 + id, fromId: 1 + Math.floor(r() * (id - 1)), toId: id, kind: "merge", label: r() < 0.5 ? text(6) : "" });
        if (r() < 0.15) chapters.push({ id, headId: id, badge: "①" });
      }
      const at = setup(nodes, edges, chapters, seed % 2 ? undefined : { head: 230, card: 190, gap: 16 });
      for (const dir of DIRS) for (const settle of [0, 1]) for (const z of [0, 0.3, 0.55, 0.8, 1, 1.5, 2, 2.8]) {
        for (const o of findOverlaps(at(z, dir, 1 + Math.floor(r() * size), settle))) bad.push(`seed=${seed} ${dir} z=${z} s=${settle} ${o}`);
      }
    }
    expect(bad.slice(0, 10)).toEqual([]);
  });
});

describe("分岐だけで育つマップ", () => {
  const node = (id: number): GraphNode => ({ ...seedGraph().nodes[0], id, title: "題", label: "題", gist: "要旨", body: "本文", level: 1 });
  const e = (id: number, fromId: number, toId: number, kind: GraphEdge["kind"] = "branch"): GraphEdge => ({ id, fromId, toId, kind, label: "" });
  const mid = (l: Layout, id: number) => { const n = l.nodes.get(id)!; return n.x + n.w / 2; };
  const edges = [e(1, 1, 2), e(2, 1, 3), e(3, 2, 4), e(4, 2, 5)];

  const box = (l: Layout, id: number) => l.nodes.get(id)!;
  const chaptered = [[], [{ id: 1, headId: 2, badge: "①" }, { id: 2, headId: 3, badge: "②" }]];

  it("一覧では、ファイル一覧のように字下げして上から順に積む", () => {
    for (const chapters of chaptered) {
      const l = setup([1, 2, 3, 4, 5].map(node), edges, chapters)(1, "list");
      const order = [1, 2, 4, 5, 3];
      order.slice(1).forEach((id, i) => expect(box(l, id).y).toBeGreaterThan(box(l, order[i]).y + box(l, order[i]).h));
      for (const x of edges) expect(box(l, x.toId).x).toBeGreaterThan(box(l, x.fromId).x);
      expect(box(l, 2).x).toBeCloseTo(box(l, 3).x);
      expect(box(l, 4).x).toBeCloseTo(box(l, 5).x);
    }
  });

  it("横向きでは、子は必ず親の右に並ぶ", () => {
    for (const chapters of chaptered) {
      const l = setup([1, 2, 3, 4, 5].map(node), edges, chapters)(1, "horizontal");
      for (const x of edges) expect(box(l, x.toId).x).toBeGreaterThan(box(l, x.fromId).x + box(l, x.fromId).w);
      expect(box(l, 2).y).toBeLessThan(box(l, 3).y);
    }
  });

  it("樹形では、子は必ず親の下に作った順で並び、親は子の中央に来る", () => {
    for (const chapters of chaptered) {
      const l = setup([1, 2, 3, 4, 5].map(node), edges, chapters)(1);
      for (const x of edges) expect(box(l, x.toId).y).toBeGreaterThan(box(l, x.fromId).y + box(l, x.fromId).h);
      expect(mid(l, 2)).toBeLessThan(mid(l, 3));
      if (chapters.length) continue; // 章どうしは枠の幅でそろえる
      expect(mid(l, 1)).toBeCloseTo((mid(l, 2) + mid(l, 3)) / 2);
      expect(mid(l, 2)).toBeCloseTo((mid(l, 4) + mid(l, 5)) / 2);
    }
  });

  it("続きは真下、分岐はその右の下の段に来る", () => {
    for (const dir of ["vertical", "list"] as const) {
    const l = setup([1, 2, 3].map(node), [e(1, 1, 2, "flow"), e(2, 1, 3)], [{ id: 1, headId: 1, badge: "①" }])(1, dir);
    expect(mid(l, 2)).toBeCloseTo(mid(l, 1));
    expect(box(l, 3).y).toBeCloseTo(box(l, 2).y);
    expect(box(l, 3).x).toBeGreaterThan(box(l, 2).x + box(l, 2).w);
    }
  });

  it("本流のどのノードにも枝があっても、右へ広がり続けない", () => {
    const n = 12;
    const many = Array.from({ length: n }, (_, i) => [...(i ? [e(i, i, i + 1, "flow")] : []), e(100 + i, i + 1, 100 + i), e(200 + i, i + 1, 200 + i)]).flat();
    const ids = Array.from({ length: n }, (_, i) => [i + 1, 100 + i, 200 + i]).flat();
    const l = setup(ids.map(node), many, [{ id: 1, headId: 1, badge: "①" }])(1, "list");
    expect(l.bounds.w).toBeLessThan(1100);
    expect(findOverlaps(l)).toEqual([]);
  });
});

describe("横幅に収める", () => {
  it("上から下への並べ方では、詰めれば入る限り、どのズームでも画面の幅に収まる", () => {
    const g = seedGraph();
    const s = buildStructure(g.nodes, g.edges, g.chapters);
    for (const dir of ["vertical", "list"] as const) for (const room of [760, 900, 1012, 1400]) {
      const at = setup(g.nodes, g.edges, g.chapters, fitWidths(s, dir, room));
      for (let z = 0; z <= ZOOM_MAX; z += 0.1) expect(at(z, dir, 6).bounds.w, `${dir} ${room} ${z}`).toBeLessThanOrEqual(room);
    }
    expect(fitWidths(s, "vertical", 1400).card).toBe(340); // 余裕があるときは詰めない
  });
});

describe("壊れたデータ", () => {
  it("循環や二重の親があっても止まらない", () => {
    const node = (id: number): GraphNode => ({ id, mapId: 1, title: "t", role: null, label: "l", gist: "g", body: "b", kind: "claim", level: 1, origin: "original" });
    const e = (id: number, fromId: number, toId: number, kind: GraphEdge["kind"] = "flow"): GraphEdge => ({ id, fromId, toId, kind, label: "" });
    const s = buildStructure([1, 2, 3].map(node), [e(1, 1, 2), e(2, 2, 3), e(3, 3, 1), e(4, 1, 3, "merge"), e(5, 9, 1)], []);
    expect(s.plans.list.cell.size).toBe(3);
    expect(s.extraEdges.map((x) => x.id).sort()).toEqual([3, 4]);
  });
});
