import type { Command, Snapshot } from "../commands.ts";
import type { Hours } from "../hours.ts";
import type { ChatState, Model, ModelList, ProjectDraft, Status, Usage } from "../types.ts";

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
  /** 直リンクのノードと、そのマップ */
  loadNode: (nodeId: number) => request(`/api/state?node=${nodeId}`),
  run: (command: Command) => request("/api/commands", command),
  /** 作業を足し、そのノードの Claude Code に進めてもらう。startAt（ISO）があれば、その時刻から */
  addAndStart: (command: Command, startAt: string | null, model: Model) => request("/api/work/add", { command, startAt, model }),
  /** 近い作業を探し、あればその会話へ、なければ新しい作業として始めてもらう */
  request: (i: { mapId: number; title: string; text: string; parentId: number | null; relation: "flow" | "branch"; inGroup: boolean; startAt: string | null; nightly?: boolean; model: Model }) => request("/api/intake", i),
  decideIntake: (id: number, to: "new" | "again" | "drop") => request("/api/intake/decide", { id, to }),
  /** 夜、枠が戻ってから答えてもらう */
  reserve: (nodeId: number, text: string) => request<ChatState>("/api/chat/reserve", { nodeId, text }),
  keep: (nodeId: number, keep: boolean) => request<ChatState>("/api/chat/keep", { nodeId, keep }),
  /** 次の発言から使うモデルを選ぶ */
  pickModel: (nodeId: number, model: Model) => request<ChatState>("/api/chat/model", { nodeId, model }),
  /** 予約の日時（ISO）を変える。null なら、夜にまかせる */
  moveReservation: (nodeId: number, at: string | null) => request<ChatState>("/api/work/reserve", { nodeId, at }),
  unreserve: (nodeId: number) => request<ChatState>("/api/work/unreserve", { nodeId }),
  saveHours: (hours: Hours | null) => request<object>("/api/hours", { hours }),
  setPriority: (mapId: number, on: boolean) => request<object>("/api/maps/priority", { mapId, on }),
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
  models: () => request<ModelList>("/api/models"),
  usage: () => request<Usage>("/api/usage"),
  pulse: () => request<{ at: string }>("/api/pulse"),
  draftProject: (nodeId: number | null, wish: string) => request<ProjectDraft>("/api/project/draft", { nodeId, wish }),
  createProject: (p: Omit<ProjectDraft, "folder"> & { nodeId: number | null; folder: { create: string; root: string } | { use: string } }) => request("/api/project", p),
  showFolder: (nodeId: number) => request<object>("/api/project/show", { nodeId }),
  setStatus: (nodeId: number, status: Status, reason: string) => request("/api/work/status", { nodeId, status, reason }),
  addArtifact: (nodeId: number, place: string, note: string) => request("/api/work/artifact", { nodeId, place, note }),
  dropArtifact: (id: number) => request("/api/work/artifact/drop", { id }),
  showArtifact: (id: number) => request<object>("/api/work/artifact/show", { id }),
  chat: (nodeId: number) => request<ChatState>(`/api/chat?node=${nodeId}`),
  permit: (key: string, allow: boolean) => request<object>("/api/permit", { key, allow }),
  stop: (nodeId: number) => request<object>("/api/chat/stop", { nodeId }),
  /** 返答を受け取りながら on を呼ぶ */
  async say(nodeId: number, text: string | null, on: (e: { delta?: string; done?: true }) => void) {
    const reader = (await send("/api/chat", { nodeId, text })).body!.pipeThrough(new TextDecoderStream()).getReader();
    let rest = "";
    let over = false;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) { if (over) return; throw new Error("つながりが切れました"); }
      const lines = (rest + value).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        const e = JSON.parse(line) as { delta?: string; done?: true; error?: string };
        if (e.error) throw new Error(e.error);
        over ||= e.done === true;
        on(e);
      }
    }
  },
};
