import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Gap, Graph, GraphEdge, GraphNode, Group, Intake, MapInfo } from "../src/types.ts";
import { installHistory } from "./history.ts";
import { priorityMaps } from "./priority.ts";
import { allProgress, linksOf, workOf } from "./work.ts";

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
  // 作業マップ（server/work.ts）。projects の node_id は、元になった会話マップのノード。
  // handoffs は Claude Code に渡した文面の合言葉、sessions はそれを受け取った Claude Code の会話
  `
  CREATE TABLE projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    map_id INTEGER NOT NULL UNIQUE REFERENCES maps(id) ON DELETE CASCADE,
    node_id INTEGER UNIQUE REFERENCES nodes(id) ON DELETE SET NULL,
    folder TEXT NOT NULL
  );
  CREATE TABLE works (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id INTEGER NOT NULL UNIQUE REFERENCES nodes(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('todo','doing','review','stopped','done')),
    reason TEXT NOT NULL DEFAULT '', by TEXT NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE work_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    what TEXT NOT NULL, by TEXT NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX work_log_node ON work_log(node_id);
  CREATE TABLE artifacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    place TEXT NOT NULL, note TEXT NOT NULL, by TEXT NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (node_id, place)
  );
  CREATE TABLE handoffs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    map_id INTEGER NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE, at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX handoffs_map ON handoffs(map_id);
  CREATE TABLE handoff_nodes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    handoff_id INTEGER NOT NULL REFERENCES handoffs(id) ON DELETE CASCADE,
    node_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    UNIQUE (handoff_id, node_id)
  );
  CREATE INDEX handoff_nodes_node ON handoff_nodes(node_id);
  -- waiting は、許可や返事を待っている道具の名前
  CREATE TABLE sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session TEXT NOT NULL,
    handoff_id INTEGER NOT NULL REFERENCES handoffs(id) ON DELETE CASCADE,
    waiting TEXT,
    UNIQUE (session, handoff_id)
  );
  CREATE INDEX sessions_handoff ON sessions(handoff_id);
  `,
  // 裏で動かした Claude Code（server/agent.ts）。pid は動いている間だけ入る。report は最後の報告
  `
  CREATE TABLE runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    handoff_id INTEGER NOT NULL UNIQUE REFERENCES handoffs(id) ON DELETE CASCADE,
    session TEXT NOT NULL, pid INTEGER, report TEXT NOT NULL DEFAULT '', at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `,
  // 文面を渡すのをやめ、ノードのチャットを Claude Code そのものにした（server/agent.ts）。1つのノードだけを任せた分は、その続きから話せる
  `
  CREATE TABLE agents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id INTEGER NOT NULL UNIQUE REFERENCES nodes(id) ON DELETE CASCADE,
    session TEXT NOT NULL, pid INTEGER, seen INTEGER NOT NULL DEFAULT 0
  );
  INSERT OR REPLACE INTO agents (node_id, session, seen)
    SELECT min(x.node_id), r.session, 1 FROM runs r JOIN handoff_nodes x ON x.handoff_id = r.handoff_id GROUP BY r.id HAVING count(*) = 1 ORDER BY r.id;
  DROP TABLE runs; DROP TABLE sessions; DROP TABLE handoff_nodes; DROP TABLE handoffs;
  DELETE FROM changes WHERE tbl IN ('runs', 'sessions', 'handoff_nodes', 'handoffs');
  `,
  // Claude の利用状況（server/usage.ts）。usage_files は、会話記録をどこまで読んだか
  `
  CREATE TABLE usage_calls (
    id TEXT PRIMARY KEY, at TEXT NOT NULL, place TEXT NOT NULL, model TEXT NOT NULL, fast INTEGER NOT NULL DEFAULT 0,
    input INTEGER NOT NULL, write5 INTEGER NOT NULL, write1 INTEGER NOT NULL, read INTEGER NOT NULL, output INTEGER NOT NULL
  );
  CREATE INDEX usage_calls_at ON usage_calls(at);
  CREATE TABLE usage_files (path TEXT PRIMARY KEY, size INTEGER NOT NULL, place TEXT);
  CREATE TABLE usage_limits (at TEXT NOT NULL, kind TEXT NOT NULL, percent REAL NOT NULL);
  CREATE INDEX usage_limits_at ON usage_limits(at);
  `,
  // 状態に「保留」（held）を足す。CHECK は書き換えられないので表を作り直す。消した行を「元に戻す」ときに番号が重ならないよう、番号の続きも引き継ぐ
  `
  CREATE TABLE works_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id INTEGER NOT NULL UNIQUE REFERENCES nodes(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('todo','doing','review','stopped','held','done')),
    reason TEXT NOT NULL DEFAULT '', by TEXT NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  INSERT INTO works_new (id, node_id, status, reason, by, at) SELECT id, node_id, status, reason, by, at FROM works;
  DELETE FROM sqlite_sequence WHERE name = 'works_new';
  INSERT INTO sqlite_sequence (name, seq) SELECT 'works_new', seq FROM sqlite_sequence WHERE name = 'works';
  DROP TABLE works;
  ALTER TABLE works_new RENAME TO works;
  `,
  // 状態に「あとで」（later）を足す。やり方は上と同じ
  `
  CREATE TABLE works_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id INTEGER NOT NULL UNIQUE REFERENCES nodes(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('todo','doing','review','stopped','held','later','done')),
    reason TEXT NOT NULL DEFAULT '', by TEXT NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  INSERT INTO works_new (id, node_id, status, reason, by, at) SELECT id, node_id, status, reason, by, at FROM works;
  DELETE FROM sqlite_sequence WHERE name = 'works_new';
  INSERT INTO sqlite_sequence (name, seq) SELECT 'works_new', seq FROM sqlite_sequence WHERE name = 'works';
  DROP TABLE works;
  ALTER TABLE works_new RENAME TO works;
  `,
  // 作業をフェーズなどでまとめるグループ（作業マップだけ）。1つの作業が入るグループは1つまで
  `
  CREATE TABLE node_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    map_id INTEGER NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
    title TEXT NOT NULL
  );
  CREATE INDEX node_groups_map ON node_groups(map_id);
  ALTER TABLE nodes ADD COLUMN group_id INTEGER REFERENCES node_groups(id) ON DELETE SET NULL;
  CREATE INDEX nodes_group ON nodes(group_id);
  `,
  // グループの始まり（head）と終わり（tail）の丸。線をつなぐためだけのノードで、作業ではない（server/groups.ts）
  `
  ALTER TABLE nodes ADD COLUMN gate TEXT CHECK (gate IN ('head', 'tail'));
  `,
  // 時刻が来たら進める作業の予約と、利用枠の上限・勤務時間の控え（server/resume.ts）
  `
  CREATE TABLE resumes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id INTEGER NOT NULL UNIQUE REFERENCES nodes(id) ON DELETE CASCADE,
    at TEXT NOT NULL
  );
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  // 枠を超えて使った「追加利用」の、その月の累計（server/usage.ts）。used は currency の額
  `
  CREATE TABLE usage_extra (at TEXT NOT NULL, used REAL NOT NULL, currency TEXT NOT NULL);
  CREATE INDEX usage_extra_at ON usage_extra(at);
  `,
  // ほかのマップへのリンクになっているノード。先のマップが消えたら map_id は NULL になり、リンク切れとして残る
  `
  CREATE TABLE links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id INTEGER NOT NULL UNIQUE REFERENCES nodes(id) ON DELETE CASCADE,
    map_id INTEGER REFERENCES maps(id) ON DELETE SET NULL
  );
  CREATE INDEX links_map ON links(map_id);
  `,
  // 長くなった会話の引き継ぎ（server/handover.ts）。unfinished は答え終わらずに止まった会話、keep は次も前の会話のまま続ける、memo は次の会話への控え。
  // handovers は、message_id の発言から新しい会話にした記録で、session はその前の会話
  `
  ALTER TABLE agents ADD COLUMN unfinished INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agents ADD COLUMN keep INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agents ADD COLUMN memo TEXT NOT NULL DEFAULT '';
  UPDATE agents SET unfinished = 1 WHERE pid IS NOT NULL OR node_id IN (SELECT node_id FROM works WHERE reason = '途中で止めました' OR reason LIKE 'Claude Codeのエラー：%' OR reason LIKE '利用枠の上限%');
  CREATE TABLE handovers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    message_id INTEGER NOT NULL, session TEXT NOT NULL
  );
  CREATE INDEX handovers_node ON handovers(node_id);
  `,
  // 作業に付けるタグと、行き先の決まっていない頼みごと（server/intake.ts）。
  // intakes の parent_id から start_at までは、新しい作業にするときの置き場所と始める時刻。node_id は続ける先の作業、ready_at はそこで始めてよい日時
  `
  CREATE TABLE tags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    UNIQUE (node_id, name)
  );
  CREATE TABLE intakes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    map_id INTEGER NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
    title TEXT NOT NULL, text TEXT NOT NULL,
    parent_id INTEGER REFERENCES nodes(id) ON DELETE SET NULL,
    relation TEXT NOT NULL DEFAULT 'branch', in_group INTEGER NOT NULL DEFAULT 1, start_at TEXT,
    node_id INTEGER REFERENCES nodes(id) ON DELETE SET NULL,
    reason TEXT NOT NULL DEFAULT '', draft TEXT, ready_at TEXT, error TEXT NOT NULL DEFAULT ''
  );
  `,
  // 作業ごとに選んだモデル。行がなければ標準。intakes の model は、頼むときに選んだもの
  `
  CREATE TABLE work_models (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id INTEGER NOT NULL UNIQUE REFERENCES nodes(id) ON DELETE CASCADE,
    model TEXT NOT NULL
  );
  ALTER TABLE intakes ADD COLUMN model TEXT NOT NULL DEFAULT 'standard';
  `,
  // 日時を決めずにした予約の、待つ夜の0時。枠が戻る時刻の読みが変わると、at を決め直す。本人が日時を決めたものと、上限で止まったものは NULL
  `
  ALTER TABLE resumes ADD COLUMN night TEXT;
  `,
  // 一覧の「予約」で頼んだ頼みごとの、待つ夜の0時。行き先が決まって予約になるとき、resumes の night に移す（server/intake.ts）
  `
  ALTER TABLE intakes ADD COLUMN night TEXT;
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
  const progress = allProgress(db);
  const priority = priorityMaps(db);
  return (db.prepare(
    `SELECT m.id, m.title, (SELECT count(*) FROM nodes n WHERE n.map_id = m.id AND n.gate IS NULL) AS nodeCount,
       max(m.created_at, coalesce((SELECT max(created_at) FROM messages x WHERE x.map_id = m.id), ''),
         coalesce((SELECT max(w.at) FROM works w JOIN nodes n ON n.id = w.node_id WHERE n.map_id = m.id), '')) AS at
     FROM maps m ORDER BY m.id`,
  ).all() as Omit<MapInfo, "progress" | "priority">[]).map((m) => ({ ...m, progress: progress.get(m.id) ?? null, priority: priority.includes(m.id) }));
}

