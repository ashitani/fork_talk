import { useEffect, useRef, useState } from "react";
import { clock, nextTime } from "../hours.ts";
import type { Command, Snapshot } from "../commands.ts";
import { TAG_MAX } from "../commands.ts";
import { progressText, STATUS, type Artifact, type Graph, type GraphNode, type MapInfo, type Model, type ModelList, type ProjectDraft, type Status } from "../types.ts";
import { api } from "./api.ts";
import { Dialog } from "./Dialog.tsx";

/** サーバーの日時（UTC）を、近いものは「3分前」、遠いものは日付で */
export function ago(at: string): string {
  if (!at) return "";
  const then = new Date(`${at.replace(" ", "T")}Z`);
  const min = Math.floor((Date.now() - then.getTime()) / 60_000);
  if (min < 1) return "たった今";
  if (min < 60) return `${min}分前`;
  if (min < 24 * 60) return `${Math.floor(min / 60)}時間前`;
  return then.toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" });
}

type Apply = (request: Promise<Snapshot>) => Promise<boolean>;
interface PaneProps { graph: Graph; node: GraphNode; apply: Apply; go: (mapId: number, nodeId: number) => void; onError: (m: string) => void; onAdd: (id: number) => void }

/** パネルの、状態と成果物。会話マップの普通のノードでは何も出さない */
export function WorkPane({ graph, node, apply, go, onError, onAdd }: PaneProps) {
  const [stopping, setStopping] = useState(false);
  const [all, setAll] = useState(false);
  const { project } = graph;
  const { work, artifacts, progress } = node;
  if (!project && !progress) return null;
  const door = !project;
  /** 成果物が多いときは、新しい2つだけを見せる */
  const shown = all || artifacts.length <= 3 ? artifacts : artifacts.slice(-2);
  const set = (status: Status, reason = "") => { setStopping(false); void apply(api.setStatus(node.id, status, reason)); };
  const show = (request: Promise<object>) => void request.catch((e: Error) => onError(e.message));
  return (
    <div className="work" role="group" aria-label="作業">
      <div className="row">
        {work && <span className={`state ${work.status}`}>{STATUS[work.status]}</span>}
        {progress && <span>{progressText(progress)}</span>}
        {work && work.status !== "done" && <button className={work.status === "review" ? "primary" : ""} onClick={() => set("done")}>完了にする</button>}
        {work && (
          <select aria-label="状態を変える" value="" onChange={(e) => (e.target.value === "stopped" ? setStopping(true) : set(e.target.value as Status, ["held", "later"].includes(e.target.value) ? work.reason : ""))}>
            <option value="" disabled>変える…</option>
            {(["todo", "doing", "review", "stopped", "held", "later"] as const).filter((x) => x !== work.status).map((x) => <option key={x} value={x}>{STATUS[x]}</option>)}
          </select>
        )}
        {door && <button className="primary" onClick={() => go(progress!.mapId, 0)}>作業マップを開く</button>}
        {project && <button onClick={() => onAdd(node.id)}>{graph.edges.some((e) => e.fromId === node.id && e.kind !== "merge") ? "＋枝を分ける" : "＋次の作業"}</button>}
      </div>
      {stopping && (
        <form className="row" onSubmit={(e) => { e.preventDefault(); set("stopped", String(new FormData(e.currentTarget).get("reason")).trim()); }}>
          <input name="reason" aria-label="停止の理由" placeholder="止まっている理由を1行で" required maxLength={200} autoFocus />
          <button>停止中にする</button>
        </form>
      )}
      {project && work && (
        <div className="meta">
          {(work.reason || work.at) && <p className="note">{work.reason}{work.reason && work.at && " ・ "}{work.at && `${work.by} ${ago(work.at)}`}</p>}
          <TagRow key={node.id} graph={graph} node={node} save={(tags) => apply(api.run({ type: "setTags", id: node.id, tags }))} />
        </div>
      )}
      {artifacts.length > 0 && (
        <ul className="things" aria-label="成果物">
          {shown.map((a) => <Thing key={a.id} a={a} show={() => show(api.showArtifact(a.id))} drop={door ? undefined : () => void apply(api.dropArtifact(a.id))} />)}
          {artifacts.length > shown.length && <li><button className="link" onClick={() => setAll(true)}>ほか{artifacts.length - shown.length}件</button></li>}
        </ul>
      )}
      {project && progress && (
        <p className="note">
          {project.origin && <>元の考え：<button className="link" onClick={() => go(project.origin!.mapId, project.origin!.nodeId)}>{project.origin.title}</button> ・ </>}
          作業フォルダ：<button className="link" title={project.folder} onClick={() => show(api.showFolder(node.id))}>{project.folder.split("/").at(-1)}</button>
        </p>
      )}
    </div>
  );
}

