import { useRef, useState, type ReactNode } from "react";
import type { Command } from "../commands.ts";
import type { Gap, Graph, GraphNode, MapInfo, NodeKind } from "../types.ts";
import { KIND, Tags } from "./Card.tsx";
import { Chat } from "./Chat.tsx";
import { Menu } from "./Menu.tsx";
import { useDragSize } from "./useDragSize.ts";

export type Ask =
  | { type: "add"; parentId: number | null; relation: "flow" | "branch" }
  | { type: "branch"; node: GraphNode }
  | { type: "deleteNode"; node: GraphNode }
  | { type: "split"; node: GraphNode }
  | { type: "rules"; text: string }
  | { type: "createMap" } | { type: "renameMap" } | { type: "deleteMap" };
export type Tab = "node" | "map";

interface Props {
  graph: Graph; maps: MapInfo[]; selected: number | null; tab: Tab; open: boolean; busy: string[];
  onTab: (t: Tab) => void; onClose: () => void; onSelect: (id: number) => void;
  run: (c: Command) => Promise<boolean>; ask: (a: Ask) => void; link: () => void;
  develop: (nodeId: number) => void; summarize: (nodeId: number, title: boolean) => void; approveGap: (g: Gap, develop: boolean) => void;
  onChat: () => void;
}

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
            chips={["広げて", "隙間を埋めて", "この地図の要点は？", "今の指摘をルールに足して"]} />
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
          <ul className="list">{graph.gaps.map((g) => <li key={g.id}><button onClick={() => onSelect(-g.id)}>{g.title}</button></li>)}</ul>
        </>
      )}
    </div>
  );
}

function GapPane({ graph, gap, run, approveGap, busy }: Props & { gap: Gap }) {
  const byId = (id: number) => graph.nodes.find((n) => n.id === id)!.title;
  return (
    <div className="scroll">
      <p className="hint">「{byId(gap.fromId)}」と「{byId(gap.toId)}」の間を埋める候補です。</p>
      <h2>{gap.title}</h2>
      {gap.gist && <p className="gist">{gap.gist}</p>}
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

function NodePane({ graph, maps, node, run, ask, link, develop, summarize, busy, onChat }: Props & { node: GraphNode }) {
  const [editing, setEditing] = useState(false);
  const chapter = graph.chapters.some((c) => c.headId === node.id);
  /** ここから消せる線。続き・分岐の線は、下のノードの側にだけ出す */
  const lines = graph.edges.filter((e) => e.toId === node.id || (e.kind === "merge" && e.fromId === node.id));
  const others = maps.filter((m) => m.id !== graph.map.id);
  const titleOf = (id: number) => graph.nodes.find((n) => n.id === id)!.title;

  if (editing) {
    return (
      <form className="edit scroll" onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const text = (k: string) => String(f.get(k) ?? "").trim();
        if (await run({ type: "updateNode", id: node.id, title: text("title"), gist: text("gist"), kind: text("kind") as NodeKind })) setEditing(false);
      }}>
        <label>見出し<textarea name="title" rows={2} required maxLength={200} defaultValue={node.title} autoFocus /></label>
        <label>要旨<textarea name="gist" rows={6} maxLength={20000} defaultValue={node.gist} /></label>
        <KindSelect value={node.kind} />
        <div className="actions">
          <button type="button" onClick={() => setEditing(false)}>やめる</button>
          <button className="primary">保存</button>
        </div>
      </form>
    );
  }
  const icon = (paths: ReactNode) => <svg className="icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">{paths}</svg>;
  const waiting = busy.length > 0;
  /** 要旨にまとめる中身があるか。真っすぐ続くノードは次の話なので数えない */
  const material = node.talks > 0 || chapter || graph.edges.some((e) => e.fromId === node.id && e.kind === "branch");
  return (
    <Chat target={{ nodeId: node.id }} onDone={onChat} placeholder="このノードについて話す" chips={["広げて"]}
      empty="このノードの話題について、AIと会話できます。「今の話を2つの枝にして」のように、地図の変更も頼めます。"
      onProposal={(p, accept) => run({ type: accept ? "approveSplit" : "dismissSplit", id: p.id })}
      pinned={(
        <div className="about">
          <div className="line">
            <div className="name"><h2>{node.title}</h2><Tags node={node} /></div>
            <button className="edit-button" aria-label="編集" title="見出しと要旨を編集" onClick={() => setEditing(true)}>
              {icon(<path d="M12.5 20H21M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />)}
            </button>
            <Menu name="その他の操作" icon={icon(<><path d="M10.3 5.3L10.5 2.5L13.5 2.5L13.7 5.3L15.5 6.1L17.6 4.2L19.8 6.4L17.9 8.5L18.7 10.3L21.5 10.5L21.5 13.5L18.7 13.7L17.9 15.5L19.8 17.6L17.6 19.8L15.5 17.9L13.7 18.7L13.5 21.5L10.5 21.5L10.3 18.7L8.5 17.9L6.4 19.8L4.2 17.6L6.1 15.5L5.3 13.7L2.5 13.5L2.5 10.5L5.3 10.3L6.1 8.5L4.2 6.4L6.4 4.2L8.5 6.1Z" /><circle cx="12" cy="12" r="3" /></>)}>
              <button disabled={waiting} onClick={() => ask({ type: "branch", node })}>AIで続きを作る</button>
              {node.origin === "bridge" && <button disabled={waiting} onClick={() => develop(node.id)}>この隙間を掘り下げる</button>}
              <button disabled={waiting || !material} onClick={() => summarize(node.id, true)}>見出しと要旨を作り直す</button>
              <hr />
              <button onClick={() => ask({ type: "add", parentId: node.id, relation: "flow" })}>続きを追加</button>
              <button onClick={() => ask({ type: "add", parentId: node.id, relation: "branch" })}>分岐を追加</button>
              <button onClick={link}>合流先を選ぶ</button>
              {lines.map((e) => (
                <button key={e.id} onClick={() => void run({ type: "deleteEdge", id: e.id })}>
                  {e.fromId === node.id ? `「${titleOf(e.toId)}」への合流の線を消す` : `「${titleOf(e.fromId)}」からの${e.kind === "merge" ? "合流の" : ""}線を消す`}
                </button>
              ))}
              <hr />
              <button onClick={() => void run({ type: "setChapter", nodeId: node.id, on: !chapter })}>{chapter ? "章の始まりを解除" : "ここから章にする"}</button>
              <button onClick={() => ask({ type: "split", node })}>ここから新しいマップへ</button>
              {others.length > 0 && (
                <select aria-label="ここから別のマップへ移す" value="" onChange={(e) => void run({ type: "moveSubtree", nodeId: node.id, mapId: Number(e.target.value) })}>
                  <option value="" disabled>別のマップへ移す…</option>
                  {others.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
                </select>
              )}
              <hr />
              <button className="danger-text" onClick={() => ask({ type: "deleteNode", node })}>このノードを削除</button>
            </Menu>
          </div>
          <p className={`gist ${node.gist ? "" : "none"}`}>
            {node.gist || "要旨はまだありません"}
            <button className="refresh" aria-label="要旨を更新" disabled={waiting || !material} onClick={() => summarize(node.id, false)}
              title={material ? "会話と、ここから分かれたノードの内容をまとめ直します" : "ここで会話するか、分岐を作ると、まとめられます"}>
              {icon(<path d="M20 5v5h-5M4 19v-5h5M19 10a7.5 7.5 0 0 0-13.5-2.5M5 14a7.5 7.5 0 0 0 13.5 2.5" />)}
            </button>
          </p>
        </div>
      )} />
  );
}
