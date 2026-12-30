import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ChatState, SplitProposal } from "../types.ts";
import { api, type Target } from "./api.ts";
import { keepDraft, readDraft } from "./drafts.ts";
import { useComposerHeight } from "./useComposerHeight.ts";
import { useDictation } from "./useDictation.ts";

/** target ごとに key を変えて使う */
export function Chat({ target, empty, placeholder, chips = [], pinned, onDone, onProposal }: {
  target: Target; empty: string; placeholder: string; chips?: string[];
  /** 会話を送っても、いつも上に見せておくもの */
  pinned?: ReactNode;
  /** 返答が保存された */
  onDone: () => void;
  onProposal?: (p: SplitProposal, accept: boolean) => Promise<boolean>;
}) {
  const [state, setState] = useState<ChatState | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, show] = useState(() => readDraft(target));
  const setDraft = (text: string) => { keepDraft(target, text); show(text); };
  const voice = useDictation(draft, setDraft, setError);
  const alive = useRef(true);
  const scroll = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const handle = useComposerHeight(box, scroll, draft);
  const done = useRef(onDone);
  done.current = onDone;

  const load = async () => {
    const next = await api.chat(target);
    if (alive.current) setState(next);
    return next;
  };
  useEffect(() => {
    alive.current = true;
    let timer = 0;
    // 別のノードを見ている間に進んだ返答も、開き直せば続きが見える
    const poll = async (waited: boolean) => {
      const next = await load().catch((e: Error) => { if (alive.current) setError(e.message); return null; });
      if (!alive.current || !next) return;
      if (next.partial !== null) timer = window.setTimeout(() => void poll(true), 800);
      else if (waited) done.current();
    };
    void poll(false);
    return () => { alive.current = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const last = state?.messages.at(-1);
  const waiting = sending || (state?.partial ?? null) !== null;
  useLayoutEffect(() => {
    const el = scroll.current;
    if (el && (waiting || last)) el.scrollTop = el.scrollHeight;
  }, [last?.id, state?.partial, waiting, state?.proposal?.id, state?.ruleDrafts]);

  const say = async (text: string | null) => {
    if (waiting) return;
    setError(null);
    setSending(true);
    voice.pause(300);
    if (text !== null) {
      setDraft("");
      setState((s) => s && { ...s, messages: [...s.messages, { id: -Date.now(), role: "user", text }] });
    }
    try {
      await api.say(target, text, (e) => {
        if (e.delta && alive.current) setState((s) => s && { ...s, partial: (s.partial ?? "") + e.delta });
        if (e.done) { if (alive.current) setSending(false); void load().catch(() => {}); done.current(); }
        if (e.settled) void load().catch(() => {});
      });
    } catch (e) {
      if (!alive.current) return;
      await load().catch(() => {});
      setError((e as Error).message);
    } finally {
      if (alive.current) setSending(false);
    }
  };
  const decide = async (p: SplitProposal, accept: boolean) => { if (await onProposal?.(p, accept)) await load(); };
  const decideRules = (accept: boolean) => api.decideRules(target, accept)
    .then((next) => { if (alive.current) setState(next); }, (e: Error) => { if (alive.current) setError(e.message); });
  const chipButtons = chips.map((c) => <button key={c} type="button" disabled={waiting} onClick={() => void say(c)}>{c}</button>);
  const submit = () => { if (draft.trim()) void say(draft.trim()); };

  return (
    <>
      {pinned}
      <div className="scroll" ref={scroll}>
        <div className="chat" aria-live="polite">
          {state && !state.messages.length && !waiting && <p className="hint">{empty}</p>}
          {state?.messages.map((m) => <p key={m.id} className={`msg ${m.role}`}>{m.text}</p>)}
          {waiting && <p className="msg assistant">{state?.partial || <span className="dots">考えています</span>}</p>}
          {state?.proposal && !waiting && onProposal && (
            <section className="proposal" aria-label="切り分けの提案">
              <small>話が育ったので、子ノードに切り分けませんか？</small>
              <b>{state.proposal.title}</b>
              <p>{state.proposal.gist}</p>
              <div className="row">
                <button className="primary" onClick={() => void decide(state.proposal!, true)}>切り分ける</button>
                <button onClick={() => void decide(state.proposal!, false)}>このまま続ける</button>
              </div>
            </section>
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
          {error && <p className="chat-error" role="alert">{error}</p>}
          {!waiting && last?.role === "user" && <button onClick={() => void say(null)}>もう一度答えてもらう</button>}
        </div>
      </div>
      <form className="composer" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="grip" aria-label="入力欄の高さ"
          title="上下に動かすと高さが変わります。ダブルクリックで自動に戻ります" {...handle} />
        {chips.length > 1 && <div className="row">{chipButtons}</div>}
        <textarea ref={box} aria-label="メッセージ" placeholder={voice.ready ? "話してください…" : voice.listening ? "マイクを準備しています…" : placeholder} value={draft} onChange={(e) => { voice.pause(1000); setDraft(e.target.value); }}
          onCompositionStart={() => { voice.composing.current = true; }} onCompositionEnd={() => { voice.composing.current = false; }}
          onKeyDown={(e) => {
            // 日本語の変換を確定する Enter では送らない（Safari は keyCode 229 で届く）
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
            e.preventDefault();
            submit();
          }} />
        <div className="line">
          {/* 1つだけなら行を増やさず、会話の見える範囲を減らさない */}
          {chips.length === 1 && <span className="chip">{chipButtons}</span>}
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
            ? <button type="button" onClick={() => void api.stop(target).catch(() => {})}>停止</button>
            : <button className="primary" disabled={!draft.trim()}>送信</button>}
        </div>
      </form>
    </>
  );
}
