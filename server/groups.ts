import { linksOf, tangled } from "../src/layout/groups.ts";
import { buildStructure } from "../src/layout/structure.ts";
import type { EdgeKind } from "../src/types.ts";
import { getGraph, type Db } from "./db.ts";
import { quote, UserError } from "./execute.ts";
import { record } from "./history.ts";

/**
 * グループの骨組みを保つ。グループは「始まり」と「終わり」の丸（gate）を持ち、外との線は丸にだけつながる。
 * 中では、始まりから全部の枝へ分かれ、全部の枝が終わりへ合流する。中の作業を足し引きしても、外のつながりは変わらない。
 */
interface Line { id: number | null; from: number; to: number; kind: EdgeKind }
interface Gates { head: number; tail: number }

const gatesOf = (db: Db, group: number): Gates | null => {
  const at = new Map((db.prepare("SELECT gate, id FROM nodes WHERE group_id = ? AND gate IS NOT NULL").all(group) as { gate: string; id: number }[]).map((r) => [r.gate, r.id]));
  return at.has("head") && at.has("tail") ? { head: at.get("head")!, tail: at.get("tail")! } : null;
};
export const membersOf = (db: Db, group: number) => db.prepare("SELECT id FROM nodes WHERE group_id = ? AND gate IS NULL ORDER BY id").pluck().all(group) as number[];
/** 幹が2本になると片方が使われないので、まず合流として引き、どれを幹にするかは settleGroups に任せる */
const link = (db: Db, from: number, to: number, kind: EdgeKind = "merge") => void db.prepare("INSERT INTO edges (from_id, to_id, kind) VALUES (?, ?, ?)").run(from, to, kind);

/** 作業がグループを出る前に呼ぶ。丸とつながっていた分は、グループの前と後ろへ直接つなぐ */
export function detach(db: Db, ids: number[]) {
  const into = db.prepare("SELECT from_id AS at FROM edges WHERE to_id = ? ORDER BY id");
  const out = db.prepare("SELECT to_id AS at FROM edges WHERE from_id = ? ORDER BY id");
  const cut = db.prepare("DELETE FROM edges WHERE from_id = ? AND to_id = ?");
  for (const id of ids) {
    const group = db.prepare("SELECT group_id FROM nodes WHERE id = ?").pluck().get(id) as number | null;
    const g = group === null ? null : gatesOf(db, group);
    if (!g) continue;
    if (cut.run(g.head, id).changes) for (const p of into.all(g.head) as { at: number }[]) link(db, p.at, id);
    if (cut.run(id, g.tail).changes) for (const s of out.all(g.tail) as { at: number }[]) link(db, id, s.at);
  }
}

/** グループの枠と丸を外す。中の作業は残り、前後とつながったままになる */
export function dropGroup(db: Db, group: number) {
  const g = gatesOf(db, group);
  const members = membersOf(db, group);
  detach(db, members);
  if (g && !members.length) {
    const before = db.prepare("SELECT from_id FROM edges WHERE to_id = ? ORDER BY id").pluck().all(g.head) as number[];
    const after = db.prepare("SELECT to_id FROM edges WHERE from_id = ? ORDER BY id").pluck().all(g.tail) as number[];
    for (const s of after) for (const p of before) link(db, p, s);
  }
  db.prepare("DELETE FROM nodes WHERE group_id = ? AND gate IS NOT NULL").run(group);
  db.prepare("DELETE FROM node_groups WHERE id = ?").run(group);
}

/**
 * 線や顔ぶれを変えたあとに呼び、骨組みを整える。
 * グループを出てまた戻る道の途中にある作業は、同じグループに入れる。別のグループと前後が入り組むなら断る。
 */
