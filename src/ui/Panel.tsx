import { useRef, useState } from "react";
import type { Command } from "../commands.ts";
import type { Gap, Graph, GraphNode, MapInfo, NodeKind } from "../types.ts";
import { KIND, Tags } from "./Card.tsx";
import { Chat } from "./Chat.tsx";
import { useDragSize } from "./useDragSize.ts";

export type Ask =
  | { type: "add"; parentId: number | null; relation: "flow" | "branch" }
  | { type: "branch"; node: GraphNode }
  | { type: "deleteNode"; node: GraphNode }
  | { type: "split"; node: GraphNode }
  | { type: "createMap" } | { type: "renameMap" } | { type: "deleteMap" };
export type Tab = "node" | "map";

interface Props {
  graph: Graph; maps: MapInfo[]; selected: number | null; tab: Tab; open: boolean; busy: string[];
  onTab: (t: Tab) => void; onClose: () => void; onSelect: (id: number) => void;
  run: (c: Command) => Promise<boolean>; ask: (a: Ask) => void; link: () => void;
  develop: (nodeId: number) => void; relabel: (nodeId: number) => void; approveGap: (g: Gap, develop: boolean) => void;
  onChat: () => void;
}

export const nameOf = (n: { label: string; title: string }) => n.label || n.title;

