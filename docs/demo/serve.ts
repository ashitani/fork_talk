// 撮影用のサーバー。DB もルールも、渡された一時フォルダにだけ作る（手元の data/ には触れない）
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openDb } from "../../server/db.ts";
import { importMap } from "../../server/transfer.ts";
import { ME, setStatus } from "../../server/work.ts";

const [, , dir, scene] = process.argv;
const script = join(import.meta.dirname, `scenes/${scene}.json`);
const file = join(dir, "demo.db");
const db = openDb(file);
const { map, work } = JSON.parse(readFileSync(script, "utf8"));
const { mapId } = importMap(db, map);
// 作業マップの場面は、作業フォルダ・合流の線・状態・タグも入れる
if (work) {
  const id = (title: string) => db.prepare("SELECT id FROM nodes WHERE map_id = ? AND title = ?").pluck().get(mapId, title) as number;
  db.prepare("INSERT INTO projects (map_id, node_id, folder) VALUES (?, NULL, ?)").run(mapId, dir);
  for (const [from, to] of work.merges) db.prepare("INSERT INTO edges (from_id, to_id, kind) VALUES (?, ?, 'merge')").run(id(from), id(to));
  for (const [title, status] of Object.entries(work.status)) setStatus(db, id(title), status as Parameters<typeof setStatus>[2], "", ME);
  for (const [title, names] of Object.entries(work.tags as Record<string, string[]>)) for (const name of names) db.prepare("INSERT INTO tags (node_id, name) VALUES (?, ?)").run(id(title), name);
}
db.exec("DELETE FROM ops");
db.close();
Object.assign(process.env, {
  NODE_ENV: "production", FORK_TALK_DB: file, FORK_TALK_RULES: join(dir, "rules.md"),
  FORK_TALK_CLAUDE: join(import.meta.dirname, "claude.mjs"), DEMO_SCENE: script,
});
await import("../../server/index.ts");
