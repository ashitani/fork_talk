import { readFileSync } from "node:fs";
import type { Db } from "../server/db.ts";
import { importMap } from "../server/transfer.ts";

/** テスト用の架空のマップ */
export const sample = () => JSON.parse(readFileSync(new URL("./sample.json", import.meta.url), "utf8"));

/** 見本を、操作の履歴がない状態で入れる */
export function seed(db: Db) {
  importMap(db, sample());
  db.exec("DELETE FROM ops");
}
