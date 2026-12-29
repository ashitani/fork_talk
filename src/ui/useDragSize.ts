import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";

/**
 * 上端か左端をつまんで大きさを変える。決めた大きさはブラウザに覚え、ダブルクリックで既定（null）に戻す。
 * 大きさは CSS のプロパティ prop に渡す。下限と上限は style.css で決める。
 */
export function useDragSize(target: RefObject<HTMLElement | null>, axis: "x" | "y", prop: string, key: string) {
  const [size, setSize] = useState<number | null>(() => Number(localStorage.getItem(key)) || null);
  const grip = useRef<{ at: number; size: number } | null>(null);
  const measure = () => (axis === "x" ? target.current!.offsetWidth : target.current!.offsetHeight);
  const at = (e: PointerEvent) => (axis === "x" ? e.clientX : e.clientY);

  useLayoutEffect(() => {
    if (size === null) target.current!.style.removeProperty(prop);
    else target.current!.style.setProperty(prop, `${size}px`);
  }, [target, prop, size]);

  const set = (next: number | null) => {
    if (next === null) localStorage.removeItem(key);
    else {
      // 下限・上限を超えた分は覚えない。戻すときに空回りしないように
      target.current!.style.setProperty(prop, `${next}px`);
      next = measure();
      localStorage.setItem(key, String(next));
    }
    setSize(next);
  };
  const handle = {
    role: "separator",
    "aria-orientation": axis === "x" ? "vertical" : "horizontal",
    "aria-valuenow": size ?? undefined,
    tabIndex: 0,
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      grip.current = { at: at(e), size: measure() };
    },
    onPointerMove: (e: PointerEvent) => { if (grip.current && at(e) !== grip.current.at) set(grip.current.size + grip.current.at - at(e)); },
    onPointerUp: () => { grip.current = null; },
    onPointerCancel: () => { grip.current = null; },
    onDoubleClick: () => set(null),
    onKeyDown: (e: KeyboardEvent) => {
      const step = e.key === (axis === "x" ? "ArrowLeft" : "ArrowUp") ? 24 : e.key === (axis === "x" ? "ArrowRight" : "ArrowDown") ? -24 : 0;
      if (!step) return;
      e.preventDefault();
      set(measure() + step);
    },
  } as const;
  return { size, handle };
}
