import { z } from "zod";
import { Command } from "../src/commands.ts";
import { resolve } from "node:path";
import { COMPARE_HEAD, startText, WIDEN, type ChatState, type Graph, type Interest, type Message, type Model, type ProjectDraft, type RuleDraft, type Status, type Suggestion } from "../src/types.ts";
import { endsOf } from "../src/layout/groups.ts";
import { adopt, follow, isUnfinished, launch, leftovers, modelOf, seenOf, setModel, setSeen, setUnfinished } from "./agent.ts";
import { askingNodes, asksOf } from "./permit.ts";
import { handedAt, handOver, handoverOf, keepOn, leftBy, putMemo, recordOf } from "./handover.ts";
import { existsSync } from "node:fs";
import { askJson, askText } from "./claude.ts";
import { boardNotes } from "./board.ts";
import { getGraph, listMaps, type Db } from "./db.ts";
import { isDue, lastSaid, renew, wroteByAsk } from "./gist.ts";
import { execute, insertDraft, locate, quote, run, subtree, UserError, type Result } from "./execute.ts";
import { record } from "./history.ts";
import * as P from "./prompts.ts";
import { checkPlace, REPO, requirementsFile, syncFolders, touched } from "./project.ts";
import { AGENT, answered, ASKED, ME, putArtifact, requirementChanged, running, setStatus, statusOf } from "./work.ts";
import { clearLimit, limitNow, isNightly, limitUntil, noteLimit, reservations, reserve, reservedAt, unreserve } from "./resume.ts";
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
/** 自動判定が断った操作。次に話すと消える */
const denied = new Map<number, ChatState["denied"]>();
const active = new Map<number, { partial: string; since: number; stop: AbortController; done: Promise<void> }>();

const graphOf = (db: Db, mapId: number): Graph => {
  const g = getGraph(db, mapId);
  if (!g) throw new UserError("マップが見つかりません");
  return g;
};

const messagesOf = (db: Db, nodeId: number) =>
  db.prepare("SELECT id, role, text FROM messages WHERE node_id = ? ORDER BY id").all(nodeId) as Message[];
/** 同じ地図の、すべてのノードの会話 */
const talksOf = (db: Db, g: Graph, nodeId: number, limit?: number) => P.talks(g, nodeId,
  db.prepare("SELECT id, node_id AS nodeId, role, text FROM messages WHERE map_id = ? AND node_id IS NOT NULL").all(g.map.id) as (Message & { nodeId: number })[], limit);
/** 作業する Claude Code に渡す分。会話は前後の作業の分だけにし、ほかは要るときに読んでもらう */
const nearTalksOf = (db: Db, g: Graph, nodeId: number) => P.withNearTalks(P.nodeContext(g, nodeId, true), talksOf(db, P.around(g, nodeId), nodeId, P.NEAR_TALKS), db.memory ? "" : resolve(db.name));
function say(db: Db, nodeId: number, role: Message["role"], text: string) {
  db.prepare("INSERT INTO messages (map_id, node_id, role, text) VALUES (?, ?, ?, ?)").run(locate(db, nodeId).graph.map.id, nodeId, role, text);
  if (role === "user") answered(db, nodeId);
}
/** 発言が番号や直リンクで指した、別のマップのノード */
const referredIn = (db: Db, g: Graph, text: string) => P.referred(P.numbersIn(text)
  .filter((id) => !g.nodes.some((n) => n.id === id) && db.prepare("SELECT 1 FROM nodes WHERE id = ?").get(id)).slice(0, 5).map((id) => locate(db, id)));

export function chatState(db: Db, nodeId: number): ChatState {
  const { project } = locate(db, nodeId).graph;
  const messages = messagesOf(db, nodeId);
  const last = suggested.get(nodeId);
  return {
    model: modelOf(db, nodeId), messages, partial: active.get(nodeId)?.partial ?? null, since: active.get(nodeId)?.since ?? null, ruleDrafts: drafts.get(nodeId) ?? [],
    asks: asksOf(nodeId), denied: denied.get(nodeId) ?? [], resumeAt: reservedAt(db, nodeId), nightly: isNightly(db, nodeId), limit: limitNow(db),
    handover: project && !active.has(nodeId) ? handoverOf(db, nodeId, project.folder) : null, handed: handedAt(db, nodeId),
    suggestion: last && last.messageId === messages.at(-1)?.id ? last.suggestion : null,
  };
}

