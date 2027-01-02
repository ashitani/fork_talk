import { spawn } from "node:child_process";
import { z } from "zod";
import { BIN, cwd, MODEL } from "./claude.ts";
import type { ModelChoice, ModelList } from "../src/types.ts";

/**
 * いまのアカウントで使えるモデル。名前を書いておくとすぐ古くなるので、Claude Code に聞く。
 * 起動時のやりとりだけで返るので、利用枠は使わない
 */
const FRESH = 3600_000;
const RETRY = 60_000;
/** 起動の引数に載せるので、オプションに見えるものは通さない */
export const ModelId = z.string().regex(/^(?!-)[\w.:/@[\]-]{1,100}$/, "モデルの名前が正しくありません");

interface Raw { value: string; resolvedModel?: string; displayName?: string; overflow?: boolean }
type Known = ModelChoice & { resolved: string };

function ask(): Promise<Known[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(BIN, ["-p", "--safe-mode", "--tools", "", "--strict-mcp-config", "--no-session-persistence", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"],
      { cwd, stdio: ["pipe", "pipe", "ignore"], timeout: 30_000 });
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (c: string) => { out += c; });
    child.on("error", reject);
    child.stdin.on("error", () => {}); // 先に終了した場合は close 側で扱う
    child.stdin.end(`${JSON.stringify({ type: "control_request", request_id: "models", request: { subtype: "initialize" } })}\n`);
    child.on("close", () => {
      for (const line of out.split("\n")) {
        try {
          const models = (JSON.parse(line) as { response?: { response?: { models?: Raw[] } } }).response?.response?.models;
          // default は「標準」と紛らわしいので載せない
          if (models) return resolve(models.filter((m) => m.value !== "default" && ModelId.safeParse(m.value).success)
            .map((m) => ({ id: m.value, name: m.displayName ?? m.value, old: m.overflow === true, resolved: m.resolvedModel ?? m.value })));
        } catch { /* JSON でない行 */ }
      }
      reject(new Error("claude から一覧を読めませんでした"));
    });
  });
}

let known: Known[] = [];
let next = 0;
let busy: Promise<void> | null = null;
/** 一度読めたら、読み直しは裏で行い、待たせない。読めなければ前の一覧のまま */
export async function modelList(): Promise<ModelList> {
  if (Date.now() >= next) busy ??= ask().then((m) => { known = m; next = Date.now() + FRESH; }, (e: Error) => {
    console.error(`使えるモデル: ${e.message}`);
    next = Date.now() + RETRY;
  }).finally(() => { busy = null; });
  if (!known.length) await busy;
  return { standard: known.find((m) => m.resolved === MODEL)?.name ?? MODEL, models: known.map(({ id, name, old }) => ({ id, name, old })) };
}

/** sonnet のような呼び名が、いま指すモデル。一覧をまだ読めていなければ、そのまま返す */
export const resolved = (id: string) => known.find((m) => m.id === id)?.resolved ?? id;
