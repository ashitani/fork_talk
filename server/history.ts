import type { Db } from "./db.ts";

/** 変更を記録する表。親を先に並べる。chapters はもう使わないが、以前の履歴を戻せるように残す */
const TABLES = ["maps", "node_groups", "nodes", "tags", "links", "edges", "chapters", "messages", "splits", "gaps", "projects", "works", "work_log", "artifacts", "agents", "work_models", "handovers", "resumes"];
const KEEP = 300;

interface Change { tbl: string; row_id: number; before: string | null; after: string | null }
interface Op { id: number; label: string; map_id: number | null; from_map_id: number | null }

/**
 * 行の変更前後をトリガーで記録する。カスケード削除も漏れなく拾える。
 * TEMP トリガーを接続ごとに作り直すので、列を増やしても記録が古くならない。
 */
export function installHistory(db: Db) {
  db.exec("CREATE TEMP TABLE current_op (id INTEGER)");
  for (const t of TABLES) {
    const cols = (db.pragma(`main.table_info(${t})`) as { name: string }[]).map((c) => c.name);
    const json = (row: string) => `json_object(${cols.map((c) => `'${c}', ${row}.${c}`).join(", ")})`;
    const trigger = (event: string, row: string, before: string, after: string) => db.exec(`
      CREATE TEMP TRIGGER log_${t}_${event} AFTER ${event} ON main.${t} WHEN (SELECT id FROM current_op) IS NOT NULL
      BEGIN INSERT INTO changes (op_id, tbl, row_id, before, after) VALUES ((SELECT id FROM current_op), '${t}', ${row}.id, ${before}, ${after}); END`);
    trigger("INSERT", "new", "NULL", json("new"));
    trigger("UPDATE", "new", json("old"), json("new"));
    trigger("DELETE", "old", json("old"), "NULL");
  }
}

/** run の中の変更を 1 回分の操作としてまとめて記録する。例外なら何も残らない */
export function record<T extends { label: string; mapId: number; fromMapId?: number }>(db: Db, run: () => T): T {
  return db.transaction(() => {
    db.prepare("DELETE FROM ops WHERE undone = 1").run();
    const op = db.prepare("INSERT INTO ops (label) VALUES ('')").run().lastInsertRowid;
    db.prepare("INSERT INTO current_op VALUES (?)").run(op);
    const result = run();
    db.prepare("DELETE FROM current_op").run();
    if (!db.prepare("SELECT 1 FROM changes WHERE op_id = ? LIMIT 1").get(op)) db.prepare("DELETE FROM ops WHERE id = ?").run(op);
    else db.prepare("UPDATE ops SET label = ?, map_id = ?, from_map_id = ? WHERE id = ?").run(result.label, result.mapId, result.fromMapId ?? result.mapId, op);
    db.prepare("DELETE FROM ops WHERE id <= (SELECT max(id) FROM ops) - ?").run(KEEP);
    return result;
  })();
}

const nextOp = (db: Db, dir: "undo" | "redo") => db.prepare(
  dir === "undo" ? "SELECT id, label, map_id, from_map_id FROM ops WHERE undone = 0 ORDER BY id DESC LIMIT 1" : "SELECT id, label, map_id, from_map_id FROM ops WHERE undone = 1 ORDER BY id LIMIT 1",
).get() as Op | undefined;

export const historyLabels = (db: Db) => ({ undo: nextOp(db, "undo")?.label ?? null, redo: nextOp(db, "redo")?.label ?? null });

/**
 * 1 操作ぶん戻す／やり直す。変化のあったマップの id を返す。
 * どちらも「記録の逆を適用し、その際に実際に起きた変更で記録を置き換える」だけ。
 * 操作の後に増えた会話なども、カスケードで消えた分ごと記録されるので、行き来しても失われない。
 */
export function travel(db: Db, dir: "undo" | "redo"): number | null {
  const op = nextOp(db, dir);
  if (!op) return null;
  db.transaction(() => {
    db.pragma("defer_foreign_keys = ON");
    const changes = db.prepare("SELECT tbl, row_id, before, after FROM changes WHERE op_id = ? ORDER BY id DESC").all(op.id) as Change[];
    db.prepare("DELETE FROM changes WHERE op_id = ?").run(op.id);
    db.prepare("INSERT INTO current_op VALUES (?)").run(op.id);
    for (const { tbl, row_id, before, after } of changes) {
      if (!TABLES.includes(tbl)) throw new Error(`記録にない表: ${tbl}`);
      if (before === null) {
        db.prepare(`DELETE FROM ${tbl} WHERE id = ?`).run(row_id);
        continue;
      }
      const row = JSON.parse(before) as Record<string, unknown>;
      if (after === null) {
        const cols = Object.keys(row);
        db.prepare(`INSERT INTO ${tbl} (${cols.join(",")}) VALUES (${cols.map((k) => `@${k}`).join(",")})`).run(row);
        continue;
      }
      // その操作が変えた列だけを戻す。後から埋まった見出しや要旨は巻き込まない
      const now = JSON.parse(after) as Record<string, unknown>;
      const cols = Object.keys(row).filter((k) => row[k] !== now[k]);
      if (cols.length) db.prepare(`UPDATE ${tbl} SET ${cols.map((k) => `${k} = @${k}`).join(", ")} WHERE id = @id`).run(row);
    }
    db.prepare("DELETE FROM current_op").run();
    db.prepare("UPDATE ops SET undone = ? WHERE id = ?").run(dir === "undo" ? 1 : 0, op.id);
  })();
  return dir === "undo" ? op.from_map_id : op.map_id;
}
