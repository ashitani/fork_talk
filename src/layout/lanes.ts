import type { Direction, GraphEdge } from "../types.ts";
import { soundGroups } from "./groups.ts";
import { MARGIN, type EdgePath, type Frame, type Layout, type NodeBox, type Point, type Sizes } from "./layout.ts";
import type { Structure } from "./structure.ts";

/**
 * 作業マップの並べ方。git の履歴のように、手前の作業が全部終わる段の次に置き、
 * 最初の子は同じ列をまっすぐ進み、2つ目からは右の空いた列へ分かれる。合流して終わった列は、下でまた使う。
 * 枝を左から置く順は、線の交差がいちばん少ないものを選ぶ。作った順で交差しなければ、そのまま使う。
 * グループは続いた段に置き、枠で囲む。枠の中によその作業が入ってしまうときは、グループの段をほかの作業と分ける。
 */
export interface Lanes { row: Map<number, number>; lane: Map<number, number>; groups: GroupArea[] }
/** グループが占める段と列の、初めと終わり */
export interface GroupArea { id: number; rows: [number, number]; lanes: [number, number] }
type Cells = Pick<Lanes, "row" | "lane">;

export function assignLanes(s: Structure): Lanes {
  const before = new Map<number, number[]>([...s.nodes.keys()].map((id) => [id, []]));
  const into = new Map<number, number[]>(); // 合流の線の、出る側 → 届く側
  for (const [id, e] of s.treeEdge) before.get(id)!.push(e.fromId);
  for (const e of s.merges) { before.get(e.toId)!.push(e.fromId); into.set(e.fromId, [...(into.get(e.fromId) ?? []), e.toId]); }
  const members = soundGroups(s);
  const beside = solve(s, into, rowsOf(s, before, members, false), members);
  // 枠によその作業が入るか、枠どうしが重なる
  return intrusions(beside, members) ? solve(s, into, rowsOf(s, before, members, true), members) : beside;
}

/** 手前の作業が全部終わる段の次に置く。グループは、出入りのない続いた段にまとめる。apart なら、その段にほかの作業を置かない */
function rowsOf(s: Structure, before: Map<number, number[]>, members: Map<number, number[]>, apart: boolean): Map<number, number> {
  const groupOf = new Map([...members].flatMap(([g, ids]) => ids.map((id) => [id, g] as const)));
  /** グループの中だけで数えた段 */
  const inner = new Map<number, number>();
  const innerOf = (id: number): number => {
    if (!inner.has(id)) inner.set(id, Math.max(-1, ...before.get(id)!.filter((p) => groupOf.get(p) === groupOf.get(id)).map(innerOf)) + 1);
    return inner.get(id)!;
  };
  const row = new Map<number, number>();
  const top = new Map<number, number>();
  const rowOf = (id: number): number => {
    if (row.has(id)) return row.get(id)!;
    const g = groupOf.get(id);
    if (g === undefined) row.set(id, Math.max(-1, ...before.get(id)!.map(rowOf)) + 1);
    else {
      if (!top.has(g)) top.set(g, Math.max(0, ...members.get(g)!.flatMap((m) => before.get(m)!.filter((p) => groupOf.get(p) !== g).map((p) => rowOf(p) + 1 - innerOf(m)))));
      row.set(id, top.get(g)! + innerOf(id));
    }
    return row.get(id)!;
  };
  for (const id of s.nodes.keys()) rowOf(id);
  if (!apart) return row;

  // グループを前後の順に1列に並べ、ほかの作業は、自分より前にある最後のグループのすぐ後に置く
  const order: number[] = [];
  const visited = new Set<number>();
  const seen = new Set<number>();
  const visit = (id: number) => {
    if (seen.has(id)) return;
    seen.add(id);
    before.get(id)!.forEach(visit);
    const g = groupOf.get(id);
    if (g !== undefined) enter(g);
  };
  const enter = (g: number) => {
    if (visited.has(g)) return;
    visited.add(g);
    members.get(g)!.forEach(visit);
    order.push(g);
  };
  [...members.keys()].sort((a, b) => top.get(a)! - top.get(b)! || a - b).forEach(enter);
  const place = new Map(order.map((g, i) => [g, i]));
  const stages = new Map<number, number>();
  const stageOf = (id: number): number => {
    if (!stages.has(id)) stages.set(id, Math.max(0, ...before.get(id)!.map((p) => { const g = groupOf.get(p); return g === undefined ? stageOf(p) : place.get(g)! + 1; })));
    return stages.get(id)!;
  };
  const free = [...s.nodes.keys()].filter((id) => !groupOf.has(id)).sort((a, b) => row.get(a)! - row.get(b)!);
  const out = new Map<number, number>();
  let at = 0;
  for (let i = 0; i <= order.length; i++) {
    const from = at;
    const mine = free.filter((id) => stageOf(id) === i);
    for (const id of mine) {
      const r = Math.max(from - 1, ...before.get(id)!.filter((p) => mine.includes(p)).map((p) => out.get(p)!)) + 1;
      out.set(id, r);
      at = Math.max(at, r + 1);
    }
    if (i === order.length) break;
    const ids = members.get(order[i])!;
    for (const id of ids) out.set(id, at + innerOf(id));
    at += Math.max(...ids.map(innerOf)) + 1;
  }
  return out;
}

