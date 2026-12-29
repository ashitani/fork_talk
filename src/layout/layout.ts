import type { Direction, EdgeKind } from "../types.ts";
import type { Structure, Tree } from "./structure.ts";

export interface Rect { x: number; y: number; w: number; h: number }
export interface Point { x: number; y: number }

/** カードの実寸。h は [見出しのみ, 見出し+要旨, 全文+本文] */
export interface CardSize { w: number; h: [number, number, number] }
export interface Sizes {
  cards: Map<number, CardSize>;
  /** 章の大枠ラベルの幅 */
  frameLabels: Map<number, number>;
  /** 辺ラベルの幅 */
  edgeLabels: Map<number, number>;
  /** 上から下へ並べるときの、カードの左右の間隔 */
  gap: number;
}

export interface LayoutInput {
  structure: Structure;
  sizes: Sizes;
  direction: Direction;
  /** 0 遠景 / 1 中景 / 2 近景 */
  zoom: number;
  /** 中心ノードからの近さによるズームの上乗せ */
  offsets: Map<number, number>;
  /** 0 = 操作中（連続変化） / 1 = 静止（中途半端な状態を残さない） */
  settle: number;
}

export interface NodeBox extends Rect {
  id: number;
  /** 0..1 存在量 */
  presence: number;
  /** 0..2 詳しさ */
  detail: number;
  /** 章の頭が配下を畳んでいる度合い */
  folded: number;
}
export interface FrameBox extends Rect { id: number; opacity: number; label: Rect }
export interface EdgePath {
  id: number; fromId: number; toId: number; kind: EdgeKind;
  points: Point[]; opacity: number; arrow: number;
  label: (Rect & { text: string; opacity: number }) | null;
}
export interface Layout { nodes: Map<number, NodeBox>; frames: FrameBox[]; edges: EdgePath[]; bounds: Rect }

