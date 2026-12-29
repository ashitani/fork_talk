import { chapterMembers } from "../src/layout/structure.ts";
import { z } from "zod";
import { Command } from "../src/commands.ts";
import type { ChatState, Graph, Message, SplitProposal } from "../src/types.ts";
import { askJson, askText } from "./claude.ts";
import { getGraph, type Db } from "./db.ts";
import { insertDraft, locate, run, UserError, type Result } from "./execute.ts";
import { record } from "./history.ts";
import * as P from "./prompts.ts";

const Kind = z.enum(["topic", "claim", "question", "decision"]);
const Relation = z.enum(["flow", "branch"]);
/** 切り分けを検討する間隔（本人の発言数）。毎回だと利用枠を使いすぎる */
const SPLIT_EVERY = 3;

export type Target = { nodeId: number } | { mapId: number };
const keyOf = (t: Target) => ("nodeId" in t ? `node${t.nodeId}` : `map${t.mapId}`);
const active = new Map<string, { partial: string; stop: AbortController }>();

const graphOf = (db: Db, mapId: number): Graph => {
  const g = getGraph(db, mapId);
  if (!g) throw new UserError("マップが見つかりません");
  return g;
};
const mapIdOf = (db: Db, t: Target) => ("nodeId" in t ? locate(db, t.nodeId).graph.map.id : graphOf(db, t.mapId).map.id);

function messagesOf(db: Db, t: Target): Message[] {
  return ("nodeId" in t
    ? db.prepare("SELECT id, role, text FROM messages WHERE node_id = ? ORDER BY id").all(t.nodeId)
    : db.prepare("SELECT id, role, text FROM messages WHERE map_id = ? AND node_id IS NULL ORDER BY id").all(t.mapId)) as Message[];
}
function say(db: Db, t: Target, role: Message["role"], text: string) {
  db.prepare("INSERT INTO messages (map_id, node_id, role, text) VALUES (?, ?, ?, ?)").run(mapIdOf(db, t), "nodeId" in t ? t.nodeId : null, role, text);
}

export function chatState(db: Db, t: Target): ChatState {
  mapIdOf(db, t);
  const proposal = "nodeId" in t
    ? db.prepare("SELECT id, title, gist, body FROM splits WHERE node_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1").get(t.nodeId) as SplitProposal | undefined
    : undefined;
  return { messages: messagesOf(db, t), partial: active.get(keyOf(t))?.partial ?? null, proposal: proposal ?? null };
}

export function stopChat(t: Target) {
  active.get(keyOf(t))?.stop.abort();
}

/**
 * 発言を保存して返答を作る。text が null なら、返答のない最後の発言に答え直す。
 * 画面を離れても最後まで作って保存する。
 */
export async function chat(db: Db, t: Target, text: string | null, onText: (delta: string) => void): Promise<void> {
  const key = keyOf(t);
  mapIdOf(db, t);
  if (active.has(key)) throw new UserError("まだ前の返答を作っています");
  if (text !== null) say(db, t, "user", text);
  if (messagesOf(db, t).at(-1)?.role !== "user") throw new UserError("答える発言がありません");
  const job = { partial: "", stop: new AbortController() };
  active.set(key, job);
  try {
    if ("nodeId" in t) {
      const { graph } = locate(db, t.nodeId);
      const prompt = `${P.nodeContext(graph, t.nodeId)}\n\n<conversation>\n${P.transcript(messagesOf(db, t))}\n</conversation>\n\n最後の発言に答えてください。`;
      const reply = await talkOrEdit(prompt, job.stop.signal, (d) => { job.partial += d; onText(d); })
        ?? await editReply(db, graph.map.id, job.stop.signal, t.nodeId);
      // 頼まれてこのノード自体を消したときは、報告を全体チャットに残す
      const gone = !db.prepare("SELECT 1 FROM nodes WHERE id = ?").get(t.nodeId);
      say(db, gone ? { mapId: graph.map.id } : t, "assistant", reply);
    } else {
      say(db, t, "assistant", await editReply(db, t.mapId, job.stop.signal));
    }
  } catch (e) {
    if (!job.stop.signal.aborted) throw e;
    // 止めたときは、そこまでの文章を残す
    say(db, t, "assistant", job.partial.trim() || "（停止しました）");
  } finally {
    active.delete(key);
  }
}

