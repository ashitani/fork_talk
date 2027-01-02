import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterAll, beforeEach, expect, it } from "vitest";
import { addAndStart, adoptChat, chat, chatState, keepChat, pickModel, resumeChats, stopChat } from "../server/ai.ts";
import { getGraph, listMaps, openDb, type Db } from "../server/db.ts";
import { execute } from "../server/execute.ts";
import { recordOf } from "../server/handover.ts";
import { travel } from "../server/history.ts";
import { checkPlace, createProject, projectsRoot, requirementsText, syncFolders } from "../server/project.ts";
import { around, NEAR_TALKS, nodeContext, talks, withNearTalks } from "../server/prompts.ts";
import { exportMap } from "../server/transfer.ts";
import { firstMap, priorityMaps, setPriority } from "../server/priority.ts";
import { LOGS } from "../server/usage.ts";
import { laterNode, ME, pulse, putArtifact, setStatus, waitingNodes } from "../server/work.ts";
import { progressText } from "../src/types.ts";
import { arrange } from "../src/ui/Waiting.tsx";
import { seed } from "./sample.ts";

let db: Db;
let mapId: number;
let goal: number;
let light: number;
let rain: number;
const temp = realpathSync(mkdtempSync(join(tmpdir(), "fork-talk-work-")));
// 終わりに丸ごと消すので、本物の置き場になりうる projectsRoot は使わない
const root = process.env.FORK_TALK_PROJECTS!;
let n = 0;
const make = (over: object = {}) => createProject(db, {
  nodeId: 3, title: "水やりの分かる植木鉢", gist: "枯らさないため。", folder: { create: `pot-${++n}` },
  requirements: [{ title: "乾くと光る", gist: "2m先から見える。" }, { title: "雨でも動く", gist: "" }], ...over,
});
const at = (id: number) => getGraph(db, mapId)!.nodes.find((x) => x.id === id)!;
const status = (id: number) => at(id).work!.status;

beforeEach(() => {
  db = openDb(":memory:");
  seed(db);
  mapId = make().mapId;
  [goal, light, rain] = getGraph(db, mapId)!.nodes.map((x) => x.id);
});
afterAll(() => { rmSync(LOGS, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); rmSync(temp, { recursive: true, force: true }); });

it("作業マップを作ると、扉と作業フォルダができる。会話マップのノードは状態を持たない", () => {
  const g = getGraph(db, mapId)!;
  expect(g.project!.origin).toMatchObject({ nodeId: 3, mapId: 1 });
  expect(at(goal).work).toBeNull();
  expect(status(light)).toBe("todo");
  const talk = getGraph(db, 1)!;
  expect(talk.nodes.every((x) => x.work === null)).toBe(true);
  expect(talk.nodes.filter((x) => x.progress).map((x) => x.id)).toEqual([3]);
  expect(progressText(talk.nodes.find((x) => x.id === 3)!.progress!)).toBe("未着手 0/2");

  const { folder } = g.project!;
  expect(readFileSync(join(folder, "REQUIREMENTS.md"), "utf8")).toContain(`**#${light} 乾くと光る**：2m先から見える。`);
  expect(existsSync(join(folder, ".git"))).toBe(true);
  expect(readFileSync(join(folder, ".gitignore"), "utf8")).toContain(".claude/");
  expect(() => make()).toThrow("もう作業マップがあります");
  expect(() => make({ nodeId: light })).toThrow("作業マップの中からは");
});

it("会話マップにつながない作業マップも作れる", () => {
  const r = make({ nodeId: null });
  expect(getGraph(db, r.mapId)!.project!.origin).toBeNull();
  expect(getGraph(db, r.mapId)!.nodes).toHaveLength(3);
});

it("完了のあとに作業を書き換えると、確認待ちに戻る", () => {
  setStatus(db, light, "done", "", ME);
  execute(db, { type: "updateNode", id: light, title: "乾くと光る", gist: "2m先から見える。", kind: "claim" });
  expect(status(light)).toBe("done");
  execute(db, { type: "updateNode", id: light, title: "乾くと光る", gist: "5m先から見える。", kind: "topic" });
  expect(status(light)).toBe("review");
  travel(db, "undo");
  expect(status(light)).toBe("done");
});

