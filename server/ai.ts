import { chapterMembers } from "../src/layout/structure.ts";
import { z } from "zod";
import { Command } from "../src/commands.ts";
import { WIDEN, type ChatState, type Graph, type Message, type RuleDraft, type Suggestion } from "../src/types.ts";
import { askJson, askText } from "./claude.ts";
import { boardNotes } from "./board.ts";
import { getGraph, type Db } from "./db.ts";
import { insertDraft, locate, quote, run, subtree, UserError, type Result } from "./execute.ts";
import { record } from "./history.ts";
import * as P from "./prompts.ts";
import { applyDrafts, readRules, tidyDrafts } from "./rules.ts";

const Kind = z.enum(["topic", "claim", "question", "decision"]);
const Relation = z.enum(["flow", "branch"]);
/** 一度誘ったら、本人がこの回数話すまでは誘わない */
const SUGGEST_REST = 4;
/** 誘うのに最低限いる、本人の発言の回数 */
const SUGGEST_FROM = { split: 2, widen: 4 };

export type Target = { nodeId: number } | { mapId: number };
const keyOf = (t: Target) => ("nodeId" in t ? `node${t.nodeId}` : `map${t.mapId}`);
/** 確認を待っているルールの案。チャットごとに最新の1回分だけを持ち、サーバーを止めると消える */
const drafts = new Map<string, RuleDraft[]>();
/** チャットごとの、最後に出した誘い。said はそのときの本人の発言の回数 */
const suggested = new Map<string, { suggestion: Suggestion; messageId: number; said: number }>();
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
  const messages = messagesOf(db, t);
  const last = suggested.get(keyOf(t));
  return {
    messages, partial: active.get(keyOf(t))?.partial ?? null, ruleDrafts: drafts.get(keyOf(t)) ?? [],
    suggestion: last && last.messageId === messages.at(-1)?.id ? last.suggestion : null,
  };
}

