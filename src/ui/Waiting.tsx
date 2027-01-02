import { useEffect, useRef, useState } from "react";
import type { Waiting } from "../types.ts";
import { ago } from "./Work.tsx";

type Order = "old" | "new" | "map";
const ORDERS: [Order, string, string][] = [
  ["map", "マップごと", "作業マップごとにまとめる。優先のマップが上"],
  ["old", "古い順", "長く待たせているものから"],
  ["new", "新しい順", "いま確認待ちになったものから"],
];
const KEY = "fork-talk.waiting-order";

/** サーバーは古い順で返す。許可待ちは、答えるまで作業が止まるので、どの並びでも先に出す。
    マップごとなら、優先するマップ（top）をその上に置く。title が null なら見出しなし */
export function arrange(list: Waiting[], order: Order, top: ReadonlySet<number> = new Set()): { mapId: number; title: string | null; items: Waiting[] }[] {
  const urgent = [...list.filter((w) => w.asking), ...(order === "new" ? list.filter((w) => !w.asking).reverse() : list.filter((w) => !w.asking))];
  if (order !== "map") return [{ mapId: 0, title: null, items: urgent }];
  const ids = [...new Set(urgent.map((w) => w.mapId))];
  return [...ids.filter((id) => top.has(id)), ...ids.filter((id) => !top.has(id))].map((mapId) => {
    const items = urgent.filter((w) => w.mapId === mapId);
    return { mapId, title: items[0].mapTitle, items };
  });
}

/** 画面の上の「確認待ち」。押すと一覧を出し、どれから見るかを選べる */
export function WaitingMenu({ top, list, selected, open, setOpen, onPick }: { /** 優先するマップ */ top: ReadonlySet<number>; open: boolean; setOpen: (open: boolean) => void; list: Waiting[]; selected: number | null; onPick: (w: Waiting) => void }) {
  const [order, setOrder] = useState<Order>(() => ORDERS.find(([o]) => o === localStorage.getItem(KEY))?.[0] ?? "map");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const press = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("pointerdown", press);
    window.addEventListener("keydown", key);
    return () => { window.removeEventListener("pointerdown", press); window.removeEventListener("keydown", key); };
  }, [open, setOpen]);
  return (
    <div className="waiting-menu" ref={ref}>
      <button className="waiting" aria-expanded={open} title="確認待ちの一覧を開きます" onClick={() => setOpen(!open)}>確認待ち {list.length}</button>
      {open && (
        <div className="waiting-list" role="region" aria-label="確認待ちの一覧" aria-live="off">
          <div className="seg" role="group" aria-label="確認待ちの並べ方">
            {ORDERS.map(([o, name, note]) => <button key={o} title={note} aria-pressed={order === o} onClick={() => { localStorage.setItem(KEY, o); setOrder(o); }}>{name}</button>)}
          </div>
          <div className="rows">
            {arrange(list, order, top).map((g) => (
              <section key={g.mapId}>
                {g.title !== null && <h3><span>{top.has(g.mapId) && <i title="優先のマップ">★</i>}{g.title}</span><small>{g.items.length}件</small></h3>}
                <ul>
                  {g.items.map((w) => (
                    <li key={w.nodeId}>
                      <button aria-current={w.nodeId === selected || undefined} onClick={() => { setOpen(false); onPick(w); }}>
                        <b>{w.title}</b>
                        <span>{w.asking && <em>許可待ち</em>}<time title={new Date(`${w.at.replace(" ", "T")}Z`).toLocaleString("ja-JP")}>{ago(w.at)}</time>{g.title === null && ` ・ ${w.mapTitle}`}</span>
                        {w.reason && <span>{w.reason}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
