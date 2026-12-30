#!/usr/bin/env node
// README の撮影用の偽の claude。scenes/ の台本から、最後の発言に合う返事を選んで答える
import { readFileSync } from "node:fs";
import { text } from "node:stream/consumers";

const { replies } = JSON.parse(readFileSync(process.env.DEMO_SCENE, "utf8"));
const prompt = await text(process.stdin);
const last = [...prompt.matchAll(/<person>\n([\s\S]*?)\n<\/person>/g)].at(-1)?.[1] ?? "";
const reply = replies[last];
if (!reply) throw new Error(`台本にない発言です: ${last}`);
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

await wait(600);
if (process.argv[process.argv.indexOf("--output-format") + 1] === "stream-json") {
  const said = reply.operations ? "<edit-map/>" : reply.text;
  for (const t of said.match(/[\s\S]{1,4}/gu)) {
    out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: t } } });
    await wait(15);
  }
  out({ type: "result", is_error: false, result: said });
} else out({ type: "result", is_error: false, structured_output: { reply: reply.text, operations: reply.operations, rules: [] } });
