import { execFileSync, spawn } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { buildStructure } from "../src/layout/structure.ts";
import { plainEdges } from "../src/layout/groups.ts";
import type { Graph } from "../src/types.ts";
import { getGraph, type Db } from "./db.ts";
import { locate, quote, UserError, type Result } from "./execute.ts";
import { record } from "./history.ts";
import { read, write } from "./resume.ts";

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** 作業フォルダの置き場。画面で選んだ場所、環境変数、このリポジトリと同じ階層の順に決める */
export const projectsRoot = (db: Db) => (read(db, "projectsRoot") as string | null) ?? resolve(process.env.FORK_TALK_PROJECTS ?? join(REPO, ".."));
const expand = (path: string) => path.replace(/^~(?=\/|$)/, homedir());
/** 画面に出す書き方。ホームは ~ にする */
export const tilde = (path: string) => (path === homedir() || path.startsWith(`${homedir()}/`) ? `~${path.slice(homedir().length)}` : path);
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/;

const line = (max: number) => z.string().trim().max(max);
export const NewProject = z.object({
  /** 元になる会話マップのノード。作るものが初めから決まっていれば null */
  nodeId: z.number().int().positive().nullable(),
  title: line(100).min(1, "完成の姿を入れてください"), gist: line(20000),
  requirements: z.array(z.object({ title: line(200).min(1, "作業の見出しを入れてください"), gist: line(20000) })).max(30),
  /** 置き場に作るフォルダの名前（root があれば、その置き場に作り、次からもそこにする）か、すでにあるフォルダの場所 */
  folder: z.union([z.object({ create: line(60), root: line(1000).optional() }), z.object({ use: line(1000) })]),
});
export type NewProject = z.infer<typeof NewProject>;

export function createProject(db: Db, p: NewProject): Result {
  const root = "create" in p.folder && p.folder.root !== undefined ? chosenRoot(db, p.folder.root) : projectsRoot(db);
  const result = record(db, () => {
    if (p.nodeId !== null) {
      if (locate(db, p.nodeId).graph.project) throw new UserError("作業マップの中からは、作業マップを作れません");
      if (db.prepare("SELECT 1 FROM projects WHERE node_id = ?").get(p.nodeId)) throw new UserError("このノードには、もう作業マップがあります");
    }
    const folder = "create" in p.folder ? join(root, p.folder.create) : existing(db, p.folder.use);
    if (db.prepare("SELECT 1 FROM projects WHERE folder = ?").get(folder)) throw new UserError("このフォルダは、別の作業マップが使っています");
    const mapId = Number(db.prepare("INSERT INTO maps (title) VALUES (?)").run(p.title).lastInsertRowid);
    const node = db.prepare("INSERT INTO nodes (map_id, title, gist, kind, level, origin) VALUES (?, ?, ?, 'topic', ?, 'manual')");
    const goal = Number(node.run(mapId, p.title, p.gist, 1).lastInsertRowid);
    let last = goal; // 上から順に進む1本の流れで始める。並べて進めるものは、あとから分ける
    for (const r of p.requirements) {
      const id = Number(node.run(mapId, r.title, r.gist, 2).lastInsertRowid);
      db.prepare("INSERT INTO edges (from_id, to_id, kind) VALUES (?, ?, 'flow')").run(last, id);
      last = id;
    }
    db.prepare("INSERT INTO projects (map_id, node_id, folder) VALUES (?, ?, ?)").run(mapId, p.nodeId, folder);
    // ここで失敗したら、上の変更もなかったことになる
    if ("create" in p.folder) make(p.folder.create, folder);
    writeRequirements(getGraph(db, mapId)!);
    return { label: `作業マップ${quote(p.title)}を作成`, mapId, nodeId: goal };
  });
  // 作れたときだけ覚える。作ったことを「元に戻す」で取り消しても、置き場はそのまま
  if (root !== projectsRoot(db)) write(db, "projectsRoot", root);
  return result;
}

function chosenRoot(db: Db, path: string): string {
  const full = expand(path);
  // いまの置き場は、まだなければ作る。書き換えたときは、打ち間違いで新しい場所を作らないよう、ある場所に限る
  if (isAbsolute(full) && resolve(full) === projectsRoot(db)) return projectsRoot(db);
  if (!isAbsolute(full) || !existsSync(full) || !statSync(full).isDirectory()) throw new UserError("置き場のフォルダが見つかりません。/ か ~ から始まる、すでにある場所を入れてください");
  const real = realpathSync(full);
  if (real === REPO || real.startsWith(`${REPO}/`)) throw new UserError("Fork Talk のフォルダの中は、置き場に使えません");
  try { accessSync(real, constants.W_OK); } catch { throw new UserError("その置き場には、フォルダを作る権限がありません"); }
  return real;
}

function existing(db: Db, path: string): string {
  const full = expand(path);
  if (!isAbsolute(full) || !existsSync(full) || !statSync(full).isDirectory()) throw new UserError("フォルダが見つかりません。/ か ~ から始まる場所を入れてください");
  const real = realpathSync(full);
  if ([homedir(), "/", projectsRoot(db)].includes(real) || real.startsWith(`${REPO}/`)) throw new UserError("そのフォルダは作業フォルダに使えません");
  return real;
}

