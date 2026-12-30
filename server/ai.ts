import { z } from "zod";
import { Command } from "../src/commands.ts";
import { WIDEN, type ChatState, type Graph, type Interest, type Message, type RuleDraft, type Suggestion } from "../src/types.ts";
import { askJson, askText } from "./claude.ts";
import { boardNotes } from "./board.ts";
import { getGraph, type Db } from "./db.ts";
import { isDue, lastSaid, renew, wroteByAsk } from "./gist.ts";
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

/** どれもノードの番号ごとに持ち、サーバーを止めると消える。drafts は確認を待っているルールの案で、最新の1回分だけ */
const drafts = new Map<number, RuleDraft[]>();
/** 最後に出した誘い。said はそのときの本人の発言の回数 */
const suggested = new Map<number, { suggestion: Suggestion; messageId: number; said: number }>();
/** 要旨を自動で書き直している最中のノード */
const renewing = new Set<number>();
const active = new Map<number, { partial: string; stop: AbortController; done: Promise<void> }>();

const graphOf = (db: Db, mapId: number): Graph => {
  const g = getGraph(db, mapId);
  if (!g) throw new UserError("マップが見つかりません");
  return g;
};

const messagesOf = (db: Db, nodeId: number) =>
  db.prepare("SELECT id, role, text FROM messages WHERE node_id = ? ORDER BY id").all(nodeId) as Message[];
/** 同じ地図の、すべてのノードの会話 */
const talksOf = (db: Db, g: Graph, nodeId: number) => P.talks(g, nodeId,
  db.prepare("SELECT id, node_id AS nodeId, role, text FROM messages WHERE map_id = ? AND node_id IS NOT NULL").all(g.map.id) as (Message & { nodeId: number })[]);
function say(db: Db, nodeId: number, role: Message["role"], text: string) {
  db.prepare("INSERT INTO messages (map_id, node_id, role, text) VALUES (?, ?, ?, ?)").run(locate(db, nodeId).graph.map.id, nodeId, role, text);
}

export function chatState(db: Db, nodeId: number): ChatState {
  locate(db, nodeId);
  const messages = messagesOf(db, nodeId);
  const last = suggested.get(nodeId);
  return {
    messages, partial: active.get(nodeId)?.partial ?? null, ruleDrafts: drafts.get(nodeId) ?? [],
    suggestion: last && last.messageId === messages.at(-1)?.id ? last.suggestion : null,
  };
}

/** ルールの案を採用するか見送る。採用したら会話にも残し、AIにも決まったことが伝わるようにする */
export function decideRules(db: Db, nodeId: number, accept: boolean) {
  const list = drafts.get(nodeId);
  if (!list) throw new UserError("この案はもう処理されています");
  if (accept) {
    applyDrafts(list);
    say(db, nodeId, "assistant", `マップ作りのルールに入れました。\n${list.map((d) => `・${d.text}`).join("\n")}`);
  }
  drafts.delete(nodeId);
}

export function stopChat(nodeId: number) {
  active.get(nodeId)?.stop.abort();
}

/**
 * 発言を保存して返答を作る。text が null なら、返答のない最後の発言に答え直す。
 * 画面を離れても最後まで作って保存する。
 */