it("元のノードを消しても作業マップは残り、消した状態や成果物は元に戻せる", () => {
  putArtifact(db, light, temp, "模型", ME);
  setStatus(db, light, "doing", "", ME);
  const before = getGraph(db, mapId);
  execute(db, { type: "deleteNode", id: 3 });
  expect(getGraph(db, mapId)!.project!.origin).toBeNull();
  travel(db, "undo");
  expect(getGraph(db, mapId)).toEqual(before);
  execute(db, { type: "deleteMap", id: mapId });
  expect(getGraph(db, 1)!.nodes.find((x) => x.id === 3)!.progress).toBeNull();
  expect(existsSync(before!.project!.folder)).toBe(true);
  travel(db, "undo");
  expect(getGraph(db, mapId)).toEqual(before);
  putArtifact(db, light, temp, "模型の2版", ME);
  expect(at(light).artifacts).toHaveLength(1);
  // 作ったこと自体を取り消して、やり直しても同じ
  const now = getGraph(db, mapId);
  travel(db, "undo");
  expect(getGraph(db, mapId)).toBeNull();
  travel(db, "redo");
  expect(getGraph(db, mapId)).toEqual(now);
});

it("作業マップは、複製・切り分け・ほかのマップとの行き来ができない", () => {
  expect(() => execute(db, { type: "copyMap", id: mapId })).toThrow("作業マップでは");
  expect(() => execute(db, { type: "splitMap", nodeId: light, title: "x" })).toThrow("作業マップでは");
  expect(() => execute(db, { type: "moveSubtree", nodeId: light, mapId: 1 })).toThrow("作業マップでは");
  expect(() => execute(db, { type: "moveSubtree", nodeId: 12, mapId })).toThrow("作業マップでは");
});

it("失敗したら、地図にもフォルダにも何も残らない", () => {
  make({ nodeId: null, folder: { use: temp } });
  const maps = listMaps(db).length;
  mkdirSync(join(root, "taken"), { recursive: true });
  expect(() => make({ nodeId: null, folder: { create: "../外" } })).toThrow("英数字");
  expect(() => make({ nodeId: null, folder: { create: "taken" } })).toThrow("もうあります");
  expect(() => make({ nodeId: null, folder: { use: "/ない/場所" } })).toThrow("見つかりません");
  expect(() => make({ nodeId: null, folder: { use: join(process.cwd(), "src") } })).toThrow("使えません");
  expect(() => make({ nodeId: null, folder: { use: temp } })).toThrow("別の作業マップ");
  expect(listMaps(db)).toHaveLength(maps);
});

it("置き場を選ぶとそこに作り、次からもそこにする。使えない場所では何も変わらない", () => {
  expect(projectsRoot(db)).toBe(root);
  const other = join(temp, "置き場");
  mkdirSync(other);
  for (const [bad, why] of [["ない/場所", "見つかりません"], [join(temp, "ない"), "見つかりません"], [join(process.cwd(), "src"), "使えません"]])
    expect(() => make({ nodeId: null, folder: { create: "pot", root: bad } })).toThrow(why);
  expect(() => make({ nodeId: null, folder: { create: "だめ", root: other } })).toThrow("英数字");
  expect(projectsRoot(db)).toBe(root);
  const a = make({ nodeId: null, folder: { create: "pot", root: `${other}/` } });
  expect(getGraph(db, a.mapId)!.project!.folder).toBe(join(other, "pot"));
  travel(db, "undo");
  expect(projectsRoot(db)).toBe(other);
  const b = make({ nodeId: null, folder: { create: "pot-b" } });
  expect(getGraph(db, b.mapId)!.project!.folder).toBe(join(other, "pot-b"));
});

