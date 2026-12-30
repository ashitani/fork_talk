import type { Db } from "./db.ts";

/**
 * 要旨の控え。自動の書き直しは「元に戻す」に混ぜず、直前の要旨をここに持って、パネルのボタンで戻せるようにする。
 * 混ぜると、本人の操作を戻すつもりで要旨が戻ったり、やり直しが消えたりするため。
 */
interface Row { upto: number; hand: string | null; auto: string | null; prev: string | null }

/** 前に要旨へ入れてから、本人がこの回数話すまでは書き直さない */
const REST = 3;

const rowOf = (db: Db, id: number) => db.prepare("SELECT upto, hand, auto, prev FROM gists WHERE node_id = ?").get(id) as Row | undefined;
const gistOf = (db: Db, id: number) => db.prepare("SELECT gist FROM nodes WHERE id = ?").pluck().get(id) as string | undefined;
export const lastSaid = (db: Db, id: number) => db.prepare("SELECT coalesce(max(id), 0) FROM messages WHERE node_id = ?").pluck().get(id) as number;

function put(db: Db, id: number, row: Partial<Row>) {
  const now = { ...(rowOf(db, id) ?? { upto: 0, hand: null, auto: null, prev: null }), ...row };
  db.prepare("INSERT OR REPLACE INTO gists (node_id, upto, hand, auto, prev) VALUES (?, ?, ?, ?, ?)").run(id, now.upto, now.hand, now.auto, now.prev);
}

/** 画面で要旨を書いた。空にしたら、自動に任せる */
export const wroteByHand = (db: Db, id: number) => put(db, id, { hand: gistOf(db, id) || null });
/** 頼まれて AI が書いた。upto までの会話は入っている */
export const wroteByAsk = (db: Db, id: number, upto: number) => put(db, id, { upto, hand: null, prev: null });

/** 会話が進んでいて、手で書いた要旨でもなければ、自動で書き直してよい */
export function isDue(db: Db, id: number): boolean {
  const row = rowOf(db, id);
  if (row?.hand && row.hand === gistOf(db, id)) return false;
  return (db.prepare("SELECT count(*) FROM messages WHERE node_id = ? AND role = 'user' AND id > ?").pluck().get(id, row?.upto ?? 0) as number) >= REST;
}

/** 自動で書き直す。作っている間に要旨が変わっていたら、何もしない */
export function renew(db: Db, id: number, was: string, gist: string, upto: number): boolean {
  if (gistOf(db, id) !== was) return false;
  db.transaction(() => {
    db.prepare("UPDATE nodes SET gist = ? WHERE id = ?").run(gist, id);
    put(db, id, { upto, auto: gist, prev: was });
  })();
  return true;
}

/** 自動で書き直す前の要旨に戻す。戻した要旨は、本人が選んだものとして以後は変えない */
export function restore(db: Db, id: number): boolean {
  const row = rowOf(db, id);
  if (row?.prev == null || row.auto !== gistOf(db, id)) return false;
  db.transaction(() => {
    db.prepare("UPDATE nodes SET gist = ? WHERE id = ?").run(row.prev, id);
    put(db, id, { hand: row.prev || null, prev: null });
  })();
  return true;
}
