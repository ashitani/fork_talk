import { closeSync, existsSync, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { modelIdOf } from "./agent.ts";
import type { Db } from "./db.ts";
import { LOGS } from "./usage.ts";
import type { ChatState } from "../src/types.ts";

/**
 * 長くなった会話の引き継ぎ。ノードはそのままで、裏の Claude Code の会話だけを新しくする。
 * 間が空くと、保存された文脈が切れて丸ごと読み直しになる。文脈のほとんどは前に読んだコードや出力なので、やりとりと控えだけを渡すほうが安い。
 */
/** これより短い会話は、読み直しても、新しく始めるのと変わらない */
const LARGE = 100_000;
/** 文脈が保存されている時間。agent.ts の envFor と合わせる */
const COLD = 5 * 60_000;
const TAIL = 1_000_000;

/** Claude Code が残している、会話の記録。置き場の名前は、リンクをたどった本当の場所から付く */
export const recordOf = (folder: string, session: string) => join(LOGS, (existsSync(folder) ? realpathSync(folder) : folder).replace(/[^A-Za-z0-9]/g, "-"), `${session}.jsonl`);

/** 最後の応答が読んだ文脈の大きさと、その時刻とモデル。記録がなければ null */
function lastCall(file: string): { tokens: number; at: number; model: string } | null {
  let fd: number;
  try { fd = openSync(file, "r"); } catch { return null; }
  try {
    const { size } = fstatSync(fd);
    const tail = Buffer.alloc(Math.min(size, TAIL));
    readSync(fd, tail, 0, tail.length, size - tail.length);
    for (const line of tail.toString("utf8").split("\n").reverse()) {
      if (!line.includes('"usage"')) continue;
      try {
        const e = JSON.parse(line) as { type?: string; isSidechain?: boolean; timestamp: string; message?: { model?: string; usage?: Record<string, number | undefined> } };
        const u = e.message?.usage;
        if (e.type !== "assistant" || e.isSidechain || !u || e.message?.model === "<synthetic>") continue;
        return { tokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), at: Date.parse(e.timestamp), model: e.message?.model ?? "" };
      } catch { /* 途中から読んだ行 */ }
    }
    return null;
  } finally { closeSync(fd); }
}

/** 続きを話すと新しい会話になる見込み。短いか、作業の途中で止まっていれば null */
export function handoverOf(db: Db, nodeId: number, folder: string): ChatState["handover"] {
  const a = db.prepare("SELECT session, keep FROM agents WHERE node_id = ? AND seen > 0 AND unfinished = 0").get(nodeId) as { session: string; keep: number } | undefined;
  const last = a && lastCall(recordOf(folder, a.session));
  if (!last || last.tokens <= LARGE) return null;
  // 保存された文脈はモデルごとなので、変えたあとは間が空いていなくても丸ごと読み直しになる
  const moved = last.model !== "" && !last.model.includes(modelIdOf(db, nodeId).replace(/\[.*$/, ""));
  return { at: new Date(last.at + (moved ? 0 : COLD)).toISOString(), tokens: last.tokens, keep: !!a.keep };
}
/** 次の1回だけ、前の会話のまま続ける */
export const keepOn = (db: Db, nodeId: number, keep: boolean) => void db.prepare("UPDATE agents SET keep = ? WHERE node_id = ?").run(keep ? 1 : 0, nodeId);

/** 要るなら、messageId の発言から新しい会話にする。seen が 0 になるので、次の launch が初めから話す */
export function handOver(db: Db, nodeId: number, folder: string, messageId: number) {
  const h = handoverOf(db, nodeId, folder);
  if (h && !h.keep && Date.parse(h.at) <= Date.now()) db.transaction(() => {
    db.prepare("INSERT INTO handovers (node_id, message_id, session) SELECT node_id, ?, session FROM agents WHERE node_id = ?").run(messageId, nodeId);
    db.prepare("UPDATE agents SET seen = 0 WHERE node_id = ?").run(nodeId);
  })();
  keepOn(db, nodeId, false);
}
/** 新しい会話の始まりになった発言 */
export const handedAt = (db: Db, nodeId: number) => db.prepare("SELECT message_id FROM handovers WHERE node_id = ? ORDER BY id").pluck().all(nodeId) as number[];
/** 前の会話が残した控えと、その記録の場所 */
export function leftBy(db: Db, nodeId: number, folder: string): { memo: string; record: string } | null {
  const h = db.prepare("SELECT h.session, a.memo FROM handovers h JOIN agents a ON a.node_id = h.node_id WHERE h.node_id = ? ORDER BY h.id DESC LIMIT 1").get(nodeId) as { session: string; memo: string } | undefined;
  return h ? { memo: h.memo, record: recordOf(folder, h.session) } : null;
}
export const putMemo = (db: Db, nodeId: number, memo: string) => void db.prepare("UPDATE agents SET memo = ? WHERE node_id = ?").run(memo.slice(0, 2000), nodeId);
