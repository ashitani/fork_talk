import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { openDb } from "../server/db.ts";
import { extraOf, known, past, priceOf, nightOf, nightReset, scan } from "../server/usage.ts";

const root = mkdtempSync(join(tmpdir(), "fork-talk-usage-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const now = new Date().toISOString();
const reply = (id: string, output: number, over: object = {}) => `${JSON.stringify({
  type: "assistant", cwd: "/home/me/pot", timestamp: now, ...over,
  message: { id, model: "claude-opus-5-6", content: "ひみつ\u2028の話", usage: { input_tokens: 10, output_tokens: output, cache_read_input_tokens: 1000, cache_creation_input_tokens: 300, cache_creation: { ephemeral_1h_input_tokens: 100 } } },
})}\n`;

it("会話記録から量だけを数える。同じ応答は1回にし、続きは増えた分だけ読む", async () => {
  const db = openDb(":memory:");
  const file = join(root, "a", "x.jsonl");
  mkdirSync(join(root, "a", "x", "subagents"), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ type: "user", cwd: "/home/me/pot", message: { content: "\u2028やあ" } })}\nこわれた行\n${reply("m1", 5)}${reply("m1", 50)}`);
  writeFileSync(join(root, "a", "x", "subagents", "y.jsonl"), reply("m1", 50) + reply("m2", 7));
  await scan(db, root);
  expect(past(db).hours).toMatchObject([{ place: "/home/me/pot", model: "claude-opus-5-6", calls: 2, output: 57, tokens: 2 * 1310 + 57 }]);
  // 書きかけの行は、書き終わってから数える
  const next = reply("m3", 100);
  appendFileSync(file, next.slice(0, 40));
  await scan(db, root);
  expect(past(db).hours[0].calls).toBe(2);
  appendFileSync(file, next.slice(40));
  await scan(db, root);
  await scan(db, root);
  expect(past(db).hours[0]).toMatchObject({ calls: 3, output: 157 });
  // 会話の中身は残さない。記録が消えても、数えた分は残る
  expect(JSON.stringify(db.prepare("SELECT * FROM usage_calls").all())).not.toContain("ひみつ");
  rmSync(join(root, "a"), { recursive: true });
  await scan(db, root);
  expect(past(db).hours[0].calls).toBe(3);
});

it("使い捨てのフォルダは1つにまとめる", async () => {
  const db = openDb(":memory:");
  mkdirSync(join(root, "b"));
  writeFileSync(join(root, "b", "1.jsonl"), reply("t1", 1, { cwd: "/private/tmp/a" }));
  writeFileSync(join(root, "b", "2.jsonl"), reply("t2", 1, { cwd: join(tmpdir(), "b") }));
  writeFileSync(join(root, "b", "3.jsonl"), reply("t3", 1, { cwd: join(homedir(), "c") }));
  await scan(db, root);
  expect(past(db).hours.map((h) => [h.place, h.calls]).sort()).toEqual([[join(homedir(), "c"), 1], ["一時フォルダ", 2]].sort());
});

it("モデルごとの単価で換算する", () => {
  const t = { input: 1e6, write5: 1e6, write1: 1e6, read: 1e6, output: 1e6 };
  const of = (m: string, fast = false, long = false) => { const p = priceOf(m, t, fast, long); return p && Number(p.toFixed(4)); };
  expect(of("claude-opus-5-6")).toBe(37.2);
  expect(of("claude-opus-5-6", true)).toBe(74.4);
  expect(of("claude-opus-5")).toBe(46.75);
  expect(of("claude-opus-4-5-20251101")).toBe(46.75);
  expect(of("claude-fable-5-1")).toBe(92.75);
  expect(of("claude-fable-5")).toBe(93.5);
  expect(of("claude-sonnet-5")).toBe(18.7);
  expect(of("claude-haiku-5-5", false, true)).toBe(4.675);
  expect(of("claude-next-9")).toBeNull();
});

it("追加利用は、累計の増えた分を数える。月が替われば0からの分", () => {
  const db = openDb(":memory:");
  const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  for (const [h, used] of [[6, 5], [5, 5], [4, 7.5], [3, 1.25], [2, 1.25]]) db.prepare("INSERT INTO usage_extra (at, used, currency) VALUES (?, ?, 'USD')").run(ago(h), used);
  expect(past(db).extras.map((e) => e.amount)).toEqual([2.5, 1.25]);
});

it("追加利用をオフにして額が届かなくなっても、今月使った分は消えず、オンに戻しても二重に数えない", () => {
  const db = openDb(":memory:");
  const off = { enabled: false, used: null, cap: null, currency: "USD" };
  expect(known(db, off, "2027-01-01T09:00:00Z").used).toBeNull();
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 11);
  for (const [t, used] of [["01", 14], ["02", 16.5], ["03", 0], ["04", 0], ["05", 17]]) db.prepare("INSERT INTO usage_extra (at, used, currency) VALUES (?, ?, 'USD')").run(`${day}${t}:00:00.000Z`, used);
  expect(past(db).extras.map((e) => e.amount)).toEqual([2.5, 0.5]);
  expect(past(db).before).toMatchObject({ amount: 14 });
  expect(known(db, off, `${day}09:00:00Z`).used).toBe(17);
  expect(known(db, off, "2099-01-01T00:00:00Z").used).toBeNull(); // 次の月には持ち越さない
});

it("追加利用の額は、通貨のいちばん小さい単位から直す", () => {
  expect(extraOf({ is_enabled: true, monthly_limit: 4000, used_credits: 1145, currency: "USD" })).toEqual({ enabled: true, used: 11.45, cap: 40, currency: "USD" });
  expect(extraOf({ is_enabled: false, monthly_limit: null, used_credits: null, currency: "JPY" })).toEqual({ enabled: false, used: null, cap: null, currency: "JPY" });
  expect(extraOf({ is_enabled: true, used_credits: 500, currency: "JPY" })?.used).toBe(500);
  expect(extraOf(null)).toBeNull();
});

it("夜にまかせた予約は、0時を過ぎて最初に枠が戻った5分後", () => {
  const at = (d: number, h: number, m = 0) => new Date(2027, 0, d, h, m);
  const now = at(1, 16);
  const night = at(2, 0).toISOString();
  const of = (session: Date | null, weekly = 19, from = now) =>
    nightReset([{ kind: "session", percent: 40, resetsAt: session?.toISOString() ?? null }, { kind: "weekly_all", percent: weekly, resetsAt: at(7, 19).toISOString() }], night, from.getTime());
  expect(of(at(1, 16, 20))).toBe(at(2, 2, 25).toISOString()); // 16:20、21:20、2:20
  expect(of(at(1, 19))).toBe(at(2, 0, 5).toISOString()); // ちょうど0時
  expect(of(at(2, 1, 10), 19, at(1, 22))).toBe(at(2, 1, 15).toISOString());
  expect(of(new Date(at(2, 1, 10).getTime() - 300), 19, at(1, 22))).toBe(at(2, 1, 15).toISOString()); // 秒の端数はならす
  // 枠を使い始めていなければ、0時にはもう戻っている。夜中に頼んだなら、いまから5分後
  expect(of(null)).toBe(at(2, 0, 5).toISOString());
  expect(of(at(1, 15))).toBe(at(2, 0, 5).toISOString());
  expect(of(null, 19, at(2, 1))).toBe(at(2, 1, 5).toISOString());
  // 1週間の枠を使い切っていれば、それが戻ってから
  expect(of(at(1, 16, 20), 100)).toBe(at(7, 19, 5).toISOString());
  expect(nightReset([], night, now.getTime())).toBe(at(2, 0, 5).toISOString());

  expect(nightOf(now)).toBe(night);
  expect(nightOf(at(2, 1))).toBe(night);
  expect(nightOf(at(2, 5))).toBe(at(3, 0).toISOString());
});
