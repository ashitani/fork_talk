import { STATUS, type Artifact, type Link, type MapInfo, type Progress, type Project, type Status, type Waiting, type Work } from "../src/types.ts";
import type { Db } from "./db.ts";
import { askingNodes } from "./permit.ts";
import { limitNow, reservations } from "./resume.ts";

/** 状態を変えた人。画面には「あなた」と「Claude Code」で出す */
export const ME = "あなた";
export const AGENT = "Claude Code";

/** いま Claude Code が答えているノード。作業マップの分だけ。server/ai.ts が出し入れする */
export const running = new Set<number>();
const placed = (db: Db, ids: Iterable<number>) => [...ids].flatMap((nodeId) => {
  const mapId = db.prepare("SELECT map_id FROM nodes WHERE id = ?").pluck().get(nodeId) as number | undefined;
  return mapId === undefined ? [] : [{ nodeId, mapId }];
});
export const runningNodes = (db: Db) => placed(db, running);

/** 作業マップの完成の姿。親がなく、下に作業があるか、まだひとりきりのノード。ほかはすべて作業で、状態を持つ */
const GOAL = `(n.gate IS NULL AND NOT EXISTS (SELECT 1 FROM edges e WHERE e.to_id = n.id AND e.kind <> 'merge')
  AND (EXISTS (SELECT 1 FROM edges e WHERE e.from_id = n.id AND e.kind <> 'merge') OR (SELECT count(*) FROM nodes x WHERE x.map_id = n.map_id) = 1))`;

export function allProgress(db: Db): Map<number, Progress> {
  const rows = db.prepare(
    `SELECT p.map_id AS mapId, count(n.id) AS total, coalesce(sum(w.status = 'doing'), 0) AS doing, coalesce(sum(w.status = 'review'), 0) AS review,
       coalesce(sum(w.status = 'stopped'), 0) AS stopped, coalesce(sum(w.status = 'done'), 0) AS done
     FROM projects p LEFT JOIN nodes n ON n.map_id = p.map_id AND n.gate IS NULL AND NOT EXISTS (SELECT 1 FROM links l WHERE l.node_id = n.id) AND NOT ${GOAL} LEFT JOIN works w ON w.node_id = n.id GROUP BY p.map_id`,
  ).all() as Progress[];
  return new Map(rows.map((r) => [r.mapId, r]));
}

/** すべての作業マップの、本人を待っているノード。許可を尋ねているものが先で、あとは確認待ちの古いものから */
export function waitingNodes(db: Db): Waiting[] {
  const asking = askingNodes();
  const about = db.prepare("SELECT n.id AS nodeId, n.map_id AS mapId, n.title, m.title AS mapTitle FROM nodes n JOIN maps m ON m.id = n.map_id WHERE n.id = ?");
  const asks = asking.flatMap(({ nodeId, at, note }) => {
    const node = about.get(nodeId) as Pick<Waiting, "nodeId" | "mapId" | "title" | "mapTitle"> | undefined;
    return node ? [{ ...node, at, asking: true, reason: note }] : [];
  });
  const reviews = db.prepare(
    `SELECT n.id AS nodeId, n.map_id AS mapId, n.title, m.title AS mapTitle, w.at, w.reason
     FROM works w JOIN nodes n ON n.id = w.node_id JOIN maps m ON m.id = n.map_id JOIN projects p ON p.map_id = n.map_id
     WHERE w.status = 'review' AND NOT ${GOAL} ORDER BY w.at, w.id`,
  ).all() as Omit<Waiting, "asking">[];
  return [...asks, ...reviews.filter((r) => !asking.some((a) => a.nodeId === r.nodeId)).map((r) => ({ ...r, asking: false }))];
}

/** 手が空いたら勧める「あとで」の作業。本人を待つものがほかになければ、いちばん長く置いたものを1つだけ。
    置いたばかりのものは12時間寝かせ、どれかを後回しにした直後の1時間は何も勧めない */
