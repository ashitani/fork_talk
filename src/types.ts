export type NodeKind = "topic" | "claim" | "question" | "decision";
/** 注目度。1 注目 / 0 ふつう / -1 微妙。付けたものだけが意味を持つ */
export type Interest = -1 | 0 | 1;
/** original: 元の会話 / bridge: 隙間の補完 / ai: AIの分岐 / manual: 手で追加 */
export type Origin = "original" | "bridge" | "ai" | "manual";
export type EdgeKind = "flow" | "branch";
/** 樹形（上から下）・一覧（字下げ）・横（左から右） */
export type Direction = "vertical" | "list" | "horizontal";

export interface MapInfo { id: number; title: string; nodeCount: number }

export interface GraphNode {
  id: number;
  mapId: number;
  title: string;
  /** 「転用」「未解決」など、見出しから分離した役割 */
  role: string | null;
  gist: string;
  kind: NodeKind;
  level: number;
  origin: Origin;
  interest: Interest;
  /** いまの要旨が、自動で書き直したままのもの。前の要旨に戻せる */
  renewed: boolean;
  /** このノードで本人が話した回数 */
  talks: number;
}

export interface GraphEdge { id: number; fromId: number; toId: number; kind: EdgeKind; label: string }

/** つながりの飛びを埋める橋渡しの候補 */
export interface Gap { id: number; fromId: number; toId: number; title: string; gist: string; reason: string }

export interface Graph { map: MapInfo; nodes: GraphNode[]; edges: GraphEdge[]; gaps: Gap[] }

export interface Message { id: number; role: "user" | "assistant"; text: string }
/** 話を広げてほしいときに送る言葉。ボタンも誘いも同じものを使う */
export const WIDEN = "広げて";
/** 注目したノードどうしの、次の一手。ボタンの名前と、送る言葉の終わり */
export const COMPARE = [["見比べる", "を見比べて"], ["組み合わせる", "を組み合わせて"], ["1つに絞る", "から1つに絞って"]] as const;
export const compareText = (titles: string[], end: string) => `${COMPARE_HEAD}${titles.map((t) => `「${t}」`).join("")}${end}`;
export const COMPARE_HEAD = "注目した";

/** 返事の下に添える、次の一手の誘い。split は並んだ選択肢をノードに分ける、widen は煮詰まった話を広げる */
export type Suggestion = { kind: "split"; items: string[] } | { kind: "widen" };
/** マップ作りのルールの案。replaces は書き直す元のルールで、null なら新しく足す */
export interface RuleDraft { replaces: string | null; text: string }
export interface ChatState {
  messages: Message[];
  /** 返答を作っている途中なら、そこまでの文章 */
  partial: string | null;
  /** 最後の返事に添えた誘い。次に何か話すと消える */
  suggestion: Suggestion | null;
  /** 確認を待っているルールの案。なければ空 */
  ruleDrafts: RuleDraft[];
}
