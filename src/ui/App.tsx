import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Command, Snapshot } from "../commands.ts";
import { PRIORITY_MAX, type Direction, type Gap, type Graph, type MapInfo, type NodeKind } from "../types.ts";
import { api } from "./api.ts";
import { Dialog } from "./Dialog.tsx";
import { Menu } from "./Menu.tsx";
import { withGhosts } from "./ghosts.ts";
import { MapView, type MapHandle } from "./MapView.tsx";
import { MapList, priorityNote } from "./MapList.tsx";
import { Evening, HoursDialog } from "./Hours.tsx";
import { clock } from "../hours.ts";
import { UsagePage } from "./Usage.tsx";
import { Intakes, WorkList } from "./WorkList.tsx";
import { WaitingMenu } from "./Waiting.tsx";
import { KindSelect, Panel, type Ask } from "./Panel.tsx";
import { AddWorkDialog, MapSelect, ProjectDialog, RootField, ThingDialog } from "./Work.tsx";

const hashMap = () => Number(new URLSearchParams(location.hash.slice(1)).get("map")) || null;

/** 直リンク（#node=番号）が指すノード */
const hashNode = () => Number(new URLSearchParams(location.hash.slice(1)).get("node")) || null;

const USAGE = "#usage";
const LAYOUTS: [Direction, string, string][] = [
  ["vertical", "樹形", "上から下へ枝分かれする木"],
  ["list", "一覧", "分岐を字下げして縦に積む"],
  ["horizontal", "横", "左から右へ枝分かれする木"],
];

/** 作業マップの並べ方は、段階がマップごとに違うので、マップごとに覚える。選んでいなければ、会話マップで選んだ向きにする */
const shapeKey = (mapId: number) => `fork-talk.direction.map${mapId}`;
const WORK_LIST = "線を出さず、作業を1列に並べる。タグや状態で絞り込める。個別の直しが中心になったマップ向け";

interface Grouping { id: number | null; title: string; ids: ReadonlySet<number> }

