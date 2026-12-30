import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Gap, Graph, GraphEdge, GraphNode, MapInfo } from "../src/types.ts";
import { installHistory } from "./history.ts";

/** 配列の n 番目が user_version n → n+1 の移行。既存の要素は書き換えず、末尾に足す */
const MIGRATIONS = [
  `
  CREATE TABLE maps (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE nodes (
    id INTEGER PRIMARY KEY,
    map_id INTEGER NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    role TEXT,
    source_title TEXT,
    label TEXT NOT NULL DEFAULT '',
    gist TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL CHECK (kind IN ('topic','claim','question','decision')),
    level INTEGER NOT NULL DEFAULT 2,
    origin TEXT NOT NULL CHECK (origin IN ('original','bridge','ai','manual')),
    ox REAL NOT NULL DEFAULT 0, oy REAL NOT NULL DEFAULT 0,
    hox REAL NOT NULL DEFAULT 0, hoy REAL NOT NULL DEFAULT 0
  );
  CREATE INDEX nodes_map ON nodes(map_id);
  CREATE TABLE edges (
    id INTEGER PRIMARY KEY,
    from_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    to_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('flow','branch','merge')),
    label TEXT NOT NULL DEFAULT '',
    CHECK (from_id <> to_id)
  );
  CREATE INDEX edges_from ON edges(from_id);
  CREATE INDEX edges_to ON edges(to_id);
  -- 以前あった「章」の頭。いまは使わない
  CREATE TABLE chapters (
    id INTEGER PRIMARY KEY,
    head_id INTEGER NOT NULL UNIQUE REFERENCES nodes(id) ON DELETE CASCADE,
    badge TEXT NOT NULL
  );
  `,
  `
  CREATE TABLE ops (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT NOT NULL,
    map_id INTEGER,
    undone INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE changes (
    id INTEGER PRIMARY KEY,
    op_id INTEGER NOT NULL REFERENCES ops(id) ON DELETE CASCADE,
    tbl TEXT NOT NULL,
    row_id INTEGER NOT NULL,
    before TEXT,
    after TEXT
  );
  CREATE INDEX changes_op ON changes(op_id);
  `,
  `
  ALTER TABLE ops ADD COLUMN from_map_id INTEGER;
  -- node_id が NULL なら、以前あった全体チャットの発言。画面には出さない
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    map_id INTEGER NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
    node_id INTEGER REFERENCES nodes(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user','assistant')),
    text TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX messages_node ON messages(node_id);
  CREATE INDEX messages_map ON messages(map_id);
  -- 子ノードへの切り分け提案
  CREATE TABLE splits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    title TEXT NOT NULL, label TEXT NOT NULL, gist TEXT NOT NULL, body TEXT NOT NULL,
    kind TEXT NOT NULL, summary TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','dismissed')),
    after_message INTEGER NOT NULL
  );
  CREATE INDEX splits_node ON splits(node_id);
  -- 隙間を埋める橋渡しの候補。却下した分も、再提案しないために残す
  CREATE TABLE gaps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    map_id INTEGER NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
    from_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    to_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    title TEXT NOT NULL, label TEXT NOT NULL, gist TEXT NOT NULL, body TEXT NOT NULL,
    reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','dismissed'))
  );
  CREATE INDEX gaps_map ON gaps(map_id);
  `,
  `
  ALTER TABLE nodes ADD COLUMN lox REAL NOT NULL DEFAULT 0;
  ALTER TABLE nodes ADD COLUMN loy REAL NOT NULL DEFAULT 0;
  `,
  // ノードのドラッグ移動を廃止。ずれの列と、移動だけの履歴を消す
  `
  ALTER TABLE nodes DROP COLUMN ox;
  ALTER TABLE nodes DROP COLUMN oy;
  ALTER TABLE nodes DROP COLUMN lox;
  ALTER TABLE nodes DROP COLUMN loy;
  ALTER TABLE nodes DROP COLUMN hox;
  ALTER TABLE nodes DROP COLUMN hoy;
  UPDATE changes SET
    before = json_remove(before, '$.ox', '$.oy', '$.lox', '$.loy', '$.hox', '$.hoy'),
    after = json_remove(after, '$.ox', '$.oy', '$.lox', '$.loy', '$.hox', '$.hoy') WHERE tbl = 'nodes';
  DELETE FROM changes WHERE before = after;
  DELETE FROM ops WHERE id NOT IN (SELECT op_id FROM changes);
  `,
  // 見出し・短い見出し・要旨・本文の4つを、見出し（短い方）と要旨だけにする。章の番号もなくす。
  // 使わなくなる元の文章は old_texts に残す。履歴も同じ形に直し、変化のなくなった分は消す
  `
  CREATE TABLE old_texts (tbl TEXT NOT NULL, row_id INTEGER NOT NULL, title TEXT NOT NULL, label TEXT NOT NULL, gist TEXT NOT NULL, body TEXT NOT NULL);
  ${["nodes", "splits", "gaps"].map((t) => `
  INSERT INTO old_texts SELECT '${t}', id, title, label, gist, body FROM ${t};
  UPDATE ${t} SET title = CASE label WHEN '' THEN title ELSE label END, gist = CASE gist WHEN '' THEN body ELSE gist END;
  ALTER TABLE ${t} DROP COLUMN label;
  ALTER TABLE ${t} DROP COLUMN body;`).join("")}
  ALTER TABLE chapters DROP COLUMN badge;
  UPDATE changes SET ${["before", "after"].map((c) => `${c} = json_remove(json_set(${c},
      '$.title', coalesce(nullif(json_extract(${c}, '$.label'), ''), json_extract(${c}, '$.title')),
      '$.gist', coalesce(nullif(json_extract(${c}, '$.gist'), ''), json_extract(${c}, '$.body'), '')), '$.label', '$.body')`).join(", ")}
    WHERE tbl IN ('nodes', 'splits', 'gaps');
  UPDATE changes SET before = json_remove(before, '$.badge'), after = json_remove(after, '$.badge') WHERE tbl = 'chapters';
  DELETE FROM changes WHERE before = after;
  DELETE FROM ops WHERE id NOT IN (SELECT op_id FROM changes);
  `,
  // 外の掲示板に書き込んだ発言の控え（server/board.ts）。元に戻すの対象にはしない
  `
  CREATE TABLE board_threads (map_id INTEGER PRIMARY KEY, url TEXT NOT NULL, thread INTEGER NOT NULL);
  CREATE TABLE board_posts (message_id INTEGER PRIMARY KEY);
  `,
  // tree は最後に書き込んだ地図、tree_post はその投稿。inbox は読んだほかの人の投稿、cursor はどこまで読んだか
  `
  ALTER TABLE board_threads ADD COLUMN tree TEXT NOT NULL DEFAULT '';
  ALTER TABLE board_threads ADD COLUMN tree_post INTEGER;
  CREATE TABLE board_cursor (url TEXT PRIMARY KEY, last INTEGER NOT NULL);
  CREATE TABLE board_inbox (post INTEGER PRIMARY KEY, thread INTEGER NOT NULL, title TEXT NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL, ts INTEGER NOT NULL);
  `,
  // 注目度と、要旨の自動更新の控え（server/gist.ts）。gists は元に戻すの対象にしない。
  // hand は手で書いた要旨、auto は自動で書いた要旨、prev はその前の要旨、upto はどの発言までを要旨に入れたか
  `
  ALTER TABLE nodes ADD COLUMN interest INTEGER NOT NULL DEFAULT 0 CHECK (interest IN (-1, 0, 1));
  CREATE TABLE gists (node_id INTEGER PRIMARY KEY, upto INTEGER NOT NULL DEFAULT 0, hand TEXT, auto TEXT, prev TEXT);
  INSERT INTO gists (node_id, hand) SELECT id, gist FROM nodes WHERE origin = 'manual' AND gist <> '';
  INSERT OR REPLACE INTO gists (node_id, hand)
    SELECT c.row_id, json_extract(c.after, '$.gist') FROM changes c JOIN ops o ON o.id = c.op_id
    WHERE c.tbl = 'nodes' AND o.label LIKE '%を編集' AND c.before IS NOT NULL AND json_extract(c.after, '$.gist') <> json_extract(c.before, '$.gist') ORDER BY c.id;
  `,
];

