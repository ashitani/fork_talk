import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState, type PointerEvent as ReactPointerEvent, type Ref } from "react";
import { ALL_OPEN, below, close, closeAll, meeting, onlyStarred, open, reveal, visible, type Hidden } from "../layout/fold.ts";
import { computeLayout, smooth, type Layout, type Point } from "../layout/layout.ts";
import { canJoin, cardOf, foldGroups, groupOfCard, groupProgress } from "../layout/groups.ts";
import { buildStructure, type Structure } from "../layout/structure.ts";
import { tween } from "../layout/tween.ts";
import { progressText, type Direction, type Graph } from "../types.ts";
import { Face } from "./Card.tsx";
import { useSizes } from "./useSizes.tsx";

/** 開閉のしるし。「＋」は足すボタンに使うので、開く向きの山形にする */
const Chevron = ({ turn }: { turn: number }) => <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" style={{ transform: `rotate(${turn}deg)` }}><path d="M2.5 4.5 6 8l3.5-3.5" /></svg>;

export interface MapHandle { show(id: number): void }

const EDGE_MARGIN = 32;
const SCALE_MIN = 0.15;
const SCALE_MAX = 2;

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

/** 開閉の状態。マップごとにブラウザに覚えておく。覚えがなければ全部開いた状態から始める */
function useFold(full: Structure, mapId: number) {
  const key = `fork-talk.fold.map${mapId}`;
  const [stored, set] = useState<Hidden>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
      if (Array.isArray(saved)) return new Set(saved as number[]);
    } catch { /* 壊れていたら最初から */ }
    return ALL_OPEN;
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

/** 畳んだグループ。マップごとにブラウザに覚えておく */
function useClosedGroups(mapId: number) {
  const key = `fork-talk.groups.map${mapId}`;
  const [closed, set] = useState<ReadonlySet<number>>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
      if (Array.isArray(saved)) return new Set(saved as number[]);
    } catch { /* 壊れていたら最初から */ }
    return new Set<number>();
  });
  useEffect(() => localStorage.setItem(key, JSON.stringify([...closed])), [key, closed]);
  return [closed, set] as const;
}
const NONE: ReadonlySet<number> = new Set();

