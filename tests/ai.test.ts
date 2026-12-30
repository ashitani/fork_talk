import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { getGraph, openDb, type Db } from "../server/db.ts";
import { execute } from "../server/execute.ts";
import { historyLabels, travel } from "../server/history.ts";
import { renew, restore } from "../server/gist.ts";
import { exportMap, importMap } from "../server/transfer.ts";
import { readRules, writeRules } from "../server/rules.ts";
import { outline, nodeContext, talks } from "../server/prompts.ts";
import { withGhosts } from "../src/ui/ghosts.ts";
import { buildStructure } from "../src/layout/structure.ts";
import { sample, seed } from "./sample.ts";

vi.stubEnv("FORK_TALK_CLAUDE", new URL("./fake-claude.mjs", import.meta.url).pathname);
const rulesFile = join(mkdtempSync(join(tmpdir(), "fork-talk-")), "sub", "rules.md");
vi.stubEnv("FORK_TALK_RULES", rulesFile);
const ai = await import("../server/ai.ts");

let db: Db;
beforeEach(() => { db = openDb(":memory:"); seed(db); });
const graph = () => getGraph(db, 1)!;
const say = async (nodeId: number, text: string | null) => { let got = ""; await ai.chat(db, nodeId, text, (d) => { got += d; }); return got; };

it("会話を保存する。誘いは返事に混ぜず、続けては出さず、次に話すと消える", async () => {
  const state = () => ai.chatState(db, 6);
  expect(await say(6, "案が三つ")).toBe("「案が三つ」への返事です。\n"); // 印は流さない
  expect(state().suggestion).toBeNull(); // 話し始めたばかりなら誘わない
  await say(6, "案が三つ");
  expect(state().messages.at(-1)!.text).toBe("「案が三つ」への返事です。");
  expect(state().suggestion).toEqual({ kind: "split", items: ["甲の案", "乙の案", "丙の案"] });
  for (const t of ["うーん", "案が三つ", "うーん"]) { await say(6, t); expect(state().suggestion).toBeNull(); }
  await say(6, "うーん");
  expect(state().suggestion).toEqual({ kind: "widen" });
  expect(state().messages).toHaveLength(12);
  // 1つだけの切り出しは誘わない。壊れた印は捨てる
  expect(ai.takeMarks('返事\n<suggest split="一つだけ"/>')).toEqual({ text: "返事", suggestion: null, interests: [] });
  expect(ai.takeMarks("a < b の話")).toEqual({ text: "a < b の話", suggestion: null, interests: [] });
});

it("選択肢をまとめてノードに分け、1回で戻せる", async () => {
  await say(6, "いま出てきた「甲の案」「乙の案」「丙の案」を、それぞれノードに分けて");
  const made = graph().nodes.filter((n) => n.origin === "ai");
  expect(made.map((n) => n.title)).toEqual(["甲の案", "乙の案", "丙の案"]);
  expect(graph().edges.filter((e) => e.fromId === 6 && made.some((n) => n.id === e.toId))).toHaveLength(3);
  travel(db, "undo");
  expect(graph().nodes).toHaveLength(17);
});

it("ノードのチャットからも地図を変えられ、1回で戻せる", async () => {
  expect(await say(6, "操作の話をまとめて")).toBe(""); // 引き継ぎの印は見せない
  expect(ai.chatState(db, 6).messages.at(-1)!.text).toContain("実行した操作：");
  expect(graph().nodes).toHaveLength(18);
  expect(historyLabels(db).undo).toBe("チャットでの変更（3件）");
  travel(db, "undo");
  expect(graph().nodes).toHaveLength(17);
  expect(ai.chatState(db, 6).messages).toHaveLength(2);
  await say(6, "壊れた依頼");
  expect(graph().nodes).toHaveLength(17);
  expect(ai.chatState(db, 6).messages.at(-1)!.text).toContain("何も変えていません");
});