function make(name: string, folder: string) {
  if (!NAME.test(name)) throw new UserError("フォルダ名は、英数字と - _ . だけで入れてください");
  if (existsSync(folder)) throw new UserError(`${folder} はもうあります。別の名前にするか、「すでにあるフォルダ」で選んでください`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, ".gitignore"), "# この Mac だけの設定\n.claude/\n.DS_Store\n");
  try { execFileSync("git", ["init", "-q"], { cwd: folder, stdio: "ignore" }); } catch { /* git がなくても使える */ }
}

const HEAD = "<!-- Fork Talk の作業マップから書き出しています。直すときは地図のほうを直してください -->";
/** 作業を書き出すファイル。同じ名前のファイルがもともとあれば、触らずに別の名前にする */
export function requirementsFile(folder: string): string {
  // Fork Talk 自身を直すとき。公開するフォルダなので、git に入らない所に置く
  if (folder === REPO) return join(REPO, "data", "FORK_TALK.md");
  const file = join(folder, "REQUIREMENTS.md");
  return !existsSync(file) || readFileSync(file, "utf8").startsWith(HEAD) ? file : join(folder, "FORK_TALK.md");
}

export function requirementsText(g: Graph): string {
  const goals = g.nodes.filter((n) => !n.work && !n.gate && !n.link);
  const edges = plainEdges(g);
  const { row, lane } = buildStructure(g.nodes, g.edges, true).lanes!;
  const order = g.nodes.filter((n) => n.work || n.link).sort((a, b) => row.get(a.id)! - row.get(b.id)! || lane.get(a.id)! - lane.get(b.id)!);
  const lines = order.map((n) => {
    const from = edges.filter((e) => e.toId === n.id && !goals.some((x) => x.id === e.fromId)).map((e) => `#${e.fromId}`);
    const group = g.groups.find((x) => x.id === n.groupId);
    return `- **#${n.id} ${n.title}**${n.link ? "［別のマップへのリンク。ここでの作業ではない］" : ""}${group ? `［${group.title}］` : ""}${from.length ? `（${from.join(" と ")} のあと）` : ""}${n.gist ? `：${n.gist.replace(/\s*\n\s*/g, " ")}` : ""}`;
  });
  const top = goals[0];
  return [
    HEAD, `# ${top?.title ?? g.map.title}`, top?.gist ?? "",
    g.project?.origin ? `元になった考え：Fork Talk の「${g.project.origin.title}」` : "",
    `## 作業\n\n上から順に進めます。前の作業が同じものは、並べて進められます。${g.groups.length ? "［］は、作業をまとめたグループ（フェーズなど）です。" : ""}\n\n${lines.join("\n") || "（まだありません）"}`,
  ].filter(Boolean).join("\n\n") + "\n";
}

/** フォルダがなくなっていたら、作り直さない */
function writeRequirements(g: Graph) {
  const { folder } = g.project!;
  if (!existsSync(folder)) return;
  const file = requirementsFile(folder);
  const text = requirementsText(g);
  if (!existsSync(file) || readFileSync(file, "utf8") !== text) writeFileSync(file, text);
}

/** 地図の作業を、作業フォルダのファイルにも写す。変わった分だけ書く */
export function syncFolders(db: Db) {
  for (const mapId of db.prepare("SELECT map_id FROM projects").pluck().all() as number[]) {
    try { writeRequirements(getGraph(db, mapId)!); } catch (e) { console.error(`作業の書き出し: ${(e as Error).message}`); }
  }
}

/** since より後に、フォルダの中のファイルが変わったか。コマンドで書いた分も拾えるよう、実物を見る */
export function touched(folder: string, since: number): boolean {
  if (!existsSync(folder)) return false;
  // Fork Talk 自身では、話すたびに変わる会話の保存先や、テストの結果は数えない
  const skip = [".git", ".claude", "node_modules", ".DS_Store", ...(folder === REPO ? ["data", "dist", "test-results", "playwright-report"] : [])];
  return readdirSync(folder, { withFileTypes: true }).some((e) => {
    if (skip.includes(e.name) || e.isSymbolicLink()) return false;
    const path = join(folder, e.name);
    return e.isDirectory() ? touched(path, since) : path !== requirementsFile(folder) && (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) >= since;
  });
}

/** URL か、いまあるファイルやフォルダだけを受け付ける */
export function checkPlace(place: string, folder: string): string {
  if (/^https?:\/\/\S+$/.test(place)) return place;
  if (/^[a-z][a-z0-9+.-]*:/i.test(place)) throw new UserError("成果物には、ファイルの場所か http の URL を入れてください");
  const full = resolve(folder, place.replace(/^~(?=\/|$)/, homedir()));
  if (!existsSync(full)) throw new UserError(`${full} が見つかりません`);
  return full;
}

/** 登録済みの成果物を Finder で見せる。中身は動かさない */
export function showArtifact(db: Db, id: number) {
  const place = db.prepare("SELECT place FROM artifacts WHERE id = ?").pluck().get(id) as string | undefined;
  if (!place || !isAbsolute(place)) throw new UserError("この成果物は開けません");
  reveal(place);
}
export function reveal(place: string) {
  if (!existsSync(place)) throw new UserError(`${place} が見つかりません。移したか、消したようです`);
  const [bin, args] = process.platform === "darwin" ? [process.env.FORK_TALK_OPEN ?? "open", ["-R", place]] : [process.env.FORK_TALK_OPEN ?? "xdg-open", [dirname(place)]];
  spawn(bin, args, { stdio: "ignore", detached: true }).on("error", (e) => console.error(`開けませんでした: ${e.message}`)).unref();
}