it("作業が変わると、フォルダのファイルにも写る。フォルダが消えていても作り直さない", () => {
  const { folder } = getGraph(db, mapId)!.project!;
  execute(db, { type: "addNode", mapId, parentId: light, relation: "branch", title: "夜もまぶしくない", gist: "", kind: "topic" });
  syncFolders(db);
  expect(readFileSync(join(folder, "REQUIREMENTS.md"), "utf8")).toBe(requirementsText(getGraph(db, mapId)!));
  expect(requirementsText(getGraph(db, mapId)!)).toMatch(/夜もまぶしくない\*\*（#\d+ のあと）/);
  rmSync(folder, { recursive: true });
  syncFolders(db);
  expect(existsSync(folder)).toBe(false);
});

it("すでにあるフォルダでは、もとのファイルに触れない", () => {
  const folder = join(temp, "had");
  mkdirSync(folder);
  writeFileSync(join(folder, "REQUIREMENTS.md"), "自分の作業");
  make({ nodeId: null, folder: { use: folder } });
  expect(readFileSync(join(folder, "REQUIREMENTS.md"), "utf8")).toBe("自分の作業");
  expect(readFileSync(join(folder, "FORK_TALK.md"), "utf8")).toContain("水やりの分かる植木鉢");
  expect(existsSync(join(folder, ".claude"))).toBe(false);
});

const talk = async (id: number, text: string | null) => {
  let live = "";
  await chat(db, id, text, (d) => { live += d; });
  return { live, last: chatState(db, id).messages.at(-1)!.text };
};
const seen = (id: number) => expect.poll(() => chatState(db, id).partial, { timeout: 10_000, interval: 50 });

it("ノードのチャットは、作業フォルダの Claude Code。話は続き、作れば状態と成果物が付く", async () => {
  expect((await talk(light, "やあ")).last).toBe("はじめての「やあ」への返事です。");
  expect((await talk(light, "どう？")).last).toBe("続きの「どう？」への返事です。");
  expect(status(light)).toBe("todo"); // 話しただけでは変わらない
  const looking = talk(light, "調べて");
  await expect.poll(() => status(light)).toBe("doing");
  expect((await looking).last).toBe("空でした。");
  expect(status(light)).toBe("todo");
  const going = talk(light, "作って");
  await expect.poll(() => status(light)).toBe("doing");
  const { live, last } = await going;
  expect(live).toBe("模型から作ります。\n・模型.txt を書く\n\n模型ができました。暗い所で見てください。\n\n");
  expect(last).toBe("模型ができました。暗い所で見てください。");
  expect(at(light).work).toMatchObject({ status: "review", by: "Claude Code" });
  expect(waitingNodes(db)).toMatchObject([{ nodeId: light, mapId, title: "乾くと光る", asking: false, at: at(light).work!.at }]);
  const { folder } = getGraph(db, mapId)!.project!;
  const file = join(folder, "模型.txt");
  expect(at(light).artifacts.map((a) => [a.place, a.note])).toEqual([[file, "光る模型"]]);
  const [told, system] = readFileSync(file, "utf8").split("\n----\n");
  expect(told).toBe("作って");
  for (const x of [`<selected_node>\n#${light} 乾くと光る`, "<origin", "2m先から見える。"]) expect(system).toContain(x);
  // AIには、ほかのノードからも、扉のある会話マップからも見える
  expect(nodeContext(getGraph(db, mapId)!, goal)).toContain(`${file}（光る模型）`);
  expect(nodeContext(getGraph(db, 1)!, 1)).toContain("光る模型");
  expect(JSON.stringify(exportMap(db, mapId))).not.toContain(folder);

  // 別のノードは別の会話。同じフォルダにいる
  expect((await talk(rain, "やあ")).last).toBe("はじめての「やあ」への返事です。模型があります。");
  await talk(rain, "部品は？");
  expect(at(rain).work).toMatchObject({ status: "stopped", reason: "部品待ち" });
  await talk(goal, "作って"); // 完成の姿は状態を持たない
  expect(at(goal).work).toBeNull();
  expect(() => checkPlace("javascript:alert(1)", "/")).toThrow();
  expect(() => checkPlace("file:///etc", "/")).toThrow();
});

it("同じ欄で地図の変更も頼める。別の係がした返事は、次に Claude Code へ伝わる", async () => {
  const { live, last } = await talk(light, "作業に足して");
  expect(live).toBe("");
  expect(last).toContain("足しました。\n\n実行した操作：");
  expect(getGraph(db, mapId)!.nodes.map((x) => x.title)).toContain("足した作業");
  const next = (await talk(light, "やあ")).last;
  expect(next).toContain("続きの「<earlier");
  expect(next).toContain("足しました。");
  expect((await talk(light, "やあ")).last).toBe("続きの「やあ」への返事です。");
});

it("作業を足すと、書いた要件のまま進み始める。取り消せば止まり、始められなければ地図に出る", async () => {
  const put = (title: string, gist: string, map = mapId, parentId = light) =>
    addAndStart(db, { type: "addNode", mapId: map, parentId, relation: "branch", title, gist, kind: "topic" }).nodeId!;
  const made = put("模型を作って", "手のひらに載る。");
  expect(chatState(db, made).messages.map((m) => m.text)).toEqual(["この作業を進めて。\n\n模型を作って\n手のひらに載る。"]);
  await expect.poll(() => status(made), { timeout: 10_000 }).toBe("review");
  await expect.poll(() => chatState(db, made).messages.at(-1)!.text).toBe("模型ができました。暗い所で見てください。");

  const slow = put("ゆっくり作って", "");
  await seen(slow).toContain("模型.txt を書く");
  const { pid } = db.prepare("SELECT pid FROM agents WHERE node_id = ?").get(slow) as { pid: number };
  travel(db, "undo");
  await expect.poll(() => { try { return process.kill(pid, 0); } catch { return false; } }, { timeout: 10_000 }).toBe(false);

  const before = getGraph(db, 1)!.nodes.length;
  expect(() => put("x", "", 1, 3)).toThrow("作業マップの作業だけ");
  expect(getGraph(db, 1)!.nodes).toHaveLength(before);
  rmSync(getGraph(db, mapId)!.project!.folder, { recursive: true });
  const lost = put("置き場がない", "");
  await expect.poll(() => status(lost)).toBe("stopped");
  expect(at(lost).work!.reason).toContain("見つかりません");
});

it("途中で止められる。始まらずに落ちたら知らせ、もう一度答えてもらえる", async () => {
  const going = talk(light, "ゆっくり作って");
  await seen(light).toContain("模型.txt を書く");
  stopChat(light);
  expect((await going).last).toContain("模型から作ります。");
  expect(at(light).work).toMatchObject({ status: "review", reason: "途中で止めました" });
  expect((await talk(light, "やあ")).last).toBe("続きの「やあ」への返事です。");
  await expect(talk(rain, "すぐ落ちて")).rejects.toThrow("だめでした");
  await expect(talk(rain, null)).rejects.toThrow("だめでした");
  expect((await talk(rain, "やあ")).last).toContain("はじめての「<earlier");
});

it("サーバーが止まっている間も作業は続き、起動し直すと返事を受け取る", async () => {
  const { folder } = getGraph(db, mapId)!.project!;
  const server = new URL("./agent-start.ts", import.meta.url).pathname;
  const file = join(temp, "restart.db");
  const { nodeId } = JSON.parse(execFileSync("npx", ["tsx", server, relative(process.cwd(), file), folder], { encoding: "utf8" })) as { nodeId: number };
  const again = openDb(file);
  resumeChats(again);
  expect(chatState(again, nodeId).partial).not.toBeNull();
  await expect.poll(() => chatState(again, nodeId).messages.at(-1)!.text, { timeout: 10_000 }).toContain("模型ができました");
  expect(chatState(again, nodeId).partial).toBeNull();
  again.close();
});

it("動いている間に地図を消すと、作業も止まる。戻せば会話の続きから話せる", async () => {
  await talk(light, "やあ");
  const going = chat(db, light, "ゆっくり作って", () => {});
  await seen(light).toContain("模型.txt を書く");
  const { pid } = db.prepare("SELECT pid FROM agents").get() as { pid: number };
  execute(db, { type: "deleteMap", id: mapId });
  await going;
  await expect.poll(() => { try { return process.kill(pid, 0); } catch { return false; } }).toBe(false);
  travel(db, "undo");
  expect(chatState(db, light).partial).toBeNull();
  expect((await talk(light, "やあ")).last).toContain("続きの");
});

it("コマンドで書いても確認待ちになる。エラーで止まった表示は、次に答えられたら消える", async () => {
  await talk(rain, "コマンドで書いて");
  expect(status(rain)).toBe("review");
  await expect(talk(light, "一度だけ落ちて")).rejects.toThrow("だめでした");
  expect(at(light).work).toMatchObject({ status: "stopped", reason: "Claude Codeのエラー：だめでした" });
  await talk(light, null);
  expect(at(light).work).toMatchObject({ status: "review", reason: "" });
});

it("尋ねて終わった返事は確認待ちに並び、答えると外れる。終わった作業は動かさない", async () => {
  for (const text of ["案を尋ねて", "見てから案を尋ねて"]) {
    expect((await talk(light, text)).last).toBe("小さくする案で進めてよいですか。");
    expect(waitingNodes(db)).toMatchObject([{ nodeId: light, reason: "返事を待っています" }]);
    await talk(light, "いいよ");
    expect(status(light)).toBe("todo");
  }
  setStatus(db, light, "done", "", "あなた");
  await talk(light, "案を尋ねて");
  expect(status(light)).toBe("done");
});

it("番号や直リンクで指された別のマップのノードは、中身を添えて伝える", async () => {
  const other = execute(db, { type: "createMap", title: "別の地図" });
  const far = execute(db, { type: "addNode", mapId: other.mapId, parentId: null, relation: "branch", title: "遠いノード", gist: "遠い要旨", kind: "topic" }).nodeId!;
  for (const text of [`#${far} を見て`, `http://127.0.0.1:5173/#node=${far} を見て`]) {
    const { last } = await talk(light, text);
    expect(last).toContain(`#${far} 遠いノード［マップ「別の地図」］\n遠い要旨`);
  }
  // いまの地図のノード、ない番号、番号ではない書き方には添えない
  expect((await talk(light, `#${light} と #99999 と a#${far} と #${far}px`)).last).not.toContain("<referred");
});

it("保留は確認待ちに数えない。話しただけでは外れず、作業が進めば戻る", async () => {
  const count = () => waitingNodes(db).filter((w) => w.nodeId === light).length;
  setStatus(db, light, "review", "", ME);
  expect(count()).toBe(1);
  setStatus(db, light, "held", "いい案が出ない", ME);
  expect(count()).toBe(0);
  expect(progressText(getGraph(db, mapId)!.map.progress!)).not.toMatch(/保留|確認待ち/);
  await talk(light, "やあ");
  expect(at(light).work).toMatchObject({ status: "held", reason: "いい案が出ない", by: ME });
  await talk(light, "部品は？"); // 「進められない」の印が付く返事
  expect(status(light)).toBe("held");
  await talk(light, "コマンドで書いて");
  expect(status(light)).toBe("review");
});

it("「あとで」は、確認待ちがなくなってから、長く置いた順に1つだけ勧める", async () => {
  const age = (id: number, hours: number) => db.prepare("UPDATE works SET at = datetime('now', ?) WHERE node_id = ?").run(`-${hours} hours`, id);
  setStatus(db, light, "later", "急がない", ME);
  expect(waitingNodes(db)).toEqual([]);
  expect(laterNode(db)).toBeNull(); // 置いたばかり
  const before = pulse(db);
  age(light, 13);
  expect(laterNode(db)).toEqual({ nodeId: light, mapId, title: "乾くと光る", reason: "急がない" });
  expect(pulse(db)).not.toBe(before);

  setStatus(db, rain, "review", "", ME);
  expect(laterNode(db)).toBeNull();
  setStatus(db, rain, "later", "", ME);
  expect(laterNode(db)).toBeNull(); // 後回しにした直後は、ほかのものも勧めない
  age(rain, 2);
  expect(laterNode(db)?.nodeId).toBe(light);

  setStatus(db, light, "later", "急がない", ME); // また今度
  age(rain, 20);
  expect(laterNode(db)).toBeNull();
  age(light, 13);
  expect(laterNode(db)?.nodeId).toBe(rain);

  await talk(light, "やあ");
  await talk(light, "部品は？");
  expect(at(light).work).toMatchObject({ status: "later", reason: "急がない" });
  await talk(light, "コマンドで書いて");
  expect(status(light)).toBe("review");
});

const add = (parentId: number, title: string, relation: "flow" | "branch" = "flow") =>
  execute(db, { type: "addNode", mapId, parentId, relation, title, gist: "", kind: "topic" }).nodeId!;
const merge = (id: number, into: number) => execute(db, { type: "mergeNodes", id, into });
const lines = () => getGraph(db, mapId)!.edges.map((e) => `${e.fromId}${e.kind === "merge" ? "⇒" : "→"}${e.toId}`).sort();

it("枝を分けて進め、合流させる。合流した作業は、全部の枝のあとになる", () => {
  const side = add(light, "音で知らせる", "branch");
  const joined = add(rain, "合わせて動かす");
  const count = getGraph(db, mapId)!.nodes.length;
  merge(side, joined);
  expect(getGraph(db, mapId)!.nodes).toHaveLength(count); // 新しい作業は増えない
  expect(lines()).toEqual([`${goal}→${light}`, `${light}→${rain}`, `${light}→${side}`, `${rain}→${joined}`, `${side}⇒${joined}`].sort());
  expect(status(joined)).toBe("todo");
  const text = requirementsText(getGraph(db, mapId)!);
  expect(text).toContain(`合わせて動かす**（#${rain} と #${side} のあと）`);
  expect(nodeContext(getGraph(db, mapId)!, joined)).toContain(`#${side} も合流`);
  // 前後につながったものや、会話マップでは合流できない
  expect(() => merge(side, joined)).toThrow("前後につながっている");
  expect(() => merge(joined, light)).toThrow("前後につながっている");
  expect(() => merge(side, side)).toThrow("別の作業");
  expect(() => merge(side, 3)).toThrow("見つかりません");
  expect(() => merge(3, 5)).toThrow("作業マップだけ");
  expect(() => execute(db, { type: "reparent", id: side, parentId: joined, relation: "flow" })).toThrow("配下へは");
  travel(db, "undo");
  expect(lines()).not.toContain(`${side}⇒${joined}`);
  travel(db, "redo");
  expect(lines()).toContain(`${side}⇒${joined}`);
});

it("チャットで合流の線も消せる。幹や作業は残り、グループの中の作業を言ってもグループの線が消える", async () => {
  const side = add(light, "音で知らせる", "branch");
  const joined = add(rain, "合わせて動かす");
  const before = lines();
  merge(side, joined);
  const count = getGraph(db, mapId)!.nodes.length;
  expect((await talk(light, `${joined}と${side}の線を消して`)).last).toContain("線を削除"); // 向きは問わない
  expect(lines()).toEqual(before);
  expect(getGraph(db, mapId)!.nodes).toHaveLength(count);
  travel(db, "undo");
  expect(lines()).toContain(`${side}⇒${joined}`);
  // 幹を消すと、残った合流が幹になる
  await talk(light, `${rain}と${joined}の線を消して`);
  expect(lines()).toContain(`${side}→${joined}`);
  travel(db, "undo");
  execute(db, { type: "setGroup", mapId, id: null, title: "試作", nodeIds: [side] });
  const tail = getGraph(db, mapId)!.nodes.find((x) => x.gate === "tail")!.id;
  expect(lines()).toContain(`${tail}⇒${joined}`);
  await talk(light, `${side}と${joined}の線を消して`);
  expect(lines()).not.toContain(`${tail}⇒${joined}`);
  expect(lines()).toContain(`${rain}→${joined}`);
  expect((await talk(light, `${side}と${joined}の線を消して`)).last).toContain("線でつながっていません");
});

it("どこにもつながっていない作業へ合流させると、その線が幹になる", () => {
  const alone = execute(db, { type: "addNode", mapId, parentId: null, relation: "flow", title: "独立した作業", gist: "", kind: "topic" }).nodeId!;
  merge(rain, alone);
  expect(lines()).toContain(`${rain}→${alone}`);
});

it("途中の作業や幹の線を消しても、合流は残った作業につながる", () => {
  const side = add(light, "音で知らせる", "branch");
  const more = add(side, "音を選ぶ");
  const joined = add(rain, "合わせて動かす");
  merge(more, joined);
  const last = add(joined, "仕上げ");
  execute(db, { type: "deleteNode", id: more });
  expect(lines()).toContain(`${side}⇒${joined}`);
  execute(db, { type: "deleteNode", id: joined });
  expect(lines()).toEqual(expect.arrayContaining([`${rain}→${last}`, `${side}⇒${last}`]));
  const trunk = getGraph(db, mapId)!.edges.find((e) => e.fromId === rain && e.toId === last)!;
  execute(db, { type: "deleteEdge", id: trunk.id });
  expect(lines()).toContain(`${side}→${last}`);
  expect(at(last).work).not.toBeNull();
});

it("ターミナルで続けてきた会話を、ノードにつないで続けられる", async () => {
  const { folder } = getGraph(db, mapId)!.project!;
  const session = "11111111-2222-4333-8444-555555555555";
  expect(() => adoptChat(db, light, session)).toThrow("その番号の会話がありません");
  const logs = dirname(recordOf(folder, session));
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, `${session}.jsonl`), "");
  expect(() => adoptChat(db, 3, session)).toThrow("作業マップのノードだけ");
  adoptChat(db, light, session);
  expect(() => adoptChat(db, light, session)).toThrow("もう会話が始まっています");
  expect((await talk(light, "やあ")).last).toBe("続きの「やあ」への返事です。");
  expect(db.prepare("SELECT session FROM agents WHERE node_id = ?").pluck().get(light)).toBe(session);
});

