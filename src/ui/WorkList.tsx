import { useMemo, useState } from "react";
import { progressText, type Graph, type GraphNode, type Intake, type Model } from "../types.ts";
import { Star, State } from "./Card.tsx";
import { keepDraft, readDraft } from "./drafts.ts";
import { clock } from "../hours.ts";
import { ago, ModelSelect } from "./Work.tsx";

type Show = "open" | "review" | "doing" | "done" | "all";
const SHOWS: [Show, string, string][] = [
  ["open", "残り", "完了していないもの"],
  ["review", "確認待ち", "あなたの確認や許可を待っているもの"],
  ["doing", "作業中", "Claude Codeが動いているものと、これから始まるもの"],
  ["done", "完了", "完了にしたもの"],
  ["all", "すべて", "完了したものも含めて全部"],
];
/** タグもグループも付いていないものを絞るときの印 */
export const BARE = "";

/** 分類として見せる言葉。グループの名前も、タグの1つとして扱う */
export const labelsOf = (g: Graph, n: GraphNode) => [...new Set([...g.groups.filter((x) => x.id === n.groupId).map((x) => x.title), ...n.tags])];

const moving = (n: GraphNode) => !n.link && (n.running === true || n.resumeAt !== null);
const waits = (n: GraphNode) => n.running === "ask" || (!moving(n) && n.work?.status === "review");
const isDone = (n: GraphNode) => n.work?.status === "done" && !moving(n) && !waits(n);
const shows = (show: Show, n: GraphNode) => show === "all" || (show === "open" ? !isDone(n) : show === "done" ? isDone(n) : show === "review" ? waits(n) : moving(n));
const RANK = { review: 0, doing: 1, stopped: 2, todo: 3, later: 4, held: 5, done: 6 } as const;
/** 本人がすることのあるものほど上 */
const rank = (n: GraphNode) => waits(n) ? 0 : moving(n) ? 1 : n.work ? RANK[n.work.status] : 3;

/** 絞り込んで並べる。hits は状態と言葉だけで絞ったもので、タグの件数に使う。タグは、選んだもの全部が付いているものに絞る */
export function sift(g: Graph, show: Show, words: string, tags: string[]): { hits: GraphNode[]; list: GraphNode[] } {
  const parts = words.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = g.nodes.filter((n) => (n.work || n.link) && shows(show, n) && parts.every((w) => `#${n.id} ${n.title}\n${n.gist}\n${labelsOf(g, n).join("\n")}`.toLowerCase().includes(w)))
    .sort((a, b) => rank(a) - rank(b) || (b.work?.at ?? "").localeCompare(a.work?.at ?? "") || b.id - a.id);
  return { hits, list: hits.filter((n) => { const own = labelsOf(g, n); return tags.every((t) => t === BARE ? !own.length : own.includes(t)); }) };
}