export function laterNode(db: Db) {
  if (waitingNodes(db).length) return null;
  return (db.prepare(
    `SELECT n.id AS nodeId, n.map_id AS mapId, n.title, w.reason FROM works w JOIN nodes n ON n.id = w.node_id JOIN projects p ON p.map_id = n.map_id
     WHERE w.status = 'later' AND w.at <= datetime('now', '-12 hours') AND NOT ${GOAL}
       AND NOT EXISTS (SELECT 1 FROM works x WHERE x.status = 'later' AND x.at > datetime('now', '-1 hours')) ORDER BY w.at, w.id LIMIT 1`,
  ).get() as { nodeId: number; mapId: number; title: string; reason: string } | undefined) ?? null;
}

/** マップの中の、ほかのマップへのリンク。作業の状態は持たず、先のマップの進み具合を見せる */
export function linksOf(db: Db, mapId: number): Map<number, { link: Link; work: null; artifacts: Artifact[]; progress: Progress | null; running: boolean; resumeAt: null }> {
  const rows = db.prepare(
    `SELECT l.node_id AS id, m.id AS mapId, coalesce(m.title, '') AS title, (SELECT count(*) FROM nodes x WHERE x.map_id = m.id AND x.gate IS NULL) AS nodeCount
     FROM links l JOIN nodes n ON n.id = l.node_id LEFT JOIN maps m ON m.id = l.map_id WHERE n.map_id = ?`,
  ).all(mapId) as (Link & { id: number })[];
  if (!rows.length) return new Map();
  const progress = allProgress(db);
  const at = new Set(runningNodes(db).map((r) => r.mapId));
  return new Map(rows.map(({ id, ...link }) => [id, { link, work: null, artifacts: [], progress: progress.get(link.mapId!) ?? null, running: at.has(link.mapId!), resumeAt: null }]));
}

/** マップの作業まわり。of はノードに足す項目を返す */
export function workOf(db: Db, map: MapInfo): { project: Project | null; of: (id: number) => { work: Work | null; artifacts: Artifact[]; progress: Progress | null; running: boolean | "ask"; resumeAt: string | null } } {
  const project = projectOf(db, map.id);
  const things = (mapId: number) => db.prepare(
    "SELECT a.id, a.node_id AS nodeId, a.place, a.note, a.by, a.at FROM artifacts a JOIN nodes n ON n.id = a.node_id WHERE n.map_id = ? ORDER BY a.id",
  ).all(mapId) as Artifact[];
  const at = new Set(runningNodes(db).map((r) => r.mapId));
  const asking = new Set(askingNodes().map((a) => a.nodeId));
  if (!project) {
    const progress = allProgress(db);
    const doors = new Map((db.prepare("SELECT p.node_id AS id, p.map_id AS mapId FROM projects p JOIN nodes n ON n.id = p.node_id WHERE n.map_id = ?").all(map.id) as { id: number; mapId: number }[])
      .map((d) => [d.id, { work: null, artifacts: things(d.mapId), progress: progress.get(d.mapId)!, running: at.has(d.mapId), resumeAt: null }]));
    return { project: null, of: (id) => doors.get(id) ?? { work: null, artifacts: [], progress: null, running: false, resumeAt: null } };
  }
  const works = new Map((db.prepare("SELECT w.node_id AS id, w.status, w.reason, w.by, w.at FROM works w JOIN nodes n ON n.id = w.node_id WHERE n.map_id = ?").all(map.id) as (Work & { id: number })[])
    .map(({ id, ...w }) => [id, w]));
  const goals = new Set(db.prepare(`SELECT n.id FROM nodes n WHERE n.map_id = ? AND ${GOAL}`).pluck().all(map.id) as number[]);
  const all = things(map.id);
  const resumes = new Map(reservations(db).map((r) => [r.nodeId, r.at]));
  const gates = new Set(db.prepare("SELECT id FROM nodes WHERE map_id = ? AND gate IS NOT NULL").pluck().all(map.id) as number[]);
  return {
    project: { folder: project.folder, origin: project.origin },
    of: (id) => ({
      work: goals.has(id) || gates.has(id) ? null : works.get(id) ?? { status: "todo", reason: "", by: "", at: "" },
      artifacts: all.filter((a) => a.nodeId === id), progress: goals.has(id) ? map.progress : null, running: asking.has(id) ? "ask" : running.has(id) || (goals.has(id) && at.has(map.id)),
      resumeAt: resumes.get(id) ?? null,
    }),
  };
}

