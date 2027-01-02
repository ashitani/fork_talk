import { spawn } from "node:child_process";
import { createReadStream, existsSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtraUsage, LimitKind, Usage, UsageHour, UsageLimit } from "../src/types.ts";
import { BIN, cwd, noteSpent, type Spent } from "./claude.ts";
import type { Db } from "./db.ts";
import { AFTER_RESET, retime } from "./resume.ts";

/**
 * Claude の利用状況。使用率は claude の /usage に聞き（トークンは使わない）、使った量は Claude Code が残す会話記録から数える。
 * 記録からは、時刻・フォルダ・モデル・トークン数だけを取り出す。会話の中身は残さない。
 * 会話記録は古いものから消えるので、数えた分は DB にためておく。
 */
export const LOGS = process.env.FORK_TALK_CLAUDE_LOGS ?? join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects");
export const OWN = "Fork Talk のAI";
const EVERY = 10 * 60_000;

/** 100万トークンあたりのドル。入力・5分の書き込み・1時間の書き込み・読み出し・出力。https://platform.claude.com/docs/en/about-claude/pricing（2026年12月） */
type Price = [number, number, number, number, number];
const PRICES: [RegExp, Price][] = [
  [/^claude-(fable|mythos)-5-2/, [8, 10, 16, 0.2, 40]],
  [/^claude-(fable|mythos)-5-1/, [10, 12.5, 20, 0.25, 50]],
  [/^claude-(fable|mythos)-5(?!-\d(\D|$))/, [10, 12.5, 20, 1, 50]],
  [/^claude-opus-5-[56]/, [4, 5, 8, 0.2, 20]],
  [/^claude-opus-(5(?!-\d(\D|$))|4-[5-8])/, [5, 6.25, 10, 0.5, 25]],
  [/^claude-sonnet-5-[56]/, [2, 2.5, 4, 0.1, 10]],
  [/^claude-sonnet-5(?!-\d(\D|$))/, [2, 2.5, 4, 0.2, 10]],
  [/^claude-sonnet-4/, [3, 3.75, 6, 0.3, 15]],
  [/^claude-haiku-5-5/, [0.1, 0.125, 0.2, 0.01, 0.5]],
  [/^claude-haiku-4-5/, [1, 1.25, 2, 0.1, 5]],
];
interface Tokens { input: number; write5: number; write1: number; read: number; output: number }
/** API料金に換算した額。知らないモデルは null */
export function priceOf(model: string, t: Tokens, fast: boolean, long: boolean): number | null {
  const p = PRICES.find(([re]) => re.test(model))?.[1];
  if (!p) return null;
  const sum = t.input * p[0] + t.write5 * p[1] + t.write1 * p[2] + t.read * p[3] + t.output * p[4];
  // Haiku 5.5 は、入力が10万トークンを超えると5倍になる
  return (sum / 1e6) * (fast ? 2 : 1) * (long && model.startsWith("claude-haiku-5-5") ? 5 : 1);
}

function save(db: Db, id: string, at: string, place: string, model: string, u: Spent) {
  const w = u.cache_creation;
  const write = u.cache_creation_input_tokens ?? 0;
  const write1 = w?.ephemeral_1h_input_tokens ?? 0;
  // 同じ応答は何行にも分かれて、また続きの会話にも写されて出てくる。いちばん進んだものだけを残す
  db.prepare(`INSERT INTO usage_calls (id, at, place, model, fast, input, write5, write1, read, output) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET output = max(output, excluded.output)`)
    .run(id, at, place, model, u.speed === "fast" ? 1 : 0, u.input_tokens ?? 0, write - write1, write1, u.cache_read_input_tokens ?? 0, u.output_tokens ?? 0);
}

/** 作業した場所。使い捨てのフォルダは1つにまとめる */
const placeOf = (folder: string) => (["/tmp/", "/private/", "/var/folders/", `${tmpdir()}/`].some((t) => folder.startsWith(t)) ? "一時フォルダ" : folder);

/** 改行で終わっている行だけを返す。書きかけの最後の行は、次に読む */
async function* lines(path: string, start: number) {
  let rest: Buffer[] = [];
  for await (const chunk of createReadStream(path, { start }) as AsyncIterable<Buffer>) {
    let from = 0;
    for (let to; (to = chunk.indexOf(10, from)) >= 0; from = to + 1) {
      yield Buffer.concat([...rest, chunk.subarray(from, to)]);
      rest = [];
    }
    rest.push(chunk.subarray(from));
  }
}

