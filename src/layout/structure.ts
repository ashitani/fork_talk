import type { Direction, GraphEdge, GraphNode } from "../types.ts";
import { assignLanes, type Lanes } from "./lanes.ts";

/** row は流れの向きの段。side は 0 が本流、-1 / 1 がその左右 */
export interface Cell { row: number; side: number }

/** 子の並べ方。どの子も親より下の段に置く */
export interface Arrange {
  /** 真下へ続く子 */
  main: number | null;
  /** main があるときは内側から順に左右へ。なければ right だけを使い、親の下に中央ぞろえ */
  left: number[]; right: number[];
}
/** 根ひとつぶんの木 */
export interface Tree { root: number; cells: Map<number, Cell>; arrange: Map<number, Arrange>; rows: number }

export interface Structure {
  nodes: Map<number, GraphNode>;
  /** 骨格の木での親。根は null */
  parent: Map<number, number | null>;
  children: Map<number, number[]>;
  /** 本流として真っすぐ続く子 */
  next: Map<number, number | null>;
  /** 木の親子をつなぐ辺（子 → 辺） */
  treeEdge: Map<number, GraphEdge>;
  roots: number[];
  /** ノード → 根 */
  rootOf: Map<number, number>;
  /** 根の順の木 */
  trees: Record<Direction, Tree[]>;
  neighbors: Map<number, number[]>;
  /** 合流の線。作業マップだけにある */
  merges: GraphEdge[];
  /** 作業マップの並べ方。会話マップでは null */
  lanes: Lanes | null;
}

export function buildStructure(nodes: GraphNode[], edges: GraphEdge[], work = false): Structure {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const parent = new Map<number, number | null>(nodes.map((n) => [n.id, null]));
  const children = new Map<number, number[]>(nodes.map((n) => [n.id, []]));
  const neighbors = new Map<number, number[]>(nodes.map((n) => [n.id, []]));
  const treeEdge = new Map<number, GraphEdge>();

  const reaches = (from: number, target: number) => {
    for (let n: number | null = from; n !== null; n = parent.get(n) ?? null) if (n === target) return true;
    return false;
  };
  // 作業マップでは、作った順の最初の子がまっすぐ続く
  const rank = work ? { flow: 0, branch: 0, merge: 0 } : { flow: 0, branch: 1, merge: 2 };
  const valid = edges.filter((e) => byId.has(e.fromId) && byId.has(e.toId) && e.fromId !== e.toId);
  for (const e of valid.filter((e) => e.kind !== "merge").sort((a, b) => rank[a.kind] - rank[b.kind] || a.id - b.id)) {
    // 親は1つだけ。二重の親や循環は、読み込んだファイルが壊れているときだけ起きるので、使わない
    if (parent.get(e.toId) !== null || reaches(e.fromId, e.toId)) continue;
    neighbors.get(e.fromId)!.push(e.toId);
    neighbors.get(e.toId)!.push(e.fromId);
    parent.set(e.toId, e.fromId);
    children.get(e.fromId)!.push(e.toId);
    treeEdge.set(e.toId, e);
  }

  const roots = nodes.filter((n) => parent.get(n.id) === null).map((n) => n.id);
  const order: number[] = []; // 親が必ず先に来る順
  const stack = [...roots].reverse();
  while (stack.length) {
    const n = stack.pop()!;
    order.push(n);
    stack.push(...[...children.get(n)!].reverse());
  }

  const next = new Map<number, number | null>();
  const depth = new Map<number, number>();
  for (const n of [...order].reverse()) {
    let best: number | null = null;
    for (const c of children.get(n)!) {
      if (work) { best ??= c; continue; }
      if (treeEdge.get(c)!.kind === "flow" && (best === null || depth.get(c)! > depth.get(best)!)) best = c;
    }
    next.set(n, best);
    depth.set(n, best === null ? 1 : depth.get(best)! + 1);
  }

  const rootOf = new Map<number, number>();
  for (const n of order) rootOf.set(n, rootOf.get(parent.get(n) ?? n) ?? n);
  const plan = (arrange: typeof arrangeList) => roots.map((root) =>
    arrange(root, (n) => next.get(n)!, (n) => children.get(n)!.filter((c) => c !== next.get(n))));
  const levels = plan(arrangeLevels);
  const trees = { vertical: levels, list: plan(arrangeList), horizontal: levels };

  const s: Structure = { nodes: byId, parent, children, next, treeEdge, roots, rootOf, trees, neighbors, merges: [], lanes: null };
  if (!work) return s;
  for (const e of valid) {
    // 輪になる線は、読み込んだデータが壊れているときだけ起きるので、使わない
    if (e.kind !== "merge" || after(s, e.toId).has(e.fromId)) continue;
    s.merges.push(e);
    neighbors.get(e.fromId)!.push(e.toId);
    neighbors.get(e.toId)!.push(e.fromId);
  }
  s.lanes = assignLanes(s);
  return s;
}