export function settleGroups(db: Db, mapId: number) {
  const graph = getGraph(db, mapId)!;
  const s = buildStructure(graph.nodes, graph.edges, true);
  const links = linksOf(s).sort((a, b) => a.id - b.id);
  const group = new Map([...s.nodes.values()].map((n) => [n.id, n.groupId]));
  const of = (id: number) => group.get(id) ?? null;
  const name = (id: number) => quote(graph.groups.find((g) => g.id === id)!.title);
  for (const g of graph.groups) {
    const t = tangled(links, of, g.id);
    for (const other of t.groups) throw new UserError(`グループ${name(g.id)}と${name(other)}の前後が入り組むので、できません。先にグループの顔ぶれを見直してください`);
    for (const id of t.nodes) { group.set(id, g.id); db.prepare("UPDATE nodes SET group_id = ? WHERE id = ?").run(g.id, id); }
  }

  const gates = new Map<number, Gates>();
  const gate = new Set<number>();
  for (const g of graph.groups) {
    const make = (kind: "head" | "tail") => Number(db.prepare("INSERT INTO nodes (map_id, title, kind, level, origin, group_id, gate) VALUES (?, ?, 'topic', 2, 'manual', ?, ?)").run(mapId, g.title, g.id, kind).lastInsertRowid);
    const made = gatesOf(db, g.id) ?? { head: make("head"), tail: make("tail") };
    gates.set(g.id, made);
    for (const id of [made.head, made.tail]) { gate.add(id); group.set(id, g.id); }
  }

  // 外との線は丸へ付け替える。丸の外側にあった作業が中に入ったら、前後の順を保ったまま中の作業とつなぐ
  let lines: Line[] = [];
  const add = (l: Line) => {
    const same = lines.find((x) => x.from === l.from && x.to === l.to);
    if (!same) lines.push(l);
    else if (same.kind === "merge") same.kind = l.kind;
  };
  for (const e of links) {
    const [a, b] = [of(e.fromId), of(e.toId)];
    const l: Line = { id: e.id, from: e.fromId, to: e.toId, kind: e.kind };
    if (a !== b) add({ ...l, from: a === null ? l.from : gates.get(a)!.tail, to: b === null ? l.to : gates.get(b)!.head });
    else if (a !== null && l.from === gates.get(a)!.tail) links.filter((x) => x.toId === l.from && !gate.has(x.fromId) && of(x.fromId) === a).forEach((x) => add({ id: null, from: x.fromId, to: l.to, kind: "merge" }));
    else if (a !== null && l.to === gates.get(a)!.head) links.filter((x) => x.fromId === l.to && !gate.has(x.toId) && of(x.toId) === a).forEach((x) => add({ id: null, from: l.from, to: x.toId, kind: "merge" }));
    else add(l);
  }

  for (const [g, { head, tail }] of gates) {
    const inner = lines.filter((l) => of(l.from) === g && of(l.to) === g && !gate.has(l.from) && !gate.has(l.to));
    const order = (id: number) => links.find((e) => e.toId === id)?.id ?? Infinity;
    const members = [...group].filter(([id, x]) => x === g && !gate.has(id)).map(([id]) => id).sort((a, b) => order(a) - order(b) || a - b);
    const first = members.filter((id) => !inner.some((l) => l.to === id));
    const last = members.filter((id) => !inner.some((l) => l.from === id));
    lines = lines.filter((l) => !(l.from === head && !first.includes(l.to)) && !(l.to === tail && !last.includes(l.from)));
    for (const id of first) add({ id: null, from: head, to: id, kind: "branch" });
    for (const id of last) add({ id: null, from: id, to: tail, kind: "merge" });
    if (!members.length) add({ id: null, from: head, to: tail, kind: "flow" });
  }

  // 丸へ付け替えたために、ほかの道ですでにつながった線は要らない
  const around = (l: Line) => {
    const seen = new Set(lines.filter((x) => x.from === l.from && x.to !== l.to).map((x) => x.to));
    for (const id of seen) for (const x of lines) if (x.from === id) seen.add(x.to);
    return seen.has(l.to);
  };
  for (const l of [...lines]) if ((gate.has(l.from) || gate.has(l.to)) && of(l.from) !== of(l.to) && around(l)) lines = lines.filter((x) => x !== l);

  // 幹は1本だけ。終わりの丸は、始まりからまっすぐ続く枝の下に置く
  const straight = new Map([...gates].map(([g, { head, tail }]) => {
    let at = head;
    for (;;) {
      const next = lines.filter((l) => l.from === at && l.to !== tail && of(l.to) === g);
      if (!next.length) return [tail, at];
      at = (next.find((l) => l.kind !== "merge") ?? next[0]).to;
    }
  }));
  for (const to of new Set(lines.map((l) => l.to))) {
    const into = lines.filter((l) => l.to === to);
    const trunk = into.find((l) => l.from === straight.get(to)) ?? into.find((l) => l.kind !== "merge") ?? into[0];
    for (const l of into) l.kind = l !== trunk ? "merge" : l.kind === "merge" ? "flow" : l.kind;
  }

  const kept = new Map(lines.map((l) => [l.id, l]));
  for (const e of links) {
    const l = kept.get(e.id);
    if (!l) db.prepare("DELETE FROM edges WHERE id = ?").run(e.id);
    else if (l.from !== e.fromId || l.to !== e.toId || l.kind !== e.kind) db.prepare("UPDATE edges SET from_id = ?, to_id = ?, kind = ? WHERE id = ?").run(l.from, l.to, l.kind, e.id);
  }
  for (const l of lines) if (l.id === null) link(db, l.from, l.to, l.kind);
}

/** 丸がなかった頃のグループに、丸を付ける。起動のときに呼ぶ。元に戻せる */
export function addGates(db: Db) {
  const maps = db.prepare("SELECT DISTINCT map_id FROM node_groups g WHERE NOT EXISTS (SELECT 1 FROM nodes n WHERE n.group_id = g.id AND n.gate IS NOT NULL)").pluck().all() as number[];
  for (const mapId of maps) record(db, () => { settleGroups(db, mapId); return { label: "グループに始まりと終わりの丸を追加", mapId }; });
}
