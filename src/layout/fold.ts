import type { GraphEdge, GraphNode } from "../types.ts";
import type { Structure } from "./structure.ts";

/**
 * ノードの開閉。状態は「隠しているノードの集合」だけで持つ。
 * 子が2つ以上あるノードが開閉の単位で、子が1つなら続きとしていつも一緒に見せる。
 * 一部だけ見えている（半とじ）状態も同じ集合で表せる。structure は全ノードのもの。
 */
export type Hidden = ReadonlySet<number>;

/** そのノードと、枝分かれするまでの一本道の続き */
function chain(s: Structure, id: number): number[] {
  const out = [id];
  for (let kids = s.children.get(id)!; kids.length === 1; kids = s.children.get(kids[0])!) out.push(kids[0]);
  return out;
}
const without = (hidden: Hidden, shown: number[]) => {
  const next = new Set(hidden);
  for (const id of shown) next.delete(id);
  return next;
};
export function below(s: Structure, id: number): number[] {
  const out = [...s.children.get(id)!];
  for (let i = 0; i < out.length; i++) out.push(...s.children.get(out[i])!);
  return out;
}

export const closeAll = (s: Structure): Hidden => without(new Set(s.nodes.keys()), s.roots.flatMap((r) => chain(s, r)));
export const ALL_OPEN: Hidden = new Set();
/** 1段だけ開く */
export const open = (s: Structure, hidden: Hidden, id: number): Hidden => without(hidden, s.children.get(id)!.flatMap((c) => chain(s, c)));
/** そのノードまでの道すじを見せる */
export function reveal(s: Structure, hidden: Hidden, id: number): Hidden {
  const path = chain(s, id);
  for (let p = s.parent.get(id) ?? null; p !== null; p = s.parent.get(p) ?? null) path.push(p);
  return without(hidden, path);
}
export const starred = (s: Structure): GraphNode[] => [...s.nodes.values()].filter((n) => n.interest === 1);
/** 注目したノードが2つ以上あるとき、それらを全部含む一番下のノード。独立した木に分かれていれば null */
export function meeting(s: Structure): number | null {
  const stars = starred(s);
  if (stars.length < 2) return null;
  const upward = (id: number) => {
    const path: number[] = [];
    for (let n: number | null = id; n !== null; n = s.parent.get(n) ?? null) path.push(n);
    return path;
  };
  const paths = stars.map((n) => new Set(upward(n.id)));
  return upward(stars[0].id).find((id) => paths.every((p) => p.has(id))) ?? null;
}
/** 注目したノードと、そこまでの道すじだけを残す */
export const onlyStarred = (s: Structure): Hidden =>
  starred(s).reduce((h, n) => reveal(s, h, n.id), closeAll(s));
/** 閉じる。keep が配下にあれば、そこまでの道すじだけを残す。もう道すじしか残っていなければ、それも閉じる */
export function close(s: Structure, hidden: Hidden, id: number, keep: number | null): Hidden {
  const all = below(s, id);
  const shut = new Set([...hidden, ...all]);
  if (keep === null || !all.includes(keep)) return shut;
  const route: number[] = [];
  for (let n = keep; n !== id; n = s.parent.get(n)!) route.push(n);
  const half = without(shut, route);
  return same(half, hidden) ? shut : half;
}
export const same = (a: Hidden, b: Hidden) => a.size === b.size && [...a].every((id) => b.has(id));

/** 見えているノードと、その間の線。間のノードが隠れている線は、見えている一番近い先祖からつなぐ */
export function visible(s: Structure, hidden: Hidden): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const shown = (id: number) => !hidden.has(id);
  const edges: GraphEdge[] = [];
  for (const [id, e] of s.treeEdge) {
    if (!shown(id)) continue;
    let from = e.fromId;
    let straight = s.next.get(from) === id;
    while (!shown(from)) {
      const up = s.parent.get(from)!;
      straight &&= s.next.get(up) === from;
      from = up;
    }
    edges.push(from === e.fromId ? e : { ...e, fromId: from, kind: straight ? "flow" : "branch", label: "" });
  }
  return { nodes: [...s.nodes.values()].filter((n) => shown(n.id)), edges };
}