/** 作業のタグ。いまあるタグは候補に出し、似た名前が増えないようにする */
function TagRow({ graph, node, save }: { graph: Graph; node: GraphNode; save: (tags: string[]) => Promise<boolean> }) {
  const known = [...new Set(graph.nodes.flatMap((n) => n.tags))].filter((t) => !node.tags.includes(t));
  return (
    <form className="chips" aria-label="タグ" onSubmit={async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const name = String(new FormData(form).get("tag")).trim();
      if (name && await save([...node.tags, name])) form.reset();
    }}>
      {node.tags.map((t) => <span key={t} className="tag-chip">{t}<button type="button" aria-label={`タグ「${t}」を外す`} onClick={() => void save(node.tags.filter((x) => x !== t))}>×</button></span>)}
      <input name="tag" aria-label="タグを足す" placeholder="＋タグ" list={`tags-${node.id}`} maxLength={TAG_MAX} autoComplete="off" />
      <datalist id={`tags-${node.id}`}>{known.map((t) => <option key={t} value={t} />)}</datalist>
    </form>
  );
}

function Thing({ a, show, drop }: { a: Artifact; show: () => void; drop?: () => void }) {
  const url = /^https?:/.test(a.place);
  const name = a.note || (url ? a.place : a.place.split("/").at(-1));
  const title = `${a.place}\n${a.by} ${ago(a.at)}`;
  return (
    <li>
      {url ? <a href={a.place} target="_blank" rel="noreferrer" title={title}>{name}</a> : <button className="link" title={`${title}\n押すと Finder で見せます`} onClick={show}>{name}</button>}
      {drop && <button className="drop" aria-label={`成果物「${name}」を外す`} title="一覧から外します。実物は消えません" onClick={drop}>×</button>}
    </li>
  );
}

/** 新しい作業フォルダの置き場 */
export const RootField = ({ value, saved, onChange }: { value: string; saved: string; onChange: (v: string) => void }) => (
  <label>置き場 <small>{value.trim() === saved ? "この中に作業フォルダを作ります" : "次からも、ここに作ります"}</small><input value={value} required maxLength={1000} placeholder="~/git" onChange={(e) => onChange(e.target.value)} /></label>
);

