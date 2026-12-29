import type { Direction, EdgeKind } from "../types.ts";
import type { Structure, Tree } from "./structure.ts";

export interface Rect { x: number; y: number; w: number; h: number }
export interface Point { x: number; y: number }

/** カードの実寸 */
export interface CardSize { w: number; h: number }
export interface Sizes {
  cards: Map<number, CardSize>;
  /** 辺ラベルの幅 */
  edgeLabels: Map<number, number>;
  /** 上から下へ並べるときの、カードの左右の間隔 */
  gap: number;
}

export interface LayoutInput { structure: Structure; sizes: Sizes; direction: Direction }

export interface NodeBox extends Rect {
  id: number;
  opacity: number;
  /** 子への線が出る所。開閉のボタンを置く */
  port: Point;
}
export interface EdgePath {
  id: number; fromId: number; toId: number; kind: EdgeKind;
  points: Point[]; opacity: number;
  label: (Rect & { text: string }) | null;
}
export interface Layout { nodes: Map<number, NodeBox>; edges: EdgePath[]; bounds: Rect }

/** 番号・重なり表現・開閉ボタンのはみ出しが収まる、カード周囲の余白 */
export const MARGIN = 12;
const EDGE_LABEL_H = 20;
/** 一覧で、分岐を親より右へ下げる幅 */
const INDENT = 48;

export const smooth = (lo: number, hi: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
};

/**
 * 木を、子が必ず親の次の段に来るように並べる。段ごとの左右の端どうしを突き合わせて、部分木を詰める。
 * span は各要素が左右に要る幅（間隔を含む）。
 */
function tidy(tree: Tree, span: (id: number) => [number, number]): Map<number, number> {
  interface Edge { lo: number[]; hi: number[] } // 自分の段からの、段ごとの左右の端
  const offset = new Map<number, number>([[tree.root, 0]]);
  const outline = new Map<number, Edge>();
  const order = [...tree.cells.keys()]; // 親が先
  for (const id of [...order].reverse()) {
    const { main, left, right } = tree.arrange.get(id)!;
    const below: Edge = { lo: [], hi: [] };
    const merge = (o: Edge, by: number) => o.lo.forEach((_, r) => {
      below.lo[r] = Math.min(below.lo[r] ?? Infinity, o.lo[r] + by);
      below.hi[r] = Math.max(below.hi[r] ?? -Infinity, o.hi[r] + by);
    });
    if (main !== null) {
      offset.set(main, 0);
      merge(outline.get(main)!, 0);
    }
    for (const [kids, d] of [[right, 1], [left, -1]] as const) {
      for (const c of kids) {
        const o = outline.get(c)!;
        let by = below.lo.length ? -Infinity : 0;
        for (let r = 0; r < Math.min(o.lo.length, below.lo.length); r++) by = Math.max(by, d > 0 ? below.hi[r] - o.lo[r] : o.hi[r] - below.lo[r]);
        offset.set(c, d * by);
        merge(o, d * by);
      }
    }
    if (main === null && right.length) {
      const mid = (offset.get(right[0])! + offset.get(right.at(-1)!)!) / 2;
      for (const c of right) offset.set(c, offset.get(c)! - mid);
      below.lo = below.lo.map((v) => v - mid);
      below.hi = below.hi.map((v) => v - mid);
    }
    const [lo, hi] = span(id);
    outline.set(id, { lo: [lo, ...below.lo], hi: [hi, ...below.hi] });
  }
  const at = new Map<number, number>([[tree.root, 0]]);
  for (const id of order) {
    const { main, left, right } = tree.arrange.get(id)!;
    for (const c of main === null ? [...left, ...right] : [main, ...left, ...right]) at.set(c, at.get(id)! + offset.get(c)!);
  }
  return at;
}

