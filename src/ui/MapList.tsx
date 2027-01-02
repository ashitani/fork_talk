import { useState } from "react";
import { PRIORITY_MAX, progressText, type MapInfo } from "../types.ts";
import { ago } from "./Work.tsx";

type Kind = "all" | "talk" | "work";
const KINDS: [Kind, string][] = [["all", "すべて"], ["talk", "会話マップ"], ["work", "作業マップ"]];

export const priorityNote = (m: MapInfo, full: boolean) => m.priority ? "優先から外します"
  : full ? `優先にできるのは${PRIORITY_MAX}つまでです。どれかを外すと選べます` : `優先にします（${PRIORITY_MAX}つまで）。最初に開くマップの候補になり、確認待ちの一覧で上に出ます`;

/** すべてのマップを見渡して、開く・名前を変える・複製する・消す */
export function MapList({ maps, current, onPriority, onOpen, onRename, onCopy, onDelete, onCreate, onClose }: {
  maps: MapInfo[]; current: number; onPriority: (m: MapInfo) => void;
  onOpen: (id: number) => void; onRename: (m: MapInfo) => void; onCopy: (m: MapInfo) => void; onDelete: (m: MapInfo) => void; onCreate: () => void; onClose: () => void;
}) {
  const [words, setWords] = useState("");
  const [kind, setKind] = useState<Kind>("all");
  const full = maps.filter((m) => m.priority).length >= PRIORITY_MAX;
  const hits = maps
    .filter((m) => (kind === "all" || (kind === "work") === !!m.progress) && words.toLowerCase().split(/\s+/).every((w) => m.title.toLowerCase().includes(w)))
    .sort((a, b) => b.at.localeCompare(a.at) || b.id - a.id);
  return (
    <section className="map-list" aria-label="すべてのマップ">
      <div className="inner">
        <div className="row">
          <h2>すべてのマップ</h2>
          <input type="search" aria-label="マップを探す" placeholder="名前で探す" value={words} onChange={(e) => setWords(e.target.value)} autoFocus />
          <div className="seg" role="group" aria-label="マップの種類">
            {KINDS.map(([k, name]) => <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>{name}</button>)}
          </div>
          <button onClick={onCreate}>＋新しいマップ</button>
          <button onClick={onClose}>地図に戻る</button>
        </div>
        <table>
          <thead><tr><th>優先</th><th>名前</th><th>種類</th><th>中身</th><th>最後の動き</th><th><span className="unseen">操作</span></th></tr></thead>
          <tbody>
            {hits.map((m) => (
              <tr key={m.id} aria-current={m.id === current || undefined}>
                <td><button className="star" aria-label="優先" aria-pressed={m.priority} disabled={!m.priority && full} title={priorityNote(m, full)} onClick={() => onPriority(m)}>{m.priority ? "★" : "☆"}</button></td>
                <td><button className="link" onClick={() => onOpen(m.id)}>{m.title}</button></td>
                <td>{m.progress ? "作業" : "会話"}</td>
                <td>{m.progress ? <span className={m.progress.review ? "strong" : ""}>{progressText(m.progress)}</span> : `${m.nodeCount}ノード`}</td>
                <td>{ago(m.at)}</td>
                <td className="acts">
                  <button onClick={() => onRename(m)}>名前を変更</button>
                  <button disabled={!!m.progress} title={m.progress ? "作業マップは、作業フォルダと1対1なので複製できません" : undefined} onClick={() => onCopy(m)}>複製</button>
                  <button className="danger-text" disabled={maps.length < 2} onClick={() => onDelete(m)}>削除</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!hits.length && <p className="hint">当てはまるマップがありません。</p>}
      </div>
    </section>
  );
}
