// 撮影用のサーバー。DB もルールも、渡された一時フォルダにだけ作る（手元の data/ には触れない）
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openDb } from "../../server/db.ts";
import { importMap } from "../../server/transfer.ts";

const [, , dir, scene] = process.argv;
const script = join(import.meta.dirname, `scenes/${scene}.json`);
const file = join(dir, "demo.db");
const db = openDb(file);
importMap(db, JSON.parse(readFileSync(script, "utf8")).map);
db.exec("DELETE FROM ops");
db.close();
Object.assign(process.env, {
  NODE_ENV: "production", FORK_TALK_DB: file, FORK_TALK_RULES: join(dir, "rules.md"),
  FORK_TALK_CLAUDE: join(import.meta.dirname, "claude.mjs"), DEMO_SCENE: script,
});
await import("../../server/index.ts");
