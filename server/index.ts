import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { dirname, join } from "node:path";
import { Hono, type Context } from "hono";
import { stream } from "hono/streaming";
import { z } from "zod";
import { Command, type Snapshot } from "../src/commands.ts";
import { Hours } from "../src/hours.ts";
import { addAndStart, adoptChat, branch, chat, chatState, decideRules, findGaps, draftProject, keepChat, moveReservation, pickModel, refreshGist, reserveChat, resumeChats, startDue, stopChat, summarize } from "./ai.ts";
import { keepAwake } from "./awake.ts";
import { startBoard } from "./board.ts";
import { checkPlace, createProject, NewProject, projectsRoot, reveal, showArtifact, syncFolders, tilde } from "./project.ts";
import { ensureMap, getGraph, listMaps, openDb } from "./db.ts";
import { announce, guard, LAN } from "./access.ts";
import { exportMap, importMap } from "./transfer.ts";
import { execute, locate, UserError } from "./execute.ts";
import { addGates } from "./groups.ts";
import { decide, NewIntake, take, tend } from "./intake.ts";
import { restore } from "./gist.ts";
import { historyLabels, travel } from "./history.ts";
import { firstMap, setPriority } from "./priority.ts";
import { readRules, writeRules } from "./rules.ts";
import { answer, poll } from "./permit.ts";
import { limitNow, readHours, reservations, unreserve, writeHours } from "./resume.ts";
import { ModelId, modelList } from "./models.ts";
import { startUsage, tonight, usage } from "./usage.ts";
import { toJapanese } from "./romaji.ts";
import { dropArtifact, laterNode, ME, pulse, putArtifact, runningNodes, setStatus, waitingNodes } from "./work.ts";

const dbFile = process.env.FORK_TALK_DB ?? "data/fork-talk.db";
const db = openDb(dbFile);
ensureMap(db);
addGates(db);
resumeChats(db);
setInterval(() => startDue(db), 5000).unref();
setInterval(() => tend(db), 1000).unref();
if (dbFile !== ":memory:") setInterval(() => keepAwake(db), 10_000).unref();
startUsage(db, dbFile !== ":memory:");
void modelList(); // 先に読んでおき、選択欄を待たせない
if (dbFile !== ":memory:") startBoard(db, join(dirname(dbFile), "board.json"));

/** マップの指定がないか、もう無ければ、最初に見せるマップを返す */
const snapshot = (mapId: number | null, nodeId: number | null = null): Snapshot => {
  const maps = listMaps(db);
  const graph = (mapId !== null && getGraph(db, mapId)) || getGraph(db, firstMap(db))!;
  return { maps, graph, ...historyLabels(db), nodeId, waiting: waitingNodes(db), later: laterNode(db), running: runningNodes(db), resumes: reservations(db), limit: limitNow(db), hours: readHours(db), projectsRoot: tilde(projectsRoot(db)), pulse: pulse(db) };
};

const app = new Hono();
app.use("*", guard);
app.onError((err, c) => {
  if (err instanceof UserError) return c.json({ error: err.message }, 400);
  console.error(err);
  return c.json({ error: "サーバーでエラーが起きました" }, 500);
});

// 地図が変わったら、作業フォルダの作業も合わせる
app.use("/api/*", async (c, next) => {
  await next();
  if (c.req.method === "POST") syncFolders(db);
});

app.get("/api/state", (c) => {
  // ノードの直リンク。別のマップへ移したあとでも開けるよう、マップはノードから探す
  const nodeId = Number(c.req.query("node")) || null;
  return c.json(nodeId ? snapshot(locate(db, nodeId).graph.map.id, nodeId) : snapshot(Number(c.req.query("map")) || null));
});
app.post("/api/commands", async (c) => {
  const parsed = Command.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: parsed.error.issues[0].message }, 400);
  const result = execute(db, parsed.data);
  return c.json(snapshot(result.mapId, result.nodeId));
});
app.post("/api/undo", (c) => c.json(snapshot(travel(db, "undo"))));
app.post("/api/redo", (c) => c.json(snapshot(travel(db, "redo"))));

const body = async <T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> => {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new UserError(parsed.error.issues[0].message);
  return parsed.data;
};
const Id = z.number().int().positive();

