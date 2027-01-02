import type { Command } from "../src/commands.ts";
import { canJoin, endsOf } from "../src/layout/groups.ts";
import { after, buildStructure, canMerge, type Structure } from "../src/layout/structure.ts";
import type { Graph, GraphNode, NodeKind, Origin } from "../src/types.ts";
import { getGraph, type Db } from "./db.ts";
import { wroteByHand } from "./gist.ts";
import { detach, dropGroup, membersOf, settleGroups } from "./groups.ts";
import { record } from "./history.ts";
import { exportMap, insertMap } from "./transfer.ts";
import { requirementChanged } from "./work.ts";

/** 使う人にそのまま見せてよいエラー */
export class UserError extends Error {}

export interface Result { label: string; mapId: number; nodeId: number | null; fromMapId?: number }

/** 画面からの操作 */
export function execute(db: Db, cmd: Command): Result {
  const was = cmd.type === "updateNode" ? locate(db, cmd.id).node.gist : "";
  const done = record(db, () => run(db, cmd));
  if (cmd.type === "updateNode" && cmd.gist !== was) wroteByHand(db, cmd.id);
  if (cmd.type === "addNode" && cmd.gist) wroteByHand(db, done.nodeId!);
  return done;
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
  return { graph, node: graph.nodes.find((n) => n.id === nodeId)!, structure: buildStructure(graph.nodes, graph.edges, graph.project !== null) };
}

export const quote = (s: string) => `「${s.length > 16 ? `${s.slice(0, 16)}…` : s}」`;

export function subtree(s: Structure, root: number): number[] {
  const out = [root];
  for (let i = 0; i < out.length; i++) out.push(...s.children.get(out[i])!);
  return out;
}

