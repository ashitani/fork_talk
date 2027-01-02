#!/usr/bin/env node
// テスト用の偽の claude。システムプロンプトから用途を見分け、決まった答えを返す
import { readFileSync } from "node:fs";
import { text } from "node:stream/consumers";

const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
if (process.argv.includes("/usage")) {
  const limits = [{ kind: "session", percent: 48, resets_at: new Date(Date.now() + 3 * 3600_000).toISOString() }, { kind: "weekly_all", percent: 5, resets_at: new Date(Date.now() + 5 * 86400_000).toISOString() }];
  console.log(JSON.stringify({ type: "assistant", usage_report: { rate_limits: { limits, extra_usage: { is_enabled: true, monthly_limit: 4000, used_credits: 1145, utilization: 28.625, currency: "USD" } } } }));
  process.exit(0);
}
// 使えるモデルの一覧
if (arg("--input-format") === "stream-json") {
  const models = [["default", "claude-opus-5-6", "Default"], ["opus", "claude-opus-5-6", "Opus 5.6"], ["sonnet", "claude-sonnet-5-6", "Sonnet 5.6"], ["haiku", "claude-haiku-5-5", "Haiku 5.5"], ["claude-opus-5-5", "claude-opus-5-5", "Opus 5.5", true]]
    .map(([value, resolvedModel, displayName, overflow]) => ({ value, resolvedModel, displayName, overflow }));
  console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", response: { models } } }));
  process.exit(0);
}
// 作業マップのノードのチャット。作業フォルダで動き、前の会話の続きかどうかも答える
if (process.argv.includes("--permission-mode")) {
  const { existsSync, writeFileSync } = await import("node:fs");
  const told = await text(process.stdin);
  readFileSync(arg("--append-system-prompt-file")); // 本物と同じく、なければ落ちる
  const now = told.split("</earlier>").at(-1).trim(); // いまの発言だけ
  const line = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  const words = (t) => {
    line({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "text" } } });
    for (const c of t.match(/[^]{1,4}/g)) line({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: c } } });
    line({ type: "assistant", message: { content: [{ type: "text", text: t }] } });
  };
  const tool = (name, input) => line({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });
  const end = (result) => { words(result); line({ type: "result", is_error: false, result }); process.exit(0); };
  // 本物が残す会話の記録。10分前に、大きな文脈で答え終わったことにする
  if (now.includes("長く話して")) {
    const { mkdirSync } = await import("node:fs");
    const dir = `${process.env.FORK_TALK_CLAUDE_LOGS}/${process.cwd().replace(/[^A-Za-z0-9]/g, "-")}`;
    mkdirSync(dir, { recursive: true });
    const call = (tokens, more) => `${JSON.stringify({ type: "assistant", timestamp: new Date(Date.now() - 600_000).toISOString(), message: { id: "long", model: "claude-opus-5-6", usage: { input_tokens: 2, cache_read_input_tokens: tokens, cache_creation_input_tokens: 0, output_tokens: 1 } }, ...more })}\n`;
    writeFileSync(`${dir}/${arg(process.argv.includes("--resume") ? "--resume" : "--session-id")}.jsonl`, call(now.includes("少しだけ") ? 50_000 : 180_000) + call(10, { isSidechain: true }));
    end("長く話しました。<handover> の印も使えます。\n<handover>\n模型は木で作る。\n</handover>");
  }
  if (now.includes("すぐ落ちて")) { console.error("だめでした"); process.exit(1); }
  if (now.includes("作業に足して") || now.includes("の線を消して")) end("<edit-map/>");
  // 初めの1回だけ、利用枠の上限で止まる
  if (now.includes("上限まで作って") && !existsSync("上限")) {
    writeFileSync("上限", "");
    tool("Write", { file_path: "/x/模型.txt" });
    const result = "You've hit your 5-hour limit · resets 4:20pm (Asia/Tokyo)";
    line({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 3600, rateLimitType: "five_hour", isUsingOverage: false } });
    words(result); line({ type: "result", is_error: true, result }); process.exit(1);
  }
  if (now.includes("どのモデル")) end(`モデルは ${arg("--model")} です。`);
  if (now.includes("作って")) {
    words("模型から作ります。");
    tool("Write", { file_path: "/x/模型.txt" });
    await new Promise((r) => setTimeout(r, now.includes("ゆっくり") ? 60_000 : now.includes("少しずつ") ? 6000 : 1500));
    writeFileSync("模型.txt", `${told}\n----\n${readFileSync(arg("--append-system-prompt-file"), "utf8")}`);
    end('模型ができました。暗い所で見てください。\n<artifact place="模型.txt" note="光る模型"/>\n<artifact place="ない.txt" note="x"/><ready/>');
  }
  // 本物と同じく、渡された道具に許可を尋ねる
  const permit = async (command, description) => {
    const { spawn } = await import("node:child_process");
    const { createInterface } = await import("node:readline");
    const s = JSON.parse(arg("--mcp-config")).mcpServers.forktalk;
    if (arg("--permission-prompt-tool") !== "mcp__forktalk__permit") throw new Error("道具の名前が違う");
    const child = spawn(s.command, s.args, { stdio: ["pipe", "pipe", "inherit"] });
    const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const call = async (id, method, params) => { child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`); return JSON.parse((await replies.next()).value).result; };
    await call(0, "initialize", { protocolVersion: "2025-06-18" });
    const [{ name }] = (await call(1, "tools/list")).tools;
    const r = await call(2, "tools/call", { name, arguments: { tool_name: "Bash", input: { command, description } } });
    child.stdin.end();
    return JSON.parse(r.content[0].text).behavior;
  };
  if (now.includes("公開して")) { tool("Bash", { command: "git push", description: "公開する" }); const input = { command: "git push origin main", description: "公開する" };
    const answer = await permit(input.command, input.description);
    const result = `答えは ${answer} でした。`;
    words(result); line({ type: "result", is_error: false, result, permission_denials: answer === "deny" ? [{ tool_name: "Bash", tool_input: input }] : [] }); process.exit(0); }
  if (now.includes("断られて")) { words("断られました。"); line({ type: "result", is_error: false, result: "断られました。", permission_denials: [{ tool_name: "Bash", tool_input: { command: "rm -rf build", description: "消す" } }] }); process.exit(0); }
  if (now.includes("調べて")) { tool("Bash", { command: "ls", description: "中身を見る" }); await new Promise((r) => setTimeout(r, 1000)); end("空でした。"); }
  if (now.includes("コマンドで書いて")) { tool("Bash", { command: "echo", description: "書く" }); writeFileSync("メモ.txt", "x"); end("書きました。"); }
  if (now.includes("一度だけ落ちて")) { tool("Bash", { command: "ls" }); if (!existsSync("落ちた")) { writeFileSync("落ちた", ""); await new Promise((r) => setTimeout(r, 500)); console.error("だめでした"); process.exit(1); } end("できました。"); }
  if (now.includes("案を尋ねて")) { if (now.includes("見てから")) tool("Bash", { command: "ls" }); end("小さくする案で進めてよいですか。\n<ask/>"); }
  if (now.includes("部品は？")) end('届いていません。\n<stuck reason="部品待ち"/>');
  end(`${process.argv.includes("--resume") ? "続き" : "はじめて"}の「${told}」への返事です。${existsSync("模型.txt") ? "模型があります。" : ""}`);
}
const system = readFileSync(arg("--system-prompt-file"), "utf8");
const prompt = await text(process.stdin);
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const said = [...prompt.matchAll(/<person>\n([\s\S]*?)\n<\/person>/g)].map((m) => m[1]);
const last = said.at(-1) ?? "";
const op = (o) => ({ ref: null, node: null, target: null, title: null, gist: null, kind: null, relation: null, interest: null, nodes: null, ...o });
const words = { title: "題", gist: "要旨の文です。" };

if (last.includes("失敗して")) {
  out({ type: "result", is_error: true, result: "利用枠の上限に達しました" });
  process.exit(1);
}
if (arg("--output-format") === "stream-json") {
  const reply = /まとめて|壊れた|ルールは？|消して|ルールに足して|案を直して|ノードに分けて|に決めた/.test(last) ? "<edit-map/>" : `「${last}」への返事です。${last.includes("ほかの会話は？") ? (system.split("<talks>\n")[1] ?? "なし").split("\n</talks>")[0] : ""}${last.includes("これは面白い") ? `\n<interest node="${prompt.match(/<selected_node>\n#(\d+)/)[1]}" level="注目"/>` : ""}${last.includes("案が三つ") ? '\n<suggest split="甲の案｜乙の案｜丙の案"/>' : last.includes("うーん") ? "\n<suggest widen/>" : ""}`;
  if (last.includes("ゆっくり")) for (let i = 0; i < 100; i++) { delta("あ"); await wait(100); }
  for (const c of reply.match(/.{1,4}/gsu)) { delta(c); await wait(10); }
  out({ type: "result", is_error: false, result: reply });
} else {
  out({ type: "result", is_error: false, structured_output: { rules: [], ...json() } });
}
function delta(t) { out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: t } } }); }
function json() {
  // ローマ字を日本語にする係。表にない文は、日本語でないものとして返す
  if (system.includes("ローマ字入力を日本語に直す係")) {
    const typed = prompt.split("<romaji>\n")[1].split("\n</romaji>")[0];
    const table = { "kakikaete kudasai": "書き換えてください", hai: "はい" };
    return table[typed] ? { romaji: true, japanese: table[typed] } : { romaji: false, japanese: typed };
  }
  if (system.includes("の要旨 gist を、いまの内容に")) {
    const under = [...(prompt.split("<under>")[1] ?? "").matchAll(/^#(\d+) /gm)].map((m) => m[1]);
    return { title: system.includes("見出し title も") ? "付け直した見出し" : null, gist: `まとめ：会話${said.length}件、枝${under.join("・") || "なし"}` };
  }
  // 頼みごとの行き先。「〜」で名指しされた作業に続け、なければ新しい作業にする
  if (system.includes("作業の一覧を受け持つ係")) {
    const request = prompt.split("<request>\n")[1].split("\n</request>")[0];
    if (request.includes("探せない")) process.exit(1);
    const name = request.match(/「(.+?)」/)?.[1];
    const near = name && [...prompt.split("<groups>")[0].matchAll(/^#(\d+) (.+?)［/gm)].find((m) => m[2] === name);
    return { node: near ? Number(near[1]) : null, reason: near ? "同じ部品の直しです" : "", title: `短く：${request.slice(0, 8)}`, group: prompt.split("<groups>\n")[1].split("\n")[0] || null, tags: ["見た目", "#余り", "三つ目"] };
  }
  if (system.includes("作業マップの下書きを作ります")) {
    const wish = prompt.split("<wish>\n")[1]?.split("\n</wish>")[0];
    return { title: wish ? `${wish}の完成` : "水やりの分かる植木鉢", gist: "枯らさずに育てるため。", folder: wish ? "Wish Box!" : "smart-pot", requirements: [{ title: "乾くと光で分かる", gist: "2m先から見える。" }, { title: "雨ざらしで動く", gist: "半年もつ。" }] };
  }
  if (system.includes("続きのノードを作ります")) {
    return { nodes: [{ after: -1, relation: "branch", ...words, title: "AIの論点", kind: "claim" }, { after: 0, relation: "flow", ...words, title: "AIの問い", kind: "question" }] };
  }
  if (system.includes("橋渡しのノードを提案")) {
    const gap = { ...words, reason: "理由が抜けている。" };
    return { gaps: [{ from: 10, to: 11, ...gap, title: "橋渡し甲" }, { from: 6, to: 7, ...gap, title: "橋渡し乙" }, { from: 1, to: 11, ...gap, title: "存在しない線" }] };
  }
  if (last.includes("ノードに分けて")) {
    const node = prompt.match(/<selected_node>\n#(\d+)/)[1];
    return { reply: "分けました。", operations: [...last.matchAll(/「(.+?)」/g)].map((m) => op({ op: "addNode", target: node, title: m[1], kind: "claim", relation: "branch" })) };
  }
  if (last.includes("ルールに足して") || last.includes("案を直して")) {
    const first = system.split("<map_rules>\n")[1]?.split("\n")[0] ?? null;
    if (last.includes("案を直して")) return { reply: "直しました。", operations: [], rules: [{ replaces: null, text: `直した案（${(prompt.split("<rule_drafts>")[1] ?? "").match(/^- /gm)?.length ?? 0}件から）` }] };
    return { reply: "案を出しました。", operations: [], rules: [{ replaces: first, text: "書き直したルール" }, { replaces: "存在しないルール", text: "- 新しい\nルール" }] };
  }
  if (last.includes("に決めた")) {
    const [keep] = last.match(/\d+/g);
    const stars = [...prompt.matchAll(/#(\d+) [^\n]*・注目/g)].map((m) => m[1]);
    return { reply: "決めました。", operations: [...new Set(stars)].filter((n) => n !== keep).map((node) => op({ op: "setInterest", node, interest: 0 })).concat(op({ op: "updateNode", node: "1", gist: "これを選んだ。" })) };
  }
  if (last.includes("タグを付けて作業に足して")) return { reply: "付けました。", operations: [op({ op: "tag", title: "#光", nodes: [prompt.match(/<selected_node>\n#(\d+)/)[1]] }), op({ op: "tag", title: "部品", nodes: [prompt.match(/<selected_node>\n#(\d+)/)[1]] }), op({ op: "untag", title: "部品", nodes: [prompt.match(/<selected_node>\n#(\d+)/)[1]] })] };
  if (last.includes("で分けて作業に足して")) return { reply: "分けました。", operations: [op({ op: "group", title: "試作", nodes: [...prompt.matchAll(/^ *#(\d+) .*・グループ「試作」/gm)].map((m) => m[1]).concat(prompt.match(/<selected_node>\n#(\d+)/)[1]) })] };
  if (last.includes("へのリンクを作業に足して")) return { reply: "足しました。", operations: [op({ op: "addLink", target: prompt.match(/<selected_node>\n#(\d+)/)[1], title: last.match(/「(.+?)」/)[1] })] };
  if (last.includes("作業に足して")) return { reply: "足しました。", operations: [op({ op: "addNode", target: prompt.match(/<map[^>]*>\n#(\d+)/)[1], title: "足した作業", gist: "確かめられる。", kind: "topic", relation: "branch" })] };
  if (last.includes("ルールは？")) return { reply: `守るルール：${system.split("<map_rules>\n")[1]?.split("\n</map_rules>")[0] ?? "なし"}`, operations: [] };
  if (last.includes("隙間")) return { reply: "探しました。", operations: [op({ op: "findGaps" })] };
  if (last.includes("壊れた")) return { reply: "消します。", operations: [op({ op: "deleteNode", node: "2" }), op({ op: "deleteNode", node: "999" })] };
  if (last.includes("これを消して")) return { reply: "消しました。", operations: [op({ op: "deleteNode", node: prompt.match(/<selected_node>\n#(\d+)/)[1] })] };
  if (last.includes("の線を消して")) {
    const [node, target] = last.match(/\d+/g);
    return { reply: "線を消しました。", operations: [op({ op: "removeLine", node, target })] };
  }
  if (last.includes("まとめて")) {
    return { reply: "まとめました。", operations: [op({ op: "addNode", ref: "new", target: "1", title: "操作方法", kind: "topic" }), op({ op: "reparent", node: "12", target: "new" }), op({ op: "updateNode", node: "new", gist: "操作の話をまとめた。" })] };
  }
  return { reply: `「${last}」について答えます。`, operations: [] };
}