/** 字下げで並べる。枝は左端をそろえて親の下に積み、真下に本流があるときはその右に積む */
function indent(tree: Tree, span: (id: number) => [number, number], lane: number, step: number, spine: Map<number, number>): Map<number, number> {
  interface Edge { lo: number[]; hi: number[] }
  const offset = new Map<number, number>([[tree.root, 0]]);
  const outline = new Map<number, Edge>();
  const order = [...tree.cells.keys()]; // 親が先
  const row = (id: number) => tree.cells.get(id)!.row;
  for (const id of [...order].reverse()) {
    const { main, right } = tree.arrange.get(id)!;
    const [lo, hi] = span(id);
    const all: Edge = { lo: [lo], hi: [hi] };
    const put = (r: number, a: number, b: number) => {
      all.lo[r] = Math.min(all.lo[r] ?? Infinity, a);
      all.hi[r] = Math.max(all.hi[r] ?? -Infinity, b);
    };
    const pass = main !== null ? row(main) : row(id) + 1;
    for (let r = 1; r < pass - row(id); r++) put(r, -lane, lane); // 本流の線だけが通る段
    if (main !== null) {
      offset.set(main, 0);
      const o = outline.get(main)!;
      o.lo.forEach((v, r) => put(r + row(main) - row(id), v, o.hi[r]));
    }
    if (right.length) {
      const beside = main !== null;
      let x = lo;
      if (beside) for (let r = 1; r < all.hi.length; r++) {
        if (right.some((c) => r >= row(c) - row(id) && r < row(c) - row(id) + outline.get(c)!.lo.length)) x = Math.max(x, all.hi[r]);
      }
      if (!beside) x += step;
      spine.set(id, x); // 枝はすべてこの右に収まるので、縦線はどのカードにも触れない
      for (const c of right) {
        const o = outline.get(c)!;
        const at = x - Math.min(...o.lo);
        offset.set(c, at);
        // 縦線が通るので、どの段も左端までふさがっているとみなす
        o.lo.forEach((_, r) => put(r + row(c) - row(id), x, o.hi[r] + at));
      }
    }
    outline.set(id, all);
  }
  const at = new Map<number, number>([[tree.root, 0]]);
  for (const id of order) {
    const { main, right } = tree.arrange.get(id)!;
    if (right.length) spine.set(id, spine.get(id)! + at.get(id)!);
    for (const c of main === null ? right : [main, ...right]) at.set(c, at.get(id)! + offset.get(c)!);
  }
  return at;
}

/** main = 流れの向き、cross = それに直交する向き */
interface Span { main: number; cross: number }

