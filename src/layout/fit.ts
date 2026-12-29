import type { Direction } from "../types.ts";
import { computeLayout, type Sizes } from "./layout.ts";
import type { Structure } from "./structure.ts";

export interface Widths { head: number; card: number; gap: number }

/** これより細いと1行が数文字になって読みにくい。ここまで詰めても入らない分は、はみ出させる */
const MIN = { head: 230, card: 190, gap: 16 };
const MAX = { head: 440, card: 340, gap: 48 };

/** 章名のラベルの幅の上限。長い章名が枠を押し広げて、画面からはみ出さないようにする */
export const labelLimit = (room: number) => Math.max(90, Math.round(room / 2) - 48);

/** 全部のノードが見えていても横幅に収まるよう、カードの幅と間隔を決める。横向きは右へ育つものなので詰めない */
export function fitWidths(structure: Structure, direction: Direction, room: number): Widths {
  const at = (t: number): Widths => {
    const mix = (k: keyof Widths) => Math.round(MAX[k] + (MIN[k] - MAX[k]) * t);
    // 1枚だけでもはみ出す狭い画面
    const most = Math.max(MIN.card, room - 56);
    return { head: Math.min(mix("head"), most), card: Math.min(mix("card"), most), gap: mix("gap") };
  };
  if (direction === "horizontal") return at(0);
  // 章名も枠の幅を決める。測る前なので、文字数から多めに見積もる
  const frameLabels = new Map([...structure.groups.keys()].map((id) => {
    const n = structure.nodes.get(id)!;
    return [id, Math.min(labelLimit(room), 40 + 14 * (n.label || n.title).length)];
  }));
  for (let i = 0; i <= 10; i++) {
    const w = at(i / 10);
    const sizes: Sizes = {
      cards: new Map([...structure.nodes.keys()].map((id) => [id, { w: structure.groups.has(id) ? w.head : w.card, h: [60, 100, 200] }])),
      frameLabels, edgeLabels: new Map(), gap: w.gap,
    };
    if (computeLayout({ structure, sizes, direction, zoom: 1, offsets: new Map(), settle: 1 }).bounds.w <= room) return w;
  }
  // スマートフォンの幅で入りきらないなら、細くしてもはみ出すだけなので、1枚ずつ読める幅を保つ
  return at(room < 600 ? 0 : 1);
}
