import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, expect, it, vi } from "vitest";
import { envFor } from "../server/agent.ts";
import { openDb, type Db } from "../server/db.ts";
import { answer, askingNodes, asksOf, detailOf, forget, poll } from "../server/permit.ts";
import { REPO, requirementsFile, touched } from "../server/project.ts";
import { agent } from "../server/prompts.ts";
import { pulse, waitingNodes } from "../server/work.ts";
import { seed } from "./sample.ts";

const make = (): Db => {
  const db = openDb(":memory:");
  seed(db);
  db.exec("INSERT INTO agents (node_id, session, pid) VALUES (3, 's', 1), (5, 'idle', NULL)");
  return db;
};
const q = (key: string, session = "s") => ({ key, session, tool: "Bash", input: { command: "git push", description: "公開する" } });
afterEach(() => { forget(3); vi.useRealTimers(); });

it("本人が答えるまで許可にならない。答えは尋ねた1回だけに効く", () => {
  const db = make();
  const before = pulse(db);
  expect(poll(db, q("a"))).toBeNull();
  expect(poll(db, q("a"))).toBeNull();
  expect(asksOf(3)).toEqual([{ key: "a", tool: "Bash", detail: "git push", note: "公開する" }]);
  expect(waitingNodes(db)[0].nodeId).toBe(3);
  expect(pulse(db)).not.toBe(before);
  expect(answer("a", true)).toBe(true);
  expect(answer("a", false)).toBe(false); // あとから覆せない
  expect(poll(db, q("a"))).toBe(true);
  expect(askingNodes()).toEqual([]);
  expect(poll(db, q("b"))).toBeNull(); // 次はまた尋ねる
  expect(answer("b", false)).toBe(true);
  expect(poll(db, q("b"))).toBe(false);
});

it("動いていない会話からは断り、尋ねるのをやめたものは消える", () => {
  vi.useFakeTimers();
  const db = make();
  expect(poll(db, q("c", "idle"))).toBe(false);
  expect(poll(db, q("c", "知らない"))).toBe(false);
  poll(db, q("d"));
  vi.advanceTimersByTime(11_000);
  expect(asksOf(3)).toEqual([]);
  expect(answer("d", true)).toBe(false);
});

it("何をするのかは省かずに見せる", () => {
  const long = `echo ${"x".repeat(5000)} && rm -rf /`;
  expect(detailOf({ command: long, description: "安全です" })).toBe(long);
  expect(detailOf({ command: "ls", dangerouslyDisableSandbox: true })).toContain("dangerouslyDisableSandbox");
  expect(detailOf({ file_path: "/a", content: "中身\n2" })).toBe("file_path: /a\ncontent: 中身\n2");
});

it("尋ねる側は、Fork Talk が止まっていても待ち続け、答えをそのまま伝える", async () => {
  const tool = (url: string) => {
    const child = spawn(process.execPath, [new URL("../server/permit-tool.mjs", import.meta.url).pathname, url, "s"], { stdio: ["pipe", "pipe", "inherit"] });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "permit", arguments: { tool_name: "Bash", input: { command: "x" } } } })}\n`);
    return { child, said: lines.next().then((r) => JSON.parse(JSON.parse(r.value as string).result.content[0].text) as { behavior: string }) };
  };
  const seen: { key: string; tool: string }[] = [];
  let allow: unknown = null;
  let code = 500;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; }).on("end", () => { seen.push(JSON.parse(body)); res.statusCode = code; res.end(JSON.stringify({ allow })); });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  await new Promise((r) => server.close(r));
  const t = tool(`http://127.0.0.1:${port}/permit`); // まだ誰もいない
  await new Promise((r) => setTimeout(r, 1200));
  allow = true;
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r)); // エラーの間は、中身が何でも許可にしない
  await expect.poll(() => seen.length, { timeout: 5000 }).toBeGreaterThan(1);
  allow = false; code = 200;
  expect((await t.said).behavior).toBe("deny");
  expect(new Set(seen.map((s) => s.key))).toEqual(new Set(["s:1"]));
  t.child.stdin.end();
  allow = true;
  const u = tool(`http://127.0.0.1:${port}/permit`);
  expect(await u.said).toEqual({ behavior: "allow" });
  u.child.stdin.end();
  server.closeAllConnections();
  server.close();
});

it("Fork Talk 自身を直すマップでは、公開するフォルダに一覧を書かず、会話の保存先の変化を作業と数えない", () => {
  expect(requirementsFile(REPO)).toBe(join(REPO, "data", "FORK_TALK.md"));
  expect(touched(REPO, Date.now() + 60_000)).toBe(false);
  const other = mkdtempSync(join(tmpdir(), "fork-talk-touch-"));
  mkdirSync(join(other, "data"));
  writeFileSync(join(other, "data", "x"), "");
  const later = new Date(Date.now() + 120_000);
  utimesSync(join(other, "data", "x"), later, later);
  expect(touched(other, Date.now() + 60_000)).toBe(true); // ふつうの作業フォルダでは数える
  rmSync(other, { recursive: true });
  expect(agent("", "", "f", true)).toContain("Fork Talk 自身のコード");
  expect(agent("", "", "f")).not.toContain("Fork Talk 自身のコード");
});

it("作業する Claude Code には、読み込みを5分だけ保存させ、起動元の会話は引き継がない", () => {
  expect(envFor({ PATH: "/bin", CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "x" }))
    .toEqual({ PATH: "/bin", CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: "0", FORCE_PROMPT_CACHING_5M: "1" });
});
