import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getGraph, openDb, type Db } from "../server/db.ts";
import { execute, UserError } from "../server/execute.ts";
import { addGates } from "../server/groups.ts";
import { historyLabels, travel } from "../server/history.ts";
import { createProject, requirementsText } from "../server/project.ts";
import { outline } from "../server/prompts.ts";
import { exportMap } from "../server/transfer.ts";
import { ME, setStatus } from "../server/work.ts";
import type { Command } from "../src/commands.ts";
import { cardOf, foldGroups, soundGroups } from "../src/layout/groups.ts";
import { computeLayout } from "../src/layout/layout.ts";
import { after, buildStructure } from "../src/layout/structure.ts";
import { progressText, type Graph, type GraphEdge, type GraphNode } from "../src/types.ts";
import { fakeSizes, findOverlaps, overlaps, seedGraph } from "./helpers.ts";
import { seed } from "./sample.ts";

const base = seedGraph().nodes[0];
const edge = (id: number, fromId: number, toId: number, kind: GraphEdge["kind"] = "flow"): GraphEdge => ({ id, fromId, toId, kind, label: "" });
/** groups は、作業の番号の組。並びの順に 1, 2, … のグループになる */
const graph = (n: number, edges: GraphEdge[], groups: number[][]): Graph => ({
  map: { id: 1, title: "m", nodeCount: n, at: "", progress: null, priority: false }, edges, gaps: [], intakes: [], linkedFrom: [], project: { folder: "/x", origin: null },
  groups: groups.map((_, i) => ({ id: i + 1, title: `G${i + 1}` })),
  nodes: Array.from({ length: n }, (_, i): GraphNode => {
    const at = groups.findIndex((g) => g.includes(i + 1));
    return { ...base, id: i + 1, title: `作業${i + 1}`, groupId: at < 0 ? null : at + 1, work: i ? { status: "todo", reason: "", by: "", at: "" } : null };
  }),
});
const build = (g: Graph) => buildStructure(g.nodes, g.edges, true);

/** 重なりに加えて、枠が自分の作業だけを囲み、枠どうしが離れているかを調べる */
function check(g: Graph, direction: "vertical" | "horizontal") {
  const s = build(g);
  const l = computeLayout({ structure: s, sizes: fakeSizes(s, g.edges, { card: 190, gap: 16 }), direction });
  const out = findOverlaps(l);
  for (const f of l.frames) {
    for (const n of l.nodes.values()) {
      const inside = n.x >= f.x && n.y >= f.y && n.x + n.w <= f.x + f.w && n.y + n.h <= f.y + f.h;
      if (s.nodes.get(n.id)!.groupId === f.id ? !inside : overlaps(f, n)) out.push(`frame${f.id}×node${n.id}`);
    }
    for (const o of l.frames) if (o.id > f.id && overlaps(f, o)) out.push(`frame${f.id}×frame${o.id}`);
  }
  const main = direction === "vertical" ? "y" : "x";
  for (const e of g.edges) if (l.nodes.get(e.toId)![main] <= l.nodes.get(e.fromId)![main]) out.push(`edge${e.id} 逆`);
  return { out, frames: l.frames.length, s };
}
const random = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

