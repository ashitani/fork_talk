import type { Graph, GraphEdge, GraphNode, Progress } from "../types.ts";
import { buildStructure, canMerge, type Structure } from "./structure.ts";

/** 作業 → グループ。入っていなければ null */
type GroupOf = (id: number) => number | null;
export const linksOf = (s: Structure): GraphEdge[] => [...s.treeEdge.values(), ...s.merges];

/**
 * グループを1つの作業とみなしたとき、前後が輪になってしまう相手。グループを出て、また戻ってくる道の途中にある。
 * 何もなければ、そのグループはひとまとまりとして前後に並べられる。
 */
export function tangled(links: GraphEdge[], of: GroupOf, group: number): { nodes: Set<number>; groups: Set<number> } {
  const key = (id: number) => { const g = of(id); return g === null ? `n${id}` : `g${g}`; };
  const reach = (from: (e: GraphEdge) => number, to: (e: GraphEdge) => number) => {
    const next = new Map<string, string[]>();
    for (const e of links) { const k = key(from(e)); const l = next.get(k); if (l) l.push(key(to(e))); else next.set(k, [key(to(e))]); }
    const seen = new Set([`g${group}`]);
    for (const k of seen) for (const n of next.get(k) ?? []) seen.add(n);
    return seen;
  };
  const before = reach((e) => e.toId, (e) => e.fromId);
  const both = [...reach((e) => e.fromId, (e) => e.toId)].filter((k) => before.has(k) && k !== `g${group}`);
  const pick = (kind: string) => new Set(both.filter((k) => k[0] === kind).map((k) => Number(k.slice(1))));
  return { nodes: pick("n"), groups: pick("g") };
}

/** ひとまとまりに並べられるグループの顔ぶれ。輪になるものは、読み込んだデータが壊れているときだけ起きるので、使わない */
export function soundGroups(s: Structure): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (const n of s.nodes.values()) if (n.groupId != null) out.set(n.groupId, [...(out.get(n.groupId) ?? []), n.id]);
  if (!out.size) return out;
  const links = linksOf(s);
  const of: GroupOf = (id) => s.nodes.get(id)!.groupId ?? null;
  for (const g of [...out.keys()]) {
    const t = tangled(links, of, g);
    if (t.nodes.size || t.groups.size) out.delete(g);
  }
  return out;
}

/** 畳んだグループのカードの番号。ふつうのノードとも、補完の候補とも重ならない */
const BASE = -1_000_000_000;
export const cardOf = (group: number) => BASE - group;
export const groupOfCard = (id: number) => (id < BASE ? BASE - id : null);

/** グループの中の進み具合 */
export function groupProgress(inside: GraphNode[]): Progress {
  const members = inside.filter((n) => !n.gate && !n.link);
  const count = (status: string) => members.filter((n) => n.work?.status === status).length;
  return { mapId: 0, total: members.length, doing: count("doing"), review: count("review"), stopped: count("stopped"), done: count("done") };
}

