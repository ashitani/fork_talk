import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";

const KEY = "fork-talk.composer";
/** 自動で伸びる上限。これより長い文は欄の中でスクロールする */
const GROW = 264;

/**
 * 入力欄の高さ。ふだんは書いた量に合わせて伸び、上端をつまんで決めたらその高さに固定する。
 * 下限と画面に対する上限は style.css の min-height / max-height で決める。
 */
export function useComposerHeight(box: RefObject<HTMLTextAreaElement | null>, scroll: RefObject<HTMLElement | null>, text: string) {
  const [fixed, setFixed] = useState<number | null>(() => Number(localStorage.getItem(KEY)) || null);
  const grip = useRef<{ y: number; h: number } | null>(null);

  useLayoutEffect(() => {
    const el = box.current!;
    const log = scroll.current;
    const atEnd = !!log && log.scrollHeight - log.scrollTop - log.clientHeight < 4;
    const top = el.scrollTop;
    if (fixed === null) {
      el.style.height = "0";
      el.style.height = `${Math.min(GROW, el.scrollHeight + 2)}px`;
    } else el.style.height = `${fixed}px`;
    el.scrollTop = top;
    // 会話の末尾を見ていたなら、欄が伸びても末尾を見せ続ける
    if (atEnd) log.scrollTop = log.scrollHeight;
  }, [box, scroll, text, fixed]);

  const set = (h: number | null) => {
    if (h === null) localStorage.removeItem(KEY);
    else {
      // 下限・上限を超えた分は覚えない。戻すときに空回りしないように
      box.current!.style.height = `${h}px`;
      h = box.current!.offsetHeight;
      localStorage.setItem(KEY, String(h));
    }
    setFixed(h);
  };
  const handle = {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      grip.current = { y: e.clientY, h: box.current!.offsetHeight };
    },
    onPointerMove: (e: PointerEvent) => { if (grip.current && e.clientY !== grip.current.y) set(grip.current.h + grip.current.y - e.clientY); },
    onPointerUp: () => { grip.current = null; },
    onPointerCancel: () => { grip.current = null; },
    onDoubleClick: () => set(null),
    onKeyDown: (e: KeyboardEvent) => {
      const step = { ArrowUp: 24, ArrowDown: -24 }[e.key];
      if (!step) return;
      e.preventDefault();
      set(box.current!.offsetHeight + step);
    },
  };
  return { handle, height: fixed };
}
