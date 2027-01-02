import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { COMPARE, MISSING, WIDEN, compareText, type ChatState, type Model } from "../types.ts";
import { clock, dateInput } from "../hours.ts";
import { api } from "./api.ts";
import { keepDraft, readDraft } from "./drafts.ts";
import { useComposerHeight } from "./useComposerHeight.ts";
import { useDictation } from "./useDictation.ts";
import { ModelSelect } from "./Work.tsx";

/** チャットから地図を変えたときの返事に入る言葉。server/ai.ts の editReply が書く */
const EDITED = "実行した操作：";

/** nodeId ごとに key を変えて使う */
export function Chat({ nodeId, working, turn, pinned, stars, onSay, onDone, onLeave }: {
  nodeId: number;
  /** 作業マップのノード */
  working: boolean;
  /** 外からこのノードに話しかけたり、始まったりすると変わる印 */
  turn: string;
  /** 見比べを誘う、注目したノードの見出し。誘わないときは空 */
  stars: string[];
  /** 何か話した */
  onSay: () => void;
  /** 会話を送っても、いつも上に見せておくもの */
  pinned?: ReactNode;
  /** 返答が保存された */
  onDone: () => void;
  /** ここで話したあと、別のノードへ移った */
  onLeave: () => void;
}) {
  const [state, setState] = useState<ChatState | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, show] = useState(() => readDraft(nodeId));
  const setDraft = (text: string) => { keepDraft(nodeId, text); show(text); };
  const voice = useDictation(draft, setDraft, setError);
  const alive = useRef(true);
  const scroll = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const handle = useComposerHeight(box, scroll, draft);
  const done = useRef(onDone);
  done.current = onDone;
  const talked = useRef(false);
  const leave = useRef(onLeave);
  leave.current = onLeave;

  const load = async () => {
    const next = await api.chat(nodeId);
    if (alive.current) setState(next);
    return next;
  };
  const timer = useRef(0);
  // 別のノードを見ている間に進んだ返答も、開き直せば続きが見える
  const poll = async (waited: boolean) => {
    const next = await load().catch((e: Error) => { if (alive.current) setError(e.message); return null; });
    if (!alive.current) return;
    // サーバーが起動し直している間も、続きを待つ
    if (!next) { if (waited && working) timer.current = window.setTimeout(() => void poll(true), 1500); return; }
    setError(null);
    if (next.partial !== null) timer.current = window.setTimeout(() => void poll(true), 800);
    else if (waited) done.current();
  };
  useEffect(() => {
    alive.current = true;
    void poll(false);
    return () => { alive.current = false; clearTimeout(timer.current); if (talked.current) leave.current(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const first = useRef(turn);
  useEffect(() => {
    if (first.current === turn || !working || sending) return;
    first.current = turn;
    clearTimeout(timer.current);
    void poll(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turn, working, sending]);

  const last = state?.messages.at(-1);
  const waiting = sending || (state?.partial ?? null) !== null;
  useLayoutEffect(() => {
    const el = scroll.current;
    if (el && (waiting || last || stars.length)) el.scrollTop = el.scrollHeight;
  }, [last?.id, state?.partial, waiting, state?.suggestion, state?.ruleDrafts, stars.length]);

  // 許可の問い合わせは、返事を受け取っている最中に届く
  useEffect(() => {
    if (!working || !sending) return;
    const t = setInterval(() => void api.chat(nodeId).then(({ asks }) => { if (alive.current) setState((s) => s && { ...s, asks }); }, () => {}), 1000);
    return () => clearInterval(t);
  }, [working, sending, nodeId]);
  const permit = (key: string, allow: boolean) => {
    setState((s) => s && { ...s, asks: s.asks.filter((a) => a.key !== key) });
    void api.permit(key, allow).catch((e: Error) => { if (alive.current) setError(e.message); });
  };

  const say = async (text: string | null) => {
    if (waiting) return;
    setError(null);
    setSending(true);
    voice.pause(300);
    talked.current = true;
    onSay();
    if (text !== null) {
      setDraft("");
      setState((s) => s && { ...s, denied: [], since: Date.now(), messages: [...s.messages, { id: -Date.now(), role: "user", text }] });
    }
    try {
      await api.say(nodeId, text, (e) => {
        if (e.delta && alive.current) setState((s) => s && { ...s, partial: (s.partial ?? "") + e.delta });
        if (e.done) { if (alive.current) setSending(false); void load().catch(() => {}); done.current(); }
      });
    } catch (e) {
      if (!alive.current) return;
      let next = await load().catch(() => null);
      // サーバーが起動し直しているだけかもしれないので、少し待つ
      for (let i = 0; working && !next && i < 15 && alive.current; i++) { await new Promise((r) => setTimeout(r, 1000)); next = await load().catch(() => null); }
      // 長い作業の途中でつながりだけが切れた。作業は続いているので、続きを追う
      if (next && next.partial !== null) { void poll(true); return; }
      setError((e as Error).message);
    } finally {
      if (alive.current) setSending(false);
    }
  };
  const suggestion = state?.suggestion;
  const decideRules = (accept: boolean) => api.decideRules(nodeId, accept)
    .then((next) => { if (alive.current) setState(next); }, (e: Error) => { if (alive.current) setError(e.message); });
  const unreserve = () => api.unreserve(nodeId).then((next) => { if (alive.current) setState(next); done.current(); }, (e: Error) => { if (alive.current) setError(e.message); });
  const move = (at: string | null) => api.moveReservation(nodeId, at).then((next) => { if (alive.current) { setState(next); setError(null); setMoving(false); } done.current(); }, (e: Error) => { if (alive.current) setError(e.message); });
  const keep = (on: boolean) => api.keep(nodeId, on).then((next) => { if (alive.current) setState(next); }, (e: Error) => { if (alive.current) setError(e.message); });
  const pick = (model: Model) => void api.pickModel(nodeId, model).then((next) => { if (alive.current) setState(next); }, (e: Error) => { if (alive.current) setError(e.message); });
  const long = state?.handover;
  // 開いたまま間が空いたときも、時刻が来たら知らせる
  const [, tick] = useState(0);
  useEffect(() => {
    const wait = long ? Date.parse(long.at) - Date.now() : 0;
    if (wait <= 0) return;
    const t = setTimeout(() => tick((n) => n + 1), wait + 100);
    return () => clearTimeout(t);
  }, [long?.at]);
  const [reserving, setReserving] = useState(false);
  /** 予約の日時を選んでいる */
  const [moving, setMoving] = useState(false);
  useEffect(() => { if (!state?.resumeAt) setMoving(false); }, [state?.resumeAt]);
  const reserve = async () => {
    const text = draft.trim();
    if (!text || reserving) return;
    setError(null);
    setReserving(true);
    voice.pause(300);
    try {
      const next = await api.reserve(nodeId, text);
      if (readDraft(nodeId).trim() === text) setDraft("");
      if (alive.current) setState(next);
      done.current();
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    } finally {
      if (alive.current) setReserving(false);
    }
  };
  const submit = () => { if (draft.trim() && !reserving) void say(draft.trim()); };

  return (
    <>
      {pinned}
      <div className="scroll" ref={scroll}>
        <div className="chat" aria-live="polite">
          {state && !state.messages.length && !waiting && <p className="hint">{working ? "作業フォルダの Claude Code と話せます。「作って」と頼めば作り、「ここまでの話で作業を書き直して」のように、地図の変更も頼めます。" : "このノードの話題について、AIと会話できます。「今の話を2つの枝にして」のように、地図の変更も頼めます。地図全体の話は、一番上のノードでどうぞ。"}</p>}
          {state?.messages.map((m) => (
            <Fragment key={m.id}>
              {state.handed.includes(m.id) && <p className="handed" title="前の会話が長くなったので、やりとりだけを引き継いで始めました">ここから新しい会話</p>}
              <p className={`msg ${m.role}`}>{m.text}</p>
            </Fragment>
          ))}
          {waiting && !(working && !state?.partial) && <p className="msg assistant">{state?.partial || <span className="dots">考えています</span>}</p>}
          {stars.length > 1 && !waiting && (
            <p className="suggestion" role="group" aria-label="注目したノード">
              注目の{stars.length}つを{COMPARE.map(([name, end]) => <button key={name} title={stars.join("\n")} onClick={() => void say(compareText(stars, end))}>{name}</button>)}
            </p>
          )}
          {suggestion && !waiting && stars.length < 2 && (
            <p className="suggestion">
              {suggestion.kind === "split"
                ? <>いくつか選択肢が出てきました。<button title={suggestion.items.join("\n")} onClick={() => void say(`いま出てきた${suggestion.items.map((x) => `「${x}」`).join("")}を、それぞれノードに分けて`)}>ノードに分ける</button><small>{suggestion.items.join("／")}</small></>
                : <>別の方向の話も持ってこられます。<button onClick={() => void say(WIDEN)}>話を広げる</button></>}
            </p>
          )}
          {state && state.ruleDrafts.length > 0 && !waiting && (
            <section className="proposal" aria-label="ルールの案">
              <small>マップ作りのルールの案です。入れると、すべてのマップで使われます。</small>
              {state.ruleDrafts.map((d) => (
                <div key={d.text} className="rule">
                  <b>{d.replaces === null ? "追加" : "書き直し"}</b>
                  {d.replaces !== null && <del>{d.replaces}</del>}
                  <span>{d.text}</span>
                </div>
              ))}
              <div className="row">
                <button className="primary" onClick={() => void decideRules(true)}>ルールに入れる</button>
                <button onClick={() => void decideRules(false)}>見送る</button>
              </div>
            </section>
          )}
          {last?.role === "assistant" && last.text.includes(EDITED) && !working && !state?.ruleDrafts.length && !waiting && (
            <p className="suggestion"><button title="ここまでの直し方から、マップ作りのルールの案を作ります" onClick={() => void say("今の指摘をルールに足して")}>今の指摘をルールに足す</button></p>
          )}
          {!waiting && state?.denied.map((d) => (
            <section key={d.detail} className="proposal" aria-label="断られた操作">
              <small>Claude Codeの自動判定が断った操作です。</small>
              <pre>{d.detail}</pre>
              <div className="row"><button onClick={() => void say(`次の操作を許可します。続けてください。\n\n${d.tool}\n${d.detail}`)}>許可して続けてもらう</button></div>
            </section>
          ))}
          {error && <p className="chat-error" role="alert">{error}</p>}
          {!waiting && last?.role === "user" && !state?.resumeAt && <button onClick={() => void say(null)}>もう一度答えてもらう</button>}
        </div>
      </div>
      {state?.asks.map((a) => (
        <section key={a.key} className="permit" role="alertdialog" aria-label="許可の確認">
          <b>{a.tool === "Bash" ? "このコマンドを動かしていいですか？" : `${a.tool} を使っていいですか？`}</b>
          {a.note && <span>{a.note}</span>}
          <pre tabIndex={0}>{a.detail}</pre>
          <div className="row">
            <button className="primary" onClick={() => permit(a.key, true)}>許可する</button>
            <button onClick={() => permit(a.key, false)}>断る</button>
          </div>
        </section>
      ))}
      {working && waiting && !state?.asks.length && <Running since={state?.since ?? null} partial={state?.partial ?? ""} />}
      {!waiting && state?.resumeAt ? (
        <div className="reserved-bar" role="status" aria-label="予約">
          <span title={state.nightly ? "0時を過ぎて、最初に利用枠が戻った5分後です。枠の使い方で、時刻は動くことがあります" : undefined}>{new Date(state.resumeAt) > new Date() ? `${state.limit ? "利用枠の上限です。" : ""}${clock(state.resumeAt)}ごろ、ひとりでに始めます` : "順番が来たら、ひとりでに始めます"}</span>
          <button title={state.limit ? "追加の利用を有効にしたなど、もう使えるときに" : undefined} onClick={() => void say(null)}>いま始める</button>
          <button aria-expanded={moving} onClick={() => setMoving(!moving)}>日時を変える</button>
          <button onClick={() => void unreserve()}>予約をやめる</button>
          {moving && (
            <form onSubmit={(e) => { e.preventDefault(); void move(new Date(String(new FormData(e.currentTarget).get("at"))).toISOString()); }}>
              <input type="datetime-local" name="at" aria-label="始める日時" required autoFocus defaultValue={dateInput(state.resumeAt)} />
              <button>決める</button>
              {!state.nightly && <button type="button" title="0時を過ぎて、最初に利用枠が戻った5分後に始めます" onClick={() => void move(null)}>夜にまかせる</button>}
            </form>
          )}
        </div>
      ) : !waiting && working && state?.limit && <div className="reserved-bar" role="status" aria-label="予約"><span>利用枠の上限です。送ると、{clock(state.limit)}ごろに始めます</span></div>}
      {!waiting && long && (state?.resumeAt || (draft.trim() && Date.parse(long.at) <= Date.now())) && (
        <div className="reserved-bar" role="status" aria-label="会話の引き継ぎ">
          <span>{long.keep ? `前の会話のまま続けます。約${Math.round(long.tokens / 10_000)}万トークンを読み直します` : "前の会話が長いので、やりとりを引き継いで新しい会話で始めます"}</span>
          <button title={long.keep ? undefined : "前に読んだファイルの中身まで覚えたまま続けます。利用枠は多く使います"} onClick={() => void keep(!long.keep)}>{long.keep ? "新しい会話にする" : "前の会話のまま続ける"}</button>
        </div>
      )}
      <form className="composer" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="grip" aria-label="入力欄の高さ"
          title="上下に動かすと高さが変わります。ダブルクリックで自動に戻ります" {...handle} />
        <textarea ref={box} aria-label="メッセージ" placeholder={voice.ready ? "話してください…" : voice.listening ? "マイクを準備しています…" : working ? "Claude Codeに話す" : "このノードについて話す"} value={draft} onChange={(e) => { voice.pause(1000); setDraft(e.target.value); }}
          onCompositionStart={() => { voice.composing.current = true; }} onCompositionEnd={() => { voice.composing.current = false; }}
          onKeyDown={(e) => {
            // 日本語の変換を確定する Enter では送らない（Safari は keyCode 229 で届く）
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
            e.preventDefault();
            submit();
          }} />
        <div className="line">
          <button className="chip" type="button" disabled={waiting} title={working ? "完成の姿と照らして、足りない作業を挙げてもらいます" : undefined} onClick={() => void say(working ? MISSING : WIDEN)}>{working ? "抜けを探す" : WIDEN}</button>
          {working && state && <ModelSelect value={state.model} disabled={waiting} onChange={pick} />}
          {voice.devices.length > 0 && (
            <label className="mics">マイク
              <select aria-label="マイク" value={voice.devices.some((d) => d.id === voice.chosen) ? voice.chosen : ""} onChange={(e) => voice.choose(e.target.value)}>
                <option value="">自動{voice.chosen === "" && voice.using ? `（${voice.using}）` : "（macOSの設定）"}</option>
                {voice.devices.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
              </select>
            </label>
          )}
          {voice.supported && (
            <button type="button" className={`mic ${voice.listening ? "on" : ""}`} aria-label="音声入力" aria-pressed={voice.listening}
              title={voice.listening ? "音声入力を終える" : "音声で入力する"} onClick={() => { setError(null); voice.toggle(); }}
              style={voice.listening ? { boxShadow: `0 0 0 ${Math.min(10, Math.round(voice.level * 24))}px color-mix(in srgb, var(--danger) 35%, transparent)` } : undefined}>
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                <rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" />
              </svg>
            </button>
          )}
          {waiting
            ? <button type="button" onClick={() => void api.stop(nodeId).catch(() => {})}>停止</button>
            : <>
                {working && <button type="button" disabled={!draft.trim() || reserving} title="いまは始めず、0時を過ぎて最初に利用枠が戻った5分後に始めます。日時はあとで変えられます" onClick={() => void reserve()}>予約</button>}
                <button className="primary" disabled={!draft.trim() || reserving}>送信</button>
              </>}
        </div>
      </form>
    </>
  );
}

/** Claude Code が動いている間、入力欄のすぐ上に出し続ける。長い作業でも、止まっていないと分かるように */
function Running({ since, partial }: { since: number | null; partial: string }) {
  const [began] = useState(() => Date.now());
  const [now, setNow] = useState(began);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const sec = Math.max(0, Math.floor((now - (since ?? began)) / 1000));
  const step = partial.split("\n").findLast((l) => l.startsWith("・"))?.slice(1);
  return (
    <div className="running-bar" role="status" aria-label="Claude Codeの様子">
      <i className="spin" />
      <b>{step ? "作業しています" : "考えています"}</b>
      <time>{sec >= 60 && `${Math.floor(sec / 60)}分`}{sec % 60}秒</time>
      {step && <span title={step}>{step}</span>}
    </div>
  );
}
