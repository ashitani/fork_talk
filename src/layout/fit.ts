import type { Direction } from "../types.ts";
import { computeLayout, GATE } from "./layout.ts";
import type { Structure } from "./structure.ts";

export interface Widths { card: number; gap: number }

/** これより細いと1行が数文字になって読みにくい。ここまで詰めても入らない分は、はみ出させる */
const MIN = { card: 190, gap: 16 };
const MAX = { card: 300, gap: 48 };

/** 見えているノードが横幅に収まるよう、カードの幅と間隔を決める。横向きは右へ育つものなので詰めない */
export function fitWidths(structure: Structure, direction: Direction, room: number): Widths {
  const at = (t: number): Widths => {
    const mix = (k: keyof Widths) => Math.round(MAX[k] + (MIN[k] - MAX[k]) * t);
    // 1枚だけでもはみ出す狭い画面
    return { card: Math.min(mix("card"), Math.max(MIN.card, room - 56)), gap: mix("gap") };
  };
  if (direction === "horizontal") return at(0);
  for (let i = 0; i <= 10; i++) {
    const w = at(i / 10);
    const cards = new Map([...structure.nodes.values()].map((n) => [n.id, n.gate ? { w: GATE, h: GATE } : { w: w.card, h: 90 }]));
    if (computeLayout({ structure, sizes: { cards, edgeLabels: new Map(), gap: w.gap }, direction }).bounds.w <= room) return w;
  }
  // スマートフォンの幅で入りきらないなら、細くしてもはみ出すだけなので、1枚ずつ読める幅を保つ
  return at(room < 600 ? 0 : 1);
}
