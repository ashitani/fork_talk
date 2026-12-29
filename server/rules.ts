import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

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
