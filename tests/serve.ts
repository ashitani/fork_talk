// 実ブラウザのテスト用。見本のマップが入った使い捨てのDBでサーバーを起動する
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../server/db.ts";
import { seed } from "./sample.ts";

const path = join(tmpdir(), `fork-talk-e2e-${process.env.PORT}.db`);
for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
const db = openDb(path);
seed(db);
db.close();
process.env.FORK_TALK_DB = path;
await import("../server/index.ts");