/** 畳んだグループを1枚のカードにした地図。グループをまたぐ線は、そのカードにつなぎ直す */
export function foldGroups(graph: Graph, closed: ReadonlySet<number>): Graph {
  if (!closed.size) return graph;
  const full = buildStructure(graph.nodes, graph.edges, true);
  const sound = soundGroups(full);
  const folded = graph.groups.filter((g) => closed.has(g.id) && sound.has(g.id));
  if (!folded.length) return graph;
  const at = new Map<number, number>();
  for (const g of folded) for (const id of sound.get(g.id)!) at.set(id, cardOf(g.id));
  const cards = folded.map((g): GraphNode => {
    const members = sound.get(g.id)!.map((id) => full.nodes.get(id)!);
    return {
      id: cardOf(g.id), mapId: graph.map.id, title: g.title, role: null, gist: "", kind: "topic", level: 2, origin: "manual", interest: 0, renewed: false, talks: 0,
      work: null, artifacts: [], progress: groupProgress(members), resumeAt: null, groupId: null, tags: [], gate: null, link: null,
      running: members.some((n) => n.running === "ask") ? "ask" : members.some((n) => n.running),
    };
  });

  const edges: GraphEdge[] = [];
  const seen = new Map<string, GraphEdge>();
  for (const e of linksOf(full).sort((a, b) => a.id - b.id)) {
    const fromId = at.get(e.fromId) ?? e.fromId;
    const toId = at.get(e.toId) ?? e.toId;
    if (fromId === toId) continue;
    const same = seen.get(`${fromId}:${toId}`);
    if (same) { if (same.kind === "merge") same.kind = e.kind; continue; }
    const made = { ...e, fromId, toId };
    seen.set(`${fromId}:${toId}`, made);
    edges.push(made);
  }
  // 畳んだために、ほかの道ですでにつながった線は引かない
  const next = new Map<number, number[]>();
  for (const e of edges) next.set(e.fromId, [...(next.get(e.fromId) ?? []), e.toId]);
  const around = (e: GraphEdge) => {
    const reached = new Set(next.get(e.fromId)!.filter((id) => id !== e.toId));
    for (const id of reached) for (const n of next.get(id) ?? []) reached.add(n);
    return reached.has(e.toId);
  };
  const kept = edges.filter((e) => !((e.fromId < 0 || e.toId < 0) && around(e)));
  // 幹は1本だけ。残りは合流にする
  for (const to of new Set(kept.map((e) => e.toId))) {
    const into = kept.filter((e) => e.toId === to);
    const trunk = into.find((e) => e.kind !== "merge") ?? into[0];
    for (const e of into) e.kind = e === trunk ? (e.kind === "merge" ? "flow" : e.kind) : "merge";
  }
  return { ...graph, nodes: [...graph.nodes.filter((n) => !at.has(n.id)), ...cards], edges: kept };
}

/** 線をつなぐときの、本当の両端。グループの中と外をつなぐ線は、グループの終わりと始まりにつなぐ */
export function endsOf(nodes: Iterable<GraphNode>, from: number, to: number): [number, number] {
  const all = [...nodes];
  const group = (id: number) => all.find((n) => n.id === id)?.groupId ?? null;
  const gate = (g: number, kind: GraphNode["gate"]) => all.find((n) => n.groupId === g && n.gate === kind)?.id;
  const [a, b] = [group(from), group(to)];
  if (a === b) return [from, to];
  return [(a !== null && gate(a, "tail")) || from, (b !== null && gate(b, "head")) || to];
}
/** グループも1つの作業とみなして、合流できる組か */
export const canJoin = (s: Structure, from: number, to: number) => canMerge(s, ...endsOf(s.nodes.values(), from, to));

/** 丸を除き、その前後を直接つないだ線。作業どうしの前後だけを伝えるときに使う */
export function plainEdges(graph: Graph): GraphEdge[] {
  const gates = new Set(graph.nodes.filter((n) => n.gate).map((n) => n.id));
  if (!gates.size) return graph.edges;
  const out: GraphEdge[] = [];
  for (const n of graph.nodes) {
    if (gates.has(n.id)) continue;
    const into = (id: number) => graph.edges.filter((e) => e.toId === id).sort((a, b) => Number(a.kind === "merge") - Number(b.kind === "merge"));
    const queue = into(n.id);
    const from = new Set<number>();
    const seen = new Set<number>();
    for (const e of queue) {
      if (!gates.has(e.fromId)) from.add(e.fromId);
      else if (!seen.has(e.fromId)) { seen.add(e.fromId); queue.push(...into(e.fromId)); }
    }
    [...from].forEach((fromId, i) => out.push({ id: out.length + 1, fromId, toId: n.id, kind: i ? "merge" : "flow", label: "" }));
  }
  return out;
}
