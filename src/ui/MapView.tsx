import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState, type PointerEvent as ReactPointerEvent, type Ref } from "react";
import { computeLayout, smooth, ZOOM_MAX, type Layout, type Point } from "../layout/layout.ts";
import { buildStructure } from "../layout/structure.ts";
import type { Direction, Graph } from "../types.ts";
import { Heading, Tags } from "./Card.tsx";
import { FrameLabel, useSizes } from "./useSizes.tsx";

export interface MapHandle { zoomTo(zoom: number): void; show(id: number): void }
export interface MapStatus { zoom: number; visible: number }

const EDGE_MARGIN = 32;
const SCALE_MIN = 0.15;
const SCALE_MAX = 2;
const CIRCLED = /^[①-⑳]$/;
const badgeText = (b: string) => (CIRCLED.test(b) ? String(b.charCodeAt(0) - 0x2460 + 1) : b);

interface Sim {
  /** 抽象度。どこまでのノードを出すか */
  zoom: number;
  zoomTarget: number;
  /** 表示の大きさ。1 が等倍 */
  scale: number;
  focus: number;
  /** 中心ノードの画面上の位置。抽象度を変えてもここは動かない */
  at: Point;
  /** ボタンやクリックでの移動。at と scale を目的地へ寄せていく。to がなければ中心ノードを見やすい所に置く */
  glide: { from: Point; to: Point | null; scale: [number, number]; t: number } | null;
}

