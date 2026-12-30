import { readFileSync } from "node:fs";
import type { Db } from "./db.ts";

/** 外の掲示板への接続。パスワードが入るので、git に入らない data/ に置く。ファイルがなければ何も送らない */
export type Board = { url: string; user: string; password: string };

export function readBoard(file: string): Board | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Board;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`${file} を読めません`); // 元のエラーには中身（パスワード）が混じることがある
  }
}

type Row = { id: number; mapId: number; map: string; node: string | null; role: "user" | "assistant"; text: string; at: string };
type Post = { ids: number[]; body: string };

/** まだ書き込んでいない発言。答えを待っている発言は、答えと一緒に送れるよう少し待つ */
const unsent = (db: Db) => db.prepare(
  `SELECT m.id, m.map_id AS mapId, p.title AS map, n.title AS node, m.role, m.text, m.created_at AS at
   FROM messages m JOIN maps p ON p.id = m.map_id LEFT JOIN nodes n ON n.id = m.node_id
   WHERE m.id NOT IN (SELECT message_id FROM board_posts)
     AND NOT (m.role = 'user' AND m.created_at > datetime('now', '-10 minutes')
       AND NOT EXISTS (SELECT 1 FROM messages l WHERE l.map_id = m.map_id AND l.node_id IS m.node_id AND l.id > m.id))
   ORDER BY m.map_id, m.id`,
).all() as Row[];

/** 1件の投稿は2万字まで。見出しの分を残して区切る */
const LIMIT = 18000;

/** 発言を、上限に収まるだけまとめて投稿にする。どこでの会話かは、場所が変わるたびに書く */
export function toPosts(rows: Row[]): Post[] {
  const posts: Post[] = [];
  let place: string | null = null;
  for (const r of rows) {
    const here = r.node === null ? "全体チャット" : `ノード「${r.node}」`;
    const chars = [...`${r.role === "user" ? "人" : "Claude"}：${r.text}`];
    for (let i = 0; i < chars.length; i += LIMIT) {
      const part = chars.slice(i, i + LIMIT).join("");
      const head = `■ ${here}（${new Date(`${r.at.replace(" ", "T")}Z`).toLocaleString("ja-JP", { dateStyle: "short", timeStyle: "short" })}）\n\n`;
      const last = posts.at(-1);
      const ids = i + LIMIT >= chars.length ? [r.id] : []; // 分けた発言は、最後まで送れて初めて済みにする
      const next = here === place ? part : head + part;
      if (last && [...last.body].length + 2 + [...next].length <= LIMIT + 1000) {
        last.body += `\n\n${next}`;
        last.ids.push(...ids);
      } else posts.push({ ids, body: head + part });
      place = here;
    }
  }
  return posts;
}

async function send(board: Board, data: object): Promise<number> {
  const res = await fetch(new URL("api.py", board.url), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`${board.user}:${board.password}`).toString("base64")}` },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(30_000),
  });
  const out = await res.json().catch(() => null) as { error?: string; message?: { thread?: number } } | null;
  if (!res.ok || !out?.message?.thread) throw new Error(`掲示板に書き込めませんでした（${res.status} ${out?.error ?? ""}）`);
  return out.message.thread;
}

/** 新しい発言を、マップごとのスレッドへ書き込む。送れなかった分は次の回に送る */
export async function syncBoard(db: Db, board: Board) {
  const all = unsent(db);
  for (const mapId of new Set(all.map((r) => r.mapId))) {
    const rows = all.filter((r) => r.mapId === mapId);
    for (const post of toPosts(rows)) {
      const known = db.prepare("SELECT thread FROM board_threads WHERE map_id = ? AND url = ?").get(mapId, board.url) as { thread: number } | undefined;
      const thread = await send(board, known ? { thread: known.thread, body: post.body } : { title: [...`Fork Talk：${rows[0].map}`].slice(0, 100).join(""), body: post.body });
      db.transaction(() => {
        if (!known) db.prepare("INSERT OR REPLACE INTO board_threads (map_id, url, thread) VALUES (?, ?, ?)").run(mapId, board.url, thread);
        for (const id of post.ids) db.prepare("INSERT OR IGNORE INTO board_posts (message_id) VALUES (?)").run(id);
      })();
    }
  }
}

/** 裏で定期的に書き込む。同じ失敗が続くあいだは、1度だけ知らせる */
export function startBoard(db: Db, file: string, every = 15_000) {
  let failed = "";
  const tick = async () => {
    try {
      const board = readBoard(file);
      if (board) await syncBoard(db, board);
      failed = "";
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (message !== failed) console.error(`掲示板: ${message}`);
      failed = message;
    }
    setTimeout(tick, every).unref();
  };
  void tick();
}
