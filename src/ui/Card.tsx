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

/** パネルに出す。地図では見出しと会話の量だけにして、タグは出さない */
export const Tags = memo(function Tags({ node }: { node: GraphNode }) {
  const tags = tagsOf(node);
  if (!tags.length) return null;
  return <div className="tags">{tags.map(([name, text]) => <span key={text} className={`tag ${name}`}>{text}</span>)}</div>;
});

/** 地図のカード。会話の量は見出しの最後の行の右端に置き、それだけのために行を増やさない */
export const Face = memo(function Face({ node }: { node: GraphNode }) {
  return (
    <>
      <h2>{node.title}</h2>
      {node.talks > 0 && <span className="talks" title={`ここで${node.talks}回話しました`} aria-label={`会話${node.talks}回`}>{node.talks}</span>}
    </>
  );
});
