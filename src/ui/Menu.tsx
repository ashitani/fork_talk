import { useEffect, useRef, type ReactNode } from "react";

/** 押すと開く操作の一覧。選ぶか、外を押すか、Esc で閉じる */
export function Menu({ name, icon, children }: { name: string; icon: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const shut = () => { if (ref.current) ref.current.open = false; };
  useEffect(() => {
    const press = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) shut(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") shut(); };
    window.addEventListener("pointerdown", press);
    window.addEventListener("keydown", key);
    return () => { window.removeEventListener("pointerdown", press); window.removeEventListener("keydown", key); };
  }, []);
  return (
    <details className="menu" ref={ref}>
      <summary aria-label={name} title={name}>{icon}</summary>
      <div className="menu-items" onClick={(e) => { if ((e.target as HTMLElement).closest("button, a")) shut(); }} onChange={shut}>{children}</div>
    </details>
  );
}