export const ZOOM_MAX = 2.8;
/** バッジのはみ出しと重なり表現が収まる、カード周囲の余白 */
export const MARGIN = 12;
const FRAME_PAD = 16;
const FRAME_LABEL = 26;
const EDGE_LABEL_H = 20;
/** 一覧で、分岐を親より右へ下げる幅 */
const INDENT = 48;

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (lo: number, hi: number, v: number) => {
  const t = clamp((v - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
};

export function offsetForHops(hops: number | undefined): number {
  if (hops === undefined || hops >= 5) return -0.7;
  return [0.3, 0.15, 0, -0.3, -0.3][hops];
}

export function presenceAt(tier: number, zoom: number, offset: number, settle: number): number {
  if (tier === 0) return 1;
  const p = smooth(tier * 0.2, tier * 0.2 + 0.3, zoom + clamp(offset, -0.1, 0.15));
  return lerp(p, Math.round(p), settle);
}

export function detailAt(isHead: boolean, zoom: number, offset: number, settle: number): number {
  const raw = clamp(zoom + offset, isHead ? 1 : 0, 2);
  const base = Math.floor(raw);
  const d = base + smooth(0.35, 0.65, raw - base);
  return lerp(d, Math.round(d), settle);
}

export function heightAt(size: CardSize, detail: number): number {
  return detail <= 1 ? lerp(size.h[0], size.h[1], detail) : lerp(size.h[1], size.h[2], detail - 1);
}

/**
 * 木を、子が必ず親の次の段に来るように並べる。段ごとの左右の端どうしを突き合わせて、部分木を詰める。
 * span は各要素が左右に要る幅（間隔を含む）、lane は本流の線のために空ける幅の半分。
 */
function tidy(tree: Tree, span: (id: number) => [number, number], lane: number): Map<number, number> {
  interface Edge { lo: number[]; hi: number[] } // 自分の段からの、段ごとの左右の端
  const offset = new Map<number, number>([[tree.root, 0]]);
  const outline = new Map<number, Edge>();
  const order = [...tree.cells.keys()]; // 親が先
  for (const id of [...order].reverse()) {
    const { main, lane: keep, left, right } = tree.arrange.get(id)!;
    const below: Edge = { lo: [], hi: [] };
    const merge = (o: Edge, by: number) => o.lo.forEach((_, r) => {
      below.lo[r] = Math.min(below.lo[r] ?? Infinity, o.lo[r] + by);
      below.hi[r] = Math.max(below.hi[r] ?? -Infinity, o.hi[r] + by);
    });
    if (main !== null) {
      offset.set(main, 0);
      merge(outline.get(main)!, 0);
    } else if (keep) {
      for (let r = tree.cells.get(id)!.row + 1; r < tree.rows; r++) { below.lo.push(-lane); below.hi.push(lane); }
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
    if (main === null && !keep && right.length) {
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
    const { main, lane: keep, right } = tree.arrange.get(id)!;
    const [lo, hi] = span(id);
    const all: Edge = { lo: [lo], hi: [hi] };
    const put = (r: number, a: number, b: number) => {
      all.lo[r] = Math.min(all.lo[r] ?? Infinity, a);
      all.hi[r] = Math.max(all.hi[r] ?? -Infinity, b);
    };
    const pass = main !== null ? row(main) : keep ? tree.rows : row(id) + 1;
    for (let r = 1; r < pass - row(id); r++) put(r, -lane, lane); // 本流の線だけが通る段
    if (main !== null) {
      offset.set(main, 0);
      const o = outline.get(main)!;
      o.lo.forEach((v, r) => put(r + row(main) - row(id), v, o.hi[r]));
    }
    if (right.length) {
      const beside = main !== null || keep;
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

export function computeLayout(input: LayoutInput): Layout {
  const { structure: s, sizes, direction, zoom, offsets, settle } = input;
  const vertical = direction !== "horizontal";
  const list = direction === "list";
  const plan = s.plans[direction];
  const gapMain = list ? 28 : vertical ? 60 : 116;
  const gapCross = vertical ? sizes.gap : 40;
  // 縦線が親カードの左端より内側を通るだけの幅は残す
  const step = Math.max(30, Math.min(INDENT, sizes.gap));
  const groupStep = step + 24;
  const pt = (main: number, cross: number): Point => (vertical ? { x: cross, y: main } : { x: main, y: cross });

  const rawOpen = smooth(0.15, 0.45, zoom);
  const open = lerp(rawOpen, Math.round(rawOpen), settle);
  const blockGap = vertical ? lerp(28, 60, open) : 110;
  const pad = FRAME_PAD * open;
  const top = (FRAME_LABEL + 14) * open;
  const lead = vertical ? top : pad; // 流れの手前側の枠の余白
  const crossLead = vertical ? pad : top;

  // --- 各ノードの大きさ
  const presence = new Map<number, number>();
  const detail = new Map<number, number>();
  const card = new Map<number, { w: number; h: number }>();
  let tallestHead = 0;
  for (const [id, tier] of s.tier) {
    const off = offsets.get(id) ?? 0;
    const p = presenceAt(tier, zoom, off, settle);
    const d = detailAt(tier === 0, zoom, off, settle);
    const size = sizes.cards.get(id)!;
    presence.set(id, p);
    detail.set(id, d);
    card.set(id, { w: size.w, h: heightAt(size, d) });
    if (tier === 0) tallestHead = Math.max(tallestHead, size.h[1]);
  }
  // 遠景では章カードの高さをそろえ、間隔を完全に等しくする
  const even = 1 - smooth(0, 0.3, zoom);
  for (const g of s.groups.keys()) {
    const c = card.get(g)!;
    c.h = lerp(c.h, Math.max(c.h, tallestHead), even);
  }
  const foot = (id: number): Span => {
    const c = card.get(id)!;
    const p = presence.get(id)!;
    const w = (c.w + MARGIN * 2) * p;
    const h = (c.h + MARGIN * 2) * p;
    return vertical ? { main: h, cross: w } : { main: w, cross: h };
  };

  /** 一覧で、親から枝へ下ろす縦線の位置（章の中は章の頭から、章どうしは根から測る） */
  const spine = new Map<number, number>();
  const groupSpine = new Map<number, number>();

  // --- 章の中（行と列の大きさ）
  interface Block {
    rowStart: number[]; rowEnd: number[]; rowPresence: number[];
    /** 章の頭を 0 とした、流れに直交する向きの位置 */
    cross: Map<number, number>;
    length: number; lo: number; hi: number;
  }
  const blocks = new Map<number, Block>();
  for (const g of s.groups.values()) {
    const rowSize: number[] = [];
    const rowP: number[] = [];
    for (const id of g.members) {
      const { row } = plan.cell.get(id)!;
      const f = foot(id);
      const p = presence.get(id)!;
      rowSize[row] = Math.max(rowSize[row] ?? 0, f.main);
      rowP[row] = Math.max(rowP[row] ?? 0, p);
    }
    const rowStart: number[] = [];
    const rowEnd: number[] = [];
    let at = lead;
    for (let r = 0; r < rowSize.length; r++) {
      if (r > 0) at += gapMain * (rowP[r] ?? 0);
      rowStart[r] = at;
      at += rowSize[r] ?? 0;
      rowEnd[r] = at;
    }
    const span = (id: number): [number, number] => {
      const half = (foot(id).cross + gapCross * presence.get(id)!) / 2;
      return [-half, half];
    };
    const tree = plan.trees.get(g.headId)!;
    const cross = list ? indent(tree, span, (gapCross / 2) * open, step * open, spine) : tidy(tree, span, (gapCross / 2) * open);
    let lo = 0;
    let hi = 0;
    for (const id of g.members) {
      const at = cross.get(id)!;
      const half = foot(id).cross / 2;
      lo = Math.min(lo, at - half);
      hi = Math.max(hi, at + half);
    }
    lo -= crossLead;
    hi += pad;
    // 縦向きでは本流の矢印が枠の上から入るので、左上のラベルが中央に届かない幅を確保する
    const labelW = sizes.frameLabels.get(g.headId) ?? 0;
    if (vertical) {
      const need = (labelW + FRAME_PAD + 24) * open;
      lo = Math.min(lo, -need);
      hi = Math.max(hi, need);
    }
    let length = at + pad;
    if (!vertical) length = Math.max(length, (labelW + FRAME_PAD * 2) * open);
    blocks.set(g.headId, { rowStart, rowEnd, rowPresence: rowP, cross, length, lo, hi });
  }

  // --- 章どうし
  const origin = new Map<number, Span>();
  /** 章の行の手前にある、カードのない帯の位置 */
  const beforeBlock = new Map<number, number>();
  const shiftOf = new Map<number, number>();
  const afterBlock = new Map<number, number>();
  /** 木全体の右側にある、カードのない溝の位置 */
  const forestEdge = new Map<number, number>();
  let shift = 0;
  let outer = -Infinity;
  for (const forest of plan.forests) {
    const rowLen: number[] = [];
    for (const [g, { row }] of forest.cells) rowLen[row] = Math.max(rowLen[row] ?? 0, blocks.get(g)!.length);
    const span = (g: number): [number, number] => {
      const b = blocks.get(g)!;
      return [b.lo - gapCross / 2, b.hi + gapCross / 2];
    };
    const line = list ? indent(forest, span, 0, groupStep, groupSpine) : tidy(forest, span, 0);
    let lo = Infinity;
    let hi = -Infinity;
    for (const [g, at] of line) {
      lo = Math.min(lo, at + blocks.get(g)!.lo);
      hi = Math.max(hi, at + blocks.get(g)!.hi);
    }
    const rowAt: number[] = [];
    let at = 0;
    for (let r = 0; r < rowLen.length; r++) {
      rowAt[r] = at;
      at += (rowLen[r] ?? 0) + blockGap;
    }
    const dx = outer === -Infinity ? 0 : shift - lo;
    for (const [g, { row }] of forest.cells) {
      origin.set(g, { main: rowAt[row], cross: line.get(g)! + dx });
      shiftOf.set(g, dx);
      beforeBlock.set(g, rowAt[row] - blockGap / 2);
      afterBlock.set(g, rowAt[row] + (rowLen[row] ?? 0) + blockGap / 2);
      forestEdge.set(g, hi + dx + gapCross / 2);
    }
    outer = hi + dx;
    shift = outer + gapCross;
  }

  // --- 実座標。
  const center = new Map<number, Span>();
  for (const [id, { row }] of plan.cell) {
    const g = s.groupOf.get(id)!;
    const b = blocks.get(g)!;
    const o = origin.get(g)!;
    center.set(id, { main: o.main + (b.rowStart[row] + b.rowEnd[row]) / 2, cross: o.cross + b.cross.get(id)! });
  }
  const nodes = new Map<number, NodeBox>();
  for (const [id, at] of center) {
    const p = presence.get(id)!;
    const c = card.get(id)!;
    const w = c.w * p;
    const h = c.h * p;
    const q = pt(at.main, at.cross);
    nodes.set(id, {
      id, x: q.x - w / 2, y: q.y - h / 2, w, h, presence: p, detail: detail.get(id)!,
      folded: s.tier.get(id) === 0 && s.groups.get(id)!.members.length > 1 ? 1 - open : 0,
    });
  }
  const frames: FrameBox[] = [...s.groups.values()].map((g) => {
    const b = blocks.get(g.headId)!;
    const o = origin.get(g.headId)!;
    const a = pt(o.main, o.cross + b.lo);
    const z = pt(o.main + b.length, o.cross + b.hi);
    return {
      id: g.headId, x: a.x, y: a.y, w: z.x - a.x, h: z.y - a.y, opacity: open,
      label: { x: a.x + FRAME_PAD * open, y: a.y + 8 * open, w: sizes.frameLabels.get(g.headId) ?? 0, h: FRAME_LABEL * open },
    };
  });

  // --- 辺
  const half = (id: number): Span => {
    const n = nodes.get(id)!;
    return vertical ? { main: n.h / 2, cross: n.w / 2 } : { main: n.w / 2, cross: n.h / 2 };
  };
  const start = (id: number) => center.get(id)!.main - half(id).main;
  const end = (id: number) => center.get(id)!.main + half(id).main;
  /** ノードの行の直後にある、カードのない帯 */
  const afterRow = (id: number) => {
    const g = s.groupOf.get(id)!;
    const b = blocks.get(g)!;
    const { row } = plan.cell.get(id)!;
    const nextGap = row + 1 < b.rowStart.length ? (b.rowStart[row + 1] - b.rowEnd[row]) / 2 : pad / 2;
    return origin.get(g)!.main + b.rowEnd[row] + nextGap;
  };
  const beforeRow = (id: number) => {
    const g = s.groupOf.get(id)!;
    const { row } = plan.cell.get(id)!;
    if (row === 0) return beforeBlock.get(g)!;
    const b = blocks.get(g)!;
    return origin.get(g)!.main + (b.rowEnd[row - 1] + b.rowStart[row]) / 2;
  };
  const edges: EdgePath[] = [];
  const push = (e: { id: number; fromId: number; toId: number; kind: EdgeKind; label: string }, path: Span[], opacity: number, arrow: number, seg: number | null, at?: Span) => {
    const points = path.map((q) => pt(q.main, q.cross));
    const w = sizes.edgeLabels.get(e.id) ?? 0;
    let label: EdgePath["label"] = null;
    if (e.label && w > 0) {
      // seg の線の上に収まるときだけ出す。null は、空いた帯に置くので調べなくてよい
      const a = points[seg ?? 0];
      const b = points[(seg ?? 0) + 1];
      const room = seg === null ? Infinity : Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
      const size = a.x === b.x ? EDGE_LABEL_H : w;
      const mid = at ? pt(at.main, at.cross) : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      label = {
        x: mid.x - w / 2, y: mid.y - EDGE_LABEL_H / 2, w, h: EDGE_LABEL_H, text: e.label,
        opacity: room < size + 4 ? 0 : smooth(0.75, 1, arrow),
      };
    }
    edges.push({ id: e.id, fromId: e.fromId, toId: e.toId, kind: e.kind, points, opacity, arrow, label });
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
    const p = Math.min(presence.get(from)!, presence.get(to)!);
    const gf = s.groupOf.get(from)!;
    const gt = s.groupOf.get(to)!;
    const cf = plan.cell.get(from)!;
    if (s.next.get(from) === to && (gf === gt || (cf.side === 0 && center.get(from)!.cross === center.get(to)!.cross))) {
      // 本流。途中のノードが畳まれても線は途切れさせない
      let beyond = presence.get(to)!;
      if (cf.side === 0) for (let n = s.next.get(to) ?? null; n !== null; n = s.next.get(n)!) beyond = Math.max(beyond, presence.get(n)!);
      const m = beforeRow(to);
      const path = a.cross === b.cross
        ? [{ main: end(from), cross: a.cross }, { main: start(to), cross: b.cross }]
        : [{ main: end(from), cross: a.cross }, { main: m, cross: a.cross }, { main: m, cross: b.cross }, { main: start(to), cross: b.cross }];
      push(e, path, beyond, presence.get(to)!, 0, { main: m, cross: b.cross });
    } else if (list) {
      // 親の下から縦線を下ろし、枝の左へ入る
      const same = gf === gt;
      const q = same ? p : 1;
      const box = blocks.get(gt)!;
      const x = same
        ? origin.get(gf)!.cross + spine.get(from)!
        : shiftOf.get(gf)! + groupSpine.get(gf)!;
      const enter = [{ main: b.main, cross: x }, { main: b.main, cross: b.cross + (x <= b.cross ? -1 : 1) * half(to).cross }];
      const { main, lane } = plan.trees.get(gf)!.arrange.get(from)!;
      const under = Math.abs(x - a.cross) < half(from).cross - 8;
      const last = cf.row === plan.trees.get(gf)!.rows - 1;
      let path: Span[];
      if (under && (same ? main === null && !lane : last)) path = [{ main: end(from), cross: x }];
      else if (same || last) {
        const m = same ? afterRow(from) : afterBlock.get(gf)!;
        path = [{ main: end(from), cross: a.cross }, { main: m, cross: a.cross }, { main: m, cross: x }];
      } else {
        const m = afterRow(from);
        const out = afterBlock.get(gf)!;
        const edge = origin.get(gf)!.cross + blocks.get(gf)!.lo - gapCross / 2;
        path = [{ main: end(from), cross: a.cross }, { main: m, cross: a.cross }, { main: m, cross: edge }, { main: out, cross: edge }, { main: out, cross: x }];
      }
      // ラベルは枝のカードの左肩に置く
      const left = same ? b.cross - half(to).cross : origin.get(gt)!.cross + box.lo;
      path.push(...enter);
      push(e, path, q, q, null, { main: beforeRow(to), cross: left + (sizes.edgeLabels.get(e.id) ?? 0) / 2 });
    } else if (gf === gt || cf.row === plan.trees.get(gf)!.rows - 1) {
      // 親の下から行間（章の間）へ出て、子の上へ降りる
      const m = beforeRow(to);
      const q = gf === gt ? p : 1;
      if (a.cross === b.cross) push(e, [{ main: end(from), cross: a.cross }, { main: start(to), cross: b.cross }], q, q, 0, { main: m, cross: b.cross });
      else {
        const at = besideCorner(e.id, m, a.cross, b.cross);
        push(e, [{ main: end(from), cross: a.cross }, { main: m, cross: a.cross }, { main: m, cross: b.cross }, { main: start(to), cross: b.cross }], q, q, at.cross === b.cross ? 2 : 1, at);
      }
    } else {
      // 脇の章へ：行間 → 章の外側の溝 → 章の手前の帯
      const d = Math.sign(b.cross - a.cross) || 1;
      const fb = blocks.get(gf)!;
      const x = origin.get(gf)!.cross + (d > 0 ? fb.hi : fb.lo) + (d * gapCross) / 2;
      const m1 = afterRow(from);
      const m2 = beforeBlock.get(gt)!;
      push(e, [
        { main: end(from), cross: a.cross }, { main: m1, cross: a.cross }, { main: m1, cross: x },
        { main: m2, cross: x }, { main: m2, cross: b.cross }, { main: start(to), cross: b.cross },
      ], 1, 1, 3, besideCorner(e.id, m2, x, b.cross));
    }
  }

  for (const e of s.extraEdges) {
    const from = e.fromId;
    const to = e.toId;
    const a = center.get(from)!;
    const b = center.get(to)!;
    const p = Math.min(presence.get(from)!, presence.get(to)!);
    const gf = s.groupOf.get(from)!;
    const cf = plan.cell.get(from)!;
    const ct = plan.cell.get(to)!;
    if (gf === s.groupOf.get(to)) {
      const between = (n: number) => n !== from && n !== to && plan.cell.get(n)!.row === cf.row
        && (center.get(n)!.cross - center.get(from)!.cross) * (center.get(n)!.cross - center.get(to)!.cross) < 0;
      if (cf.row === ct.row && !s.groups.get(gf)!.members.some(between)) {
        // 隣どうしは横からまっすぐ
        const d = Math.sign(b.cross - a.cross) || 1;
        const c1 = a.cross + d * half(from).cross;
        const c2 = b.cross - d * half(to).cross;
        push(e, a.main === b.main
          ? [{ main: a.main, cross: c1 }, { main: b.main, cross: c2 }]
          : [{ main: a.main, cross: c1 }, { main: a.main, cross: (c1 + c2) / 2 }, { main: b.main, cross: (c1 + c2) / 2 }, { main: b.main, cross: c2 }],
        p, p, 0, { main: (a.main + b.main) / 2, cross: (c1 + c2) / 2 });
      } else if (ct.row === cf.row + 1) {
        const m = beforeRow(to);
        push(e, [{ main: end(from), cross: a.cross }, { main: m, cross: a.cross }, { main: m, cross: b.cross + 20 * presence.get(to)! }, { main: start(to), cross: b.cross + 20 * presence.get(to)! }], p, p, 1);
      } else {
        // 間にカードがあるので、章の枠の内側の縁を回る
        const blk = blocks.get(gf)!;
        const x = origin.get(gf)!.cross + (ct.side < 0 ? blk.lo + crossLead / 2 : blk.hi - pad / 2);
        const m1 = afterRow(from);
        const m2 = beforeRow(to);
        push(e, [
          { main: end(from), cross: a.cross }, { main: m1, cross: a.cross }, { main: m1, cross: x },
          { main: m2, cross: x }, { main: m2, cross: b.cross + 20 * presence.get(to)! }, { main: start(to), cross: b.cross + 20 * presence.get(to)! },
        ], p, p, 3);
      }
    } else {
      // 別の章へ。章の脇の溝と章の間の帯だけを通る
      const gt = s.groupOf.get(to)!;
      const gutter = (g: number) => origin.get(g)!.cross + blocks.get(g)!.hi + gapCross / 2;
      const m1 = afterRow(from);
      const m2 = beforeRow(to);
      const out = afterBlock.get(gf)!;
      const into = beforeBlock.get(gt)!;
      const x1 = gutter(gf);
      const x2 = gutter(gt);
      const y = b.cross + 20 * presence.get(to)!;
      const path: Span[] = [{ main: end(from), cross: a.cross }, { main: m1, cross: a.cross }, { main: m1, cross: x1 }, { main: out, cross: x1 }];
      if (forestEdge.get(gf) !== forestEdge.get(gt)) {
        // 別の木へは、すべての章より手前を回る
        const top = -blockGap / 2;
        path.push({ main: out, cross: forestEdge.get(gf)! }, { main: top, cross: forestEdge.get(gf)! }, { main: top, cross: forestEdge.get(gt)! }, { main: into, cross: forestEdge.get(gt)! });
      } else if (out !== into) path.push({ main: out, cross: forestEdge.get(gf)! }, { main: into, cross: forestEdge.get(gf)! });
      path.push({ main: into, cross: x2 }, { main: m2, cross: x2 }, { main: m2, cross: y }, { main: start(to), cross: y });
      push(e, path, p, p, path.length - 3);
    }
  }

  // 合流などの余分な辺のラベルは、ほかとぶつかるなら出さない
  const extra = new Set(s.extraEdges.map((e) => e.id));
  const hit = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  for (const { id, label } of edges) {
    if (!label || !extra.has(id)) continue;
    const near = (n: NodeBox): Rect => ({ x: n.x - MARGIN * n.presence, y: n.y - MARGIN * n.presence, w: n.w + 2 * MARGIN * n.presence, h: n.h + 2 * MARGIN * n.presence });
    if ([...nodes.values()].some((n) => n.presence > 0 && hit(near(n), label))
      || frames.some((f) => hit(f.label, label))
      || edges.some((o) => o.id !== id && o.label && o.label.opacity > 0 && hit(o.label, label))) label.opacity = 0;
  }

  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const f of frames) {
    x0 = Math.min(x0, f.x); y0 = Math.min(y0, f.y);
    x1 = Math.max(x1, f.x + f.w); y1 = Math.max(y1, f.y + f.h);
  }
  const bounds = frames.length ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : { x: 0, y: 0, w: 0, h: 0 };
  return { nodes, frames, edges, bounds };
}
