import { describe, expect, it } from "vitest";
import { fitWidths, type Widths } from "../src/layout/fit.ts";
import { ALL_OPEN, close, closeAll, meeting, onlyStarred, open, reveal, same, visible, type Hidden } from "../src/layout/fold.ts";
import { computeLayout, type Layout } from "../src/layout/layout.ts";
import { countCrossings } from "../src/layout/lanes.ts";
import { buildStructure, type Structure } from "../src/layout/structure.ts";
import { tween } from "../src/layout/tween.ts";
import type { Direction, GraphEdge, GraphNode } from "../src/types.ts";
import { fakeSizes, findOverlaps, seedGraph } from "./helpers.ts";

const DIRS: Direction[] = ["vertical", "list", "horizontal"];
const setup = (nodes: GraphNode[], edges: GraphEdge[], widths?: Widths) => {
  const structure = buildStructure(nodes, edges);
  const sizes = fakeSizes(structure, edges, widths);
  return (direction: Direction = "vertical"): Layout => computeLayout({ structure, sizes, direction });
};
/** 開閉した状態での配置 */
const folded = (s: Structure, hidden: Hidden, widths?: Widths) => {
  const v = visible(s, hidden);
  return setup(v.nodes, v.edges, widths);
};
const shown = (s: Structure, hidden: Hidden) => [...s.nodes.keys()].filter((id) => !hidden.has(id)).sort((a, b) => a - b);

const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const g = seedGraph();
const full = buildStructure(g.nodes, g.edges);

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

  it("注目だけにすると、注目したノードまでの道すじが残り、ほかの枝は閉じる", () => {
    const star = (...ids: number[]) => buildStructure([...full.nodes.values()].map((n) => ({ ...n, interest: ids.includes(n.id) ? 1 as const : 0 as const })), [...full.treeEdge.values()]);
    const s = star(14);
    expect(same(onlyStarred(s), reveal(s, closeAll(s), 14))).toBe(true);
    expect(shown(s, onlyStarred(s))).toEqual([1, 2, 6, 7, 8, 14, 16]);
    expect(shown(s, onlyStarred(star(14, 12)))).toEqual([1, 2, 6, 7, 8, 12, 14, 16]);
    expect(same(onlyStarred(star()), shut)).toBe(true);
  });

  it("注目したノードの共通の親は、全部を含む一番下のノード", () => {
    const at = (cut: number[], ...ids: number[]) => meeting(buildStructure(
      [...full.nodes.values()].map((n) => ({ ...n, interest: ids.includes(n.id) ? 1 as const : 0 as const })),
      [...full.treeEdge.values()].filter((e) => !cut.includes(e.toId))));
    expect(at([], 14)).toBeNull(); // 1つだけなら、比べるものがない
    expect(at([], 12, 14)).toBe(2);
    expect(at([], 12, 14, 1)).toBe(1);
    expect(at([], 7, 9)).toBe(7); // 片方がもう片方の上にあるとき
    expect(at([12], 12, 14)).toBeNull(); // 別々の木
  });

  it("間が隠れていても、見えている先祖から線をつなぐ", () => {
    const v = visible(full, new Set([...full.nodes.keys()].filter((id) => ![1, 9, 10, 11].includes(id))));
    expect(v.edges.map((e) => [e.fromId, e.toId, e.kind])).toEqual(expect.arrayContaining([[1, 9, "flow"], [9, 10, "flow"], [10, 11, "flow"]]));
    expect(v.edges).toHaveLength(3);
  });
});

