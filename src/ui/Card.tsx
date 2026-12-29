import { memo } from "react";
import type { Group } from "../layout/structure.ts";
import type { GraphNode } from "../types.ts";

export const KIND = { topic: "話題", claim: "主張", question: "問い", decision: "結論" };
const ORIGIN = { original: null, bridge: "補完", ai: "AI", manual: "手動" };

export const Tags = memo(function Tags({ node, group }: { node: GraphNode; group: Group | undefined }) {
  const origin = node.id < 0 ? "補完の候補" : ORIGIN[node.origin];
  const count = group?.members.filter((id) => id > 0).length ?? 0;
  return (
    <div className="tags">
      {origin && <span className={`tag ${node.origin}`}>{origin}</span>}
      {node.role && <span className="tag">{node.role}</span>}
      <span className={`tag ${node.kind}`}>{KIND[node.kind]}</span>
      {count > 1 && <span className="tag">{count}ノード</span>}
    </div>
  );
});

/** 地図では見出しだけを見せる。要旨と本文は、押したときにパネルで読む */
export const Heading = memo(function Heading({ node }: { node: GraphNode }) {
  return <h2>{node.label || node.title}</h2>;
});