export function MapView({ graph: whole, direction, selected, onVisible, onSelect, onCompare, onAdd, merging, onMerge, picked, onPick, ref }: {
  graph: Graph; direction: Direction; selected: number | null;
  /** 出ているノードの数が変わった */
  onVisible: (count: number) => void; onSelect: (id: number | null) => void;
  /** 注目したノードだけに絞った。id は、それらの共通の親 */
  onCompare: (id: number) => void;
  /** この下に、作業やノードを足す */
  onAdd: (id: number) => void;
  /** 合流先を選んでいる途中なら、合流させる作業 */
  merging: number | null; onMerge: (into: number) => void;
  /** グループに入れる作業を選んでいる途中なら、選んだ作業 */
  picked: ReadonlySet<number> | null; onPick: (id: number) => void;
 ref: Ref<MapHandle>;
}) {
  const [closed, setClosed] = useClosedGroups(whole.map.id);
  // 相手や顔ぶれを選ぶ間は、どの作業も押せるように開いておく
  const choosing = merging !== null || picked !== null;
  const graph = useMemo(() => foldGroups(whole, choosing ? NONE : closed), [whole, closed, choosing]);
  const full = useMemo(() => buildStructure(graph.nodes, graph.edges, graph.project !== null), [graph]);
  // 作業は一方向に進む履歴なので、畳まずに全部見せる
  const working = full.lanes !== null;
  const [folded, setHidden] = useFold(full, graph.map.id);
  const hidden = working ? ALL_OPEN : folded;
  const { structure, edges } = useMemo(() => {
    if (full.lanes) return { structure: full, edges: graph.edges };
    const v = visible(full, hidden);
    return { structure: buildStructure(v.nodes, v.edges), edges: v.edges };
  }, [full, hidden, graph.edges]);
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ w: 0, h: 0 });
  const { sizes, probe } = useSizes(structure, edges, direction, (view.w || 1200) - EDGE_MARGIN * 2);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const frame = useRef(0);
  const target = useMemo(() => (sizes ? computeLayout({ structure, sizes, direction }) : null), [structure, sizes, direction]);

  /** 開閉のとき、作業は畳んだカードへ集まり、カードからは作業へ散る */
  const kin = useMemo(() => {
    const out = new Map(full.parent);
    for (const n of whole.nodes) {
      if (n.groupId === null) continue;
      const card = cardOf(n.groupId);
      if (full.nodes.has(card)) out.set(n.id, card);
      else if (!out.has(card)) out.set(card, n.id);
    }
    return out;
  }, [full, whole]);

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
    const layout = s.from ? tween(s.from, s.target, s.t, kin) : s.target;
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
  /** 注目だけに絞り、共通の親があれば、そこへ寄って会話を開く */
  const onlyStars = () => {
    foldAll(onlyStarred(full));
    const at = meeting(full);
    if (at === null) return;
    pending.current = at; // 絞り終えたあとの描画で寄る
    onCompare(at);
  };
  const openNode = (id: number) => { setFocus(id); fold(open(full, hidden, id)); glide(); };
  const closeNode = (id: number) => {
    const next = close(full, hidden, id, selected);
    setFocus(id);
    fold(next);
    // 選んでいたノードまで隠したら、閉じたノードを選び直す
    if (selected !== null && next.has(selected) && !hidden.has(selected)) onSelect(id);
  };

  /** 指定のノードを見せて寄る。追加直後のノードは、描けるようになってから寄る */
  const pending = useRef<number | null>(null);
  const seek = () => {
    const id = pending.current;
    if (id === null) return;
    const group = whole.nodes.find((n) => n.id === id)?.groupId ?? null;
    if (group !== null && !full.nodes.has(id) && closed.has(group)) return turnGroup(group, false);
    if (!full.nodes.has(id)) return;
    if (hidden.has(id)) return setHidden(reveal(full, hidden, id));
    if (!live.current?.layout.nodes.has(id)) return;
    pending.current = null;
    setFocus(id);
    glide();
  };
  useEffect(seek);
  const turnGroup = (group: number, close: boolean) => setClosed((c) => { const next = new Set(c); if (close) next.add(group); else next.delete(group); return next; });
  /** 畳んだら、そのカードに寄る。開いたら、いちばん手前の作業に寄る */
  const foldGroup = (group: number, close: boolean) => {
    const inside = whole.nodes.filter((n) => n.groupId === group).map((n) => n.id);
    if (close && live.current) {
      const top = inside.filter((id) => live.current!.layout.nodes.has(id));
      if (top.length) setFocus(top[0]);
    }
    pending.current = close ? cardOf(group) : inside[0] ?? null;
    turnGroup(group, close);
  };
  useImperativeHandle(ref, () => ({ show: (id) => { pending.current = id; seek(); } }));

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
    if (picked) {
      if (full.nodes.get(id)!.work || full.nodes.get(id)!.link) onPick(id);
      return;
    }
    const group = groupOfCard(id);
    if (group !== null) return foldGroup(group, false);
    if (merging !== null) {
      if (canJoin(full, merging, id)) onMerge(id);
      return;
    }
    onSelect(id);
    if (full.children.get(id)?.length && !shownKids(id).length) return openNode(id);
    setFocus(id);
    glide();
  };
  const shownKids = (id: number) => full.children.get(id)!.filter((c) => !hidden.has(c));

  const starred = graph.nodes.some((n) => n.interest === 1);
  // ヘッダーに出す
  const count = [...structure.nodes.keys()].filter((id) => id > 0 && !full.nodes.get(id)?.gate).length;
  useEffect(() => onVisible(count), [count, onVisible]);

  const shown = live.current;
  return (
    <div className="map" ref={host} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      onClick={(e) => { if (!dragged.current && !(e.target as HTMLElement).closest("[data-node], .frame-name") && !choosing) onSelect(null); }}
      data-idle={target && s.t === 1 && !s.glide ? "true" : "false"}>
      {probe}
      {shown && (
        <div className="world" style={{ transform: `translate(${shown.pan.x}px, ${shown.pan.y}px) scale(${scale})` }}>
          {shown.layout.frames.map((f) => <div key={f.id} className={`frame ${whole.nodes.some((n) => n.id === selected && n.gate && n.groupId === f.id) ? "focused" : ""}`} style={{ left: f.x, top: f.y, width: f.w, height: f.h, opacity: f.opacity }} />)}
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
          {shown.layout.frames.map((f) => {
            const group = whole.groups.find((g) => g.id === f.id);
            if (!group) return null;
            const p = groupProgress(whole.nodes.filter((n) => n.groupId === f.id));
            return (
              <div key={f.id} className="frame-name" role="group" aria-label={`グループ「${group.title}」`} style={{ left: f.x, top: f.y, maxWidth: f.w, opacity: f.opacity }}>
                {!choosing && <button className="shut" aria-label={`グループ「${group.title}」を畳む`} title="1枚のカードに畳む" onClick={() => { if (!dragged.current) foldGroup(f.id, true); }}>−</button>}
                <button className="name" disabled={choosing} title="グループを選ぶ" onClick={() => { const head = whole.nodes.find((n) => n.groupId === f.id && n.gate === "head"); if (!dragged.current && head) onSelect(head.id); }}>{group.title}</button>
                <span>{!p.total ? "空" : p.done === p.total ? progressText(p) : `${p.done}/${p.total}`}</span>
              </div>
            );
          })}
          {[...shown.layout.nodes.values()].map((b) => {
            const node = full.nodes.get(b.id);
            if (!node) return null;
            const kids = full.children.get(b.id)!;
            const seen = shownKids(b.id).length;
            const more = seen < kids.length;
            const name = node.title;
            if (node.gate) {
              const into = merging !== null && canJoin(full, merging, b.id);
              const head = node.gate === "head";
              return (
                <div key={b.id} className={`node gate ${choosing && !into ? "apart" : ""}`} data-node={b.id} style={{ left: b.x, top: b.y, width: b.w, height: b.h, opacity: b.opacity }}>
                  <button disabled={choosing && !into} aria-label={merging !== null ? `グループ「${name}」へ合流させる` : head ? `グループ「${name}」の中に足す` : `グループ「${name}」の次に足す`}
                    title={merging !== null ? "このグループへ合流させる" : head ? "グループの中に、並べて進める作業を足す" : "グループの次に、作業やグループを足す"}
                    onClick={() => { if (dragged.current) return; if (into) onMerge(b.id); else if (!choosing) onAdd(b.id); }} />
                </div>
              );
            }
            const group = groupOfCard(b.id);
            const here = group === null ? b.id === (merging ?? selected) : whole.nodes.some((n) => n.id === selected && n.groupId === group);
            const shuts = kids.length > 1 && below(full, b.id).some((id) => !hidden.has(id));
            const folds = !working && (more || shuts);
            const sideways = direction === "horizontal";
            // 提案中のノードと畳んだグループは、まだ本物の親になれない
            const adds = !choosing && b.id > 0;
            const choice = picked ? (picked.has(b.id) ? "picked" : node.work || node.link ? "joinable" : "apart") : merging !== null && merging !== b.id ? (canJoin(full, merging, b.id) ? "joinable" : "apart") : "";
            return (
              <div key={b.id} className={`node ${node.kind} ${node.origin} ${group !== null ? "group" : b.id < 0 ? "ghost" : ""} ${node.link ? "away" : ""} ${node.interest < 0 ? "faint" : ""} ${choice}`} data-node={b.id}
                style={{ left: b.x, top: b.y, width: b.w, height: b.h, opacity: b.opacity }}>
                {/* 重なった紙は、まだ見せていない子があるしるし。一部だけ見せているときは1枚 */}
                {(more || group !== null) && (seen && group === null ? [1] : [2, 1]).map((i) => <div key={i} className="sheet" style={{ transform: `translate(${i * 5}px, ${i * 5}px)` }} />)}
                <div className={`card ${here && !picked ? "focused" : ""}`} role="button" tabIndex={0} aria-label={group === null ? name : `グループ「${name}」を開く`} aria-pressed={picked ? picked.has(b.id) : undefined} aria-expanded={group !== null ? false : kids.length && !working ? !more : undefined}
                  onClick={() => pick(b.id)}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); dragged.current = false; pick(b.id); } }}>
                  <Face node={node} />
                </div>
                {(folds || adds) && (
                  <div className={`fold ${direction === "horizontal" && !working ? "stacked" : ""}`} style={{ left: b.port.x - b.x, top: b.port.y - b.y }}>
                    {folds && more && <button aria-label={`「${name}」を開く`} title="1段開く" onClick={() => { if (!dragged.current) openNode(b.id); }}><Chevron turn={sideways ? -90 : 0} /></button>}
                    {folds && shuts && <button aria-label={`「${name}」を閉じる`} title="閉じる" onClick={() => { if (!dragged.current) closeNode(b.id); }}><Chevron turn={sideways ? 90 : 180} /></button>}
                    {adds && <button className={`grow ${folds ? "beside" : ""}`} aria-label={`「${name}」の下に${working ? "作業" : "ノード"}を足す`}
                      title={working ? (kids.length ? "ここから枝を分けて、作業を足す" : "次の作業を足す") : `${kids.length ? "ここから分岐を足す" : "続きを足す"}（別のマップへのリンクも足せます）`}
                      onClick={() => { if (!dragged.current) onAdd(b.id); }}>＋</button>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      <div className="tools" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
        {!working && <div className="seg" role="group" aria-label="開閉">
          <button onClick={() => foldAll(ALL_OPEN)}>全部開く</button>
          <button onClick={() => foldAll(closeAll(full))}>全部閉じる</button>
          <button disabled={!starred} title={starred ? "注目したノードと、そこまでの道すじだけを残して閉じます" : "ノードに注目を付けると使えます"}
            onClick={onlyStars}>注目だけ</button>
        </div>}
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