it("長くなって間が空いた会話は、やりとりと控えを引き継いで新しい会話で続ける", async () => {
  const session = () => db.prepare("SELECT session FROM agents WHERE node_id = ?").pluck().get(light) as string;
  const { live, last: reply } = await talk(light, "長く話して");
  expect(reply).toBe("長く話しました。<handover> の印も使えます。");
  expect(live.trim()).toBe(reply);
  const old = session();
  expect(chatState(db, light).handover).toMatchObject({ tokens: 180_002, keep: false });
  // 本人が選べば、次の1回は前のまま
  keepChat(db, light, true);
  expect(chatState(db, light).handover!.keep).toBe(true);
  expect((await talk(light, "やあ")).last).toBe("続きの「やあ」への返事です。");
  expect(session()).toBe(old);
  // 始まる前に落ちても、引き継ぎは失われない
  await expect(talk(light, "すぐ落ちて")).rejects.toThrow("だめでした");
  const next = (await talk(light, "どう？")).last;
  expect(session()).not.toBe(old);
  expect(next).toContain("はじめての「（このノードの話の続きです");
  for (const x of ["模型は木で作る。", `${old}.jsonl`, "<person>\n長く話して\n</person>\n<you>\n長く話しました。", "</earlier>\n\nどう？"]) expect(next).toContain(x);
  const { handed, messages, handover } = chatState(db, light);
  expect(handed).toEqual([messages.find((m) => m.text === "すぐ落ちて")!.id]);
  expect(handover).toBeNull();
  expect((await talk(light, "やあ")).last).toBe("続きの「やあ」への返事です。");
  // 地図を消して戻しても、区切りは残る
  execute(db, { type: "deleteMap", id: mapId });
  travel(db, "undo");
  expect(chatState(db, light).handed).toEqual(handed);
});

