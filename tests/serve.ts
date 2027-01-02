// 実ブラウザのテスト用。見本のマップが入った使い捨てのDBでサーバーを起動する
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../server/db.ts";
import { seed } from "./sample.ts";

const path = join(tmpdir(), `fork-talk-e2e-${process.env.PORT}.db`);
for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
const db = openDb(path);
seed(db);
// 追加利用の、これまでの控え
for (const [hoursAgo, used] of [[30, 2], [5, 6], [3, 9.5]]) db.prepare("INSERT INTO usage_extra (at, used, currency) VALUES (?, ?, 'USD')").run(new Date(Date.now() - hoursAgo * 3_600_000).toISOString(), used);
db.close();
process.env.FORK_TALK_DB = path;
// 本人の会話記録は読ませず、作り物を渡す
const logs = join(tmpdir(), `fork-talk-e2e-${process.env.PORT}-logs`);
rmSync(logs, { recursive: true, force: true });
mkdirSync(logs);
const line = (id: string, hoursAgo: number, cwd: string, model: string, output: number) => JSON.stringify({
  type: "assistant", cwd, timestamp: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
  message: { id, model, usage: { input_tokens: 1000, output_tokens: output, cache_read_input_tokens: 400_000, cache_creation_input_tokens: 20_000, cache_creation: { ephemeral_1h_input_tokens: 20_000 } } },
});
["/home/me/watering", "/home/me/diary", "/home/me/recipes", "/home/me/photos", "/home/me/taxes", "/home/me/old"].forEach((cwd, i) =>
  writeFileSync(join(logs, `${i}.jsonl`), Array.from({ length: 60 - i * 8 }, (_, k) => `${line(`${i}-${k}`, (k * (i + 2) * 1.7) % 700, cwd, i % 2 ? "claude-sonnet-5-6" : "claude-opus-5-6", 3000 + k * 100)}\n`).join("")));
process.env.FORK_TALK_CLAUDE_LOGS = logs;
await import("../server/index.ts");