export function getGraph(db: Db, mapId: number): Graph | null {
  const map = listMaps(db).find((m) => m.id === mapId);
  if (!map) return null;
  const nodes = db.prepare(
    `SELECT id, map_id AS mapId, title, role, gist, kind, level, origin, interest, group_id AS groupId, gate,
       EXISTS (SELECT 1 FROM gists g WHERE g.node_id = nodes.id AND g.prev IS NOT NULL AND g.auto = nodes.gist) AS renewed,
       (SELECT count(*) FROM messages m WHERE m.node_id = nodes.id AND m.role = 'user') AS talks
     FROM nodes WHERE map_id = ? ORDER BY id`,
  ).all(mapId).map((n) => ({ ...(n as GraphNode), renewed: !!(n as GraphNode).renewed }));
  const { project, of } = workOf(db, map);
  const links = linksOf(db, mapId);
  const plain = { link: null };
  const tags = db.prepare("SELECT t.node_id AS id, t.name FROM tags t JOIN nodes n ON n.id = t.node_id WHERE n.map_id = ? ORDER BY t.id").all(mapId) as { id: number; name: string }[];
  // 合流の線（merge）は、作業マップだけで使う。会話マップに以前あったものは、DB に残っていても使わない
  const edges = db.prepare(
    `SELECT e.id, e.from_id AS fromId, e.to_id AS toId, e.kind, e.label FROM edges e
     JOIN nodes a ON a.id = e.from_id JOIN nodes b ON b.id = e.to_id
     WHERE a.map_id = ? AND b.map_id = a.map_id AND (e.kind <> 'merge' OR ?) ORDER BY e.id`,
  ).all(mapId, project ? 1 : 0) as GraphEdge[];
  // 間の線がなくなった候補は出さない
  const gaps = db.prepare(
    `SELECT g.id, g.from_id AS fromId, g.to_id AS toId, g.title, g.gist, g.reason FROM gaps g
     WHERE g.map_id = ? AND g.status = 'pending'
       AND EXISTS (SELECT 1 FROM edges e WHERE e.from_id = g.from_id AND e.to_id = g.to_id AND e.kind <> 'merge') ORDER BY g.id`,
  ).all(mapId) as Gap[];
  const groups = db.prepare("SELECT id, title FROM node_groups WHERE map_id = ? ORDER BY id").all(mapId) as Group[];
  return { map, nodes: nodes.map((n) => ({ ...n, tags: tags.filter((t) => t.id === n.id).map((t) => t.name), ...of(n.id), ...(links.get(n.id) ?? plain) })), edges, gaps, groups, project,
    intakes: db.prepare("SELECT id, title, text, node_id AS nodeId, reason, error, start_at AS startAt FROM intakes WHERE map_id = ? ORDER BY id").all(mapId) as Intake[],
    linkedFrom: db.prepare(
      `SELECT n.id AS nodeId, m.id AS mapId, m.title AS mapTitle FROM links l JOIN nodes n ON n.id = l.node_id JOIN maps m ON m.id = n.map_id
       WHERE l.map_id = ? AND m.id <> l.map_id ORDER BY n.id`,
    ).all(mapId) as Graph["linkedFrom"] };
}
