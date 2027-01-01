import { drag } from "./storage";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AudioLines,
  ListChecks,
  CircleCheck,
  StickyNote,
  Presentation,
  CalendarDays,
  HandCoins,
  MessagesSquare,
  Search,
  RotateCcw,
  Trash2,
} from "lucide-react";
import {
  loadList,
  purgeChats,
  restoreChat,
  searchTrash,
  sync,
  trashedChats,
  useStore,
} from "./ai/store";
import { pick } from "./i18n";
import { cleanTrash } from "./logic";
import { localDay, type Props } from "./model";
import type { Meeting } from "./meetingTypes";
import "./trash.css";

const icons = {
  tasks: CircleCheck,
  daily: ListChecks,
  notes: StickyNote,
  boards: Presentation,
  schedule: CalendarDays,
  meetings: AudioLines,
  loans: HandCoins,
  chats: MessagesSquare,
};
type Kind = keyof typeof icons;
type Row = {
  kind: Kind;
  id: string;
  title: string;
  deleted: number;
  text?: string;
};
const keyOf = (r: Row) => r.kind + r.id + "-" + r.deleted;
const day = 86400000;

export default function Trash({ data, now, update, toast }: Props) {
  useStore();
  const chats = trashedChats();
  const days = data.settings.trashDays;
  const [filter, setFilter] = useState<Kind | "all">("all");
  const [query, setQuery] = useState("");
  const [armed, arm] = useState("");
  const [saving, save] = useState(false);
  const [failure, fail] = useState(false);
  const [retry, reload] = useState(0);
  const [hits, setHits] = useState<Set<string>>();
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const labels = {
    all: pick("全部", "All"),
    tasks: pick("任务", "Tasks"),
    daily: pick("清单", "Daily lists"),
    notes: pick("随记", "Notes"),
    boards: pick("白板", "Boards"),
    schedule: pick("日历", "Calendar"),
    meetings: pick("会议", "Meetings"),
    loans: pick("还款", "Repayments"),
    chats: pick("AI 对话", "AI chats"),
  };
  const remove = pick("永久删除", "Delete permanently");
  useEffect(() => {
    sync();
    fail(false);
    void loadList().catch(() => fail(true));
  }, [retry]);
  useEffect(() => {
    setHits(undefined);
    if (!query.trim() || !chats.length) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      void searchTrash(query, abort.signal)
        .then((rows) => {
          if (!abort.signal.aborted) setHits(new Set(rows.map((m) => m.id)));
        })
        .catch(() => {
          if (!abort.signal.aborted) fail(true);
        });
    }, 160);
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [query, chats]);
  const rows = useMemo(() => {
    const out: Row[] = [];
    for (const kind of ["tasks", "notes", "boards"] as const) {
      for (const row of data[kind]) {
        if (!row.deleted) continue;
        const title =
          "name" in row
            ? row.name
            : row.title?.trim() ||
              row.body.trim().split("\n")[0] ||
              pick("随记", "Note");
        const text =
          "body" in row
            ? [row.body, ...row.files.map((f) => f.name)].join(" ")
            : "";
        out.push({ kind, id: row.id, deleted: row.deleted, title, text });
      }
    }
    for (const row of data.schedule)
      if (row.deleted)
        out.push({
          kind: "schedule",
          id: row.id,
          deleted: row.deleted,
          title: row.title,
          text: [row.body, row.day].join(" "),
        });
    for (const row of data.meetings)
      if (row.deleted)
        out.push({
          kind: "meetings",
          id: row.id,
          deleted: row.deleted,
          title: row.title || pick("未命名会议", "Untitled meeting"),
          text: [row.summary, ...row.lines.map((l) => l.text)].join(" "),
        });
    for (const row of data.loans)
      if (row.deleted)
        out.push({
          kind: "loans",
          id: row.id,
          deleted: row.deleted,
          title: [row.platform, row.title].filter(Boolean).join(" · "),
          text: row.body,
        });
    for (const row of data.daily) {
      if (row.deleted)
        out.push({
          kind: "daily",
          id: row.id,
          deleted: row.deleted,
          title: row.title + " · " + row.day,
        });
    }
    for (const row of chats)
      out.push({
        ...row,
        kind: "chats",
        title: row.title || pick("新对话", "New chat"),
      });
    return out.sort((a, b) => b.deleted - a.deleted);
  }, [data, chats]);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = rows.filter(
    (r) =>
      (r.kind === "chats" && hits?.has(r.id)) ||
      words.every((w) =>
        (r.title + " " + (r.text ?? "")).toLowerCase().includes(w),
      ),
  );
  const visible = found.filter((r) => filter === "all" || filter === r.kind);
  function reset() {
    arm("");
    list.current?.scrollTo(0, 0);
  }
  function focus(index: number, selector = "button") {
    requestAnimationFrame(() => {
      const children = list.current?.children;
      const row = children?.[Math.min(index, children.length - 1)];
      (
        row?.querySelector<HTMLButtonElement>(selector) ?? search.current
      )?.focus();
    });
  }
  async function change(r: Row, index: number, purge: boolean) {
    if (saving) return;
    const { kind, id, deleted } = r;
    try {
      if (kind === "chats") {
        save(true);
        if (purge) await purgeChats([id], deleted);
        else await restoreChat(id, deleted);
      } else
        update((d) => {
          const row = d[kind].find((m) => m.id === id && m.deleted === deleted);
          if (!row) return;
          if (purge) cleanTrash(d, new Set([id]));
          else {
            delete row.deleted;
            if (kind === "meetings") (row as Meeting).updated = Date.now();
          }
        });
      arm("");
      toast(
        purge
          ? pick("已永久删除", "Deleted permanently")
          : pick("已恢复", "Restored"),
      );
      focus(index);
    } catch {
      toast(pick("操作失败，请重试", "Couldn’t save. Try again."));
    } finally {
      save(false);
    }
  }
  return (
    <section className="trash-page">
      <div className="page-head" {...drag}>
        <h1 {...drag}>{pick("回收站", "Trash")}</h1>
        <small>
          {days
            ? pick(
                "保留 " + days + " 天",
                "Kept for " + days + (days === 1 ? " day" : " days"),
              )
            : pick("永不清理", "Kept indefinitely")}
        </small>
      </div>
      <div className="panel trash-panel">
        <div className="trash-tools">
          <label className="field">
            <Search size={16} />
            <input
              ref={search}
              type="search"
              placeholder={pick("搜索回收站", "Search trash")}
              aria-label={pick("搜索回收站", "Search trash")}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                reset();
              }}
            />
          </label>
          <div className="tabbed">
            {(Object.keys(labels) as (keyof typeof labels)[])
              .filter(
                (kind) =>
                  kind === "all" ||
                  kind === filter ||
                  rows.some((r) => r.kind === kind),
              )
              .map((kind) => (
                <button
                  key={kind}
                  aria-pressed={filter === kind}
                  onClick={() => {
                    setFilter(kind);
                    reset();
                  }}
                >
                  {labels[kind]}{" "}
                  {kind === "all"
                    ? found.length
                    : found.filter((r) => r.kind === kind).length}
                </button>
              ))}
          </div>
        </div>
        {failure && (
          <div role="alert">
            {pick("无法读取对话", "Couldn’t load chats")}{" "}
            <button className="subtle" onClick={() => reload((n) => n + 1)}>
              {pick("重试", "Retry")}
            </button>
          </div>
        )}
        <div className="trash-list" ref={list}>
          {!visible.length && (
            <small role="status">
              {rows.length
                ? pick("没有匹配项", "No matches")
                : pick("回收站为空", "Trash is empty")}
            </small>
          )}
          {visible.map((r, index) => {
            const Icon = icons[r.kind],
              key = keyOf(r);
            const left = Math.max(
              1,
              Math.min(days, Math.ceil((r.deleted + days * day - now) / day)),
            );
            function cancel() {
              arm("");
              focus(index, ".icon");
            }
            return (
              <div
                className="result"
                key={key}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && armed === key) {
                    e.stopPropagation();
                    cancel();
                  }
                }}
              >
                <div title={labels[r.kind]}>
                  <Icon size={17} aria-label={labels[r.kind]} />
                </div>
                <span title={r.title}>{r.title}</span>
                <small>{localDay(r.deleted)}</small>
                {!!days && (
                  <small className={left === 1 ? "danger" : ""}>
                    {pick(
                      "剩 " + left + " 天",
                      left === 1 ? "1 day left" : left + " days left",
                    )}
                  </small>
                )}
                <div className="trash-actions">
                  {armed === key ? (
                    <>
                      <strong>
                        {pick("永久删除？", "Delete permanently?")}
                      </strong>
                      <button
                        className="subtle"
                        disabled={saving}
                        onClick={cancel}
                      >
                        {pick("取消", "Cancel")}
                      </button>
                      <button
                        className="subtle danger"
                        disabled={saving}
                        onClick={() => void change(r, index, true)}
                      >
                        {pick("删除", "Delete")}
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        className="subtle"
                        disabled={saving}
                        onClick={() => void change(r, index, false)}
                      >
                        <RotateCcw size={15} />
                        {pick("恢复", "Restore")}
                      </button>
                      <button
                        className="icon"
                        title={remove}
                        aria-label={remove}
                        disabled={saving}
                        onClick={() => {
                          arm(key);
                          focus(index);
                        }}
                      >
                        <Trash2 size={16} />
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
