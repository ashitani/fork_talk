import type { Graph, GraphEdge, GraphNode } from "../types.ts";

/**
 * 補完の候補を、線の間に挟まった仮のノードとして地図に混ぜる。id は負の数。
 * 通常のノードと同じ配置計算に乗るので、候補を出してもカードは重ならない。
 */
export function withGhosts(graph: Graph): Graph {
  if (!graph.gaps.length) return graph;
  const nodes: GraphNode[] = [...graph.nodes];
  const edges: GraphEdge[] = [...graph.edges];
  for (const g of graph.gaps) {
    const i = edges.findIndex((e) => e.fromId === g.fromId && e.toId === g.toId);
    if (i < 0) continue;
    const e = edges[i];
    nodes.push({
      id: -g.id, mapId: graph.map.id, title: g.title, role: null, gist: g.gist,
      kind: "claim", level: 1, origin: "bridge", interest: 0, renewed: false, talks: 0, work: null, artifacts: [], progress: null, running: false, resumeAt: null, groupId: null, tags: [], gate: null, link: null,
    });
    edges[i] = { ...e, toId: -g.id, label: "" };
    edges.push({ id: -g.id, fromId: -g.id, toId: g.toId, kind: "flow", label: e.label });
  }
  return { ...graph, nodes, edges };
}