/** そのノードと、合流の先も含めて、それより後にある全部のノード */
export function after(s: Structure, id: number): Set<number> {
  const out = new Set([id]);
  for (const n of out) {
    for (const c of s.children.get(n)!) out.add(c);
    for (const e of s.merges) if (e.fromId === n) out.add(e.toId);
  }
  return out;
}
/** 合流できる組か。どちらかがもう一方の後にあるなら、すでにつながっている */
export const canMerge = (s: Structure, a: number, b: number) => !after(s, a).has(b) && !after(s, b).has(a);

/**
 * 上から下、または左から右へ育つ木。子は必ず親の次の段に置く。実際の位置はカードの大きさによるので layout.ts で求める。
 * 並びは作った順のままにし、枝が育っても左右が入れ替わらないようにする。
 */
function arrangeLevels(
  root: number,
  next: (n: number) => number | null,
  sides: (n: number) => number[],
): Tree {
  const cells = new Map<number, Cell>([[root, { row: 0, side: 0 }]]);
  const arrange = new Map<number, Arrange>();
  const queue = [root];
  let rows = 1;
  for (let i = 0; i < queue.length; i++) {
    const n = queue[i];
    const { row, side } = cells.get(n)!;
    const main = next(n);
    const left: number[] = [];
    const right: number[] = [];
    const kids = sides(n);
    const centered = main === null;
    kids.forEach((c, k) => {
      const goLeft = centered ? k < kids.length / 2 : k % 2 === 1;
      (goLeft && !centered ? left : right).push(c);
      cells.set(c, { row: row + 1, side: side || (goLeft ? -1 : 1) });
      queue.push(c);
    });
    if (main !== null) {
      cells.set(main, { row: row + 1, side });
      queue.push(main);
    }
    arrange.set(n, { main, left, right });
    rows = Math.max(rows, row + 1);
  }
  return { root, cells, arrange, rows };
}

/**
 * ファイル一覧のような字下げ。続きは真下、分岐は親の下に1段ずつ縦に積む。
 * 本流の途中の枝は本流の右に積み、前の枝が終わるまで次に枝を持つノードを下げるので、右へは広がり続けない。
 */
function arrangeList(
  root: number,
  next: (n: number) => number | null,
  sides: (n: number) => number[],
): Tree {
  const cells = new Map<number, Cell>();
  const arrange = new Map<number, Arrange>();
  /** 真っすぐ続く並びをまとめて置き、使った最後の段の次を返す */
  const place = (start: number, top: number, side: number): number => {
    let row = top;
    let busy = top; // 右側の枝がふさいでいる段の終わり
    for (let n: number | null = start; n !== null; n = next(n)) {
      const kids = sides(n);
      if (n !== start) row = Math.max(row + 1, kids.length ? busy - 1 : 0);
      cells.set(n, { row, side });
      const main = next(n);
      arrange.set(n, { main, left: [], right: kids });
      if (kids.length) busy = row + 1;
      for (const c of kids) busy = place(c, busy, 1);
    }
    return Math.max(row + 1, busy);
  };
  const rows = place(root, 0, 0);
  return { root, cells, arrange, rows };
}
