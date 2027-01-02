import { useEffect, useRef, useState } from "react";
import { clock, NEAR, shiftOf, type Hours } from "../hours.ts";
import { Dialog } from "./Dialog.tsx";

const DAYS = ["日", "月", "火", "水", "木", "金", "土"];
/** 確認を全部通って、開けてある期限（ミリ秒） */
const PASS = "fork-talk.overtime";
/** 帰り支度の勧めを閉じた、その日の終業（ミリ秒） */
const SEEN = "fork-talk.evening";
const stored = (key: string) => Number(localStorage.getItem(key)) || 0;
/** 「続ける」が押せるようになるまでの秒数。勢いで押し進めさせない */
const PAUSE = 5;

export function HoursDialog({ hours, onSave, onClose }: { hours: Hours | null; onSave: (h: Hours | null) => Promise<boolean>; onClose: () => void }) {
  const [on, setOn] = useState(true);
  const [days, setDays] = useState(hours?.days ?? [1, 2, 3, 4, 5]);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog title="勤務時間" submit="保存" onClose={onClose} onSubmit={async (f) => {
      const [start, end] = [String(f.get("start")), String(f.get("end"))];
      if (on && (!days.length || start === end)) { setError(days.length ? "始まりと終わりを、違う時刻にしてください" : "曜日を選んでください"); return false; }
      return onSave(on ? { days, start, end } : null);
    }}>
      <p>終業の{NEAR}分前に帰り支度を勧め、終業のあとは画面を閉じます。どうしてもというときは、確認を重ねれば次の始業まで開けられます。Claude Code の作業は止まりません。</p>
      <label className="check"><input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />勤務時間を決める</label>
      {on && (
        <>
          <div className="days" role="group" aria-label="曜日">
            {[1, 2, 3, 4, 5, 6, 0].map((d) => <label key={d} className="check"><input type="checkbox" checked={days.includes(d)} onChange={(e) => setDays(e.target.checked ? [...days, d].sort() : days.filter((x) => x !== d))} />{DAYS[d]}</label>)}
          </div>
          <label>始業<input type="time" name="start" required defaultValue={hours?.start ?? "09:00"} /></label>
          <label>終業 <small>始業より早い時刻は、翌日とみなします</small><input type="time" name="end" required defaultValue={hours?.end ?? "18:00"} /></label>
        </>
      )}
      {error && <p className="chat-error" role="alert">{error}</p>}
    </Dialog>
  );
}

interface Props {
  hours: Hours; asking: number; reviews: number; running: number; reserved: number; limit: string | null;
  /** 申し送りなどの入力の途中。閉じる画面を重ねない */
  covered: boolean;
  onReview: () => void;
  /** 作業マップを開いていなければ null */
  onHandoff: (() => void) | null;
}

/** 終業が近ければ帰り支度を勧め、過ぎたら画面を閉じる */
export function Evening(p: Props) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(t); }, []);
  const shift = shiftOf(p.hours, now);
  const pass = stored(PASS);
  // 勤務時間を変えて勤務中になったら、その日の終業ではまた閉じる
  useEffect(() => { if (shift.on) localStorage.removeItem(PASS); }, [shift.on]);
  if (shift.on) {
    if (shift.left > NEAR) return null;
    if (stored(SEEN) === shift.end.getTime()) return <p className="evening small" role="status">終業まで、あと{shift.left}分</p>;
    return (
      <p className="evening" role="status">
        <span>あと{shift.left}分で終業です。{p.reviews + p.asking ? `確認待ちが${p.reviews + p.asking}件あります。きょう見るもの、保留やあとでに回すものを分けておきませんか。` : "確認待ちはありません。"}{p.onHandoff && "残りは申し送りにして、Claude Code に任せられます。"}</span>
        {p.reviews + p.asking > 0 && <button onClick={p.onReview}>確認待ちを棚卸しする</button>}
        {p.onHandoff && <button onClick={p.onHandoff}>申し送りを書く</button>}
        <button onClick={() => { localStorage.setItem(SEEN, String(shift.end.getTime())); setNow(new Date()); }}>閉じる</button>
      </p>
    );
  }
  if (pass > now.getTime()) return <p className="evening small" role="status">時間外です。次の始業（{clock(shift.next)}）まで開けてあります</p>;
  return p.covered ? null : <Closed {...p} next={shift.next} onPass={() => { localStorage.setItem(PASS, String(shift.next.getTime())); setNow(new Date()); }} />;
}

/** 終業後の画面。続けるには、確認を1つずつ通る */
function Closed({ asking, reviews, running, reserved, limit, onHandoff, next, onPass }: Props & { next: Date; onPass: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState(0);
  const [wait, setWait] = useState(0);
  const [why, setWhy] = useState("");
  useEffect(() => { ref.current!.showModal(); }, []);
  useEffect(() => {
    if (!wait) return;
    const t = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);
  const to = (s: number) => { setStep(s); setWait(s ? PAUSE : 0); };
  const left = [running && `動いている作業が${running}件`, reserved && `予約が${reserved}件`, asking && `許可待ちが${asking}件`, reviews && `確認待ちが${reviews}件`].filter(Boolean).join("、");
  const steps: [title: string, text: string, go: string][] = [
    ["本当に、いますぐじゃないとだめ？", `次の始業は ${clock(next)} です。確認待ちは、それまで待っていても消えません。`, "いますぐ必要"],
    ["それ、Claude Code に任せられない？", `${onHandoff ? "申し送りを書いておけば" : "作業マップに申し送りを足しておけば"}、休んでいる間に進みます。${limit ? `いまは利用枠の上限なので、${clock(limit)}ごろに始まります。` : ""}`, "自分でやる"],
    ["あしたの自分に、恨まれない？", "ここを通ると、次の始業まで、もう止めません。", "それでも続ける"],
  ];
  const last = step > steps.length;
  return (
    // Esc では閉じない。続けて押されても開け直せるよう、閉じたらすぐ出し直す
    <dialog ref={ref} className="closed" aria-labelledby="closed-title" onCancel={(e) => e.preventDefault()} onClose={() => ref.current?.showModal()}>
      {step === 0 ? (
        <>
          <h2 id="closed-title">きょうはここまで。お疲れさまでした</h2>
          <p>次の始業は {clock(next)} です。{left && `${left}あります。`}{running + reserved > 0 && "Claude Code の作業は、このまま進みます。"}</p>
          <div className="actions">
            <button onClick={() => to(1)}>まだやることがある</button>
            {onHandoff && <button className="primary" onClick={onHandoff}>申し送りを書く</button>}
          </div>
        </>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); if (wait) return; if (last) onPass(); else to(step + 1); }}>
          <h2 id="closed-title">{last ? "いますぐ必要な理由を書いてください" : steps[step - 1][0]}</h2>
          <p>{last ? "10文字以上で。どこにも残りません。" : steps[step - 1][1]}</p>
          {last && <textarea aria-label="理由" rows={2} value={why} onChange={(e) => setWhy(e.target.value)} autoFocus />}
          <div className="actions">
            <button disabled={wait > 0 || (last && why.trim().length < 10)}>{last ? "次の始業まで開ける" : steps[step - 1][2]}{wait > 0 && `（${wait}）`}</button>
            {step === 2 && onHandoff && <button type="button" onClick={onHandoff}>申し送りを書く</button>}
            <button type="button" className="primary" onClick={() => to(0)}>きょうはやめる</button>
          </div>
        </form>
      )}
    </dialog>
  );
}