export function projectOf(db: Db, mapId: number): Project | null {
  const row = db.prepare(
    "SELECT p.folder, n.id AS nodeId, n.map_id AS mapId, n.title FROM projects p LEFT JOIN nodes n ON n.id = p.node_id WHERE p.map_id = ?",
  ).get(mapId) as { folder: string; nodeId: number | null; mapId: number; title: string } | undefined;
  return row ? { folder: row.folder, origin: row.nodeId === null ? null : { nodeId: row.nodeId, mapId: row.mapId, title: row.title } } : null;
}

const log = (db: Db, nodeId: number, what: string, by: string) => void db.prepare("INSERT INTO work_log (node_id, what, by) VALUES (?, ?, ?)").run(nodeId, what, by);
/** 外から何か変わったかを、画面が軽く確かめるための印。「あとで」は時間がたつだけで勧める番が来るので、それも入れる */
export const pulse = (db: Db) => `${db.prepare("SELECT coalesce(max(id), 0) FROM work_log").pluck().get()}:${[...running].join()}:${askingNodes().map((a) => a.nodeId).join()}:${laterNode(db)?.nodeId ?? ""}:${reservations(db).map((r) => `${r.nodeId}@${r.at}`).join()}:${limitNow(db) ?? ""}:${db.prepare("SELECT group_concat(id || '@' || coalesce(node_id, '') || error) FROM intakes").pluck().get() ?? ""}`;

export const statusOf = (db: Db, nodeId: number) => (db.prepare("SELECT status FROM works WHERE node_id = ?").pluck().get(nodeId) as Status | undefined) ?? "todo";

/** Claude Code が本人に尋ねて終わったときの「確認待ち」の理由。本人が答えたら外す */
export const ASKED = "返事を待っています";
/** 本人が答えた。尋ねただけの「確認待ち」は終わり */
export function answered(db: Db, nodeId: number) {
  const now = db.prepare("SELECT status, reason FROM works WHERE node_id = ?").get(nodeId) as { status: Status; reason: string } | undefined;
  if (now?.status === "review" && now.reason === ASKED) setStatus(db, nodeId, "todo", "", ME);
}

export function setStatus(db: Db, nodeId: number, status: Status, reason: string, by: string) {
  const old = db.prepare("SELECT status, reason FROM works WHERE node_id = ?").get(nodeId) as { status: Status; reason: string } | undefined;
  // 「あとで」をもう一度選んだら、また今度にしたということ。日時を改めて、列の最後に回す
  if (status !== "later" && (old?.status ?? "todo") === status && (old?.reason ?? "") === reason) return;
  db.prepare(
    `INSERT INTO works (node_id, status, reason, by) VALUES (@nodeId, @status, @reason, @by)
     ON CONFLICT (node_id) DO UPDATE SET status = @status, reason = @reason, by = @by, at = datetime('now')`,
  ).run({ nodeId, status, reason, by });
  log(db, nodeId, `${STATUS[status]}${reason ? `：${reason}` : ""}`, by);
}

/** 作業の中身が変わった。完了のままでは嘘になるので、確認待ちに戻す */
export function requirementChanged(db: Db, nodeId: number) {
  if (statusOf(db, nodeId) === "done") setStatus(db, nodeId, "review", "完了のあとに中身が変わりました", ME);
}

export function putArtifact(db: Db, nodeId: number, place: string, note: string, by: string) {
  db.prepare(
    `INSERT INTO artifacts (node_id, place, note, by) VALUES (@nodeId, @place, @note, @by)
     ON CONFLICT (node_id, place) DO UPDATE SET note = @note, by = @by, at = datetime('now')`,
  ).run({ nodeId, place, note, by });
  log(db, nodeId, `成果物：${note || place}`, by);
}

export function dropArtifact(db: Db, id: number) {
  const a = db.prepare("DELETE FROM artifacts WHERE id = ? RETURNING node_id AS nodeId, place, note").get(id) as { nodeId: number; place: string; note: string } | undefined;
  if (a) log(db, a.nodeId, `成果物を外した：${a.note || a.place}`, ME);
}
