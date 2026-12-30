#!/usr/bin/env node
// README の撮影用の偽の claude。見本の会話に、用意した台本で答える
import { text } from "node:stream/consumers";

const args = process.argv;
const prompt = await text(process.stdin);
const last = [...prompt.matchAll(/<person>\n([\s\S]*?)\n<\/person>/g)].at(-1)?.[1] ?? "";
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const IDEAS = [
  ["朝だけのコーヒー窓口", "通勤の途中に立ち寄る習慣をつくる。本は、待つ間に目に入る。"],
  ["町の人の「いま読んでる本」", "入口の一棚を毎週入れ替え、知っている人の名前で足を止めてもらう。"],
  ["月に一度の夜ふかし営業", "仕事帰りの人が、閉店を気にせず本を読める夜をつくる。"],
];
const TALK = `用がなくても寄れる理由なら、3つ考えられます。

・朝だけのコーヒー窓口。通勤の途中に、本が目に入ります
・町の人の「いま読んでる本」。知っている人の名前があると、足が止まります
・月に一度の夜ふかし営業。その夜を目当てに来る人ができます
<suggest split="${IDEAS.map(([title]) => title).join("｜")}"/>`;
const WIDER = `それって、銭湯にも似ています。目的はお湯でも、通う理由は「誰かがいる」こと。夜ふかし営業も、本より常連の顔ぶれが看板になりそうです。

深夜ラジオの形も借りられます。毎回ひとつお題を出して、届いた一冊を読み上げれば、来られない人も参加できます。

逆に、しゃべらない夜にする手もあります。黙って一緒に読むだけなら、一人で来る人ほど居心地がよくなります。`;

if (args[args.indexOf("--output-format") + 1] === "stream-json") {
  const reply = last.includes("ノードに分けて") ? "<edit-map/>" : last === "広げて" ? WIDER : TALK;
  await wait(600);
  for (const t of reply.match(/[\s\S]{1,4}/gu)) {
    out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: t } } });
    await wait(45);
  }
  out({ type: "result", is_error: false, result: reply });
} else {
  await wait(700);
  const node = prompt.match(/<selected_node>\n#(\d+)/)?.[1];
  const structured_output = node
    ? { reply: "3つに分けました。", rules: [], operations: IDEAS.map(([title, gist]) => ({ op: "addNode", ref: null, node: null, target: node, title, gist, kind: "claim", relation: "branch", interest: null })) }
    : { gaps: [
      { from: 5, to: 8, title: "棚主が得るもの", gist: "自分の棚を持つと、店が「自分の店」になり、人を連れてきたくなる。", reason: "町の人に棚を任せる話から、10人集める話へ飛んでいます。引き受ける側にどんな良いことがあるのかが抜けています。" },
      { from: 7, to: 9, title: "席にはお金を払える", gist: "本の値段は変えられないが、居心地のよい席には値段を付けられる。", reason: "利益が薄いことから、時間を売る話へ飛んでいます。なぜ時間なら売れるのかが抜けています。" },
    ] };
  out({ type: "result", is_error: false, structured_output });
}