export function KindSelect({ value }: { value: NodeKind }) {
  return (
    <label>種類
      <select name="kind" defaultValue={value}>
        {Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
    </label>
  );
}

export function Panel(p: Props) {
  const node = p.graph.nodes.find((n) => n.id === p.selected);
  const gap = p.graph.gaps.find((g) => -g.id === p.selected);
  const aside = useRef<HTMLElement>(null);
  const { handle } = useDragSize(aside, "x", "--panel", "fork-talk.panel");
  return (
    <aside ref={aside} className={`panel ${p.open ? "open" : ""}`} aria-label="詳細とチャット">
      <div className="side-grip" aria-label="パネルの幅" title="左右に動かすと幅が変わります。ダブルクリックで元に戻ります" {...handle} />
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={p.tab === "node"} onClick={() => p.onTab("node")}>ノード</button>
        <button role="tab" aria-selected={p.tab === "map"} onClick={() => p.onTab("map")}>全体チャット</button>
        <button className="close" aria-label="パネルを閉じる" onClick={p.onClose}>×</button>
      </div>
      <div className="pane" role="tabpanel">
        {p.tab === "map" ? (
          <Chat key={p.graph.map.id} target={{ mapId: p.graph.map.id }} onDone={p.onChat} placeholder="例：費用の話を1つの章にまとめて"
            empty="地図全体について相談したり、整理を頼んだりできます。実行した変更は「元に戻す」で取り消せます。"
            chips={["隙間を埋めて", "この地図の要点は？"]} />
        ) : node ? <NodePane key={node.id} {...p} node={node} />
          : gap ? <GapPane {...p} gap={gap} />
            : <EmptyPane {...p} />}
      </div>
    </aside>
  );
}

function EmptyPane({ graph, onSelect, ask }: Props) {
  return (
    <div className="scroll">
      <p className="hint">ノードを選ぶと、ここで内容を読み、その話題についてAIと話せます。</p>
      <button onClick={() => ask({ type: "add", parentId: null, relation: "branch" })}>独立したノードを追加</button>
      {graph.gaps.length > 0 && (
        <>
          <h3>補完の候補</h3>
          <ul className="list">{graph.gaps.map((g) => <li key={g.id}><button onClick={() => onSelect(-g.id)}>{nameOf(g)}</button></li>)}</ul>
        </>
      )}
    </div>
  );
}

function GapPane({ graph, gap, run, approveGap, busy }: Props & { gap: Gap }) {
  const byId = (id: number) => nameOf(graph.nodes.find((n) => n.id === id)!);
  return (
    <div className="scroll">
      <p className="hint">「{byId(gap.fromId)}」と「{byId(gap.toId)}」の間を埋める候補です。</p>
      <h2>{gap.title}</h2>
      {gap.gist && <p className="gist">{gap.gist}</p>}
      <p className="body">{gap.body}</p>
      <h3>飛んでいるところ</h3>
      <p className="body">{gap.reason}</p>
      <div className="row">
        <button className="primary" onClick={() => approveGap(gap, false)}>承認する</button>
        <button disabled={busy.length > 0} onClick={() => approveGap(gap, true)}>承認して掘り下げる</button>
        <button onClick={() => void run({ type: "dismissGap", id: gap.id })}>却下する</button>
      </div>
    </div>
  );
}

function NodePane({ graph, maps, node, run, ask, link, develop, relabel, busy, onChat }: Props & { node: GraphNode }) {
  const [editing, setEditing] = useState(false);
  const chapter = graph.chapters.find((c) => c.headId === node.id);
  const merges = graph.edges.filter((e) => e.kind === "merge" && (e.fromId === node.id || e.toId === node.id));
  const others = maps.filter((m) => m.id !== graph.map.id);
  const byId = (id: number) => nameOf(graph.nodes.find((n) => n.id === id)!);

  if (editing) {
    return (
      <form className="edit scroll" onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const text = (k: string) => String(f.get(k) ?? "").trim();
        const next = { title: text("title"), label: text("label"), gist: text("gist"), body: text("body") };
        // 内容を変えて見出しと要旨に触れていなければ、空にして作り直してもらう
        if ((next.title !== node.title || next.body !== node.body.trim()) && next.label === node.label && next.gist === node.gist) next.label = next.gist = "";
        if (await run({ type: "updateNode", id: node.id, ...next, kind: text("kind") as NodeKind })) setEditing(false);
      }}>
        <label>見出し<textarea name="title" rows={2} required maxLength={200} defaultValue={node.title} autoFocus /></label>
        <label>本文<textarea name="body" rows={8} defaultValue={node.body} /></label>
        <KindSelect value={node.kind} />
        <label>短い見出し <small>地図に出ます。空ならAIが付けます</small><input name="label" maxLength={100} defaultValue={node.label} /></label>
        <label>要旨 <small>ノードを押すと見えます。空ならAIが付けます</small><textarea name="gist" rows={3} maxLength={500} defaultValue={node.gist} /></label>
        <div className="actions">
          <button type="button" onClick={() => setEditing(false)}>やめる</button>
          <button className="primary">保存</button>
        </div>
      </form>
    );
  }
  return (
    <Chat target={{ nodeId: node.id }} onDone={onChat} placeholder="このノードについて話す"
      empty="このノードの話題について、AIと会話できます。「今の話を2つの枝にして」のように、地図の変更も頼めます。"
      onProposal={(p, accept) => run({ type: accept ? "approveSplit" : "dismissSplit", id: p.id })}>
      <h2>{node.title}</h2>
      <Tags node={node} group={undefined} />
      {node.gist && <p className="gist">{node.gist}</p>}
      {node.body && <p className="body">{node.body}</p>}
      <div className="row">
        <button onClick={() => setEditing(true)}>内容を編集</button>
        <button disabled={busy.length > 0} onClick={() => ask({ type: "branch", node })}>AIで続きを作る</button>
        {node.origin === "bridge" && <button disabled={busy.length > 0} onClick={() => develop(node.id)}>この隙間を掘り下げる</button>}
      </div>
      <details className="more">
        <summary>つなぐ・まとめる・削除</summary>
        <div className="row">
          <button onClick={() => ask({ type: "add", parentId: node.id, relation: "flow" })}>続きを追加</button>
          <button onClick={() => ask({ type: "add", parentId: node.id, relation: "branch" })}>分岐を追加</button>
          <button onClick={link}>合流先を選ぶ</button>
          <button onClick={() => void run({ type: "setChapter", nodeId: node.id, on: !chapter })}>{chapter ? `章 ${chapter.badge} を解除` : "ここから章にする"}</button>
          <button disabled={busy.length > 0} onClick={() => relabel(node.id)}>見出しと要旨を作り直す</button>
          <button onClick={() => ask({ type: "split", node })}>ここから新しいマップへ</button>
          {others.length > 0 && (
            <select aria-label="ここから別のマップへ移す" value="" onChange={(e) => void run({ type: "moveSubtree", nodeId: node.id, mapId: Number(e.target.value) })}>
              <option value="" disabled>別のマップへ移す…</option>
              {others.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
            </select>
          )}
          <button className="danger-text" onClick={() => ask({ type: "deleteNode", node })}>このノードを削除</button>
        </div>
      </details>
      {merges.length > 0 && (
        <ul className="list">
          {merges.map((e) => (
            <li key={e.id}>
              <span>{e.fromId === node.id ? `→ ${byId(e.toId)} へ合流` : `← ${byId(e.fromId)} から合流`}</span>
              <button onClick={() => void run({ type: "deleteMerge", id: e.id })}>解除</button>
            </li>
          ))}
        </ul>
      )}
    </Chat>
  );
}
