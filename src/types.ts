export type NodeKind = "topic" | "claim" | "question" | "decision";
/** 注目度。1 注目 / 0 ふつう / -1 微妙。付けたものだけが意味を持つ */
export type Interest = -1 | 0 | 1;
/** original: 元の会話 / bridge: 隙間の補完 / ai: AIの分岐 / manual: 手で追加 */
export type Origin = "original" | "bridge" | "ai" | "manual";
/** merge（合流）は作業マップだけ。ほかの枝の終わりから、それを受ける作業へ引く */
export type EdgeKind = "flow" | "branch" | "merge";
/** 樹形（上から下）・一覧（字下げ）・横（左から右） */
export type Direction = "vertical" | "list" | "horizontal";

/** 作業マップのノードの状態。「完了」「保留」「あとで」にできるのは本人だけ */
export const STATUS = { todo: "未着手", doing: "作業中", review: "確認待ち", stopped: "停止中", held: "保留", later: "あとで", done: "完了" } as const;
export type Status = keyof typeof STATUS;
export interface Work {
  status: Status;
  /** 停止した理由や、何を待っているか */
  reason: string;
  /** 最後に変えた人と日時（UTC）。まだ変えていなければ空 */
  by: string; at: string;
}
/** 成果物の場所。実体は持たない */
export interface Artifact { id: number; nodeId: number; place: string; note: string; by: string; at: string }
/** 本人を待っている作業。asking は許可を尋ねているもの。at は待ち始めた日時（UTC）、reason は添えてあれば理由 */
export interface Waiting { nodeId: number; mapId: number; title: string; mapTitle: string; at: string; asking: boolean; reason: string }
/** 作業マップの進み具合 */
export interface Progress { mapId: number; total: number; doing: number; review: number; stopped: number; done: number }
/** 元の地図に出す1行 */
export function progressText(p: Progress): string {
  if (p.total && p.done === p.total) return "完成";
  const parts = [p.done + p.doing + p.review + p.stopped ? `製作中 ${p.done}/${p.total}` : `未着手 0/${p.total}`];
  if (p.review) parts.push(`確認待ち${p.review}件`);
  if (p.stopped) parts.push(`停止中${p.stopped}件`);
  return parts.join("・");
}

export interface MapInfo {
  id: number; title: string; nodeCount: number;
  /** 最後に話すか作業が進んだ日時（UTC） */
  at: string;
  /** 作業マップなら、その進み具合。会話マップなら null */
  progress: Progress | null;
  /** 優先するマップか */
  priority: boolean;
}
/** 優先にできるマップの数 */
export const PRIORITY_MAX = 3;
/** 作業マップの置き場と、元になった会話マップのノード */
export interface Project { folder: string; origin: { nodeId: number; mapId: number; title: string } | null }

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
  /** 作業マップの作業なら、その状態 */
  work: Work | null;
  /** このノードの成果物。作業マップへの扉なら、その先の成果物 */
  artifacts: Artifact[];
  /** 作業マップの完成の姿なら自分のマップの、作業マップへの扉ならその先の進み具合 */
  progress: Progress | null;
  /** Claude Code が動いている。扉と完成の姿では、作業マップのどこかで */
  running: boolean | "ask";
  /** ひとりでに進め始める予約があれば、その日時（ISO） */
  resumeAt: string | null;
  /** 入っているグループ。作業マップだけ */
  groupId: number | null;
  /** 分類のためのタグ。いくつでも付けられ、並べ方や線には関わらない。作業マップだけ */
  tags: string[];
  /** グループの始まりと終わりの丸。線をつなぐためだけのノードで、title はグループの名前 */
  gate: "head" | "tail" | null;
  /** ほかのマップへのリンクなら、その先。リンクは作業でも話題でもなく、状態も会話も持たない。progress と running は、先のマップのもの */
  link: Link | null;
}
/** リンクの先のマップ。消されていれば mapId は null */
export interface Link { mapId: number | null; title: string; nodeCount: number }

/** 作業をフェーズなどでまとめる枠。作業マップだけにある */
export interface Group { id: number; title: string }

/** 受け取ったばかりの頼みごと。近い作業があればその会話へ続け、なければ新しい作業にする。行き先で始まると消える */
export interface Intake {
  id: number;
  /** 本人が書いた見出し。一覧の入力欄から頼んだときは空 */
  title: string; text: string;
  /** 続ける作業。まだ探しているか、探せなかったら null */
  nodeId: number | null; reason: string;
  /** 探せなかった理由。なければ空 */
  error: string;
  /** 予約した開始時刻（ISO）。予約しなければ null */
  startAt: string | null;
}