/** 作業マップには、元になった会話マップのノードと、そこでの会話も渡す */
function originOf(db: Db, g: Graph): string {
  const o = g.project?.origin;
  return o ? P.origin(graphOf(db, o.mapId), o.nodeId, messagesOf(db, o.nodeId)) : "";
}
/** 地図を作る係の決まり。作業マップでは、選ぶための分類の代わりに、作業の並べ方を守る */
const making = (db: Db, g: Graph, system: string) => g.project ? P.withWork(system, originOf(db, g)) : P.withRules(system, readRules());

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

/** ターミナルで続けてきた Claude Code の会話を、作業マップのノードにつなぐ */
export function adoptChat(db: Db, nodeId: number, session: string) {
  const { graph } = locate(db, nodeId);
  if (!graph.project) throw new UserError("会話をつなげるのは、作業マップのノードだけです");
  if (messagesOf(db, nodeId).length || seenOf(db, nodeId)) throw new UserError("このノードでは、もう会話が始まっています");
  if (!existsSync(recordOf(graph.project.folder, session))) throw new UserError("この作業フォルダには、その番号の会話がありません");
  say(db, nodeId, "assistant", "ここまでは、ターミナルの Claude Code で話しました。続きはここで話せます。ターミナルの側ではもう話さないでください（会話が2つに分かれます）。");
  adopt(db, nodeId, session, lastSaid(db, nodeId));
}

/** 長くなった会話でも、次の1回は新しくせずに続ける */
export function keepChat(db: Db, nodeId: number, keep: boolean) {
  locate(db, nodeId);
  keepOn(db, nodeId, keep);
}

/** 次の発言から使うモデルを選ぶ */
export function pickModel(db: Db, nodeId: number, model: Model) {
  if (!locate(db, nodeId).graph.project) throw new UserError("モデルを選べるのは、作業マップのノードだけです");
  setModel(db, nodeId, model);
}

export function stopChat(nodeId: number) {
  active.get(nodeId)?.stop.abort();
}

/**
 * 発言を保存して返答を作る。text が null なら、返答のない最後の発言に答え直す。
 * 画面を離れても最後まで作って保存する。
 * 作業マップでは、利用枠の上限の間に話したことは預かり、枠が戻ってから答える。null なら、本人が急いでいるので上限でも試す。
 */
export async function chat(db: Db, nodeId: number, text: string | null, onText: (delta: string) => void): Promise<void> {
  const { graph, node } = locate(db, nodeId);
  if (node.link) throw new UserError("ほかのマップへのリンクでは話せません。リンクの先のマップで話してください");
  if (active.has(nodeId)) throw new UserError("まだ前の返答を作っています");
  if (text !== null) say(db, nodeId, "user", text);
  if (messagesOf(db, nodeId).at(-1)?.role !== "user") throw new UserError("答える発言がありません");
  const limit = text !== null && graph.project ? limitNow(db) : null;
  if (limit) return reserve(db, nodeId, limit);
  unreserve(db, nodeId);
  await reply(db, nodeId, false, onText);
}

/** いま答えている途中か、始める予約があるか。そこへ話しかけると、前の頼みごとと混ざる */
export const isBusy = (db: Db, nodeId: number) => active.has(nodeId) || reservedAt(db, nodeId) !== null;

/** 発言を預かり、at（ISO）になったら答え始める。night は、日時を決めずに夜へまかせたときの、その夜の0時 */
export function reserveChat(db: Db, nodeId: number, text: string, at: string, night: string | null = null) {
  if (!locate(db, nodeId).graph.project) throw new UserError("予約できるのは、作業マップのノードだけです");
  if (active.has(nodeId)) throw new UserError("まだ前の返答を作っています");
  say(db, nodeId, "user", text);
  reserveFrom(db, nodeId, at, night);
}
/** 上限の間は、戻るまで延ばして予約する */
function reserveFrom(db: Db, nodeId: number, at: string, night: string | null) {
  const limit = limitNow(db);
  reserve(db, nodeId, limit && limit > at ? limit : at, night);
}
/** 予約の日時を変える */
export function moveReservation(db: Db, nodeId: number, at: string, night: string | null = null) {
  if (!reservedAt(db, nodeId)) throw new UserError("予約はもうありません。始まったか、取り消されています");
  if (Date.parse(at) <= Date.now()) throw new UserError("もう過ぎた日時です。先の日時を選んでください");
  reserveFrom(db, nodeId, new Date(at).toISOString(), night);
}