app.get("/api/chat", (c) => c.json(chatState(db, Number(c.req.query("node")))));
app.post("/api/chat/stop", async (c) => {
  stopChat((await body(c, z.object({ nodeId: Id }))).nodeId);
  return c.json({});
});
// 1 行 1 JSON で流す。{delta} が続き、最後に {done} か {error}
app.post("/api/chat", async (c) => {
  const { nodeId, text: typed } = await body(c, z.object({ nodeId: Id, text: z.string().trim().min(1, "メッセージを入れてください").max(20000).nullable() }));
  return stream(c, async (out) => {
    const send = (o: object) => { if (!out.closed) void out.write(`${JSON.stringify(o)}\n`).catch(() => {}); };
    try {
      // ローマ字で打たれていたら日本語にしてから、会話を続ける
      const text = typed === null ? null : await toJapanese(typed);
      await chat(db, nodeId, text, (delta) => send({ delta }));
      syncFolders(db); // 会話の中で地図を変えた分
      send({ done: true });
    } catch (e) {
      if (!(e instanceof UserError)) console.error(e);
      send({ error: e instanceof UserError ? e.message : "サーバーでエラーが起きました" });
    }
  });
});
app.post("/api/chat/keep", async (c) => {
  const { nodeId, keep } = await body(c, z.object({ nodeId: Id, keep: z.boolean() }));
  keepChat(db, nodeId, keep);
  return c.json(chatState(db, nodeId));
});
app.post("/api/chat/model", async (c) => {
  const { nodeId, model } = await body(c, z.object({ nodeId: Id, model: ModelId }));
  pickModel(db, nodeId, model);
  return c.json(chatState(db, nodeId));
});
// 夜、枠が戻ってから答えてもらう
app.post("/api/chat/reserve", async (c) => {
  const { nodeId, text } = await body(c, z.object({ nodeId: Id, text: z.string().trim().min(1, "メッセージを入れてください").max(20000) }));
  const { at, night } = await tonight(db);
  reserveChat(db, nodeId, await toJapanese(text), at, night);
  return c.json(chatState(db, nodeId));
});
app.post("/api/gist", async (c) => {
  const { nodeId, title } = await body(c, z.object({ nodeId: Id, title: z.boolean() }));
  return c.json(snapshot((await summarize(db, nodeId, title)).mapId));
});
// 話していたノードを離れたとき。裏の仕事なので、失敗しても画面には出さない
app.post("/api/gist/refresh", async (c) => {
  const { nodeId } = await body(c, z.object({ nodeId: Id }));
  return c.json({ changed: await refreshGist(db, nodeId).catch((e: Error) => { console.error(`要旨の自動更新: ${e.message}`); return false; }) });
});
app.post("/api/gist/restore", async (c) => {
  const { nodeId } = await body(c, z.object({ nodeId: Id }));
  const { graph } = locate(db, nodeId);
  if (!restore(db, nodeId)) throw new UserError("戻せる要旨がありません");
  return c.json(snapshot(graph.map.id));
});
app.post("/api/branch", async (c) => {
  const req = await body(c, z.object({ nodeId: Id, instruction: z.string().trim().max(2000) }));
  const r = await branch(db, req.nodeId, req.instruction);
  return c.json(snapshot(r.mapId, r.nodeId));
});
app.post("/api/gaps", async (c) => {
  const { mapId } = await body(c, z.object({ mapId: Id }));
  await findGaps(db, mapId);
  return c.json(snapshot(mapId));
});
// 作業マップ。状態と成果物は、作業の進みにつれて外からも変わるので「元に戻す」には混ぜない
app.get("/api/pulse", (c) => c.json({ at: pulse(db) }));
app.post("/api/project/draft", async (c) => {
  const { nodeId, wish } = await body(c, z.object({ nodeId: Id.nullable(), wish: z.string().trim().max(20000) }));
  return c.json(await draftProject(db, nodeId, wish));
});
app.post("/api/project", async (c) => {
  const r = createProject(db, await body(c, NewProject));
  return c.json(snapshot(r.mapId, r.nodeId));
});
app.post("/api/project/show", async (c) => {
  const { project } = locate(db, (await body(c, z.object({ nodeId: Id }))).nodeId).graph;
  if (!project) throw new UserError("作業マップではありません");
  reveal(project.folder);
  return c.json({});
});
app.post("/api/work/add", async (c) => {
  const { command, startAt, model } = await body(c, z.object({ command: Command, startAt: z.iso.datetime().nullable(), model: ModelId.default("standard") }));
  if (command.type !== "addNode") throw new UserError("足す作業がありません");
  const r = addAndStart(db, command, startAt, model);
  return c.json(snapshot(r.mapId, r.nodeId));
});
// 近い作業を探し、あればその会話へ、なければ新しい作業として始める
app.post("/api/intake", async (c) => {
  const i = await body(c, NewIntake);
  // 予約にしたときは、チャットの「予約」と同じく、0時を過ぎて最初に枠が戻った5分後にする
  const t = i.nightly ? await tonight(db) : null;
  return c.json(snapshot(take(db, { ...i, startAt: t?.at ?? i.startAt, night: t?.night ?? null, text: await toJapanese(i.text) })));
});
app.post("/api/intake/decide", async (c) => {
  const { id, to } = await body(c, z.object({ id: Id, to: z.enum(["new", "again", "drop"]) }));
  const r = decide(db, id, to);
  return c.json(snapshot(r.mapId, r.nodeId));
});
app.post("/api/work/status", async (c) => {
  const { nodeId, status, reason } = await body(c, z.object({ nodeId: Id, status: z.enum(["todo", "doing", "review", "stopped", "held", "later", "done"]), reason: z.string().trim().max(200) }));
  const { graph, node } = locate(db, nodeId);
  if (!node.work) throw new UserError("このノードは状態を持ちません");
  setStatus(db, nodeId, status, reason, ME);
  // 終えたり脇に置いたりした作業を、あとで勝手に始めない
  if (["done", "held", "later"].includes(status)) unreserve(db, nodeId);
  return c.json(snapshot(graph.map.id));
});
app.post("/api/work/artifact", async (c) => {
  const { nodeId, place, note } = await body(c, z.object({ nodeId: Id, place: z.string().trim().min(1, "場所を入れてください").max(2000), note: z.string().trim().max(200) }));
  const { graph } = locate(db, nodeId);
  if (!graph.project) throw new UserError("成果物は、作業マップのノードに付けます");
  putArtifact(db, nodeId, checkPlace(place, graph.project.folder), note, ME);
  return c.json(snapshot(graph.map.id));
});
app.post("/api/work/adopt", async (c) => {
  const { nodeId, session } = await body(c, z.object({ nodeId: Id, session: z.uuid() }));
  adoptChat(db, nodeId, session);
  return c.json(snapshot(locate(db, nodeId).graph.map.id, nodeId));
});
// 予約の日時を変える。at が null なら、夜にまかせる
app.post("/api/work/reserve", async (c) => {
  const { nodeId, at } = await body(c, z.object({ nodeId: Id, at: z.iso.datetime().nullable() }));
  if (at) moveReservation(db, nodeId, at);
  else {
    const t = await tonight(db);
    moveReservation(db, nodeId, t.at, t.night);
  }
  return c.json(chatState(db, nodeId));
});
app.post("/api/work/unreserve", async (c) => {
  const { nodeId } = await body(c, z.object({ nodeId: Id }));
  unreserve(db, nodeId);
  return c.json(chatState(db, nodeId));
});
app.post("/api/hours", async (c) => {
  writeHours(db, (await body(c, z.object({ hours: Hours.nullable() }))).hours);
  return c.json({});
});
app.post("/api/maps/priority", async (c) => {
  const { mapId, on } = await body(c, z.object({ mapId: Id, on: z.boolean() }));
  setPriority(db, mapId, on);
  return c.json({});
});
// 許可の問い合わせ。/permit は permit-tool.mjs が、/api/permit は画面が使う
app.post("/permit", async (c) => c.json({ allow: poll(db, await body(c, z.object({ key: z.string().max(200), session: z.string().max(100), tool: z.string(), input: z.record(z.string(), z.unknown()) }))) }));
app.post("/api/permit", async (c) => {
  const { key, allow } = await body(c, z.object({ key: z.string(), allow: z.boolean() }));
  if (!answer(key, allow)) throw new UserError("この問い合わせは、もう終わっています");
  return c.json({});
});
const artifact = async (c: Context) => (await body(c, z.object({ id: Id }))).id;
app.post("/api/work/artifact/drop", async (c) => {
  const id = await artifact(c);
  const mapId = db.prepare("SELECT n.map_id FROM artifacts a JOIN nodes n ON n.id = a.node_id WHERE a.id = ?").pluck().get(id) as number | undefined;
  if (mapId === undefined) throw new UserError("この成果物は、もう外されています");
  dropArtifact(db, id);
  return c.json(snapshot(mapId));
});
app.post("/api/work/artifact/show", async (c) => {
  showArtifact(db, await artifact(c));
  return c.json({});
});

