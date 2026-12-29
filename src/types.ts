export type NodeKind = "topic" | "claim" | "question" | "decision";
/** original: 元の会話 / bridge: 隙間の補完 / ai: AIの分岐 / manual: 手で追加 */
export type Origin = "original" | "bridge" | "ai" | "manual";
export type EdgeKind = "flow" | "branch" | "merge";
/** 樹形（上から下）・一覧（字下げ）・横（左から右） */
export type Direction = "vertical" | "list" | "horizontal";

export interface MapInfo { id: number; title: string; nodeCount: number }

export interface GraphNode {
  id: number;
  mapId: number;
  title: string;
  /** 「転用」「未解決」など、見出しから分離した役割 */
  role: string | null;
  label: string;
  gist: string;
  body: string;
  kind: NodeKind;
  level: number;
  origin: Origin;
  /** このノードで本人が話した回数 */
  talks: number;
}

export interface GraphEdge { id: number; fromId: number; toId: number; kind: EdgeKind; label: string }

/** 章。頭のノードだけを持ち、配下は「次の章の頭に当たるまでの子孫」として決まる */
export interface Chapter { id: number; headId: number; badge: string }

/** つながりの飛びを埋める橋渡しの候補 */
export interface Gap { id: number; fromId: number; toId: number; title: string; label: string; gist: string; body: string; reason: string }

export interface Graph { map: MapInfo; nodes: GraphNode[]; edges: GraphEdge[]; chapters: Chapter[]; gaps: Gap[] }

export interface Message { id: number; role: "user" | "assistant"; text: string }
export interface SplitProposal { id: number; title: string; gist: string; body: string }
export interface ChatState {
  messages: Message[];
  /** 返答を作っている途中なら、そこまでの文章 */
  partial: string | null;
  proposal: SplitProposal | null;
}