/** 作業を足し、書かれた要件のまま、そのノードで進め始める。終わるのは待たない。startAt（ISO）があれば、その時刻に始める */
export function addAndStart(db: Db, cmd: Extract<Command, { type: "addNode" }>, startAt: string | null = null, model: Model = "standard"): Result {
  if (!graphOf(db, cmd.mapId).project) throw new UserError("すぐ進められるのは、作業マップの作業だけです");
  const done = execute(db, cmd);
  const nodeId = done.nodeId!;
  setModel(db, nodeId, model);
  syncFolders(db);
  if (startAt && Date.parse(startAt) > Date.now()) {
    say(db, nodeId, "user", startText(cmd.title, cmd.gist));
    reserveFrom(db, nodeId, new Date(startAt).toISOString(), null);
  } else inBackground(db, nodeId, startText(cmd.title, cmd.gist));
  return done;
}

/** 画面から切り離して話す */
function inBackground(db: Db, nodeId: number, text: string | null) {
  void chat(db, nodeId, text, () => {}).then(() => syncFolders(db)).catch((e: Error) => {
    console.error(`裏で進める作業: ${e.message}`);
    // 頼んだ画面はもう閉じているので、止まったことは地図に出す
    if (db.prepare("SELECT 1 FROM nodes WHERE id = ?").get(nodeId) && locate(db, nodeId).node.work && statusOf(db, nodeId) !== "stopped") setStatus(db, nodeId, "stopped", `${CRASHED}${e.message}`.slice(0, 200), AGENT);
  });
}

/** ひとりでに始めるのは、動いているものがこの数になるまで。戻ったばかりの枠を、一度に使い切らないため。許可を待って止まっているものは数えない */
const AT_ONCE = 2;
/** 時刻の来た予約を、早いものから始める */
export function startDue(db: Db) {
  const now = new Date().toISOString();
  for (const { nodeId, at } of reservations(db)) {
    if (at > now || running.size - askingNodes().length >= AT_ONCE) return;
    if (active.has(nodeId)) continue;
    // 答える発言がもうなければ、予約だけを片づける
    if (messagesOf(db, nodeId).at(-1)?.role === "user") inBackground(db, nodeId, null);
    else unreserve(db, nodeId);
  }
}

/** 作業マップの返事は、サーバーが止まっても作業フォルダで続いている。その続きを受け取る */
export function resumeChats(db: Db) {
  for (const nodeId of leftovers(db)) void reply(db, nodeId, true, () => {}).catch((e: Error) => console.error(`作業の続き: ${e.message}`));
}

async function reply(db: Db, nodeId: number, resumed: boolean, onText: (delta: string) => void): Promise<void> {
  let finish = () => {};
  denied.delete(nodeId);
  // 起動し直したあとも、頼まれたときから数える
  const asked = db.prepare("SELECT max(created_at) FROM messages WHERE node_id = ? AND role = 'user'").pluck().get(nodeId) as string | null;
  const job = { partial: "", since: resumed && asked ? Date.parse(`${asked.replace(" ", "T")}Z`) : Date.now(), stop: new AbortController(), done: new Promise<void>((r) => { finish = r; }) };
  active.set(nodeId, job);
  try {
    const { graph, node } = locate(db, nodeId);
    if (graph.project) running.add(nodeId);
    if (graph.project) return await work(db, nodeId, resumed, job, onText);
    const notes = boardNotes(db, graph.map.id);
    const prompt = `${P.nodeContext(graph, nodeId)}\n\n${P.board(notes)}${P.ruleDrafts(drafts.get(nodeId) ?? [])}<conversation>\n${P.transcript(messagesOf(db, nodeId))}\n</conversation>${referredIn(db, graph, messagesOf(db, nodeId).at(-1)!.text)}\n\n最後の発言に答えてください。`;
    const said = messagesOf(db, nodeId).filter((m) => m.role === "user");
    const before = suggested.get(nodeId);
    const resting = said.at(-1)!.text === WIDEN || said.at(-1)!.text.startsWith(COMPARE_HEAD) || (before !== undefined && said.length - before.said < SUGGEST_REST);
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
    if (!job.stop.signal.aborted) {
      // 上限で止まったら、枠が戻ってからひとりでに続ける。会話マップでは本人が見ているので、その場で知らせるだけ
      const until = running.has(nodeId) && db.prepare("SELECT 1 FROM nodes WHERE id = ?").get(nodeId) ? e instanceof LimitError ? e.until : limitUntil((e as Error).message, null) : null;
      if (!until) throw e;
      noteLimit(db, until);
      reserve(db, nodeId, until);
      return;
    }
    // 止めたときは、そこまでの文章を残す
    if (!db.prepare("SELECT 1 FROM nodes WHERE id = ?").get(nodeId)) return;
    say(db, nodeId, "assistant", job.partial.trim() || "（停止しました）");
    if (seenOf(db, nodeId)) setSeen(db, nodeId, lastSaid(db, nodeId));
  } finally {
    active.delete(nodeId);
    running.delete(nodeId);
    finish();
  }
}