export async function chat(db: Db, nodeId: number, text: string | null, onText: (delta: string) => void): Promise<void> {
  locate(db, nodeId);
  if (active.has(nodeId)) throw new UserError("まだ前の返答を作っています");
  if (text !== null) say(db, nodeId, "user", text);
  if (messagesOf(db, nodeId).at(-1)?.role !== "user") throw new UserError("答える発言がありません");
  let finish = () => {};
  const job = { partial: "", stop: new AbortController(), done: new Promise<void>((r) => { finish = r; }) };
  active.set(nodeId, job);
  try {
    const { graph, node } = locate(db, nodeId);
    const notes = boardNotes(db, graph.map.id);
    const prompt = `${P.nodeContext(graph, nodeId)}\n\n${P.board(notes)}${P.ruleDrafts(drafts.get(nodeId) ?? [])}<conversation>\n${P.transcript(messagesOf(db, nodeId))}\n</conversation>\n\n最後の発言に答えてください。`;
    const said = messagesOf(db, nodeId).filter((m) => m.role === "user");
    const before = suggested.get(nodeId);
    const resting = said.at(-1)!.text === WIDEN || (before !== undefined && said.length - before.said < SUGGEST_REST);
    const kinds = resting ? [] : (["split", "widen"] as const).filter((k) => said.length >= SUGGEST_FROM[k]);
    const invite = P.suggest(kinds, before?.suggestion.kind === "split" ? before.suggestion.items : []);
    const talked = await talkOrEdit(P.withTalks(P.withBoard(P.NODE_CHAT, notes), talksOf(db, graph, nodeId)), prompt + invite, job.stop.signal, (d) => { job.partial += d; onText(d); });
    const { text, suggestion, interests } = talked === null
      ? { text: await editReply(db, nodeId, job.stop.signal), suggestion: null, interests: [] } : takeMarks(talked);
    const reply = text + applyInterests(db, graph.map.id, interests);
    if (!db.prepare("SELECT 1 FROM nodes WHERE id = ?").get(nodeId)) {
      // 頼まれてこのノード自体を消したときは、報告を一番上のノードに残す
      const top = talked === null ? P.structureOf(graphOf(db, graph.map.id)).roots[0] : undefined;
      if (top !== undefined) say(db, top, "assistant", `${quote(node.title)}のチャットで頼まれた変更です。\n${reply}`);
      return;
    }
    say(db, nodeId, "assistant", reply);
    if (suggestion && kinds.includes(suggestion.kind)) suggested.set(nodeId, { suggestion, messageId: messagesOf(db, nodeId).at(-1)!.id, said: said.length });
  } catch (e) {
    if (!job.stop.signal.aborted) throw e;
    // 止めたときは、そこまでの文章を残す
    say(db, nodeId, "assistant", job.partial.trim() || "（停止しました）");
  } finally {
    active.delete(nodeId);
    finish();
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

const LEVEL: Record<string, Interest> = { 注目: 1, ふつう: 0, 薄く: -1 };
export interface Marks { text: string; suggestion: Suggestion | null; interests: { id: number; interest: Interest }[] }
const markAt = (text: string) => Math.min(...P.MARKS.map((m) => text.indexOf(m)).map((i) => (i < 0 ? Infinity : i)));

/** 返事の最後に付いた、誘いと注目度の印を外して読み取る */
export function takeMarks(reply: string): Marks {
  const at = markAt(reply);
  if (at === Infinity) return { text: reply, suggestion: null, interests: [] };
  const mark = reply.slice(at);
  const items = [...new Set((/<suggest\s+split="([^"]*)"/.exec(mark)?.[1] ?? "").split(/[｜|]/).map((x) => x.trim()).filter(Boolean))].slice(0, 5);
  // 1つだけの切り出しは誘わない
  const suggestion: Suggestion | null = items.length > 1 ? { kind: "split", items } : /<suggest\s+widen/.test(mark) ? { kind: "widen" } : null;
  const interests = [...mark.matchAll(/<interest\s+node="#?(\d+)"\s+level="([^"]*)"/g)].filter((m) => m[2] in LEVEL).map((m) => ({ id: Number(m[1]), interest: LEVEL[m[2]] }));
  return { text: reply.slice(0, at).trim() || (interests.length ? "" : "（返事を作れませんでした。もう一度話しかけてください）"), suggestion, interests };
}

/** 会話で本人が評価したノードに注目度を付け（1回で戻せる）、返事に添える知らせを返す */
function applyInterests(db: Db, mapId: number, list: Marks["interests"]): string {
  const now = new Map(graphOf(db, mapId).nodes.map((n) => [n.id, n.interest]));
  const news = list.filter((x) => now.has(x.id) && now.get(x.id) !== x.interest);
  if (!news.length) return "";
  const { labels } = record(db, () => {
    const labels = news.map((x) => run(db, { type: "setInterest", ...x }).label);
    return { label: labels.join("、"), mapId, labels };
  });
  return `\n\n（${labels.join("、")}しました）`;
}

/** 印が始まったら、そこから先は流さない。印の書き出しかもしれない末尾は、決まるまで待つ */
function withoutMark(onText: (delta: string) => void) {
  let held = "";
  let over = false;
  return (d: string) => {
    if (over) return;
    held += d;
    const at = markAt(held);
    over = at < Infinity;
    let keep = 0;
    if (!over) for (let n = Math.min(held.length, 8); n > 0 && !keep; n--) if (P.MARKS.some((m) => m.startsWith(held.slice(-n)))) keep = n;
    const out = held.slice(0, over ? at : held.length - keep);
    held = held.slice(out.length);
    if (out) onText(out);
  };
}

/** 会話と、枝分かれした先の内容から、要旨を作る。title が true なら見出しも。upto は材料にした最後の発言 */
async function digest(db: Db, nodeId: number, title: boolean): Promise<{ title: string | null; gist: string; upto: number }> {
  const { graph, node, structure: s } = locate(db, nodeId);
  const talk = messagesOf(db, nodeId);
  const upto = lastSaid(db, nodeId);
  // 真っすぐ続くノードは次の話なので含めない
  const branches = s.children.get(nodeId)!.filter((c) => s.treeEdge.get(c)!.kind === "branch");
  const under = branches.flatMap((c) => subtree(s, c));
  if (!talk.length && !under.length) throw new UserError("まとめる会話も、分かれたノードもまだありません");
  const describe = (id: number) => {
    const n = s.nodes.get(id)!;
    const said = P.transcript(messagesOf(db, id)).slice(-2000);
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
  return { title: r.title, gist: r.gist.trim(), upto };
}

/** 頼まれて要旨を書き直す（元に戻せる） */
export async function summarize(db: Db, nodeId: number, title: boolean): Promise<Result> {
  const r = await digest(db, nodeId, title);
  return record(db, () => {
    const now = locate(db, nodeId); // 待つ間に消されたり、別のマップへ移ったりしていないか
    const name = (title && r.title?.trim()) || now.node.title;
    db.prepare("UPDATE nodes SET title = ?, gist = ? WHERE id = ?").run(name, r.gist, nodeId);
    wroteByAsk(db, nodeId, r.upto);
    return { label: `${quote(name)}の要旨を更新`, mapId: now.graph.map.id, nodeId: null };
  });
}

/** 話していたノードを離れたときに、会話が進んでいれば要旨を書き直す。変えたら true。返事を作っている途中なら、終わるのを待つ */
export async function refreshGist(db: Db, nodeId: number): Promise<boolean> {
  await active.get(nodeId)?.done;
  if (renewing.has(nodeId) || !isDue(db, nodeId)) return false;
  renewing.add(nodeId);
  try {
    const was = locate(db, nodeId).node.gist;
    const r = await digest(db, nodeId, false);
    return renew(db, nodeId, was, r.gist, r.upto);
  } finally {
    renewing.delete(nodeId);
  }
}

/** 指示に沿った続きを AI の分岐として作る */
export async function branch(db: Db, nodeId: number, instruction: string): Promise<Result> {
  const { graph } = locate(db, nodeId);
  const messages = messagesOf(db, nodeId);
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
    prompt: `${P.outline(graph, s)}\n\n${P.gists(graph)}\n\n<links>\n${links.map((e) => `${e.fromId} → ${e.toId}${e.label ? `（${e.label}）` : ""}`).join("\n")}\n</links>\n\n<rejected>\n${rejected.map((x) => `${x.f} → ${x.t}: ${x.title}`).join("\n")}\n</rejected>`,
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
  op: z.enum(["addNode", "updateNode", "setInterest", "deleteNode", "reparent", "addMerge", "removeLine", "splitMap", "renameMap", "findGaps"]),
  ref: z.string().nullable(), node: z.string().nullable(), target: z.string().nullable(),
  title: z.string().nullable(), gist: z.string().nullable(), kind: Kind.nullable(), relation: Relation.nullable(), interest: z.number().nullable(),
});

/** 地図の変更の依頼に応える。AI が並べた操作を検証し、まとめて 1 回分として実行する */
async function editReply(db: Db, nodeId: number, signal: AbortSignal): Promise<string> {
  const { graph } = locate(db, nodeId);
  const mapId = graph.map.id;
  const notes = boardNotes(db, mapId);
  const r = await askJson({
    system: P.withTalks(P.withBoard(P.withRules(P.EDIT_MAP, readRules()), notes), talksOf(db, graph, nodeId)), effort: "medium", signal,
    prompt: `${P.nodeContext(graph, nodeId)}\n\n${P.board(notes)}${P.ruleDrafts(drafts.get(nodeId) ?? [])}<conversation>\n${P.transcript(messagesOf(db, nodeId))}\n</conversation>\n\n最後の依頼に応えてください。`,
  }, z.object({ reply: z.string(), operations: z.array(Operation), rules: z.array(z.object({ replaces: z.string().nullable(), text: z.string() })) }));

  const edits = r.operations.filter((o) => o.op !== "findGaps");
  let reply = r.reply.trim();
  if (edits.length) {
    try {
      const done = record(db, () => {
        const labels = applyOperations(db, mapId, edits);
        return { label: `チャットでの変更（${labels.length}件）`, mapId, labels };
      });
      reply += `\n\n実行した操作：\n${done.labels.map((l) => `・${l}`).join("\n")}`;
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      return `整理の途中で問題が起きたため、何も変えていません。\n理由：${e.message}`;
    }
  }
  const rules = tidyDrafts(r.rules);
  if (rules.length) drafts.set(nodeId, rules);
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
      case "setInterest": cmd = { type: "setInterest", id: idOf(o.node), interest: o.interest }; break;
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
      case "splitMap": cmd = { type: "splitMap", nodeId: idOf(o.node), title: o.title }; break;
      case "renameMap": cmd = { type: "renameMap", id: mapId, title: o.title }; break;
    }
    const parsed = Command.safeParse(cmd);
    if (!parsed.success) throw new UserError(`AIの操作 ${o.op} の指定が足りません`);
    const result = run(db, parsed.data);
    if (o.op === "updateNode" && o.gist !== null) wroteByAsk(db, idOf(o.node), lastSaid(db, idOf(o.node)));
    if (o.op === "addNode") {
      db.prepare("UPDATE nodes SET origin = 'ai' WHERE id = ?").run(result.nodeId);
      if (o.ref) refs.set(o.ref, result.nodeId!);
    }
    return result.label;
  });
}