const areas = (members: Map<number, number[]>, { row, lane }: Cells): GroupArea[] => [...members].map(([id, ids]) => {
  const range = (of: Map<number, number>): [number, number] => { const v = ids.map((n) => of.get(n)!); return [Math.min(...v), Math.max(...v)]; };
  return { id, rows: range(row), lanes: range(lane) };
});
/** 枠の中に入ってしまう、よその作業と、ほかの枠の数 */
function intrusions({ row, lane }: Cells, members: Map<number, number[]>): number {
  const groups = areas(members, { row, lane });
  const meets = (a: [number, number], b: [number, number]) => a[0] <= b[1] && b[0] <= a[1];
  let count = 0;
  groups.forEach((g, i) => {
    const mine = new Set(members.get(g.id));
    for (const [id, r] of row) if (!mine.has(id) && meets(g.rows, [r, r]) && meets(g.lanes, [lane.get(id)!, lane.get(id)!])) count++;
    for (const o of groups.slice(i + 1)) if (meets(g.rows, o.rows) && meets(g.lanes, o.lanes)) count++;
  });
  return count;
}

function solve(s: Structure, into: Map<number, number[]>, row: Map<number, number>, members: Map<number, number[]>): Lanes {
  const starts = [...s.nodes.keys()].filter((id) => { const p = s.parent.get(id)!; return p === null || s.next.get(p) !== id; });
  const edge = (id: number) => s.treeEdge.get(id)?.id ?? -1;
  starts.sort((a, b) => row.get(a)! - row.get(b)! || edge(a) - edge(b) || a - b);

  /** 渡した順に、親の列より右の、空いているいちばん左の列へ置く。outside なら、同じ段にある枝の隙間には入れず、全部の外側に置く。親の列がまだ決まっていない順なら null */
  const place = (order: number[], outside: boolean): Map<number, number> | null => {
    const lane = new Map<number, number>();
    const used: [from: number, to: number][][] = [];
    for (const start of order) {
      const p = s.parent.get(start)!;
      if (p !== null && !lane.has(p)) return null;
      const line = [start];
      for (let n = s.next.get(start)!; n !== null; n = s.next.get(n)!) line.push(n);
      const last = line.at(-1)!;
      // 分かれた所から、合流する手前まで、線もこの列を通る
      const from = p === null ? row.get(start)! : row.get(p)! + 1;
      const to = Math.max(row.get(last)!, ...(into.get(last) ?? []).map((t) => row.get(t)! - 1));
      let at = p === null ? 0 : lane.get(p)! + 1;
      const taken = (l: number) => used[l]?.some(([a, b]) => a <= to && from <= b);
      if (outside) for (let l = at; l < used.length; l++) { if (taken(l)) at = l + 1; }
      while (taken(at)) at++;
      (used[at] ??= []).push([from, to]);
      for (const id of line) lane.set(id, at);
    }
    return lane;
  };
  interface Plan { order: number[]; lane: Map<number, number>; crossings: number; width: number }
  const better = (a: Plan, b: Plan) => a.crossings < b.crossings || (a.crossings === b.crossings && a.width < b.width);
  const plan = (order: number[]): Plan | null => {
    const [tight, wide] = [false, true].map((outside): Plan | null => {
      const lane = place(order, outside);
      return lane && { order, lane, crossings: countCrossings(s, { row, lane }) + intrusions({ row, lane }, members), width: Math.max(0, ...lane.values()) };
    });
    return tight && wide && better(wide, tight) ? wide : tight;
  };
  let tries = Math.ceil(MAX_WORK / (s.treeEdge.size + s.merges.length + 1));
  /** 枝を1本ずつ別の順番へ動かし、良くなるかぎり続ける */
  const improve = (from: Plan): Plan => {
    let best = from;
    for (let moved = true; moved && best.crossings;) {
      moved = false;
      const { order } = best;
      for (let i = 0; i < order.length; i++) for (let j = 0; j < order.length; j++) {
        if (i === j || tries <= 0) continue;
        const to = order.toSpliced(i, 1);
        to.splice(j, 0, order[i]);
        const p = plan(to);
        if (!p) continue;
        tries--;
        if (better(p, best)) { best = p; moved = true; }
      }
    }
    return best;
  };

  const made = plan(starts)!;
  const done = (lane: Map<number, number>): Lanes => ({ row, lane, groups: areas(members, { row, lane }) });
  if (!made.crossings) return done(made.lane);
  // 下で分かれる枝ほど内側に置くと、合流がなければ交差しない。作った順と、この順の両方から探す
  const inner: number[] = [];
  const visit = (start: number) => {
    inner.push(start);
    const line = [start];
    for (let n = s.next.get(start)!; n !== null; n = s.next.get(n)!) line.push(n);
    for (const id of line.reverse()) for (const c of s.children.get(id)!) if (c !== s.next.get(id)) visit(c);
  };
  for (const root of starts) if (s.parent.get(root) === null) visit(root);
  const nested = plan(inner)!;
  const a = improve(made);
  const b = a.crossings ? improve(nested) : a;
  return done((better(b, a) ? b : a).lane);
}

