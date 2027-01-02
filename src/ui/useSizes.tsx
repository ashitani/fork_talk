import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { GATE, type Sizes } from "../layout/layout.ts";
import type { Structure } from "../layout/structure.ts";
import { fitWidths, type Widths } from "../layout/fit.ts";
import type { Direction, GraphEdge } from "../types.ts";
import { Face } from "./Card.tsx";

/** 画面外で実際のカードを描き、ブラウザの折り返し結果をそのまま測る */
export function useSizes(structure: Structure, edges: GraphEdge[], direction: Direction, room: number): { sizes: Sizes | null; probe: ReactNode } {
  const ref = useRef<HTMLDivElement>(null);
  const widths = useMemo(() => fitWidths(structure, direction, room), [structure, direction, room]);
  const [sizes, setSizes] = useState<{ of: Structure; widths: Widths; sizes: Sizes } | null>(null);

  useLayoutEffect(() => {
    let live = true;
    const measure = () => {
      const root = ref.current;
      if (!live || !root) return;
      const px = (sel: string, dim: "width" | "height") => Math.ceil(root.querySelector(sel)!.getBoundingClientRect()[dim]);
      const next: Sizes = { cards: new Map(), edgeLabels: new Map(), gap: widths.gap };
      for (const [id, n] of structure.nodes) next.cards.set(id, n.gate ? { w: GATE, h: GATE } : { w: widths.card, h: px(`[data-m="${id}"]`, "height") });
      for (const e of edges) if (e.label) next.edgeLabels.set(e.id, px(`[data-e="${e.id}"]`, "width"));
      setSizes({ of: structure, widths, sizes: next });
    };
    measure();
    void document.fonts.ready.then(measure);
    return () => { live = false; };
  }, [structure, edges, widths]);

  const probe = (
    <div className="probe" ref={ref} aria-hidden="true">
      {[...structure.nodes.values()].filter((n) => !n.gate).map((n) => <div key={n.id} data-m={n.id} className="card" style={{ width: widths.card }}><Face node={n} /></div>)}
      {edges.filter((e) => e.label).map((e) => <span key={e.id} data-e={e.id} className="edge-label">{e.label}</span>)}
    </div>
  );
  // 見えるノードが変わった直後の、まだ測っていない寸法は渡さない
  return { sizes: sizes?.of === structure && sizes.widths === widths ? sizes.sizes : null, probe };
}