/** 作業マップの一覧。線のない、ばらばらの直しを頼むための形 */
export function WorkList({ graph, selected, onSelect, onSend }: { graph: Graph; selected: number | null; onSelect: (id: number) => void; onSend: (text: string, model: Model, nightly: boolean) => Promise<boolean> }) {
  const [show, setShow] = useState<Show>("open");
  const [words, setWords] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  // 書きかけは、ノードの番号と重ならない負の数で持つ
  const [draft, setText] = useState(() => readDraft(-graph.map.id));
  const [sending, setSending] = useState(false);
  const [model, setModel] = useState<Model>("standard");
  // 予約。オフなら、すぐ始める（利用枠の上限なら、戻ったあと）。オンなら、0時を過ぎて最初に枠が戻った5分後に始める
  const [nightly, setNightly] = useState(false);
  const setDraft = (text: string) => { keepDraft(-graph.map.id, text); setText(text); };
  const all = useMemo(() => [...new Set(graph.nodes.filter((n) => n.work || n.link).flatMap((n) => labelsOf(graph, n)))], [graph]);
  const tags = picked.filter((t) => t === BARE || all.includes(t)); // 消えたタグで絞ったままにしない
  const { hits, list } = sift(graph, show, words, tags);
  const toggle = (t: string) => setPicked(tags.includes(t) ? tags.filter((x) => x !== t) : [...tags, t]);
  const count = (t: string) => hits.filter((n) => { const own = labelsOf(graph, n); return t === BARE ? !own.length : own.includes(t); }).length;
  const goal = graph.nodes.find((n) => n.progress && !n.link);
  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    if (await onSend(text, model, nightly)) { setDraft(""); setNightly(false); }
    setSending(false);
  };
  return (
    <section className="work-list" aria-label="作業の一覧">
      <div className="inner">
        {goal && <button className="goal" aria-current={goal.id === selected || undefined} title="全体の話は、ここでします" onClick={() => onSelect(goal.id)}><b>{goal.title}</b><span>{progressText(goal.progress!)}</span></button>}
        <form className="ask" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <textarea aria-label="頼みたいこと" rows={2} maxLength={20000} placeholder="気になったことを1つ書いて送る。近い作業があれば、その会話に続けます" value={draft} onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // 変換を確定する Enter では送らない（Safari は keyCode 229 で届く）
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              void send();
            }} />
          <label className="reserve" title="オンなら、0時を過ぎて最初に利用枠が戻った5分後に始めます（チャットの「予約」と同じ）。オフなら、すぐ始めます。利用枠の上限なら、戻ったあとに始めます">
            <input type="checkbox" aria-label="予約" checked={nightly} onChange={(e) => setNightly(e.target.checked)} /> 予約
          </label>
          <ModelSelect value={model} onChange={setModel} />
          <button className="primary" disabled={!draft.trim() || sending}>送る</button>
        </form>
        <div className="sieve">
          <div className="seg" role="group" aria-label="状態で絞る">
            {SHOWS.map(([s, name, note]) => <button key={s} title={note} aria-pressed={show === s} onClick={() => setShow(s)}>{name}<small>{sift(graph, s, words, tags).list.length}</small></button>)}
          </div>
          <input type="search" aria-label="作業を探す" placeholder="言葉で探す" value={words} onChange={(e) => setWords(e.target.value)} />
        </div>
        {all.length > 0 && (
          <div className="chips" role="group" aria-label="タグで絞る">
            {[...all, BARE].map((t) => <button key={t} className="tag-chip" aria-pressed={tags.includes(t)} disabled={!count(t) && !tags.includes(t)} onClick={() => toggle(t)}>{t === BARE ? "タグなし" : t}<small>{count(t)}</small></button>)}
            {tags.length > 0 && <button className="link" onClick={() => setPicked([])}>絞り込みをやめる</button>}
          </div>
        )}
        <ul>
          {list.map((n) => (
            <li key={n.id} className={isDone(n) ? "over" : ""} aria-current={n.id === selected || undefined}>
              <button className="item" onClick={() => onSelect(n.id)}><State node={n} /><b>{n.interest === 1 && <Star />}{n.title}</b></button>
              <span className="chips">{labelsOf(graph, n).map((t) => <button key={t} className="tag-chip" title={`「${t}」で絞ります`} aria-pressed={tags.includes(t)} onClick={() => toggle(t)}>{t}</button>)}</span>
              <time>{n.work && ago(n.work.at)}</time>
            </li>
          ))}
        </ul>
        {!list.length && <p className="hint">{graph.nodes.some((n) => n.work) ? "当てはまる作業がありません。" : "まだ作業がありません。上の欄に書いて送ると、始まります。"}</p>}
      </div>
    </section>
  );
}

/** 行き先を探している頼みごと。始まるまでは、行き先を変えたり取り消したりできる */
export function Intakes({ graph, onSelect, decide }: { graph: Graph; onSelect: (id: number) => void; decide: (id: number, to: "new" | "again" | "drop") => void }) {
  if (!graph.intakes.length) return null;
  const about = (i: Intake) => {
    const to = graph.nodes.find((n) => n.id === i.nodeId);
    if (i.error) return <>近い作業を探せませんでした（{i.error}）</>;
    if (!to) return <span className="dots">近い作業を探しています</span>;
    return <><button className="link" onClick={() => onSelect(to.id)}>{to.title}</button>の会話に続けます。{to.running || to.resumeAt ? "前の頼みごとが終わったら始めます" : "まもなく始めます"}{i.reason && <small>{i.reason}</small>}</>;
  };
  return (
    <ul className="intakes" aria-label="行き先を決めている頼みごと" aria-live="polite">
      {graph.intakes.map((i) => (
        <li key={i.id}>
          <q>{[i.title, i.text].filter(Boolean).join(" ")}</q>
          <span>{about(i)}</span>
          {i.startAt && Date.parse(i.startAt) > Date.now() && <small>{clock(i.startAt)}に始める予約</small>}
          {i.error && <button onClick={() => decide(i.id, "again")}>もう一度探す</button>}
          <button title="続けずに、新しい作業として始めます" onClick={() => decide(i.id, "new")}>新しい作業にする</button>
          <button onClick={() => decide(i.id, "drop")}>取り消す</button>
        </li>
      ))}
    </ul>
  );
}
