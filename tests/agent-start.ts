// 作業の途中でサーバーが止まった状態を作る。work.test.ts が別のプロセスとして動かす
import { chat } from "../server/ai.ts";
import { openDb } from "../server/db.ts";

const [file, folder] = process.argv.slice(2);
const db = openDb(file);
db.exec("INSERT INTO maps (id, title) VALUES (1, 'm'); INSERT INTO nodes (id, map_id, title, gist, kind, level, origin) VALUES (1, 1, '完成', '', 'topic', 1, 'manual'), (2, 1, '要件', '', 'topic', 2, 'manual'); INSERT INTO edges (from_id, to_id, kind) VALUES (1, 2, 'branch')");
db.prepare("INSERT INTO projects (map_id, folder) VALUES (1, ?)").run(folder);
void chat(db, 2, "作って", (d) => {
  if (!d.includes("書く")) return;
  console.log(JSON.stringify({ nodeId: 2 }));
  process.exit(0);
});
