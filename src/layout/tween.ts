import { smooth, type Layout, type NodeBox, type Point } from "./layout.ts";

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const mid = (n: NodeBox): Point => ({ x: n.x + n.w / 2, y: n.y + n.h / 2 });
const put = (n: NodeBox, c: Point, opacity: number): NodeBox => {
  const dx = c.x - n.x - n.w / 2;
  const dy = c.y - n.y - n.h / 2;
  return { ...n, x: n.x + dx, y: n.y + dy, port: { x: n.port.x + dx, y: n.port.y + dy }, opacity };
};

/** 開閉の途中の配置。現れるノードは親から出て、消えるノードは親へ戻る。parent は全ノードの親子 */
export function tween(from: Layout, to: Layout, t: number, parent: Map<number, number | null>): Layout {
  if (t >= 1) return to;
  const k = smooth(0, 1, t);
  /** 見えている一番近い先祖 */
  const home = (l: Layout, id: number) => {
    let p = parent.get(id) ?? null;
    while (p !== null && !l.nodes.has(p)) p = parent.get(p) ?? null;
    return p === null ? null : l.nodes.get(p)!;
  };
  const move = (a: Point, b: Point): Point => ({ x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) });
  const nodes = new Map<number, NodeBox>();
  for (const [id, n] of from.nodes) {
    if (to.nodes.has(id) || !parent.has(id)) continue;
    nodes.set(id, put(n, move(mid(n), mid(home(to, id) ?? n)), n.opacity * (1 - k)));
  }
  for (const [id, n] of to.nodes) {
    const was = from.nodes.get(id);
    nodes.set(id, was
      ? { id, x: lerp(was.x, n.x, k), y: lerp(was.y, n.y, k), w: lerp(was.w, n.w, k), h: lerp(was.h, n.h, k), opacity: lerp(was.opacity, 1, k), port: move(was.port, n.port) }
      : put(n, move(mid(home(from, id) ?? n), mid(n)), k));
  }
  const old = new Map(from.edges.map((e) => [e.id, e]));
  const edges = to.edges.map((e) => {
    const was = old.get(e.id);
    // 形が変わる線は、カードが落ち着いてから出す
    if (!was || was.fromId !== e.fromId || was.points.length !== e.points.length) return { ...e, opacity: smooth(0.6, 1, t) };
    return { ...e, opacity: lerp(was.opacity, 1, k), points: e.points.map((p, i) => move(was.points[i], p)), label: t > 0.6 ? e.label : null };
  });
  const framed = new Map(from.frames.map((f) => [f.id, f]));
  const frames = to.frames.map((f) => {
    const was = framed.get(f.id);
    return was ? { id: f.id, x: lerp(was.x, f.x, k), y: lerp(was.y, f.y, k), w: lerp(was.w, f.w, k), h: lerp(was.h, f.h, k), opacity: lerp(was.opacity, 1, k) } : { ...f, opacity: smooth(0.6, 1, t) };
  });
  return { nodes, edges, frames, bounds: to.bounds };
}
