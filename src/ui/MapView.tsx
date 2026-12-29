import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState, type PointerEvent as ReactPointerEvent, type Ref } from "react";
import { computeLayout, offsetForHops, smooth, ZOOM_MAX, type Layout, type Point } from "../layout/layout.ts";
import { buildStructure, hopsFrom } from "../layout/structure.ts";
import type { Direction, Graph } from "../types.ts";
import { Brief, Full, Tags } from "./Card.tsx";
import { FrameLabel, useSizes } from "./useSizes.tsx";

export interface MapHandle { zoomTo(zoom: number): void; fit(): void; show(id: number): void }
export interface MapStatus { stage: 0 | 1 | 2; visible: number }

const EDGE_MARGIN = 32;
const CIRCLED = /^[①-⑳]$/;
const badgeText = (b: string) => (CIRCLED.test(b) ? String(b.charCodeAt(0) - 0x2460 + 1) : b);

interface Sim {
  zoom: number;
  zoomTarget: number;
  settle: number;
  offsets: Map<number, number>;
  focus: number;
  /** 中心ノードの画面上の位置。ズーム中もここは動かない */
  at: Point;
  /** ボタンやクリックでの移動。at を目的地へ寄せていく */
  glide: { from: Point; t: number } | null;
  lastInput: number;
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

  const goalOffsets = (focus: number) => {
    const hops = hopsFrom(structure, focus);
    return new Map(graph.nodes.map((n) => [n.id, offsetForHops(hops.get(n.id))]));
  };
  const sim = useRef<Sim>(null as unknown as Sim);
  if (!sim.current && graph.nodes.length) {
    const focus = structure.roots[0];
    sim.current = { zoom: 0, zoomTarget: 0, settle: 1, offsets: goalOffsets(focus), focus, at: { x: 0, y: 0 }, glide: null, lastInput: -Infinity };
  }
  const s = sim.current;
  if (!structure.nodes.has(s.focus)) s.focus = structure.roots[0];

  const layoutAt = (zoom: number, offsets: Map<number, number>, settle: number) => computeLayout({
    structure, sizes: sizes!, direction, zoom, offsets, settle,
  });
  const centerOf = (l: Layout, id: number): Point => {
    const n = l.nodes.get(id)!;
    return { x: n.x + n.w / 2, y: n.y + n.h / 2 };
  };
  /** 全体が入る軸は中央に、入らない軸は中心ノードを中央に置く */
  const restingPlace = (l: Layout, focus: number): Point => {
    const c = centerOf(l, focus);
    const axis = (size: number, lo: number, len: number, p: number) => {
      if (len + EDGE_MARGIN * 2 <= size) return (size - len) / 2 - lo + p;
      const pan = size / 2 - p;
      return Math.min(EDGE_MARGIN - lo, Math.max(size - EDGE_MARGIN - lo - len, pan)) + p;
    };
    return { x: axis(view.w, l.bounds.x, l.bounds.w, c.x), y: axis(view.h, l.bounds.y, l.bounds.h, c.y) };
  };

  // 最新の値を使う 1 フレーム分の処理
  const step = useRef<() => boolean>(() => false);
  step.current = () => {
    if (!sizes || !s) return false;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const ease = (a: number, b: number, k: number) => (calm || Math.abs(b - a) < 0.002 ? b : a + (b - a) * k);
    s.zoom = ease(s.zoom, s.zoomTarget, 0.16);
    const idle = s.zoom === s.zoomTarget && performance.now() - s.lastInput > 160;
    s.settle = ease(s.settle, idle ? 1 : 0, 0.18);
    let moving = !idle || s.settle !== 1;
    for (const [id, goal] of goalOffsets(s.focus)) {
      const v = ease(s.offsets.get(id) ?? goal, goal, 0.16);
      s.offsets.set(id, v);
      if (v !== goal) moving = true;
    }
    if (s.glide) {
      s.glide.t = calm ? 1 : Math.min(1, s.glide.t + 1 / 32);
      const goal = restingPlace(layoutAt(s.zoom, s.offsets, s.settle), s.focus);
      const k = smooth(0, 1, s.glide.t);
      s.at = { x: s.glide.from.x + (goal.x - s.glide.from.x) * k, y: s.glide.from.y + (goal.y - s.glide.from.y) * k };
      if (s.glide.t < 1) moving = true;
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
    const goal = restingPlace(layoutAt(s.zoom, s.offsets, s.settle), s.focus);
    // パネルの幅を変えただけなら、上下には動かさない
    s.at = was.direction === direction && was.h === view.h ? { x: goal.x, y: s.at.y } : goal;
    s.glide = null;
    redraw();
  });
  // 編集のあとは、中心ノードの画面上の位置を保ったまま描き直す
  useEffect(wake, [graph]);

  const layout = sizes && view.w && s ? layoutAt(s.zoom, s.offsets, s.settle) : null;
  const c = layout ? centerOf(layout, s.focus) : { x: 0, y: 0 };
  const pan = s ? { x: s.at.x - c.x, y: s.at.y - c.y } : c;
  const live = useRef({ layout, pan });
  live.current = { layout, pan };

