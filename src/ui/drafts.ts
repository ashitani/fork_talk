import type { Target } from "./api.ts";

/** 送っていない書きかけ。チャットごとに持ち、ページを開き直しても残す */
const memory = new Map<string, string>();
const keyOf = (t: Target) => `fork-talk.draft.${"nodeId" in t ? `node${t.nodeId}` : `map${t.mapId}`}`;

export function readDraft(t: Target): string {
  const key = keyOf(t);
  try { return memory.get(key) ?? localStorage.getItem(key) ?? ""; } catch { return memory.get(key) ?? ""; }
}
export function keepDraft(t: Target, text: string) {
  const key = keyOf(t);
  memory.set(key, text);
  try { if (text) localStorage.setItem(key, text); else localStorage.removeItem(key); } catch { /* 開いている間は memory に残る */ }
}
