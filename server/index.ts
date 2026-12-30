import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { dirname, join } from "node:path";
import { Hono, type Context } from "hono";
import { stream } from "hono/streaming";
import { z } from "zod";
import { Command, type Snapshot } from "../src/commands.ts";
import { branch, chat, chatState, decideRules, findGaps, refreshGist, stopChat, summarize } from "./ai.ts";
import { startBoard } from "./board.ts";
import { ensureMap, getGraph, listMaps, openDb } from "./db.ts";
import { announce, guard, LAN } from "./access.ts";
import { exportMap, importMap } from "./transfer.ts";
import { execute, locate, UserError } from "./execute.ts";
import { restore } from "./gist.ts";
import { historyLabels, travel } from "./history.ts";
import { readRules, writeRules } from "./rules.ts";

const dbFile = process.env.FORK_TALK_DB ?? "data/fork-talk.db";
const db = openDb(dbFile);
ensureMap(db);
if (dbFile !== ":memory:") startBoard(db, join(dirname(dbFile), "board.json"));

/** 指定のマップがもう無ければ先頭のマップを返す */
const snapshot = (mapId: number | null, nodeId: number | null = null): Snapshot => {
  const maps = listMaps(db);
  const graph = (mapId !== null && getGraph(db, mapId)) || getGraph(db, maps[0].id)!;
  return { maps, graph, ...historyLabels(db), nodeId };
};

const app = new Hono();
app.use("*", guard);
app.onError((err, c) => {
  if (err instanceof UserError) return c.json({ error: err.message }, 400);
  console.error(err);
  return c.json({ error: "サーバーでエラーが起きました" }, 500);
});

app.get("/api/state", (c) => c.json(snapshot(Number(c.req.query("map")) || null)));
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
  const { nodeId, text } = await body(c, z.object({ nodeId: Id, text: z.string().trim().min(1, "メッセージを入れてください").max(20000).nullable() }));
  return stream(c, async (out) => {
    const send = (o: object) => { if (!out.closed) void out.write(`${JSON.stringify(o)}\n`).catch(() => {}); };
    try {
      await chat(db, nodeId, text, (delta) => send({ delta }));
      send({ done: true });
    } catch (e) {
      if (!(e instanceof UserError)) console.error(e);
      send({ error: e instanceof UserError ? e.message : "サーバーでエラーが起きました" });
    }
  });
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