export function App() {
  const [state, setState] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  /** 合流先を選んでいる途中なら、合流させる作業 */
  const [merging, setMerging] = useState<number | null>(null);
  /** グループに入れる作業を選んでいる途中。id が null なら新しく作る */
  const [grouping, setGrouping] = useState<Grouping | null>(null);
  const mapId = state?.graph.map.id;
  useEffect(() => {
    setMerging(null);
    setGrouping(null);
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.isComposing) { setMerging(null); setGrouping(null); } };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [mapId]);
  const [direction, setDirection] = useState<Direction>(() =>
    LAYOUTS.find(([d]) => d === localStorage.getItem("fork-talk.direction"))?.[0] ?? "vertical");
  const [visible, setVisible] = useState(0);
  const map = useRef<MapHandle>(null);
  const file = useRef<HTMLInputElement>(null);
  const reveal = useRef<number | null>(null);
  /** スマートフォンの下部シートが開いているか */
  const [sheet, setSheet] = useState(false);
  /** 注目したノードの見比べを誘っているノード。話すか、別のノードへ移ると消す */
  const [comparing, setComparing] = useState<number | null>(null);
  /** すべてのマップの一覧を開いているか */
  const [listing, setListing] = useState(false);
  /** 利用状況のページ。#usage で直接開ける */
  const [usage, setUsage] = useState(location.hash === USAGE);
  const [queue, setQueue] = useState(false);
  const [hoursOpen, setHoursOpen] = useState(false);
  const [busy, setBusy] = useState<string[]>([]);
  /** いま画面に出ている状態と、置き換えた回数。遅れて届いた古い答えを見分ける */
  const current = useRef<{ mapId: number | null; turn: number }>({ mapId: null, turn: 0 });

  /** サーバーの答えで画面を置き換える。成功なら true */
  const apply = useCallback(async (request: Promise<Snapshot>): Promise<boolean> => {
    current.current.turn++;
    try {
      const next = await request;
      current.current = { mapId: next.graph.map.id, turn: current.current.turn + 1 };
      setState(next);
      setError(null);
      setSelected((cur) => next.nodeId ?? (next.graph.nodes.some((n) => n.id === cur) || next.graph.gaps.some((g) => -g.id === cur) ? cur : null));
      reveal.current = next.nodeId;
      if (location.hash !== USAGE) history.replaceState(null, "", `#map=${next.graph.map.id}`);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  }, []);
  /** 裏で進んだ変更を読み直す。その間に別の操作があれば、そちらを優先する */
  const refresh = useCallback(async () => {
    const { mapId, turn } = current.current;
    if (mapId === null) return;
    const next = await api.load(mapId).catch(() => null);
    if (next && next.graph.map.id === mapId && current.current.turn === turn) await apply(Promise.resolve({ ...next, nodeId: null }));
  }, [apply]);

  /** 時間のかかる AI の仕事。終わったとき別のマップを見ていれば、画面は動かさない */
  const work = useCallback(async (label: string, start: () => Promise<Snapshot>): Promise<Snapshot | null> => {
    const { mapId } = current.current;
    setBusy((b) => [...b, label]);
    try {
      const next = await start();
      if (current.current.mapId !== mapId) return null;
      await apply(Promise.resolve(next));
      return next;
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setBusy((b) => b.filter((x) => x !== label));
    }
  }, [apply]);

  // Claude Code が外から状態や成果物を変えたら、画面にも出す
  const seen = useRef("");
  seen.current = state?.pulse ?? "";
  const working = state?.maps.some((m) => m.progress) ?? false;
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => {
      if (document.hidden) return;
      void api.pulse().then(({ at }) => { if (at !== seen.current) void refresh(); }, () => {});
    }, 1000);
    return () => clearInterval(t);
  }, [working, refresh]);

  const run = useCallback((c: Command) => apply(api.run(c)), [apply]);

  useEffect(() => {
    const open = async () => {
      const node = hashNode();
      if (!node) return void apply(api.load(hashMap()));
      setListing(false);
      setSheet(true);
      if (await apply(api.loadNode(node))) return;
      // 消えたノードなら、いつもの地図を出したうえで知らせる
      if (await apply(api.load(current.current.mapId))) setError(`#${node} のノードを開けませんでした。削除されたのかもしれません`);
    };
    void open();
    const onHash = () => {
      setUsage(location.hash === USAGE);
      if (location.hash !== USAGE) void open();
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [apply]);

  // 追加や切り分けの直後は、そのノードを見せる
  useEffect(() => {
    if (reveal.current !== null) map.current?.show(reveal.current);
    reveal.current = null;
  }, [state]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z") return;
      // 入力欄では文字の取り消しを優先する
      if ((e.target as HTMLElement).closest("input, textarea, dialog")) return;
      e.preventDefault();
      void apply(e.shiftKey ? api.redo() : api.undo());
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [apply]);

  useEffect(() => setComparing((at) => (at === selected ? at : null)), [selected]);

  const shown = useMemo(() => state && withGhosts(state.graph), [state]);
  if (!state || !shown) return error ? <p className="error" role="alert">{error}</p> : null;
  const { graph, maps, later } = state;

  const pick = (id: number | null) => {
    if (id === null) {
      setSelected(null);
      setSheet(false);
      return;
    }
    setSelected(id);
    setSheet(true);
  };
  const select = (id: number) => { setSelected(id); map.current?.show(id); };
  const develop = (nodeId: number) => void work("掘り下げています", () =>
    api.branch(nodeId, "この隙間を掘り下げる論点を1〜2個、分岐として出してください。"));
  const approveGap = async (g: Gap, deeper: boolean) => {
    const next = await api.run({ type: "approveGap", id: g.id }).catch((e: Error) => { setError(e.message); return null; });
    if (!next) return;
    await apply(Promise.resolve(next));
    if (deeper && next.nodeId) develop(next.nodeId);
  };
  const findGaps = async () => {
    const before = new Set(graph.gaps.map((g) => g.id));
    const next = await work("隙間を探しています", () => api.gaps(graph.map.id));
    if (!next) return;
    const found = next.graph.gaps.filter((g) => !before.has(g.id));
    setNotice(found.length ? `補完の候補を${found.length}件、地図に出しました` : "埋めるべき隙間は見つかりませんでした");
    if (found.length) { setSelected(-found[0].id); setSheet(true); reveal.current = -found[0].id; setState((s) => s && { ...s }); }
  };
  const openPage = (page: "list" | "usage" | null) => {
    setListing(page === "list");
    setUsage(page === "usage");
    if (page === "usage") history.pushState(null, "", USAGE);
    else if (location.hash === USAGE) history.replaceState(null, "", `#map=${graph.map.id}`);
  };
  /** マップを移って、そのノードを見せる。nodeId が 0 なら一番上のノード */
  const go = (mapId: number, nodeId: number) => {
    openPage(null);
    setSheet(true);
    void apply(api.load(mapId).then((s) => ({ ...s, nodeId: (nodeId ? s.graph.nodes.find((n) => n.id === nodeId) : topOf(s.graph))?.id ?? null })));
  };
  const own = graph.project && LAYOUTS.find(([d]) => d === localStorage.getItem(shapeKey(graph.map.id)))?.[0];
  const shape = own || (graph.project && direction === "list" ? "vertical" : direction);
  // 合流の相手やグループの顔ぶれは、地図で選ぶ
  const listed = graph.project !== null && shape === "list" && merging === null && !grouping;
  const drawn = graph.project && shape === "list" ? "vertical" : shape;
  const shapeTo = (d: Direction) => {
    if (graph.project) { localStorage.setItem(shapeKey(graph.map.id), d); setState((s) => s && { ...s }); return; }
    localStorage.setItem("fork-talk.direction", d);
    setDirection(d);
  };
  /** 次の作業やノードを足す。もう続きがあれば、枝に分ける */
  const addBelow = (id: number) => setAsk({ type: "add", parentId: id, relation: graph.edges.some((e) => e.fromId === id && e.kind !== "merge") ? "branch" : "flow" });
  /** 申し送り。開いている作業の続きに足す。何も開いていなければ、完成の姿の下に */
  const handoff = () => addBelow(graph.nodes.find((n) => n.id === selected)?.id ?? topOf(graph)!.id);
  const copy = (text: string, what: string) => {
    // http で開いた LAN の端末では、クリップボードを使えない
    const done = navigator.clipboard?.writeText(text) ?? Promise.reject(new Error());
    done.then(() => setNotice(`${what}をコピーしました：${text}`), () => setError(`コピーできませんでした。手で写してください：${text}`));
  };
  const titleOf = (id: number) => graph.nodes.find((n) => n.id === id)?.title ?? "";
  /** 選んだ作業から、いまある作業へ線を引く */
  const merge = async (into: number) => {
    if (merging === null) return;
    setMerging(null);
    if (await run({ type: "mergeNodes", id: merging, into })) setNotice(`「${titleOf(into)}」へ合流させました。「元に戻す」で取り消せます`);
  };
  /** グループを直す。group がなければ、渡した作業から新しく作る */
  const startGroup = (group: number | null, nodeIds: number[] = []) => {
    setMerging(null);
    setGrouping({ id: group, title: graph.groups.find((g) => g.id === group)?.title ?? "", ids: new Set(group === null ? nodeIds : graph.nodes.filter((n) => n.groupId === group && !n.gate).map((n) => n.id)) });
  };
  const saveGroup = async (title: string) => {
    if (!grouping) return;
    const { id, ids } = grouping;
    const next = await api.run({ type: "setGroup", mapId: graph.map.id, id, title, nodeIds: [...ids] }).catch((e: Error) => { setError(e.message); return null; });
    if (!next) return;
    setGrouping(null);
    await apply(Promise.resolve(next));
    const made = id ?? Math.max(...next.graph.groups.map((g) => g.id));
    const between = next.graph.nodes.filter((n) => n.groupId === made && !n.gate && !ids.has(n.id));
    if (between.length) setNotice(`途中にある${between.map((n) => `「${n.title}」`).join("")}も、グループに入れました`);
  };
  /** 作業中を順に見て回る */
  const nextOf = (list: typeof state.running) => {
    const at = list.findIndex((w) => w.nodeId === selected);
    const w = list[(at + 1) % list.length];
    go(w.mapId, w.nodeId);
  };
  /** 勧められた「あとで」を、また今度にする。ほかのマップの作業でも、開いているマップは変えない */
  const putOff = (l: NonNullable<typeof later>) => apply(api.setStatus(l.nodeId, "later", l.reason).then(() => api.load(graph.map.id)));
  /** 一覧からの変更。終わっても、開いているマップは変えない */
  const inList = async (c: Command) => {
    const mapId = graph.map.id;
    const ok = await run(c);
    if (ok && !(c.type === "deleteMap" && c.id === mapId)) await apply(api.load(mapId));
    return ok;
  };
  /** 優先にする・外す。終わっても、開いているマップは変えない */
  const prioritize = (m: MapInfo) => void apply(api.setPriority(m.id, !m.priority).then(() => api.load(graph.map.id)));
  const full = maps.filter((m) => m.priority).length >= PRIORITY_MAX;
  const openRules = () => api.rules().then(({ text }) => setAsk({ type: "rules", text }), (e: Error) => setError(e.message));
  const upload = async (file: File | undefined) => {
    if (!file) return;
    let data: unknown;
    try { data = JSON.parse(await file.text()); } catch { setError("JSON として読めないファイルです"); return; }
    await apply(api.importMap(data));
  };

  return (
    <div className="app">
      <header>
        <h1><button title="地図に戻る" onClick={() => openPage(null)}><img src="/icon.svg" width="26" height="26" alt="" />Fork Talk</button></h1>
        <div className="maps">
          <button className="all-maps" aria-label="すべてのマップ" title="すべてのマップ" aria-pressed={listing} onClick={() => openPage(listing ? null : "list")}>
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 6h3M10 6h10M4 12h3M10 12h10M4 18h3M10 18h10" /></svg>
          </button>
          <button className="all-maps" aria-label="利用状況" title="Claudeの利用状況" aria-pressed={usage} onClick={() => openPage(usage ? null : "usage")}>
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 20h16M7 16v-4M12 16V6M17 16v-7" /></svg>
          </button>
          <button className="all-maps" aria-label="勤務時間" title="勤務時間を決めて、終業のあとは止めてもらいます" onClick={() => setHoursOpen(true)}>
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="M12 7v5l3.5 2" /></svg>
          </button>
          <select aria-label="マップ" value={graph.map.id} onChange={(e) => { openPage(null); setSelected(null); void apply(api.load(Number(e.target.value))); }}>
            {(maps.some((m) => m.progress) ? [["会話マップ", false], ["作業マップ", true]] as const : [["", false]] as const).map(([name, work]) => {
              const list = maps.filter((m) => !!m.progress === work).map((m) => <option key={m.id} value={m.id}>{m.priority && "★ "}{m.title}（{m.progress ? `${m.progress.done}/${m.progress.total}` : m.nodeCount}）</option>);
              return name ? <optgroup key={name} label={name}>{list}</optgroup> : list;
            })}
          </select>
          <button onClick={() => setAsk({ type: "createMap" })}>＋新しいマップ</button>
          <Menu name="マップの操作" icon="…">
              {graph.linkedFrom.length > 0 && <>
                {graph.linkedFrom.filter((l, i, all) => all.findIndex((o) => o.mapId === l.mapId) === i).map((l) =>
                  <button key={l.mapId} title="このマップへのリンクがあるマップに戻ります" onClick={() => go(l.mapId, l.nodeId)}>↖ 「{l.mapTitle}」に戻る</button>)}
                <hr />
              </>}
              <button onClick={() => setAsk({ type: "renameMap", map: graph.map })}>名前を変更</button>
              <button disabled={!graph.map.priority && full} title={priorityNote(graph.map, full)} onClick={() => prioritize(graph.map)}>{graph.map.priority ? "優先から外す" : "優先にする"}</button>
              {!graph.project && <button onClick={() => { setSelected(null); void run({ type: "copyMap", id: graph.map.id }); }}>マップを複製</button>}
              <a href={`/api/export?map=${graph.map.id}`} download>JSONに書き出す</a>
              <button onClick={() => file.current!.click()}>JSONを読み込む</button>
              <button onClick={() => void openRules()}>マップ作りのルール</button>
              <button disabled={maps.length < 2} onClick={() => setAsk({ type: "deleteMap", map: graph.map })}>マップを削除</button>
          </Menu>
          <input ref={file} type="file" accept=".json,application/json" hidden aria-label="読み込むJSON"
            onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ""; }} />
        </div>
        <div className="status" aria-live="polite">
          {!listed && <span data-testid="count">ノード {graph.nodes.length ? visible : 0}/{graph.map.nodeCount}</span>}
          {state.waiting.length > 0 && <WaitingMenu top={new Set(maps.filter((m) => m.priority).map((m) => m.id))} open={queue} setOpen={setQueue} list={state.waiting} selected={selected} onPick={(w) => go(w.mapId, w.nodeId)} />}
          {state.running.length > 0 && <button className="waiting running" title="押すたびに、Claude Codeが動いているノードを順に開きます" onClick={() => nextOf(state.running)}><i className="spin" />作業中 {state.running.length}</button>}
          {state.resumes.length > 0 && <button className="waiting reserved" title="時刻が来たら、ひとりでに始まる作業です。押すたびに、順に開きます" onClick={() => nextOf(state.resumes)}>予約 {state.resumes.length}{new Date(state.resumes[0].at) > new Date() && `（${clock(state.resumes[0].at)}〜）`}</button>}
          {later && (
            <span className="offer">
              <button className="link" title={`手が空いていたら「${later.title}」を開きます`} onClick={() => go(later.mapId, later.nodeId)}>手が空いたら：{later.title}</button>
              <button className="link" title="いまはやめておきます。しばらくしてから、また勧めます" onClick={() => void putOff(later)}>また今度</button>
            </span>
          )}
        </div>
        <div className="seg" role="group" aria-label="操作の取り消し">
          <button disabled={!state.undo} title={state.undo ?? undefined} onClick={() => void apply(api.undo())}>元に戻す</button>
          <button disabled={!state.redo} title={state.redo ?? undefined} onClick={() => void apply(api.redo())}>やり直す</button>
        </div>
        {!graph.project && <button disabled={busy.length > 0 || graph.nodes.length < 2} onClick={() => void findGaps()}>隙間を埋める</button>}
        <div className="seg dir" role="group" aria-label="並べ方">
          {LAYOUTS.map(([d, name, note]) => (
            <button key={d} title={graph.project && d === "list" ? WORK_LIST : note} aria-pressed={shape === d} onClick={() => shapeTo(d)}>
              {name}
            </button>
          ))}
        </div>
      </header>
      {error && <p className="error" role="alert">{error}<button onClick={() => setError(null)}>閉じる</button></p>}
      {state.hours && <Evening hours={state.hours} asking={state.waiting.filter((w) => w.asking).length} reviews={state.waiting.filter((w) => !w.asking).length} running={state.running.length} reserved={state.resumes.length} limit={state.limit} covered={ask !== null}
        onReview={() => setQueue(true)} onHandoff={graph.project && graph.nodes.length ? handoff : null} />}
      {hoursOpen && <HoursDialog hours={state.hours} onSave={(h) => apply(api.saveHours(h).then(() => api.load(graph.map.id)))} onClose={() => setHoursOpen(false)} />}
      {listing && <MapList onPriority={prioritize} maps={maps} current={graph.map.id} onClose={() => setListing(false)} onCreate={() => setAsk({ type: "createMap" })}
        onOpen={(id) => { setListing(false); setSelected(null); void apply(api.load(id)); }}
        onRename={(map) => setAsk({ type: "renameMap", map })} onDelete={(map) => setAsk({ type: "deleteMap", map })} onCopy={(m) => void inList({ type: "copyMap", id: m.id })} />}
      {usage && <UsagePage onClose={() => openPage(null)} />}
      {!listing && !usage && <Intakes graph={graph} onSelect={(id) => { setSheet(true); select(id); }} decide={(id, to) => void apply(api.decideIntake(id, to))} />}
      <main hidden={listing || usage}>
        {listed ? <WorkList key={graph.map.id} graph={graph} selected={selected} onSelect={pick} onSend={(text, model, nightly) => apply(api.request({ model, mapId: graph.map.id, title: "", text, parentId: null, relation: "branch", inGroup: true, startAt: null, nightly }))} />
          : graph.nodes.length
          ? <MapView key={graph.map.id} ref={map} graph={shown} direction={drawn} onAdd={(id) => addBelow(id)} merging={merging} onMerge={(into) => void merge(into)} picked={grouping?.ids ?? null}
              onPick={(id) => setGrouping((g) => { if (!g) return g; const ids = new Set(g.ids); if (!ids.delete(id)) ids.add(id); return { ...g, ids }; })} selected={selected} onVisible={setVisible} onSelect={pick} onCompare={(id) => { pick(id); setComparing(id); }} />
          : <div className="empty"><img src="/icon.svg" width="88" height="88" alt="" /><p>このマップにはまだノードがありません。</p><button className="primary" onClick={() => setAsk({ type: "add", parentId: null, relation: "branch" })}>最初のノードを追加</button></div>}
        <Panel onMerge={(id) => { setGrouping(null); setMerging(id); }} onGroup={startGroup} onAdd={addBelow} {...{ graph, maps, selected, busy, run, develop, comparing, apply, go, copy }} onError={setError} onCompared={() => setComparing(null)} open={sheet} ask={setAsk}
          onClose={() => setSheet(false)} onSelect={select}
          summarize={(id, title) => void work("要旨をまとめています", () => api.summarize(id, title))}
          approveGap={(g, d) => void approveGap(g, d)} onChat={() => void refresh()}
          onLeave={(id) => void api.refreshGist(id).then(({ changed }) => { if (changed) void refresh(); }, () => {})} restoreGist={(id) => void apply(api.restoreGist(id))} />
        {merging !== null && (
          <div className="merging" role="group" aria-label="合流">
            <span>「{titleOf(merging)}」をつなぐ先のカードを押してください</span>
            <button onClick={() => setMerging(null)}>やめる</button>
          </div>
        )}
        {grouping && (
          <form key={grouping.id} className="merging grouping" aria-label="グループ" onSubmit={(e) => { e.preventDefault(); void saveGroup(String(new FormData(e.currentTarget).get("title"))); }}>
            <span>入れる作業のカードを押してください（{grouping.ids.size}件）</span>
            <input name="title" aria-label="グループの名前" placeholder="名前（例：試作）" required maxLength={60} defaultValue={grouping.title} autoFocus />
            <button className="primary" disabled={grouping.id === null && !grouping.ids.size}>{grouping.id === null ? "まとめる" : "保存"}</button>
            <button type="button" onClick={() => setGrouping(null)}>やめる</button>
          </form>
        )}
        {(busy.length > 0 || notice) && <p className="toast" role="status">{busy.length ? <span className="dots">{busy.at(-1)}</span> : notice}</p>}
      </main>
      {ask && <AskDialog ask={ask} state={state} apply={apply} next={setAsk} run={listing ? inList : run} near={shape === "list"} leaveList={() => setListing(false)} close={() => setAsk(null)}
        saveRules={(text) => api.saveRules(text).then(() => { setNotice("ルールを保存しました。次にAIが地図を変えるときから使います"); return true; }, (e: Error) => { setError(e.message); return false; })}
        branch={(id, text) => void work("続きを作っています", () => api.branch(id, text))} />}
    </div>
  );
}

