import type { Chapter, Direction, GraphEdge, GraphNode } from "../types.ts";

/** 章の頭につながる子孫のまとまり。章が1つもないマップでは本流の各ノードが頭になる */
export interface Group { headId: number; badge: string | null; members: number[] }

/** row は流れの向きの段。side は 0 が本流、-1 / 1 がその左右 */
export interface Cell { row: number; side: number }

/** 子の並べ方。どの子も親より下の段に置く */
export interface Arrange {
  /** 真下へ続く子 */
  main: number | null;
  /** 真下を、次の章へ向かう本流の線のために空けておく */
  lane: boolean;
  /** main か lane があるときは内側から順に左右へ。なければ right だけを使い、親の下に中央ぞろえ */
  left: number[]; right: number[];
}
/** まとまりの中の木 */
export interface Plan {
  /** 章の中での位置 */
  cell: Map<number, Cell>;
  /** 章の頭 → 章の中の木 */
  trees: Map<number, Tree>;
  /** 根ごとの、章どうしの木 */
  forests: Tree[];
}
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
  /** 木に入らない辺（合流など）。配置には影響しない */
  extraEdges: GraphEdge[];
  groupOf: Map<number, number>;
  groups: Map<number, Group>;
  groupParent: Map<number, number | null>;
  roots: number[];
  plans: Record<Direction, Plan>;
  /** 表示が始まる段階。0 = 章の頭 */
  tier: Map<number, number>;
  neighbors: Map<number, number[]>;
}

export function buildStructure(nodes: GraphNode[], edges: GraphEdge[], chapters: Chapter[]): Structure {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const parent = new Map<number, number | null>(nodes.map((n) => [n.id, null]));
  const children = new Map<number, number[]>(nodes.map((n) => [n.id, []]));
  const neighbors = new Map<number, number[]>(nodes.map((n) => [n.id, []]));
  const treeEdge = new Map<number, GraphEdge>();
  const extraEdges: GraphEdge[] = [];

  const reaches = (from: number, target: number) => {
    for (let n: number | null = from; n !== null; n = parent.get(n) ?? null) if (n === target) return true;
    return false;
  };
  const rank = { flow: 0, branch: 1, merge: 2 };
  const valid = edges.filter((e) => byId.has(e.fromId) && byId.has(e.toId) && e.fromId !== e.toId);
  for (const e of [...valid].sort((a, b) => rank[a.kind] - rank[b.kind] || a.id - b.id)) {
    neighbors.get(e.fromId)!.push(e.toId);
    neighbors.get(e.toId)!.push(e.fromId);
    if (e.kind === "merge" || parent.get(e.toId) !== null || reaches(e.fromId, e.toId)) {
      extraEdges.push(e);
      continue;
    }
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
      if (treeEdge.get(c)!.kind === "flow" && (best === null || depth.get(c)! > depth.get(best)!)) best = c;
    }
    next.set(n, best);
    depth.set(n, best === null ? 1 : depth.get(best)! + 1);
  }

  const badges = new Map(chapters.filter((c) => byId.has(c.headId)).map((c) => [c.headId, c.badge]));
  const heads = new Set<number>([...badges.keys(), ...roots]);
  if (badges.size === 0) for (const r of roots) for (let n: number | null = r; n !== null; n = next.get(n)!) heads.add(n);

  const groupOf = new Map<number, number>();
  const groups = new Map<number, Group>();
  const groupParent = new Map<number, number | null>();
  for (const n of order) {
    const p = parent.get(n)!;
    if (heads.has(n)) {
      groups.set(n, { headId: n, badge: badges.get(n) ?? null, members: [] });
      groupParent.set(n, p === null ? null : groupOf.get(p)!);
    }
    groupOf.set(n, heads.has(n) ? n : groupOf.get(p!)!);
    groups.get(groupOf.get(n)!)!.members.push(n);
  }

  // 章どうしの配置
  const groupChildren = new Map<number, number[]>([...groups.keys()].map((g) => [g, []]));
  for (const [g, p] of groupParent) if (p !== null) groupChildren.get(p)!.push(g);
  const groupNext = (g: number): number | null => {
    for (let n: number | null = g; n !== null; n = next.get(n)!) if (groupOf.get(n) !== g) return groupOf.get(n)!;
    return null;
  };
  const plan = (arrangeTree: typeof arrangeList): Plan => {
    const cell = new Map<number, Cell>();
    const trees = new Map<number, Tree>();
    for (const g of groups.values()) {
      const inside = (n: number | null) => (n !== null && groupOf.get(n) === g.headId ? n : null);
      const tree = arrangeTree(
        g.headId,
        (n) => inside(next.get(n)!),
        (n) => children.get(n)!.filter((c) => c !== next.get(n) && inside(c) !== null),
        (n) => next.get(n) !== null && inside(next.get(n)!) === null,
      );
      trees.set(g.headId, tree);
      for (const [id, c] of tree.cells) cell.set(id, c);
    }
    const forests = roots.map((root) =>
      arrangeTree(root, groupNext, (g) => groupChildren.get(g)!.filter((c) => c !== groupNext(g)), () => false));
    return { cell, trees, forests };
  };
  const levels = plan(arrangeLevels);
  const plans = { vertical: levels, list: plan(arrangeList), horizontal: levels };

  // 本流は自分の抽象度、脇道は親より先に現れない
  const tier = new Map<number, number>();
  for (const n of order) {
    const level = Math.min(3, Math.max(1, byId.get(n)!.level));
    if (heads.has(n)) tier.set(n, 0);
    else if (plans.vertical.cell.get(n)!.side === 0) tier.set(n, Math.min(2, level));
    else tier.set(n, Math.min(3, Math.max(2, level, tier.get(parent.get(n)!)!)));
  }

  return { nodes: byId, parent, children, next, treeEdge, extraEdges, groupOf, groups, groupParent, roots, plans, tier, neighbors };
}

