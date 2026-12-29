import { useEffect, useRef, type ReactNode } from "react";

export function Dialog({ title, submit, danger, onSubmit, onClose, children }: {
  title: string; submit: string; danger?: boolean;
  /** true を返したら閉じる */
  onSubmit: (data: FormData) => Promise<boolean>;
  onClose: () => void; children?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current!.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="dialog-title">
      <form onSubmit={async (e) => {
        e.preventDefault();
        if (await onSubmit(new FormData(e.currentTarget))) ref.current?.close();
      }}>
        <h2 id="dialog-title">{title}</h2>
        {children}
        <div className="actions">
          <button type="button" onClick={() => ref.current!.close()}>やめる</button>
          <button className={danger ? "danger" : "primary"}>{submit}</button>
        </div>
      </form>
    </dialog>
  );
}