/** エラーで止まったときの理由の書き出し。次に答えられたら、もう止まっていないと分かる */
const CRASHED = "Claude Codeのエラー：";
const LIMITED = "利用枠の上限で止まりました";
/** 利用枠の上限。until は、再開してよい日時（ISO） */
class LimitError extends UserError { constructor(readonly until: string) { super(LIMITED); } }

/** 作業マップのノードで話す。答えるのは、作業フォルダの Claude Code */
async function work(db: Db, nodeId: number, resumed: boolean, job: { partial: string; stop: AbortController }, onText: (delta: string) => void) {
  const { graph, node } = locate(db, nodeId);
  const { folder } = graph.project!;
  const was = node.work;
  const since = Date.now();
  const said = messagesOf(db, nodeId);
  const asked = said.findLast((m) => m.role === "user");
  if (!asked) return;
  const unfinished = isUnfinished(db, nodeId);
  if (!resumed) {
    handOver(db, nodeId, folder, asked.id);
    const left = seenOf(db, nodeId) ? null : leftBy(db, nodeId, folder);
    const system = P.agent(nearTalksOf(db, graph, nodeId), originOf(db, graph), requirementsFile(folder), folder === REPO);
    // 途中で切れた返事をやり直すときは、済んだところを繰り返させない
    const ask = (asked.id <= seenOf(db, nodeId) ? `（前の返事は、途中で止まりました。済んだところを確かめて、その続きから進めてください）\n\n${asked.text}` : asked.text) + referredIn(db, graph, asked.text);
    const news = said.filter((m) => m.id > seenOf(db, nodeId) && m.id < asked.id);
    launch(db, nodeId, folder, system, left ? P.handover(news, left.memo, left.record, ask) : news.length ? `<earlier note="このノードで、あなたの知らないうちにあったやりとり">\n${P.transcript(news)}\n</earlier>\n\n${ask}` : ask);
  }
  const set = (id: number, status: Status, reason: string, by: string) => { if (locate(db, id).node.work) setStatus(db, id, status, reason, by); };
  const turn = await follow(db, nodeId, job.stop.signal, (all) => {
    const now = P.withoutMarks(all);
    if (now.length <= job.partial.length) return;
    const more = now.slice(job.partial.length);
    job.partial = now;
    onText(more);
  }, () => set(nodeId, "doing", "", AGENT));
  if (!turn) return;
  const { ok, text, began } = turn;
  if (turn.denied.length) denied.set(nodeId, turn.denied);
  // 話し始めていれば、本人の発言までは相手も知っている
  if (began) setSeen(db, nodeId, asked.id);
  else setUnfinished(db, nodeId, unfinished);
  const busy = statusOf(db, nodeId) === "doing";
  if (job.stop.signal.aborted) {
    if (busy) set(nodeId, "review", "途中で止めました", ME);
    job.stop.signal.throwIfAborted();
  }
  if (!ok) {
    const until = limitUntil(text, turn.rate);
    if (until) {
      if (busy) set(nodeId, "stopped", LIMITED, AGENT);
      throw new LimitError(until);
    }
    if (busy) set(nodeId, "stopped", `${CRASHED}${text}`.slice(0, 200), AGENT);
    // 会話の記録が Claude Code の側から消えていたら、次は初めから話す
    if (/No conversation found/i.test(text)) setSeen(db, nodeId, 0);
    throw new UserError(`Claude Code が止まりました: ${text.slice(0, 300)}`);
  }
  clearLimit(db, since);
  setUnfinished(db, nodeId, false);
  const { memo, body } = P.takeMemo(text);
  if (memo) putMemo(db, nodeId, memo);
  // コマンドで調べただけなら、もとの状態に戻す。サーバーやエラーで途切れていた間のことは分からないので、見てもらう
  const crashed = was?.status === "stopped" && (was.reason.startsWith(CRASHED) || was.reason === LIMITED);
  if (busy && was && !resumed && !crashed && !touched(folder, since)) set(nodeId, was.status, was.reason, was.by || AGENT);
  else if (busy || crashed) set(nodeId, "review", "", AGENT);
  for (const m of P.workMarks(body)) {
    const id = Number(m.node?.replace("#", "") ?? nodeId);
    if (!graph.nodes.some((n) => n.id === id) || !db.prepare("SELECT 1 FROM nodes WHERE id = ?").get(id)) continue;
    // 保留と「あとで」は本人が決めたこと。手を動かし直したときだけ外れ、印では外さない
    const held = ["held", "later"].includes(statusOf(db, id));
    if (m.name === "ready" && !held) set(id, "review", "", AGENT);
    if (m.name === "stuck" && !held) set(id, "stopped", (m.reason ?? "").slice(0, 200), AGENT);
    // 止まっている作業と終わった作業は、尋ねただけでは動かさない
    if (m.name === "ask" && ["todo", "doing"].includes(statusOf(db, nodeId))) set(nodeId, "review", ASKED, AGENT);
    if (m.name === "artifact") try { putArtifact(db, id, checkPlace(m.place ?? "", folder), (m.note ?? "").slice(0, 200), AGENT); } catch (e) { console.error(`成果物: ${(e as Error).message}`); }
  }
  const edit = body.includes(P.EDIT);
  const words = P.withoutMarks(body).trim();
  const answer = [words, edit ? await editReply(db, nodeId, job.stop.signal) : ""].filter(Boolean).join("\n\n") || "（終わりました）";
  if (!db.prepare("SELECT 1 FROM nodes WHERE id = ?").get(nodeId)) {
    const top = P.structureOf(graphOf(db, graph.map.id)).roots[0];
    if (top !== undefined) say(db, top, "assistant", `${quote(node.title)}のチャットで頼まれた変更です。\n${answer}`);
    return;
  }
  say(db, nodeId, "assistant", answer);
  // 地図を書き換えたのは別の係なので、その報告は次のときに伝える
  if (!edit) setSeen(db, nodeId, lastSaid(db, nodeId));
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

const LEVEL: Record<string, Interest> = { 注目: 1, ふつう: 0, 微妙: -1 };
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
  const under = branches.flatMap((c) => subtree(s, c)).filter((c) => !s.nodes.get(c)!.gate);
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
  const r = await askJson({ system: title || graph.project ? making(db, graph, P.summary(title)) : P.summary(false), effort: "low", prompt }, z.object({ title: z.string().nullable(), gist: z.string() }));
  if (!r.gist.trim()) throw new UserError("要旨を作れませんでした。もう一度試してください");
  return { title: r.title, gist: r.gist.trim(), upto };
}