it("ノードのチャットでそのノードを消すと、報告は一番上のノードに残る", async () => {
  await say(12, "これを消して");
  expect(graph().nodes.some((n) => n.id === 12)).toBe(false);
  expect(ai.chatState(db, 1).messages.at(-1)!.text).toMatch(/^「室内に照明は必要か」のチャットで頼まれた変更です。\n消しました。/);
  travel(db, "undo");
  expect(ai.chatState(db, 12).messages).toHaveLength(1);
});

it("操作を戻してやり直しても、その間に増えた会話は消えない", async () => {
  const { nodeId } = execute(db, { type: "addNode", mapId: 1, parentId: 2, relation: "branch", title: "枝", gist: "", kind: "claim" });
  await say(nodeId!, "ここで話す");
  travel(db, "undo");
  expect(graph().nodes).toHaveLength(17);
  travel(db, "redo");
  expect(ai.chatState(db, nodeId!).messages).toHaveLength(2);
});

it("要旨は会話と分かれたノードからまとめ、続きのノードは含めない。見出しは頼んだときだけ変わる", async () => {
  const gist = async (id: number, title = false) => { await ai.summarize(db, id, title); return graph().nodes.find((n) => n.id === id)!; };
  const was = graph().nodes.find((n) => n.id === 8)!;
  expect(await gist(8)).toMatchObject({ title: was.title, gist: "まとめ：会話0件、枝14" }); // 9 は続き
  await say(14, "枝での話");
  await say(8, "ここでの話");
  expect(await gist(8, true)).toMatchObject({ title: "付け直した見出し", gist: "まとめ：会話2件、枝14" });
  travel(db, "undo"); travel(db, "undo");
  expect(graph().nodes.find((n) => n.id === 8)).toMatchObject({ title: was.title, gist: was.gist });
  // まとめる中身がなければ、見出しの言い換えを作らずに断る
  await expect(ai.summarize(db, 7, false)).rejects.toThrow("まだありません");
});

it("切り分けを戻しても、後から変えた要旨は残る", async () => {
  await say(10, "暦の話");
  execute(db, { type: "splitMap", nodeId: 10, title: "暦" });
  db.exec("UPDATE nodes SET gist = '後から' WHERE id = 10");
  travel(db, "undo");
  expect(graph().nodes.find((n) => n.id === 10)!.gist).toBe("後から");
});

it("失敗したら発言は残り、答え直してもらえる", async () => {
  await expect(say(6, "失敗して")).rejects.toThrow("利用枠の上限に達しました");
  expect(ai.chatState(db, 6).messages).toHaveLength(1);
  db.exec("UPDATE messages SET text = 'もう大丈夫'");
  await say(6, null);
  expect(ai.chatState(db, 6).messages).toHaveLength(2);
});

it("途中で止めると、そこまでの文章が残る", async () => {
  const p = ai.chat(db, 6, "ゆっくり", () => ai.stopChat(6));
  await expect(ai.chat(db, 6, "割り込み", () => {})).rejects.toThrow("まだ前の返答");
  await p;
  expect(ai.chatState(db, 6).messages.at(-1)!.text).toMatch(/^あ+$/);
});

it("隙間の候補を出し、承認すると線の間に入り、却下すると消える", async () => {
  expect(await ai.findGaps(db, 1)).toBe(2); // 存在しない線の分は捨てる
  const [a, b] = graph().gaps;
  const ghosts = withGhosts(graph());
  const s = buildStructure(ghosts.nodes, ghosts.edges);
  expect(s.next.get(10)).toBe(-a.id);
  expect(s.next.get(-a.id)).toBe(11);

  const { nodeId } = execute(db, { type: "approveGap", id: a.id });
  const g = graph();
  expect(g.nodes.find((n) => n.id === nodeId)!.origin).toBe("bridge");
  expect(g.edges.filter((e) => e.fromId === nodeId || e.toId === nodeId).map((e) => [e.fromId, e.toId, e.label])).toEqual([[10, nodeId, ""], [nodeId, 11, "結論"]]);
  execute(db, { type: "dismissGap", id: b.id });
  expect(graph().gaps).toEqual([]);
  travel(db, "undo"); travel(db, "undo");
  expect(graph().gaps).toHaveLength(2);
  expect(graph().nodes).toHaveLength(17);
});

