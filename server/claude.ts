import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { UserError } from "./execute.ts";

/** claude コマンドを 1 回ずつ起動する。ここだけ差し替えれば API や他社の AI にも替えられる */
export const BIN = process.env.FORK_TALK_CLAUDE ?? "claude";
export const MODEL = process.env.FORK_TALK_MODEL ?? "claude-opus-5-6";
const TIMEOUT = 240_000;
const MAX_PARALLEL = 3;

export type Effort = "low" | "medium" | "high";
/** system は、続けて話す間は同じ文章にする。同じなら2回目からは読み込み済みのものが使われ、利用枠をほとんど使わない */
interface Ask { system: string; prompt: string; effort: Effort; signal?: AbortSignal }

// 他のプロジェクトの設定や CLAUDE.md を拾わないよう、空の場所で動かす
export const cwd = mkdtempSync(join(tmpdir(), "fork-talk-"));
let calls = 0;
let running = 0;
const waiting: (() => void)[] = [];

/** 1回の呼び出しで使ったトークン */
export interface Spent {
  input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_1h_input_tokens?: number }; speed?: string | null;
}
let spent: (id: string, model: string, u: Spent) => void = () => {};
/** 使った量を知りたい側が受け取る（usage.ts） */
export const noteSpent = (to: typeof spent) => { spent = to; };

interface ResultEvent { type: "result"; session_id?: string; usage?: Spent; is_error?: boolean; result?: string; structured_output?: unknown }

async function invoke(ask: Ask, extra: string[], onLine: (event: Record<string, unknown>) => void): Promise<ResultEvent> {
  if (running >= MAX_PARALLEL) await new Promise<void>((go) => waiting.push(go));
  running++;
  // ほかのノードの会話も入るので、起動の引数には載せず、本人だけが読めるファイルで渡す
  const systemFile = join(cwd, `system-${++calls}.txt`);
  try {
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    writeFileSync(systemFile, ask.system, { mode: 0o600 });
    return await new Promise((resolve, reject) => {
      const child = spawn(BIN, [
        "-p", "--safe-mode", "--tools", "", "--strict-mcp-config", "--no-session-persistence",
        "--model", MODEL, "--effort", ask.effort, "--system-prompt-file", systemFile, ...extra,
      ], { cwd, stdio: ["pipe", "pipe", "pipe"], signal: ask.signal, timeout: TIMEOUT });
      let rest = "";
      let err = "";
      let result: ResultEvent | null = null;
      const read = (line: string) => {
        if (!line.trim()) return;
        let event: Record<string, unknown>;
        try { event = JSON.parse(line) as Record<string, unknown>; } catch { err += `${line}\n`; return; }
        if (event.type === "result") result = event as unknown as ResultEvent;
        else onLine(event);
      };
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        const lines = (rest + chunk).split("\n");
        rest = lines.pop()!;
        lines.forEach(read);
      });
      child.stderr.setEncoding("utf8").on("data", (c: string) => { err += c; });
      child.stdin.on("error", () => {}); // 先に終了した場合は close 側で扱う
      child.stdin.end(ask.prompt);
      child.on("error", (e: NodeJS.ErrnoException) => reject(
        e.name === "AbortError" ? e : new UserError(e.code === "ENOENT" ? "claude コマンドが見つかりません。Claude Code を入れてください" : `claude を起動できません: ${e.message}`)));
      child.on("close", (code, signal) => {
        read(rest);
        const done = result as ResultEvent | null;
        if (done?.usage && done.session_id) spent(done.session_id, MODEL, done.usage);
        if (result && !result.is_error) resolve(result);
        else if (signal) reject(new UserError("Claude の応答に時間がかかりすぎたため中止しました"));
        else reject(new UserError(`Claude の呼び出しに失敗しました: ${(result?.result || err.trim() || `終了コード ${code}`).slice(0, 300)}`));
      });
    });
  } finally {
    rmSync(systemFile, { force: true });
    running--;
    waiting.shift()?.();
  }
}

/** 文章で答えてもらう。届いた分から onText に渡す */
export async function askText(ask: Ask, onText: (delta: string) => void): Promise<string> {
  let text = "";
  const r = await invoke(ask, ["--output-format", "stream-json", "--include-partial-messages", "--verbose"], (e) => {
    const event = e.event as { type?: string; delta?: { type?: string; text?: string } } | undefined;
    if (e.type !== "stream_event" || event?.delta?.type !== "text_delta" || !event.delta.text) return;
    text += event.delta.text;
    onText(event.delta.text);
  });
  return (r.result || text).trim();
}

/** 決まった形の JSON で答えてもらう */
export async function askJson<T extends z.ZodType>(ask: Ask, schema: T): Promise<z.infer<T>> {
  const { $schema: _, ...json } = z.toJSONSchema(schema) as Record<string, unknown>;
  const r = await invoke(ask, ["--output-format", "json", "--json-schema", JSON.stringify(json)], () => {});
  const parsed = schema.safeParse(r.structured_output);
  if (!parsed.success) throw new UserError("Claude の答えが決められた形になっていませんでした。もう一度試してください");
  return parsed.data;
}
