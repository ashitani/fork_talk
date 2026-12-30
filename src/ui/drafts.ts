/** 送っていない書きかけ。チャットごとに持ち、ページを開き直しても残す */
const memory = new Map<string, string>();
const keyOf = (nodeId: number) => `fork-talk.draft.node${nodeId}`;

export function readDraft(nodeId: number): string {
  const key = keyOf(nodeId);
  try { return memory.get(key) ?? localStorage.getItem(key) ?? ""; } catch { return memory.get(key) ?? ""; }
}
export function keepDraft(nodeId: number, text: string) {
  const key = keyOf(nodeId);
  memory.set(key, text);
  try { if (text) localStorage.setItem(key, text); else localStorage.removeItem(key); } catch { /* 開いている間は memory に残る */ }
}
