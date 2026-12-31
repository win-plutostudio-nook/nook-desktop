import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./daily.css";

/** The menu of one row, at the pointer or below the button that opened it. */
export function RowPop({
  at,
  label,
  close,
  children,
}: {
  at: { x: number; y: number };
  label: string;
  /** back: return the keyboard to where it was. */
  close: (back: boolean) => void;
  children: ReactNode;
}) {
  const pop = useRef<HTMLDivElement>(null);
  const leave = useRef(close);
  leave.current = close;
  useLayoutEffect(() => {
    const el = pop.current!;
    el.style.left =
      Math.max(6, Math.min(at.x, innerWidth - el.offsetWidth - 6)) + "px";
    el.style.top =
      Math.max(6, Math.min(at.y, innerHeight - el.offsetHeight - 6)) + "px";
    el.querySelector("button")!.focus();
    const outside = (e: Event) => {
      if (!el.contains(e.target as Node)) leave.current(false);
    };
    const away = () => leave.current(false);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("wheel", outside, true);
    window.addEventListener("resize", away);
    window.addEventListener("blur", away);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("wheel", outside, true);
      window.removeEventListener("resize", away);
      window.removeEventListener("blur", away);
    };
  }, [at]);
  return createPortal(
    <div
      ref={pop}
      className="pop dl-menu"
      role="menu"
      aria-label={label}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        // Portals still bubble through React to the row's own shortcuts.
        e.stopPropagation();
        if (e.key === "Escape" || e.key === "Tab") {
          e.preventDefault();
          close(true);
        }
        const step = {
          ArrowUp: -1,
          ArrowLeft: -1,
          ArrowDown: 1,
          ArrowRight: 1,
        }[e.key];
        if (!step) return;
        e.preventDefault();
        const all = [...pop.current!.querySelectorAll("button")];
        const from = all.indexOf(document.activeElement as HTMLButtonElement);
        all[(from + step + all.length) % all.length].focus();
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
