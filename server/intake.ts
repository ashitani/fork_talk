import { z } from "zod";
import { startText, type Graph, type Model } from "../src/types.ts";
import { isBusy, reserveChat, startDue } from "./ai.ts";
import { setModel } from "./agent.ts";
import { ModelId } from "./models.ts";
import { askJson } from "./claude.ts";
import { getGraph, type Db } from "./db.ts";
import { execute, UserError } from "./execute.ts";
import { syncFolders } from "./project.ts";
import * as P from "./prompts.ts";
import { limitNow, limitUntil, noteLimit } from "./resume.ts";

/**
 * 頼みごとの受付。作業をむやみに増やさないよう、近い作業を探してから行き先を決める。
 * 行き先が見つかったら、本人が直せるよう少し待ってから、その作業の会話に続ける。見つからなければ新しい作業にする。
 * サーバーが起動し直しても失わないよう、始めるまでは表に置く。
 */
const line = (max: number) => z.string().trim().max(max);
const Id = z.number().int().positive();
export const NewIntake = z.object({
  mapId: Id, /** 一覧の入力欄からなら空 */ title: line(200), text: line(20000),
  /** 新しい作業にするときの置き場所。null なら、グループか完成の姿の下 */
  parentId: Id.nullable(), relation: z.enum(["flow", "branch"]), inGroup: z.boolean(),
  startAt: z.iso.datetime().nullable(), model: ModelId.default("standard"),
  /** 「予約」にしたとき。0時を過ぎて最初に枠が戻った5分後に始める（サーバーで時刻を決める） */ nightly: z.boolean().default(false),
}).refine((i) => i.title || i.text, "頼みたいことを入れてください");
export type NewIntake = z.input<typeof NewIntake>;

/** 続け先を見せてから始めるまで。「新しい作業にする」を押す間 */
const GRACE = 10_000;
/** 探しているもの。サーバーを止めると消え、次に起動したときに探し直す */
const looking = new Set<number>();

const Draft = z.object({ title: z.string(), group: z.string().nullable(), tags: z.array(z.string()) });
interface Row { id: number; map_id: number; title: string; text: string; parent_id: number | null; relation: "flow" | "branch"; in_group: number; start_at: string | null; night: string | null; node_id: number | null; draft: string | null; ready_at: string | null; error: string; model: Model }
const rowOf = (db: Db, id: number) => db.prepare("SELECT * FROM intakes WHERE id = ?").get(id) as Row | undefined;
const drop = (db: Db, id: number) => void db.prepare("DELETE FROM intakes WHERE id = ?").run(id);