export interface GraphEdge { id: number; fromId: number; toId: number; kind: EdgeKind; label: string }

/** つながりの飛びを埋める橋渡しの候補 */
export interface Gap { id: number; fromId: number; toId: number; title: string; gist: string; reason: string }

export interface Graph { map: MapInfo; nodes: GraphNode[]; edges: GraphEdge[]; gaps: Gap[]; groups: Group[]; project: Project | null;
  /** 行き先の決まっていない頼みごと。作業マップだけ */ intakes: Intake[];
  /** このマップへのリンクがある、ほかのマップのノード */
  linkedFrom: { nodeId: number; mapId: number; mapTitle: string }[] }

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
/** Claude Code が、していいか尋ねていること。detail は実際に動くコマンドなどの全文で、note は Claude Code が付けた説明 */
export interface PermitAsk { key: string; tool: string; detail: string; note: string }
/** 作業マップの Claude Code に使うモデル。standard か、Claude Code が返した名前（sonnet、claude-opus-5-5 など） */
export type Model = string;
/** old は、Claude Code が一覧の奥にしまっている以前のモデル */
export interface ModelChoice { id: Model; name: string; old: boolean }
/** いまのアカウントで使えるモデル。standard は、標準が指すモデルの名前 */
export interface ModelList { standard: string; models: ModelChoice[] }

export interface ChatState {
  /** 作業マップで、次の発言から使うモデル */
  model: Model;
  messages: Message[];
  /** 返答を作っている途中なら、そこまでの文章 */
  partial: string | null;
  /** 答え始めた時刻（ミリ秒）。答えていなければ null */
  since: number | null;
  /** 最後の返事に添えた誘い。次に何か話すと消える */
  suggestion: Suggestion | null;
  /** 確認を待っているルールの案。なければ空 */
  ruleDrafts: RuleDraft[];
  /** 答えを待っている許可の問い合わせ */
  asks: PermitAsk[];
  /** 最後の返事の間に、自動判定が断った操作 */
  denied: Omit<PermitAsk, "key">[];
  /** ひとりでに答え始める予約があれば、その日時（ISO） */
  resumeAt: string | null;
  /** その予約が、日時を決めずに夜へまかせたものか */
  nightly: boolean;
  /** 利用枠の上限に達していれば、戻る日時（ISO） */
  limit: string | null;
  /** 長くなった会話。at（ISO）を過ぎて話すと、裏では新しい会話で始める。keep なら前の会話のまま続ける */
  handover: { at: string; tokens: number; keep: boolean } | null;
  /** 新しい会話の始まりになった発言の番号 */
  handed: number[];
}

/** 作業マップを作る前の下書き。folder は置き場に作るフォルダの名前 */
export interface ProjectDraft { title: string; gist: string; folder: string; requirements: { title: string; gist: string }[] }
/** 作業マップで、抜けている作業を探してほしいときに送る言葉 */
export const MISSING = "抜けている作業を探して";
/** 作業を足して、そのまま進めてもらうときに送る言葉 */
export const startText = (title: string, gist: string) => `この作業を進めて。\n\n${[title, gist].filter(Boolean).join("\n")}`;

export type LimitKind = "session" | "weekly_all";
export interface UsageLimit { kind: LimitKind; percent: number; resetsAt: string | null }
/** 枠を超えて使い、別に請求される分。used は今月の累計で、分からなければ null。cap は月の上限で、なければ null */
export interface ExtraUsage { enabled: boolean; used: number | null; cap: number | null; currency: string }
/** ある1時間に、あるフォルダとモデルで使った量。cost はAPI料金に換算したドルで、単価を知らないモデルでは null */
export interface UsageHour { hour: string; place: string; model: string; calls: number; tokens: number; output: number; cost: number | null }
export interface Usage {
  limits: UsageLimit[]; /** いまの使用率を聞けなかった */ failed: boolean;
  /** 追加利用のないアカウントや、聞けていない間は null */ extra: ExtraUsage | null;
  history: { at: string; kind: LimitKind; percent: number }[];
  /** 追加利用が増えた分。at は増えたと分かった日時 */ extras: { at: string; amount: number; currency: string }[];
  /** 控え始めたときに、もう使っていた分。いつ使ったかは分からない */ before: { at: string; amount: number; currency: string } | null;
  hours: UsageHour[];
}
