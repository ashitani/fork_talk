#!/usr/bin/env node
// テスト用の偽の claude。システムプロンプトから用途を見分け、決まった答えを返す
import { readFileSync } from "node:fs";
import { text } from "node:stream/consumers";

const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
const system = readFileSync(arg("--system-prompt-file"), "utf8");
const prompt = await text(process.stdin);
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const said = [...prompt.matchAll(/<person>\n([\s\S]*?)\n<\/person>/g)].map((m) => m[1]);
const last = said.at(-1) ?? "";
const op = (o) => ({ ref: null, node: null, target: null, title: null, gist: null, kind: null, relation: null, interest: null, ...o });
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
  if (system.includes("の要旨 gist を、いまの内容に")) {
    const under = [...(prompt.split("<under>")[1] ?? "").matchAll(/^#(\d+) /gm)].map((m) => m[1]);
    return { title: system.includes("見出し title も") ? "付け直した見出し" : null, gist: `まとめ：会話${said.length}件、枝${under.join("・") || "なし"}` };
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
