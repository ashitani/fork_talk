import { useRef, useState, type ReactNode } from "react";
import type { Command } from "../commands.ts";
import type { Gap, Graph, GraphNode, MapInfo, NodeKind } from "../types.ts";
import { KIND, Star, Tags } from "./Card.tsx";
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

interface Props {
  graph: Graph; maps: MapInfo[]; selected: number | null; open: boolean; busy: string[];
  onClose: () => void; onSelect: (id: number) => void;
  run: (c: Command) => Promise<boolean>; ask: (a: Ask) => void; link: () => void;
  develop: (nodeId: number) => void; summarize: (nodeId: number, title: boolean) => void; approveGap: (g: Gap, develop: boolean) => void;
  onChat: () => void; onLeave: (nodeId: number) => void; restoreGist: (nodeId: number) => void;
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
      <button className="close" aria-label="パネルを閉じる" onClick={p.onClose}>×</button>
      {node ? <NodePane key={node.id} {...p} node={node} /> : gap ? <GapPane {...p} gap={gap} /> : <EmptyPane {...p} />}
    </aside>
  );
}

function EmptyPane({ graph, onSelect, ask }: Props) {
  return (
    <div className="scroll">
      <p className="hint">ノードを選ぶと、ここで内容を読み、その話題についてAIと話せます。地図全体の話や整理は、一番上のノードでどうぞ。</p>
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

function NodePane({ graph, maps, node, run, ask, link, develop, summarize, busy, onChat, onLeave, restoreGist }: Props & { node: GraphNode }) {
  const [editing, setEditing] = useState(false);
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
  const material = node.talks > 0 || graph.edges.some((e) => e.fromId === node.id && e.kind === "branch");
  return (
    <Chat nodeId={node.id} onDone={onChat} onLeave={() => onLeave(node.id)} pinned={(
        <div className="about">
          <div className="line">
            <div className="name"><h2>{node.title}</h2><Tags node={node} />
              <span className="interest" role="group" aria-label="注目度">
                {([[1, "注目", "関心のあるノード。AIの提案は、この方向を伸ばします"], [-1, "薄く", "関心の薄いノード。AIは、似た案を出さなくなります"]] as const).map(([v, name, note]) => (
                  <button key={v} aria-pressed={node.interest === v} title={node.interest === v ? "押すと、ふつうに戻ります" : note}
                    onClick={() => void run({ type: "setInterest", id: node.id, interest: node.interest === v ? 0 : v })}>{v === 1 && <Star />}{name}</button>
                ))}
              </span>
            </div>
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
            {node.renewed && <button className="restore" title="会話に合わせて自動で書き直した要旨です。戻すと、以後は自動で変えません" onClick={() => restoreGist(node.id)}>前の要旨に戻す</button>}
          </p>
        </div>
      )} />
  );
}