describe("グループの枠", () => {
  // 1 → 2 → 3 → 5 と 2 → 4 → 5。1 から 6 も分かれる。フェーズは 2 ／ 3・4 ／ 5
  const phases = graph(6, [edge(1, 1, 2), edge(2, 2, 3), edge(3, 2, 4, "branch"), edge(4, 3, 5), edge(5, 4, 5, "merge"), edge(6, 1, 6, "branch")], [[2], [3, 4], [5]]);

  it("フェーズは上から順に並び、よその作業は枠の外に残る", () => {
    for (const d of ["vertical", "horizontal"] as const) expect(check(phases, d)).toMatchObject({ out: [], frames: 3 });
    expect(build(phases).lanes!.groups).toEqual([{ id: 1, rows: [1, 1], lanes: [0, 0] }, { id: 2, rows: [2, 2], lanes: [0, 1] }, { id: 3, rows: [3, 3], lanes: [0, 0] }]);
  });
  it("畳むと1枚のカードになり、前後の線と進み具合を引き継ぐ", () => {
    const all = foldGroups(phases, new Set([1, 2, 3]));
    expect(all.nodes.map((n) => n.id)).toEqual([1, 6, cardOf(1), cardOf(2), cardOf(3)]);
    expect(all.edges.map((e) => [e.fromId, e.toId, e.kind])).toEqual([[1, cardOf(1), "flow"], [cardOf(1), cardOf(2), "flow"], [cardOf(2), cardOf(3), "flow"], [1, 6, "branch"]]);
    expect(progressText(all.nodes.find((n) => n.id === cardOf(2))!.progress!)).toBe("未着手 0/2");
    const first = foldGroups(phases, new Set([1]));
    expect(first.edges.map((e) => [e.fromId, e.toId])).toContainEqual([cardOf(1), 4]);
    expect(check(first, "vertical")).toMatchObject({ out: [], frames: 2 });
  });
  it.each(["vertical", "horizontal"] as const)("でたらめにまとめても、枠は自分の作業だけを囲む。畳んでも崩れない（%s）", (direction) => {
    let framed = 0;
    for (let seed = 1; seed <= 50; seed++) {
      const rnd = random(seed);
      const n = 4 + Math.floor(rnd() * 16);
      const edges: GraphEdge[] = [];
      for (let to = 2; to <= n; to++) {
        const from = 1 + Math.floor(rnd() ** 0.5 * (to - 1));
        edges.push(edge(edges.length + 1, from, to));
        if (to > 3 && rnd() < 0.3) { const other = 1 + Math.floor(rnd() * (to - 1)); if (other !== from) edges.push(edge(edges.length + 1, other, to, "merge")); }
      }
      // 番号の続いた区間は、行って戻る道がない
      const cuts = [2 + Math.floor(rnd() * 3), 2 + Math.floor(rnd() * n), 2 + Math.floor(rnd() * n), n + 1].sort((a, b) => a - b);
      const spans = cuts.slice(1).map((to, i) => Array.from({ length: Math.max(0, to - cuts[i]) }, (_, k) => cuts[i] + k)).filter((x) => x.length);
      // 飛び飛びの顔ぶれ。ひとまとまりにできないものは、枠を出さない
      const loose = [Array.from({ length: n - 1 }, (_, i) => i + 2).filter(() => rnd() < 0.4)].filter((x) => x.length);
      for (const groups of [spans, loose]) {
        const g = graph(n, edges, groups);
        const r = check(g, direction);
        expect(r.out, `seed ${seed}`).toEqual([]);
        expect(r.frames).toBe(soundGroups(r.s).size);
        framed += r.frames;
        const folded = check(foldGroups(g, new Set([1])), direction);
        expect(folded.out, `seed ${seed} 畳む`).toEqual([]);
        expect(folded.s.roots).toEqual(r.s.roots);
      }
    }
    expect(framed).toBeGreaterThan(100);
  });
});