describe("見本のマップ", () => {
  it("本流は一直線", () => {
    const l = setup(g.nodes, g.edges)();
    for (const id of [2, 16, 6, 7, 8, 9, 15, 10, 11]) {
      const n = l.nodes.get(id)!;
      expect(n.x + n.w / 2).toBeCloseTo(0, 5);
    }
  });

  it("開閉の途中は前の配置から次の配置へつながる", () => {
    for (const dir of DIRS) {
      const a = folded(full, closeAll(full))(dir);
      const b = setup(g.nodes, g.edges)(dir);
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
  it("どう開閉しても、分岐・独立ノードがあっても重ならない", () => {
    const bad: string[] = [];
    for (let seed = 1; seed <= 200; seed++) {
      const r = random(seed);
      const size = 1 + Math.floor(r() * 35);
      const nodes: GraphNode[] = [];
      const edges: GraphEdge[] = [];
      for (let id = 1; id <= size; id++) {
        const text = (n: number) => "あ".repeat(1 + Math.floor(r() * n));
        nodes.push({ id, mapId: 1, title: text(16), role: null, gist: text(40), kind: "claim", level: 1 + Math.floor(r() * 3), origin: "original", interest: 0, renewed: false, talks: 0, work: null, artifacts: [], progress: null, running: false, resumeAt: null, groupId: null, tags: [], gate: null, link: null });
        if (id > 1 && r() < 0.95) edges.push({ id, fromId: r() < 0.6 ? id - 1 : 1 + Math.floor(r() * (id - 1)), toId: id, kind: r() < 0.6 ? "flow" : "branch", label: r() < 0.4 ? text(6) : "" });
      }
      const s = buildStructure(nodes, edges);
      const states: [string, Hidden][] = [["閉", closeAll(s)], ["1段", s.roots.reduce((h, r) => open(s, h, r), closeAll(s))], ["全部", ALL_OPEN]];
      let hidden = closeAll(s);
      for (let i = 0; i < 8; i++) {
        const some = shown(s, hidden);
        const id = some[Math.floor(r() * some.length)];
        hidden = r() < 0.7 ? open(s, hidden, id) : close(s, hidden, id, some[Math.floor(r() * some.length)]);
        for (const root of s.roots) if (hidden.has(root)) bad.push(`seed=${seed} 根が消えた`);
        states.push([`操作${i}`, hidden]);
      }
      for (const [name, h] of states) for (const dir of DIRS) {
        for (const o of findOverlaps(folded(s, h, seed % 2 ? undefined : { card: 190, gap: 16 })(dir))) bad.push(`seed=${seed} ${dir} ${name} ${o}`);
      }
    }
    expect(bad.slice(0, 10)).toEqual([]);
  });
});

describe("分岐だけで育つマップ", () => {
  it("本流がなくても、1段ずつ開く", () => {
    const s = buildStructure([1, 2, 3, 4, 5].map(node), edges);
    const shut = closeAll(s);
    expect(shown(s, shut)).toEqual([1]);
    expect(shown(s, open(s, shut, 1))).toEqual([1, 2, 3]);
    expect(shown(s, open(s, open(s, shut, 1), 2))).toEqual([1, 2, 3, 4, 5]);
  });

  const node = (id: number): GraphNode => ({ ...seedGraph().nodes[0], id, title: "題", gist: "要旨", level: 1 });
  const e = (id: number, fromId: number, toId: number, kind: GraphEdge["kind"] = "branch"): GraphEdge => ({ id, fromId, toId, kind, label: "" });
  const mid = (l: Layout, id: number) => { const n = l.nodes.get(id)!; return n.x + n.w / 2; };
  const edges = [e(1, 1, 2), e(2, 1, 3), e(3, 2, 4), e(4, 2, 5)];

  const box = (l: Layout, id: number) => l.nodes.get(id)!;

  it("一覧では、ファイル一覧のように字下げして上から順に積む", () => {
    const l = setup([1, 2, 3, 4, 5].map(node), edges)("list");
    const order = [1, 2, 4, 5, 3];
    order.slice(1).forEach((id, i) => expect(box(l, id).y).toBeGreaterThan(box(l, order[i]).y + box(l, order[i]).h));
    for (const x of edges) expect(box(l, x.toId).x).toBeGreaterThan(box(l, x.fromId).x);
    expect(box(l, 2).x).toBeCloseTo(box(l, 3).x);
    expect(box(l, 4).x).toBeCloseTo(box(l, 5).x);
  });

  it("横向きでは、子は必ず親の右に並ぶ", () => {
    const l = setup([1, 2, 3, 4, 5].map(node), edges)("horizontal");
    for (const x of edges) expect(box(l, x.toId).x).toBeGreaterThan(box(l, x.fromId).x + box(l, x.fromId).w);
    expect(box(l, 2).y).toBeLessThan(box(l, 3).y);
  });

  it("樹形では、子は必ず親の下に作った順で並び、親は子の中央に来る", () => {
    const l = setup([1, 2, 3, 4, 5].map(node), edges)();
    for (const x of edges) expect(box(l, x.toId).y).toBeGreaterThan(box(l, x.fromId).y + box(l, x.fromId).h);
    expect(mid(l, 2)).toBeLessThan(mid(l, 3));
    expect(mid(l, 1)).toBeCloseTo((mid(l, 2) + mid(l, 3)) / 2);
    expect(mid(l, 2)).toBeCloseTo((mid(l, 4) + mid(l, 5)) / 2);
  });

  it("続きは真下、分岐はその右の下の段に来る", () => {
    for (const dir of ["vertical", "list"] as const) {
    const l = setup([1, 2, 3].map(node), [e(1, 1, 2, "flow"), e(2, 1, 3)])(dir);
    expect(mid(l, 2)).toBeCloseTo(mid(l, 1));
    expect(box(l, 3).y).toBeCloseTo(box(l, 2).y);
    expect(box(l, 3).x).toBeGreaterThan(box(l, 2).x + box(l, 2).w);
    }
  });

  it("本流のどのノードにも枝があっても、右へ広がり続けない", () => {
    const n = 12;
    const many = Array.from({ length: n }, (_, i) => [...(i ? [e(i, i, i + 1, "flow")] : []), e(100 + i, i + 1, 100 + i), e(200 + i, i + 1, 200 + i)]).flat();
    const ids = Array.from({ length: n }, (_, i) => [i + 1, 100 + i, 200 + i]).flat();
    const l = setup(ids.map(node), many)("list");
    expect(l.bounds.w).toBeLessThan(1100);
    expect(findOverlaps(l)).toEqual([]);
  });
});

describe("横幅に収める", () => {
  it("上から下への並べ方では、詰めれば入る限り、開閉のどの段階でも画面の幅に収まる", () => {
    for (const dir of ["vertical", "list"] as const) for (const room of [760, 900, 1012, 1400]) {
      for (const h of [closeAll(full), open(full, closeAll(full), 2), close(full, ALL_OPEN, 2, 10), ALL_OPEN]) {
        const v = visible(full, h);
        const w = fitWidths(buildStructure(v.nodes, v.edges), dir, room);
        expect(setup(v.nodes, v.edges, w)(dir).bounds.w, `${dir} ${room}`).toBeLessThanOrEqual(room);
      }
    }
    expect(fitWidths(full, "vertical", 1400).card).toBe(300); // 余裕があるときは詰めない
  });
});

describe("壊れたデータ", () => {
  it("循環や二重の親があっても止まらない", () => {
    const node = (id: number): GraphNode => ({ id, mapId: 1, title: "t", role: null, gist: "g", kind: "claim", level: 1, origin: "original", interest: 0, renewed: false, talks: 0, work: null, artifacts: [], progress: null, running: false, resumeAt: null, groupId: null, tags: [], gate: null, link: null });
    const e = (id: number, fromId: number, toId: number, kind: GraphEdge["kind"] = "flow"): GraphEdge => ({ id, fromId, toId, kind, label: "" });
    const s = buildStructure([1, 2, 3].map(node), [e(1, 1, 2), e(2, 2, 3), e(3, 3, 1), e(4, 1, 3), e(5, 9, 1)]);
    expect(s.trees.list[0].cells.size).toBe(3);
    expect([...s.treeEdge.values()].map((x) => x.id)).toEqual([1, 2]);
    expect(shown(s, closeAll(s))).toEqual([1, 2, 3]);
  });
});

describe("作業マップ（git の履歴のような並び）", () => {
  const node = (id: number) => ({ ...g.nodes[0], id, title: `作業${id}` });
  const edge = (id: number, fromId: number, toId: number, kind: GraphEdge["kind"] = "flow"): GraphEdge => ({ id, fromId, toId, kind, label: "" });
  const build = (n: number, edges: GraphEdge[]) => buildStructure(Array.from({ length: n }, (_, i) => node(i + 1)), edges, true);

  it("最初の子はまっすぐ続き、2つ目は右の列へ分かれ、合流は全部の枝の下に来る", () => {
    // 1 → 2 → 4 → 5、1 → 3 が 5 へ合流し、5 → 6 からまた分かれる 7
    const s = build(7, [edge(1, 1, 2), edge(2, 1, 3, "branch"), edge(3, 2, 4), edge(4, 4, 5), edge(5, 3, 5, "merge"), edge(6, 5, 6), edge(7, 5, 7, "branch")]);
    expect([1, 2, 3, 4, 5, 6, 7].map((id) => [s.lanes!.row.get(id), s.lanes!.lane.get(id)])).toEqual([[0, 0], [1, 0], [1, 1], [2, 0], [3, 0], [4, 0], [4, 1]]);
  });
  it("下で分かれる枝を内側に置き、線を交差させない", () => {
    // 2 から 3 と 4、3 から 5 と 6 に分かれ、4 の枝（7 → 8）も 6 も、5 → 9 → 10 の 10 へ合流する
    const s = build(10, [edge(1, 1, 2), edge(2, 2, 3), edge(3, 2, 4, "branch"), edge(4, 3, 5), edge(5, 3, 6, "branch"), edge(6, 4, 7), edge(7, 7, 8), edge(8, 5, 9), edge(9, 9, 10), edge(10, 6, 10, "merge"), edge(11, 8, 10, "merge")]);
    expect([3, 5, 9, 10, 6, 4, 7, 8].map((id) => s.lanes!.lane.get(id))).toEqual([0, 0, 0, 0, 1, 2, 2, 2]);
    expect(countCrossings(s, s.lanes!)).toBe(0);
  });
  it("合流がなければ、どう分かれても交差しない", () => {
    for (let seed = 1; seed <= 150; seed++) {
      const rnd = random(seed);
      const n = 3 + Math.floor(rnd() * 30);
      const s = build(n, Array.from({ length: n - 1 }, (_, i) => edge(i + 1, 1 + Math.floor(rnd() * (i + 1)), i + 2)));
      expect(countCrossings(s, s.lanes!), `seed ${seed}`).toBe(0);
    }
  });
  it("輪になる合流は使わない", () => {
    const s = build(3, [edge(1, 1, 2), edge(2, 2, 3), edge(3, 3, 1, "merge")]);
    expect(s.merges).toEqual([]);
  });
  it.each(["vertical", "horizontal"] as const)("でたらめに分かれて合流しても、カードは重ならず、必ず前の作業より先に進む（%s）", (direction) => {
    for (let seed = 1; seed <= 150; seed++) {
      const rnd = random(seed);
      const n = 3 + Math.floor(rnd() * 22);
      const edges: GraphEdge[] = [];
      for (let to = 2; to <= n; to++) {
        const from = 1 + Math.floor(rnd() ** 0.5 * (to - 1));
        edges.push(edge(edges.length + 1, from, to));
        if (to > 3 && rnd() < 0.35) { const other = 1 + Math.floor(rnd() * (to - 1)); if (other !== from) edges.push(edge(edges.length + 1, other, to, "merge")); }
      }
      const s = build(n, edges);
      const l = computeLayout({ structure: s, sizes: fakeSizes(s, edges), direction });
      expect(findOverlaps(l), `seed ${seed}`).toEqual([]);
      expect(l.edges).toHaveLength(edges.length);
      const main = direction === "vertical" ? "y" : "x";
      for (const e of edges) expect(l.nodes.get(e.toId)![main]).toBeGreaterThan(l.nodes.get(e.fromId)![main]);
    }
  });
});
