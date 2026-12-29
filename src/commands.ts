import { z } from "zod";
import type { Graph, MapInfo } from "./types.ts";

const id = z.number().int().positive();
const title = z.string().trim().min(1, "見出しを入れてください").max(200);
const mapTitle = z.string().trim().min(1, "マップ名を入れてください").max(100);
const kind = z.enum(["topic", "claim", "question", "decision"]);

/** 画面からも、のちの全体チャットからも使う編集操作。すべて「元に戻す」の対象になる */
export const Command = z.discriminatedUnion("type", [
  z.object({ type: z.literal("addNode"), mapId: id, parentId: id.nullable(), relation: z.enum(["flow", "branch"]), title, body: z.string().max(20000), kind }),
  z.object({ type: z.literal("updateNode"), id, title, label: z.string().trim().max(100), gist: z.string().trim().max(500), body: z.string().max(20000), kind }),
  z.object({ type: z.literal("deleteNode"), id }),
  z.object({ type: z.literal("addMerge"), fromId: id, toId: id, label: z.string().trim().max(20) }),
  z.object({ type: z.literal("deleteMerge"), id }),
  z.object({ type: z.literal("setChapter"), nodeId: id, on: z.boolean() }),
  z.object({ type: z.literal("createMap"), title: mapTitle }),
  z.object({ type: z.literal("renameMap"), id, title: mapTitle }),
  z.object({ type: z.literal("deleteMap"), id }),
  z.object({ type: z.literal("splitMap"), nodeId: id, title: mapTitle }),
  z.object({ type: z.literal("moveSubtree"), nodeId: id, mapId: id }),
  z.object({ type: z.literal("reparent"), id, parentId: id.nullable(), relation: z.enum(["flow", "branch"]) }),
  z.object({ type: z.literal("approveSplit"), id }),
  z.object({ type: z.literal("dismissSplit"), id }),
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
}
