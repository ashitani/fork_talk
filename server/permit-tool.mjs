// Claude Code が許可を尋ねるときに呼ぶ、小さな MCP サーバー（--permission-prompt-tool）。claude の子として動く。
// 自分では何も決めない。Fork Talk に問い合わせ、本人が画面で答えるまで待つ。Fork Talk が再起動しても、尋ね直して待ち続ける
import { createInterface } from "node:readline";

const [url, session] = process.argv.slice(2);
const send = (o) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...o })}\n`);

async function ask(id, input) {
  const key = `${session}:${id}`;
  for (;;) {
    try {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, session, tool: String(input.tool_name ?? ""), input: input.input ?? {} }) });
      const { allow } = await res.json();
      if (res.ok && allow === true) return { behavior: "allow" };
      if (res.ok && allow === false) return { behavior: "deny", message: "本人が Fork Talk の画面で断りました。別のやり方で同じことをしないでください。" };
    } catch { /* 再起動の間はつながらない */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

const lines = createInterface({ input: process.stdin });
lines.on("close", () => process.exit(0));
lines.on("line", async (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === "initialize") return send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fork-talk", version: "1" } } });
  if (method === "tools/list") return send({ id, result: { tools: [{ name: "permit", description: "本人に許可を尋ねる。Claude Code の本体だけが使う", inputSchema: { type: "object", properties: { tool_name: { type: "string" }, input: { type: "object" } } } }] } });
  if (method === "tools/call") return send({ id, result: { content: [{ type: "text", text: JSON.stringify(await ask(id, params.arguments ?? {})) }] } });
  send({ id, result: {} });
});
