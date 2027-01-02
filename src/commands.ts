import { z } from "zod";
import type { Hours } from "./hours.ts";
import type { Graph, MapInfo, Waiting } from "./types.ts";

const id = z.number().int().positive();
const title = z.string().trim().min(1, "見出しを入れてください").max(200);
const gist = z.string().trim().max(20000);
const mapTitle = z.string().trim().min(1, "マップ名を入れてください").max(100);
const kind = z.enum(["topic", "claim", "question", "decision"]);

/** 分類に使う短い言葉。頭の # は、付けても付けなくても同じ */
export const TAG_MAX = 30;
const tags = z.array(z.string().transform((t) => t.trim().replace(/^[#＃]\s*/, "").trim()).pipe(z.string().min(1, "タグを入れてください").max(TAG_MAX, `タグは${TAG_MAX}字までです`))).max(10, "タグは1つの作業に10個までです").transform((l) => [...new Set(l)]);

/** 画面からもチャットからも使う編集操作。すべて「元に戻す」の対象になる */
export const Command = z.discriminatedUnion("type", [
  z.object({ type: z.literal("addNode"), mapId: id, parentId: id.nullable(), relation: z.enum(["flow", "branch"]), title, gist, kind,
    /** false なら、親のグループに入れない */ inGroup: z.boolean().optional(), tags: tags.optional() }),
  /** 作業のタグを、渡した顔ぶれに置き換える */
  z.object({ type: z.literal("setTags"), id, tags }),
  /** ほかのマップ toMapId へのリンクを足す。title が空なら、そのマップの名前にする */
  z.object({ type: z.literal("addLink"), mapId: id, parentId: id.nullable(), relation: z.enum(["flow", "branch"]), toMapId: id, title: z.string().trim().max(200), gist, inGroup: z.boolean().optional() }),
  z.object({ type: z.literal("mergeNodes"), id, into: id }),
  /** グループを作る。id があれば、その名前と顔ぶれを置き換える */
  z.object({ type: z.literal("setGroup"), mapId: id, id: id.nullable(), title: z.string().trim().min(1, "グループの名前を入れてください").max(60), nodeIds: z.array(id) }),
  /** 空のグループを、作業やグループの次に置く */
  z.object({ type: z.literal("addGroup"), mapId: id, parentId: id, title: z.string().trim().min(1, "グループの名前を入れてください").max(60) }),
  z.object({ type: z.literal("dropGroup"), id }),
  z.object({ type: z.literal("updateNode"), id, title, gist, kind }),
  z.object({ type: z.literal("setInterest"), id, interest: z.union([z.literal(-1), z.literal(0), z.literal(1)]) }),
  z.object({ type: z.literal("deleteNode"), id }),
  z.object({ type: z.literal("deleteEdge"), id }),
  z.object({ type: z.literal("createMap"), title: mapTitle }),
  z.object({ type: z.literal("renameMap"), id, title: mapTitle }),
  z.object({ type: z.literal("copyMap"), id }),
  z.object({ type: z.literal("deleteMap"), id }),
  z.object({ type: z.literal("splitMap"), nodeId: id, title: mapTitle }),
  z.object({ type: z.literal("moveSubtree"), nodeId: id, mapId: id }),
  z.object({ type: z.literal("reparent"), id, parentId: id.nullable(), relation: z.enum(["flow", "branch"]) }),
  z.object({ type: z.literal("approveGap"), id }),
  z.object({ type: z.literal("dismissGap"), id }),
]);
export type Command = z.infer<typeof Command>;

/** 変更後の画面をそのまま描き直せるだけの状態 */
export interface Snapshot {
  maps: MapInfo[];
  graph: Graph;
  undo: string | null;
  redo: string | null;
  /** 直後に選択すべきノード */
  nodeId: number | null;
  /** 作業の状態や成果物が最後に変わったときの印。api/pulse と比べて、外からの変更に気づく */
  pulse: string;
  /** すべての作業マップの、確認待ちのノード。許可を尋ねているものが先で、それぞれ古い順 */
  waiting: Waiting[];
  /** 確認待ちが1つもないときにだけ、そっと勧める「あとで」の作業 */
  later: { nodeId: number; mapId: number; title: string; reason: string } | null;
  /** いま Claude Code が動いているノード */
  running: { nodeId: number; mapId: number }[];
  /** 時刻が来たらひとりでに進める作業。早い順。日時は ISO */
  resumes: { nodeId: number; mapId: number; at: string }[];
  /** 利用枠の上限に達していれば、戻る日時（ISO） */
  limit: string | null;
  /** 勤務時間。決めていなければ null */
  hours: Hours | null;
  /** 新しい作業フォルダの置き場。ホームは ~ で書く */
  projectsRoot: string;
}
