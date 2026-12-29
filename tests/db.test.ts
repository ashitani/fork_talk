import Database from "better-sqlite3";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ensureMap, getGraph, listMaps, openDb } from "../server/db.ts";
import { historyLabels, travel } from "../server/history.ts";
import { splitTitle } from "../server/import-muse.ts";
import { seed } from "./sample.ts";

it("初めて起動したときは、空のマップが1つだけある", () => {
  const db = openDb(":memory:");
  ensureMap(db);
  ensureMap(db);
  expect(listMaps(db)).toEqual([{ id: 1, title: "はじめてのマップ", nodeCount: 0 }]);
  expect(historyLabels(db)).toEqual({ undo: null, redo: null });
});

it("見本の章と補完を読み取る", () => {
  const db = openDb(":memory:");
  seed(db);
  const g = getGraph(db, 1)!;
  expect([g.nodes.length, g.edges.length]).toEqual([17, 17]);
  expect(g.chapters.map((c) => c.badge)).toEqual(["①", "②", "③", "結"]);
  expect(g.nodes.filter((n) => n.origin === "bridge")).toHaveLength(3);
  expect(getGraph(db, 99)).toBeNull();
});

it("ドラッグ移動があった頃のDBも、移動の履歴だけを除いて引き継ぐ", () => {
  const path = join(tmpdir(), `fork-talk-migrate-${process.pid}.db`);
  try {
    openDb(path).close();
    const old = new Database(path);
    for (const c of ["ox", "oy", "lox", "loy", "hox", "hoy"]) old.exec(`ALTER TABLE nodes ADD COLUMN ${c} REAL NOT NULL DEFAULT 0`);
    old.exec(`
      INSERT INTO maps (id, title) VALUES (1, 'm');
      INSERT INTO nodes (id, map_id, title, kind, origin, ox) VALUES (1, 1, '後', 'claim', 'manual', 5);
      INSERT INTO ops (id, label, map_id, from_map_id) VALUES (1, '編集', 1, 1), (2, '移動', 1, 1);
      INSERT INTO changes (op_id, tbl, row_id, before, after) VALUES
        (1, 'nodes', 1, '{"id":1,"title":"前","ox":0}', '{"id":1,"title":"後","ox":0}'),
        (2, 'nodes', 1, '{"id":1,"title":"後","ox":0}', '{"id":1,"title":"後","ox":5}');
      PRAGMA user_version = 4`);
    old.close();
    const db = openDb(path);
    expect(historyLabels(db).undo).toBe("編集");
    travel(db, "undo");
    expect(getGraph(db, 1)!.nodes[0].title).toBe("前");
    db.close();
  } finally {
    for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
  }
});

it("見出しから章番号と役割を分ける", () => {
  expect(splitTitle("②転用：記録・振り返りは料理にも必要")).toEqual({ badge: "②", role: "転用", title: "記録・振り返りは料理にも必要" });
  expect(splitTitle("結論：記録帳がほしい")).toEqual({ badge: "結", role: "結論", title: "記録帳がほしい" });
  expect(splitTitle("「控えめに」の量が分からない").title).toBe("「控えめに」の量が分からない");
});
