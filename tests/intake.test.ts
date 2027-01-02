import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { chat } from "../server/ai.ts";
import { getGraph, openDb, type Db } from "../server/db.ts";
import { execute } from "../server/execute.ts";
import { travel } from "../server/history.ts";
import { decide, take, tend } from "../server/intake.ts";
import { createProject } from "../server/project.ts";
import { outline } from "../server/prompts.ts";
import { limitNow, noteLimit, reservations } from "../server/resume.ts";
import { pulse, setStatus, ME } from "../server/work.ts";
import { BARE, labelsOf, sift } from "../src/ui/WorkList.tsx";

let db: Db;
let mapId: number;
let goal: number;
let light: number;
let rain: number;
let n = 0;
const graph = () => getGraph(db, mapId)!;
const at = (id: number) => graph().nodes.find((x) => x.id === id)!;
const until = (check: () => void) => vi.waitFor(check, { timeout: 15_000, interval: 50 });
const says = (id: number) => db.prepare("SELECT text FROM messages WHERE node_id = ? AND role = 'user' ORDER BY id").pluck().all(id);
const ask = (text: string, over: object = {}) => take(db, { mapId, title: "", text, parentId: null, relation: "branch", inGroup: true, startAt: null, ...over });
const ripe = () => void db.prepare("UPDATE intakes SET ready_at = '2000-01-01T00:00:00.000Z' WHERE ready_at IS NOT NULL").run();

beforeEach(() => {
  db = openDb(":memory:");
  mapId = createProject(db, { nodeId: null, title: "鉢", gist: "", folder: { create: `intake-${++n}` }, requirements: [{ title: "光る", gist: "" }, { title: "動く", gist: "" }] }).mapId;
  [goal, light, rain] = graph().nodes.map((x) => x.id);
});
afterAll(() => { for (let i = 1; i <= n; i++) rmSync(join(process.env.FORK_TALK_PROJECTS!, `intake-${i}`), { recursive: true, force: true }); });

it("近い作業があれば、少し待ってからその会話に続け、作業は増えない", async () => {
  const before = pulse(db);
  ask("「光る」が暗い");
  expect(graph().intakes).toMatchObject([{ text: "「光る」が暗い", nodeId: null }]);
  expect(pulse(db)).not.toBe(before);
  await until(() => expect(graph().intakes).toMatchObject([{ nodeId: light, reason: "同じ部品の直しです" }]));
  tend(db); // まだ待っている
  expect(says(light)).toEqual([]);
  ripe();
  tend(db);
  expect(graph().intakes).toEqual([]);
  expect(says(light)).toEqual(["「光る」が暗い"]);
  expect(graph().nodes).toHaveLength(3);
  await until(() => expect(db.prepare("SELECT count(*) FROM messages WHERE node_id = ? AND role = 'assistant'").pluck().get(light)).toBe(1));
});

it("近い作業がなければ新しい作業にし、タグを付け、グループの中に置いて始める", async () => {
  execute(db, { type: "setGroup", mapId, id: null, title: "試作", nodeIds: [light] });
  ask("土の色を選びたい");
  await until(() => expect(graph().nodes.some((x) => x.title.startsWith("短く："))).toBe(true));
  const made = graph().nodes.find((x) => x.title.startsWith("短く："))!;
  expect(made).toMatchObject({ gist: "土の色を選びたい", tags: ["見た目", "余り"] });
  expect(labelsOf(graph(), made)).toEqual(["試作", "見た目", "余り"]);
  expect(graph().intakes).toEqual([]);
  await until(() => expect(says(made.id)[0]).toContain("土の色を選びたい"));
  travel(db, "undo");
  expect(graph().nodes.some((x) => x.id === made.id)).toBe(false);
  travel(db, "redo");
  expect(at(made.id).tags).toEqual(["見た目", "余り"]);
});

it("続け先を、新しい作業に変えたり取り消したりできる。場所と時刻を決めて足した分は、それに従う", async () => {
  const startAt = new Date(Date.now() + 3600_000).toISOString();
  ask("「光る」を2色に", { title: "2色にする", parentId: rain, relation: "flow", startAt });
  await until(() => expect(graph().intakes[0].nodeId).toBe(light));
  const { nodeId } = decide(db, graph().intakes[0].id, "new");
  expect(at(nodeId!)).toMatchObject({ title: "2色にする", gist: "「光る」を2色に" });
  expect(graph().edges).toContainEqual(expect.objectContaining({ fromId: rain, toId: nodeId }));
  expect(reservations(db)).toMatchObject([{ nodeId, at: startAt }]);
  ask("「光る」を消す");
  const { id } = graph().intakes[0];
  decide(db, id, "drop");
  await new Promise((r) => setTimeout(r, 1500)); // 探し終わっても、何も始まらない
  expect(graph().intakes).toEqual([]);
  expect(says(light)).toEqual([]);
  expect(() => decide(db, id, "new")).toThrow("もう始まっています");
});

