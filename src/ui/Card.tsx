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

/** 見出し+要旨。要旨は高さの伸びに合わせて下から現れる */
export const Brief = memo(function Brief({ node, gist }: { node: GraphNode; gist: boolean }) {
  return (
    <>
      <h2>{node.label || node.title}</h2>
      {gist && node.gist && <p className="gist">{node.gist}</p>}
    </>
  );
});

export const Full = memo(function Full({ node }: { node: GraphNode }) {
  return (
    <>
      <h2>{node.title}</h2>
      {node.body && <p className="body">{node.body}</p>}
    </>
  );
});
