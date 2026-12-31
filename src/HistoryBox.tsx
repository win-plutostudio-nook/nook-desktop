import { useStore, trashedChats, loadList, sync } from "./ai/store";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { RotateCcw, Search } from "lucide-react";
import { Modal } from "./Content";
import { Detail } from "./Dialogs";
import { n, t } from "./i18n";
import {
  areas,
  localDay,
  move,
  stages,
  type Area,
  type Props,
  type Task,
} from "./model";
import "./history.css";

const headingHeight = 32;
const rowHeight = 56;
type Day = { date: string; top: number; tasks: Task[] };

function groupDays(tasks: Task[], query: string, area: Area | "") {
  const needle = query.trim().toLowerCase();
  const days: Day[] = [];
  let height = 0;
  for (const task of tasks) {
    if (area && task.area !== area) continue;
    if (
      needle &&
      !task.title.toLowerCase().includes(needle) &&
      !task.body.toLowerCase().includes(needle) &&
      !task.files.some((f) => f.name.toLowerCase().includes(needle))
    )
      continue;
    const date = localDay(task.archived!);
    if (days.at(-1)?.date !== date) {
      days.push({ date, top: height, tasks: [] });
      height += headingHeight;
    }
    days.at(-1)!.tasks.push(task);
    height += rowHeight;
  }
  return { days, height };
}

// Skip offscreen dates as well as offscreen rows within a very long day.
function visibleDays(days: Day[], start: number, end: number) {
  let lo = 0,
    hi = days.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (days[mid].top <= start) lo = mid + 1;
    else hi = mid;
  }
  const first = Math.max(0, lo - 1);
  let last = first;
  while (last < days.length && days[last].top < end) last++;
  return days.slice(first, last);
}

function ArchiveList({
  tasks,
  open,
  restore,
}: {
  tasks: Task[];
  open: (id: string) => void;
  restore: (id: string) => void;
}) {
  const [query, search] = useState("");
  const [area, filter] = useState<Area | "">("");
  const { days, height } = useMemo(
    () => groupDays(tasks, query, area),
    [tasks, query, area],
  );
  const viewport = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState(0);
  const [size, resize] = useState(0);
  useLayoutEffect(() => {
    const el = viewport.current!;
    const observer = new ResizeObserver(() => resize(el.clientHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    viewport.current!.scrollTop = 0;
    setScroll(0);
  }, [query, area]);
  const top = Math.min(scroll, Math.max(0, height - size));
  const start = top - 4 * rowHeight;
  const end = top + size + 4 * rowHeight;
  return (
    <>
      <div className="row archive-tools">
        <label className="field archive-search">
          <Search size={16} />
          <input
            type="search"
            aria-label={t("搜索归档")}
            placeholder={t("搜索归档")}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <div className="tabbed" role="group" aria-label={t("筛选区域")}>
          {(["", "work", "life"] as const).map((value) => (
            <button
              key={value}
              aria-pressed={area === value}
              onClick={() => filter(value)}
            >
              {t(value ? areas[value] : "全部")}
            </button>
          ))}
        </div>
      </div>
      <div
        className="history-list"
        ref={viewport}
        tabIndex={0}
        aria-label={t("归档")}
        onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
      >
        {!days.length && (
          <small>{t(tasks.length ? "没有匹配项" : "暂无记录")}</small>
        )}
        <div className="archive-window" style={{ height }}>
          {visibleDays(days, start, end).map((day) => {
            const offset = day.top + headingHeight;
            const first = Math.max(0, Math.floor((start - offset) / rowHeight));
            const last = Math.max(0, Math.ceil((end - offset) / rowHeight));
            return (
              <section
                key={day.date}
                style={{
                  top: day.top,
                  height: headingHeight + rowHeight * day.tasks.length,
                }}
              >
                <h3 style={{ height: headingHeight }}>
                  {day.date}
                  <span>{day.tasks.length}</span>
                </h3>
                <div style={{ paddingTop: first * rowHeight }}>
                  {day.tasks.slice(first, last).map((task) => (
                    <div
                      className="result archive-entry"
                      key={task.id}
                      style={{ height: rowHeight }}
                    >
                      <button
                        className="archive-title"
                        title={task.title}
                        onClick={() => open(task.id)}
                      >
                        <span>{task.title}</span>
                        <small>
                          {t(areas[task.area])} · {t(stages[task.stage])}
                        </small>
                      </button>
                      <button
                        className="subtle"
                        onClick={() => restore(task.id)}
                      >
                        <RotateCcw size={15} />
                        {t("回到待办")}
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </>
  );
}

export function HistoryBox(p: Props & { close: () => void }) {
  useStore();
  useEffect(() => {
    sync();
    void loadList().catch(() => {});
  }, []);
  const [detail, open] = useState<string>();
  const d = p.data;
  const deleted = useMemo(
    () =>
      [
        ...d.tasks,
        ...d.notes,
        ...d.boards,
        ...d.schedule,
        ...d.loans,
        ...d.daily,
      ]
        .filter((e) => e.deleted)
        .sort((a, b) => b.deleted! - a.deleted!),
    [d.tasks, d.notes, d.boards, d.schedule, d.loans, d.daily],
  );
  const past = useMemo(
    () =>
      d.tasks
        .filter((e) => e.archived && !e.deleted)
        .sort((a, b) => b.archived! - a.archived!),
    [d.tasks],
  );
  const task = detail && past.find((e) => e.id === detail);
  function recover(id: string) {
    p.update((data) => {
      const row = data.tasks.find((t) => t.id === id);
      if (row?.archived && !row.deleted) move(row, "todo");
    });
  }
  return (
    <>
      <Modal title={t("历史")} close={p.close}>
        <div className="row history-tabs">
          <div className="tabbed">
            <button aria-pressed="true">
              {t("归档")} {past.length}
            </button>
            <button onClick={() => p.go("trash")}>
              {t("回收站")} {deleted.length + trashedChats().length}
            </button>
          </div>
        </div>
        <ArchiveList tasks={past} open={open} restore={recover} />
      </Modal>
      {task && <Detail {...p} t={task} close={() => open(undefined)} />}
    </>
  );
}