function AskDialog({ ask, state, apply, next, leaveList, run, branch, saveRules, close, near }: { near: boolean; apply: (r: Promise<Snapshot>) => Promise<boolean>; next: (a: Ask) => void; leaveList: () => void; saveRules: (text: string) => Promise<boolean>; branch: (nodeId: number, instruction: string) => void; ask: Ask; state: Snapshot; run: (c: Command) => Promise<boolean>; close: () => void }) {
  const text = (f: FormData, k: string) => String(f.get(k) ?? "");
  const mapName = (value: string) => <label>マップ名<input name="title" required maxLength={100} defaultValue={value} autoFocus /></label>;
  switch (ask.type) {
    case "add":
      if (state.graph.project) return <AddWorkDialog graph={state.graph} maps={state.maps} parentId={ask.parentId} relation={ask.relation} limit={state.limit} near={near} apply={apply} close={close} />;
      return <AddNodeDialog ask={ask} state={state} run={run} close={close} />;
    case "branch":
      return (
        <Dialog title={`「${ask.node.title}」の続きをAIで作る`} submit="作る" onClose={close} onSubmit={async (f) => { branch(ask.node.id, text(f, "instruction")); return true; }}>
          <label>どんな続きがほしいか <small>空なら、次に考えるべきことを出します</small>
            <textarea name="instruction" rows={3} maxLength={2000} placeholder="例：反対の立場から考えて" autoFocus /></label>
        </Dialog>
      );
    case "deleteNode":
      return (
        <Dialog title={`「${ask.node.title}」を削除しますか？`} submit="削除" danger onClose={close} onSubmit={() => run({ type: "deleteNode", id: ask.node.id })}>
          <p>このノードだけを消し、続きのノードは手前のノードにつなぎ直します。「元に戻す」で取り消せます。</p>
        </Dialog>
      );
    case "split":
      return (
        <Dialog title="ここから新しいマップへ切り分ける" submit="切り分ける" onClose={close} onSubmit={(f) => run({ type: "splitMap", nodeId: ask.node.id, title: text(f, "title") })}>
          <p>「{ask.node.title}」とその先のノードを移します。元のマップとの線は切れます。</p>
          {mapName(ask.node.title)}
        </Dialog>
      );
    case "rules":
      return (
        <Dialog title="マップ作りのルール" submit="保存" onClose={close} onSubmit={(f) => saveRules(text(f, "rules"))}>
          <p>AIが地図を作る、組み替える、ノードを足す、見出しを付けるときに守ります。すべてのマップに共通です。うまくいかなかった例も一緒に書くと、伝わりやすくなります。</p>
          <textarea className="rules" name="rules" aria-label="ルール" rows={16} maxLength={20000} defaultValue={ask.text} />
        </Dialog>
      );
    case "createMap":
      return <NewMap root={state.projectsRoot} onClose={close} mapName={mapName("")} onTalk={async (title) => { leaveList(); return apply(api.run({ type: "createMap", title })); }} onWork={(wish, root) => { leaveList(); next({ type: "project", node: null, wish, root }); }} />;
    case "project":
      return <ProjectDialog node={ask.node} wish={ask.wish} saved={state.projectsRoot} root={ask.root ?? state.projectsRoot} apply={apply} close={close} />;
    case "thing":
      return <ThingDialog node={ask.node} apply={apply} close={close} />;
    case "renameMap":
      return <Dialog title="マップ名を変更" submit="変更" onClose={close} onSubmit={(f) => run({ type: "renameMap", id: ask.map.id, title: text(f, "title") })}>{mapName(ask.map.title)}</Dialog>;
    case "deleteMap":
      return (
        <Dialog title={`マップ「${ask.map.title}」を削除しますか？`} submit="削除" danger onClose={close} onSubmit={() => run({ type: "deleteMap", id: ask.map.id })}>
          <p>中の{ask.map.nodeCount}ノードも一緒に消えます。{ask.map.progress && "作業フォルダと成果物は残ります。"}「元に戻す」で取り消せます。</p>
        </Dialog>
      );
  }
}

