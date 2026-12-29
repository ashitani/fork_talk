import { beforeEach, describe, expect, it } from "vitest";
import { getGraph, listMaps, openDb, type Db } from "../server/db.ts";
import { execute, UserError } from "../server/execute.ts";
import { historyLabels, travel } from "../server/history.ts";
import type { Command } from "../src/commands.ts";
import { buildStructure } from "../src/layout/structure.ts";
import { seed } from "./sample.ts";

let db: Db;
beforeEach(() => {
  db = openDb(":memory:");
  seed(db);
});
const dump = () => JSON.stringify(["maps", "nodes", "edges", "chapters"].map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY id`).all()));
const graph = (id = 1) => getGraph(db, id)!;

const COMMANDS: Command[] = [
  { type: "addNode", mapId: 1, parentId: 7, relation: "branch", title: "新しい枝", gist: "", kind: "question" },
  { type: "addNode", mapId: 1, parentId: null, relation: "branch", title: "独立", gist: "", kind: "topic" },
  { type: "updateNode", id: 2, title: "変更後", gist: "要旨", kind: "claim" },
  { type: "deleteNode", id: 9 },
  { type: "deleteNode", id: 1 },
  { type: "addMerge", fromId: 14, toId: 11, label: "" },
  { type: "deleteEdge", id: 7 },
  { type: "deleteEdge", id: 1 },
  { type: "setChapter", nodeId: 7, on: true },
  { type: "setChapter", nodeId: 9, on: false },
  { type: "createMap", title: "別の話" },
  { type: "renameMap", id: 1, title: "改名" },
  { type: "splitMap", nodeId: 10, title: "切り分け" },
  { type: "copyMap", id: 1 },
];

describe("元に戻す", () => {
  it("どの操作も、戻すと元どおり、やり直すと同じ結果になる", () => {
    for (const cmd of COMMANDS) {
      const before = dump();
      execute(db, cmd);
      const after = dump();
      expect(after, cmd.type).not.toBe(before);
      travel(db, "undo");
      expect(dump(), `${cmd.type} undo`).toBe(before);
      travel(db, "redo");
      expect(dump(), `${cmd.type} redo`).toBe(after);
      travel(db, "undo");
    }
  });

  it("続けて行った操作を、マップの削除も含めて全部戻せる", () => {
    const states = [dump()];
    const run = (c: Command) => { execute(db, c); states.push(dump()); };
    COMMANDS.filter((c) => c.type !== "deleteNode" || c.id !== 1).forEach((c) => { if (c.type !== "setChapter" || c.nodeId !== 9) run(c); });
    run({ type: "moveSubtree", nodeId: 6, mapId: listMaps(db).at(-1)!.id });
    run({ type: "deleteMap", id: 1 });
    for (const s of [...states].reverse().slice(1)) { travel(db, "undo"); expect(dump()).toBe(s); }
    expect(historyLabels(db).undo).toBeNull();
    for (const s of states.slice(1)) { travel(db, "redo"); expect(dump()).toBe(s); }
  });

  it("戻したあとに新しく操作すると、やり直しは消える。失敗した操作は記録しない", () => {
    execute(db, { type: "renameMap", id: 1, title: "A" });
    travel(db, "undo");
    expect(historyLabels(db).redo).toBe("マップ名を変更");
    execute(db, { type: "renameMap", id: 1, title: "B" });
    expect(historyLabels(db).redo).toBeNull();
    travel(db, "undo");
    const before = dump();
    expect(() => execute(db, { type: "deleteMap", id: 1 })).toThrow(UserError);
    expect(dump()).toBe(before);
    execute(db, { type: "renameMap", id: 1, title: "C" });
    expect(historyLabels(db).undo).toBe("マップ名を変更");
  });
});

describe("編集", () => {
  it("本流の途中を消しても続きがつながったまま残る", () => {
    execute(db, { type: "deleteNode", id: 6 });
    const g = graph();
    const s = buildStructure(g.nodes, g.edges, g.chapters);
    expect(s.roots).toHaveLength(1);
    expect(s.next.get(16)).toBe(7);
  });
  it("章の頭を消すと、続きのノードが章を引き継ぐ", () => {
    execute(db, { type: "deleteNode", id: 9 });
    expect(graph().chapters.map((c) => c.headId)).toEqual([1, 15, 10, 11]);
  });
  it("切り分けると、配下だけが移り、外との線は切れる", () => {
    const r = execute(db, { type: "splitMap", nodeId: 10, title: "地図UI" });
    expect(graph(r.mapId).nodes.map((n) => n.id)).toEqual([10, 11, 13]);
    expect(graph(r.mapId).chapters.map((c) => c.headId)).toEqual([10, 11]);
    expect(graph().nodes).toHaveLength(14);
    expect(db.prepare("SELECT count(*) AS n FROM edges").get()).toEqual({ n: 16 });
  });
  it("複製は会話も含めて同じ中身になり、元のマップは変わらない", () => {
    db.prepare("INSERT INTO messages (map_id, node_id, role, text) VALUES (1, 6, 'user', 'ノードの話'), (1, NULL, 'user', '全体の話')").run();
    const before = dump();
    const { mapId } = execute(db, { type: "copyMap", id: 1 });
    const shape = (id: number) => {
      const g = graph(id);
      const at = (n: number) => g.nodes.findIndex((x) => x.id === n);
      return [g.nodes.map((n) => [n.title, n.gist, n.kind, n.role, n.origin, n.talks]), g.edges.map((e) => [at(e.fromId), at(e.toId), e.kind, e.label]), g.chapters.map((c) => at(c.headId))];
    };
    expect(shape(mapId)).toEqual(shape(1));
    expect(graph(mapId).map.title).toBe(`${graph().map.title}（コピー）`);
    expect(db.prepare("SELECT text FROM messages WHERE map_id = ? ORDER BY id").pluck().all(mapId)).toEqual(["ノードの話", "全体の話"]);
    execute(db, { type: "deleteNode", id: graph(mapId).nodes[5].id });
    expect(graph().nodes).toHaveLength(17);
    travel(db, "undo"); travel(db, "undo");
    expect(dump()).toBe(before);
  });
  it("おかしな合流は断る", () => {
    const merge = (fromId: number, toId: number) => () => execute(db, { type: "addMerge", fromId, toId, label: "" });
    expect(merge(1, 1)).toThrow("自分自身");
    expect(merge(2, 1)).toThrow("すでにつながっています");
    expect(merge(1, 999)).toThrow("同じマップ");
  });
});