app.get("/api/models", async (c) => c.json(await modelList()));
app.get("/api/usage", async (c) => c.json(await usage(db)));
app.get("/api/rules", (c) => c.json({ text: readRules() }));
app.post("/api/rules", async (c) => {
  writeRules((await body(c, z.object({ text: z.string().max(20000, "ルールが長すぎます") }))).text);
  return c.json({ text: readRules() });
});
app.post("/api/rules/decide", async (c) => {
  const { nodeId, accept } = await body(c, z.object({ nodeId: Id, accept: z.boolean() }));
  decideRules(db, nodeId, accept);
  return c.json(chatState(db, nodeId));
});
app.get("/api/export", (c) => {
  const data = exportMap(db, Number(c.req.query("map")));
  const name = encodeURIComponent(`${data.title.replace(/[\\/:*?"<>|]/g, "_").slice(0, 60)}.json`);
  c.header("content-disposition", `attachment; filename="fork-talk.json"; filename*=UTF-8''${name}`);
  return c.json(data);
});
app.post("/api/import", async (c) => {
  const r = importMap(db, await c.req.json().catch(() => null));
  return c.json(snapshot(r.mapId));
});
if (process.env.NODE_ENV === "production") app.use("/*", serveStatic({ root: "./dist" }));

const port = Number(process.env.PORT ?? 5174);
serve({ fetch: app.fetch, hostname: LAN ? "0.0.0.0" : "127.0.0.1", port }, () => void announce(port));