/** 並べ方を探す手間（試す回数 × 線の数）の上限。大きな地図でも描画を待たせない */
const MAX_WORK = 15000;

/** グループの枠の余白。name は、名前を書く側。side は、狭い画面でも隣の枠に触れない幅 */
const FRAME = { name: 30, pad: 8, side: 6 };

/** 線が曲がる位置。main は流れの向き、cross は列の向き */
interface Grid {
  out: (id: number) => number;
  end: (id: number) => number;
  /** その段のすぐ後で分岐する所と、その段のすぐ前で合流する所 */
  fork: (row: number) => number;
  join: (row: number) => number;
  lane: (lane: number) => number;
  /** 列の脇。dir は -1 が手前、1 が奥 */
  beside: (lane: number, dir: 1 | -1) => number;
}

function route(s: Structure, { row, lane }: Cells, e: GraphEdge, g: Grid): [main: number, cross: number][] {
  const [a, b] = [row.get(e.fromId)!, row.get(e.toId)!];
  const [la, lb] = [lane.get(e.fromId)!, lane.get(e.toId)!];
  const [from, to] = [g.lane(la), g.lane(lb)];
  const path: [main: number, cross: number][] = [[g.out(e.fromId), from]];
  if (e.kind !== "merge") {
    if (la !== lb) path.push([g.fork(a), from], [g.fork(a), to]);
  } else if (s.next.get(e.fromId) != null && b > a + 1) {
    // 自分の列はまだ続くので、届く先の列の脇を下りる
    const side = g.beside(lb, la > lb ? 1 : -1);
    path.push([g.join(a + 1), from], [g.join(a + 1), side], [g.join(b), side], [g.join(b), to]);
  } else if (la !== lb) path.push([g.join(b), from], [g.join(b), to]);
  path.push([g.end(e.toId), to]);
  return path;
}

/** 線どうしが交わるか、重なって見分けられなくなる所の数。同じ所から出る線と、同じ所へ届く線は、束ねて見せるので数えない */
export function countCrossings(s: Structure, lanes: Cells): number {
  const grid: Grid = {
    out: (id) => lanes.row.get(id)! + 0.2, end: (id) => lanes.row.get(id)! - 0.2,
    fork: (r) => r + 0.6, join: (r) => r - 0.6, lane: (l) => l, beside: (l, dir) => l + dir / 2,
  };
  interface Line { e: GraphEdge; at: number; lo: number; hi: number }
  const along: Line[] = []; // 流れの向きの線
  const across: Line[] = [];
  for (const e of [...s.treeEdge.values(), ...s.merges]) {
    const path = route(s, lanes, e, grid);
    for (let i = 1; i < path.length; i++) {
      const [[m, c], [n, d]] = [path[i - 1], path[i]];
      if (c === d) along.push({ e, at: c, lo: Math.min(m, n), hi: Math.max(m, n) });
      else across.push({ e, at: m, lo: Math.min(c, d), hi: Math.max(c, d) });
    }
  }
  let count = 0;
  for (const h of across) for (const v of along) if (h.e !== v.e && h.lo < v.at && v.at < h.hi && v.lo < h.at && h.at < v.hi) count++;
  for (const list of [along, across]) list.forEach((a, i) => {
    for (let j = i + 1; j < list.length; j++) {
      const b = list[j];
      if (a.at === b.at && a.lo < b.hi && b.lo < a.hi && a.e.fromId !== b.e.fromId && a.e.toId !== b.e.toId) count++;
    }
  });
  return count;
}