it("作業ごとにモデルを選べ、長い会話で変えると、間が空いていなくても引き継ぐ", async () => {
  expect(chatState(db, light).model).toBe("standard");
  expect((await talk(light, "どのモデル？")).last).toContain("claude-opus-5-6");
  pickModel(db, light, "sonnet");
  expect(chatState(db, light).model).toBe("sonnet");
  expect((await talk(light, "どのモデル？")).last).toContain("モデルは sonnet です");
  pickModel(db, light, "haiku");
  expect((await talk(light, "どのモデル？")).last).toContain("モデルは haiku です");
  pickModel(db, light, "sonnet");
  expect((await talk(rain, "どのモデル？")).last).toContain("claude-opus-5-6");
  expect(() => pickModel(db, 3, "sonnet")).toThrow("作業マップのノードだけ");
  // 記録は、いま返事をした Sonnet のものとして書き直す
  await talk(light, "長く話して");
  const { folder } = getGraph(db, mapId)!.project!;
  const file = recordOf(folder, db.prepare("SELECT session FROM agents WHERE node_id = ?").pluck().get(light) as string);
  const now = new Date().toISOString();
  writeFileSync(file, JSON.stringify({ type: "assistant", timestamp: now, message: { model: "claude-sonnet-5-6", usage: { input_tokens: 180_000 } } }));
  expect(Date.parse(chatState(db, light).handover!.at)).toBeGreaterThan(Date.now() + 200_000);
  pickModel(db, light, "standard");
  expect(chatState(db, light).handover!.at).toBe(now);
  // 作業を消して戻しても、選んだモデルは残る
  pickModel(db, light, "sonnet");
  execute(db, { type: "deleteMap", id: mapId });
  travel(db, "undo");
  expect(chatState(db, light).model).toBe("sonnet");
});