/** 頼まれて要旨を書き直す（元に戻せる） */
export async function summarize(db: Db, nodeId: number, title: boolean): Promise<Result> {
  const r = await digest(db, nodeId, title);
  return record(db, () => {
    const now = locate(db, nodeId); // 待つ間に消されたり、別のマップへ移ったりしていないか
    const name = (title && r.title?.trim()) || now.node.title;
    if (name !== now.node.title || r.gist !== now.node.gist) requirementChanged(db, nodeId);
    db.prepare("UPDATE nodes SET title = ?, gist = ? WHERE id = ?").run(name, r.gist, nodeId);
    wroteByAsk(db, nodeId, r.upto);
    return { label: `${quote(name)}の要旨を更新`, mapId: now.graph.map.id, nodeId: null };
  });
}

/** 話していたノードを離れたときに、会話が進んでいれば要旨を書き直す。変えたら true。返事を作っている途中なら、終わるのを待つ */
export async function refreshGist(db: Db, nodeId: number): Promise<boolean> {
  await active.get(nodeId)?.done;
  if (renewing.has(nodeId) || !isDue(db, nodeId)) return false;
  // 作業マップの要旨は作業そのものなので、本人の知らないうちには書き換えない
  if (locate(db, nodeId).graph.project) return false;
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
    system: making(db, graph, P.BRANCH), effort: "medium",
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

/** 作業マップの下書き。会話マップのノードからか、本人が書いた「作りたいもの」から */
export async function draftProject(db: Db, nodeId: number | null, wish: string): Promise<ProjectDraft> {
  const parts: string[] = [];
  if (nodeId !== null) {
    const { graph } = locate(db, nodeId);
    const said = messagesOf(db, nodeId);
    parts.push(P.nodeContext(graph, nodeId), said.length ? `<conversation>\n${P.transcript(said)}\n</conversation>` : "", `<talks>\n${talksOf(db, graph, nodeId)}\n</talks>`);
  }
  if (wish) parts.push(`<wish>\n${wish}\n</wish>`);
  if (!parts.length) throw new UserError("作りたいものを書いてください");
  const r = await askJson({ system: P.PROJECT, effort: "medium", prompt: parts.filter(Boolean).join("\n\n") },
    z.object({ title: z.string(), gist: z.string(), folder: z.string(), requirements: z.array(z.object({ title: z.string(), gist: z.string() })) }));
  return {
    title: r.title.trim(), gist: r.gist.trim(), folder: r.folder.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+|-+$/g, "").slice(0, 40) || "project",
    requirements: r.requirements.map((x) => ({ title: x.title.trim(), gist: x.gist.trim() })).filter((x) => x.title).slice(0, 10),
  };
}