it("AIの続きは AI 由来として、指定どおりにつながる", async () => {
  const r = await ai.branch(db, 15, "掘り下げて");
  const g = graph();
  const made = g.nodes.filter((n) => n.origin === "ai");
  expect(made.map((n) => n.title)).toEqual(["AIの論点", "AIの問い"]);
  expect(g.edges.slice(-2).map((e) => [e.fromId, e.toId, e.kind])).toEqual([[15, r.nodeId, "branch"], [r.nodeId, made[1].id, "flow"]]);
});

it("チャットからの操作は1回で全部戻せる。途中で失敗したら何も変えない", async () => {
  await ai.chat(db, 1, "まとめて", () => {});
  let g = graph();
  const made = g.nodes.find((n) => n.title === "操作方法")!;
  expect(g.edges.find((e) => e.toId === 12)!.fromId).toBe(made.id);
  expect(made.gist).toBe("操作の話をまとめた。");
  expect(ai.chatState(db, 1).messages.at(-1)!.text).toContain("実行した操作：");
  travel(db, "undo");
  g = graph();
  expect([g.nodes.length, g.edges.find((e) => e.toId === 12)!.fromId, historyLabels(db).undo]).toEqual([17, 2, null]);
  await ai.chat(db, 1, "壊れた依頼", () => {});
  expect(graph().nodes).toHaveLength(17);
  expect(ai.chatState(db, 1).messages.at(-1)!.text).toContain("何も変えていません");
});

it("チャットで線を消せる。ノードと会話は残る", async () => {
  const lines = () => graph().edges.map((e) => `${e.fromId}-${e.toId}`);
  const reply = () => ai.chatState(db, 1).messages.at(-1)!.text;
  const ask = (text: string) => ai.chat(db, 1, text, () => {});
  const before = lines();
  await ai.findGaps(db, 1);
  await ask("11と10の線を消して"); // 向きは問わない
  expect(lines()).not.toContain("10-11");
  expect(graph().gaps.map((g) => g.fromId)).toEqual([6]); // 線の間の候補も消える
  expect(graph().nodes).toHaveLength(17);
  await ask("10と11の線を消して");
  expect(reply()).toContain("線でつながっていません");
  expect(await say(6, "10と9の線を消して")).toBe("");
  travel(db, "undo"); travel(db, "undo");
  expect(lines()).toEqual(before);
  expect(graph().gaps).toHaveLength(2);
});

it("マップ作りのルールをAIに渡す。書き換えるとすぐ効き、空にすれば渡さない", async () => {
  const ask = async () => { await ai.chat(db, 1, "ルールは？", () => {}); return ai.chatState(db, 1).messages.at(-1)!.text; };
  expect(await ask()).toBe(`守るルール：${readRules()}`); // まだ書いていなければ同梱のもの
  expect(readRules()).toContain("1つの階層は5個以下");
  writeRules("- 短く\n");
  expect(await ask()).toBe("守るルール：- 短く");
  writeFileSync(rulesFile, "- 直接直した");
  expect(await ask()).toBe("守るルール：- 直接直した");
  writeRules("");
  expect(await ask()).toBe("守るルール：なし");
});

it("チャットからルールの案を出し、決めるまで保存しない。似たルールは書き直す", async () => {
  writeRules("- 元のルール\n- 残るルール");
  const at = 6;
  const state = () => ai.chatState(db, at);
  await say(6, "今の指摘をルールに足して");
  expect(state().ruleDrafts).toEqual([{ replaces: "元のルール", text: "書き直したルール" }, { replaces: null, text: "新しい ルール" }]);
  expect(ai.chatState(db, 1).ruleDrafts).toEqual([]); // 別のノードには出ない
  expect(readRules()).toBe("- 元のルール\n- 残るルール");
  await say(6, "ふつうの話"); // 案は、別の話をしても残る
  ai.decideRules(db, at, true);
  expect(readRules()).toBe("- 書き直したルール\n- 残るルール\n- 新しい ルール");
  expect(state().messages.at(-1)!.text).toContain("・書き直したルール");
  expect(state().ruleDrafts).toEqual([]);
  expect(() => ai.decideRules(db, at, true)).toThrow("もう処理されています");
  await say(6, "今の指摘をルールに足して");
  expect(state().ruleDrafts).toEqual([]); // 既にあるルールと同じ案は出さない

  writeRules("- 元のルール");
  await say(6, "今の指摘をルールに足して");
  await say(6, "案を直して");
  expect(state().ruleDrafts.map((d) => d.text)).toEqual(["直した案（2件から）"]);
  const before = readRules();
  ai.decideRules(db, at, false);
  expect([readRules(), state().ruleDrafts]).toEqual([before, []]);
});