/** 作業マップの状態や作業フォルダは、よそへ持ち出せない */
function onlyTalk(g: Graph, what: string) {
  if (g.project) throw new UserError(`作業マップでは、${what}はできません`);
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

/** 合流の線を引く。すでに前後につながっていれば、何もしない */
function join(db: Db, mapId: number, from: number, to: number) {
  const g = graphOf(db, mapId);
  const s = buildStructure(g.nodes, g.edges, true);
  if (canMerge(s, from, to)) db.prepare("INSERT INTO edges (from_id, to_id, kind) VALUES (?, ?, 'merge')").run(from, to);
}

/** 幹の線をなくした作業に合流が残っていれば、いちばん古いものを幹にする */
const promote = (db: Db, mapId: number) => void db.prepare(`UPDATE edges SET kind = 'flow' WHERE id IN (
  SELECT min(e.id) FROM edges e JOIN nodes n ON n.id = e.to_id WHERE n.map_id = ? GROUP BY e.to_id HAVING sum(e.kind <> 'merge') = 0)`).run(mapId);

/** グループの丸は線をつなぐためだけのもので、作業のようには扱えない */
function notGate(n: GraphNode) {
  if (n.gate) throw new UserError(`グループ${quote(n.title)}の${n.gate === "head" ? "始まり" : "終わり"}の丸は、消したり書き換えたりできません。グループごと直すか、解除してください`);
}

/** タグの顔ぶれを置き換える。変わらない分には触らない */
function putTags(db: Db, nodeId: number, tags: string[]) {
  const now = db.prepare("SELECT name FROM tags WHERE node_id = ?").pluck().all(nodeId) as string[];
  for (const t of now) if (!tags.includes(t)) db.prepare("DELETE FROM tags WHERE node_id = ? AND name = ?").run(nodeId, t);
  for (const t of tags) if (!now.includes(t)) db.prepare("INSERT INTO tags (node_id, name) VALUES (?, ?)").run(nodeId, t);
}

/** record の中で呼ぶこと */
export function run(db: Db, cmd: Command): Result {
  switch (cmd.type) {
    case "addNode": {
      graphOf(db, cmd.mapId);
      const parent = cmd.parentId === null ? null : locate(db, cmd.parentId);
      if (parent && parent.graph.map.id !== cmd.mapId) throw new UserError("親ノードが別のマップにあります");
      // 終わりの丸の下は、グループの外。グループに入れないなら、グループの次に置く
      const outside = parent?.node.gate === "tail" || cmd.inGroup === false;
      const groupId = outside ? null : parent?.node.groupId ?? null;
      const under = parent && (outside ? endsOf(parent.graph.nodes, parent.node.id, 0)[0] : parent.node.id);
      const id = Number(db.prepare("INSERT INTO nodes (map_id, title, gist, kind, level, origin, group_id) VALUES (?, ?, ?, ?, 2, 'manual', ?)")
        .run(cmd.mapId, cmd.title, cmd.gist, cmd.kind, groupId).lastInsertRowid);
      if (under !== null) db.prepare("INSERT INTO edges (from_id, to_id, kind) VALUES (?, ?, ?)").run(under, id, cmd.relation);
      if (groupId !== null) settleGroups(db, cmd.mapId);
      if (cmd.tags) putTags(db, id, cmd.tags);
      return { label: `${quote(cmd.title)}を追加`, mapId: cmd.mapId, nodeId: id };
    }
    case "setTags": {
      const { graph, node } = locate(db, cmd.id);
      if (!node.work && !(graph.project && node.link)) throw new UserError("タグは、作業マップの作業に付けます");
      putTags(db, cmd.id, cmd.tags);
      return { label: `${quote(node.title)}のタグを変更`, mapId: graph.map.id, nodeId: null };
    }
    case "addLink": {
      const to = graphOf(db, cmd.toMapId).map;
      if (to.id === cmd.mapId) throw new UserError("リンクの先には、別のマップを選んでください");
      const { type: _, toMapId: __, ...node } = cmd;
      const title = cmd.title || to.title;
      const { nodeId } = run(db, { ...node, type: "addNode", title, kind: "topic" });
      db.prepare("INSERT INTO links (node_id, map_id) VALUES (?, ?)").run(nodeId, to.id);
      return { label: `マップ${quote(to.title)}へのリンクを追加`, mapId: cmd.mapId, nodeId };
    }
    case "mergeNodes": {
      const { graph, node, structure: s } = locate(db, cmd.id);
      if (!graph.project) throw new UserError("合流は、作業マップだけでできます");
      const into = s.nodes.get(cmd.into);
      if (!into) throw new UserError("合流先の作業が見つかりません");
      if (cmd.id === cmd.into) throw new UserError("合流先には、別の作業を選んでください");
      if (!canJoin(s, cmd.id, cmd.into)) throw new UserError("もう前後につながっている作業どうしは、合流できません");
      join(db, graph.map.id, ...endsOf(graph.nodes, cmd.id, cmd.into));
      // どこにもつながっていなかった作業なら、この線が幹になる
      promote(db, graph.map.id);
      settleGroups(db, graph.map.id);
      return { label: `${quote(node.title)}を${quote(into.title)}へ合流`, mapId: graph.map.id, nodeId: null };
    }
    case "setGroup": {
      const g = graphOf(db, cmd.mapId);
      if (!g.project) throw new UserError("グループは、作業マップだけで使えます");
      const ids = [...new Set(cmd.nodeIds)].filter((id) => !g.nodes.find((x) => x.id === id)?.gate);
      if (cmd.id === null && !ids.length) throw new UserError("まとめる作業を選んでください");
      for (const id of ids) {
        const n = g.nodes.find((x) => x.id === id);
        if (!n) throw new UserError("まとめる作業が見つかりません");
        if (!n.work && !n.link) throw new UserError("一番上の完成の姿は、グループに入れられません");
      }
      if (cmd.id !== null && !g.groups.some((x) => x.id === cmd.id)) throw new UserError("グループが見つかりません");
      const groupId = cmd.id ?? Number(db.prepare("INSERT INTO node_groups (map_id, title) VALUES (?, ?)").run(cmd.mapId, cmd.title).lastInsertRowid);
      db.prepare("UPDATE node_groups SET title = ? WHERE id = ?").run(cmd.title, groupId);
      db.prepare("UPDATE nodes SET title = ? WHERE group_id = ? AND gate IS NOT NULL").run(cmd.title, groupId);
      const put = db.prepare("UPDATE nodes SET group_id = ? WHERE id = ?");
      const was = new Map(g.nodes.map((n) => [n.id, n.groupId]));
      const leaving = membersOf(db, groupId).filter((id) => !ids.includes(id));
      const coming = ids.filter((id) => was.get(id) !== groupId);
      detach(db, [...leaving, ...coming]);
      for (const id of leaving) put.run(null, id);
      for (const id of coming) put.run(groupId, id);
      // 全部の作業が移って空になったグループは、もう要らない
      for (const old of new Set(coming.map((id) => was.get(id)!))) if (old !== null && !membersOf(db, old).length) dropGroup(db, old);
      settleGroups(db, cmd.mapId);
      return { label: `グループ${quote(cmd.title)}を${cmd.id === null ? "作成" : "変更"}`, mapId: cmd.mapId, nodeId: null };
    }
    case "addGroup": {
      const { graph, node: parent } = locate(db, cmd.parentId);
      if (!graph.project) throw new UserError("グループは、作業マップだけで使えます");
      if (graph.map.id !== cmd.mapId) throw new UserError("親ノードが別のマップにあります");
      const groupId = Number(db.prepare("INSERT INTO node_groups (map_id, title) VALUES (?, ?)").run(cmd.mapId, cmd.title).lastInsertRowid);
      settleGroups(db, cmd.mapId); // 丸を作る
      const head = db.prepare("SELECT id FROM nodes WHERE group_id = ? AND gate = 'head'").pluck().get(groupId) as number;
      db.prepare("INSERT INTO edges (from_id, to_id, kind) VALUES (?, ?, 'flow')").run(endsOf(graph.nodes, parent.id, 0)[0], head);
      return { label: `グループ${quote(cmd.title)}を追加`, mapId: cmd.mapId, nodeId: head };
    }
    case "dropGroup": {
      const g = db.prepare("SELECT map_id AS mapId, title FROM node_groups WHERE id = ?").get(cmd.id) as { mapId: number; title: string } | undefined;
      if (!g) throw new UserError("グループが見つかりません");
      dropGroup(db, cmd.id);
      settleGroups(db, g.mapId);
      return { label: `グループ${quote(g.title)}を解除`, mapId: g.mapId, nodeId: null };
    }
    case "updateNode": {
      const { graph, node } = locate(db, cmd.id);
      notGate(node);
      if (node.title !== cmd.title || node.gist !== cmd.gist) requirementChanged(db, cmd.id);
      db.prepare("UPDATE nodes SET title = @title, gist = @gist, kind = @kind WHERE id = @id").run(cmd);
      return { label: `${quote(cmd.title)}を編集`, mapId: graph.map.id, nodeId: cmd.id };
    }
    case "setInterest": {
      const { graph, node } = locate(db, cmd.id);
      notGate(node);
      db.prepare("UPDATE nodes SET interest = ? WHERE id = ?").run(cmd.interest, cmd.id);
      return { label: `${quote(node.title)}を${{ [-1]: "「微妙」に", 0: "「ふつう」に", 1: "「注目」に" }[cmd.interest]}`, mapId: graph.map.id, nodeId: null };
    }
    case "deleteNode": {
      const { graph, node, structure: s } = locate(db, cmd.id);
      notGate(node);
      const parent = s.parent.get(cmd.id)!;
      const incoming = s.treeEdge.get(cmd.id);
      // 途中のノードを消しても、続きは親につなぎ直して流れを保つ
      if (parent !== null) {
        for (const child of s.children.get(cmd.id)!) {
          const e = s.treeEdge.get(child)!;
          db.prepare("UPDATE edges SET from_id = ?, kind = ? WHERE id = ?").run(parent, incoming!.kind === "flow" ? e.kind : "branch", e.id);
        }
      }
      // 合流の線も、前後の作業につなぎ直す。もう前後につながっているなら要らない
      const kids = s.children.get(cmd.id)!;
      const joins = [
        ...s.merges.filter((e) => e.toId === cmd.id).flatMap((e) => kids.map((k) => [e.fromId, k] as const)),
        ...s.merges.filter((e) => e.fromId === cmd.id && parent !== null).map((e) => [parent!, e.toId] as const),
      ];
      db.prepare("DELETE FROM nodes WHERE id = ?").run(cmd.id);
      for (const [from, to] of joins) join(db, graph.map.id, from, to);
      if (graph.project) { promote(db, graph.map.id); settleGroups(db, graph.map.id); }
      return { label: `${quote(node.title)}を削除`, mapId: graph.map.id, nodeId: [parent ?? s.next.get(cmd.id)!].find((id) => id !== null && !s.nodes.get(id)!.gate) ?? null };
    }
    case "deleteEdge": {
      const e = db.prepare("SELECT from_id AS f, to_id AS t FROM edges WHERE id = ?").get(cmd.id) as { f: number; t: number } | undefined;
      if (!e) throw new UserError("線が見つかりません");
      const { graph, node } = locate(db, e.f);
      const to = graph.nodes.find((n) => n.id === e.t)!;
      if (node.groupId !== null && node.groupId === to.groupId && (node.gate || to.gate)) throw new UserError("グループの始まりと終わりの丸は、中の作業といつもつながっています");
      db.prepare("DELETE FROM edges WHERE id = ?").run(cmd.id);
      if (graph.project) { promote(db, graph.map.id); settleGroups(db, graph.map.id); }
      // 線の間に入れるはずだった候補も、行き場がなくなる
      db.prepare("DELETE FROM gaps WHERE from_id = ? AND to_id = ? AND status = 'pending'").run(e.f, e.t);
      return { label: `${quote(node.title)}から${quote(to.title)}への線を削除`, mapId: graph.map.id, nodeId: null };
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
      onlyTalk(graphOf(db, cmd.id), "複製");
      const src = exportMap(db, cmd.id);
      const mapId = insertMap(db, { ...src, title: `${src.title.slice(0, 94)}（コピー）` }, db.prepare("SELECT l.node_id AS nodeId, l.map_id AS mapId FROM links l JOIN nodes n ON n.id = l.node_id WHERE n.map_id = ?").all(cmd.id) as { nodeId: number; mapId: number | null }[]);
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
      onlyTalk(graph, "切り分け");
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
      onlyTalk(graph, "別のマップへの移動");
      onlyTalk(target, "別のマップからの移動");
      relocate(db, subtree(structure, cmd.nodeId), cmd.mapId);
      return { label: `${quote(node.title)}を${quote(target.map.title)}へ移動`, mapId: cmd.mapId, nodeId: cmd.nodeId, fromMapId: graph.map.id };
    }
    case "reparent": {
      const { graph, node } = locate(db, cmd.id);
      if (graph.project) regroup(db, graph, node, cmd.parentId);
      const { structure } = locate(db, cmd.id);
      const old = structure.treeEdge.get(cmd.id);
      if (cmd.parentId !== null) {
        if (!structure.nodes.has(cmd.parentId)) throw new UserError("移動先のノードが見つかりません");
        const parentId = endsOf(structure.nodes.values(), cmd.parentId, cmd.id)[0];
        if (after(structure, cmd.id).has(parentId)) throw new UserError(`${quote(node.title)}を自分の配下へは移せません`);
        if (old) db.prepare("UPDATE edges SET from_id = ?, kind = ?, label = CASE WHEN from_id = ? THEN label ELSE '' END WHERE id = ?").run(parentId, cmd.relation, parentId, old.id);
        else db.prepare("INSERT INTO edges (from_id, to_id, kind) VALUES (?, ?, ?)").run(parentId, cmd.id, cmd.relation);
      } else if (old) db.prepare("DELETE FROM edges WHERE id = ?").run(old.id);
      if (graph.project) { promote(db, graph.map.id); settleGroups(db, graph.map.id); }
      return { label: `${quote(node.title)}をつなぎ替え`, mapId: graph.map.id, nodeId: null };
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

/** つなぎ替えで、入るグループを移り先に合わせる。グループの中なら、その中の配下ごと移る。始まりの丸をつなぎ替えるときは、グループごと動く */
function regroup(db: Db, g: Graph, node: GraphNode, parentId: number | null) {
  if (node.gate === "tail") throw new UserError("グループをつなぎ替えるときは、始まりの丸を指定してください");
  const parent = g.nodes.find((n) => n.id === parentId);
  const to = parent && parent.gate !== "tail" ? parent.groupId : null;
  if (node.gate || to === node.groupId) return;
  const s = buildStructure(g.nodes, g.edges, true);
  const moving = node.groupId === null ? [node.id] : subtree(s, node.id).filter((id) => s.nodes.get(id)!.groupId === node.groupId && !s.nodes.get(id)!.gate);
  detach(db, moving);
  for (const id of moving) db.prepare("UPDATE nodes SET group_id = ? WHERE id = ?").run(to, id);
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
