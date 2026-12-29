import { useLayoutEffect, type RefObject } from "react";
import { useDragSize } from "./useDragSize.ts";

/** 自動で伸びる上限。これより長い文は欄の中でスクロールする */
const GROW = 264;

/** 入力欄の高さ。ふだんは書いた量に合わせて伸び、上端をつまんで決めたらその高さに固定する */
export function useComposerHeight(box: RefObject<HTMLTextAreaElement | null>, scroll: RefObject<HTMLElement | null>, text: string) {
  const { size, handle } = useDragSize(box, "y", "height", "fork-talk.composer");
  useLayoutEffect(() => {
    const el = box.current!;
    const log = scroll.current;
    const atEnd = !!log && log.scrollHeight - log.scrollTop - log.clientHeight < 4;
    const top = el.scrollTop;
    if (size === null) {
      el.style.height = "0";
      el.style.height = `${Math.min(GROW, el.scrollHeight + 2)}px`;
    }
    el.scrollTop = top;
    // 会話の末尾を見ていたなら、欄が伸びても末尾を見せ続ける
    if (atEnd) log.scrollTop = log.scrollHeight;
  }, [box, scroll, text, size]);
  return handle;
}
