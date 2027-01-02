import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Command } from "../commands.ts";
import { progressText, type Gap, type Graph, type GraphNode, type Link, type MapInfo, type NodeKind } from "../types.ts";
import { canJoin, groupProgress } from "../layout/groups.ts";
import { buildStructure } from "../layout/structure.ts";
import { KIND, Star, Tags } from "./Card.tsx";
import { Chat } from "./Chat.tsx";
import { Menu } from "./Menu.tsx";
import type { Snapshot } from "../commands.ts";
import { WorkPane } from "./Work.tsx";
import { useDragSize } from "./useDragSize.ts";

export type Ask =
  | { type: "add"; parentId: number | null; relation: "flow" | "branch" }
  | { type: "branch"; node: GraphNode }
  | { type: "deleteNode"; node: GraphNode }
  | { type: "split"; node: GraphNode }
  | { type: "rules"; text: string }
  | { type: "project"; node: GraphNode | null; wish: string; /** 前の画面で決めた置き場 */ root?: string } | { type: "thing"; node: GraphNode }
  | { type: "createMap" } | { type: "renameMap"; map: MapInfo } | { type: "deleteMap"; map: MapInfo };

interface Props {
  graph: Graph; maps: MapInfo[]; selected: number | null; open: boolean; busy: string[];
  onClose: () => void; onSelect: (id: number) => void;
  run: (c: Command) => Promise<boolean>; ask: (a: Ask) => void;
  apply: (request: Promise<Snapshot>) => Promise<boolean>; onError: (m: string) => void;
  /** 別のマップのノードへ移る。nodeId が 0 なら、そのマップの一番上 */
  go: (mapId: number, nodeId: number) => void;
  /** クリップボードに写す。what は知らせに出す呼び名 */
  copy: (text: string, what: string) => void;
  develop: (nodeId: number) => void; summarize: (nodeId: number, title: boolean) => void; approveGap: (g: Gap, develop: boolean) => void;
  /** 注目したノードの見比べを誘っているノード */
  /** 作業マップで、下に足す・合流の相手を選び始める */
  onAdd: (id: number) => void; onMerge: (id: number) => void;
  /** グループを直す。null なら、渡した作業から新しく作る */
  onGroup: (group: number | null, nodeIds?: number[]) => void;
  comparing: number | null; onCompared: () => void;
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
      {node?.gate ? <GroupPane key={node.id} {...p} node={node} /> : node?.link ? <LinkPane key={node.id} {...p} node={node} link={node.link} /> : node ? <NodePane key={node.id} {...p} node={node} /> : gap ? <GapPane {...p} gap={gap} /> : <EmptyPane {...p} />}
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

/** グループを1つのノードとして扱う欄。node は始まりか終わりの丸 */
function GroupPane({ graph, node, run, onAdd, onMerge, onGroup, onSelect }: Props & { node: GraphNode }) {
  const inside = graph.nodes.filter((n) => n.groupId === node.groupId);
  const gate = (kind: "head" | "tail") => inside.find((n) => n.gate === kind)!.id;
  const [head, tail] = [gate("head"), gate("tail")];
  const works = inside.filter((n) => !n.gate);
  const at = (id: number) => graph.nodes.find((n) => n.id === id)!;
  const before = graph.edges.filter((e) => e.toId === head);
  const after = graph.edges.filter((e) => e.fromId === tail);
  const s = buildStructure(graph.nodes, graph.edges, true);
  const list = (edges: typeof before, end: (e: (typeof before)[number]) => number) => (
    <ul className="list">{edges.map((e) => (
      <li key={e.id}><button className="link" onClick={() => onSelect(end(e))}>{at(end(e)).title}</button>
        <button title={`「${at(end(e)).title}」との線を消します`} onClick={() => void run({ type: "deleteEdge", id: e.id })}>線を消す</button></li>
    ))}</ul>
  );
  return (
    <div className="scroll" role="region" aria-label="グループの操作">
      <h2>{node.title}</h2>
      <p className="hint">{works.length ? progressText(groupProgress(inside)) : "まだ空のグループです。「中に足す」で作業を入れます。"}</p>
      <div className="row">
        <button onClick={() => onAdd(head)}>＋中に足す</button>
        <button onClick={() => onAdd(tail)}>＋次を足す</button>
        <button disabled={!graph.nodes.some((n) => canJoin(s, tail, n.id))} title="グループの終わりから、いまある作業やグループへつなぎます" onClick={() => onMerge(tail)}>合流させる</button>
      </div>
      <div className="row">
        <button onClick={() => onGroup(node.groupId)}>名前と作業を直す</button>
        <button title="枠と丸だけを外します。作業は消えません" onClick={() => void run({ type: "dropGroup", id: node.groupId! })}>グループを解除</button>
      </div>
      {before.length > 0 && <><h3>この前</h3>{list(before, (e) => e.fromId)}</>}
      {after.length > 0 && <><h3>この次</h3>{list(after, (e) => e.toId)}</>}
    </div>
  );
}

/** ほかのマップへのリンクの欄。話すのも進めるのもリンクの先なので、会話欄はない */
function LinkPane({ graph, node, link, run, go, ask, onAdd, onMerge, onGroup, onSelect }: Props & { node: GraphNode; link: Link }) {
  const [editing, setEditing] = useState(false);
  if (editing) return <EditNode node={node} run={run} close={() => setEditing(false)} />;
  const working = graph.project !== null;
  const s = working ? buildStructure(graph.nodes, graph.edges, true) : null;
  const group = graph.groups.find((g) => g.id === node.groupId);
  const head = graph.nodes.find((n) => n.groupId === node.groupId && n.gate === "head")?.id;
  const into = graph.edges.filter((e) => e.toId === node.id && !(head !== undefined && e.fromId === head));
  return (
    <div className="scroll" role="region" aria-label="リンクの操作">
      <h2>{node.title}</h2>
      <p className="hint">{link.mapId === null ? "リンクの先のマップは削除されました。" : `マップ「${link.title}」へのリンクです（${node.progress ? progressText(node.progress) : `${link.nodeCount}ノード`}）。続きは、そのマップで追えます。`}</p>
      {link.mapId !== null && <div className="row"><button className="primary" onClick={() => go(link.mapId!, 0)}>マップを開く</button></div>}
      {node.gist && <p className="gist">{node.gist}</p>}
      <div className="row">
        {working
          ? <button onClick={() => onAdd(node.id)}>{graph.edges.some((e) => e.fromId === node.id && e.kind !== "merge") ? "＋枝を分ける" : "＋次の作業"}</button>
          : <><button onClick={() => ask({ type: "add", parentId: node.id, relation: "flow" })}>続きを追加</button><button onClick={() => ask({ type: "add", parentId: node.id, relation: "branch" })}>分岐を追加</button></>}
        {s && <button disabled={!graph.nodes.some((n) => canJoin(s, node.id, n.id))} title="並行して進めている、いまある作業へつなぎます" onClick={() => onMerge(node.id)}>合流させる</button>}
        {working && (group && head !== undefined ? <button onClick={() => onSelect(head)}>グループ：{group.title}</button> : <button onClick={() => onGroup(null, [node.id])}>グループにする</button>)}
      </div>
      <div className="row">
        <button onClick={() => setEditing(true)}>見出しとメモを直す</button>
        <button className="danger-text" onClick={() => ask({ type: "deleteNode", node })}>このリンクを削除</button>
      </div>
      {into.length > 0 && <><h3>この前</h3><ul className="list">{into.map((e) => {
        const title = graph.nodes.find((n) => n.id === e.fromId)!.title;
        return <li key={e.id}><button className="link" onClick={() => onSelect(e.fromId)}>{title}</button>
          <button title={`「${title}」との線を消します`} onClick={() => void run({ type: "deleteEdge", id: e.id })}>線を消す</button></li>;
      })}</ul></>}
    </div>
  );
}

/** ノードの番号。押すとコピーでき、チャットに貼ればどのノードのことか伝わる */
const NodeNumber = ({ id, copy }: { id: number; copy: Props["copy"] }) =>
  <button className="node-number" aria-label={`番号 #${id} をコピー`} title="番号をコピーします。チャットに貼ると、どのノードのことか伝わります" onClick={() => copy(`#${id}`, "番号")}>#{id}</button>;

/** 見出しと要旨の編集 */
function EditNode({ node, run, close }: { node: GraphNode; run: Props["run"]; close: () => void }) {
  return (
    <form className="edit scroll" onSubmit={async (e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      const text = (k: string) => String(f.get(k) ?? "").trim();
      if (await run({ type: "updateNode", id: node.id, title: text("title"), gist: text("gist"), kind: text("kind") as NodeKind })) close();
    }}>
      <label>見出し<textarea name="title" rows={2} required maxLength={200} defaultValue={node.title} autoFocus /></label>
      <label>{node.link ? "メモ" : "要旨"}<textarea name="gist" rows={6} maxLength={20000} defaultValue={node.gist} /></label>
      {node.link ? <input type="hidden" name="kind" value={node.kind} /> : <KindSelect value={node.kind} />}
      <div className="actions">
        <button type="button" onClick={() => close()}>やめる</button>
        <button className="primary">保存</button>
      </div>
    </form>
  );
}

/** 要旨。会話に場所を譲るため、話し始めたら2行に畳む。押すと続きが開く */
function Gist({ node, children }: { node: GraphNode; children: ReactNode }) {
  const [choice, setChoice] = useState<boolean | null>(null);
  const [long, setLong] = useState(false);
  const text = useRef<HTMLParagraphElement>(null);
  const open = choice ?? node.talks === 0;
  useLayoutEffect(() => {
    const el = text.current!;
    // 開いているときも、畳めば隠れる長さかどうかを行の高さから測る
    const measure = () => setLong(el.scrollHeight > parseFloat(getComputedStyle(el).lineHeight) * 2 + 4);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [node.gist]);
  return (
    <div className="gist-row">
      <p ref={text} className={`gist ${node.gist ? "" : "none"} ${open ? "" : "folded"}`} onClick={() => { if (long && !open) setChoice(true); }}>{node.gist || "要旨はまだありません"}</p>
      <div className="gist-tools">
        {children}
        {long && (
          <button className="refresh" aria-label={open ? "要旨を畳む" : "要旨をすべて読む"} title={open ? "要旨を畳む" : "要旨をすべて読む"} aria-expanded={open} onClick={() => setChoice(!open)}>
            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d={open ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6"} /></svg>
          </button>
        )}
      </div>
    </div>
  );
}

function NodePane({ graph, maps, node, run, ask, develop, summarize, busy, onChat, onLeave, restoreGist, comparing, onCompared, onAdd, onMerge, onGroup, onSelect, apply, go, copy, onError }: Props & { node: GraphNode }) {
  const [editing, setEditing] = useState(false);
  /** 親からの線。消すと独立したノードになる */
  const line = graph.edges.find((e) => e.toId === node.id && e.kind !== "merge" && !graph.nodes.some((n) => n.id === e.fromId && n.gate === "head"));
  const joins = graph.edges.filter((e) => e.toId === node.id && e.kind === "merge");
  const working = graph.project !== null;
  const others = working ? [] : maps.filter((m) => m.id !== graph.map.id && !m.progress);
  const shape = working ? buildStructure(graph.nodes, graph.edges, true) : null;
  const group = graph.groups.find((g) => g.id === node.groupId);
  const head = graph.nodes.find((n) => group && n.groupId === group.id && n.gate === "head");
  const titleOf = (id: number) => graph.nodes.find((n) => n.id === id)!.title;

  const stars = comparing === node.id ? graph.nodes.filter((n) => n.interest === 1).map((n) => n.title) : [];

  if (editing) return <EditNode node={node} run={run} close={() => setEditing(false)} />;
  const icon = (paths: ReactNode) => <svg className="icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">{paths}</svg>;
  const waiting = busy.length > 0;
  /** 要旨にまとめる中身があるか。真っすぐ続くノードは次の話なので数えない */
  const material = node.talks > 0 || graph.edges.some((e) => e.fromId === node.id && e.kind === "branch");
  return (
    <Chat nodeId={node.id} working={working} turn={`${node.talks}:${node.running !== false}:${node.resumeAt ?? ""}`} stars={stars} onSay={onCompared} onDone={onChat} onLeave={() => onLeave(node.id)} pinned={(
        <div className="about">
          <div className="line">
            <div className="name"><h2>{node.title}</h2><NodeNumber id={node.id} copy={copy} /><Tags node={node} />
              <span className="interest" role="group" aria-label="注目度">
                {([[1, "注目", "関心のあるノード。AIの提案は、この方向を伸ばします"], [-1, "微妙", "関心の薄いノード。AIは、似た案を出さなくなります"]] as const).map(([v, name, note]) => (
                  <button key={v} aria-pressed={node.interest === v} title={node.interest === v ? "押すと、ふつうに戻ります" : note}
                    onClick={() => void run({ type: "setInterest", id: node.id, interest: node.interest === v ? 0 : v })}>{v === 1 && <Star />}{name}</button>
                ))}
              </span>
            </div>
            <button className="edit-button" aria-label="編集" title="見出しと要旨を編集" onClick={() => setEditing(true)}>
              {icon(<path d="M12.5 20H21M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />)}
            </button>
            <Menu name="その他の操作" icon={icon(<><path d="M10.3 5.3L10.5 2.5L13.5 2.5L13.7 5.3L15.5 6.1L17.6 4.2L19.8 6.4L17.9 8.5L18.7 10.3L21.5 10.5L21.5 13.5L18.7 13.7L17.9 15.5L19.8 17.6L17.6 19.8L15.5 17.9L13.7 18.7L13.5 21.5L10.5 21.5L10.3 18.7L8.5 17.9L6.4 19.8L4.2 17.6L6.1 15.5L5.3 13.7L2.5 13.5L2.5 10.5L5.3 10.3L6.1 8.5L4.2 6.4L6.4 4.2L8.5 6.1Z" /><circle cx="12" cy="12" r="3" /></>)}>
              <button title="このノードを直接開けるURLをコピーします" onClick={() => copy(`${location.origin}/#node=${node.id}`, "直リンク")}>直リンクをコピー</button>
              <hr />
              {shape && <button disabled={!graph.nodes.some((n) => canJoin(shape, node.id, n.id))} title="並行して進めている、いまある作業へつなぎます" onClick={() => onMerge(node.id)}>合流させる</button>}
              {node.work && (head
                ? <button title="グループを選びます。名前や入れる作業は、そこで直せます" onClick={() => onSelect(head.id)}>グループ：{group!.title}</button>
                : <button title="「試作」などのフェーズのように、いくつかの作業を枠で囲みます。畳むと1枚のカードになります" onClick={() => onGroup(null, [node.id])}>グループにする</button>)}
              {working
                ? <button onClick={() => ask({ type: "thing", node })}>成果物を足す</button>
                : <button disabled={node.progress !== null} title={node.progress ? "もう作業マップがあります" : "作ると決めたものを、作業に分けて進めます"} onClick={() => ask({ type: "project", node, wish: "" })}>作業マップを作る</button>}
              <hr />
              <button disabled={waiting} onClick={() => ask({ type: "branch", node })}>AIで続きを作る</button>
              {node.origin === "bridge" && <button disabled={waiting} onClick={() => develop(node.id)}>この隙間を掘り下げる</button>}
              <button disabled={waiting || !material} onClick={() => summarize(node.id, true)}>見出しと要旨を作り直す</button>
              <hr />
              {!working && <button onClick={() => ask({ type: "add", parentId: node.id, relation: "flow" })}>続きを追加</button>}
              {!working && <button onClick={() => ask({ type: "add", parentId: node.id, relation: "branch" })}>分岐を追加</button>}
              {joins.map((e) => <button key={e.id} onClick={() => void run({ type: "deleteEdge", id: e.id })}>「{titleOf(e.fromId)}」からの合流をやめる</button>)}
              {line && <button onClick={() => void run({ type: "deleteEdge", id: line.id })}>「{titleOf(line.fromId)}」からの線を消す</button>}
              <hr />
              {!working && <button onClick={() => ask({ type: "split", node })}>ここから新しいマップへ</button>}
              {others.length > 0 && (
                <select aria-label="ここから別のマップへ移す" value="" onChange={(e) => void run({ type: "moveSubtree", nodeId: node.id, mapId: Number(e.target.value) })}>
                  <option value="" disabled>別のマップへ移す…</option>
                  {others.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
                </select>
              )}
              {!working && <hr />}
              <button className="danger-text" onClick={() => ask({ type: "deleteNode", node })}>このノードを削除</button>
            </Menu>
          </div>
          <Gist node={node}>
            <button className="refresh" aria-label="要旨を更新" disabled={waiting || !material} onClick={() => summarize(node.id, false)}
              title={material ? "会話と、ここから分かれたノードの内容をまとめ直します" : "ここで会話するか、分岐を作ると、まとめられます"}>
              {icon(<path d="M20 5v5h-5M4 19v-5h5M19 10a7.5 7.5 0 0 0-13.5-2.5M5 14a7.5 7.5 0 0 0 13.5 2.5" />)}
            </button>
          </Gist>
          {node.renewed && <button className="restore" title="会話に合わせて自動で書き直した要旨です。戻すと、以後は自動で変えません" onClick={() => restoreGist(node.id)}>前の要旨に戻す</button>}
          {graph.linkedFrom.length > 0 && !graph.edges.some((e) => e.toId === node.id) && (
            <p className="note">ここへのリンク：{graph.linkedFrom.map((l, i) => <span key={l.nodeId}>{i > 0 && "、"}<button className="link" onClick={() => go(l.mapId, l.nodeId)}>{l.mapTitle}</button></span>)}</p>
          )}
          <WorkPane {...{ graph, node, apply, go, onError, onAdd }} />
        </div>
      )} />
  );
}