/** 一番上のノード。作業マップなら完成の姿 */
const topOf = (g: Graph) => g.nodes.find((n) => g.project && n.progress && !n.link) ?? g.nodes.find((n) => !n.link && !g.edges.some((e) => e.toId === n.id)) ?? g.nodes[0];

/** 会話マップにノードを足す。ほかのマップがあれば、そこへのリンクも足せる */
function AddNodeDialog({ ask, state, run, close }: { ask: Extract<Ask, { type: "add" }>; state: Snapshot; run: (c: Command) => Promise<boolean>; close: () => void }) {
  const [link, setLink] = useState(false);
  const { graph: { map }, maps } = state;
  return (
    <Dialog title={ask.parentId === null ? "独立したノードを追加" : ask.relation === "flow" ? "続きを追加" : "分岐を追加"} submit="追加" onClose={close}
      onSubmit={(f) => {
        const text = (k: string) => String(f.get(k) ?? "");
        const at = { mapId: map.id, parentId: ask.parentId, relation: ask.relation, title: text("title"), gist: text("gist") };
        return run(link ? { ...at, type: "addLink", toMapId: Number(f.get("toMapId")) } : { ...at, type: "addNode", kind: text("kind") as NodeKind });
      }}>
      {maps.length > 1 && (
        <fieldset>
          <legend>足すもの</legend>
          <label className="check"><input type="radio" name="what" checked={!link} onChange={() => setLink(false)} />ノード</label>
          <label className="check"><input type="radio" name="what" checked={link} onChange={() => setLink(true)} />別のマップへのリンク</label>
        </fieldset>
      )}
      {link && <MapSelect maps={maps} current={map.id} />}
      <label>見出し{link && <> <small>空なら、マップの名前にします</small></>}<input name="title" required={!link} maxLength={200} autoFocus /></label>
      <label>{link ? "メモ" : "要旨"} <small>空のままでもかまいません</small><textarea name="gist" rows={3} /></label>
      {!link && <KindSelect value="claim" />}
    </Dialog>
  );
}

