import type { Command } from "../src/commands.ts";
import { buildStructure, type Structure } from "../src/layout/structure.ts";
import type { Graph, NodeKind, Origin } from "../src/types.ts";
import { getGraph, type Db } from "./db.ts";
import { record } from "./history.ts";
import { exportMap, insertMap } from "./transfer.ts";

/** 使う人にそのまま見せてよいエラー */
export class UserError extends Error {}

export interface Result { label: string; mapId: number; nodeId: number | null; fromMapId?: number }

export function execute(db: Db, cmd: Command): Result {
  return record(db, () => run(db, cmd));
}

function graphOf(db: Db, mapId: number): Graph {
  const g = getGraph(db, mapId);
  if (!g) throw new UserError("マップが見つかりません");
  return g;
}

export function locate(db: Db, nodeId: number) {
  const row = db.prepare("SELECT map_id AS mapId FROM nodes WHERE id = ?").get(nodeId) as { mapId: number } | undefined;
  if (!row) throw new UserError("ノードが見つかりません");
  const graph = graphOf(db, row.mapId);
  return { graph, node: graph.nodes.find((n) => n.id === nodeId)!, structure: buildStructure(graph.nodes, graph.edges, graph.chapters) };
}

export const quote = (s: string) => `「${s.length > 16 ? `${s.slice(0, 16)}…` : s}」`;

export function subtree(s: Structure, root: number): number[] {
  const out = [root];
  for (let i = 0; i < out.length; i++) out.push(...s.children.get(out[i])!);
  return out;
}

/** 指定ノード以下を別のマップへ移す。外とつながる辺は切れる */
function relocate(db: Db, ids: number[], mapId: number) {
  const set = new Set(ids);
  const move = db.prepare("UPDATE nodes SET map_id = ? WHERE id = ?");
  const talk = db.prepare("UPDATE messages SET map_id = ? WHERE node_id = ?");
  for (const id of ids) { move.run(mapId, id); talk.run(mapId, id); }
  const inside = ids.join(",");
  db.prepare(`UPDATE gaps SET map_id = ? WHERE from_id IN (${inside}) AND to_id IN (${inside})`).run(mapId);
  const cut = db.prepare("DELETE FROM edges WHERE id = ?");
  const touching = db.prepare("SELECT id, from_id AS f, to_id AS t FROM edges WHERE from_id = ? OR to_id = ?");
  const crossing = new Set<number>();
  for (const id of ids) {
    for (const e of touching.all(id, id) as { id: number; f: number; t: number }[]) if (!set.has(e.f) || !set.has(e.t)) crossing.add(e.id);
  }
  for (const e of crossing) cut.run(e);
}

