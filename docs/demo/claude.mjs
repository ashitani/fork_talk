#!/usr/bin/env node
// README の撮影用の偽の claude。傘の会話に、用意した台本で答える
import { text } from "node:stream/consumers";

const args = process.argv;
const prompt = await text(process.stdin);
const last = [...prompt.matchAll(/<person>\n([\s\S]*?)\n<\/person>/g)].at(-1)?.[1] ?? "";
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// 実際の会話の返事から、文を削って短くしたもの
const IDEAS = [
  ["柄に前腕の輪を付けた傘", "握りを離しても傘が腕に残り、改札やスマホの数十秒だけ指が空く。風は今までどおり腕で逃がせ、手持ちの傘に後付けできる。"],
  ["リュックから出るひさし", "リュックの上端から頭上へせり出し、歩くあいだ両手が空く。荷物も覆え、支柱が短いので肩に傘を固定するより風に強い見込み。"],
  ["つば広帽子と撥水の服", "帽子は顔と首、体は普段着に見える撥水の服で守る。両手が空き風にも強いが、濡れた面が服に移り、電車や室内での始末が重い。"],
  ["車輪の台に付ける傘", "ベビーカーや車いす、カートなど両手が要る人向けに、傘の重さと風を台で受ける。軽い台は倒れるので、強風で外れる留め具が要る。"],
];
const WIDER = `新潟や東北の雪国で使われた蓑帽子は、頭から背中までを覆って両手を空けていました。だとすると、手ぶらの傘も真上に丸く広げる必要はなく、リュックの上端から頭の上へせり出すひさしで足ります。

ふさがっているのは手ではなく指だ、と考えると別の道が開きます。前腕で支えるロフストランドクラッチという杖は、腕を通す輪があるので、握りを離しても杖が腕に残り、その手でドアを開けられます。

片手を空けても足りない人がいます。ベビーカーを押す親や車いすをこぐ人は両手が要る。ゴルフの手押しカートには傘を立てるホルダーがあり、重さも風の力も人ではなくカートが受けています。`;
const TALK = `こうして並べると、手ぶらの傘は1つの正解を探すより、手を空けたい時間の長さで分けたほうがよさそうです。改札やスマホの数十秒なら、柄に前腕の輪を付けるだけで足ります。歩いているあいだずっと空けたいなら、帽子と撥水の服か、リュックから出るひさし。ベビーカーのように最初から両手が要る人は、車輪の側に傘を持たせる形です。

このうち最初に試すなら、地味ですが前腕の輪だと思います。
<suggest split="${IDEAS.map(([title]) => title).join("｜")}"/>`;

if (args[args.indexOf("--output-format") + 1] === "stream-json") {
  const reply = last.includes("ノードに分けて") ? "<edit-map/>" : last === "広げて" ? WIDER : TALK;
  await wait(600);
  for (const t of reply.match(/[\s\S]{1,4}/gu)) {
    out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: t } } });
    await wait(30);
  }
  out({ type: "result", is_error: false, result: reply });
} else if (!args[args.indexOf("--json-schema") + 1].includes("operations")) {
  // ノードを離れたときの要旨の自動更新。撮影では変えない
  const gist = prompt.match(/^いまの要旨: (.*)$/m)[1];
  out({ type: "result", is_error: false, structured_output: { title: null, gist } });
} else {
  await wait(700);
  const target = prompt.match(/<selected_node>\n#(\d+)/)[1];
  const operations = IDEAS.map(([title, gist]) => ({ op: "addNode", ref: null, node: null, target, title, gist, kind: "claim", relation: "branch", interest: null }));
  const structured_output = { reply: "「片手がふさがるのを防ぐ」の下に4つのノードを作りました。", rules: [], operations };
  out({ type: "result", is_error: false, structured_output });
}
