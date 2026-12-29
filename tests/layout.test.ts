import { describe, expect, it } from "vitest";
import { fitWidths, type Widths } from "../src/layout/fit.ts";
import { close, closeAll, open, reveal, same, upTo, visible, type Hidden } from "../src/layout/fold.ts";
import { computeLayout, type Layout } from "../src/layout/layout.ts";
import { buildStructure, chapterMembers, type Structure } from "../src/layout/structure.ts";
import { tween } from "../src/layout/tween.ts";
import type { Chapter, Direction, GraphEdge, GraphNode } from "../src/types.ts";
import { fakeSizes, findOverlaps, seedGraph } from "./helpers.ts";

const DIRS: Direction[] = ["vertical", "list", "horizontal"];
const setup = (nodes: GraphNode[], edges: GraphEdge[], chapters: Chapter[], widths?: Widths) => {
  const structure = buildStructure(nodes, edges, chapters);
  const sizes = fakeSizes(structure, edges, widths);
  return (direction: Direction = "vertical"): Layout => computeLayout({ structure, sizes, direction });
};
/** 開閉した状態での配置 */
const folded = (s: Structure, hidden: Hidden, chapters: Chapter[], widths?: Widths) => {
  const v = visible(s, hidden);
  return setup(v.nodes, v.edges, chapters, widths);
};
const shown = (s: Structure, hidden: Hidden) => [...s.nodes.keys()].filter((id) => !hidden.has(id)).sort((a, b) => a - b);

const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const g = seedGraph();
const full = buildStructure(g.nodes, g.edges, g.chapters);

describe("開閉", () => {
  const shut = closeAll(full);
  const one = open(full, shut, 2);

  it("全部閉じると、最初に枝分かれするノードまでが残る", () => {
    expect(shown(full, shut)).toEqual([1, 2]);
  });

  it("開くのは1段だけ。一本道の続きは次に枝分かれする所まで一緒に出る", () => {
    expect(shown(full, one)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 17]);
    expect(open(full, one, 8).size).toBe(0);
  });

  it("閉じると配下が全部隠れ、開き直すとまた1段だけ出る", () => {
    const again = close(full, new Set(), 2, null);
    expect(same(again, shut)).toBe(true);
    expect(same(open(full, again, 2), one)).toBe(true);
  });

  it("選んだ子孫がいれば道すじだけを残し、もう一度閉じると全部閉じる", () => {
    const half = close(full, new Set(), 2, 10);
    expect(shown(full, half)).toEqual([1, 2, 6, 7, 8, 9, 10, 15, 16]);
    expect(same(close(full, half, 2, 10), shut)).toBe(true);
    // 配下にない選択や、親そのものの選択は関係しない
    for (const keep of [1, 2]) expect(same(close(full, new Set(), 2, keep), shut)).toBe(true);
  });

  it("閉じた枝の奥のノードも、道すじごと見せられる", () => {
    expect(shown(full, reveal(full, shut, 14))).toEqual([1, 2, 6, 7, 8, 14, 16]);
  });

  it("大枠・流れ・すべての段階も同じ仕組みで出せる", () => {
    expect(shown(full, upTo(full, 0))).toEqual([1, 9, 10, 11]);
    expect(shown(full, upTo(full, 1))).toEqual([1, 2, 6, 7, 8, 9, 10, 11, 13, 15, 16]);
    expect(upTo(full, 2).size).toBe(0);
  });

  it("間が隠れていても、見えている先祖から線をつなぐ", () => {
    const v = visible(full, upTo(full, 0));
    expect(v.edges.map((e) => [e.fromId, e.toId, e.kind])).toEqual(expect.arrayContaining([[1, 9, "flow"], [9, 10, "flow"], [10, 11, "flow"]]));
    expect(v.edges).toHaveLength(3);
    // 合流の線は、両端が見えているときだけ
    expect(visible(full, one).edges.some((e) => e.kind === "merge")).toBe(true);
    expect(visible(full, close(full, new Set(), 2, 10)).edges.some((e) => e.kind === "merge")).toBe(false);
  });

  it("章の配下は、次の章の手前まで", () => {
    expect(chapterMembers(full, 9)).toEqual([15]);
    expect(chapterMembers(full, 11)).toEqual([13]);
  });
});

