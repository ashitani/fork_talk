import { z } from "zod";

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "時刻を入れてください");
/** 勤務時間。days は曜日（0が日曜）。終わりが始まりより早ければ、翌日の時刻とみなす */
export const Hours = z.object({ days: z.array(z.number().int().min(0).max(6)).min(1, "曜日を選んでください"), start: time, end: time })
  .refine((h) => h.start !== h.end, "始まりと終わりを、違う時刻にしてください");
export type Hours = z.infer<typeof Hours>;

/** 終業の何分前から、帰り支度を勧めるか */
export const NEAR = 30;

function shift(h: Hours, now: Date, offset: number): { start: Date; end: Date } | null {
  const at = (t: string, days: number) => { const [hh, mm] = t.split(":").map(Number); return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hh, mm); };
  const start = at(h.start, offset);
  return h.days.includes(start.getDay()) ? { start, end: at(h.end, offset + (h.end <= h.start ? 1 : 0)) } : null;
}
/** いま勤務中か。left は終業までの分（切り上げ）、next は次の始業 */
export function shiftOf(h: Hours, now: Date): { on: true; left: number; end: Date } | { on: false; next: Date } {
  for (const offset of [-1, 0]) {
    const s = shift(h, now, offset);
    if (s && s.start <= now && now < s.end) return { on: true, left: Math.ceil((s.end.getTime() - now.getTime()) / 60_000), end: s.end };
  }
  for (let offset = 0; ; offset++) {
    const s = shift(h, now, offset);
    if (s && s.start > now) return { on: false, next: s.start };
  }
}

/** 近い時刻は「16:20」、きょうでなければ日付も付ける */
export function clock(at: string | Date, now = new Date()): string {
  const d = new Date(at);
  const t = d.toLocaleTimeString("ja-JP", { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === now.toDateString() ? t : `${d.toLocaleDateString("ja-JP", { month: "numeric", day: "numeric", weekday: "short" })} ${t}`;
}
/** 日時の入力欄（datetime-local）に入れる形。この形は new Date() でそのまま読める */
export function dateInput(at: string | Date): string {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}
/** 「HH:MM」が次に来る時刻 */
export function nextTime(t: string, now = new Date()): Date {
  const [hh, mm] = t.split(":").map(Number);
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm);
  if (d <= now) d.setDate(d.getDate() + 1);
  return d;
}
