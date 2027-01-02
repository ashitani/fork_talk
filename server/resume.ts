import { Hours, nextTime } from "../src/hours.ts";
import type { Db } from "./db.ts";

/**
 * 利用枠の上限で止まった作業と、時刻を決めて頼まれた作業の予約。時刻が来たら ai.ts の startDue が始める。
 * 予約はノードごとに1つ。頼む言葉は持たず、そのノードの、まだ返事のない最後の発言に答え直す。日時はすべて UTC の ISO 形式。
 */
/** settings の表の読み書き */
export const read = (db: Db, key: string): unknown => {
  const v = db.prepare("SELECT value FROM settings WHERE key = ?").pluck().get(key) as string | undefined;
  return v === undefined ? null : JSON.parse(v);
};
export const write = (db: Db, key: string, value: unknown) => void (value === null
  ? db.prepare("DELETE FROM settings WHERE key = ?").run(key)
  : db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value)));

export const readHours = (db: Db) => Hours.nullable().catch(null).parse(read(db, "hours"));
export const writeHours = (db: Db, h: Hours | null) => write(db, "hours", h);

interface Limit { until: string; /** 気づいた時刻（ミリ秒） */ noted: number }
/** 枠が戻る時刻。いま上限でなければ null */
export function limitNow(db: Db): string | null {
  const l = read(db, "limit") as Limit | null;
  return l && Date.parse(l.until) > Date.now() ? l.until : null;
}
/** 上限に当たった。先に予約してあった分も、枠が戻ってからにする */
export function noteLimit(db: Db, until: string) {
  write(db, "limit", { until, noted: Date.now() } satisfies Limit);
  db.prepare("UPDATE resumes SET at = ? WHERE at < ?").run(until, until);
}
/** since に始めた返事が最後まで届いた。上限に気づいたあとに始めたものなら、もう使える */
export function clearLimit(db: Db, since: number) {
  const l = read(db, "limit") as Limit | null;
  if (l && since > l.noted) write(db, "limit", null);
}

/** night は、日時を決めずに夜へまかせた予約の、その夜の0時 */
export const reserve = (db: Db, nodeId: number, at: string, night: string | null = null) => void db.prepare("INSERT INTO resumes (node_id, at, night) VALUES (?, ?, ?) ON CONFLICT (node_id) DO UPDATE SET at = excluded.at, night = excluded.night").run(nodeId, at, night);
export const unreserve = (db: Db, nodeId: number) => void db.prepare("DELETE FROM resumes WHERE node_id = ?").run(nodeId);
export const reservedAt = (db: Db, nodeId: number) => (db.prepare("SELECT at FROM resumes WHERE node_id = ?").pluck().get(nodeId) as string | undefined) ?? null;
export const isNightly = (db: Db, nodeId: number) => db.prepare("SELECT 1 FROM resumes WHERE node_id = ? AND night IS NOT NULL").get(nodeId) !== undefined;
/** 夜にまかせた予約の時刻を決め直す。待っていた枠がもう戻ったものは、次の枠まで延びてしまわないよう動かさない */
export function retime(db: Db, when: (night: string) => string, now = Date.now()) {
  const limit = limitNow(db) ?? "";
  for (const r of db.prepare("SELECT node_id AS nodeId, at, night FROM resumes WHERE night IS NOT NULL").all() as { nodeId: number; at: string; night: string }[]) {
    if (Date.parse(r.at) - AFTER_RESET <= now) continue;
    const at = when(r.night);
    reserve(db, r.nodeId, limit > at ? limit : at, r.night);
  }
}
/** 夜にまかせた予約を、枠が戻ってから始めるまでの間 */
export const AFTER_RESET = 5 * 60_000;
/** 始まる順の、すべての予約 */
export const reservations = (db: Db) => db.prepare("SELECT r.node_id AS nodeId, n.map_id AS mapId, r.at FROM resumes r JOIN nodes n ON n.id = r.node_id ORDER BY r.at, r.id").all() as { nodeId: number; mapId: number; at: string }[];

/** claude が出力に混ぜる、利用枠の知らせ。追加の利用で続けられる間は、上限でも止まらない */
export interface RateInfo { status?: string; resetsAt?: number; isUsingOverage?: boolean }
/** エラーが利用枠の上限なら、再開してよい時刻。戻る時刻が読めなければ1時間後。ぎりぎりでまた当たらないよう1分置く */
export function limitUntil(text: string, info: RateInfo | null, now = new Date()): string | null {
  const rejected = info?.status === "rejected" && !info.isUsingOverage;
  if (!rejected && !/hit your [^\n]*\blimit\b|usage limit reached|out of (extra )?usage/i.test(text)) return null;
  const told = info?.status === "rejected" && info.resetsAt ? info.resetsAt * 1000 : 0;
  const at = told > now.getTime() ? told : spoken(text, now) ?? now.getTime() + 60 * 60_000;
  return new Date(at + 60_000).toISOString();
}
/** 「resets 4:20pm」。日付の付いた長い先のものは読まず、あとで試し直す */
function spoken(text: string, now: Date): number | null {
  const m = /resets (?:at )?(\d{1,2})(?::(\d{2}))?\s*([ap])m/i.exec(text);
  if (!m) return null;
  const hour = (Number(m[1]) % 12) + (m[3].toLowerCase() === "p" ? 12 : 0);
  return nextTime(`${hour}:${m[2] ?? "00"}`, now).getTime();
}