it("Claude Code に初めから渡す会話は、前後の作業の分だけ。ほかは読み方を伝える", () => {
  const add = (parentId: number, title: string) => execute(db, { type: "addNode", mapId, parentId, relation: "flow", title, gist: "", kind: "topic" }).nodeId!;
  const next = add(light, "次"), far = add(next, "その先");
  const g = getGraph(db, mapId)!;
  const ids = around(g, light).nodes.map((n) => n.id);
  expect(ids).toEqual(expect.arrayContaining([light, next]));
  expect(ids).not.toContain(far);
  const said = talks(around(g, light), light, [[1, next, "近い話"], [2, far, "遠い話"]].map(([id, nodeId, text]) => ({ id, nodeId, role: "user", text }) as never), NEAR_TALKS);
  const text = withNearTalks("文脈", said, "/a b/it's.db");
  expect(text).toContain("近い話");
  expect(text).not.toContain("遠い話");
  expect(text).toContain("sqlite3 -readonly '/a b/it'\\''s.db'");
});

it("短い会話と、途中で止まった会話は、間が空いても前の会話のまま続ける", async () => {
  await talk(light, "少しだけ長く話して");
  expect(chatState(db, light).handover).toBeNull();
  await talk(light, "長く話して");
  keepChat(db, light, true);
  const going = talk(light, "ゆっくり作って");
  await seen(light).toContain("模型.txt を書く");
  stopChat(light);
  await going;
  expect(chatState(db, light).handover).toBeNull();
  expect((await talk(light, "やあ")).last).toBe("続きの「やあ」への返事です。");
  expect(chatState(db, light).handover).not.toBeNull();
});

