import Database from "better-sqlite3";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ensureMap, getGraph, listMaps, openDb, type Db } from "../server/db.ts";
import { historyLabels, travel } from "../server/history.ts";
import { splitTitle } from "../server/import-muse.ts";
import { seed } from "./sample.ts";

it("初めて起動したときは、空のマップが1つだけある", () => {
  const db = openDb(":memory:");
  ensureMap(db);
  ensureMap(db);
  expect(listMaps(db)).toMatchObject([{ id: 1, title: "はじめてのマップ", nodeCount: 0, progress: null }]);
  expect(historyLabels(db)).toEqual({ undo: null, redo: null });
});

it("見本のノードと補完を読み取る。以前の合流の線は読み飛ばす", () => {
  const db = openDb(":memory:");
  seed(db);
  const g = getGraph(db, 1)!;
  expect([g.nodes.length, g.edges.length]).toEqual([17, 16]);
  expect(g.nodes.filter((n) => n.origin === "bridge")).toHaveLength(3);
  expect(getGraph(db, 99)).toBeNull();
});

const OLDER = "DROP TABLE work_models; DROP TABLE tags; DROP TABLE intakes; DROP INDEX nodes_group; ALTER TABLE nodes DROP COLUMN gate; ALTER TABLE nodes DROP COLUMN group_id; DROP TABLE node_groups; DROP TABLE resumes; DROP TABLE settings; DROP TABLE usage_extra; DROP TABLE links; DROP TABLE handovers;";
/** 以前の版の表に戻したDBを作り、いまの版で開き直す */
function upgrade(version: 4 | 5, setup: string, check: (db: Db) => void) {
  const path = join(tmpdir(), `fork-talk-migrate-${process.pid}-${version}.db`);
  try {
    openDb(path).close();
    const old = new Database(path);
    for (const t of ["nodes", "splits", "gaps"]) for (const c of ["label", "body"]) old.exec(`ALTER TABLE ${t} ADD COLUMN ${c} TEXT NOT NULL DEFAULT ''`);
    old.exec("ALTER TABLE chapters ADD COLUMN badge TEXT NOT NULL DEFAULT ''; DROP TABLE old_texts");
    if (version === 4) for (const c of ["ox", "oy", "lox", "loy", "hox", "hoy"]) old.exec(`ALTER TABLE nodes ADD COLUMN ${c} REAL NOT NULL DEFAULT 0`);
    old.exec(`INSERT INTO maps (id, title) VALUES (1, 'm'); DROP TABLE board_threads; DROP TABLE board_posts; DROP TABLE board_cursor; DROP TABLE board_inbox; DROP TABLE gists; ${["usage_calls", "usage_files", "usage_limits", "agents", "artifacts", "work_log", "works", "projects"].map((t) => `DROP TABLE ${t};`).join(" ")} ALTER TABLE nodes DROP COLUMN interest; ${OLDER} ${setup}; PRAGMA user_version = ${version}`);
    old.close();
    const db = openDb(path);
    check(db);
    db.close();
  } finally {
    for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
  }
}

it("ドラッグ移動があった頃のDBも、移動の履歴だけを除いて引き継ぐ", () => {
  upgrade(4, `
    INSERT INTO nodes (id, map_id, title, kind, origin, ox) VALUES (1, 1, '後', 'claim', 'manual', 5);
    INSERT INTO ops (id, label, map_id, from_map_id) VALUES (1, '編集', 1, 1), (2, '移動', 1, 1);
    INSERT INTO changes (op_id, tbl, row_id, before, after) VALUES
      (1, 'nodes', 1, '{"id":1,"title":"前","ox":0}', '{"id":1,"title":"後","ox":0}'),
      (2, 'nodes', 1, '{"id":1,"title":"後","ox":0}', '{"id":1,"title":"後","ox":5}')`, (db) => {
    expect(historyLabels(db).undo).toBe("編集");
    travel(db, "undo");
    expect(getGraph(db, 1)!.nodes[0].title).toBe("前");
  });
});

