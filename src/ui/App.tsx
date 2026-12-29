import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Command, Snapshot } from "../commands.ts";
import type { Direction, Gap, NodeKind } from "../types.ts";
import { api } from "./api.ts";
import { Dialog } from "./Dialog.tsx";
import { withGhosts } from "./ghosts.ts";
import { MapView, type MapHandle, type MapStatus } from "./MapView.tsx";
import { KindSelect, nameOf, Panel, type Ask, type Tab } from "./Panel.tsx";

const STAGES = [
  { zoom: 0, name: "遠景", note: "大まかな流れ" },
  { zoom: 1, name: "中景", note: "分岐が見える" },
  { zoom: 2, name: "近景", note: "詳細が見える" },
];
const hashMap = () => Number(new URLSearchParams(location.hash.slice(1)).get("map")) || null;

const LAYOUTS: [Direction, string, string][] = [
  ["vertical", "樹形", "上から下へ枝分かれする木"],
  ["list", "一覧", "分岐を字下げして縦に積む"],
  ["horizontal", "横", "左から右へ枝分かれする木"],
];

export function App() {
  const [state, setState] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [linking, setLinking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [direction, setDirection] = useState<Direction>(() =>
    LAYOUTS.find(([d]) => d === localStorage.getItem("fork-talk.direction"))?.[0] ?? "vertical");
  const [status, setStatus] = useState<MapStatus>({ stage: 0, visible: 0 });
  const map = useRef<MapHandle>(null);
  const file = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLDetailsElement>(null);
  const reveal = useRef<number | null>(null);
  const [tab, setTab] = useState<Tab>("node");
  /** スマートフォンの下部シートが開いているか */
  const [sheet, setSheet] = useState(false);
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
      setLinking(false);
      setSelected((cur) => next.nodeId ?? (next.graph.nodes.some((n) => n.id === cur) || next.graph.gaps.some((g) => -g.id === cur) ? cur : null));
      reveal.current = next.nodeId;
      history.replaceState(null, "", `#map=${next.graph.map.id}`);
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

  const fillLabels = useCallback(async (snapshot: Snapshot | null) => {
    if (!snapshot?.graph.nodes.some((n) => !n.label || !n.gist)) return;
    const label = "見出しと要旨を付けています";
    setBusy((b) => [...b, label]);
    try {
      await api.labels(snapshot.graph.map.id);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy((b) => b.filter((x) => x !== label));
    }
  }, [refresh]);

  const run = useCallback((c: Command) => {
    const request = api.run(c);
    if (c.type === "addNode" || c.type === "updateNode" || c.type === "createMap") void request.then(fillLabels, () => {});
    return apply(request);
  }, [apply, fillLabels]);

  useEffect(() => {
    void apply(api.load(hashMap()));
    const onHash = () => void apply(api.load(hashMap()));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [apply]);

  // 追加や切り分けの直後は、そのノードを見せる
  useEffect(() => {
    if (reveal.current !== null) map.current?.show(reveal.current);
    reveal.current = null;
  }, [state]);

  useEffect(() => {
    const close = (e: PointerEvent) => { if (menu.current?.open && !menu.current.contains(e.target as Node)) menu.current.open = false; };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLinking(false);
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z") return;
      // 入力欄では文字の取り消しを優先する
      if ((e.target as HTMLElement).closest("input, textarea, dialog")) return;
      e.preventDefault();
      void apply(e.shiftKey ? api.redo() : api.undo());
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [apply]);

  const shown = useMemo(() => state && withGhosts(state.graph), [state]);
  if (!state || !shown) return error ? <p className="error" role="alert">{error}</p> : null;
  const { graph, maps } = state;
  const node = graph.nodes.find((n) => n.id === selected) ?? null;
  const stage = STAGES[status.stage];

  const pick = (id: number | null) => {
    if (id === null) {
      if (!linking) { setSelected(null); setSheet(false); }
      return;
    }
    if (linking && node) {
      setLinking(false);
      if (id !== node.id) void run({ type: "addMerge", fromId: node.id, toId: id, label: "合流" });
    } else {
      setSelected(id);
      setTab("node");
      setSheet(true);
    }
  };
  const select = (id: number) => { setSelected(id); setTab("node"); map.current?.show(id); };
  const develop = (nodeId: number) => void work("掘り下げています", () =>
    api.branch(nodeId, "この隙間を掘り下げる論点を1〜2個、分岐として出してください。少なくとも1つは question にしてください。"));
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
    if (found.length) { setSelected(-found[0].id); setTab("node"); setSheet(true); reveal.current = -found[0].id; setState((s) => s && { ...s }); }
  };
  const chatDone = () => {
    if (tab === "node") void refresh();
    else void api.load(graph.map.id).then(async (next) => { await refresh(); await fillLabels(next); }, () => {});
  };
  const upload = async (file: File | undefined) => {
    if (!file) return;
    let data: unknown;
    try { data = JSON.parse(await file.text()); } catch { setError("JSON として読めないファイルです"); return; }
    await apply(api.importMap(data));
  };

  return (
    <div className="app">
      <header>
        <h1>Fork Talk</h1>
        <div className="maps">
          <select aria-label="マップ" value={graph.map.id} onChange={(e) => { setSelected(null); void apply(api.load(Number(e.target.value))); }}>
            {maps.map((m) => <option key={m.id} value={m.id}>{m.title}（{m.nodeCount}）</option>)}
          </select>
          <button onClick={() => setAsk({ type: "createMap" })}>＋新しいマップ</button>
          <details className="menu" ref={menu} onClick={(e) => { if ((e.target as HTMLElement).closest(".menu-items")) e.currentTarget.open = false; }}>
            <summary aria-label="マップの操作">…</summary>
            <div className="menu-items">
              <button onClick={() => setAsk({ type: "renameMap" })}>名前を変更</button>
              <a href={`/api/export?map=${graph.map.id}`} download>JSONに書き出す</a>
              <button onClick={() => file.current!.click()}>JSONを読み込む</button>
              <button disabled={maps.length < 2} onClick={() => setAsk({ type: "deleteMap" })}>マップを削除</button>
            </div>
          </details>
          <input ref={file} type="file" accept=".json,application/json" hidden aria-label="読み込むJSON"
            onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ""; }} />
        </div>
        <p className="status" aria-live="polite">
          <span className="stage"><b>{stage.name}</b> {stage.note}</span>
          <span data-testid="count">ノード {graph.nodes.length ? status.visible : 0}/{graph.nodes.length}</span>
        </p>
        <div className="seg" role="group" aria-label="操作の取り消し">
          <button disabled={!state.undo} title={state.undo ?? undefined} onClick={() => void apply(api.undo())}>元に戻す</button>
          <button disabled={!state.redo} title={state.redo ?? undefined} onClick={() => void apply(api.redo())}>やり直す</button>
        </div>
        <button disabled={busy.length > 0 || graph.nodes.length < 2} onClick={() => void findGaps()}>隙間を埋める</button>
        <div className="seg dir" role="group" aria-label="並べ方">
          {LAYOUTS.map(([d, name, note]) => (
            <button key={d} title={note} aria-pressed={direction === d} onClick={() => { localStorage.setItem("fork-talk.direction", d); setDirection(d); }}>
              {name}
            </button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="表示の粒度">
          {STAGES.map((s, i) => (
            <button key={s.name} aria-pressed={status.stage === i} onClick={() => map.current?.zoomTo(s.zoom)}>{s.name}</button>
          ))}
          <button onClick={() => map.current?.fit()}>全体</button>
        </div>
      </header>
      {error && <p className="error" role="alert">{error}<button onClick={() => setError(null)}>閉じる</button></p>}
      {linking && node && <p className="banner">「{nameOf(node)}」の合流先を選んでください<button onClick={() => setLinking(false)}>やめる</button></p>}
      <main>
        {graph.nodes.length
          ? <MapView key={graph.map.id} ref={map} graph={shown} direction={direction} selected={selected} onStatus={setStatus} onSelect={pick} />
          : <div className="empty"><p>このマップにはまだノードがありません。</p><button className="primary" onClick={() => setAsk({ type: "add", parentId: null, relation: "branch" })}>最初のノードを追加</button></div>}
        <Panel {...{ graph, maps, selected, tab, busy, run, develop }} open={sheet} ask={setAsk} link={() => { setLinking(true); setSheet(false); }}
          onTab={(t) => { setTab(t); setSheet(true); }} onClose={() => setSheet(false)} onSelect={select}
          relabel={(id) => void work("見出しと要旨を付けています", () => api.labels(graph.map.id, id))}
          approveGap={(g, d) => void approveGap(g, d)} onChat={chatDone} />
        {(busy.length > 0 || notice) && <p className="toast" role="status">{busy.length ? <span className="dots">{busy.at(-1)}</span> : notice}</p>}
      </main>
      {ask && <AskDialog ask={ask} state={state} run={run} close={() => setAsk(null)}
        branch={(id, text) => void work("続きを作っています", () => api.branch(id, text))} />}
    </div>
  );
}

function AskDialog({ ask, state, run, branch, close }: { branch: (nodeId: number, instruction: string) => void; ask: Ask; state: Snapshot; run: (c: Command) => Promise<boolean>; close: () => void }) {
  const { map } = state.graph;
  const text = (f: FormData, k: string) => String(f.get(k) ?? "");
  const mapName = (value: string) => <label>マップ名<input name="title" required maxLength={100} defaultValue={value} autoFocus /></label>;
  switch (ask.type) {
    case "add":
      return (
        <Dialog title={ask.parentId === null ? "独立したノードを追加" : ask.relation === "flow" ? "続きを追加" : "分岐を追加"} submit="追加" onClose={close}
          onSubmit={(f) => run({ type: "addNode", mapId: map.id, parentId: ask.parentId, relation: ask.relation, title: text(f, "title"), body: text(f, "body"), kind: text(f, "kind") as NodeKind })}>
          <label>見出し<input name="title" required maxLength={200} autoFocus /></label>
          <label>本文<textarea name="body" rows={5} /></label>
          <KindSelect value="claim" />
        </Dialog>
      );
    case "branch":
      return (
        <Dialog title={`「${nameOf(ask.node)}」の続きをAIで作る`} submit="作る" onClose={close} onSubmit={async (f) => { branch(ask.node.id, text(f, "instruction")); return true; }}>
          <label>どんな続きがほしいか <small>空なら、次に考えるべきことを出します</small>
            <textarea name="instruction" rows={3} maxLength={2000} placeholder="例：反対の立場から考えて" autoFocus /></label>
        </Dialog>
      );
    case "deleteNode":
      return (
        <Dialog title={`「${nameOf(ask.node)}」を削除しますか？`} submit="削除" danger onClose={close} onSubmit={() => run({ type: "deleteNode", id: ask.node.id })}>
          <p>このノードだけを消し、続きのノードは手前のノードにつなぎ直します。「元に戻す」で取り消せます。</p>
        </Dialog>
      );
    case "split":
      return (
        <Dialog title="ここから新しいマップへ切り分ける" submit="切り分ける" onClose={close} onSubmit={(f) => run({ type: "splitMap", nodeId: ask.node.id, title: text(f, "title") })}>
          <p>「{nameOf(ask.node)}」とその先のノードを移します。元のマップとの線は切れます。</p>
          {mapName(nameOf(ask.node))}
        </Dialog>
      );
    case "createMap":
      return <Dialog title="新しいマップ" submit="作成" onClose={close} onSubmit={(f) => run({ type: "createMap", title: text(f, "title") })}>{mapName("")}</Dialog>;
    case "renameMap":
      return <Dialog title="マップ名を変更" submit="変更" onClose={close} onSubmit={(f) => run({ type: "renameMap", id: map.id, title: text(f, "title") })}>{mapName(map.title)}</Dialog>;
    case "deleteMap":
      return (
        <Dialog title={`マップ「${map.title}」を削除しますか？`} submit="削除" danger onClose={close} onSubmit={() => run({ type: "deleteMap", id: map.id })}>
          <p>中の{map.nodeCount}ノードも一緒に消えます。「元に戻す」で取り消せます。</p>
        </Dialog>
      );
  }
}
