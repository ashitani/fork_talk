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

/** 「②転用：履歴…」を 章番号・役割・見出し に分ける */
export function splitTitle(raw: string): { badge: string | null; role: string | null; title: string } {
  let title = raw.trim();
  let badge: string | null = null;
  const num = title.match(/^[①-⑳]/);
  if (num) {
    badge = num[0];
    title = title.slice(1).trim();
  }
  let role: string | null = null;
  const prefix = title.match(PREFIX);
  if (prefix && title.length > prefix[0].length) {
    role = prefix[1];
    title = title.slice(prefix[0].length);
  }
  if (!badge && role === "結論") badge = "結";
  return { badge, role, title };
}

export function convertMuse(data: MuseExport) {
  const chapters: { headId: number }[] = [];
  const nodes = data.nodes.map((n) => {
    const { badge, role, title } = splitTitle(n.title);
    if (badge) chapters.push({ headId: n.id });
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
  const edges = data.edges.map((e) => ({ ...e, kind: e.kind as EdgeKind }));
  const map = data.maps.find((m) => m.id === data.currentMapId) ?? data.maps[0];
  return { title: map.title, nodes, edges, chapters };
}
