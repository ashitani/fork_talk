import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { readBoard, syncBoard } from "../server/board.ts";
import { openDb } from "../server/db.ts";

type Got = { auth?: string; title?: string; thread?: number; body: string };
const servers: { close(): void }[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

/** 掲示板の代わり。受け取った投稿を貯める */
async function fakeBoard() {
  const got: Got[] = [];
  const state = { down: false };
  let threads = 0;
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    if (state.down) return void res.writeHead(500).end("{}");
    const data = JSON.parse(text);
    got.push({ auth: req.headers.authorization, ...data });
    res.end(JSON.stringify({ message: { thread: data.thread ?? ++threads } }));
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { got, state, board: { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/b/`, user: "u", password: "p" } };
}

function sample() {
  const db = openDb(":memory:");
  db.exec(`INSERT INTO maps (id, title) VALUES (1, '庭'), (2, '畑');
    INSERT INTO nodes (id, map_id, title, kind, origin) VALUES (1, 1, '水やり', 'topic', 'manual')`);
  const say = (map: number, node: number | null, role: string, text: string, at = "2026-01-01 00:00:00") =>
    db.prepare("INSERT INTO messages (map_id, node_id, role, text, created_at) VALUES (?, ?, ?, ?, ?)").run(map, node, role, text, at);
  return { db, say };
}

it("マップごとのスレッドにまとめて書き、次からは新しい発言だけを足す", async () => {
  const { db, say } = sample();
  const { got, board } = await fakeBoard();
  say(1, 1, "user", "朝がいい？");
  say(1, 1, "assistant", "朝です");
  say(2, null, "user", "何を植える？");
  say(1, null, "user", "整理して");
  await syncBoard(db, board);
  expect(got.map((g) => [g.title, g.thread])).toEqual([["Fork Talk：庭", undefined], ["Fork Talk：畑", undefined]]);
  expect(got[0].auth).toBe(`Basic ${btoa("u:p")}`);
  expect(got[0].body).toMatch(/^■ ノード「水やり」（.+）\n\n人：朝がいい？\n\nClaude：朝です\n\n■ 全体チャット（.+）\n\n人：整理して$/);
  await syncBoard(db, board);
  expect(got).toHaveLength(2);
  say(1, null, "assistant", "整理しました");
  await syncBoard(db, board);
  expect(got[2]).toMatchObject({ thread: 1, body: expect.stringContaining("Claude：整理しました") });
  expect(got[2].body).not.toContain("朝");
});

it("答えを待っている発言は、答えと一緒に送る", async () => {
  const { db, say } = sample();
  const { got, board } = await fakeBoard();
  const now = (db.prepare("SELECT datetime('now') AS t").get() as { t: string }).t;
  say(1, 1, "user", "いつ？", now);
  await syncBoard(db, board);
  expect(got).toHaveLength(0);
  say(1, 1, "assistant", "春です", now);
  await syncBoard(db, board);
  expect(got).toHaveLength(1);
  expect(got[0].body).toContain("人：いつ？\n\nClaude：春です");
});

it("送れなかった分は、次の回に送る", async () => {
  const { db, say } = sample();
  const { got, state, board } = await fakeBoard();
  say(1, 1, "user", "a");
  state.down = true;
  await expect(syncBoard(db, board)).rejects.toThrow("500");
  state.down = false;
  await syncBoard(db, board);
  expect(got).toHaveLength(1);
});

it("1件の上限を超えないように分け、中身は落とさない", async () => {
  const { db, say } = sample();
  const { got, board } = await fakeBoard();
  say(1, 1, "assistant", "あ".repeat(25000));
  for (let i = 0; i < 30; i++) say(1, 1, "user", "い".repeat(1000));
  await syncBoard(db, board);
  expect(Math.max(...got.map((g) => g.body.length))).toBeLessThanOrEqual(20000);
  const all = got.map((g) => g.body).join("");
  expect([all.split("あ").length - 1, all.split("い").length - 1]).toEqual([25000, 30000]);
  expect(new Set(got.slice(1).map((g) => g.thread))).toEqual(new Set([1]));
});

it("設定のファイルがなければ、何も送らない", () => {
  expect(readBoard("/nonexistent/board.json")).toBeNull();
});
