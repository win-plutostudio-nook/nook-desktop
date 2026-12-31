import { useEffect, useState, type MouseEvent } from "react";
import { Archive, ListChecks, Trash2, X } from "lucide-react";
import { setQuickRefs } from "./access";
import type { Task, Update, Props } from "./model";
import { pick, t } from "./i18n";

export function useSelection(
  rows: Task[],
  update: Update,
  toast: Props["toast"],
) {
  const [selection, set] = useState<string[]>();
  const [anchor, mark] = useState("");
  const active = selection !== undefined;
  const selected = rows.filter((r) => selection?.includes(r.id));
  const n = selected.length;
  const ids = new Set(selected.map((x) => x.id));
  const chosen = selected.map((x) => x.id).join();
  // The quick window starts from what is selected here.
  useEffect(() => {
    if (chosen)
      return setQuickRefs(
        chosen.split(",").map((id) => ({ kind: "task", id })),
      );
  }, [chosen]);
  function click(e: MouseEvent, id: string) {
    if (!active && !e.ctrlKey && !e.metaKey) return false;
    const from = rows.findIndex((x) => x.id === anchor);
    const to = rows.findIndex((x) => x.id === id);
    if (e.shiftKey && from >= 0)
      for (const x of rows.slice(Math.min(from, to), Math.max(from, to) + 1))
        ids.add(x.id);
    else {
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      mark(id);
    }
    set([...ids]);
    return true;
  }
  useEffect(() => {
    if (!active) return;
    function onKey(e: KeyboardEvent) {
      if (
        document.querySelector("dialog[open]") ||
        (e.target as HTMLElement).matches("input,textarea")
      )
        return;
      if (e.key === "Escape") set(undefined);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        set(rows.map((x) => x.id));
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [active, rows]);
  function apply(archive: boolean) {
    const now = Date.now();
    update((d) => {
      for (const item of d.tasks)
        if (ids.has(item.id) && !item.deleted && !item.archived) {
          if (archive) {
            if (item.stage === "done") item.archived = now;
          } else item.deleted = now;
        }
    });
    toast((archive ? t("已归档") : t("移至回收站")) + " · " + n);
    set(undefined);
  }
  const title = pick("多选", "Select tasks");
  const all = n > 0 && n === rows.length;
  const controls = (
    <>
      <button
        className="icon"
        title={title}
        aria-label={title}
        aria-pressed={active}
        onClick={() => set(active ? undefined : [])}
      >
        <ListChecks size={19} />
      </button>
      {active && (
        <div className="pop bulk-bar" role="toolbar" aria-label={title}>
          <b>{pick("已选 " + n, n + " selected")}</b>
          <button
            className="subtle"
            onClick={() => set(all ? [] : rows.map((x) => x.id))}
          >
            {all ? pick("取消全选", "Clear") : pick("全选", "Select all")}
          </button>
          {rows.some((x) => x.stage === "done") && (
            <button
              className="subtle"
              disabled={!n || selected.some((x) => x.stage !== "done")}
              onClick={() => apply(true)}
            >
              <Archive size={16} />
              {t("归档")}
            </button>
          )}
          <button
            className="subtle danger"
            disabled={!n}
            onClick={() => apply(false)}
          >
            <Trash2 size={16} />
            {t("移至回收站")}
          </button>
          <button
            className="icon"
            title={t("取消")}
            onClick={() => set(undefined)}
          >
            <X size={17} />
          </button>
        </div>
      )}
    </>
  );
  return {
    active,
    click,
    controls,
    reset: () => set(undefined),
    checked: (id: string) => ids.has(id),
  };
}
export type Selection = ReturnType<typeof useSelection>;