it("動いている作業には、終わってから1つずつ続ける", async () => {
  ask("「光る」を明るく");
  ask("「光る」を丸く");
  await until(() => expect(graph().intakes.every((i) => i.nodeId === light)).toBe(true));
  ripe();
  const talking = chat(db, light, "調べて", () => {});
  tend(db);
  expect(says(light)).toEqual(["調べて"]);
  await talking;
  tend(db);
  expect(says(light)).toEqual(["調べて", "「光る」を明るく"]);
  await until(() => { tend(db); expect(graph().intakes).toEqual([]); });
  expect(says(light)).toEqual(["調べて", "「光る」を明るく", "「光る」を丸く"]);
});

it("探せなければ理由を残して待ち、上限の間は枠が戻ってから探す", async () => {
  ask("探せないもの");
  await until(() => expect(graph().intakes[0].error).toContain("失敗"));
  decide(db, graph().intakes[0].id, "drop");
  noteLimit(db, new Date(Date.now() + 3600_000).toISOString());
  ask("「動く」を速く");
  tend(db);
  await new Promise((r) => setTimeout(r, 300));
  expect(graph().intakes).toMatchObject([{ nodeId: null, error: "" }]);
  db.prepare("DELETE FROM settings WHERE key = 'limit'").run();
  expect(limitNow(db)).toBeNull();
  tend(db);
  await until(() => expect(graph().intakes[0].nodeId).toBe(rain));
  // 続ける先が消えたら、探し直す
  execute(db, { type: "deleteNode", id: rain });
  expect(graph().intakes[0].nodeId).toBeNull();
  expect(() => take(db, { mapId: 999, title: "", text: "x", parentId: null, relation: "flow", inGroup: true, startAt: null })).toThrow("作業マップだけ");
});

it("タグは作業に付き、元に戻せて、チャットでも付けられ、AIにも伝わる", async () => {
  execute(db, { type: "setTags", id: light, tags: ["光", "部品"] });
  execute(db, { type: "setTags", id: light, tags: ["部品"] });
  expect(at(light).tags).toEqual(["部品"]);
  travel(db, "undo");
  expect(at(light).tags.sort()).toEqual(["光", "部品"].sort());
  expect(outline(graph())).toContain("・タグ「部品」");
  expect(() => execute(db, { type: "setTags", id: goal, tags: ["x"] })).toThrow("作業に付けます");
  await chat(db, rain, "タグを付けて作業に足して", () => {});
  expect(at(rain).tags).toEqual(["光"]);
});

it("一覧は、することのある順に並び、状態・言葉・タグで絞れる", () => {
  setStatus(db, light, "done", "", ME);
  setStatus(db, rain, "review", "", ME);
  const more = execute(db, { type: "addNode", mapId, parentId: goal, relation: "branch", title: "名前", gist: "短い名前", kind: "topic", tags: ["文字"] }).nodeId!;
  execute(db, { type: "setTags", id: rain, tags: ["文字", "部品"] });
  const ids = (...a: [Parameters<typeof sift>[1], string, string[]]) => sift(graph(), ...a).list.map((x) => x.id);
  expect(ids("open", "", [])).toEqual([rain, more]);
  expect(ids("all", "", [])).toEqual([rain, more, light]);
  expect(ids("done", "", [])).toEqual([light]);
  expect(ids("all", "短い", [])).toEqual([more]);
  expect(ids("all", "", ["文字", "部品"])).toEqual([rain]);
  expect(ids("all", "", [BARE])).toEqual([light]);
});

it("Sonnet を選んで頼むと、続ける先も新しい作業も Sonnet になる。標準なら、選んであるものを変えない", async () => {
  const model = (id: number) => db.prepare("SELECT model FROM work_models WHERE node_id = ?").pluck().get(id);
  ask("「動く」を速く", { model: "sonnet" });
  await until(() => expect(graph().intakes[0].nodeId).toBe(rain));
  ripe();
  tend(db);
  expect(model(rain)).toBe("sonnet");
  const id = Number(db.prepare("SELECT max(id) FROM nodes").pluck().get());
  ask("「動く」を静かに");
  await until(() => expect(graph().intakes[0]?.nodeId).toBe(rain));
  decide(db, graph().intakes[0].id, "new");
  expect(model(rain)).toBe("sonnet");
  expect(model(graph().nodes.find((n) => n.id > id)!.id)).toBe("standard");
});

it("一覧から時刻を予約して頼むと、その時刻まで始まらず、一覧にも時刻が出る", async () => {
  const startAt = new Date(Date.now() + 3600_000).toISOString();
  ask("「光る」が暗い", { startAt });
  expect(graph().intakes[0]).toMatchObject({ startAt, nodeId: null });
  await until(() => expect(graph().intakes[0].nodeId).toBe(light));
  ripe();
  tend(db);
  expect(graph().intakes).toEqual([]);
  expect(reservations(db)).toMatchObject([{ nodeId: light, at: startAt }]);
  expect(says(light)).toEqual(["「光る」が暗い"]);
});

it("一覧の予約で頼むと、夜の0時を覚えたまま予約になる", async () => {
  const at = new Date(Date.now() + 3600_000).toISOString();
  const night = new Date(Date.now() + 7200_000).toISOString();
  ask("「光る」が暗い", { startAt: at, night });
  await until(() => expect(graph().intakes[0]?.nodeId).toBe(light));
  ripe();
  tend(db);
  expect(reservations(db)).toMatchObject([{ nodeId: light, at }]);
  expect(db.prepare("SELECT night FROM resumes WHERE node_id = ?").pluck().get(light)).toBe(night);
});
