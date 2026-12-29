import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { RuleDraft } from "../src/types.ts";

/** 本人のルール。会話の言葉が例として入るので、git に入らない data/ に置く */
const file = () => process.env.FORK_TALK_RULES ?? "data/map-rules.md";

/** マップ作りのルール。まだ書き換えていなければ、同梱の初期ルール。ファイルを直接直してもすぐ効くよう、毎回読む */
export function readRules(): string {
  try {
    return readFileSync(file(), "utf8").trim();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return readFileSync(new URL("./map-rules.md", import.meta.url), "utf8").trim();
  }
}

export function writeRules(text: string) {
  mkdirSync(dirname(file()), { recursive: true });
  writeFileSync(file(), `${text.trim()}\n`);
}

/** 行頭の「- 」や前後の空白の違いは無視して比べる */
const bare = (line: string) => line.trim().replace(/^[-・*]\s*/, "");

/** AIの案を整える。元のルールが見つからない書き直しは、新しく足す案にする */
export function tidyDrafts(drafts: RuleDraft[]): RuleDraft[] {
  const now = readRules().split("\n").map(bare);
  return drafts.map(({ replaces, text }) => ({
    replaces: replaces !== null && bare(replaces) && now.includes(bare(replaces)) ? bare(replaces) : null,
    text: bare(text.replace(/\s*\n\s*/g, " ")),
  })).filter((d) => d.text && !now.includes(d.text));
}

/** 案をルールに入れる。確認の間に元のルールが消えていたら、足すだけにする */
export function applyDrafts(drafts: RuleDraft[]) {
  const lines = readRules().split("\n");
  for (const d of drafts) {
    const i = d.replaces === null ? -1 : lines.findIndex((l) => bare(l) === d.replaces);
    if (i < 0) lines.push(`- ${d.text}`);
    else lines[i] = `- ${d.text}`;
  }
  writeRules(lines.join("\n"));
}
