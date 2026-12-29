import { memo } from "react";
import type { GraphNode } from "../types.ts";

export const KIND = { topic: "話題", claim: "主張", question: "問い", decision: "結論" };

/** 見分ける役に立つものだけを出す。話題・AI・手動のように、ほとんどのノードに付くものは出さない */
function tagsOf(node: GraphNode): [name: string, text: string][] {
  const tags: [string, string][] = [];
  if (node.origin === "bridge") tags.push(["bridge", node.id < 0 ? "補完の候補" : "補完"]);
  if (node.role) tags.push(["", node.role]);
  if (node.kind !== "topic") tags.push([node.kind, KIND[node.kind]]);
  return tags;
}

/** talks を出すのは地図だけ。パネルには会話そのものがある */
export const Tags = memo(function Tags({ node, talks = false }: { node: GraphNode; talks?: boolean }) {
  const tags = tagsOf(node);
  const spoken = talks && node.talks > 0;
  if (!tags.length && !spoken) return null;
  return (
    <div className="tags">
      {spoken && <span className="talks" title={`ここで${node.talks}回話しました`} aria-label={`会話${node.talks}回`}>{node.talks}</span>}
      {tags.map(([name, text]) => <span key={text} className={`tag ${name}`}>{text}</span>)}
    </div>
  );
});

/** 地図では見出しだけを見せる。要旨と本文は、押したときにパネルで読む */
export const Face = memo(function Face({ node }: { node: GraphNode }) {
  return (
    <>
      <div className="inner"><h2>{node.label || node.title}</h2></div>
      <Tags node={node} talks />
    </>
  );
});