  /** 中心を替える。画面上の見た目の位置は保つ */
  const setFocus = (id: number) => {
    const { layout: l, pan: p } = live.current;
    if (!l) return;
    const q = centerOf(l, id);
    s.focus = id;
    s.at = { x: q.x + p.x, y: q.y + p.y };
  };
  const glide = () => { s.glide = { from: { ...s.at }, t: 0 }; wake(); };
  const zoomTo = (zoom: number) => {
    s.zoomTarget = Math.min(ZOOM_MAX, Math.max(0, zoom));
    glide();
  };
  const fit = () => {
    if (!sizes) return;
    const goals = goalOffsets(s.focus);
    let best = 0;
    for (let z = 0; z <= ZOOM_MAX; z += 0.05) {
      const b = layoutAt(z, goals, 1).bounds;
      if (b.w + EDGE_MARGIN * 2 <= view.w && b.h + EDGE_MARGIN * 2 <= view.h) best = z;
    }
    zoomTo(best);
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
      const dx = Math.max(n.x + p.x - x, 0, x - n.x - p.x - n.w);
      const dy = Math.max(n.y + p.y - y, 0, y - n.y - p.y - n.h);
      if (Math.hypot(dx, dy) < bestD) { bestD = Math.hypot(dx, dy); best = n.id; }
    }
    return best;
  };
  const offscreen = (v: { w: number; h: number }) => s.at.x < 0 || s.at.y < 0 || s.at.x > v.w || s.at.y > v.h;
  /** ボタンでのズーム。中心ノードが画面の外なら、いま見ている所を中心にする */
  const zoomHere = (zoom: number) => {
    const { layout: l, pan: p } = live.current;
    if (l && offscreen(view)) setFocus(nearest(l, p, view.w / 2, view.h / 2));
    zoomTo(zoom);
  };
  useImperativeHandle(ref, () => ({ zoomTo: zoomHere, fit, show }));

  /** 手元の位置に一番近い、見えているノードを中心にしてズームする */
  const zoomBy = (delta: number, x: number, y: number) => {
    const { layout: l, pan: p } = live.current;
    if (!l) return;
    if (performance.now() - s.lastInput > 400) setFocus(nearest(l, p, x, y));
    s.glide = null;
    s.lastInput = performance.now();
    s.zoomTarget = Math.min(ZOOM_MAX, Math.max(0, s.zoomTarget + delta));
    wake();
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
    // 次のズームは、移動した先で手元のノードを選び直す
    s.lastInput = -Infinity;
    panBy(limit(dx, view.w, l.bounds.x, l.bounds.w, s.at.x - at.x), limit(dy, view.h, l.bounds.y, l.bounds.h, s.at.y - at.y));
  };

  const input = useRef({ zoomBy, scrollBy });
  input.current = { zoomBy, scrollBy };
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
        input.current.zoomBy(-d * 0.012, ...local(e));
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
      input.current.zoomBy(Math.log2(g.scale / scale) * 1.2, ...local(g));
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
      zoomBy(Math.log2(Math.max(0.1, ratio)) * 1.2, (now.x + other.x) / 2 - r.left, (now.y + other.y) / 2 - r.top);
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
    Math.max(f.label.x, Math.min(8 - pan.x, f.x + f.w - f.label.w - 8));

  // ヘッダーの表示
  const shown = layout ? [...layout.nodes.values()].filter((n) => n.id > 0 && n.presence > 0.5).length : 0;
  const z = s?.zoom ?? 0;
  const stage = z < 0.5 ? 0 : z < 1.5 ? 1 : 2;
  useEffect(() => onStatus({ stage, visible: shown }), [stage, shown, onStatus]);

  return (
    <div className="map" ref={host} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      onClick={(e) => { if (!dragged.current && !(e.target as HTMLElement).closest("[data-node]")) onSelect(null); }}
      data-idle={s && s.settle === 1 && !s.glide ? "true" : "false"}>
      {probe}
      {layout && (
        <div className="world" style={{ transform: `translate(${pan.x}px, ${pan.y}px)` }}>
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
            const full = smooth(1, 2, b.detail);
            return (
              <div key={b.id} className={`node ${node.kind} ${node.origin} ${b.id < 0 ? "ghost" : ""}`} data-node={b.id}
                style={{ left: b.x, top: b.y, width: b.w, height: b.h, opacity: b.presence }}>
                {b.folded > 0.01 && [2, 1].map((i) => (
                  <div key={i} className="sheet" style={{ transform: `translate(${i * 5 * b.folded}px, ${i * 5 * b.folded}px)`, opacity: b.folded }} />
                ))}
                <div className={`card ${b.id === selected ? "focused" : ""}`} role="button" tabIndex={0} aria-label={node.label || node.title}
                  onClick={() => pick(b.id)} onDoubleClick={() => zoomTo(Math.floor(s.zoomTarget + 0.01) + 1)}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); dragged.current = false; pick(b.id); } }}>
                  <div className="inner">
                    {full < 0.99 && <div className="text" style={{ width: width - 22, opacity: 1 - full }}><Brief node={node} gist={b.detail > 0.01} /></div>}
                    {full > 0.01 && <div className="text" style={{ width: width - 22, opacity: full }}><Full node={node} /></div>}
                  </div>
                  <Tags node={node} group={group} />
                </div>
                {group?.badge && <span className="badge">{badgeText(group.badge)}</span>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