/** 会話マップは名前だけで始める。作るものが決まっていれば、会話マップなしで作業マップを始められる */
function NewMap({ root, mapName, onTalk, onWork, onClose }: { /** いまの置き場 */ root: string; mapName: ReactNode; onTalk: (title: string) => Promise<boolean>; onWork: (wish: string, root: string) => void; onClose: () => void }) {
  const [work, setWork] = useState(false);
  const made = useRef<{ wish: string; root: string } | null>(null);
  const [place, setPlace] = useState(root);
  return (
    <Dialog title="新しいマップ" submit={work ? "次へ" : "作成"} onClose={() => { onClose(); if (made.current) onWork(made.current.wish, made.current.root); }}
      onSubmit={async (f) => {
        if (!work) return onTalk(String(f.get("title")));
        made.current = { wish: String(f.get("wish")), root: place.trim() };
        return true;
      }}>
      <fieldset>
        <legend>種類</legend>
        <label className="check"><input type="radio" name="kind" checked={!work} onChange={() => setWork(false)} />会話マップ <small>考えて、選ぶ</small></label>
        <label className="check"><input type="radio" name="kind" checked={work} onChange={() => setWork(true)} />作業マップ <small>作るものが決まっている</small></label>
      </fieldset>
      {work
        ? (
          <>
            <label>何を作るか <small>守りたいことも書くと、作業の下書きに入ります</small><textarea name="wish" rows={5} required maxLength={20000} autoFocus /></label>
            <RootField value={place} saved={root} onChange={setPlace} />
            <p><small>フォルダの名前は、次の画面で決めます。すでにあるフォルダも、そこで選べます。</small></p>
          </>
        )
        : mapName}
    </Dialog>
  );
}