/** 前に読んだ所の続きから、増えた分だけを数える */
export async function scan(db: Db, root = LOGS) {
  if (!existsSync(root)) return;
  const files = (await readdir(root, { recursive: true })).filter((f) => f.endsWith(".jsonl"));
  const known = new Map((db.prepare("SELECT path, size, place FROM usage_files").all() as { path: string; size: number; place: string | null }[]).map((f) => [f.path, f]));
  for (const name of files) {
    const path = join(root, name);
    const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
    const was = known.get(path);
    if (was && was.size === size) continue;
    let at = was && was.size < size ? was.size : 0;
    let place = was?.place ?? null;
    const rows: Parameters<typeof save>[] = [];
    for await (const line of lines(path, at)) {
      at += line.length + 1;
      if (place && !line.includes('"usage"')) continue; // 会話の本文だけの行
      try {
        const d = JSON.parse(line.toString()) as { type?: string; cwd?: string; timestamp?: string; message?: { id?: string; model?: string; usage?: Spent } };
        if (d.cwd) place ??= placeOf(d.cwd);
        const m = d.message;
        if (d.type === "assistant" && d.timestamp && m?.id && m.usage && m.model?.startsWith("claude-")) rows.push([db, m.id, d.timestamp, place ?? "不明", m.model, m.usage]);
      } catch { /* 壊れた行 */ }
    }
    db.transaction(() => {
      for (const r of rows) save(...r);
      db.prepare("INSERT OR REPLACE INTO usage_files (path, size, place) VALUES (?, ?, ?)").run(path, at, place);
    })();
  }
}

interface RawExtra { is_enabled?: boolean; monthly_limit?: number | null; used_credits?: number | null; currency?: string | null }
/** 額は、ドルならセントのような、通貨のいちばん小さい単位で届く。追加利用をオフにすると、使った後でも届かなくなる */
export function extraOf(e: RawExtra | null | undefined): ExtraUsage | null {
  if (!e) return null;
  const currency = e.currency || "USD";
  const unit = 10 ** (new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2);
  return { enabled: e.is_enabled === true, used: typeof e.used_credits === "number" ? e.used_credits / unit : null, cap: typeof e.monthly_limit === "number" ? e.monthly_limit / unit : null, currency };
}

/** いまの使用率と追加利用を聞く。サブスクリプションでないなど、枠がなければ空 */
function askLimits(): Promise<{ limits: UsageLimit[]; extra: ExtraUsage | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(BIN, ["-p", "/usage", "--safe-mode", "--tools", "", "--strict-mcp-config", "--no-session-persistence", "--output-format", "stream-json", "--verbose"],
      { cwd, stdio: ["ignore", "pipe", "ignore"], timeout: 30_000 });
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (c: string) => { out += c; });
    child.on("error", reject);
    child.on("close", () => {
      for (const line of out.split("\n")) {
        try {
          const d = JSON.parse(line) as { usage_report?: { rate_limits?: { limits?: { kind: string; percent: number; resets_at: string | null }[]; extra_usage?: RawExtra | null } | null } };
          if (!d.usage_report) continue;
          return resolve({ extra: extraOf(d.usage_report.rate_limits?.extra_usage), limits: (d.usage_report.rate_limits?.limits ?? []).filter((l) => l.kind === "session" || l.kind === "weekly_all")
            .map((l) => ({ kind: l.kind as LimitKind, percent: l.percent, resetsAt: l.resets_at })) });
        } catch { /* JSON でない行 */ }
      }
      reject(new Error("claude の /usage から使用率を読めませんでした"));
    });
  });
}

let sampled = { at: 0, limits: [] as UsageLimit[], extra: null as ExtraUsage | null, failed: false };
async function sample(db: Db) {
  try {
    const { limits, extra } = await askLimits();
    sampled = { at: Date.now(), limits, extra, failed: false };
    const put = db.prepare("INSERT INTO usage_limits (at, kind, percent) VALUES (?, ?, ?)");
    for (const l of limits) put.run(new Date(sampled.at).toISOString(), l.kind, l.percent);
    if (extra && extra.used !== null) db.prepare("INSERT INTO usage_extra (at, used, currency) VALUES (?, ?, ?)").run(new Date(sampled.at).toISOString(), extra.used, extra.currency);
    retime(db, (night) => nightReset(limits, night));
  } catch (e) {
    console.error(`利用状況: ${(e as Error).message}`);
    sampled = { ...sampled, at: Date.now(), failed: true };
  }
}
let busy: Promise<void> | null = null;
/** 会話記録と使用率を読み直す。重なったら、先に始まったほうを待つ */
const update = (db: Db, fresh: number) => (busy ??= Promise.all([
  scan(db).catch((e: Error) => console.error(`利用状況: ${e.message}`)),
  Date.now() - sampled.at >= fresh ? sample(db) : null,
]).then(() => {}).finally(() => { busy = null; }));

/** Fork Talk が裏で使った分は会話記録に残らないので、ここで数える。使用率は、動いている間ずっと10分ごとに控える */
export function startUsage(db: Db, watch: boolean) {
  noteSpent((id, model, u) => save(db, id, new Date().toISOString(), OWN, model, u));
  if (!watch) return;
  void update(db, 0);
  setInterval(() => void update(db, 0), EVERY).unref();
}