export function take(db: Db, i: NewIntake & { night?: string | null }): number {
  const g = getGraph(db, i.mapId);
  if (!g?.project) throw new UserError("頼みごとを受け取れるのは、作業マップだけです");
  if (i.parentId !== null && !g.nodes.some((n) => n.id === i.parentId)) throw new UserError("親ノードが別のマップにあります");
  const id = Number(db.prepare("INSERT INTO intakes (map_id, title, text, parent_id, relation, in_group, start_at, model, night) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(i.mapId, i.title, i.text, i.parentId, i.relation, i.inGroup ? 1 : 0, i.startAt, i.model ?? "standard", i.night ?? null).lastInsertRowid);
  void look(db, id);
  return i.mapId;
}

/** 近い作業を探す。上限の間は待ち、枠が戻ってから探す */
async function look(db: Db, id: number) {
  const asked = rowOf(db, id);
  if (!asked || looking.has(id) || limitNow(db)) return;
  looking.add(id);
  try {
    const g = getGraph(db, asked.map_id)!;
    // 比べる作業がなければ、聞くまでもない
    if (!g.nodes.some((n) => n.work)) return void place(db, asked);
    const last = new Map((db.prepare("SELECT node_id AS id, text FROM messages WHERE id IN (SELECT max(id) FROM messages WHERE map_id = ? AND role = 'user' GROUP BY node_id) AND node_id IS NOT NULL").all(g.map.id) as { id: number; text: string }[]).map((m) => [m.id, m.text]));
    const r = await askJson({ system: P.NEAR, effort: "low", prompt: P.near(g, last, asked.title, asked.text) }, Draft.extend({ node: z.number().int().nullable(), reason: z.string() }));
    // 待つ間に、本人が決めたかもしれない
    const row = rowOf(db, id);
    if (!row || row.node_id !== null) return;
    const draft = JSON.stringify(Draft.parse(r));
    const to = r.node === null ? undefined : getGraph(db, row.map_id)!.nodes.find((n) => n.id === r.node && n.work);
    if (!to) return void place(db, { ...row, draft });
    db.prepare("UPDATE intakes SET node_id = ?, reason = ?, draft = ?, ready_at = ? WHERE id = ?").run(to.id, r.reason.trim().slice(0, 100), draft, new Date(Date.now() + GRACE).toISOString(), id);
  } catch (e) {
    const { message } = e as Error;
    const until = limitUntil(message, null);
    if (until) noteLimit(db, until);
    else db.prepare("UPDATE intakes SET error = ? WHERE id = ?").run(message.slice(0, 200), id);
    if (!(e instanceof UserError)) console.error(e);
  } finally {
    looking.delete(id);
  }
}

const startAt = (row: Row) => { const now = new Date().toISOString(); return row.start_at && row.start_at > now ? row.start_at : now; };
const said = (...parts: string[]) => parts.filter(Boolean).join("\n");

/** 新しい作業にして、順番が来たら始める */
function place(db: Db, row: Row): number {
  const g = getGraph(db, row.map_id)!;
  const draft = row.draft ? Draft.parse(JSON.parse(row.draft)) : null;
  const title = row.title || draft?.title.trim().slice(0, 200) || short(row.text);
  const gist = row.text === title ? "" : row.text;
  const nodeId = db.transaction(() => {
    const done = execute(db, {
      type: "addNode", mapId: row.map_id, ...spot(g, row, draft?.group ?? null), title, gist, kind: "topic",
      tags: [...new Set((draft?.tags ?? []).map((t) => t.trim().replace(/^[#＃]\s*/, "").slice(0, 30)).filter((t) => t && t !== draft?.group))].slice(0, 2),
    }).nodeId!;
    setModel(db, done, row.model);
    reserveChat(db, done, startText(title, gist), startAt(row), row.night);
    drop(db, row.id);
    return done;
  })();
  syncFolders(db);
  startDue(db);
  return nodeId;
}

/** 見出しを作れなかったときは、書き出しを使う */
const short = (text: string) => { const one = text.split("\n")[0].trim(); return one.length > 40 ? `${one.slice(0, 40)}…` : one; };

/** 新しい作業の置き場所。場所を決めて頼まれたのでなければ、グループの中か、完成の姿の下 */
function spot(g: Graph, row: Row, group: string | null): { parentId: number | null; relation: "flow" | "branch"; inGroup: boolean } {
  if (row.parent_id !== null) return { parentId: row.parent_id, relation: row.relation, inGroup: !!row.in_group };
  const to = g.groups.find((x) => x.title === group);
  const head = to && g.nodes.find((n) => n.groupId === to.id && n.gate === "head");
  const parentId = head?.id ?? g.nodes.find((n) => n.progress && !n.link)?.id ?? null;
  return { parentId, relation: g.edges.some((e) => e.fromId === parentId && e.kind !== "merge") ? "branch" : "flow", inGroup: true };
}

/** 行き先の決まった頼みごとを始め、まだのものは探し直す。前の頼みごとが動いている作業では、それが終わるのを待つ */
export function tend(db: Db) {
  for (const row of db.prepare("SELECT * FROM intakes WHERE error = '' ORDER BY id").all() as Row[]) {
    if (row.node_id === null) { void look(db, row.id); continue; }
    if (row.ready_at! > new Date().toISOString() || isBusy(db, row.node_id)) continue;
    db.transaction(() => {
      // 標準のままなら、その作業で選んであるモデルを変えない
      if (row.model !== "standard") setModel(db, row.node_id!, row.model);
      reserveChat(db, row.node_id!, said(row.title, row.text), startAt(row), row.night);
      drop(db, row.id);
    })();
    startDue(db);
  }
}

/** 本人が行き先を決め直す。new は新しい作業に、again は探し直し、drop は取り消し */
export function decide(db: Db, id: number, to: "new" | "again" | "drop"): { mapId: number; nodeId: number | null } {
  const row = rowOf(db, id);
  if (!row) throw new UserError("この頼みごとは、もう始まっています");
  if (to === "new") return { mapId: row.map_id, nodeId: place(db, row) };
  if (to === "drop") drop(db, id);
  else {
    db.prepare("UPDATE intakes SET node_id = NULL, error = '' WHERE id = ?").run(id);
    void look(db, id);
  }
  return { mapId: row.map_id, nodeId: null };
}
