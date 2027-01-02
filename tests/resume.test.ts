import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { needsAwake } from "../server/awake.ts";
import { addAndStart, chat, chatState, moveReservation, reserveChat, startDue } from "../server/ai.ts";
import { getGraph, openDb, type Db } from "../server/db.ts";
import { travel } from "../server/history.ts";
import { createProject } from "../server/project.ts";
import { limitNow, limitUntil, noteLimit, readHours, reservations, reserve, retime, writeHours } from "../server/resume.ts";
import { clock, dateInput, nextTime, shiftOf, type Hours } from "../src/hours.ts";

let db: Db;
let mapId: number;
let goal: number;
let light: number;
let rain: number;
let n = 0;
const at = (id: number) => getGraph(db, mapId)!.nodes.find((x) => x.id === id)!;
const until = (check: () => void) => vi.waitFor(check, { timeout: 15_000, interval: 50 });
const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
const due = () => void db.prepare("UPDATE resumes SET at = ?").run(inHours(-1));
const add = (title: string, startAt: string | null = null) => addAndStart(db, { type: "addNode", mapId, parentId: goal, relation: "branch", title, gist: "", kind: "topic" }, startAt).nodeId!;

beforeEach(() => {
  db = openDb(":memory:");
  mapId = createProject(db, { nodeId: null, title: "鉢", gist: "", folder: { create: `resume-${++n}` }, requirements: [{ title: "光る", gist: "" }, { title: "動く", gist: "" }] }).mapId;
  [goal, light, rain] = getGraph(db, mapId)!.nodes.map((x) => x.id);
});
// 置き場はほかのテストと共用なので、作った分だけを消す
afterAll(() => { for (let i = 1; i <= n; i++) rmSync(join(process.env.FORK_TALK_PROJECTS!, `resume-${i}`), { recursive: true, force: true }); });

it("上限で止まった作業は予約され、枠が戻ると続きから進む", async () => {
  await chat(db, light, "上限まで作って", () => {});
  expect(at(light).work).toMatchObject({ status: "stopped", reason: "利用枠の上限で止まりました" });
  const { resumeAt, limit } = chatState(db, light);
  expect(resumeAt).toBe(limit);
  expect(Date.parse(resumeAt!) - Date.now()).toBeGreaterThan(59 * 60_000);

  // 上限の間に頼んだことは、始めずに預かる
  await chat(db, rain, "やあ", () => {});
  const more = add("足した作業");
  expect(chatState(db, rain)).toMatchObject({ messages: [{ role: "user", text: "やあ" }], partial: null });
  expect(reservations(db).map((r) => r.nodeId)).toEqual([light, rain, more]);
  startDue(db);
  expect(chatState(db, light).partial).toBeNull();

  // 一度に始めるのは2つまで
  db.prepare("DELETE FROM settings").run();
  due();
  startDue(db);
  expect(reservations(db).map((r) => r.nodeId)).toEqual([more]);
  await until(() => expect(at(light).work!.status).toBe("review"));
  const told = readFileSync(join(getGraph(db, mapId)!.project!.folder, "模型.txt"), "utf8").split("\n----\n")[0];
  expect(told).toContain("その続きから進めてください");
  expect(told).toContain("上限まで作って");
  await until(() => expect(chatState(db, rain).messages).toHaveLength(2));
  startDue(db);
  await until(() => expect(chatState(db, more).messages).toHaveLength(2));
  expect(reservations(db)).toEqual([]);
});

it("急ぐときは上限の間でも試せて、通ればふだんどおりに戻る", async () => {
  noteLimit(db, inHours(1));
  await chat(db, light, "やあ", () => {});
  await new Promise((r) => setTimeout(r, 5));
  await chat(db, light, null, () => {});
  expect(chatState(db, light)).toMatchObject({ resumeAt: null, limit: null });
  expect(chatState(db, light).messages).toHaveLength(2);
  expect(limitNow(db)).toBeNull();
});

it("時刻を決めて足した作業は、その時刻まで待つ。上限なら、戻るまで延びる", () => {
  const id = add("夜に", inHours(2));
  expect(chatState(db, id).messages).toHaveLength(1);
  expect(Date.parse(at(id).resumeAt!)).toBeGreaterThan(Date.now() + 7000_000);
  noteLimit(db, inHours(3));
  expect(at(id).resumeAt).toBe(limitNow(db));
  // 足したのを取り消すと予約も消え、やり直すと戻る
  travel(db, "undo");
  expect(reservations(db)).toEqual([]);
  travel(db, "redo");
  expect(reservations(db).map((r) => r.nodeId)).toEqual([id]);
});

it("答える発言のない予約は、片づけるだけ", () => {
  reserve(db, light, inHours(-1));
  startDue(db);
  expect(reservations(db)).toEqual([]);
  expect(chatState(db, light).messages).toEqual([]);
});

