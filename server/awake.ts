import { spawn, type ChildProcess } from "node:child_process";
import type { Db } from "./db.ts";
import { askingNodes } from "./permit.ts";
import { reservations } from "./resume.ts";
import { runningNodes } from "./work.ts";

/** これより先の予約のためには、起こしておかない */
const AHEAD = 12 * 3600_000;
/** 動いている作業か、近い予約があるか。過ぎた予約は順番待ちなので数える */
export const needsAwake = (working: number, at: string[], now = Date.now()) => working > 0 || at.some((t) => Date.parse(t) - now <= AHEAD);

let holder: ChildProcess | null = null;
/** 眠ると予約の時刻が来ても始められないので、要る間だけ Mac のスリープを抑える。画面は消えてよい */
export function keepAwake(db: Db) {
  if (process.platform !== "darwin") return;
  // 許可を待って止まっているだけのものは、朝まで進まないので数えない
  const need = needsAwake(runningNodes(db).length - askingNodes().length, reservations(db).map((r) => r.at));
  if (need && !holder) {
    // -s は電源につないでいる間だけ効く。-w で、サーバーが落ちたときも一緒に終わる
    const child = holder = spawn("caffeinate", ["-i", "-s", "-w", String(process.pid)], { stdio: "ignore" });
    const gone = () => { if (holder === child) holder = null; };
    child.on("error", gone).on("exit", gone).unref();
  } else if (!need && holder) {
    holder.kill();
    holder = null;
  }
}