const WINDOW = 5 * 3600_000;
/** 「その夜」の0時（ISO）。日付が変わっても朝の5時までは、まだ同じ夜とみなす */
export function nightOf(now = new Date()): string {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + (now.getHours() < 5 ? 0 : 1)).toISOString();
}
/**
 * night（その夜の0時）以降で、最初に枠が戻ってから5分後（ISO）。
 * いまの枠が夜より前に戻るなら、続けて使うとみなして5時間ずつ先へ数える。枠を使い始めていなければ、0時にはもう戻っているとみなす。
 * 1週間の枠を使い切っていれば、それが戻るまで待つ
 */
export function nightReset(limits: UsageLimit[], night: string, now = Date.now()): string {
  const floor = Math.max(Date.parse(night), now);
  const resets = (kind: LimitKind, full: boolean) => limits.filter((l) => l.kind === kind && l.resetsAt && (!full || l.percent >= 100)).map((l) => Date.parse(l.resetsAt!)).find((t) => t > now);
  const session = resets("session", false);
  const next = session === undefined ? floor : session + Math.max(0, Math.ceil((floor - session) / WINDOW)) * WINDOW;
  const t = Math.max(next, resets("weekly_all", true) ?? 0);
  return new Date(Math.round(t / 60_000) * 60_000 + AFTER_RESET).toISOString();
}
/** 日時を決めずに予約するときの、始める日時と、その夜。枠を聞けなくても、いまの読みで決めておき、次に聞けたときに直す */
export async function tonight(db: Db): Promise<{ at: string; night: string }> {
  await busy;
  const now = Date.now();
  if (sampled.failed || now - sampled.at >= EVERY || sampled.limits.some((l) => l.resetsAt && Date.parse(l.resetsAt) <= now)) await sample(db);
  const night = nightOf();
  return { at: nightReset(sampled.limits, night), night };
}

export async function usage(db: Db): Promise<Usage> {
  await update(db, 60_000);
  return { limits: sampled.limits, extra: sampled.extra && known(db, sampled.extra), failed: sampled.failed, ...past(db) };
}

interface Total { at: string; used: number; currency: string }
/** 控えた累計。月の途中で0に戻ることはないので、オフの間の「分からない」を0と控えていた頃の行は除く */
function totalsOf(db: Db): Total[] {
  let last: Total | undefined;
  return (db.prepare("SELECT at, used, currency FROM usage_extra ORDER BY at").all() as Total[]).filter((t) => {
    if (t.used === 0 && last && last.used > 0 && last.at.slice(0, 7) === t.at.slice(0, 7)) return false;
    last = t;
    return true;
  });
}
/** いまの額が届かなければ、今月の最後の控えで補う */
export function known(db: Db, extra: ExtraUsage, now = new Date().toISOString()): ExtraUsage {
  if (extra.used !== null) return extra;
  const last = totalsOf(db).at(-1);
  return last && last.at.slice(0, 7) === now.slice(0, 7) ? { ...extra, used: last.used, currency: last.currency } : extra;
}

/** 直近30日の、1時間ごとの集計 */
export function past(db: Db): Pick<Usage, "history" | "extras" | "before" | "hours"> {
  const since = new Date(Date.now() - 31 * 86_400_000).toISOString();
  const rows = db.prepare(`SELECT substr(at, 1, 13) || ':00:00Z' AS hour, place, model, fast, input + write5 + write1 + read > 100000 AS long, count(*) AS calls,
      sum(input) AS input, sum(write5) AS write5, sum(write1) AS write1, sum(read) AS read, sum(output) AS output
    FROM usage_calls WHERE at >= ? GROUP BY 1, 2, 3, 4, 5 ORDER BY 1`).all(since) as (Tokens & { hour: string; place: string; model: string; fast: number; long: number; calls: number })[];
  const hours: UsageHour[] = rows.map((r) => ({
    hour: r.hour, place: r.place, model: r.model, calls: r.calls, tokens: r.input + r.write5 + r.write1 + r.read + r.output, output: r.output,
    cost: priceOf(r.model, r, !!r.fast, !!r.long),
  }));
  const all = totalsOf(db);
  const totals = all.filter((t) => t.at >= since);
  const before = all[0]?.used > 0 ? { at: all[0].at, amount: all[0].used, currency: all[0].currency } : null;
  // 累計の差が、その間に使った分。月が替わると0から数え直される。最初の1回は、いつ使ったか分からないので入れない
  const extras = totals.slice(1).flatMap((t, i) => {
    const was = totals[i];
    const amount = was.currency === t.currency && t.used >= was.used ? t.used - was.used : t.used;
    return amount > 0 ? [{ at: t.at, amount, currency: t.currency }] : [];
  });
  return { hours, extras, before, history: db.prepare("SELECT at, kind, percent FROM usage_limits WHERE at >= ? ORDER BY at").all(since) as Usage["history"] };
}