it("確認待ちの一覧は、待ち始めた時刻の順か、マップごとに並ぶ。許可待ちはいつも先", () => {
  const other = make({ nodeId: null, title: "鳥の餌台" }).mapId;
  const [, tray] = getGraph(db, other)!.nodes.map((x) => x.id);
  for (const [id, time] of [[rain, "03"], [light, "01"], [tray, "02"]] as const) {
    setStatus(db, id, "review", "", ME);
    db.prepare("UPDATE works SET at = ? WHERE node_id = ?").run(`2026-01-01 ${time}:00:00`, id);
  }
  const list = waitingNodes(db);
  const ids = (order: Parameters<typeof arrange>[1], l = list) => arrange(l, order).map((g) => g.items.map((w) => w.nodeId));
  expect(ids("old")).toEqual([[light, tray, rain]]);
  expect(ids("new")).toEqual([[rain, tray, light]]);
  expect(ids("map")).toEqual([[light, rain], [tray]]);
  expect(arrange(list, "map")[1].title).toBe("鳥の餌台");
  const asked = [{ ...list[1], asking: true }, list[0], list[2]];
  expect(ids("new", asked)).toEqual([[tray, rain, light]]);
  expect(ids("map", asked)).toEqual([[tray], [light, rain]]);
  // 優先のマップは、マップごとのときだけ上に来る
  const top = (order: Parameters<typeof arrange>[1], l = list) => arrange(l, order, new Set([other])).map((g) => g.items.map((w) => w.nodeId));
  expect(top("map")).toEqual([[tray], [light, rain]]);
  expect(top("old")).toEqual(ids("old"));
});