export function computeLanes({ structure: s, sizes, direction }: { structure: Structure; sizes: Sizes; direction: Direction }): Layout {
  const vertical = direction !== "horizontal";
  const { row, lane, groups } = s.lanes!;
  // 枠と、その名前が入るだけ、グループの前後の段を空ける
  const head = (r: number) => (groups.some((g) => g.rows[0] === r) ? (vertical ? FRAME.name : FRAME.pad) : 0);
  const foot = (r: number) => (groups.some((g) => g.rows[1] === r) ? FRAME.pad : 0);
  const gap = vertical ? 60 : 116;
  const space = vertical ? sizes.gap : 40;
  const pt = (main: number, cross: number): Point => (vertical ? { x: cross, y: main } : { x: main, y: cross });
  const size = (id: number) => { const c = sizes.cards.get(id)!; return vertical ? { main: c.h, cross: c.w } : { main: c.w, cross: c.h }; };
  const rows: number[] = [];
  const lanes: number[] = [];
  for (const id of s.nodes.keys()) {
    const z = size(id);
    rows[row.get(id)!] = Math.max(rows[row.get(id)!] ?? 0, z.main + (s.nodes.get(id)!.gate ? 4 : MARGIN) * 2);
    lanes[lane.get(id)!] = Math.max(lanes[lane.get(id)!] ?? 0, z.cross + MARGIN * 2);
  }
  // 丸だけの段のまわりは詰める。分岐と合流の線が曲がるだけの幅は残す
  const only = rows.map(() => true);
  for (const n of s.nodes.values()) if (!n.gate) only[row.get(n.id)!] = false;
  const after = (r: number) => (only[r] || only[r + 1] ? (vertical ? 34 : 60) : gap);
  const place = (list: number[], between: (i: number) => number, pre = (_: number) => 0, post = pre) => {
    let at = 0;
    return Array.from(list, (v = 0, i) => { const from = at + pre(i); at = from + v + post(i) + between(i); return { from, to: from + v, mid: from + v / 2 }; });
  };
  const R = place(rows, after, head, foot);
  const L = place(lanes, () => space);

  const nodes = new Map<number, NodeBox>();
  for (const id of s.nodes.keys()) {
    const { w, h } = sizes.cards.get(id)!;
    const main = R[row.get(id)!].mid;
    const cross = L[lane.get(id)!].mid;
    const q = pt(main, cross);
    nodes.set(id, { id, x: q.x - w / 2, y: q.y - h / 2, w, h, opacity: 1, port: pt(main + size(id).main / 2, cross) });
  }

  const edges: EdgePath[] = [];
  // 同じ帯で合流と分岐が起きても重ならないよう、合流は帯の手前、分岐は奥で曲がる
  const grid: Grid = {
    out: (id) => R[row.get(id)!].mid + size(id).main / 2, end: (id) => R[row.get(id)!].mid - size(id).main / 2,
    fork: (r) => R[r].to + foot(r) + after(r) * 0.62, join: (r) => R[r].from - head(r) - after(r - 1) * 0.68,
    lane: (l) => L[l].mid, beside: (l, dir) => (dir > 0 ? L[l].to : L[l].from) + (dir * space) / 2,
  };
  for (const e of [...s.treeEdge.values(), ...s.merges]) {
    const path = route(s, s.lanes!, e, grid);
    edges.push({ id: e.id, fromId: e.fromId, toId: e.toId, kind: e.kind, points: path.map(([m, c]) => pt(m, c)), opacity: 1, label: null });
  }

  const frames = groups.map((g): Frame => {
    const [m0, m1] = [R[g.rows[0]].from - head(g.rows[0]), R[g.rows[1]].to + FRAME.pad];
    const [c0, c1] = [L[g.lanes[0]].from - (vertical ? FRAME.side : FRAME.name), L[g.lanes[1]].to + FRAME.side];
    const [a, b] = [pt(m0, c0), pt(m1, c1)];
    return { id: g.id, x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y, opacity: 1 };
  });

  const xs = [...nodes.values()].flatMap((n) => [n.x - MARGIN, n.x + n.w + MARGIN]).concat(edges.flatMap((e) => e.points.map((p) => p.x)), frames.flatMap((f) => [f.x, f.x + f.w]));
  const ys = [...nodes.values()].flatMap((n) => [n.y - MARGIN, n.y + n.h + MARGIN]).concat(frames.flatMap((f) => [f.y, f.y + f.h]));
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { nodes, edges, frames, bounds: nodes.size ? { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y } : { x: 0, y: 0, w: 0, h: 0 } };
}