/** つながりの飛びを探し、候補を保存する。見つかった数を返す */
export async function findGaps(db: Db, mapId: number, signal?: AbortSignal): Promise<number> {
  const graph = graphOf(db, mapId);
  if (graph.project) throw new UserError("作業マップでは、つながりの隙間ではなく、抜けている作業を探します");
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
  op: z.enum(["addNode", "addLink", "mergeNodes", "updateNode", "setInterest", "deleteNode", "reparent", "removeLine", "splitMap", "renameMap", "findGaps", "group", "ungroup", "tag", "untag"]),
  nodes: z.array(z.string()).nullable(),
  ref: z.string().nullable(), node: z.string().nullable(), target: z.string().nullable(),
  title: z.string().nullable(), gist: z.string().nullable(), kind: Kind.nullable(), relation: Relation.nullable(), interest: z.number().nullable(),
});

/** 地図の変更の依頼に応える。AI が並べた操作を検証し、まとめて 1 回分として実行する */
async function editReply(db: Db, nodeId: number, signal: AbortSignal): Promise<string> {
  const { graph } = locate(db, nodeId);
  const mapId = graph.map.id;
  const notes = boardNotes(db, mapId);
  const r = await askJson({
    system: P.withTalks(P.withBoard(making(db, graph, P.EDIT_MAP), notes), talksOf(db, graph, nodeId)), effort: "medium", signal,
    prompt: `${P.nodeContext(graph, nodeId)}\n\n<maps note="ほかのマップの名前">\n${listMaps(db).filter((m) => m.id !== mapId).map((m) => m.title).join("\n")}\n</maps>\n\n${P.board(notes)}${P.ruleDrafts(drafts.get(nodeId) ?? [])}<conversation>\n${P.transcript(messagesOf(db, nodeId))}\n</conversation>\n\n最後の依頼に応えてください。`,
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
      case "addLink": {
        const to = db.prepare("SELECT id FROM maps WHERE title = ? AND id <> ? ORDER BY id").pluck().get((o.title ?? "").trim(), mapId);
        if (!to) throw new UserError(`リンクの先のマップ「${o.title ?? ""}」が見つかりません`);
        cmd = { type: "addLink", mapId, parentId: optional(o.target), relation, toMapId: to, title: "", gist: o.gist ?? "" };
        break;
      }
      case "mergeNodes": cmd = { type: "mergeNodes", id: idOf(o.node), into: idOf(o.target) }; break;
      case "updateNode": {
        const { node: n } = locate(db, idOf(o.node));
        cmd = { type: "updateNode", id: n.id, title: o.title ?? n.title, gist: o.gist ?? n.gist, kind: o.kind ?? n.kind };
        break;
      }
      case "setInterest": cmd = { type: "setInterest", id: idOf(o.node), interest: o.interest }; break;
      case "deleteNode": cmd = { type: "deleteNode", id: idOf(o.node) }; break;
      case "reparent": cmd = { type: "reparent", id: idOf(o.node), parentId: optional(o.target), relation }; break;
      case "removeLine": {
        const [a, b] = [idOf(o.node), idOf(o.target)];
        // 使っている線だけを探す（合流の線は、作業マップにだけある）。グループの中の作業を言われたら、グループの口につながる線とみなす
        const { nodes, edges } = graphOf(db, mapId);
        const id = [[a, b], [b, a], endsOf(nodes, a, b), endsOf(nodes, b, a)].map(([from, to]) => edges.find((e) => e.fromId === from && e.toId === to)?.id).find((x) => x !== undefined);
        if (!id) throw new UserError(`${quote(locate(db, a).node.title)}と${quote(locate(db, b).node.title)}は、線でつながっていません`);
        cmd = { type: "deleteEdge", id };
        break;
      }
      case "splitMap": cmd = { type: "splitMap", nodeId: idOf(o.node), title: o.title }; break;
      case "group": case "ungroup": {
        const ids = (o.nodes ?? []).map(idOf);
        const { groups, nodes } = graphOf(db, mapId);
        if (o.op === "group") {
          const old = groups.find((g) => g.title === o.title?.trim());
          cmd = { type: "setGroup", mapId, id: old?.id ?? null, title: o.title, nodeIds: [...nodes.filter((n) => old && n.groupId === old.id).map((n) => n.id), ...ids] };
          break;
        }
        // 出す作業のあるグループを、残りの顔ぶれで置き換える。1つの依頼で複数のグループから出すこともある
        const left = groups.filter((g) => nodes.some((n) => !n.gate && n.groupId === g.id && ids.includes(n.id)));
        if (!left.length) throw new UserError("グループに入っていない作業です");
        return left.map((g) => {
          const nodeIds = nodes.filter((n) => !n.gate && n.groupId === g.id && !ids.includes(n.id)).map((n) => n.id);
          return run(db, nodeIds.length ? { type: "setGroup", mapId, id: g.id, title: g.title, nodeIds } : { type: "dropGroup", id: g.id }).label;
        }).join("、");
      }
      case "tag": case "untag": {
        const name = (o.title ?? "").trim().replace(/^[#＃]\s*/, "").trim();
        if (!name || !o.nodes?.length) throw new UserError("タグの名前か、付ける作業の指定がありません");
        for (const id of o.nodes.map(idOf)) {
          const { node } = locate(db, id);
          const parsed = Command.safeParse({ type: "setTags", id, tags: o.op === "tag" ? [...node.tags, name] : node.tags.filter((t) => t !== name) });
          if (!parsed.success) throw new UserError(parsed.error.issues[0].message);
          run(db, parsed.data);
        }
        return `${o.nodes.length}件${o.op === "tag" ? "にタグ" : "からタグ"}${quote(name)}を${o.op === "tag" ? "追加" : "削除"}`;
      }
      case "renameMap": cmd = { type: "renameMap", id: mapId, title: o.title }; break;
    }
    const parsed = Command.safeParse(cmd);
    if (!parsed.success) throw new UserError(`AIの操作 ${o.op} の指定が足りません`);
    const result = run(db, parsed.data);
    if (o.op === "updateNode" && o.gist !== null) wroteByAsk(db, idOf(o.node), lastSaid(db, idOf(o.node)));
    if (o.op === "addNode" || o.op === "addLink") {
      db.prepare("UPDATE nodes SET origin = 'ai' WHERE id = ?").run(result.nodeId);
      if (o.ref) refs.set(o.ref, result.nodeId!);
    }
    return result.label;
  });
}

