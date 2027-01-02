import { PRIORITY_MAX } from "../src/types.ts";
import type { Db } from "./db.ts";
import { UserError } from "./execute.ts";
import { read, write } from "./resume.ts";
import { waitingNodes } from "./work.ts";

/** マップの番号は、消したあとで使い回されることがある。作った日時も控え、別のマップが優先を引き継がないようにする */
interface Mark { id: number; created: string }

/** 優先するマップ。選んだ順。消したマップは数えず、「元に戻す」で戻れば優先も戻る */
const marks = (db: Db) => ((read(db, "priority") ?? []) as Mark[])
  .filter((m) => db.prepare("SELECT 1 FROM maps WHERE id = ? AND created_at = ?").get(m.id, m.created)).slice(0, PRIORITY_MAX);
export const priorityMaps = (db: Db) => marks(db).map((m) => m.id);

export function setPriority(db: Db, mapId: number, on: boolean) {
  const created = db.prepare("SELECT created_at FROM maps WHERE id = ?").pluck().get(mapId) as string | undefined;
  if (created === undefined) throw new UserError("マップが見つかりません");
  const rest = marks(db).filter((m) => m.id !== mapId);
  if (on && rest.length >= PRIORITY_MAX) throw new UserError(`優先にできるマップは${PRIORITY_MAX}つまでです。どれかを外してから選んでください`);
  write(db, "priority", on ? [...rest, { id: mapId, created }] : rest);
}

/** 開くマップの指定がないときに見せるマップ。優先のうち確認待ちの多いもの。同じ数なら先に選んだもの。優先がなければ先頭のマップ */
export function firstMap(db: Db): number {
  const ids = priorityMaps(db);
  if (!ids.length) return db.prepare("SELECT min(id) FROM maps").pluck().get() as number;
  const waiting = waitingNodes(db);
  const count = (id: number) => waiting.filter((w) => w.mapId === id).length;
  return ids.reduce((best, id) => (count(id) > count(best) ? id : best));
}