/** record の中で呼ぶこと */
export function run(db: Db, cmd: Command): Result {
  switch (cmd.type) {
    case "addNode": {
      graphOf(db, cmd.mapId);
      if (cmd.parentId !== null && locate(db, cmd.parentId).graph.map.id !== cmd.mapId) throw new UserError("親ノードが別のマップにあります");
      const id = Number(db.prepare("INSERT INTO nodes (map_id, title, gist, kind, level, origin) VALUES (?, ?, ?, ?, 2, 'manual')")
        .run(cmd.mapId, cmd.title, cmd.gist, cmd.kind).lastInsertRowid);
      if (cmd.parentId !== null) db.prepare("INSERT INTO edges (from_id, to_id, kind) VALUES (?, ?, ?)").run(cmd.parentId, id, cmd.relation);
      return { label: `${quote(cmd.title)}を追加`, mapId: cmd.mapId, nodeId: id };
    }
    case "updateNode": {
      const { graph } = locate(db, cmd.id);
      db.prepare("UPDATE nodes SET title = @title, gist = @gist, kind = @kind WHERE id = @id").run(cmd);
      return { label: `${quote(cmd.title)}を編集`, mapId: graph.map.id, nodeId: cmd.id };
    }
    case "deleteNode": {
      const { graph, node, structure: s } = locate(db, cmd.id);
      const parent = s.parent.get(cmd.id)!;
      const incoming = s.treeEdge.get(cmd.id);
      // 途中のノードを消しても、続きは親につなぎ直して流れを保つ
      if (parent !== null) {
        for (const child of s.children.get(cmd.id)!) {
          const e = s.treeEdge.get(child)!;
          db.prepare("UPDATE edges SET from_id = ?, kind = ? WHERE id = ?").run(parent, incoming!.kind === "flow" ? e.kind : "branch", e.id);
        }
      }
      // 章の頭を消したら、章は続きのノードが引き継ぐ
      const next = s.next.get(cmd.id)!;
      const chapter = graph.chapters.find((c) => c.headId === cmd.id);
      if (chapter && next !== null && !graph.chapters.some((c) => c.headId === next)) {
        db.prepare("UPDATE chapters SET head_id = ? WHERE id = ?").run(next, chapter.id);
      }
      db.prepare("DELETE FROM nodes WHERE id = ?").run(cmd.id);
      return { label: `${quote(node.title)}を削除`, mapId: graph.map.id, nodeId: parent ?? next };
    }
    case "addMerge": {
      const { graph, node } = locate(db, cmd.fromId);
      const to = graph.nodes.find((n) => n.id === cmd.toId);
      if (!to) throw new UserError("同じマップのノードを選んでください");
      if (cmd.fromId === cmd.toId) throw new UserError("自分自身には合流できません");
      if (graph.edges.some((e) => (e.fromId === cmd.fromId && e.toId === cmd.toId) || (e.fromId === cmd.toId && e.toId === cmd.fromId))) {
        throw new UserError("この2つはすでにつながっています");
      }
      db.prepare("INSERT INTO edges (from_id, to_id, kind, label) VALUES (?, ?, 'merge', ?)").run(cmd.fromId, cmd.toId, cmd.label);
      return { label: `${quote(node.title)}から${quote(to.title)}へ合流`, mapId: graph.map.id, nodeId: null };
    }
    case "deleteEdge": {
      const e = db.prepare("SELECT from_id AS f, to_id AS t, kind FROM edges WHERE id = ?").get(cmd.id) as { f: number; t: number; kind: string } | undefined;
      if (!e) throw new UserError("線が見つかりません");
      const { graph, node } = locate(db, e.f);
      const to = graph.nodes.find((n) => n.id === e.t)!;
      db.prepare("DELETE FROM edges WHERE id = ?").run(cmd.id);
      // 線の間に入れるはずだった候補も、行き場がなくなる
      if (e.kind !== "merge") db.prepare("DELETE FROM gaps WHERE from_id = ? AND to_id = ? AND status = 'pending'").run(e.f, e.t);
      return { label: `${quote(node.title)}から${quote(to.title)}への線を削除`, mapId: graph.map.id, nodeId: null };
    }
    case "setChapter": {
      const { graph, node } = locate(db, cmd.nodeId);
      const has = graph.chapters.some((c) => c.headId === cmd.nodeId);
      if (cmd.on && !has) db.prepare("INSERT INTO chapters (head_id) VALUES (?)").run(cmd.nodeId);
      else if (!cmd.on) db.prepare("DELETE FROM chapters WHERE head_id = ?").run(cmd.nodeId);
      return { label: `${quote(node.title)}${cmd.on ? "を章にする" : "の章を解除"}`, mapId: graph.map.id, nodeId: null };
    }
    case "createMap": {
      const mapId = Number(db.prepare("INSERT INTO maps (title) VALUES (?)").run(cmd.title).lastInsertRowid);
      const nodeId = Number(db.prepare("INSERT INTO nodes (map_id, title, kind, level, origin) VALUES (?, ?, 'topic', 1, 'manual')").run(mapId, cmd.title).lastInsertRowid);
      return { label: `マップ${quote(cmd.title)}を作成`, mapId, nodeId };
    }
    case "renameMap": {
      graphOf(db, cmd.id);
      db.prepare("UPDATE maps SET title = ? WHERE id = ?").run(cmd.title, cmd.id);
      return { label: "マップ名を変更", mapId: cmd.id, nodeId: null };
    }
    case "copyMap": {
      const src = exportMap(db, cmd.id);
      const mapId = insertMap(db, { ...src, title: `${src.title.slice(0, 94)}（コピー）` });
      return { label: `マップ${quote(src.title)}を複製`, mapId, nodeId: null };
    }
    case "deleteMap": {
      const { map } = graphOf(db, cmd.id);
      const other = db.prepare("SELECT id FROM maps WHERE id <> ? ORDER BY id LIMIT 1").get(cmd.id) as { id: number } | undefined;
      if (!other) throw new UserError("最後のマップは削除できません");
      db.prepare("DELETE FROM maps WHERE id = ?").run(cmd.id);
      return { label: `マップ${quote(map.title)}を削除`, mapId: cmd.id, nodeId: null };
    }
    case "splitMap": {
      const { graph, structure } = locate(db, cmd.nodeId);
      const ids = subtree(structure, cmd.nodeId);
      if (ids.length === graph.nodes.length) throw new UserError("マップ全体は切り分けられません。途中のノードを選んでください");
      const mapId = Number(db.prepare("INSERT INTO maps (title) VALUES (?)").run(cmd.title).lastInsertRowid);
      relocate(db, ids, mapId);
      return { label: `${quote(cmd.title)}へ切り分け`, mapId, nodeId: cmd.nodeId, fromMapId: graph.map.id };
    }
    case "moveSubtree": {
      const { graph, node, structure } = locate(db, cmd.nodeId);
      const target = graphOf(db, cmd.mapId);
      if (graph.map.id === cmd.mapId) throw new UserError("別のマップを選んでください");
      relocate(db, subtree(structure, cmd.nodeId), cmd.mapId);
      return { label: `${quote(node.title)}を${quote(target.map.title)}へ移動`, mapId: cmd.mapId, nodeId: cmd.nodeId, fromMapId: graph.map.id };
    }
    case "reparent": {
      const { graph, node, structure } = locate(db, cmd.id);
      const old = structure.treeEdge.get(cmd.id);
      if (cmd.parentId !== null) {
        if (!structure.nodes.has(cmd.parentId)) throw new UserError("移動先のノードが見つかりません");
        if (subtree(structure, cmd.id).includes(cmd.parentId)) throw new UserError(`${quote(node.title)}を自分の配下へは移せません`);
        // 移動先とすでに合流線でつながっていれば、骨格の線に置き換える
        db.prepare("DELETE FROM edges WHERE from_id = ? AND to_id = ? AND kind = 'merge'").run(cmd.parentId, cmd.id);
        if (old) db.prepare("UPDATE edges SET from_id = ?, kind = ?, label = CASE WHEN from_id = ? THEN label ELSE '' END WHERE id = ?").run(cmd.parentId, cmd.relation, cmd.parentId, old.id);
        else db.prepare("INSERT INTO edges (from_id, to_id, kind) VALUES (?, ?, ?)").run(cmd.parentId, cmd.id, cmd.relation);
      } else if (old) db.prepare("DELETE FROM edges WHERE id = ?").run(old.id);
      return { label: `${quote(node.title)}をつなぎ替え`, mapId: graph.map.id, nodeId: null };
    }
    case "approveSplit": {
      const p = db.prepare("SELECT * FROM splits WHERE id = ? AND status = 'pending'").get(cmd.id) as (Draft & { node_id: number; summary: string }) | undefined;
      if (!p) throw new UserError("この提案はもう処理されています");
      const { graph } = locate(db, p.node_id);
      const nodeId = insertDraft(db, graph.map.id, p, "ai");
      db.prepare("INSERT INTO edges (from_id, to_id, kind) VALUES (?, ?, 'branch')").run(p.node_id, nodeId);
      db.prepare("INSERT INTO messages (map_id, node_id, role, text) VALUES (?, ?, 'assistant', ?)")
        .run(graph.map.id, p.node_id, `「${p.title}」を子ノードに切り分けました。\nここまでのまとめ：${p.summary}`);
      db.prepare("UPDATE splits SET status = 'accepted' WHERE id = ?").run(cmd.id);
      return { label: `${quote(p.title)}を切り分け`, mapId: graph.map.id, nodeId };
    }
    case "dismissSplit": {
      const p = db.prepare("SELECT node_id FROM splits WHERE id = ? AND status = 'pending'").get(cmd.id) as { node_id: number } | undefined;
      if (!p) throw new UserError("この提案はもう処理されています");
      db.prepare("UPDATE splits SET status = 'dismissed' WHERE id = ?").run(cmd.id);
      return { label: "切り分け提案を見送り", mapId: locate(db, p.node_id).graph.map.id, nodeId: null };
    }
    case "approveGap": {
      const g = pendingGap(db, cmd.id);
      const edge = db.prepare("SELECT id, label FROM edges WHERE from_id = ? AND to_id = ? AND kind <> 'merge'").get(g.from_id, g.to_id) as { id: number; label: string } | undefined;
      if (!edge) throw new UserError("間の線がもうありません");
      const nodeId = insertDraft(db, g.map_id, { ...g, kind: "claim" }, "bridge");
      db.prepare("UPDATE edges SET to_id = ?, label = '' WHERE id = ?").run(nodeId, edge.id);
      db.prepare("INSERT INTO edges (from_id, to_id, kind, label) VALUES (?, ?, 'flow', ?)").run(nodeId, g.to_id, edge.label);
      db.prepare("UPDATE gaps SET status = 'accepted' WHERE id = ?").run(cmd.id);
      return { label: `補完${quote(g.title)}を承認`, mapId: g.map_id, nodeId };
    }
    case "dismissGap": {
      const g = pendingGap(db, cmd.id);
      db.prepare("UPDATE gaps SET status = 'dismissed' WHERE id = ?").run(cmd.id);
      return { label: `補完${quote(g.title)}を却下`, mapId: g.map_id, nodeId: null };
    }
  }
}

export interface Draft { title: string; gist: string; kind: NodeKind }

export function insertDraft(db: Db, mapId: number, d: Draft, origin: Origin): number {
  return Number(db.prepare("INSERT INTO nodes (map_id, title, gist, kind, level, origin) VALUES (?, ?, ?, ?, 2, ?)")
    .run(mapId, d.title.trim(), d.gist.trim(), d.kind, origin).lastInsertRowid);
}

function pendingGap(db: Db, id: number) {
  const g = db.prepare("SELECT * FROM gaps WHERE id = ? AND status = 'pending'").get(id);
  if (!g) throw new UserError("この候補はもう処理されています");
  return g as Draft & { map_id: number; from_id: number; to_id: number };
}