export function MapView({ graph, direction, selected, onStatus, onSelect, ref }: {
  graph: Graph; direction: Direction; selected: number | null; onStatus: (s: MapStatus) => void;
  onSelect: (id: number | null) => void; ref: Ref<MapHandle>;
}) {
  const structure = useMemo(() => buildStructure(graph.nodes, graph.edges, graph.chapters), [graph]);
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ w: 0, h: 0 });
  const { sizes, probe } = useSizes(structure, graph.edges, direction, (view.w || 1200) - EDGE_MARGIN * 2);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const frame = useRef(0);

  const sim = useRef<Sim>(null as unknown as Sim);
  if (!sim.current && graph.nodes.length) {
    sim.current = { zoom: 0, zoomTarget: 0, scale: 1, focus: structure.roots[0], at: { x: 0, y: 0 }, glide: null };
  }
  const s = sim.current;
  if (!structure.nodes.has(s.focus)) s.focus = structure.roots[0];

  const layoutAt = (zoom: number) => computeLayout({
    structure, sizes: sizes!, direction, zoom,
  });
  const centerOf = (l: Layout, id: number): Point => {
    const n = l.nodes.get(id)!;
    return { x: n.x + n.w / 2, y: n.y + n.h / 2 };
  };
  /** 全体が入る軸は中央に、入らない軸は中心ノードを中央に置く */
  const restingPlace = (l: Layout, focus: number, scale: number): Point => {
    const c = centerOf(l, focus);
    const axis = (size: number, lo: number, len: number, p: number) => {
      if (len + EDGE_MARGIN * 2 <= size + 1) return (size - len) / 2 - lo + p;
      const pan = size / 2 - p;
      return Math.min(EDGE_MARGIN - lo, Math.max(size - EDGE_MARGIN - lo - len, pan)) + p;
    };
    const k = scale;
    return { x: axis(view.w, l.bounds.x * k, l.bounds.w * k, c.x * k), y: axis(view.h, l.bounds.y * k, l.bounds.h * k, c.y * k) };
  };

  // 最新の値を使う 1 フレーム分の処理
  const step = useRef<() => boolean>(() => false);
  step.current = () => {
    if (!sizes || !s) return false;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    s.zoom = calm || Math.abs(s.zoomTarget - s.zoom) < 0.002 ? s.zoomTarget : s.zoom + (s.zoomTarget - s.zoom) * 0.16;
    let moving = s.zoom !== s.zoomTarget;
    if (s.glide) {
      const g = s.glide;
      g.t = calm ? 1 : Math.min(1, g.t + 1 / 32);
      const k = smooth(0, 1, g.t);
      const goal = g.to ?? restingPlace(layoutAt(s.zoom), s.focus, g.scale[1]);
      s.scale = g.scale[0] + (g.scale[1] - g.scale[0]) * k;
      s.at = { x: g.from.x + (goal.x - g.from.x) * k, y: g.from.y + (goal.y - g.from.y) * k };
      if (g.t < 1) moving = true;
      else if (!moving) s.glide = null;
    }
    redraw();
    return moving;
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

  // 初回・向きの変更・画面サイズの変更では、いまの粒度のまま置き直す
  const placed = useRef({ direction, w: 0, h: 0 });
  const ready = !!sizes && view.w > 0;
  useLayoutEffect(() => {
    const was = placed.current;
    if (!ready || (was.direction === direction && was.w === view.w && was.h === view.h)) return;
    placed.current = { direction, ...view };
    // 移動して中心ノードが画面の外にあるなら、いま見ている所を保つ
    if (was.w && offscreen(was)) setFocus(nearest(live.current.layout!, live.current.pan, was.w / 2, was.h / 2));
    const goal = restingPlace(layoutAt(s.zoom), s.focus, s.scale);
    // パネルの幅を変えただけなら、上下には動かさない
    s.at = was.direction === direction && was.h === view.h ? { x: goal.x, y: s.at.y } : goal;
    s.glide = null;
    redraw();
  });
  // 編集のあとは、中心ノードの画面上の位置を保ったまま描き直す
  useEffect(wake, [graph]);

  const layout = sizes && view.w && s ? layoutAt(s.zoom) : null;
  const c = layout ? centerOf(layout, s.focus) : { x: 0, y: 0 };
  const scale = s?.scale ?? 1;
  const pan = s ? { x: s.at.x - c.x * scale, y: s.at.y - c.y * scale } : c;
  const live = useRef({ layout, pan });
  live.current = { layout, pan };

  /** 中心を替える。画面上の見た目の位置は保つ */
  const setFocus = (id: number) => {
    const { layout: l, pan: p } = live.current;
    if (!l) return;
    const q = centerOf(l, id);
    s.focus = id;
    s.at = { x: q.x * s.scale + p.x, y: q.y * s.scale + p.y };
  };
  const glide = (scale = s.glide?.scale[1] ?? s.scale, to: Point | null = null) => {
    s.glide = { from: { ...s.at }, to, scale: [s.scale, scale], t: 0 };
    wake();
  };
  /** 画面の一点を動かさずに倍率を変えたときの、中心ノードの位置 */
  const around = (x: number, y: number, scale: number): Point => {
    const r = scale / s.scale;
    return { x: x + (s.at.x - x) * r, y: y + (s.at.y - y) * r };
  };
  const zoomTo = (zoom: number) => {
    s.zoomTarget = Math.min(ZOOM_MAX, Math.max(0, zoom));
    glide();
  };
  /** 出ているノードの全体が入る大きさにする。小さい地図を等倍より大きくはしない */
  const fit = () => {
    if (!sizes) return;
    const b = layoutAt(s.zoomTarget).bounds;
    glide(Math.min(1, (view.w - EDGE_MARGIN * 2) / b.w, (view.h - EDGE_MARGIN * 2) / b.h));
  };
  /** 追加直後のノードはまだ寸法がないので、描けるようになってから寄る */
  const pending = useRef<number | null>(null);
  const reveal = () => {
    const id = pending.current;
    if (id === null || !live.current.layout?.nodes.has(id)) return;
    pending.current = null;
    setFocus(id);
    zoomTo(Math.max(1, s.zoomTarget));
  };
  const show = (id: number) => { pending.current = id; reveal(); };
  useEffect(reveal);

  /** 画面のその位置に一番近い、見えているノード */
  const nearest = (l: Layout, p: Point, x: number, y: number) => {
    let best = s.focus;
    let bestD = Infinity;
    for (const n of l.nodes.values()) {
      if (n.presence < 0.5) continue;
      const k = s.scale;
      const dx = Math.max(n.x * k + p.x - x, 0, x - (n.x + n.w) * k - p.x);
      const dy = Math.max(n.y * k + p.y - y, 0, y - (n.y + n.h) * k - p.y);
      if (Math.hypot(dx, dy) < bestD) { bestD = Math.hypot(dx, dy); best = n.id; }
    }
    return best;
  };
  const offscreen = (v: { w: number; h: number }) => s.at.x < 0 || s.at.y < 0 || s.at.x > v.w || s.at.y > v.h;
  /** 中心ノードが画面の外なら、いま見ている所を中心にする */
  const recenter = () => {
    const { layout: l, pan: p } = live.current;
    if (l && offscreen(view)) setFocus(nearest(l, p, view.w / 2, view.h / 2));
  };
  useImperativeHandle(ref, () => ({ zoomTo: (zoom) => { recenter(); zoomTo(zoom); }, show }));
  const stepScale = (ratio: number) => {
    const goal = Math.min(SCALE_MAX, Math.max(SCALE_MIN, (s.glide?.scale[1] ?? s.scale) * ratio));
    glide(goal, around(view.w / 2, view.h / 2, goal));
  };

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
    const { layout: l } = live.current;
    if (!l) return;
    const at = centerOf(l, s.focus);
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
    setFocus(id);
    glide();
  };

  /** 枠の左端が画面の外にあっても、章の名前は見える所に留める */
  const stick = (f: Layout["frames"][number]) =>
    Math.max(f.label.x, Math.min((8 - pan.x) / scale, f.x + f.w - f.label.w - 8));

  // ヘッダーの表示
  const shown = layout ? [...layout.nodes.values()].filter((n) => n.id > 0 && n.presence > 0.5).length : 0;
  const zoom = s?.zoomTarget ?? 0;
  useEffect(() => onStatus({ zoom, visible: shown }), [zoom, shown, onStatus]);

  return (
    <div className="map" ref={host} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      onClick={(e) => { if (!dragged.current && !(e.target as HTMLElement).closest("[data-node]")) onSelect(null); }}
      data-idle={s && s.zoom === s.zoomTarget && !s.glide ? "true" : "false"}>
      {probe}
      {layout && (
        <div className="world" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})` }}>
          {layout.frames.map((f) => f.opacity > 0.01 && (
            <div key={f.id} className="frame" style={{ left: f.x, top: f.y, width: f.w, height: f.h, opacity: f.opacity }} />
          ))}
          <svg className="edges" aria-hidden="true">
            <defs>
              <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
                <path d="M1 1 L9 5 L1 9" />
              </marker>
            </defs>
            {layout.edges.map((e) => e.opacity > 0.01 && (
              <polyline key={e.id} className={`edge ${e.kind}`} opacity={e.opacity}
                points={e.points.map((p) => `${p.x},${p.y}`).join(" ")} markerEnd={e.arrow > 0.5 ? "url(#arrow)" : undefined} />
            ))}
          </svg>
          {layout.frames.map((f) => f.opacity > 0.01 && (
            <span key={f.id} className="frame-label" style={{ left: stick(f), top: f.label.y, height: f.label.h, maxWidth: f.label.w, opacity: f.opacity }}>
              <FrameLabel badge={structure.groups.get(f.id)!.badge} text={structure.nodes.get(f.id)!.label || structure.nodes.get(f.id)!.title} />
            </span>
          ))}
          {layout.edges.map((e) => e.label && e.label.opacity * e.opacity > 0.01 && (
            <span key={e.id} className="edge-label" style={{ left: e.label.x, top: e.label.y, opacity: e.label.opacity * e.opacity }}>{e.label.text}</span>
          ))}
          {[...layout.nodes.values()].map((b) => {
            if (b.presence < 0.01) return null;
            const node = structure.nodes.get(b.id)!;
            const group = structure.groups.get(b.id);
            const width = sizes!.cards.get(b.id)!.w;
            return (
              <div key={b.id} className={`node ${node.kind} ${node.origin} ${b.id < 0 ? "ghost" : ""}`} data-node={b.id}
                style={{ left: b.x, top: b.y, width: b.w, height: b.h, opacity: b.presence }}>
                {b.folded > 0.01 && [2, 1].map((i) => (
                  <div key={i} className="sheet" style={{ transform: `translate(${i * 5 * b.folded}px, ${i * 5 * b.folded}px)`, opacity: b.folded }} />
                ))}
                <div className={`card ${b.id === selected ? "focused" : ""}`} role="button" tabIndex={0} aria-label={node.label || node.title}
                  onClick={() => pick(b.id)} onDoubleClick={() => zoomTo(ZOOM_MAX)}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); dragged.current = false; pick(b.id); } }}>
                  <div className="inner">
                    <div className="text" style={{ width: width - 22 }}><Heading node={node} /></div>
                  </div>
                  <Tags node={node} group={group} />
                </div>
                {group?.badge && <span className="badge">{badgeText(group.badge)}</span>}
              </div>
            );
          })}
        </div>
      )}
      <div className="seg scale" role="group" aria-label="表示の大きさ" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
        <button aria-label="縮小" onClick={() => stepScale(0.8)}>−</button>
        <button title="等倍に戻す" onClick={() => { recenter(); glide(1); }}>{Math.round(scale * 100)}%</button>
        <button aria-label="拡大" onClick={() => stepScale(1.25)}>＋</button>
        <button title="地図全体が入る大きさにする" onClick={fit}>全体</button>
      </div>
    </div>
  );
}