it("つなぎ替えで循環は作れない", () => {
  expect(() => execute(db, { type: "reparent", id: 2, parentId: 6, relation: "flow" })).toThrow("自分の配下へは移せません");
});

it("書き出して読み込むと同じ中身の新しいマップになる。Muse の JSON も読める", async () => {
  await say(6, "会話も運ぶ");
  const data = exportMap(db, 1);
  const { mapId } = importMap(db, JSON.parse(JSON.stringify(data)));
  const again = exportMap(db, mapId);
  const strip = (d: typeof data) => [d.title, d.nodes.map(({ id: _, ...n }) => n), d.edges.map((e) => [e.kind, e.label]), d.messages.map((m) => m.text)];
  expect(strip(again)).toEqual(strip(data));
  // 一本化する前に書き出したファイルも読める
  const old = importMap(db, { ...data, nodes: data.nodes.map((n) => ({ ...n, title: `長い${n.title}`, label: n.title, body: "本文" })), chapters: [{ headId: 1, badge: "①" }] });
  expect(strip(exportMap(db, old.mapId))).toEqual(strip(data));
  const muse = importMap(db, sample());
  expect(getGraph(db, muse.mapId)!.nodes).toHaveLength(17);
  expect(() => importMap(db, { hello: 1 })).toThrow("読み込めない形式");
  expect(() => importMap(db, { ...data, edges: [{ fromId: 1, toId: 999, kind: "flow", label: "" }] })).toThrow("存在しないノード");
});

