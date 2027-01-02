import { z } from "zod";
import { plainEdges } from "../src/layout/groups.ts";
import { getGraph, type Db } from "./db.ts";
import { UserError, type Result } from "./execute.ts";
import { record } from "./history.ts";
import { convertMuse, type MuseExport } from "./import-muse.ts";

const Kind = z.enum(["topic", "claim", "question", "decision"]);
const EdgeKind = z.enum(["flow", "branch", "merge"]);
const text = z.string().default("");

const Own = z.object({
  format: z.literal("fork-talk"),
  // label と body は、見出しと要旨に一本化する前に書き出したファイルにだけある。以前のファイルにある chapters（章）と、merge（合流）の線は読み飛ばす
  version: z.literal(1),
  title: z.string().trim().min(1),
  nodes: z.array(z.object({
    id: z.number(), title: z.string(), role: z.string().nullable().default(null), gist: text, kind: Kind, label: z.string().optional(), body: z.string().optional(),
    level: z.number().default(2), origin: z.enum(["original", "bridge", "ai", "manual"]), interest: z.union([z.literal(-1), z.literal(0), z.literal(1)]).default(0),
  }).transform(({ label, body, ...n }) => ({ ...n, title: label || n.title, gist: n.gist || body || "" }))).max(5000),
  edges: z.array(z.object({ fromId: z.number(), toId: z.number(), kind: EdgeKind, label: text })),
  messages: z.array(z.object({ nodeId: z.number().nullable(), role: z.enum(["user", "assistant"]), text: z.string() })).default([]),
});
type Own = z.infer<typeof Own>;

const Muse = z.object({
  currentMapId: z.number(),
  maps: z.array(z.object({ id: z.number(), title: z.string() })).min(1),
  nodes: z.array(z.object({ id: z.number(), title: z.string(), label: text, gist: text, body: text, kind: Kind, level: z.number(), origin: z.enum(["original", "bridge"]) }).loose()),
  edges: z.array(z.object({ id: z.number(), fromId: z.number(), toId: z.number(), kind: EdgeKind, label: text })),
});

export function exportMap(db: Db, mapId: number): Own {
  const g = getGraph(db, mapId);
  if (!g) throw new UserError("マップが見つかりません");
  return {
    format: "fork-talk", version: 1, title: g.map.title,
    nodes: g.nodes.filter((n) => !n.gate).map(({ mapId: _m, talks: _t, renewed: _r, work: _w, artifacts: _a, progress: _p, groupId: _g, tags: _tags, gate: _gate, link: _l, ...n }) => n),
    edges: plainEdges(g).map(({ id: _, ...e }) => e),
    messages: db.prepare("SELECT node_id AS nodeId, role, text FROM messages WHERE map_id = ? ORDER BY id").all(mapId) as Own["messages"],
  };
}

function parse(data: unknown): Own {
  const own = Own.safeParse(data);
  if (own.success) return own.data;
  const muse = Muse.safeParse(data);
  if (!muse.success) throw new UserError("読み込めない形式です。Fork Talk で書き出した JSON か、Muse の getgraph の JSON を選んでください");
  const m = convertMuse(muse.data as unknown as MuseExport);
  return { format: "fork-talk", version: 1, title: m.title, messages: [], edges: m.edges, nodes: m.nodes.map((n) => ({ ...n, interest: 0 })) };
}

/** いつも新しいマップとして読み込む。今あるマップは変えない */
export function importMap(db: Db, data: unknown): Result {
  const src = parse(data);
  return record(db, () => ({ label: `「${src.title.slice(0, 16)}」を読み込み`, mapId: insertMap(db, src), nodeId: null }));
}

/** 書き出した内容から新しいマップを作り、その id を返す。record の中で呼ぶこと。links は、複製するときに引き継ぐほかのマップへのリンク（ファイルには入れない） */
export function insertMap(db: Db, src: Own, links: { nodeId: number; mapId: number | null }[] = []): number {
  const mapId = Number(db.prepare("INSERT INTO maps (title) VALUES (?)").run(src.title).lastInsertRowid);
  const ids = new Map<number, number>();
  const node = db.prepare(`INSERT INTO nodes (map_id,title,role,gist,kind,level,origin,interest)
    VALUES (@mapId,@title,@role,@gist,@kind,@level,@origin,@interest)`);
  for (const { id, title, role, gist, kind, level, origin, interest } of src.nodes) {
    ids.set(id, Number(node.run({ mapId, title, role, gist, kind, level, origin, interest }).lastInsertRowid));
  }
  const at = (id: number) => {
    const v = ids.get(id);
    if (v === undefined) throw new UserError(`JSON の中に、存在しないノード ${id} への参照があります`);
    return v;
  };
  for (const l of links) db.prepare("INSERT INTO links (node_id, map_id) VALUES (?, ?)").run(at(l.nodeId), l.mapId);
  for (const e of src.edges) if (e.fromId !== e.toId && e.kind !== "merge") db.prepare("INSERT INTO edges (from_id,to_id,kind,label) VALUES (?,?,?,?)").run(at(e.fromId), at(e.toId), e.kind, e.label);
  for (const m of src.messages) db.prepare("INSERT INTO messages (map_id,node_id,role,text) VALUES (?,?,?,?)").run(mapId, m.nodeId === null ? null : at(m.nodeId), m.role, m.text);
  return mapId;
}
