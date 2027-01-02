import { memo } from "react";
import { clock } from "../hours.ts";
import { progressText, STATUS, type GraphNode } from "../types.ts";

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

/** 注目の印。見出しの頭に置く */
export const Star = () => <svg className="star" viewBox="0 0 24 24" role="img" aria-label="注目"><path d="M12 2.6l2.9 6 6.5.9-4.7 4.6 1.1 6.5L12 17.5l-5.8 3.1 1.1-6.5L2.6 9.5l6.5-.9Z" /></svg>;

/** 作業の状態。確認待ちを一番目立たせる。会話マップの普通のノードには出さない */
export function State({ node }: { node: GraphNode }) {
  const { work, progress, running, link } = node;
  if (link) {
    const name = link.mapId === null ? "リンク切れ" : progress ? progressText(progress) : `${link.nodeCount}ノード`;
    return <span className={`state ${link.mapId === null ? "stopped" : running ? "running" : progress?.review ? "review" : "door"}`}>{running && <i className="spin" />}↗ {name}</span>;
  }
  // 状態の名前より、いま動いていることを先に見せる
  if (running === "ask") return <span className="state review">許可待ち</span>;
  if (running) return <span className="state running"><i className="spin" />{progress ? progressText(progress) : work?.status === "doing" ? "作業中" : "返答中"}</span>;
  if (node.resumeAt) return <span className="state reserved">{new Date(node.resumeAt) > new Date() ? `${clock(node.resumeAt)}に${work?.status === "stopped" ? "再開" : "開始"}` : "まもなく始めます"}</span>;
  if (work) return <span className={`state ${work.status}`}>{STATUS[work.status]}{work.status === "stopped" && work.reason ? `：${work.reason}` : ""}</span>;
  if (progress) return <span className={`state ${progress.review && progress.mapId !== node.mapId ? "review" : "door"}`}>{progressText(progress)}</span>;
  return null;
}

/** 地図のカード。会話の量は見出しの最後の行の右端に置き、それだけのために行を増やさない */
export const Face = memo(function Face({ node }: { node: GraphNode }) {
  return (
    <>
      <h2><State node={node} />{node.interest === 1 && <Star />}{node.title}</h2>
      {node.talks > 0 && <span className="talks" title={`ここで${node.talks}回話しました`} aria-label={`会話${node.talks}回`}>{node.talks}</span>}
    </>
  );
});