/** 作業マップを作る。AIの下書きを直してから確定する。node が null なら、会話マップにつなげない */
export function ProjectDialog({ node, wish, saved, root: first, apply, close }: { node: GraphNode | null; wish: string; /** いまの置き場 */ saved: string; /** 初めに入れておく置き場 */ root: string; apply: Apply; close: () => void }) {
  const [draft, setDraft] = useState<ProjectDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [place, setPlace] = useState<"create" | "use">("create");
  const [root, setRoot] = useState(first);
  const asked = useRef(false);
  const blank = (): ProjectDraft => ({ title: node?.title ?? wish.split("\n")[0].slice(0, 100), gist: node?.gist ?? "", folder: "", requirements: [{ title: "", gist: "" }] });
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    api.draftProject(node?.id ?? null, wish).then((d) => setDraft((now) => now ?? d), (e: Error) => { setError(e.message); setDraft((now) => now ?? blank()); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const edit = (i: number, part: Partial<ProjectDraft["requirements"][number]>) => setDraft((d) => d && { ...d, requirements: d.requirements.map((r, j) => (j === i ? { ...r, ...part } : r)) });
  return (
    <Dialog title={node ? `「${node.title}」から作業マップを作る` : "作業マップを作る"} submit="作る" wide busy={!draft} onClose={close}
      onSubmit={async (f) => {
        if (!draft) return false;
        const folder = place === "create" ? { create: draft.folder, root } : { use: String(f.get("use") ?? "") };
        try {
          const next = await api.createProject({ nodeId: node?.id ?? null, title: draft.title, gist: draft.gist, requirements: draft.requirements.filter((r) => r.title.trim() || r.gist.trim()), folder });
          return await apply(Promise.resolve(next));
        } catch (e) { setError((e as Error).message); return false; }
      }}>
      {!draft
        ? <p role="status"><span className="dots">完成の姿と作業を下書きしています</span> <button type="button" onClick={() => setDraft(blank())}>待たずに自分で書く</button></p>
        : (
          <>
            <label>完成の姿<input value={draft.title} required maxLength={100} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label>
            <label>なぜ作るか<textarea rows={3} value={draft.gist} onChange={(e) => setDraft({ ...draft, gist: e.target.value })} /></label>
            <fieldset>
              <legend>最初の作業 <small>上から順につながります。あとから地図で足せます</small></legend>
              {draft.requirements.map((r, i) => (
                <div className="requirement" key={i}>
                  <input aria-label={`作業${i + 1}`} value={r.title} maxLength={200} onChange={(e) => edit(i, { title: e.target.value })} />
                  <button type="button" aria-label={`作業${i + 1}を外す`} onClick={() => setDraft({ ...draft, requirements: draft.requirements.filter((_, j) => j !== i) })}>×</button>
                  <textarea aria-label={`作業${i + 1}の内容`} rows={2} value={r.gist} onChange={(e) => edit(i, { gist: e.target.value })} />
                </div>
              ))}
              <button type="button" onClick={() => setDraft({ ...draft, requirements: [...draft.requirements, { title: "", gist: "" }] })}>＋作業</button>
            </fieldset>
            <fieldset>
              <legend>作業フォルダ</legend>
              <label className="check"><input type="radio" name="place" checked={place === "create"} onChange={() => setPlace("create")} />新しく作る</label>
              {place === "create" && (
                <>
                  <RootField value={root} saved={saved} onChange={setRoot} />
                  <label>フォルダ名<input value={draft.folder} required maxLength={60} pattern="[A-Za-z0-9][A-Za-z0-9._\-]*" title="英数字と - _ . だけ" onChange={(e) => setDraft({ ...draft, folder: e.target.value })} /></label>
                </>
              )}
              <label className="check"><input type="radio" name="place" checked={place === "use"} onChange={() => setPlace("use")} />すでにあるフォルダを使う</label>
              {place === "use" && (
                <>
                  <input name="use" aria-label="フォルダの場所" required placeholder="~/git/…" />
                  <label className="check"><input type="checkbox" required />このフォルダに、作業の一覧のファイルを置く</label>
                </>
              )}
            </fieldset>
          </>
        )}
      {error && <p className="chat-error" role="alert">{error}</p>}
    </Dialog>
  );
}

/** リンクの先のマップを選ぶ */
export const MapSelect = ({ maps, current }: { maps: MapInfo[]; current: number }) => (
  <label>リンクの先のマップ
    <select name="toMapId" required defaultValue="">
      <option value="" disabled>選んでください</option>
      {maps.filter((m) => m.id !== current).map((m) => <option key={m.id} value={m.id}>{m.title}（{m.progress ? "作業" : "会話"}）</option>)}
    </select>
  </label>
);

/** 作業を足す。要件を書いて足すことが多いので、ふだんはそのまま進めてもらう */
export function AddWorkDialog({ graph, maps, parentId, relation, limit, near, apply, close }: { /** 近い作業を探すのを、初めから選んでおくか */ near: boolean; /** 利用枠の上限なら、戻る日時 */ limit: string | null; graph: Graph; maps: MapInfo[]; parentId: number | null; relation: "flow" | "branch"; apply: Apply; close: () => void }) {
  const [start, setStart] = useState(true);
  const [what, setWhat] = useState<"work" | "group" | "link">("work");
  const [seek, setSeek] = useState(near);
  const [model, setModel] = useState<Model>("standard");
  const grouped = what === "group";
  const link = what === "link";
  const above = graph.nodes.find((n) => n.id === parentId);
  const parent = above?.title ?? "";
  const group = graph.groups.find((g) => g.id === above?.groupId && !above.gate);
  // グループの中にグループは作れない
  const groupable = above !== undefined && (above.groupId === null || above.gate === "tail");
  return (
    <Dialog title={above?.gate ? `グループ「${parent}」の${above.gate === "head" ? "中に足す" : "次を足す"}` : parentId === null ? "独立した作業を足す" : `「${parent}」の${relation === "flow" ? "次の作業" : "下に枝を分けて足す"}`} submit={start && what === "work" ? "足して進める" : "足す"} onClose={close}
      onSubmit={(f) => {
        if (grouped) return apply(api.run({ type: "addGroup", mapId: graph.map.id, parentId: parentId!, title: String(f.get("title")) }));
        const inGroup = above?.gate === "head" || f.has("inGroup");
        if (link) return apply(api.run({ type: "addLink", mapId: graph.map.id, parentId, relation, toMapId: Number(f.get("toMapId")), title: String(f.get("title")), gist: String(f.get("gist")), inGroup }));
        const startAt = f.get("at") ? nextTime(String(f.get("at"))).toISOString() : null;
        if (start && seek) return apply(api.request({ mapId: graph.map.id, title: String(f.get("title")), text: String(f.get("gist")), parentId, relation, inGroup, startAt, model }));
        const command: Command = { type: "addNode", mapId: graph.map.id, parentId, relation, title: String(f.get("title")), gist: String(f.get("gist")), kind: "topic", inGroup };
        return apply(start ? api.addAndStart(command, startAt, model) : api.run(command));
      }}>
      {(groupable || maps.length > 1) && (
        <fieldset>
          <legend>種類</legend>
          <label className="check"><input type="radio" name="what" checked={what === "work"} onChange={() => setWhat("work")} />作業</label>
          {groupable && <label className="check"><input type="radio" name="what" checked={grouped} onChange={() => setWhat("group")} />グループ <small>フェーズなど。中の作業は、あとから足せます</small></label>}
          {maps.length > 1 && <label className="check"><input type="radio" name="what" checked={link} onChange={() => setWhat("link")} />別のマップへのリンク <small>続きは、そのマップで追えます</small></label>}
        </fieldset>
      )}
      {link && <MapSelect maps={maps} current={graph.map.id} />}
      <label>{grouped ? "グループの名前" : link ? <>見出し <small>空なら、マップの名前にします</small></> : "何をするか"}<input name="title" required={!link} maxLength={grouped ? 60 : 200} autoFocus /></label>
      {!grouped && <label>{link ? "メモ" : "要件"} <small>{link ? "" : "どうなれば済みか。"}空のままでもかまいません</small><textarea name="gist" rows={5} /></label>}
      {group && <label className="check"><input type="checkbox" name="inGroup" defaultChecked />グループ「{group.title}」に入れる</label>}
      {what === "work" && <label className="check"><input type="checkbox" checked={start} onChange={(e) => setStart(e.target.checked)} />足したら、すぐ Claude Code に進めてもらう</label>}
      {what === "work" && start && <label className="check"><input type="checkbox" checked={seek} onChange={(e) => setSeek(e.target.checked)} />近い作業があれば、足さずにその会話へ続ける</label>}
      {what === "work" && start && <label>始める時刻 <small>{limit ? `空なら、利用枠が戻る ${clock(limit)} ごろに始めます` : "空なら、すぐ始めます。過ぎた時刻を入れると、あしたになります"}</small><input type="time" name="at" /></label>}
      {what === "work" && start && <label>モデル<ModelSelect value={model} onChange={setModel} /></label>}
    </Dialog>
  );
}

/** 前に読んだ一覧。開くたびに読み直す間も、選べるようにしておく */
let models: ModelList = { standard: "", models: [] };
/** 作業に使うモデルを、いまのアカウントで使えるものから選ぶ */
export function ModelSelect({ value, disabled, onChange }: { value: Model; disabled?: boolean; onChange: (m: Model) => void }) {
  const [list, setList] = useState(models);
  const load = () => void api.models().then((next) => { models = next; setList(next); }, () => { /* 読めなければ、前の一覧のまま */ });
  useEffect(load, []);
  const options = (old: boolean) => list.models.filter((m) => m.old === old).map((m) => <option key={m.id} value={m.id}>{m.name}</option>);
  return (
    <select className="model" aria-label="モデル" disabled={disabled} value={value} onFocus={load} onChange={(e) => onChange(e.target.value)}>
      <option value="standard">{value === "standard" || !list.standard ? "標準" : `標準（${list.standard}）`}</option>
      {/* 選んだあとで使えなくなったものや、一覧を読む前 */}
      {value !== "standard" && !list.models.some((m) => m.id === value) && <option value={value}>{value}</option>}
      {options(false)}
      {list.models.some((m) => m.old) && <optgroup label="以前のモデル">{options(true)}</optgroup>}
    </select>
  );
}

/** 成果物を手で足す */
export function ThingDialog({ node, apply, close }: { node: GraphNode; apply: Apply; close: () => void }) {
  return (
    <Dialog title="成果物を足す" submit="足す" onClose={close} onSubmit={(f) => apply(api.addArtifact(node.id, String(f.get("place")), String(f.get("note"))))}>
      <label>場所 <small>ファイルの場所か URL。作業フォルダの中なら、フォルダからの場所でかまいません</small><input name="place" required maxLength={2000} autoFocus /></label>
      <label>1行の説明<input name="note" maxLength={200} /></label>
    </Dialog>
  );
}
