import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState, type PointerEvent as ReactPointerEvent, type Ref } from "react";
import { below, close, closeAll, open, reveal, same, upTo, visible, type Hidden } from "../layout/fold.ts";
import { computeLayout, smooth, type Layout, type Point } from "../layout/layout.ts";
import { buildStructure, type Structure } from "../layout/structure.ts";
import { tween } from "../layout/tween.ts";
import type { Direction, Graph } from "../types.ts";
import { Face } from "./Card.tsx";
import { useSizes } from "./useSizes.tsx";

/** 抽象度の段階。0 大枠 / 1 流れ / 2 すべて */
export type Tier = 0 | 1 | 2;
export interface MapHandle { showTier(tier: Tier): void; show(id: number): void }
export interface MapStatus { tier: Tier | null; visible: number }

const EDGE_MARGIN = 32;
const SCALE_MIN = 0.15;
const SCALE_MAX = 2;
const CIRCLED = /^[①-⑳]$/;
const badgeText = (b: string) => (CIRCLED.test(b) ? String(b.charCodeAt(0) - 0x2460 + 1) : b);

interface Sim {
  /** いまの構造での配置。畳んだり開いたりした直後は、from から t = 1 まで掛けて移る */
  target: Layout | null;
  direction: Direction;
  from: Layout | null;
  t: number;
  /** 表示の大きさ。1 が等倍 */
  scale: number;
  focus: number;
  /** 中心ノードの画面上の位置。開閉してもここは動かない */
  at: Point;
  /** ボタンやクリックでの移動。at と scale を目的地へ寄せていく。to がなければ中心ノードを見やすい所に置く */
  glide: { from: Point; to: Point | null; scale: [number, number]; t: number } | null;
}

/** 開閉の状態。マップごとにブラウザに覚えておく。覚えがなければ全部閉じた状態から始める */
function useFold(full: Structure, mapId: number) {
  const key = `fork-talk.fold.map${mapId}`;
  const [stored, set] = useState<Hidden>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
      if (Array.isArray(saved)) return new Set(saved as number[]);
    } catch { /* 壊れていたら最初から */ }
    return closeAll(full);
  });
  // 消えたノードと、編集で根になったノードは除く
  const hidden: Hidden = useMemo(() => new Set([...stored].filter((id) => full.nodes.has(id) && full.parent.get(id) !== null)), [stored, full]);
  useEffect(() => localStorage.setItem(key, JSON.stringify([...hidden])), [key, hidden]);
  // 新しくできたノードは、閉じた枝の中でも道すじごと見せる
  const known = useRef(full);
  useLayoutEffect(() => {
    const fresh = [...full.nodes.keys()].filter((id) => !known.current.nodes.has(id));
    known.current = full;
    if (fresh.length) set((h) => fresh.reduce((acc, id) => reveal(full, acc, id), h));
  }, [full]);
  return [hidden, set] as const;
}