describe("見本のマップ", () => {
  it("本流は一直線", () => {
    const l = setup(g.nodes, g.edges, g.chapters)();
    for (const id of [2, 16, 6, 7, 8, 9, 15, 10, 11]) {
      const n = l.nodes.get(id)!;
      expect(n.x + n.w / 2).toBeCloseTo(0, 5);
    }
  });

  it("開閉の途中は前の配置から次の配置へつながる", () => {
    for (const dir of DIRS) {
      const a = folded(full, closeAll(full), g.chapters)(dir);
      const b = setup(g.nodes, g.edges, g.chapters)(dir);
      for (const [from, to] of [[a, b], [b, a]]) {
        const first = tween(from, to, 0, full.parent);
        for (const [id, n] of from.nodes) expect(first.nodes.get(id)!.x).toBeCloseTo(n.x);
        expect([...first.nodes.values()].filter((n) => n.opacity > 0.01)).toHaveLength(from.nodes.size);
        const half = tween(from, to, 0.5, full.parent);
        for (const n of half.nodes.values()) expect([n.x, n.y, n.w, n.h, n.opacity, n.port.x, n.port.y].every(Number.isFinite)).toBe(true);
        expect(tween(from, to, 1, full.parent)).toBe(to);
      }
    }
  });
});

describe("ランダムなマップ", () => {
  it("どう開閉しても、分岐・脇の章・独立ノードがあっても重ならない", () => {
    const bad: string[] = [];
    for (let seed = 1; seed <= 200; seed++) {
      const r = random(seed);
      const size = 1 + Math.floor(r() * 35);
      const nodes: GraphNode[] = [];
      const edges: GraphEdge[] = [];
      const chapters: Chapter[] = [];
      for (let id = 1; id <= size; id++) {
        const text = (n: number) => "あ".repeat(1 + Math.floor(r() * n));
        nodes.push({ id, mapId: 1, title: text(40), role: null, label: text(16), gist: text(40), body: text(200), kind: "claim", level: 1 + Math.floor(r() * 3), origin: "original", talks: 0 });
        if (id > 1 && r() < 0.95) edges.push({ id, fromId: r() < 0.6 ? id - 1 : 1 + Math.floor(r() * (id - 1)), toId: id, kind: r() < 0.6 ? "flow" : "branch", label: r() < 0.4 ? text(6) : "" });
        if (id > 3 && r() < 0.12) edges.push({ id: 1000 + id, fromId: 1 + Math.floor(r() * (id - 1)), toId: id, kind: "merge", label: r() < 0.5 ? text(6) : "" });
        if (r() < 0.15) chapters.push({ id, headId: id, badge: "①" });
      }
      const s = buildStructure(nodes, edges, chapters);
      const states: [string, Hidden][] = [["閉", closeAll(s)], ["大枠", upTo(s, 0)], ["流れ", upTo(s, 1)], ["全部", upTo(s, 2)]];
      let hidden = closeAll(s);
      for (let i = 0; i < 8; i++) {
        const some = shown(s, hidden);
        const id = some[Math.floor(r() * some.length)];
        hidden = r() < 0.7 ? open(s, hidden, id) : close(s, hidden, id, some[Math.floor(r() * some.length)]);
        for (const root of s.roots) if (hidden.has(root)) bad.push(`seed=${seed} 根が消えた`);
        states.push([`操作${i}`, hidden]);
      }
      for (const [name, h] of states) for (const dir of DIRS) {
        for (const o of findOverlaps(folded(s, h, chapters, seed % 2 ? undefined : { card: 190, gap: 16 })(dir))) bad.push(`seed=${seed} ${dir} ${name} ${o}`);
      }
    }
    expect(bad.slice(0, 10)).toEqual([]);
  });
});

