import { fileURLToPath } from "node:url";
import type { Db } from "./db.ts";
import type { PermitAsk } from "../src/types.ts";

/**
 * Claude Code からの許可の問い合わせ。答えられるのは画面の本人だけで、放っておいても許可にはならない。
 * 尋ねる側（permit-tool.mjs）が1秒ごとに来るので、覚えておくのはメモリの上だけでよい。
 */
interface Entry { nodeId: number; ask: PermitAsk; allow: boolean | null; seen: number; /** 尋ね始めた時刻（ミリ秒） */ since: number }
const entries = new Map<string, Entry>();
/** 本人がこの返事の間に断ったもの。自動判定が断ったものと見分ける */
const refused = new Map<number, Set<string>>();
export const refusedBy = (nodeId: number, detail: string) => refused.get(nodeId)?.has(detail) ?? false;
/** 尋ねるのをやめたものは、しばらくして消す */
const GONE = 10_000;

const NAME = "forktalk";
/** 外に出て取り消せないものは、自動判定に任せず必ず尋ねる */
const ALWAYS = ["git push", "npm publish", "gh pr create", "gh repo create", "gh release create", "sudo"].flatMap((c) => [`Bash(${c})`, `Bash(${c} *)`]);
/** claude の起動に足す引数 */
export const permitFlags = (session: string) => {
  const url = `http://127.0.0.1:${process.env.PORT ?? 5174}/permit`;
  const server = { command: process.execPath, args: [fileURLToPath(new URL("./permit-tool.mjs", import.meta.url)), url, session] };
  return ["--settings", JSON.stringify({ permissions: { ask: ALWAYS } }), "--mcp-config", JSON.stringify({ mcpServers: { [NAME]: server } }), "--permission-prompt-tool", `mcp__${NAME}__permit`];
};

/** 何をしようとしているか。本人が判断する材料なので、省かずに全部見せる */
export function detailOf(input: Record<string, unknown>): string {
  const { command, description: _, ...rest } = input;
  if (typeof command === "string") return Object.keys(rest).length ? `${command}\n\n${JSON.stringify(rest, null, 2)}` : command;
  return Object.entries(input).map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v, null, 2)}`).join("\n");
}

/** 尋ねられた。答えが出ていれば返し、まだなら null */
export function poll(db: Db, p: { key: string; session: string; tool: string; input: Record<string, unknown> }): boolean | null {
  const nodeId = db.prepare("SELECT node_id FROM agents WHERE session = ? AND pid IS NOT NULL").pluck().get(p.session) as number | undefined;
  if (nodeId === undefined) return false; // もう動いていないはずの会話
  const old = entries.get(p.key);
  const entry = old ?? { nodeId, ask: { key: p.key, tool: p.tool, detail: detailOf(p.input), note: String(p.input.description ?? "") }, allow: null, seen: 0, since: Date.now() };
  entry.seen = Date.now();
  entries.set(p.key, entry);
  return entry.allow;
}

const open = () => [...entries].filter(([key, e]) => {
  if (Date.now() - e.seen > GONE) entries.delete(key);
  return e.allow === null && entries.has(key);
}).map(([, e]) => e);
export const asksOf = (nodeId: number) => open().filter((e) => e.nodeId === nodeId).map((e) => e.ask);
/** 許可を尋ねているノード。古い順で、at はDBの日時と同じ形 */
export const askingNodes = () => {
  const first = new Map<number, Entry>();
  for (const e of open()) if (!first.has(e.nodeId)) first.set(e.nodeId, e);
  return [...first.values()].map((e) => ({ nodeId: e.nodeId, at: new Date(e.since).toISOString().slice(0, 19).replace("T", " "), note: e.ask.note }));
};

/** 本人の答え。もう尋ねていなければ false */
export function answer(key: string, allow: boolean): boolean {
  const e = open().find((x) => x.ask.key === key);
  if (e) e.allow = allow;
  if (e && !allow) refused.set(e.nodeId, (refused.get(e.nodeId) ?? new Set()).add(e.ask.detail));
  return !!e;
}
export function forget(nodeId: number) {
  refused.delete(nodeId);
  for (const [key, e] of entries) if (e.nodeId === nodeId) entries.delete(key);
}
