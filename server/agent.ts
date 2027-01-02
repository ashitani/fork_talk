import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { setTimeout as sleep } from "node:timers/promises";
import { BIN, MODEL } from "./claude.ts";
import type { Db } from "./db.ts";
import { UserError } from "./execute.ts";
import { resolved } from "./models.ts";
import { detailOf, forget, permitFlags, refusedBy } from "./permit.ts";
import type { RateInfo } from "./resume.ts";
import type { Model, PermitAsk } from "../src/types.ts";

/**
 * 作業マップのノードのチャットは、作業フォルダで動く Claude Code そのもの。ノードごとに1つの会話を続ける。
 * 作業は長くかかるので、サーバーが再起動しても続くよう別のプロセスの組にし、出力はファイルに受けて追いかける。
 */
/** seen は、この会話がもう知っている最後の発言。0 ならまだ始まっていない */
interface Agent { id: number; nodeId: number; session: string; pid: number | null; seen: number }
const rowOf = (db: Db, nodeId: number) => db.prepare("SELECT id, node_id AS nodeId, session, pid, seen FROM agents WHERE node_id = ?").get(nodeId) as Agent | undefined;
/** 動いている最中にサーバーが止まった分 */
export const leftovers = (db: Db) => db.prepare("SELECT node_id FROM agents WHERE pid IS NOT NULL").pluck().all() as number[];
export const seenOf = (db: Db, nodeId: number) => rowOf(db, nodeId)?.seen ?? 0;
/** 答え終わらずに止まったか。その続きは、前の会話のまま話す */
export const isUnfinished = (db: Db, nodeId: number) => db.prepare("SELECT unfinished FROM agents WHERE node_id = ?").pluck().get(nodeId) === 1;
export const setUnfinished = (db: Db, nodeId: number, on: boolean) => void db.prepare("UPDATE agents SET unfinished = ? WHERE node_id = ?").run(on ? 1 : 0, nodeId);
export const setSeen = (db: Db, nodeId: number, id: number) => void db.prepare("UPDATE agents SET seen = ? WHERE node_id = ?").run(id, nodeId);

export const modelOf = (db: Db, nodeId: number) => (db.prepare("SELECT model FROM work_models WHERE node_id = ?").pluck().get(nodeId) ?? "standard") as Model;
/** 起動に渡す名前。呼び名はそのまま渡し、そのとき指すモデルに Claude Code が直す */
const modelArg = (db: Db, nodeId: number) => { const m = modelOf(db, nodeId); return m === "standard" ? MODEL : m; };
export const modelIdOf = (db: Db, nodeId: number) => resolved(modelArg(db, nodeId));
export const setModel = (db: Db, nodeId: number, model: Model) => void db.prepare("INSERT INTO work_models (node_id, model) VALUES (?, ?) ON CONFLICT (node_id) DO UPDATE SET model = excluded.model").run(nodeId, model);

/**
 * 読み込んだ文脈は5分だけ保存させる。既定の1時間より、書き込みの単価が約4割安い。
 * 作業中はほとんど間が空かないので、切れて読み直す損より得が大きい
 */
export const envFor = (from: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(from).filter(([k]) => !PARENT.test(k))),
  // 本人が席を外していても、答えるまで待つ
  CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: "0",
  FORCE_PROMPT_CACHING_5M: "1",
});

/** 危ないかどうかは Claude Code の自動判定に任せ、本人に聞くべきものは画面で尋ねる（permit.ts）。質問は返事の中でしてもらう */
const FLAGS = ["-p", "--output-format", "stream-json", "--include-partial-messages", "--verbose", "--permission-mode", "auto", "--strict-mcp-config", "--disallowedTools", "AskUserQuestion"];
/** Fork Talk 自体が Claude Code から起動されていても、その会話の続きとして扱わせない */
const PARENT = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_(ENTRYPOINT|EXECPATH|MESSAGING_\w+|SESSION_\w+|CHILD_\w+|STARTER_\w+))$/;