it("優先のマップは3つまで。最初に開くのは、そのうち確認待ちの多いもの", () => {
  const first = listMaps(db)[0].id;
  const add = (title: string) => execute(db, { type: "createMap", title }).mapId;
  const other = make({ nodeId: null, title: "鳥の餌台" }).mapId;
  setStatus(db, light, "review", "", ME);
  expect(firstMap(db)).toBe(first); // 優先がなければ、確認待ちがあっても先頭
  setPriority(db, other, true);
  expect(firstMap(db)).toBe(other);
  setPriority(db, mapId, true);
  expect(firstMap(db)).toBe(mapId);
  setStatus(db, light, "done", "", ME);
  expect(firstMap(db)).toBe(other); // 同じ数なら、先に選んだもの
  const last = add("三つ目");
  setPriority(db, last, true);
  setPriority(db, last, true);
  expect(listMaps(db).filter((m) => m.priority).map((m) => m.id)).toEqual([mapId, other, last].sort((a, b) => a - b));
  expect(() => setPriority(db, first, true)).toThrow("3つまで");
  // 消したマップは数えず、戻せば優先も戻る
  execute(db, { type: "deleteMap", id: last });
  expect(priorityMaps(db)).toEqual([other, mapId]);
  travel(db, "undo");
  expect(priorityMaps(db)).toEqual([other, mapId, last]);
  setPriority(db, other, false);
  expect(priorityMaps(db)).toEqual([mapId, last]);
  // 番号が使い回されても、別のマップは優先にならない
  execute(db, { type: "deleteMap", id: last });
  db.prepare("INSERT INTO maps (id, title, created_at) VALUES (?, '別物', '2030-01-01 00:00:00')").run(last);
  expect(priorityMaps(db)).toEqual([mapId]);
});