/**
 * 上から下、または左から右へ育つ木。子は必ず親の次の段に置く。実際の位置はカードの大きさによるので layout.ts で求める。
 * 並びは作った順のままにし、枝が育っても左右が入れ替わらないようにする。
 */
function arrangeLevels(
  root: number,
  next: (n: number) => number | null,
  sides: (n: number) => number[],
  leaves: (n: number) => boolean,
): Tree {
  const cells = new Map<number, Cell>([[root, { row: 0, side: 0 }]]);
  const arrange = new Map<number, Arrange>();
  const queue = [root];
  let rows = 1;
  for (let i = 0; i < queue.length; i++) {
    const n = queue[i];
    const { row, side } = cells.get(n)!;
    const main = next(n);
    // 枝の先から別の章へ出る線は章の外側を回るので、真下を空けるのは本流だけでよい
    const lane = main === null && side === 0 && leaves(n);
    const left: number[] = [];
    const right: number[] = [];
    const kids = sides(n);
    const centered = main === null && !lane;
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
    arrange.set(n, { main, lane, left, right });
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
  leaves: (n: number) => boolean,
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
      arrange.set(n, { main, lane: main === null && side === 0 && leaves(n), left: [], right: kids });
      if (kids.length) busy = row + 1;
      for (const c of kids) busy = place(c, busy, 1);
    }
    return Math.max(row + 1, busy);
  };
  const rows = place(root, 0, 0);
  return { root, cells, arrange, rows };
}

export function hopsFrom(s: Structure, focus: number): Map<number, number> {
  const hops = new Map([[focus, 0]]);
  const queue = [focus];
  for (let i = 0; i < queue.length; i++) {
    for (const n of s.neighbors.get(queue[i]) ?? []) {
      if (hops.has(n)) continue;
      hops.set(n, hops.get(queue[i])! + 1);
      queue.push(n);
    }
  }
  return hops;
}