let temp = "";
// claude は作業フォルダで動くので、場所は絶対パスで渡す
const logs = (db: Db) => db.memory ? temp ||= mkdtempSync(join(tmpdir(), "fork-talk-runs-")) : resolve(dirname(db.name), "runs");
const fileOf = (db: Db, a: Agent, ext: string) => join(logs(db), `${a.session}.${ext}`);
/** よそで始めた Claude Code の会話を、このノードの続きにする。seen は、相手が知っている最後の発言 */
export function adopt(db: Db, nodeId: number, session: string, seen: number) {
  db.prepare("INSERT INTO agents (node_id, session, seen) VALUES (?, ?, ?)").run(nodeId, session, seen);
}
/** 番号はほかのプログラムに使い回されるので、起動の引数でも本人か確かめる */
const alive = (a: Agent) => spawnSync("ps", ["-ww", "-o", "command=", "-p", String(a.pid)], { encoding: "utf8" }).stdout.includes(a.session);
function kill(a: Agent) {
  if (alive(a)) try { process.kill(-a.pid!, "SIGTERM"); } catch { /* ちょうど終わった */ }
}

/** 発言を送る。前に話していれば、その続きになる */
export function launch(db: Db, nodeId: number, folder: string, system: string, prompt: string) {
  if (!existsSync(folder)) throw new UserError(`${folder} が見つかりません。移したか、消したようです`);
  const before = rowOf(db, nodeId);
  const again = before !== undefined && before.seen > 0;
  db.prepare("INSERT INTO agents (node_id, session) VALUES (?, ?) ON CONFLICT (node_id) DO UPDATE SET session = excluded.session").run(nodeId, again ? before.session : randomUUID());
  const a = rowOf(db, nodeId)!;
  mkdirSync(logs(db), { recursive: true, mode: 0o700 });
  writeFileSync(fileOf(db, a, "txt"), system, { mode: 0o600 });
  const out = openSync(fileOf(db, a, "jsonl"), "w", 0o600);
  // 省くと、続きの会話は前のモデルのまま動くので、いつも指定する
  const child = spawn(BIN, [...FLAGS, "--model", modelArg(db, nodeId), ...permitFlags(a.session), "--append-system-prompt-file", fileOf(db, a, "txt"), again ? "--resume" : "--session-id", a.session], {
    cwd: folder, env: envFor(process.env), detached: true, stdio: ["pipe", out, out],
  });
  closeSync(out);
  child.on("error", (e) => console.error(`claude を起動できません: ${e.message}`));
  child.stdin!.on("error", () => {}); // 先に終わったときは follow が見届ける
  child.stdin!.end(prompt);
  child.unref();
  if (child.pid === undefined) throw new UserError("claude を起動できません。Claude Code が入っているか確かめてください");
  db.prepare("UPDATE agents SET pid = ?, unfinished = 1 WHERE id = ?").run(child.pid, a.id);
}

interface Event {
  type?: string; rate_limit_info?: RateInfo; parent_tool_use_id?: string | null; is_error?: boolean; result?: string;
  permission_denials?: { tool_name?: string; tool_input?: Record<string, unknown> }[];
  event?: { type?: string; content_block?: { type?: string }; delta?: { type?: string; text?: string } };
  message?: { content?: { type: string; name?: string; input?: Record<string, unknown> }[] };
}
const WRITES = ["Edit", "Write", "NotebookEdit"];
/** 道具を使うところを、1行で見せる */
function doing(name: string, input: Record<string, unknown>): string {
  const of = (k: string) => (typeof input[k] === "string" ? (input[k] as string) : "");
  const file = basename(of("file_path") || of("notebook_path"));
  if (WRITES.includes(name)) return `${file} を書く`;
  if (name === "Read") return `${file} を読む`;
  if (name === "Bash") return of("description") || of("command").split("\n")[0].slice(0, 80);
  return [name, of("description") || of("query") || of("url") || of("pattern")].filter(Boolean).join(" ").slice(0, 80);
}

