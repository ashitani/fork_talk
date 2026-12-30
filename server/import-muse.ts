import type { EdgeKind, NodeKind, Origin } from "../src/types.ts";

/** Muse 版 getgraph の出力のうち、取り込みに使う部分 */
export interface MuseExport {
  currentMapId: number;
  maps: { id: number; title: string }[];
  nodes: {
    id: number; title: string; label: string; gist: string; body: string;
    kind: string; level: number; origin: string;
  }[];
  edges: { id: number; fromId: number; toId: number; kind: string; label: string }[];
}

const PREFIX = /^([^：:「」。、]{1,10})[：:]\s*/;

/** 「②転用：履歴…」から番号を外し、役割と見出しに分ける */
export function splitTitle(raw: string): { role: string | null; title: string } {
  let title = raw.trim().replace(/^[①-⑳]\s*/, "");
  let role: string | null = null;
  const prefix = title.match(PREFIX);
  if (prefix && title.length > prefix[0].length) {
    role = prefix[1];
    title = title.slice(prefix[0].length);
  }
  return { role, title };
}

export function convertMuse(data: MuseExport) {
  const nodes = data.nodes.map((n) => {
    const { role, title } = splitTitle(n.title);
    const kind = n.kind as NodeKind;
    return {
      id: n.id,
      level: n.level,
      kind,
      origin: n.origin as Origin,
      title: splitTitle(n.label).title || title,
      gist: n.gist || n.body,
      // 種類タグ「結論」と二重に出さない
      role: kind === "decision" && role === "結論" ? null : role,
    };
  });
  const edges = data.edges.filter((e) => e.kind !== "merge").map((e) => ({ ...e, kind: e.kind as EdgeKind }));
  const map = data.maps.find((m) => m.id === data.currentMapId) ?? data.maps[0];
  return { title: map.title, nodes, edges };
}