it("上限のエラーと、戻る時刻を見分ける", () => {
  const now = new Date(2027, 0, 1, 13, 0);
  const text = "You've hit your 5-hour limit · resets 4:20pm (Asia/Tokyo)";
  const time = (h: number, m: number) => new Date(2027, 0, 1, h, m).toISOString();
  expect(limitUntil(text, null, now)).toBe(time(16, 21));
  expect(limitUntil(text, { status: "rejected", resetsAt: new Date(2027, 0, 1, 15, 0).getTime() / 1000 }, now)).toBe(time(15, 1));
  expect(limitUntil("You've hit your weekly limit", null, now)).toBe(time(14, 1));
  expect(limitUntil("だめでした", null, now)).toBeNull();
  // 追加の利用で続けているときのエラーは、上限のせいではない
  expect(limitUntil("だめでした", { status: "rejected", resetsAt: 1, isUsingOverage: true }, now)).toBeNull();
});

it("勤務中か、終業まで何分か、次の始業はいつか", () => {
  const h: Hours = { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" };
  const fri = (hh: number, mm = 0) => new Date(2027, 0, 1, hh, mm); // 金曜
  expect(shiftOf(h, fri(17, 40))).toMatchObject({ on: true, left: 20 });
  expect(shiftOf(h, fri(18))).toEqual({ on: false, next: new Date(2027, 0, 4, 9, 0) });
  expect(shiftOf(h, fri(8))).toEqual({ on: false, next: fri(9) });
  // 日をまたぐ勤務は、始まった日の曜日で数える
  const night: Hours = { days: [5], start: "22:00", end: "02:00" };
  expect(shiftOf(night, new Date(2027, 0, 2, 1, 30))).toMatchObject({ on: true, left: 30 });
  expect(shiftOf(night, fri(1))).toEqual({ on: false, next: fri(22) });
  expect(nextTime("08:00", fri(9))).toEqual(new Date(2027, 0, 2, 8, 0));
  expect(clock(fri(16, 20), fri(9))).toBe("16:20");
  writeHours(db, h);
  expect(readHours(db)).toEqual(h);
  writeHours(db, null);
  expect(readHours(db)).toBeNull();
});

it("予約した発言は、時刻が来るまで預かり、来たら答える", async () => {
  reserveChat(db, light, "やあ", inHours(1));
  startDue(db);
  expect(chatState(db, light)).toMatchObject({ partial: null, messages: [{ role: "user", text: "やあ" }] });
  due();
  startDue(db);
  await until(() => expect(chatState(db, light).messages).toHaveLength(2));
  expect(chatState(db, light).resumeAt).toBeNull();
  expect(() => reserveChat(db, 999, "やあ", inHours(1))).toThrow("見つかりません");
});

it("予約の日時を変えられる。過ぎた日時や、もうない予約は断る", () => {
  expect(() => moveReservation(db, light, inHours(1))).toThrow("予約はもうありません");
  reserveChat(db, light, "やあ", inHours(1), inHours(0));
  expect(chatState(db, light).nightly).toBe(true);
  const later = inHours(9);
  moveReservation(db, light, later);
  expect(chatState(db, light)).toMatchObject({ resumeAt: later, nightly: false });
  expect(chatState(db, light).messages).toHaveLength(1);
  expect(() => moveReservation(db, light, inHours(-1))).toThrow("過ぎた日時");
  expect(chatState(db, light).resumeAt).toBe(later);
  // 上限の間は、戻るまで延びる
  noteLimit(db, inHours(3));
  moveReservation(db, light, inHours(2));
  expect(chatState(db, light).resumeAt).toBe(limitNow(db));
  expect(new Date(dateInput(new Date(2027, 0, 2, 3, 4)))).toEqual(new Date(2027, 0, 2, 3, 4));
});

it("夜にまかせた予約だけ、枠の読みに合わせて動く。待っていた枠が戻ったら、もう動かさない", () => {
  const night = inHours(6);
  reserveChat(db, light, "やあ", inHours(8), night);
  const fixed = inHours(8);
  reserveChat(db, rain, "やあ", fixed);
  const moved = inHours(7);
  retime(db, (n) => { expect(n).toBe(night); return moved; });
  expect([at(light).resumeAt, at(rain).resumeAt]).toEqual([moved, fixed]);
  // 始める5分前からは、枠がもう戻っている
  retime(db, () => inHours(12), Date.parse(moved) - 4 * 60_000);
  expect(at(light).resumeAt).toBe(moved);
  noteLimit(db, inHours(9));
  retime(db, () => moved);
  expect(at(light).resumeAt).toBe(limitNow(db));
  expect(chatState(db, light).nightly).toBe(true);
});

it("動いている作業か、近い予約がある間だけ、スリープを抑える", () => {
  expect(needsAwake(0, [])).toBe(false);
  expect(needsAwake(1, [])).toBe(true);
  expect(needsAwake(0, [inHours(8)])).toBe(true);
  expect(needsAwake(0, [inHours(-1)])).toBe(true);
  expect(needsAwake(0, [inHours(48)])).toBe(false);
});