/** ルールの案を採用するか見送る。採用したら会話にも残し、AIにも決まったことが伝わるようにする */
export function decideRules(db: Db, t: Target, accept: boolean) {
  const list = drafts.get(keyOf(t));
  if (!list) throw new UserError("この案はもう処理されています");
  if (accept) {
    applyDrafts(list);
    say(db, t, "assistant", `マップ作りのルールに入れました。\n${list.map((d) => `・${d.text}`).join("\n")}`);
  }
  drafts.delete(keyOf(t));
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
      const notes = boardNotes(db, graph.map.id);
      const prompt = `${P.nodeContext(graph, t.nodeId)}\n\n${P.board(notes)}${P.ruleDrafts(drafts.get(key) ?? [])}<conversation>\n${P.transcript(messagesOf(db, t))}\n</conversation>\n\n最後の発言に答えてください。`;
      const said = messagesOf(db, t).filter((m) => m.role === "user");
      const before = suggested.get(key);
      const resting = said.at(-1)!.text === WIDEN || (before !== undefined && said.length - before.said < SUGGEST_REST);
      const kinds = resting ? [] : (["split", "widen"] as const).filter((k) => said.length >= SUGGEST_FROM[k]);
      const system = P.withBoard(P.NODE_CHAT, notes) + P.suggest(kinds, before?.suggestion.kind === "split" ? before.suggestion.items : []);
      const talked = await talkOrEdit(system, prompt, job.stop.signal, (d) => { job.partial += d; onText(d); });
      const { text: reply, suggestion } = talked === null
        ? { text: await editReply(db, graph.map.id, job.stop.signal, t.nodeId), suggestion: null } : takeSuggestion(talked);
      // 頼まれてこのノード自体を消したときは、報告を全体チャットに残す
      const gone = !db.prepare("SELECT 1 FROM nodes WHERE id = ?").get(t.nodeId);
      say(db, gone ? { mapId: graph.map.id } : t, "assistant", reply);
      if (suggestion && kinds.includes(suggestion.kind)) suggested.set(key, { suggestion, messageId: messagesOf(db, t).at(-1)!.id, said: said.length });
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
async function talkOrEdit(system: string, prompt: string, signal: AbortSignal, onText: (delta: string) => void): Promise<string | null> {
  const cut = new AbortController();
  let head: string | null = ""; // 印かどうかが決まるまで見せない書き出し。決まったら null
  const show = withoutMark(onText);
  try {
    const reply = await askText({ system, prompt, effort: "medium", signal: AbortSignal.any([signal, cut.signal]) }, (d) => {
      if (head === null) return show(d);
      head += d;
      const start = head.trimStart();
      if (start.startsWith(P.EDIT)) cut.abort();
      else if (!P.EDIT.startsWith(start)) { show(head); head = null; }
    });
    return reply.includes(P.EDIT) ? null : reply;
  } catch (e) {
    if (cut.signal.aborted && !signal.aborted) return null;
    throw e;
  }
}

/** 返事の最後に付いた誘いの印を外して読み取る */
export function takeSuggestion(reply: string): { text: string; suggestion: Suggestion | null } {
  const at = reply.indexOf(P.SUGGEST_MARK);
  if (at < 0) return { text: reply, suggestion: null };
  const mark = reply.slice(at);
  const items = [...new Set((/split="([^"]*)"/.exec(mark)?.[1] ?? "").split(/[｜|]/).map((x) => x.trim()).filter(Boolean))].slice(0, 5);
  // 1つだけの切り出しは誘わない
  const suggestion: Suggestion | null = items.length > 1 ? { kind: "split", items } : /^<suggest\s+widen/.test(mark) ? { kind: "widen" } : null;
  return { text: reply.slice(0, at).trim() || "（返事を作れませんでした。もう一度話しかけてください）", suggestion };
}

/** 誘いの印が始まったら、そこから先は流さない。印の書き出しかもしれない末尾は、決まるまで待つ */
function withoutMark(onText: (delta: string) => void) {
  let held = "";
  let over = false;
  return (d: string) => {
    if (over) return;
    held += d;
    const at = held.indexOf(P.SUGGEST_MARK);
    over = at >= 0;
    let keep = 0;
    if (!over) for (let n = Math.min(held.length, P.SUGGEST_MARK.length - 1); n > 0 && !keep; n--) if (P.SUGGEST_MARK.startsWith(held.slice(-n))) keep = n;
    const out = held.slice(0, over ? at : held.length - keep);
    held = held.slice(out.length);
    if (out) onText(out);
  };
}

/** 会話と、枝分かれした先の内容から、要旨を書き直す（元に戻せる）。title が true なら見出しも */
export async function summarize(db: Db, nodeId: number, title: boolean): Promise<Result> {
  const { graph, node, structure: s } = locate(db, nodeId);
  const talk = messagesOf(db, { nodeId });
  // 真っすぐ続くノードは次の話なので含めない。章の頭だけは、章の全体をまとめる
  const branches = s.children.get(nodeId)!.filter((c) => s.treeEdge.get(c)!.kind === "branch");
  const under = s.chapters.has(nodeId) ? chapterMembers(s, nodeId) : branches.flatMap((c) => subtree(s, c));
  if (!talk.length && !under.length) throw new UserError("まとめる会話も、分かれたノードもまだありません");
  const describe = (id: number) => {
    const n = s.nodes.get(id)!;
    const said = P.transcript(messagesOf(db, { nodeId: id })).slice(-2000);
    return `#${id} ${n.title}\n${n.gist}${said ? `\n会話の終わりの部分:\n${said}` : ""}`;
  };
  const prompt = [
    P.outline(graph, s),
    `<selected_node>\n#${nodeId} ${node.title}\nいまの要旨: ${node.gist || "（なし）"}\n</selected_node>`,
    talk.length ? `<conversation>\n${P.transcript(talk)}\n</conversation>` : "",
    under.length ? `<under>\n${under.map(describe).join("\n\n")}\n</under>` : "",
  ].filter(Boolean).join("\n\n");
  const r = await askJson({ system: title ? P.withRules(P.summary(true), readRules()) : P.summary(false), effort: "low", prompt }, z.object({ title: z.string().nullable(), gist: z.string() }));
  if (!r.gist.trim()) throw new UserError("要旨を作れませんでした。もう一度試してください");
  return record(db, () => {
    const now = locate(db, nodeId); // 待つ間に消されたり、別のマップへ移ったりしていないか
    const name = (title && r.title?.trim()) || now.node.title;
    db.prepare("UPDATE nodes SET title = ?, gist = ? WHERE id = ?").run(name, r.gist.trim(), nodeId);
    return { label: `${quote(name)}の要旨を更新`, mapId: now.graph.map.id, nodeId: null };
  });
}

/** 指示に沿った続きを AI の分岐として作る */
export async function branch(db: Db, nodeId: number, instruction: string): Promise<Result> {
  const { graph } = locate(db, nodeId);
  const messages = messagesOf(db, { nodeId });
  const r = await askJson({
    system: P.withRules(P.BRANCH, readRules()), effort: "medium",
    prompt: `${P.nodeContext(graph, nodeId)}\n\n${messages.length ? `<conversation>\n${P.transcript(messages)}\n</conversation>\n\n` : ""}指示：${instruction || "このノードの続きとして、次に考えるべきことを出してください。"}`,
  }, z.object({ nodes: z.array(z.object({ after: z.number().int(), relation: Relation, title: z.string(), gist: z.string(), kind: Kind })) }));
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
    prompt: `${P.outline(graph, s)}\n\n<nodes>\n${graph.nodes.map((n) => `#${n.id} ${n.title}\n${n.gist}`).join("\n\n")}\n</nodes>\n\n<links>\n${links.map((e) => `${e.fromId} → ${e.toId}${e.label ? `（${e.label}）` : ""}`).join("\n")}\n</links>\n\n<rejected>\n${rejected.map((x) => `${x.f} → ${x.t}: ${x.title}`).join("\n")}\n</rejected>`,
  }, z.object({ gaps: z.array(z.object({ from: z.number().int(), to: z.number().int(), title: z.string(), gist: z.string(), reason: z.string() })) }));
  const open = new Set(links.map((e) => `${e.fromId}-${e.toId}`));
  let found = 0;
  db.transaction(() => {
    const now = graphOf(db, mapId);
    for (const g of r.gaps) {
      const key = `${g.from}-${g.to}`;
      if (!open.delete(key) || !now.edges.some((e) => e.fromId === g.from && e.toId === g.to)) continue;
      db.prepare("INSERT INTO gaps (map_id, from_id, to_id, title, gist, reason) VALUES (?, ?, ?, ?, ?, ?)")
        .run(mapId, g.from, g.to, g.title, g.gist, g.reason);
      found++;
    }
  })();
  return found;
}