/** 渡された構造のノードを全部並べる。畳んだノードは、渡す前に除いておく（fold.ts） */
export function computeLayout({ structure: s, sizes, direction }: LayoutInput): Layout {
  const vertical = direction !== "horizontal";
  const list = direction === "list";
  const gapMain = list ? 28 : vertical ? 60 : 116;
  const gapCross = vertical ? sizes.gap : 40;
  // 縦線が親カードの左端より内側を通るだけの幅は残す
  const step = Math.max(30, Math.min(INDENT, sizes.gap));
  const pt = (main: number, cross: number): Point => (vertical ? { x: cross, y: main } : { x: main, y: cross });
  const half = (id: number): Span => {
    const c = sizes.cards.get(id)!;
    return vertical ? { main: c.h / 2, cross: c.w / 2 } : { main: c.w / 2, cross: c.h / 2 };
  };

  // --- 木ごとに段と列を決め、横に並べる
  interface Block { tree: Tree; rowStart: number[]; rowEnd: number[]; lo: number; hi: number }
  const blocks = new Map<number, Block>();
  const center = new Map<number, Span>();
  /** 一覧で、親から枝へ下ろす縦線の位置 */
  const spine = new Map<number, number>();
  let shift: number | null = null;
  for (const tree of s.trees[direction]) {
    const rowSize: number[] = Array.from({ length: tree.rows }, () => 0);
    for (const [id, { row }] of tree.cells) rowSize[row] = Math.max(rowSize[row], (half(id).main + MARGIN) * 2);
    const rowStart: number[] = [];
    const rowEnd: number[] = [];
    let at = 0;
    for (const size of rowSize) {
      rowStart.push(at);
      rowEnd.push(at + size);
      at += size + gapMain;
    }
    const span = (id: number): [number, number] => {
      const w = half(id).cross + MARGIN + gapCross / 2;
      return [-w, w];
    };
    const own = new Map<number, number>();
    const cross = list ? indent(tree, span, gapCross / 2, step, own) : tidy(tree, span);
    let lo = Infinity;
    let hi = -Infinity;
    for (const [id, c] of cross) {
      lo = Math.min(lo, c - half(id).cross - MARGIN);
      hi = Math.max(hi, c + half(id).cross + MARGIN);
    }
    const dx: number = shift === null ? 0 : shift - lo;
    for (const [id, c] of cross) {
      const { row } = tree.cells.get(id)!;
      center.set(id, { main: (rowStart[row] + rowEnd[row]) / 2, cross: c + dx });
      // 枝を閉じていても、開いたときと同じ所にボタンを置く
      spine.set(id, (own.get(id) ?? c + span(id)[0] + step) + dx);
    }
    blocks.set(tree.root, { tree, rowStart, rowEnd, lo: lo + dx, hi: hi + dx });
    shift = hi + dx + gapCross * 2; // 間は、両側の合流の線が通れるように空ける
  }

  const blockOf = (id: number) => blocks.get(s.rootOf.get(id)!)!;
  const cellOf = (id: number) => blockOf(id).tree.cells.get(id)!;
  const start = (id: number) => center.get(id)!.main - half(id).main;
  const end = (id: number) => center.get(id)!.main + half(id).main;
  /** ノードの行の直後と直前にある、カードのない帯 */
  const afterRow = (id: number) => blockOf(id).rowEnd[cellOf(id).row] + gapMain / 2;
  const beforeRow = (id: number) => blockOf(id).rowStart[cellOf(id).row] - gapMain / 2;

  const nodes = new Map<number, NodeBox>();
  for (const [id, at] of center) {
    const { w, h } = sizes.cards.get(id)!;
    const q = pt(at.main, at.cross);
    const main = blockOf(id).tree.arrange.get(id)!.main;
    nodes.set(id, { id, x: q.x - w / 2, y: q.y - h / 2, w, h, opacity: 1, port: pt(end(id), list && main === null ? spine.get(id)! : at.cross) });
  }

  // --- 辺
  const edges: EdgePath[] = [];
  /** seg は、ラベルを載せる線の番号。その線に収まるときだけ出す。null は、空いた帯に置くので調べなくてよい */
  const push = (e: { id: number; fromId: number; toId: number; kind: EdgeKind; label: string }, path: Span[], seg: number | null, at?: Span) => {
    const points = path.map((q) => pt(q.main, q.cross));
    const w = sizes.edgeLabels.get(e.id) ?? 0;
    const a = points[seg ?? 0];
    const b = points[(seg ?? 0) + 1];
    const room = seg === null ? Infinity : Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
    const fits = e.label && w > 0 && room >= (a.x === b.x ? EDGE_LABEL_H : w) + 4;
    const mid = at ? pt(at.main, at.cross) : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    edges.push({
      id: e.id, fromId: e.fromId, toId: e.toId, kind: e.kind, points, opacity: 1,
      label: fits ? { x: mid.x - w / 2, y: mid.y - EDGE_LABEL_H / 2, w, h: EDGE_LABEL_H, text: e.label } : null,
    });
  };
  /** 帯の中で、届く先の列に収まるラベル位置。列ごとに分かれるので隣のラベルとぶつからない */
  const besideCorner = (edgeId: number, main: number, from: number, to: number): Span => {
    const size = vertical ? (sizes.edgeLabels.get(edgeId) ?? 0) : EDGE_LABEL_H;
    // ほぼ真下なら、曲がり角ではなく線の上に置く
    if (Math.abs(from - to) < size + 12) return { main, cross: to };
    return { main, cross: to + Math.sign(from - to) * (size / 2 + 8) };
  };

  for (const [to, e] of s.treeEdge) {
    const from = e.fromId;
    const a = center.get(from)!;
    const b = center.get(to)!;
    const m = beforeRow(to);
    if (s.next.get(from) === to || (!list && a.cross === b.cross)) {
      push(e, [{ main: end(from), cross: a.cross }, { main: start(to), cross: b.cross }], 0, { main: m, cross: b.cross });
    } else if (list) {
      // 親の下から縦線を下ろし、枝の左へ入る。ラベルは枝のカードの左肩に置く
      const x = spine.get(from)!;
      const path: Span[] = s.next.get(from) === null
        ? [{ main: end(from), cross: x }]
        : [{ main: end(from), cross: a.cross }, { main: afterRow(from), cross: a.cross }, { main: afterRow(from), cross: x }];
      path.push({ main: b.main, cross: x }, { main: b.main, cross: b.cross - half(to).cross });
      push(e, path, null, { main: m, cross: b.cross - half(to).cross + (sizes.edgeLabels.get(e.id) ?? 0) / 2 });
    } else {
      // 親の下から行間へ出て、子の上へ降りる
      const at = besideCorner(e.id, m, a.cross, b.cross);
      push(e, [{ main: end(from), cross: a.cross }, { main: m, cross: a.cross }, { main: m, cross: b.cross }, { main: start(to), cross: b.cross }], at.cross === b.cross ? 2 : 1, at);
    }
  }

  for (const e of s.extraEdges) {
    const from = e.fromId;
    const to = e.toId;
    const a = center.get(from)!;
    const b = center.get(to)!;
    const cf = cellOf(from);
    const ct = cellOf(to);
    const same = blockOf(from) === blockOf(to);
    const m1 = afterRow(from);
    const m2 = beforeRow(to);
    const into = b.cross + 20;
    const between = () => [...blockOf(from).tree.cells].some(([n, c]) => n !== from && n !== to && c.row === cf.row
      && (center.get(n)!.cross - a.cross) * (center.get(n)!.cross - b.cross) < 0);
    if (same && cf.row === ct.row && !between()) {
      // 隣どうしは横からまっすぐ
      const d = Math.sign(b.cross - a.cross) || 1;
      push(e, [{ main: a.main, cross: a.cross + d * half(from).cross }, { main: b.main, cross: b.cross - d * half(to).cross }], 0);
    } else if (same && ct.row === cf.row + 1) {
      push(e, [{ main: end(from), cross: a.cross }, { main: m2, cross: a.cross }, { main: m2, cross: into }, { main: start(to), cross: into }], 1);
    } else {
      // 間にカードがあるので、木の外側の溝を回る。別の木へは、すべてのカードより手前も通る
      const gutter = (id: number, left = false) => (left ? blockOf(id).lo - gapCross / 2 : blockOf(id).hi + gapCross / 2);
      const x1 = gutter(from, same && ct.side < 0);
      const x2 = gutter(to, same && ct.side < 0);
      const path: Span[] = [{ main: end(from), cross: a.cross }, { main: m1, cross: a.cross }, { main: m1, cross: x1 }];
      if (!same) path.push({ main: -gapMain / 2, cross: x1 }, { main: -gapMain / 2, cross: x2 });
      path.push({ main: m2, cross: x2 }, { main: m2, cross: into }, { main: start(to), cross: into });
      push(e, path, path.length - 3);
    }
  }

  // 合流などの余分な辺のラベルは、ほかとぶつかるなら出さない
  const extra = new Set(s.extraEdges.map((e) => e.id));
  const hit = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  for (const e of edges) {
    const { label } = e;
    if (!label || !extra.has(e.id)) continue;
    const near = (n: NodeBox): Rect => ({ x: n.x - MARGIN, y: n.y - MARGIN, w: n.w + 2 * MARGIN, h: n.h + 2 * MARGIN });
    if ([...nodes.values()].some((n) => hit(near(n), label)) || edges.some((o) => o !== e && o.label && hit(o.label, label))) e.label = null;
  }

  const xs = [...nodes.values()].flatMap((n) => [n.x - MARGIN, n.x + n.w + MARGIN]).concat(edges.flatMap((e) => e.points.map((p) => p.x)));
  const ys = [...nodes.values()].flatMap((n) => [n.y - MARGIN, n.y + n.h + MARGIN]).concat(edges.flatMap((e) => e.points.map((p) => p.y)));
  const lo = (v: number[]) => v.reduce((a, b) => Math.min(a, b), Infinity);
  const hi = (v: number[]) => v.reduce((a, b) => Math.max(a, b), -Infinity);
  const bounds = nodes.size ? { x: lo(xs), y: lo(ys), w: hi(xs) - lo(xs), h: hi(ys) - lo(ys) } : { x: 0, y: 0, w: 0, h: 0 };
  return { nodes, edges, bounds };
}