/** ノードの会話に答える。地図の変更を頼まれたと分かったら、そこで打ち切って null を返す */
async function talkOrEdit(prompt: string, signal: AbortSignal, onText: (delta: string) => void): Promise<string | null> {
  const cut = new AbortController();
  let head: string | null = ""; // 印かどうかが決まるまで見せない書き出し。決まったら null
  try {
    const reply = await askText({ system: P.NODE_CHAT, prompt, effort: "medium", signal: AbortSignal.any([signal, cut.signal]) }, (d) => {
      if (head === null) return onText(d);
      head += d;
      const start = head.trimStart();
      if (start.startsWith(P.EDIT)) cut.abort();
      else if (!P.EDIT.startsWith(start)) { onText(head); head = null; }
    });
    return reply.includes(P.EDIT) ? null : reply;
  } catch (e) {
    if (cut.signal.aborted && !signal.aborted) return null;
    throw e;
  }
}

/** 話が育っていれば、子ノードへの切り分けを提案する */
export async function considerSplit(db: Db, nodeId: number): Promise<void> {
  const last = (db.prepare("SELECT max(after_message) AS id FROM splits WHERE node_id = ?").get(nodeId) as { id: number | null }).id ?? 0;
  if (db.prepare("SELECT 1 FROM splits WHERE node_id = ? AND status = 'pending'").get(nodeId)) return;
  const messages = messagesOf(db, { nodeId });
  const since = messages.filter((m) => m.role === "user" && m.id > last).length;
  if (since < SPLIT_EVERY || since % SPLIT_EVERY !== 0) return;
  const { graph } = locate(db, nodeId);
  const r = await askJson({
    system: P.SPLIT, effort: "low",
    prompt: `${P.nodeContext(graph, nodeId)}\n\n<conversation>\n${P.transcript(messages)}\n</conversation>`,
  }, z.object({ split: z.boolean(), title: z.string(), label: z.string(), gist: z.string(), body: z.string(), kind: Kind, summary: z.string() }));
  if (!r.split || !r.title.trim()) return;
  locate(db, nodeId); // 待つ間に消されていないか
  db.prepare("INSERT INTO splits (node_id, title, label, gist, body, kind, summary, after_message) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(nodeId, r.title, r.label, r.gist, r.body, r.kind, r.summary, messages.at(-1)!.id);
}

/** 空の見出しと要旨を埋める。ids を渡すと、そのノードを作り直す（元に戻せる） */
export async function writeLabels(db: Db, mapId: number, ids?: number[]): Promise<void> {
  const graph = graphOf(db, mapId);
  const s = P.structureOf(graph);
  const targets = graph.nodes.filter((n) => (ids ? ids.includes(n.id) : !n.label || !n.gist));
  if (!targets.length) return;
  const describe = (id: number) => {
    const n = s.nodes.get(id)!;
    const under = s.badges.has(id) ? chapterMembers(s, id) : [];
    const inside = under.map((m) => `  - ${s.nodes.get(m)!.title}：${s.nodes.get(m)!.gist || s.nodes.get(m)!.body}`).join("\n");
    return `#${id} ${n.title}\n${n.body}${inside ? `\n配下:\n${inside}` : ""}`;
  };
  const r = await askJson({
    system: P.LABELS, effort: "low",
    prompt: `<nodes>\n${targets.map((n) => describe(n.id)).join("\n\n")}\n</nodes>\n\n上のすべてのノードに付けてください。`,
  }, z.object({ nodes: z.array(z.object({ id: z.number().int(), label: z.string(), gist: z.string() })) }));
  const known = new Set(targets.map((n) => n.id));
  const save = () => {
    // 待つ間に人が書いた分は上書きしない
    const sql = ids ? "UPDATE nodes SET label = ?, gist = ? WHERE id = ?"
      : "UPDATE nodes SET label = CASE label WHEN '' THEN ? ELSE label END, gist = CASE gist WHEN '' THEN ? ELSE gist END WHERE id = ?";
    for (const n of r.nodes) if (known.has(n.id)) db.prepare(sql).run(n.label.trim(), n.gist.trim(), n.id);
    return { label: "見出しと要旨を作り直す", mapId };
  };
  if (ids) record(db, save);
  else db.transaction(save)();
}

/** 指示に沿った続きを AI の分岐として作る */
export async function branch(db: Db, nodeId: number, instruction: string): Promise<Result> {
  const { graph } = locate(db, nodeId);
  const messages = messagesOf(db, { nodeId });
  const r = await askJson({
    system: P.BRANCH, effort: "medium",
    prompt: `${P.nodeContext(graph, nodeId)}\n\n${messages.length ? `<conversation>\n${P.transcript(messages)}\n</conversation>\n\n` : ""}指示：${instruction || "このノードの続きとして、次に考えるべきことを出してください。"}`,
  }, z.object({ nodes: z.array(z.object({ after: z.number().int(), relation: Relation, title: z.string(), label: z.string(), gist: z.string(), body: z.string(), kind: Kind })) }));
  const drafts = r.nodes.filter((n) => n.title.trim()).slice(0, 6);
  if (!drafts.length) throw new UserError("続きを作れませんでした。指示を変えて試してください");
  return record(db, () => {
    const mapId = locate(db, nodeId).graph.map.id;
    const made: number[] = [];
    for (const d of drafts) {
      const id = insertDraft(db, mapId, d, "ai");
      db.prepare("INSERT INTO edges (from_id, to_id, kind) VALUES (?, ?, ?)").run(made[d.after] ?? nodeId, id, d.relation);
      made.push(id);
    }
    return { label: `AIで${made.length}個の続きを作成`, mapId, nodeId: made[0] };
  });
}

/** つながりの飛びを探し、候補を保存する。見つかった数を返す */
export async function findGaps(db: Db, mapId: number, signal?: AbortSignal): Promise<number> {
  const graph = graphOf(db, mapId);
  const s = P.structureOf(graph);
  const pending = new Set(graph.gaps.map((g) => `${g.fromId}-${g.toId}`));
  const links = [...s.treeEdge.values()].filter((e) =>
    !pending.has(`${e.fromId}-${e.toId}`) && s.nodes.get(e.fromId)!.origin !== "bridge" && s.nodes.get(e.toId)!.origin !== "bridge");
  if (!links.length) return 0;
  const rejected = db.prepare("SELECT from_id AS f, to_id AS t, title FROM gaps WHERE map_id = ? AND status = 'dismissed'").all(mapId) as { f: number; t: number; title: string }[];
  const r = await askJson({
    system: P.GAPS, effort: "medium", signal,
    prompt: `${P.outline(graph, s)}\n\n<nodes>\n${graph.nodes.map((n) => `#${n.id} ${n.title}\n${n.body}`).join("\n\n")}\n</nodes>\n\n<links>\n${links.map((e) => `${e.fromId} → ${e.toId}${e.label ? `（${e.label}）` : ""}`).join("\n")}\n</links>\n\n<rejected>\n${rejected.map((x) => `${x.f} → ${x.t}: ${x.title}`).join("\n")}\n</rejected>`,
  }, z.object({ gaps: z.array(z.object({ from: z.number().int(), to: z.number().int(), title: z.string(), label: z.string(), gist: z.string(), body: z.string(), reason: z.string() })) }));
  const open = new Set(links.map((e) => `${e.fromId}-${e.toId}`));
  let found = 0;
  db.transaction(() => {
    const now = graphOf(db, mapId);
    for (const g of r.gaps) {
      const key = `${g.from}-${g.to}`;
      if (!open.delete(key) || !now.edges.some((e) => e.fromId === g.from && e.toId === g.to)) continue;
      db.prepare("INSERT INTO gaps (map_id, from_id, to_id, title, label, gist, body, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(mapId, g.from, g.to, g.title, g.label, g.gist, g.body, g.reason);
      found++;
    }
  })();
  return found;
}

const Operation = z.object({
  op: z.enum(["addNode", "updateNode", "deleteNode", "reparent", "addMerge", "startChapter", "endChapter", "splitMap", "renameMap", "findGaps"]),
  ref: z.string().nullable(), node: z.string().nullable(), target: z.string().nullable(),
  title: z.string().nullable(), body: z.string().nullable(), kind: Kind.nullable(), relation: Relation.nullable(),
});

/** 地図の変更の依頼に応える。AI が並べた操作を検証し、まとめて 1 回分として実行する。nodeId はノードのチャットで頼まれたとき */
async function editReply(db: Db, mapId: number, signal: AbortSignal, nodeId?: number): Promise<string> {
  const graph = graphOf(db, mapId);
  const r = await askJson({
    system: nodeId ? P.NODE_EDIT : P.GLOBAL, effort: "medium", signal,
    prompt: `${nodeId ? P.nodeContext(graph, nodeId) : P.outline(graph)}\n\n<nodes>\n${graph.nodes.map((n) => `#${n.id} ${n.title}\n${n.body}`).join("\n\n")}\n</nodes>\n\n<conversation>\n${P.transcript(messagesOf(db, nodeId ? { nodeId } : { mapId }))}\n</conversation>\n\n最後の依頼に応えてください。`,
  }, z.object({ reply: z.string(), operations: z.array(Operation) }));

  const edits = r.operations.filter((o) => o.op !== "findGaps");
  let reply = r.reply.trim();
  if (edits.length) {
    try {
      const done = record(db, () => {
        const labels = applyOperations(db, mapId, edits);
        return { label: `${nodeId ? "チャットでの変更" : "全体チャットの整理"}（${labels.length}件）`, mapId, labels };
      });
      reply += `\n\n実行した操作：\n${done.labels.map((l) => `・${l}`).join("\n")}`;
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      return `整理の途中で問題が起きたため、何も変えていません。\n理由：${e.message}`;
    }
  }
  if (r.operations.some((o) => o.op === "findGaps")) {
    const n = await findGaps(db, mapId, signal);
    reply += `\n\n${n ? `橋渡しの候補を${n}件、地図に出しました。` : "埋めるべき隙間は見つかりませんでした。"}`;
  }
  return reply;
}

function applyOperations(db: Db, mapId: number, ops: z.infer<typeof Operation>[]): string[] {
  const refs = new Map<string, number>();
  const idOf = (v: string | null): number => {
    const id = refs.get(v ?? "") ?? Number((v ?? "").replace(/^#/, ""));
    // 別のマップのノードには触らせない
    if (!Number.isInteger(id) || !db.prepare("SELECT 1 FROM nodes WHERE id = ? AND map_id = ?").get(id, mapId)) throw new UserError(`ノード ${v ?? "（指定なし）"} が見つかりません`);
    return id;
  };
  const optional = (v: string | null) => (v === null ? null : idOf(v));
  return ops.map((o) => {
    const relation = o.relation ?? "branch";
    let cmd: unknown;
    switch (o.op) {
      case "addNode": cmd = { type: "addNode", mapId, parentId: optional(o.target), relation, title: o.title, body: o.body ?? "", kind: o.kind ?? "topic" }; break;
      case "updateNode": {
        const { node: n } = locate(db, idOf(o.node));
        const rewritten = (o.title !== null && o.title !== n.title) || (o.body !== null && o.body !== n.body);
        // 内容が変わったら見出しと要旨は空にし、あとで作り直す
        cmd = { type: "updateNode", id: n.id, title: o.title ?? n.title, body: o.body ?? n.body, kind: o.kind ?? n.kind, label: rewritten ? "" : n.label, gist: rewritten ? "" : n.gist };
        break;
      }
      case "deleteNode": cmd = { type: "deleteNode", id: idOf(o.node) }; break;
      case "reparent": cmd = { type: "reparent", id: idOf(o.node), parentId: optional(o.target), relation }; break;
      case "addMerge": cmd = { type: "addMerge", fromId: idOf(o.node), toId: idOf(o.target), label: "合流" }; break;
      case "startChapter": case "endChapter": cmd = { type: "setChapter", nodeId: idOf(o.node), on: o.op === "startChapter" }; break;
      case "splitMap": cmd = { type: "splitMap", nodeId: idOf(o.node), title: o.title }; break;
      case "renameMap": cmd = { type: "renameMap", id: mapId, title: o.title }; break;
    }
    const parsed = Command.safeParse(cmd);
    if (!parsed.success) throw new UserError(`AIの操作 ${o.op} の指定が足りません`);
    const result = run(db, parsed.data);
    if (o.op === "addNode") {
      db.prepare("UPDATE nodes SET origin = 'ai' WHERE id = ?").run(result.nodeId);
      if (o.ref) refs.set(o.ref, result.nodeId!);
    }
    return result.label;
  });
}