it("見出しと本文が別だった頃のDBは、短い見出しと要旨に一本化し、元の文章と履歴を残す", () => {
  const row = (o: object) => JSON.stringify({ id: 3, map_id: 1, title: "消した長い見出し", role: null, source_title: null, label: "消した", gist: "", body: "消した本文", kind: "claim", level: 2, origin: "manual", ...o });
  upgrade(5, `
    INSERT INTO nodes (id, map_id, title, label, gist, body, kind, origin) VALUES
      (1, 1, '長い見出し', '短い', '要旨', '本文', 'claim', 'ai'), (2, 1, '見出しだけ', '', '', '本文だけ', 'claim', 'manual');
    INSERT INTO chapters (id, head_id, badge) VALUES (1, 1, '①');
    INSERT INTO gaps (id, map_id, from_id, to_id, title, label, gist, body, reason) VALUES (1, 1, 1, 2, '長い候補', '候補', '候補の要旨', '候補の本文', '理由');
    INSERT INTO ops (id, label, map_id, from_map_id) VALUES (1, '削除', 1, 1), (2, '編集', 1, 1), (3, '本文だけの編集', 1, 1);
    INSERT INTO changes (op_id, tbl, row_id, before, after) VALUES
      (1, 'nodes', 3, '${row({})}', NULL),
      (1, 'chapters', 9, '{"id":9,"head_id":3,"badge":"②"}', NULL),
      (2, 'nodes', 1, '${row({ id: 1, label: "前の短い", gist: "要旨" })}', '${row({ id: 1, label: "短い", gist: "要旨" })}'),
      (3, 'nodes', 1, '${row({ id: 1, label: "短い", gist: "要旨", body: "前" })}', '${row({ id: 1, label: "短い", gist: "要旨" })}')`, (db) => {
    // 手で書いた要旨は、自動更新から守る
    expect(db.prepare("SELECT node_id, hand FROM gists ORDER BY node_id").all()).toEqual([{ node_id: 2, hand: "本文だけ" }]);
    const texts = () => getGraph(db, 1)!.nodes.map((n) => [n.title, n.gist]);
    expect(texts()).toEqual([["短い", "要旨"], ["見出しだけ", "本文だけ"]]);
    expect(db.prepare("SELECT title, body FROM old_texts WHERE tbl = 'nodes' ORDER BY row_id").all()).toEqual([{ title: "長い見出し", body: "本文" }, { title: "見出しだけ", body: "本文だけ" }]);
    expect(db.prepare("SELECT title, gist FROM gaps").get()).toEqual({ title: "候補", gist: "候補の要旨" });
    expect(historyLabels(db).undo).toBe("編集");
    travel(db, "undo");
    expect(texts()[0]).toEqual(["前の短い", "要旨"]);
    travel(db, "undo");
    expect(texts()[2]).toEqual(["消した", "消した本文"]);
    expect(db.prepare("SELECT head_id FROM chapters ORDER BY id").pluck().all()).toEqual([1, 3]); // 使わなくなった章も、履歴は戻せる
    travel(db, "redo");
    expect(texts()).toHaveLength(2);
  });
});

it("保留と「あとで」がなかった頃のDBも、状態と番号の続きを引き継ぐ", () => {
  const path = join(tmpdir(), `fork-talk-migrate-${process.pid}-held.db`);
  try {
    openDb(path).close();
    const old = new Database(path);
    old.exec(`${OLDER} ${["unfinished", "keep", "memo"].map((c) => `ALTER TABLE agents DROP COLUMN ${c};`).join(" ")} DROP TABLE works;
      CREATE TABLE works (id INTEGER PRIMARY KEY AUTOINCREMENT, node_id INTEGER NOT NULL UNIQUE REFERENCES nodes(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK (status IN ('todo','doing','review','stopped','done')), reason TEXT NOT NULL DEFAULT '', by TEXT NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now')));
      INSERT INTO maps (id, title) VALUES (1, 'm');
      INSERT INTO nodes (id, map_id, title, kind, origin) VALUES (1, 1, 'a', 'topic', 'manual'), (2, 1, 'b', 'topic', 'manual');
      INSERT INTO works (id, node_id, status, reason, by, at) VALUES (3, 1, 'stopped', '部品待ち', 'x', '2026-01-01 00:00:00'), (7, 2, 'done', '', 'x', '2026-01-01 00:00:00');
      DELETE FROM works WHERE id = 7; PRAGMA user_version = 13`);
    old.close();
    const db = openDb(path);
    expect(db.prepare("SELECT * FROM works").all()).toEqual([{ id: 3, node_id: 1, status: "stopped", reason: "部品待ち", by: "x", at: "2026-01-01 00:00:00" }]);
    expect(db.prepare("INSERT INTO works (node_id, status, by) VALUES (2, 'later', 'x')").run().lastInsertRowid).toBe(8);
    db.prepare("DELETE FROM nodes WHERE id = 1").run();
    expect(db.prepare("SELECT count(*) FROM works").pluck().get()).toBe(1);
    db.close();
  } finally {
    for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
  }
});

it("見出しから番号を外し、役割を分ける", () => {
  expect(splitTitle("②転用：記録・振り返りは料理にも必要")).toEqual({ role: "転用", title: "記録・振り返りは料理にも必要" });
  expect(splitTitle("結論：記録帳がほしい")).toEqual({ role: "結論", title: "記録帳がほしい" });
  expect(splitTitle("「控えめに」の量が分からない").title).toBe("「控えめに」の量が分からない");
});