const Operation = z.object({
  op: z.enum(["addNode", "updateNode", "deleteNode", "reparent", "addMerge", "removeLine", "startChapter", "endChapter", "splitMap", "renameMap", "findGaps"]),
  ref: z.string().nullable(), node: z.string().nullable(), target: z.string().nullable(),
  title: z.string().nullable(), gist: z.string().nullable(), kind: Kind.nullable(), relation: Relation.nullable(),
});

/** 地図の変更の依頼に応える。AI が並べた操作を検証し、まとめて 1 回分として実行する。nodeId はノードのチャットで頼まれたとき */
async function editReply(db: Db, mapId: number, signal: AbortSignal, nodeId?: number): Promise<string> {
  const key = keyOf(nodeId ? { nodeId } : { mapId });
  const graph = graphOf(db, mapId);
  const notes = boardNotes(db, mapId);
  const r = await askJson({
    system: P.withBoard(P.withRules(nodeId ? P.NODE_EDIT : P.GLOBAL, readRules()), notes), effort: "medium", signal,
    prompt: `${nodeId ? P.nodeContext(graph, nodeId) : P.outline(graph)}\n\n<nodes>\n${graph.nodes.map((n) => `#${n.id} ${n.title}\n${n.gist}`).join("\n\n")}\n</nodes>\n\n${P.board(notes)}${P.ruleDrafts(drafts.get(key) ?? [])}<conversation>\n${P.transcript(messagesOf(db, nodeId ? { nodeId } : { mapId }))}\n</conversation>\n\n最後の依頼に応えてください。`,
  }, z.object({ reply: z.string(), operations: z.array(Operation), rules: z.array(z.object({ replaces: z.string().nullable(), text: z.string() })) }));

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
  const rules = tidyDrafts(r.rules);
  if (rules.length) drafts.set(key, rules);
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
      case "addNode": cmd = { type: "addNode", mapId, parentId: optional(o.target), relation, title: o.title, gist: o.gist ?? "", kind: o.kind ?? "topic" }; break;
      case "updateNode": {
        const { node: n } = locate(db, idOf(o.node));
        cmd = { type: "updateNode", id: n.id, title: o.title ?? n.title, gist: o.gist ?? n.gist, kind: o.kind ?? n.kind };
        break;
      }
      case "deleteNode": cmd = { type: "deleteNode", id: idOf(o.node) }; break;
      case "reparent": cmd = { type: "reparent", id: idOf(o.node), parentId: optional(o.target), relation }; break;
      case "addMerge": cmd = { type: "addMerge", fromId: idOf(o.node), toId: idOf(o.target), label: "合流" }; break;
      case "removeLine": {
        const [a, b] = [idOf(o.node), idOf(o.target)];
        const between = db.prepare("SELECT id FROM edges WHERE from_id = ? AND to_id = ?").pluck();
        const id = between.get(a, b) ?? between.get(b, a);
        if (!id) throw new UserError(`${quote(locate(db, a).node.title)}と${quote(locate(db, b).node.title)}は、線でつながっていません`);
        cmd = { type: "deleteEdge", id };
        break;
      }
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