it("AIに渡す文脈は、地図の形と全ノードの要旨、選んだノードとそこまでの流れ", () => {
  const g = graph();
  const c = nodeContext(g, 13);
  for (const n of g.nodes) expect(c).toContain(n.gist);
  expect(c.match(/<path[^>]*>\n(.+)\n<\/path>/)![1]).toMatch(/^#1 .+ → #2 /);
  expect(c).toMatch(/<selected_node>\n#13 /);
  expect(outline(g).match(/^ *#\d+/gm)).toHaveLength(17);
});

it("ほかのノードの会話をそのまま渡す。続けて話す間は同じ文章で、上限を超えたら古い発言から省く", async () => {
  expect(await say(6, "ほかの会話は？")).toContain("なし");
  await say(7, "見比べる話");
  const first = await say(6, "ほかの会話は？");
  expect(first).toContain("## #7 二つの品種を見比べる\n<person>\n見比べる話");
  expect(first).not.toContain("#6");
  expect(await say(6, "ほかの会話は？")).toBe(first);
  await say(6, "まとめて"); // 地図の変更でも渡る（偽物は中身を使わない）

  const said = [[1, 7, "古い"], [2, 8, "あ".repeat(50)], [3, 7, "新しい"]].map(([id, nodeId, text]) => ({ id, nodeId, role: "user", text }) as never);
  expect(talks(graph(), 6, said)).toContain("古い");
  const cut = talks(graph(), 6, said, 60);
  expect(cut).toContain("（古い発言は省略）\n<person>\n新しい");
  expect(cut).not.toMatch(/古い\n|ああ/);
});

it("注目度を付けられ、AIと書き出しにも伝わる。会話で評価すると付き、1回で戻せる", async () => {
  const level = (id: number) => graph().nodes.find((n) => n.id === id)!.interest;
  execute(db, { type: "setInterest", id: 7, interest: -1 });
  expect(outline(graph())).toMatch(/#7 .+・微妙/);
  expect(await say(6, "これは面白い")).toBe("「これは面白い」への返事です。\n");
  expect([level(6), level(7)]).toEqual([1, -1]);
  expect(ai.chatState(db, 6).messages.at(-1)!.text).toMatch(/への返事です。\n\n（「.+」を「注目」にしました）$/);
  await say(6, "これは面白い"); // もう付いていれば、何もしない
  expect(ai.chatState(db, 6).messages.at(-1)!.text).not.toContain("しました");
  const copy = importMap(db, exportMap(db, 1)).mapId;
  expect(getGraph(db, copy)!.nodes.filter((n) => n.interest).map((n) => n.interest)).toEqual([1, -1]);
  travel(db, "undo"); travel(db, "undo");
  expect([level(6), level(7)]).toEqual([0, -1]);
  expect(ai.takeMarks('<interest node="6" level="微妙"/><interest node="7" level="変"/>')).toEqual({ text: "", suggestion: null, interests: [{ id: 6, interest: -1 }] });
});

it("要旨の自動更新は、3回話してから。履歴に混ざらず、前に戻せて、手で書いた要旨は変えない", async () => {
  const node = (id = 6) => graph().nodes.find((n) => n.id === id)!;
  const was = node().gist;
  const talk = async (id: number, n: number) => { for (let i = 0; i < n; i++) await say(id, `話${i}`); };
  await talk(6, 2);
  expect(await ai.refreshGist(db, 6)).toBe(false);
  await talk(6, 1);
  execute(db, { type: "renameMap", id: 1, title: "変えた" });
  travel(db, "undo");
  expect(await Promise.all([ai.refreshGist(db, 6), ai.refreshGist(db, 6)])).toEqual([true, false]);
  expect(node()).toMatchObject({ gist: "まとめ：会話3件、枝なし", renewed: true });
  expect(historyLabels(db)).toEqual({ undo: null, redo: "マップ名を変更" });
  await talk(6, 2);
  expect(await ai.refreshGist(db, 6)).toBe(false);
  // 戻した要旨は、本人が選んだものとして変えない
  expect(restore(db, 6)).toBe(true);
  expect(node()).toMatchObject({ gist: was, renewed: false });
  expect(restore(db, 6)).toBe(false);
  await talk(6, 3);
  expect(await ai.refreshGist(db, 6)).toBe(false);
  // 頼んでまとめ直せば、また自動に任せる
  await ai.summarize(db, 6, false);
  await talk(6, 3);
  expect(await ai.refreshGist(db, 6)).toBe(true);
  // 手で書いた要旨は変えない。作っている間に書き換えられたときも同じ
  execute(db, { type: "updateNode", id: 7, title: "題", gist: "手で書いた", kind: "claim" });
  await talk(7, 3);
  expect(await ai.refreshGist(db, 7)).toBe(false);
  expect(renew(db, 7, "前の要旨", "自動", 0)).toBe(false);
  expect(node(7).gist).toBe("手で書いた");
}, 20_000);

it("返事を作っている途中で離れたら、終わってから要旨を書き直す", async () => {
  for (const t of ["一", "二"]) await say(6, t);
  const last = say(6, "三");
  expect(await ai.refreshGist(db, 6)).toBe(true);
  await last;
  expect(graph().nodes.find((n) => n.id === 6)!.gist).toBe("まとめ：会話3件、枝なし");
});

it("注目したノードから1つに決めると、ほかの注目が外れ、理由が親の要旨に残る。1回で戻せる", async () => {
  const stars = () => graph().nodes.filter((n) => n.interest === 1).map((n) => n.id);
  for (const id of [6, 7, 12]) execute(db, { type: "setInterest", id, interest: 1 });
  await say(1, "7に決めた");
  expect(stars()).toEqual([7]);
  expect(graph().nodes.find((n) => n.id === 1)!.gist).toBe("これを選んだ。");
  travel(db, "undo");
  expect(stars()).toEqual([6, 7, 12]);
});