describe("グループの操作", () => {
  let db: Db;
  let mapId: number;
  /** 完成, a, b, c, d の順。足した作業は後ろに続く */
  let ids: number[];
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "fork-talk-groups-")));
  afterAll(() => rmSync(temp, { recursive: true, force: true }));
  const now = () => getGraph(db, mapId)!;
  const inside = (title: string) => now().nodes.filter((n) => !n.gate && n.groupId !== null && n.groupId === now().groups.find((g) => g.title === title)?.id).map((n) => ids.indexOf(n.id));
  const gate = (title: string, kind: "head" | "tail") => now().nodes.find((n) => n.gate === kind && n.title === title)!.id;
  const group = (title: string, at: number[], id: number | null = null) => execute(db, { type: "setGroup", mapId, id, title, nodeIds: at.map((i) => ids[i]) });
  const under = (parentId: number, inGroup?: boolean) => { const r = execute(db, { type: "addNode", mapId, parentId, relation: "branch", title: "枝", gist: "", kind: "topic", inGroup }); ids.push(r.nodeId!); return ids.length - 1; };
  /** 線を「1→試作（」「）試作→3」のように書く */
  const lines = () => {
    const name = (id: number) => { const n = now().nodes.find((x) => x.id === id)!; return n.gate === "head" ? `${n.title}（` : n.gate === "tail" ? `）${n.title}` : String(ids.indexOf(id)); };
    return now().edges.map((e) => `${name(e.fromId)}→${name(e.toId)}`).sort();
  };
  /** 骨組みの決まり：外との線は丸だけ、始まりから全部へ分かれて終わりへ集まり、幹は1本ずつ */
  const broken = (g: Graph) => {
    const out: string[] = [];
    const s = build(g);
    if (soundGroups(s).size !== g.groups.length) out.push("まとまっていない");
    if (s.treeEdge.size + s.merges.length !== g.edges.length) out.push("使えない線");
    const at = (id: number) => s.nodes.get(id)!;
    for (const e of g.edges) {
      const [a, b] = [at(e.fromId), at(e.toId)];
      if (a.groupId !== b.groupId && ((a.groupId !== null && a.gate !== "tail") || (b.groupId !== null && b.gate !== "head"))) out.push(`またぐ線 ${e.id}`);
    }
    for (const x of g.groups) {
      const all = g.nodes.filter((n) => n.groupId === x.id);
      if (all.filter((n) => n.gate === "head").length !== 1 || all.filter((n) => n.gate === "tail").length !== 1) { out.push("丸の数"); continue; }
      const from = after(s, all.find((n) => n.gate === "head")!.id);
      const tail = all.find((n) => n.gate === "tail")!.id;
      for (const n of all) if (!from.has(n.id) || !after(s, n.id).has(tail)) out.push(`つながらない ${n.id}`);
    }
    return [...out, ...check(g, "vertical").out];
  };
  beforeEach(() => {
    db = openDb(":memory:");
    seed(db);
    mapId = createProject(db, { nodeId: null, title: "完成", gist: "", folder: { use: temp }, requirements: ["a", "b", "c", "d"].map((title) => ({ title, gist: "" })) }).mapId;
    ids = now().nodes.map((n) => n.id);
  });

  it("まとめると途中の作業も入り、始まりと終わりの丸で前後とつながる。解除すると元のつながりに戻る", () => {
    const plain = lines();
    group("試作", [1, 3]);
    expect(inside("試作")).toEqual([1, 2, 3]);
    expect(lines()).toEqual(["0→試作（", "1→2", "2→3", "3→）試作", "試作（→1", "）試作→4"]);
    const id = now().groups[0].id;
    group("評価", [3, 4]);
    expect([inside("試作"), inside("評価")]).toEqual([[1, 2], [3, 4]]);
    expect(lines()).toContain("）試作→評価（");
    const before = now();
    group("設計", [1], id);
    expect([inside("設計"), now().groups.length, gate("設計", "tail") > 0]).toEqual([[1], 2, true]);
    expect(lines()).toEqual(["0→設計（", "1→）設計", "2→評価（", "3→4", "4→）評価", "設計（→1", "評価（→3", "）設計→2"]);
    travel(db, "undo");
    expect(now()).toEqual(before);
    for (const g of now().groups) execute(db, { type: "dropGroup", id: g.id });
    expect([lines(), now().groups, now().nodes.length]).toEqual([plain, [], 5]);
    travel(db, "undo");
    travel(db, "undo");
    expect(now()).toEqual(before);
  });
  it("中の作業を足し引きしても、外のつながりは変わらない。空になっても残り、また足せる", () => {
    group("試作", [2]);
    const outer = () => lines().filter((l) => /^\d+→試作（$|^）試作→/.test(l));
    const was = outer();
    const branch = under(gate("試作", "head"));
    expect(lines()).toEqual(expect.arrayContaining([`試作（→${branch}`, `${branch}→）試作`, "試作（→2", "2→）試作"]));
    const next = under(ids[branch]);
    expect(lines()).not.toContain(`${branch}→）試作`);
    expect(lines()).toContain(`${next}→）試作`);
    execute(db, { type: "mergeNodes", id: ids[next], into: ids[2] });
    expect(lines()).not.toContain("試作（→2");
    for (const i of [2, next, branch]) execute(db, { type: "deleteNode", id: ids[i] });
    expect([outer(), inside("試作"), lines()]).toEqual([was, [], expect.arrayContaining(["試作（→）試作"])]);
    under(gate("試作", "head"));
    expect([outer(), inside("試作")]).toMatchObject([was, { length: 1 }]);
  });
  it("グループごとつなげる。次に足す、合流させる、つなぎ替える、空のグループを足す", () => {
    group("試作", [1]);
    const out = under(ids[1], false);
    expect(inside("試作")).toEqual([1]);
    expect(lines()).toContain(`）試作→${out}`);
    const r = execute(db, { type: "addGroup", mapId, parentId: ids[out], title: "評価" });
    expect(r.nodeId).toBe(gate("評価", "head"));
    expect(lines()).toEqual(expect.arrayContaining([`${out}→評価（`, "評価（→）評価"]));
    execute(db, { type: "mergeNodes", id: gate("評価", "tail"), into: ids[4] });
    expect(lines()).toContain("）評価→4");
    // 中の作業を選んでも、グループどうしのつながりになる
    expect(() => execute(db, { type: "mergeNodes", id: ids[4], into: ids[1] })).toThrow("前後につながっている");
    execute(db, { type: "reparent", id: gate("評価", "head"), parentId: ids[2], relation: "branch" });
    expect(lines()).toContain("2→評価（");
    execute(db, { type: "reparent", id: ids[3], parentId: gate("評価", "head"), relation: "branch" });
    expect(inside("評価")).toEqual([3]);
    expect(broken(now())).toEqual([]);
  });
  it("前後が入り組むまとめ方、完成の姿、会話マップ、丸だけの変更は断り、何も変えない", () => {
    group("試作", [2]);
    const before = now();
    expect(() => group("外側", [1, 3])).toThrow("前後が入り組む");
    expect(() => group("上", [0, 1])).toThrow("完成の姿");
    expect(() => group("空", [])).toThrow("選んでください");
    expect(() => execute(db, { type: "setGroup", mapId: 1, id: null, title: "x", nodeIds: [1] })).toThrow("作業マップだけ");
    expect(() => execute(db, { type: "setGroup", mapId, id: 999, title: "x", nodeIds: [ids[1]] })).toThrow("見つかりません");
    const head = gate("試作", "head");
    expect(() => execute(db, { type: "deleteNode", id: head })).toThrow("丸は");
    expect(() => execute(db, { type: "updateNode", id: head, title: "x", gist: "", kind: "topic" })).toThrow("丸は");
    expect(() => execute(db, { type: "deleteEdge", id: now().edges.find((e) => e.fromId === head)!.id })).toThrow("いつもつながって");
    expect(now()).toEqual(before);
  });
  it("丸は作業として数えず、AIと作業フォルダと書き出しには、作業どうしの前後で伝える", () => {
    group("試作", [1, 2]);
    setStatus(db, ids[1], "review", "", ME);
    expect(now().map).toMatchObject({ nodeCount: 5, progress: { total: 4, review: 1 } });
    expect(outline(now())).toMatch(/a［.*確認待ち・グループ「試作」］/);
    expect(outline(now())).toContain(`#${gate("試作", "head")} （グループ「試作」の始まり）`);
    expect(requirementsText(now())).toContain(`**#${ids[1]} a**［試作］`);
    expect(requirementsText(now())).toContain(`**#${ids[3]} c**（#${ids[2]} のあと）`);
    const out = exportMap(db, mapId);
    expect(out.nodes).toHaveLength(5);
    expect(out.edges.map((e) => [ids.indexOf(e.fromId), ids.indexOf(e.toId)])).toEqual([[0, 1], [1, 2], [2, 3], [3, 4]]);
  });
  it("丸がなかった頃のグループには、起動のときに丸を付ける。元に戻せる", () => {
    group("試作", [1, 2]);
    travel(db, "undo");
    const g = db.prepare("INSERT INTO node_groups (map_id, title) VALUES (?, '昔')").run(mapId).lastInsertRowid;
    db.prepare("UPDATE nodes SET group_id = ? WHERE id IN (?, ?)").run(g, ids[1], ids[2]);
    const old = now();
    addGates(db);
    expect(broken(now())).toEqual([]);
    const made = now();
    addGates(db);
    expect(now()).toEqual(made);
    travel(db, "undo");
    expect(now()).toEqual(old);
  });
  it("でたらめに直し続けても骨組みは崩れず、全部元に戻せる", () => {
    for (let seed = Number(process.env.SEED ?? 5); seed < Number(process.env.SEED ?? 5) + 5; seed++) {
      const rnd = random(seed * 7919);
      const start = now();
      const pick = <T,>(list: T[]) => list[Math.floor(rnd() * list.length)];
      let done = 0;
      let refused = 0;
      for (let i = 0; i < 30; i++) {
        const g = now();
        const works = g.nodes.filter((n) => n.work).map((n) => n.id);
        const any = g.nodes.map((n) => n.id);
        const some = works.filter(() => rnd() < 0.3);
        const old = g.groups.length && rnd() < 0.4 ? pick(g.groups).id : null;
        const cmd = pick<() => Command>([
          () => ({ type: "addNode", mapId, parentId: pick(any), relation: "branch", title: "x", gist: "", kind: "topic", inGroup: rnd() < 0.8 }),
          () => ({ type: "addNode", mapId, parentId: pick(any), relation: "branch", title: "y", gist: "", kind: "topic" }),
          () => ({ type: "mergeNodes", id: pick(any), into: pick(any) }),
          () => ({ type: "setGroup", mapId, id: old, title: `g${i}`, nodeIds: some }),
          () => ({ type: "addGroup", mapId, parentId: pick(any), title: `e${i}` }),
          () => ({ type: "reparent", id: pick(works), parentId: pick(any), relation: "branch" }),
          () => ({ type: "deleteNode", id: pick(works) }),
          () => ({ type: "deleteEdge", id: pick(g.edges)?.id ?? 999_999 }),
          () => (g.groups.length ? { type: "dropGroup", id: pick(g.groups).id } : { type: "addNode", mapId, parentId: pick(any), relation: "branch", title: "z", gist: "", kind: "topic" }),
        ])();
        if (works.length < 4 && cmd.type === "deleteNode") continue;
        const undo = historyLabels(db).undo;
        try { execute(db, cmd); } catch (e) { if (!(e instanceof UserError)) throw e; refused++; expect(now()).toEqual(g); continue; }
        if (JSON.stringify(now()) !== JSON.stringify(g) || historyLabels(db).undo !== undo) done++;
        expect(broken(now()), `seed ${seed} 手順 ${i} ${JSON.stringify(cmd)}`).toEqual([]);
      }
      expect(done).toBeGreaterThan(refused / 2);
      while (JSON.stringify(now()) !== JSON.stringify(start)) expect(travel(db, "undo")).not.toBeNull();
    }
  });
});