export function MapView({ graph, direction, selected, linking, onStatus, onSelect, ref }: {
  graph: Graph; direction: Direction; selected: number | null;
  /** 合流先を選んでいる最中。押しても開かない */
  linking: boolean;
  onStatus: (s: MapStatus) => void; onSelect: (id: number | null) => void; ref: Ref<MapHandle>;
}) {
  const full = useMemo(() => buildStructure(graph.nodes, graph.edges, graph.chapters), [graph]);
  const [hidden, setHidden] = useFold(full, graph.map.id);
  const { structure, edges } = useMemo(() => {
    const v = visible(full, hidden);
    return { structure: buildStructure(v.nodes, v.edges, graph.chapters), edges: v.edges };
  }, [full, hidden, graph.chapters]);
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ w: 0, h: 0 });
  const { sizes, probe } = useSizes(structure, edges, direction, (view.w || 1200) - EDGE_MARGIN * 2);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const frame = useRef(0);
  const target = useMemo(() => (sizes ? computeLayout({ structure, sizes, direction }) : null), [structure, sizes, direction]);

  const sim = useRef<Sim>(null as unknown as Sim);
  sim.current ??= { target: null, direction, from: null, t: 1, scale: 1, focus: full.roots[0], at: { x: 0, y: 0 }, glide: null };
  const s = sim.current;
  /** 画面に出ている配置。寸法を測り直す間は、直前のものを出し続ける */
  const live = useRef<{ layout: Layout; pan: Point } | null>(null);

  const centerOf = (l: Layout, id: number): Point => {
    const n = l.nodes.get(id)!;
    return { x: n.x + n.w / 2, y: n.y + n.h / 2 };
  };
  /** 画面のその位置に一番近いノード */
  const nearest = (x: number, y: number, among: Layout) => {
    const { layout: l, pan: p } = live.current!;
    const k = s.scale;
    let best: number | null = null;
    let bestD = Infinity;
    for (const n of l.nodes.values()) {
      if (!among.nodes.has(n.id)) continue;
      const dx = Math.max(n.x * k + p.x - x, 0, x - (n.x + n.w) * k - p.x);
      const dy = Math.max(n.y * k + p.y - y, 0, y - (n.y + n.h) * k - p.y);
      if (Math.hypot(dx, dy) < bestD) { bestD = Math.hypot(dx, dy); best = n.id; }
    }
    return best;
  };
  /** 中心を替える。画面上の見た目の位置は保つ */
  const setFocus = (id: number) => {
    if (!live.current?.layout.nodes.has(id)) return;
    const { layout: l, pan: p } = live.current;
    const q = centerOf(l, id);
    s.focus = id;
    s.at = { x: q.x * s.scale + p.x, y: q.y * s.scale + p.y };
  };

  if (target && target !== s.target) {
    const was = s.target;
    if (was && live.current && !target.nodes.has(s.focus)) {
      const id = nearest(s.at.x, s.at.y, target);
      if (id !== null) setFocus(id);
    }
    if (!target.nodes.has(s.focus)) s.focus = structure.roots[0];
    const changed = !!was && (was.nodes.size !== target.nodes.size || [...target.nodes.keys()].some((id) => !was.nodes.has(id)));
    if (direction !== s.direction || !was) { s.from = null; s.t = 1; }
    else if (changed) { s.from = live.current?.layout ?? null; s.t = 0; }
    s.target = target;
    s.direction = direction;
  }

  /** 全体が入る軸は中央に、入らない軸は中心ノードを中央に置く */
  const restingPlace = (l: Layout, focus: number, k: number): Point => {
    const c = centerOf(l, focus);
    const axis = (size: number, lo: number, len: number, p: number) => {
      if (len + EDGE_MARGIN * 2 <= size + 1) return (size - len) / 2 - lo + p;
      const pan = size / 2 - p;
      return Math.min(EDGE_MARGIN - lo, Math.max(size - EDGE_MARGIN - lo - len, pan)) + p;
    };
    return { x: axis(view.w, l.bounds.x * k, l.bounds.w * k, c.x * k), y: axis(view.h, l.bounds.y * k, l.bounds.h * k, c.y * k) };
  };

  // 最新の値を使う 1 フレーム分の処理
  const step = useRef<() => boolean>(() => false);
  step.current = () => {
    if (!s.target) return false;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    s.t = calm ? 1 : Math.min(1, s.t + 1 / 22);
    if (s.glide) {
      const g = s.glide;
      g.t = calm ? 1 : Math.min(1, g.t + 1 / 32);
      const k = smooth(0, 1, g.t);
      const goal = g.to ?? restingPlace(s.target, s.focus, g.scale[1]);
      s.scale = g.scale[0] + (g.scale[1] - g.scale[0]) * k;
      s.at = { x: g.from.x + (goal.x - g.from.x) * k, y: g.from.y + (goal.y - g.from.y) * k };
      if (g.t === 1) s.glide = null;
    }
    redraw();
    return s.t < 1 || !!s.glide;
  };
  const wake = () => {
    if (frame.current) return;
    const tick = () => { frame.current = step.current() ? requestAnimationFrame(tick) : 0; };
    frame.current = requestAnimationFrame(tick);
  };
  useEffect(() => () => { cancelAnimationFrame(frame.current); frame.current = 0; }, []);

  useLayoutEffect(() => {
    const el = host.current!;
    const update = () => setView({ w: el.clientWidth, h: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 初回・向きの変更・画面サイズの変更では、いまの大きさのまま置き直す
  const placed = useRef({ direction, w: 0, h: 0 });
  const offscreen = (v: { w: number; h: number }) => s.at.x < 0 || s.at.y < 0 || s.at.x > v.w || s.at.y > v.h;
  useLayoutEffect(() => {
    const was = placed.current;
    if (!target || !view.w || (was.direction === direction && was.w === view.w && was.h === view.h)) return;
    placed.current = { direction, ...view };
    // 移動して中心ノードが画面の外にあるなら、いま見ている所を保つ
    if (was.w && offscreen(was)) setFocus(nearest(was.w / 2, was.h / 2, target) ?? s.focus);
    const goal = restingPlace(target, s.focus, s.scale);
    // パネルの幅を変えただけなら、上下には動かさない
    s.at = was.direction === direction && was.h === view.h ? { x: goal.x, y: s.at.y } : goal;
    s.glide = null;
    redraw();
  });
  useEffect(wake, [target]);

  const scale = s.scale;
  if (s.target && view.w) {
    const layout = s.from ? tween(s.from, s.target, s.t, full.parent) : s.target;
    const c = centerOf(layout, s.focus);
    live.current = { layout, pan: { x: s.at.x - c.x * scale, y: s.at.y - c.y * scale } };
  }

  const glide = (scale = s.glide?.scale[1] ?? s.scale, to: Point | null = null) => {
    s.glide = { from: { ...s.at }, to, scale: [s.scale, scale], t: 0 };
    wake();
  };
  /** 画面の一点を動かさずに倍率を変えたときの、中心ノードの位置 */
  const around = (x: number, y: number, scale: number): Point => {
    const r = scale / s.scale;
    return { x: x + (s.at.x - x) * r, y: y + (s.at.y - y) * r };
  };
  /** 出ているノードの全体が入る大きさにする。小さい地図を等倍より大きくはしない */
  const fit = () => {
    if (!s.target) return;
    const b = s.target.bounds;
    glide(Math.min(1, (view.w - EDGE_MARGIN * 2) / b.w, (view.h - EDGE_MARGIN * 2) / b.h));
  };
  /** 中心ノードが画面の外なら、いま見ている所を中心にする */
  const recenter = () => {
    if (s.target && live.current && offscreen(view)) setFocus(nearest(view.w / 2, view.h / 2, s.target) ?? s.focus);
  };
  const stepScale = (ratio: number) => {
    const goal = Math.min(SCALE_MAX, Math.max(SCALE_MIN, (s.glide?.scale[1] ?? s.scale) * ratio));
    glide(goal, around(view.w / 2, view.h / 2, goal));
  };

  /** 見せるノードを替える。中心ノードが隠れるなら、見えている先祖を中心にする */
  const fold = (next: Hidden) => {
    let id: number | null = s.focus;
    while (id !== null && (next.has(id) || !live.current?.layout.nodes.has(id))) id = full.parent.get(id) ?? null;
    if (id !== null) setFocus(id);
    setHidden(next);
  };
  const foldAll = (next: Hidden) => { recenter(); fold(next); glide(); };
  const openNode = (id: number) => { setFocus(id); fold(open(full, hidden, id)); glide(); };
  const closeNode = (id: number) => {
    const next = close(full, hidden, id, selected);
    setFocus(id);
    fold(next);
    // 選んでいたノードまで隠したら、閉じたノードを選び直す
    if (selected !== null && next.has(selected) && !hidden.has(selected) && !linking) onSelect(id);
  };

  /** 指定のノードを見せて寄る。追加直後のノードは、描けるようになってから寄る */
  const pending = useRef<number | null>(null);
  const seek = () => {
    const id = pending.current;
    if (id === null || !full.nodes.has(id)) return;
    if (hidden.has(id)) return setHidden(reveal(full, hidden, id));
    if (!live.current?.layout.nodes.has(id)) return;
    pending.current = null;
    setFocus(id);
    glide();
  };
  useEffect(seek);
  useImperativeHandle(ref, () => ({ showTier: (tier) => foldAll(upTo(full, tier)), show: (id) => { pending.current = id; seek(); } }));

  /** ピンチ。手元の一点を動かさずに拡大・縮小する */
  const pinchBy = (ratio: number, x: number, y: number) => {
    const next = Math.min(SCALE_MAX, Math.max(Math.min(SCALE_MIN, s.scale), s.scale * ratio));
    s.at = around(x, y, next);
    s.scale = next;
    s.glide = null;
    redraw();
  };
  const panBy = (dx: number, dy: number) => {
    s.glide = null;
    s.at = { x: s.at.x + dx, y: s.at.y + dy };
    redraw();
  };

  /** スクロールでの移動。地図の端で止まる。すでに端より外にあるときは、それ以上離れない */
  const scrollBy = (dx: number, dy: number) => {
    const l = s.target;
    if (!l || !live.current) return;
    const at = centerOf(live.current.layout, s.focus);
    const limit = (d: number, size: number, lo: number, len: number, pan: number) => {
      const a = EDGE_MARGIN - lo;
      const b = size - EDGE_MARGIN - lo - len;
      return Math.min(Math.max(a, b, pan), Math.max(Math.min(a, b, pan), pan + d)) - pan;
    };
    panBy(limit(dx, view.w, l.bounds.x * s.scale, l.bounds.w * s.scale, s.at.x - at.x * s.scale), limit(dy, view.h, l.bounds.y * s.scale, l.bounds.h * s.scale, s.at.y - at.y * s.scale));
  };

  const input = useRef({ pinchBy, scrollBy });
  input.current = { pinchBy, scrollBy };
  useEffect(() => {
    const el = host.current!;
    const local = (e: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top] as const;
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : 1;
      // トラックパッドのピンチは ctrl つきのホイールとして届く。マウスでは ctrl か ⌘ を押しながら回す
      if (e.ctrlKey || e.metaKey) {
        const d = Math.max(-25, Math.min(25, e.deltaY * unit));
        input.current.pinchBy(Math.exp(-d * 0.01), ...local(e));
      } else if (e.shiftKey && !e.deltaX) input.current.scrollBy(-e.deltaY * unit, 0);
      else input.current.scrollBy(-e.deltaX * unit, -e.deltaY * unit);
    };
    // Safari のトラックパッドのピンチ
    let scale = 1;
    type GestureEvent = Event & { scale: number; clientX: number; clientY: number };
    const gestureStart = (e: Event) => { e.preventDefault(); scale = 1; };
    const gestureChange = (e: Event) => {
      e.preventDefault();
      const g = e as GestureEvent;
      input.current.pinchBy(g.scale / scale, ...local(g));
      scale = g.scale;
    };
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("gesturestart", gestureStart);
    el.addEventListener("gesturechange", gestureChange);
    return () => {
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("gesturestart", gestureStart);
      el.removeEventListener("gesturechange", gestureChange);
    };
  }, []);

  // ドラッグで移動、2本指でピンチ、動かさず離したらノードの選択
  const pointers = useRef(new Map<number, Point>());
  const dragged = useRef(false);
  const pressed = useRef<Point>({ x: 0, y: 0 });
  const down = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) { dragged.current = false; pressed.current = { x: e.clientX, y: e.clientY }; }
  };
  const move = (e: ReactPointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const now = { x: e.clientX, y: e.clientY };
    if (!dragged.current && pointers.current.size === 1 && Math.hypot(now.x - pressed.current.x, now.y - pressed.current.y) < 5) return;
    if (!dragged.current) host.current!.setPointerCapture(e.pointerId);
    dragged.current = true;
    const other = [...pointers.current].find(([id]) => id !== e.pointerId)?.[1];
    if (other) {
      const ratio = Math.hypot(now.x - other.x, now.y - other.y) / Math.max(1, Math.hypot(prev.x - other.x, prev.y - other.y));
      const r = host.current!.getBoundingClientRect();
      panBy((now.x - prev.x) / 2, (now.y - prev.y) / 2);
      pinchBy(ratio, (now.x + other.x) / 2 - r.left, (now.y + other.y) / 2 - r.top);
    } else panBy(now.x - prev.x, now.y - prev.y);
    pointers.current.set(e.pointerId, now);
  };
  const up = (e: ReactPointerEvent) => { pointers.current.delete(e.pointerId); };
  const pick = (id: number) => {
    if (dragged.current) return;
    onSelect(id);
    if (!linking && full.children.get(id)?.length && !shownKids(id).length) return openNode(id);
    setFocus(id);
    glide();
  };
  const shownKids = (id: number) => full.children.get(id)!.filter((c) => !hidden.has(c));

  // ヘッダーの表示
  const count = [...structure.nodes.keys()].filter((id) => id > 0).length;
  const tier = useMemo(() => ([2, 1, 0] as const).find((t) => same(hidden, upTo(full, t))) ?? null, [hidden, full]);
  useEffect(() => onStatus({ tier, visible: count }), [tier, count, onStatus]);

  const shown = live.current;
  return (
    <div className="map" ref={host} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      onClick={(e) => { if (!dragged.current && !(e.target as HTMLElement).closest("[data-node]")) onSelect(null); }}
      data-idle={target && s.t === 1 && !s.glide ? "true" : "false"}>
      {probe}
      {shown && (
        <div className="world" style={{ transform: `translate(${shown.pan.x}px, ${shown.pan.y}px) scale(${scale})` }}>
          <svg className="edges" aria-hidden="true">
            <defs>
              <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
                <path d="M1 1 L9 5 L1 9" />
              </marker>
            </defs>
            {shown.layout.edges.map((e) => e.opacity > 0.01 && (
              <polyline key={e.id} className={`edge ${e.kind}`} opacity={e.opacity} points={e.points.map((p) => `${p.x},${p.y}`).join(" ")} markerEnd="url(#arrow)" />
            ))}
          </svg>
          {shown.layout.edges.map((e) => e.label && e.opacity > 0.01 && (
            <span key={e.id} className="edge-label" style={{ left: e.label.x, top: e.label.y, opacity: e.opacity }}>{e.label.text}</span>
          ))}
          {[...shown.layout.nodes.values()].map((b) => {
            const node = full.nodes.get(b.id);
            if (!node) return null;
            const kids = full.children.get(b.id)!;
            const seen = shownKids(b.id).length;
            const more = seen < kids.length;
            const name = node.label || node.title;
            const badge = full.badges.get(b.id);
            return (
              <div key={b.id} className={`node ${node.kind} ${node.origin} ${b.id < 0 ? "ghost" : ""}`} data-node={b.id}
                style={{ left: b.x, top: b.y, width: b.w, height: b.h, opacity: b.opacity }}>
                {/* 重なった紙は、まだ見せていない子があるしるし。一部だけ見せているときは1枚 */}
                {more && (seen ? [1] : [2, 1]).map((i) => <div key={i} className="sheet" style={{ transform: `translate(${i * 5}px, ${i * 5}px)` }} />)}
                <div className={`card ${b.id === selected ? "focused" : ""}`} role="button" tabIndex={0} aria-label={name} aria-expanded={kids.length ? !more : undefined}
                  onClick={() => pick(b.id)}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); dragged.current = false; pick(b.id); } }}>
                  <Face node={node} />
                </div>
                {badge && <span className="badge">{badgeText(badge)}</span>}
                {(more || kids.length > 1) && (
                  <div className={`fold ${direction === "horizontal" ? "stacked" : ""}`} style={{ left: b.port.x - b.x, top: b.port.y - b.y }}>
                    {more && <button aria-label={`「${name}」を開く`} title="1段開く" onClick={() => { if (!dragged.current) openNode(b.id); }}>＋</button>}
                    {kids.length > 1 && below(full, b.id).some((id) => !hidden.has(id)) && <button aria-label={`「${name}」を閉じる`} title="閉じる" onClick={() => { if (!dragged.current) closeNode(b.id); }}>−</button>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      <div className="tools" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
        <div className="seg" role="group" aria-label="開閉">
          <button onClick={() => foldAll(upTo(full, 2))}>全部開く</button>
          <button onClick={() => foldAll(closeAll(full))}>全部閉じる</button>
        </div>
        <div className="seg" role="group" aria-label="表示の大きさ">
          <button aria-label="縮小" onClick={() => stepScale(0.8)}>−</button>
          <button title="等倍に戻す" onClick={() => { recenter(); glide(1); }}>{Math.round(scale * 100)}%</button>
          <button aria-label="拡大" onClick={() => stepScale(1.25)}>＋</button>
          <button title="地図全体が入る大きさにする" onClick={fit}>全体</button>
        </div>
      </div>
    </div>
  );
}
