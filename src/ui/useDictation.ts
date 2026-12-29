import { useEffect, useRef, useState } from "react";
import { explainSilence, listMics, openMic, saveMic, savedMic, type Device, type Mic } from "./mic.ts";

/** ブラウザ内蔵の音声認識のうち、使う部分だけの型 */
interface Recognition {
  lang: string; continuous: boolean; interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  /** 音声トラックを渡せないブラウザは引数を無視し、自分の選んだマイクを使う */
  start(track?: MediaStreamTrack): void; stop(): void; abort(): void;
}
type Maker = new () => Recognition;
const find = (): Maker | undefined => {
  const w = window as unknown as { SpeechRecognition?: Maker; webkitSpeechRecognition?: Maker };
  // マイクは https か、この Mac 自身（127.0.0.1）でしか使えない
  return window.isSecureContext ? (w.SpeechRecognition ?? w.webkitSpeechRecognition) : undefined;
};

/** これだけ待っても文字が出なければ、理由を伝える */
const PATIENCE = 6000;

/** 音声入力がオンか。ノードを移っても読み込み直しても続くが、タブを閉じれば消える（次に開いたとき勝手に録音を始めない） */
const ON = "fork-talk-voice";
const isOn = () => { try { return sessionStorage.getItem(ON) === "1"; } catch { return false; } };
const setOn = (on: boolean) => { try { if (on) sessionStorage.setItem(ON, "1"); else sessionStorage.removeItem(ON); } catch { /* 続かないだけ */ } };

const ERRORS: Record<string, string> = {
  "not-allowed": "マイクの使用が許可されていません。ブラウザとmacOSの設定で許可してください",
  "service-not-allowed": "このブラウザでは音声認識が許可されていません。macOSの「音声入力」がオンか確かめてください",
  "audio-capture": "マイクが見つかりません",
  network: "音声認識のサービスに接続できません",
};

/** 話した内容を、始めた時点の文章の後ろへ足していく。送信はしない */
export function useDictation(text: string, setText: (t: string) => void, onError: (message: string | null) => void) {
  const [phase, setPhase] = useState<"off" | "opening" | "on">("off");
  const [devices, setDevices] = useState<Device[]>([]);
  const [chosen, setChosen] = useState(savedMic);
  const [using, setUsing] = useState("");
  /** マイクを開いている間に取り消されたかを見分ける番号 */
  const turn = useRef(0);
  const session = useRef<Recognition | null>(null);
  const [level, setLevel] = useState(0);
  const mic = useRef<Mic | null>(null);
  const patience = useRef(0);
  const stopping = useRef(false);
  const resume = useRef(0);
  const composing = useRef(false);
  /** 聞き取り全体の終わり。つなぎ直しでは呼ばない */
  const finish = () => {
    turn.current++;
    session.current = null;
    clearTimeout(patience.current);
    clearTimeout(resume.current);
    mic.current?.stop();
    mic.current = null;
    setLevel(0);
    setPhase("off");
  };
  const latest = useRef({ text, setText, onError });
  latest.current = { text, setText, onError };

  const cancel = () => {
    const r = session.current;
    finish();
    r?.abort();
  };
  useEffect(() => {
    if (isOn() && find()) void begin(false);
    return cancel;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** ここまでの聞き取りを捨て、マイクは開いたまま、少し後に今の文章の続きから聞き直す。送信や手での編集のときに使う */
  const pause = (ms: number) => {
    if (!mic.current || stopping.current) return cancel();
    const r = session.current;
    session.current = null;
    r?.abort();
    clearTimeout(resume.current);
    const again = () => {
      // 日本語の変換中に文字を足すと、変換が壊れる
      if (composing.current) resume.current = window.setTimeout(again, 300);
      else listen();
    };
    resume.current = window.setTimeout(again, ms);
  };

  const listen = () => {
    const Maker = find();
    if (!Maker) return;
    const r = new Maker();
    const base = latest.current.text;
    const began = Date.now();
    let failed = false;
    r.lang = "ja-JP";
    r.continuous = true;
    r.interimResults = true;
    r.onresult = (e) => {
      if (session.current !== r) return;
      const heard = Array.from(e.results, (x) => x[0].transcript).join("");
      if (!heard) return; // 空の結果しか返らないことがある
      clearTimeout(patience.current);
      latest.current.onError(null);
      latest.current.setText(base + heard);
    };
    r.onerror = (e) => {
      if (session.current !== r || e.error === "no-speech" || e.error === "aborted") return;
      failed = true;
      setOn(false);
      latest.current.onError(ERRORS[e.error] ?? `音声を認識できませんでした（${e.error}）`);
    };
    r.onend = () => {
      if (session.current !== r) return;
      // 考えている間の沈黙でブラウザが切ったら、つなぎ直して聞き続ける
      if (!failed && !stopping.current && Date.now() - began > 1000) listen();
      else finish();
    };
    session.current = r;
    try {
      r.start(mic.current?.track);
      setPhase("on");
    } catch {
      finish();
    }
  };
  /** asked = 本人がボタンを押した。自動で始めたときは、黙っていても故障とはみなさない */
  const begin = async (asked: boolean) => {
    const mine = ++turn.current;
    stopping.current = false;
    setPhase("opening");
    try {
      const opened = await openMic(savedMic(), setLevel);
      if (turn.current !== mine) return opened.stop();
      mic.current = opened;
      setUsing(opened.device);
      // 名前は、マイクの使用が許可されてから読めるようになる
      void listMics().then(setDevices, () => {});
    } catch (e) {
      if (turn.current !== mine) return;
      finish();
      setOn(false);
      const name = (e as Error).name;
      latest.current.onError(name === "NotAllowedError" ? ERRORS["not-allowed"] : name === "NotFoundError" ? ERRORS["audio-capture"] : `マイクを開けませんでした（${name}）`);
      return;
    }
    if (asked) patience.current = window.setTimeout(() => { if (mic.current) latest.current.onError(explainSilence(mic.current)); }, PATIENCE);
    listen();
  };
  const choose = (id: string) => {
    saveMic(id);
    setChosen(id);
    latest.current.onError(null);
    if (phase === "off") return;
    cancel();
    void begin(true);
  };
  const toggle = () => {
    setOn(phase === "off");
    if (phase === "off") void begin(true);
    else if (!session.current) cancel();
    else {
      stopping.current = true;
      session.current.stop(); // 最後のひと言が確定するのを待って終わる
    }
  };
  return { supported: find() !== undefined, listening: phase !== "off", ready: phase === "on", level, devices, chosen, using, choose, toggle, pause, composing };
}
