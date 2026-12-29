import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Sizes } from "../layout/layout.ts";
import type { Structure } from "../layout/structure.ts";
import { fitWidths, labelLimit, type Widths } from "../layout/fit.ts";
import type { Direction, GraphEdge } from "../types.ts";
import { Brief, Full, Tags } from "./Card.tsx";

/** 画面外で実際のカードを3段階とも描き、ブラウザの折り返し結果をそのまま測る */
export function useSizes(structure: Structure, edges: GraphEdge[], direction: Direction, room: number): { sizes: Sizes | null; probe: ReactNode } {
  const ref = useRef<HTMLDivElement>(null);
  const widths = useMemo(() => fitWidths(structure, direction, room), [structure, direction, room]);
  const cardWidth = (id: number) => (structure.groups.has(id) ? widths.head : widths.card);
  const [sizes, setSizes] = useState<{ of: Structure; widths: Widths; sizes: Sizes } | null>(null);

  useLayoutEffect(() => {
    let live = true;
    const measure = () => {
      const root = ref.current;
      if (!live || !root) return;
      const px = (sel: string, dim: "width" | "height") => Math.ceil(root.querySelector(sel)!.getBoundingClientRect()[dim]);
      const next: Sizes = { cards: new Map(), frameLabels: new Map(), edgeLabels: new Map(), gap: widths.gap };
      for (const id of structure.nodes.keys()) {
        const h = [0, 1, 2].map((d) => px(`[data-m="${id}-${d}"]`, "height")) as [number, number, number];
        h[1] = Math.max(h[0], h[1]);
        h[2] = Math.max(h[1], h[2]);
        next.cards.set(id, { w: cardWidth(id), h });
      }
      for (const id of structure.groups.keys()) next.frameLabels.set(id, Math.min(px(`[data-f="${id}"]`, "width"), labelLimit(room)));
      for (const e of edges) if (e.label) next.edgeLabels.set(e.id, px(`[data-e="${e.id}"]`, "width"));
      setSizes({ of: structure, widths, sizes: next });
    };
    measure();
    void document.fonts.ready.then(measure);
    return () => { live = false; };
  }, [structure, edges, widths, room]);

  const probe = (
    <div className="probe" ref={ref} aria-hidden="true">
      {[...structure.nodes.values()].map((n) => {
        const group = structure.groups.get(n.id);
        return [0, 1, 2].map((d) => (
          <div key={`${n.id}-${d}`} data-m={`${n.id}-${d}`} className="card" style={{ width: cardWidth(n.id) }}>
            <div className="inner"><div className="text">{d === 2 ? <Full node={n} /> : <Brief node={n} gist={d === 1} />}</div></div>
            <Tags node={n} group={group} />
          </div>
        ));
      })}
      {[...structure.groups.values()].map((g) => (
        <span key={g.headId} data-f={g.headId} className="frame-label"><FrameLabel badge={g.badge} text={structure.nodes.get(g.headId)!.label || structure.nodes.get(g.headId)!.title} /></span>
      ))}
      {edges.filter((e) => e.label).map((e) => <span key={e.id} data-e={e.id} className="edge-label">{e.label}</span>)}
    </div>
  );
  // グラフが変わった直後の、まだ測っていない寸法は渡さない
  return { sizes: sizes?.of === structure && sizes.widths === widths ? sizes.sizes : null, probe };
}

export function FrameLabel({ badge, text }: { badge: string | null; text: string }) {
  return <>{badge && <b>{badge}</b>}<span>{text}</span></>;
}