export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  const version = db.pragma("user_version", { simple: true }) as number;
  for (let v = version; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
  installHistory(db);
  return db;
}
export type Db = Database.Database;

/** マップが1つもなければ、空のマップを作る */
export function ensureMap(db: Db) {
  if (!db.prepare("SELECT 1 FROM maps LIMIT 1").get()) db.prepare("INSERT INTO maps (title) VALUES ('はじめてのマップ')").run();
}

export function listMaps(db: Db): MapInfo[] {
  return db.prepare(
    `SELECT m.id, m.title, (SELECT count(*) FROM nodes n WHERE n.map_id = m.id) AS nodeCount FROM maps m ORDER BY m.id`,
  ).all() as MapInfo[];
}

export function getGraph(db: Db, mapId: number): Graph | null {
  const map = listMaps(db).find((m) => m.id === mapId);
  if (!map) return null;
  const nodes = db.prepare(
    `SELECT id, map_id AS mapId, title, role, gist, kind, level, origin, interest,
       EXISTS (SELECT 1 FROM gists g WHERE g.node_id = nodes.id AND g.prev IS NOT NULL AND g.auto = nodes.gist) AS renewed,
       (SELECT count(*) FROM messages m WHERE m.node_id = nodes.id AND m.role = 'user') AS talks
     FROM nodes WHERE map_id = ? ORDER BY id`,
  ).all(mapId).map((n) => ({ ...(n as GraphNode), renewed: !!(n as GraphNode).renewed }));
  // 以前あった「合流」の線（merge）は、DB に残っていても使わない
  const edges = db.prepare(
    `SELECT e.id, e.from_id AS fromId, e.to_id AS toId, e.kind, e.label FROM edges e
     JOIN nodes a ON a.id = e.from_id JOIN nodes b ON b.id = e.to_id
     WHERE a.map_id = ? AND b.map_id = a.map_id AND e.kind <> 'merge' ORDER BY e.id`,
  ).all(mapId) as GraphEdge[];
  // 間の線がなくなった候補は出さない
  const gaps = db.prepare(
    `SELECT g.id, g.from_id AS fromId, g.to_id AS toId, g.title, g.gist, g.reason FROM gaps g
     WHERE g.map_id = ? AND g.status = 'pending'
       AND EXISTS (SELECT 1 FROM edges e WHERE e.from_id = g.from_id AND e.to_id = g.to_id AND e.kind <> 'merge') ORDER BY g.id`,
  ).all(mapId) as Gap[];
  return { map, nodes, edges, gaps };
}