describe("分岐だけで育つマップ", () => {
  it("本流がなくても、1段ずつ開く", () => {
    const s = buildStructure([1, 2, 3, 4, 5].map(node), edges, []);
    const shut = closeAll(s);
    expect(shown(s, shut)).toEqual([1]);
    expect(shown(s, open(s, shut, 1))).toEqual([1, 2, 3]);
    expect(shown(s, open(s, open(s, shut, 1), 2))).toEqual([1, 2, 3, 4, 5]);
  });

  const node = (id: number): GraphNode => ({ ...seedGraph().nodes[0], id, title: "題", label: "題", gist: "要旨", body: "本文", level: 1 });
  const e = (id: number, fromId: number, toId: number, kind: GraphEdge["kind"] = "branch"): GraphEdge => ({ id, fromId, toId, kind, label: "" });
  const mid = (l: Layout, id: number) => { const n = l.nodes.get(id)!; return n.x + n.w / 2; };
  const edges = [e(1, 1, 2), e(2, 1, 3), e(3, 2, 4), e(4, 2, 5)];

  const box = (l: Layout, id: number) => l.nodes.get(id)!;
  const chaptered = [[], [{ id: 1, headId: 2, badge: "①" }, { id: 2, headId: 3, badge: "②" }]];

  it("一覧では、ファイル一覧のように字下げして上から順に積む", () => {
    for (const chapters of chaptered) {
      const l = setup([1, 2, 3, 4, 5].map(node), edges, chapters)("list");
      const order = [1, 2, 4, 5, 3];
      order.slice(1).forEach((id, i) => expect(box(l, id).y).toBeGreaterThan(box(l, order[i]).y + box(l, order[i]).h));
      for (const x of edges) expect(box(l, x.toId).x).toBeGreaterThan(box(l, x.fromId).x);
      expect(box(l, 2).x).toBeCloseTo(box(l, 3).x);
      expect(box(l, 4).x).toBeCloseTo(box(l, 5).x);
    }
  });

  it("横向きでは、子は必ず親の右に並ぶ", () => {
    for (const chapters of chaptered) {
      const l = setup([1, 2, 3, 4, 5].map(node), edges, chapters)("horizontal");
      for (const x of edges) expect(box(l, x.toId).x).toBeGreaterThan(box(l, x.fromId).x + box(l, x.fromId).w);
      expect(box(l, 2).y).toBeLessThan(box(l, 3).y);
    }
  });

  it("樹形では、子は必ず親の下に作った順で並び、親は子の中央に来る", () => {
    for (const chapters of chaptered) {
      const l = setup([1, 2, 3, 4, 5].map(node), edges, chapters)();
      for (const x of edges) expect(box(l, x.toId).y).toBeGreaterThan(box(l, x.fromId).y + box(l, x.fromId).h);
      expect(mid(l, 2)).toBeLessThan(mid(l, 3));
      expect(mid(l, 1)).toBeCloseTo((mid(l, 2) + mid(l, 3)) / 2);
      expect(mid(l, 2)).toBeCloseTo((mid(l, 4) + mid(l, 5)) / 2);
    }
  });

  it("続きは真下、分岐はその右の下の段に来る", () => {
    for (const dir of ["vertical", "list"] as const) {
    const l = setup([1, 2, 3].map(node), [e(1, 1, 2, "flow"), e(2, 1, 3)], [{ id: 1, headId: 1, badge: "①" }])(dir);
    expect(mid(l, 2)).toBeCloseTo(mid(l, 1));
    expect(box(l, 3).y).toBeCloseTo(box(l, 2).y);
    expect(box(l, 3).x).toBeGreaterThan(box(l, 2).x + box(l, 2).w);
    }
  });

  it("本流のどのノードにも枝があっても、右へ広がり続けない", () => {
    const n = 12;
    const many = Array.from({ length: n }, (_, i) => [...(i ? [e(i, i, i + 1, "flow")] : []), e(100 + i, i + 1, 100 + i), e(200 + i, i + 1, 200 + i)]).flat();
    const ids = Array.from({ length: n }, (_, i) => [i + 1, 100 + i, 200 + i]).flat();
    const l = setup(ids.map(node), many, [{ id: 1, headId: 1, badge: "①" }])("list");
    expect(l.bounds.w).toBeLessThan(1100);
    expect(findOverlaps(l)).toEqual([]);
  });
});

describe("横幅に収める", () => {
  it("上から下への並べ方では、詰めれば入る限り、開閉のどの段階でも画面の幅に収まる", () => {
    for (const dir of ["vertical", "list"] as const) for (const room of [760, 900, 1012, 1400]) {
      for (const h of [closeAll(full), open(full, closeAll(full), 2), upTo(full, 1), upTo(full, 2)]) {
        const v = visible(full, h);
        const w = fitWidths(buildStructure(v.nodes, v.edges, g.chapters), dir, room);
        expect(setup(v.nodes, v.edges, g.chapters, w)(dir).bounds.w, `${dir} ${room}`).toBeLessThanOrEqual(room);
      }
    }
    expect(fitWidths(full, "vertical", 1400).card).toBe(300); // 余裕があるときは詰めない
  });
});

describe("壊れたデータ", () => {
  it("循環や二重の親があっても止まらない", () => {
    const node = (id: number): GraphNode => ({ id, mapId: 1, title: "t", role: null, label: "l", gist: "g", body: "b", kind: "claim", level: 1, origin: "original", talks: 0 });
    const e = (id: number, fromId: number, toId: number, kind: GraphEdge["kind"] = "flow"): GraphEdge => ({ id, fromId, toId, kind, label: "" });
    const s = buildStructure([1, 2, 3].map(node), [e(1, 1, 2), e(2, 2, 3), e(3, 3, 1), e(4, 1, 3, "merge"), e(5, 9, 1)], []);
    expect(s.trees.list[0].cells.size).toBe(3);
    expect(s.extraEdges.map((x) => x.id).sort()).toEqual([3, 4]);
    expect(shown(s, closeAll(s))).toEqual([1, 2, 3]);
  });
});
