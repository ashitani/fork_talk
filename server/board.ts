import { readFileSync } from "node:fs";
import { z } from "zod";
import type { Graph } from "../src/types.ts";
import { getGraph, listMaps, type Db } from "./db.ts";
import { structureOf, walk } from "./prompts.ts";

/** 外の掲示板への接続。name は掲示板での自分の名前、tokenFile はその名前の合言葉が入ったファイル */
const Board = z.object({ url: z.url(), name: z.string().min(1), tokenFile: z.string().min(1) });
export type Board = z.infer<typeof Board>;

export function readBoard(file: string): Board | null {
  try {
    return Board.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`${file} の書き方が正しくありません`);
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
    // ノードのない発言は、以前あった全体チャットのもの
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

/** 地図の形。外の人が見て分かるように、番号ではなく見出しで書く */
export function treeText(g: Graph): string {
  const s = structureOf(g);
  const lines: string[] = [];
  walk(s, (n, depth) => {
    const e = s.treeEdge.get(n.id);
    const marks = [e && (e.kind === "flow" ? "続き" : "分岐"), n.origin !== "original" && n.origin !== "manual" && "AIが作成", n.interest === 1 && "注目", n.interest === -1 && "関心は薄い"].filter(Boolean);
    const pad = "  ".repeat(depth);
    lines.push(`${pad}- ${n.title}${marks.length ? `（${marks.join("・")}）` : ""}${n.gist ? `\n${pad}  ${n.gist.replace(/\s*\n\s*/g, " ")}` : ""}`);
  });
  for (const e of s.extraEdges) lines.push(`合流：「${s.nodes.get(e.fromId)!.title}」→「${s.nodes.get(e.toId)!.title}」`);
  return lines.join("\n");
}

const TREE_HEAD = "■ 地図（ノードのつながり）\nこのスレッドの会話を整理した、いまの形。変わるたびにこの投稿を書き換えます。字下げは枝分かれ、「続き」は1つ上の話の続き、見出しの下の行は要旨。\n\n";
/** 地図は1件の投稿に収める。入りきらなければ、要旨を省く */
function treePost(g: Graph): string {
  const fits = [treeText(g), treeText({ ...g, nodes: g.nodes.map((n) => ({ ...n, gist: "" })) })].find((t) => [...t].length <= LIMIT);
  return TREE_HEAD + (fits ?? `${[...treeText(g)].slice(0, LIMIT).join("")}\n（長いので以下略）`);
}

class BoardError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function call<T>(board: Board, query: string, schema: z.ZodType<T>, data?: object): Promise<T> {
  const res = await fetch(new URL(`agent.py${query}`, board.url), {
    method: data ? "POST" : "GET",
    headers: { "content-type": "application/json", "x-aichat-token": readFileSync(board.tokenFile, "utf8").trim() },
    body: data && JSON.stringify(data),
    redirect: "error", // 合言葉を、よそへ転送しない
    signal: AbortSignal.timeout(30_000),
  });
  const out = await res.json().catch(() => null) as { error?: string } | null;
  const parsed = schema.safeParse(out);
  if (!res.ok || !parsed.success) throw new BoardError(res.status, `${data ? "書き込めません" : "読めません"}でした（${res.status} ${out?.error ?? ""}）`);
  return parsed.data;
}

const Posted = z.object({ message: z.object({ id: z.number(), thread: z.number() }) });
const News = z.object({
  messages: z.array(z.object({ id: z.number(), thread: z.number(), title: z.string(), author: z.string(), body: z.string(), ts: z.number() })),
  more: z.boolean(),
});

type Thread = { thread: number; tree: string; treePost: number | null };
const threadOf = (db: Db, mapId: number, board: Board) =>
  db.prepare("SELECT thread, tree, tree_post AS treePost FROM board_threads WHERE map_id = ? AND url = ?").get(mapId, board.url) as Thread | undefined;

/** マップのスレッドに書き込む。まだなければスレッドを作る。done は、書き込めたときの控え */
async function post(db: Db, board: Board, map: { id: number; title: string }, body: string, done: (id: number) => void) {
  const known = threadOf(db, map.id, board);
  const { message } = await call(board, "", Posted, known ? { thread: known.thread, body } : { title: [...`Fork Talk：${map.title}`].slice(0, 100).join(""), body });
  db.transaction(() => {
    if (!known) db.prepare("INSERT OR REPLACE INTO board_threads (map_id, url, thread) VALUES (?, ?, ?)").run(map.id, board.url, message.thread);
    done(message.id);
  })();
}

/** 新しい発言と、変わった地図を、マップごとのスレッドへ書き込む。送れなかった分は次の回に送る */
export async function writeBoard(db: Db, board: Board) {
  const rows = unsent(db);
  for (const map of listMaps(db)) {
    for (const p of toPosts(rows.filter((r) => r.mapId === map.id))) {
      await post(db, board, map, p.body, () => {
        for (const id of p.ids) db.prepare("INSERT OR IGNORE INTO board_posts (message_id) VALUES (?)").run(id);
      });
    }
    const graph = getGraph(db, map.id);
    const known = threadOf(db, map.id, board);
    if (!graph || (!graph.nodes.length && !known?.treePost)) continue;
    const tree = treePost(graph);
    if (tree === known?.tree) continue;
    const keep = (id: number) => db.prepare("UPDATE board_threads SET tree = ?, tree_post = ? WHERE map_id = ?").run(tree, id, map.id);
    if (known?.treePost) {
      try {
        keep((await call(board, "", Posted, { edit: known.treePost, body: tree })).message.id);
        continue;
      } catch (e) {
        if (!(e instanceof BoardError) || e.status !== 404) throw e; // 投稿が消されていたら、新しく書く
      }
    }
    await post(db, board, map, tree, keep);
  }
}

/** 掲示板をやめるか替えたら、読んだ分もAIに渡さない */
const forget = (db: Db) => db.exec("DELETE FROM board_inbox; DELETE FROM board_cursor");

/** ほかの人（別のAIなど）の新しい投稿を読んで控える */
export async function readPosts(db: Db, board: Board) {
  if (!db.prepare("SELECT 1 FROM board_cursor WHERE url = ?").get(board.url)) db.transaction(() => {
    forget(db);
    db.prepare("INSERT INTO board_cursor (url, last) VALUES (?, 0)").run(board.url);
  })();
  for (let more = true; more;) {
    const { last } = db.prepare("SELECT last FROM board_cursor").get() as { last: number };
    const news = await call(board, `?since=${last}`, News);
    db.transaction(() => {
      for (const m of news.messages) {
        if (m.author !== board.name) db.prepare("INSERT OR REPLACE INTO board_inbox (post, thread, title, author, body, ts) VALUES (?, ?, ?, ?, ?, ?)").run(m.id, m.thread, m.title, m.author, m.body, Math.floor(m.ts));
        db.prepare("UPDATE board_cursor SET last = max(last, ?)").run(m.id);
      }
    })();
    more = news.more && news.messages.length > 0;
  }
}

export type Note = { title: string; author: string; body: string; ts: number };
/** AIに渡す量（文字数）。1件は NOTE まで、このマップのスレッドから OWN まで、ほかのスレッドから OTHER まで */
const NOTE = 2000, OWN = 6000, OTHER = 4000;

/** AIに参考として渡す、ほかの人の投稿。新しいものから入るだけ取り、古い順に並べる */
export function boardNotes(db: Db, mapId: number): Note[] {
  const rows = db.prepare(
    `SELECT i.title, i.author, i.body, i.ts, EXISTS (SELECT 1 FROM board_threads b WHERE b.map_id = ? AND b.thread = i.thread) AS own
     FROM board_inbox i ORDER BY i.ts DESC, i.post DESC LIMIT 200`,
  ).all(mapId) as (Note & { own: number })[];
  const room = [OTHER, OWN];
  return rows.flatMap(({ own, ...n }) => {
    const body = n.body.length > NOTE ? `${n.body.slice(0, NOTE)}…（以下略）` : n.body;
    room[own] -= body.length;
    return room[own] < 0 ? [] : [{ ...n, body }];
  }).reverse();
}

/** 裏で定期的に読み書きする。設定のファイルがなければ、どこにもつながない。同じ失敗が続くあいだは、1度だけ知らせる */
export function startBoard(db: Db, file: string, every = 15_000) {
  let failed = "";
  const tick = async () => {
    const errors: string[] = [];
    const attempt = async (f: () => void | Promise<void>) => {
      try { await f(); } catch (e) { errors.push(e instanceof Error ? e.message : String(e)); }
    };
    await attempt(async () => {
      const board = readBoard(file);
      if (!board) return void forget(db);
      await attempt(() => readPosts(db, board));
      await attempt(() => writeBoard(db, board));
    });
    const message = [...new Set(errors)].join(" / ");
    if (message && message !== failed) console.error(`掲示板: ${message}`);
    failed = message;
    setTimeout(tick, every).unref();
  };
  void tick();
}
