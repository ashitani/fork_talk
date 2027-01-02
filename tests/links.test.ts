import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, expect, it } from "vitest";
import { chat, chatState } from "../server/ai.ts";
import { getGraph, openDb, type Db } from "../server/db.ts";
import { execute } from "../server/execute.ts";
import { travel } from "../server/history.ts";
import { createProject, requirementsText } from "../server/project.ts";
import { nodeContext } from "../server/prompts.ts";
import { exportMap } from "../server/transfer.ts";
import { ME, setStatus } from "../server/work.ts";
import { seed } from "./sample.ts";

let db: Db;
let mapId: number;
let goal: number;
let light: number;
let rain: number;
let n = 0;
const root = process.env.FORK_TALK_PROJECTS!;
const nodes = (map: number) => getGraph(db, map)!.nodes;
const link = (over: object = {}) => execute(db, { type: "addLink", mapId: 1, parentId: 3, relation: "branch", toMapId: mapId, title: "", gist: "", ...over } as Parameters<typeof execute>[1]).nodeId!;

beforeEach(() => {
  db = openDb(":memory:");
  seed(db);
  mapId = createProject(db, { nodeId: null, title: "植木鉢", gist: "", folder: { create: `link-${++n}` }, requirements: [{ title: "光る", gist: "" }, { title: "雨でも動く", gist: "" }] }).mapId;
  [goal, light, rain] = nodes(mapId).map((x) => x.id);
});
afterAll(() => { for (let i = 1; i <= n; i++) rmSync(join(root, `link-${i}`), { recursive: true, force: true }); });

it("会話マップから作業マップへのリンクは、先の進み具合を見せ、先からも戻れる", () => {
  const id = link();
  const at = () => nodes(1).find((x) => x.id === id)!;
  expect(at()).toMatchObject({ title: "植木鉢", work: null, link: { mapId, title: "植木鉢", nodeCount: 3 }, progress: { total: 2, review: 0 } });
  setStatus(db, light, "review", "", ME);
  expect(at().progress).toMatchObject({ review: 1 });
  expect(getGraph(db, mapId)!.linkedFrom).toEqual([{ nodeId: id, mapId: 1, mapTitle: getGraph(db, 1)!.map.title }]);
  expect(nodeContext(getGraph(db, 1)!, 3)).toContain("別のマップ「植木鉢」へのリンク（製作中 0/2・確認待ち1件）");
  travel(db, "undo");
  expect(at()).toBeUndefined();
  travel(db, "redo");
  expect(at().link!.mapId).toBe(mapId);
});

it("作業マップの中のリンクは、作業に数えず、グループには入れられる", () => {
  const id = link({ mapId, parentId: light, toMapId: 1, title: "元の話" });
  expect(getGraph(db, mapId)!.map.progress).toMatchObject({ total: 2 });
  expect(nodes(mapId).find((x) => x.id === id)).toMatchObject({ title: "元の話", work: null, progress: null });
  expect(requirementsText(getGraph(db, mapId)!)).toContain(`**#${id} 元の話**［別のマップへのリンク。ここでの作業ではない］（#${light} のあと）`);
  execute(db, { type: "setGroup", mapId, id: null, title: "試作", nodeIds: [id, light] });
  expect(nodes(mapId).find((x) => x.id === id)!.groupId).not.toBeNull();
  // 上に何もないリンクが、完成の姿に間違われない
  const alone = link({ mapId, parentId: null, toMapId: 1 });
  execute(db, { type: "addNode", mapId, parentId: alone, relation: "flow", title: "続き", gist: "", kind: "topic" });
  expect(nodes(mapId).find((x) => x.id === alone)!.work).toBeNull();
  expect(requirementsText(getGraph(db, mapId)!)).toMatch(/# 植木鉢/);
  expect(getGraph(db, mapId)!.map.progress!.total).toBe(3);
  expect(nodes(mapId).find((x) => x.id === goal)!.work).toBeNull();
});

it("先のマップを消すとリンク切れになり、元に戻すとつながる。自分へのリンクは作れない", () => {
  const id = link();
  const at = () => nodes(1).find((x) => x.id === id)!;
  execute(db, { type: "deleteMap", id: mapId });
  expect(at()).toMatchObject({ title: "植木鉢", link: { mapId: null }, progress: null });
  travel(db, "undo");
  expect(at().link!.mapId).toBe(mapId);
  expect(() => link({ toMapId: 1 })).toThrow("別のマップを選んで");
});

it("複製はリンクを引き継ぎ、書き出したファイルには入れない", () => {
  link();
  const copy = execute(db, { type: "copyMap", id: 1 }).mapId;
  expect(nodes(copy).filter((x) => x.link).map((x) => x.link!.mapId)).toEqual([mapId]);
  expect(JSON.stringify(exportMap(db, 1))).not.toContain("nodeCount");
});

it("リンクでは話せない。チャットで頼んでも足せる", async () => {
  const id = link();
  await expect(chat(db, id, "やあ", () => {})).rejects.toThrow("リンクの先のマップで");
  const other = getGraph(db, 1)!.map.title;
  await chat(db, rain, `「${other}」へのリンクを作業に足して`, () => {});
  expect(nodes(mapId).find((x) => x.link)).toMatchObject({ title: other, origin: "ai", link: { mapId: 1 } });
  await chat(db, rain, "「ないマップ」へのリンクを作業に足して", () => {});
  expect(chatState(db, rain).messages.at(-1)!.text).toContain("リンクの先のマップ「ないマップ」が見つかりません");
});