export interface Turn { ok: boolean; text: string; /** 相手が話し始めた */ began: boolean; denied: Omit<PermitAsk, "key">[]; /** 最後に知らされた利用枠の様子 */ rate: RateInfo | null }
/**
 * 動いている Claude Code を、終わるまで追いかける。ノードが消えたら止めて null を返す。
 * onText には、ここまでの全文を渡す。onWork は、初めて手を動かしたときに呼ぶ。
 */
export async function follow(db: Db, nodeId: number, signal: AbortSignal, onText: (all: string) => void, onWork: () => void): Promise<Turn | null> {
  const a = rowOf(db, nodeId)!;
  const file = fileOf(db, a, "jsonl");
  const fd = existsSync(file) ? openSync(file, "r") : null;
  const decoder = new StringDecoder("utf8");
  const chunk = Buffer.alloc(65_536);
  let rest = "", all = "", other = "", began = false, working = false;
  let end: Event | null = null;
  let rate: RateInfo | null = null;
  const read = (line: string) => {
    let e: Event;
    try { e = JSON.parse(line) as Event; } catch { other += `${line}\n`; return; }
    if (e.type === "result") end = e;
    if (e.type === "rate_limit_event") rate = e.rate_limit_info ?? null;
    if (e.parent_tool_use_id) return;
    if (e.type === "stream_event") {
      if (e.event?.type === "content_block_start" && e.event.content_block?.type === "text" && all) all = `${all.trimEnd()}\n\n`;
      if (e.event?.delta?.type === "text_delta") all += e.event.delta.text ?? "";
    }
    if (e.type !== "assistant") return;
    began = true;
    for (const c of e.message?.content ?? []) if (c.type === "tool_use") {
      all = `${all.trimEnd()}\n・${doing(c.name ?? "", c.input ?? {})}`.trimStart();
      if (!working && [...WRITES, "Bash"].includes(c.name ?? "")) { working = true; onWork(); }
    }
  };
  const drain = () => {
    if (fd === null) return;
    for (let n; (n = readSync(fd, chunk, 0, chunk.length, null)) > 0;) {
      const lines = (rest + decoder.write(chunk.subarray(0, n))).split("\n");
      rest = lines.pop()!;
      lines.filter(Boolean).forEach(read);
    }
  };
  try {
    let gone = false;
    for (let i = 0, limit = Infinity; ; i++) {
      const before = all;
      const over = signal.aborted || i % 5 === 0 && !alive(a); // 先に生死を見て、そのあとで残りを読む
      drain();
      if (all !== before) onText(all);
      gone = !db.prepare("SELECT 1 FROM agents WHERE id = ?").get(a.id);
      if (gone || signal.aborted) { kill(a); break; }
      if (over) break;
      // 答え終えても、裏の作業を抱えて残ることがある
      if (end && limit === Infinity) limit = i + 25;
      if (i > limit) { kill(a); break; }
      await sleep(200);
    }
    for (let i = 0; i < 25 && alive(a); i++) await sleep(200);
    if (gone) return null;
    if (rest) read(rest);
    const last = end as Event | null;
    const denied = (last?.permission_denials ?? []).map((d) => ({ tool: d.tool_name ?? "", detail: detailOf(d.tool_input ?? {}), note: String(d.tool_input?.description ?? "") }))
      .filter((d) => !refusedBy(nodeId, d.detail));
    if (last) return { ok: !last.is_error, text: last.result ?? "", began, denied, rate };
    return { ok: false, text: other.trim().slice(0, 300) || "Claude Code が途中で終了しました", began, denied, rate };
  } finally {
    if (fd !== null) closeSync(fd);
    forget(nodeId);
    db.prepare("UPDATE agents SET pid = NULL WHERE id = ?").run(a.id);
    for (const ext of ["jsonl", "txt"]) rmSync(fileOf(db, a, ext), { force: true });
  }
}
