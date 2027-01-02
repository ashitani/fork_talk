import { z } from "zod";
import { askJson } from "./claude.ts";
import * as P from "./prompts.ts";

/**
 * ローマ字で打たれた日本語を見分けて、日本語にする。
 * 判定は字の並びだけで粗く行い、本当にローマ字かどうかは AI に最後に決めてもらう。
 */

/** 日本語の字が一つでもあれば、ローマ字ではない（混ざった文は直さない） */
const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
/** 字・空白・ふつうの句読点だけなら考える。URL・コード・記号の多いものは直さない */
const PLAIN = /^[A-Za-z\s、。,.!?！？'’-]+$/;
/** ローマ字の一つの音。撥音の n、拗音や促音のあとの形も含む（促音は先に畳む） */
const SYLLABLE = /^(?:(?:ch|sh|ts|ky|gy|ny|hy|my|ry|by|py|dy|ty|sy|zy|j|f|v|[bdfghjkmnprstwyz])?[aiueo]|n)+$/;
/** 続けて同じ子音が来る促音（kk → k など）は、一つに畳んでから見る */
const DOUBLED = /([bdfghjkpstzr])\1/g;
/** ローマ字と見なす単語の割合。英語や混ざった文はここで落とす */
const MIN_SHARE = 0.8;

const words = (text: string) => text.toLowerCase().split(/[\s、。,.!?！？]+/).filter(Boolean);
const romajiWord = (w: string) => /^[a-z'’-]+$/.test(w) && SYLLABLE.test(w.replace(/[’'-]/g, "").replace(DOUBLED, "$1").replace(/nn/g, "n"));

/** ローマ字で打たれたらしい文か。ここで true になったものだけ、AI に日本語へ直してもらう */
export function looksRomaji(text: string): boolean {
  if (JAPANESE.test(text) || !PLAIN.test(text)) return false;
  const list = words(text);
  if (!list.length) return false;
  return list.filter(romajiWord).length / list.length >= MIN_SHARE;
}

const Answer = z.object({ romaji: z.boolean(), japanese: z.string() });

/** ローマ字の文を日本語にする。直せなかったとき、英語だったときは、もとの文を返す */
export async function toJapanese(text: string): Promise<string> {
  if (!looksRomaji(text)) return text;
  try {
    const r = await askJson({
      system: P.ROMAJI,
      prompt: `<romaji>\n${text}\n</romaji>`,
      effort: "low",
    }, Answer);
    return r.romaji && r.japanese.trim() ? r.japanese.trim() : text;
  } catch (e) {
    // 直せなくても、話すこと自体は止めない。もとの文のまま続ける
    console.error(`ローマ字の変換: ${(e as Error).message}`);
    return text;
  }
}
