import type { Command, Snapshot } from "../commands.ts";
import type { ChatState } from "../types.ts";

async function send(url: string, body?: unknown): Promise<Response> {
  const res = await fetch(url, body === undefined ? undefined : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }).catch(() => { throw new Error("サーバーに接続できません。起動しているか確かめてください"); });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `通信に失敗しました (${res.status})`);
  }
  return res;
}
const request = async <T = Snapshot>(url: string, body?: unknown) => (await send(url, body)).json() as Promise<T>;

export const api = {
  load: (mapId: number | null) => request(`/api/state${mapId ? `?map=${mapId}` : ""}`),
  run: (command: Command) => request("/api/commands", command),
  undo: () => request("/api/undo", {}),
  redo: () => request("/api/redo", {}),
  summarize: (nodeId: number, title: boolean) => request("/api/gist", { nodeId, title }),
  /** 会話が進んでいれば、サーバーが要旨を書き直す */
  refreshGist: (nodeId: number) => request<{ changed: boolean }>("/api/gist/refresh", { nodeId }),
  restoreGist: (nodeId: number) => request("/api/gist/restore", { nodeId }),
  branch: (nodeId: number, instruction: string) => request("/api/branch", { nodeId, instruction }),
  gaps: (mapId: number) => request("/api/gaps", { mapId }),
  rules: () => request<{ text: string }>("/api/rules"),
  saveRules: (text: string) => request<{ text: string }>("/api/rules", { text }),
  decideRules: (nodeId: number, accept: boolean) => request<ChatState>("/api/rules/decide", { nodeId, accept }),
  importMap: (data: unknown) => request("/api/import", data),
  chat: (nodeId: number) => request<ChatState>(`/api/chat?node=${nodeId}`),
  stop: (nodeId: number) => request<object>("/api/chat/stop", { nodeId }),
  /** 返答を受け取りながら on を呼ぶ */
  async say(nodeId: number, text: string | null, on: (e: { delta?: string; done?: true }) => void) {
    const reader = (await send("/api/chat", { nodeId, text })).body!.pipeThrough(new TextDecoderStream()).getReader();
    let rest = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      const lines = (rest + value).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        const e = JSON.parse(line) as { delta?: string; done?: true; error?: string };
        if (e.error) throw new Error(e.error);
        on(e);
      }
    }
  },
};
