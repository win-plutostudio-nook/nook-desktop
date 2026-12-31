import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ChevronDown,
  Paperclip,
  PenLine,
  Pin,
  Search,
  SearchX,
} from "lucide-react";
import { drag as windowDrag } from "./storage";
import {
  dayStart,
  localDay,
  monthDay,
  time,
  type Note,
  type Props,
} from "./model";
import NoteEditor from "./NoteEditor";
import NoteReader, { Stamp } from "./NoteReader";
import { digest, excerpt } from "./noteDigest";
import { plain, visible } from "./checklist";
import { setQuickRefs } from "./access";
import { pick, t } from "./i18n";
import "./notes.css";

function tags(body: string) {
  return [
    ...new Set(
      Array.from(
        body.matchAll(/(?:^|[\s，。！？、])#([\p{L}\p{N}_/-]+)/gu),
        (m) => m[1],
      ),
    ),
  ];
}

export default function Notes(props: Props) {
  const { data, update, now, focusId, go } = props;
  const [query, search] = useState("");
  const [tag, filter] = useState("");
  const [days, period] = useState(0);
  const [selected, select] = useState("");
  const [editing, edit] = useState("");
  const [reading, read] = useState<Note>();
  const [round, renew] = useState(0);
  const [chase, aim] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const notes = data.notes.filter((n) => !n.deleted);
  const labels = new Set(notes.flatMap((n) => tags(n.body)));
  const needle = query.trim().toLowerCase();
  const filtered = !!(needle || tag || days);
  const shown = notes
    .filter(
      (n) =>
        (!days || n.created >= dayStart(now, 1 - days)) &&
        (!tag || tags(n.body).includes(tag)) &&
        (n.title?.toLowerCase().includes(needle) ||
          plain(n.body).toLowerCase().includes(needle) ||
          n.files.some((f) => f.name.toLowerCase().includes(needle))),
    )
    .sort(
      (a, b) => Number(b.pinned) - Number(a.pinned) || b.created - a.created,
    );
  // A note being edited stays put even when it no longer matches the filters.
  const active =
    notes.find((n) => n.id === editing) ??
    shown.find((n) => n.id === selected) ??
    shown[0];
  const activeId = active?.id;

  // The note on the page is what a quick question is about.
  useEffect(
    () =>
      activeId ? setQuickRefs([{ kind: "note", id: activeId }]) : undefined,
    [activeId],
  );

  // Reading and editing the same note share a scroll position.
  const place = useRef(0);
  const placed = useRef(activeId);
  if (placed.current !== activeId) {
    placed.current = activeId;
    place.current = 0;
  }

  function reset() {
    search("");
    filter("");
    period(0);
  }
  function show(id: string) {
    select(id);
    edit("");
  }
  function write(id: string) {
    select(id);
    edit(id);
  }
  function change(id: string, fn: (n: Note) => void) {
    update((d) => {
      const n = d.notes.find((n) => n.id === id);
      if (n) fn(n);
    });
  }
  function remove(id: string) {
    const at = shown.findIndex((n) => n.id === id);
    show((shown[at + 1] ?? shown[at - 1])?.id ?? "");
    change(id, (n) => {
      n.deleted = Date.now();
    });
    aim((x) => x + 1);
  }

  // Settle on a real note, so later arrivals don't replace the one being read.
  useEffect(() => {
    if (activeId && !notes.some((n) => n.id === selected)) select(activeId);
  });
  useEffect(() => {
    if (!focusId) return;
    reset();
    show(focusId);
    read(undefined);
    renew((x) => x + 1);
    aim((x) => x + 1);
    // Consumed, so jumping to the same note again still arrives here.
    go("notes");
  }, [focusId]);

  const row = () =>
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]');
  useLayoutEffect(() => {
    row()?.scrollIntoView({ block: "nearest" });
  }, [activeId]);
  useEffect(() => {
    if (chase) row()?.focus();
  }, [chase]);

  // Rows glide to their new place when notes are added, pinned or removed.
  const tops = useRef<Map<string, number>>(undefined);
  useLayoutEffect(() => {
    const el = list.current!;
    const before = tops.current;
    const after = new Map<string, number>();
    const rows = Array.from(el.querySelectorAll<HTMLElement>(".nn-row"));
    for (const row of rows) after.set(row.dataset.id!, row.offsetTop);
    tops.current = after;
    if (!before || matchMedia("(prefers-reduced-motion: reduce)").matches)
      return;
    const start = el.scrollTop;
    const end = start + el.clientHeight;
    const easing = "cubic-bezier(0.22, 0.75, 0.28, 1)";
    for (const row of rows) {
      const from = before.get(row.dataset.id!);
      const to = after.get(row.dataset.id!)!;
      if (from === to || to > end || to + row.offsetHeight < start) continue;
      if (from === undefined || Math.abs(from - to) > el.clientHeight)
        row.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: 220,
          easing,
        });
      else
        row.animate(
          [{ transform: `translateY(${from - to}px)` }, { transform: "none" }],
          { duration: 220, easing },
        );
    }
  }, [shown.map((n) => n.id).join()]);

  return (
    <div className="nn-page">
      <aside className="nn-side">
        <div className="page-head" {...windowDrag}>
          <h1 {...windowDrag}>{pick("随记", "Notes")}</h1>
        </div>
        <NoteEditor
          key={round}
          update={update}
          toast={props.toast}
          finish={(quiet, id) => {
            if (quiet) return;
            reset();
            show(id);
          }}
        />
        <div className="nn-tools">
          <label className="field nn-search">
            <Search size={15} />
            <input
              type="search"
              aria-label={t("搜索随记")}
              value={query}
              placeholder={t("搜索随记")}
              onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.nativeEvent.isComposing ||
                  (e.key !== "ArrowDown" && e.key !== "Enter")
                )
                  return;
                e.preventDefault();
                row()?.focus();
              }}
            />
          </label>
          <label className="pick">
            <select
              className="field"
              aria-label={t("时间筛选")}
              value={days}
              onChange={(e) => period(+e.target.value)}
            >
              <option value={0}>{t("全部时间")}</option>
              <option value={1}>{t("今天")}</option>
              <option value={7}>{t("近 7 天")}</option>
              <option value={30}>{t("近 30 天")}</option>
            </select>
            <ChevronDown size={13} />
          </label>
        </div>
        {(labels.size > 0 || tag) && (
          <div className="nn-tags">
            <button aria-pressed={!tag} onClick={() => filter("")}>
              {t("全部")}
            </button>
            {Array.from(labels).map((label) => (
              <button
                key={label}
                title={"#" + label}
                aria-pressed={tag === label}
                onClick={() => filter(tag === label ? "" : label)}
              >
                #{label}
              </button>
            ))}
          </div>
        )}
        <div
          className="nn-list"
          ref={list}
          role="listbox"
          aria-label={pick("随记", "Notes")}
          onKeyDown={(e) => {
            if (!active || e.ctrlKey || e.metaKey || e.altKey) return;
            const at = shown.findIndex((n) => n.id === activeId);
            if (at < 0) return;
            if (e.key === "Enter") {
              e.preventDefault();
              write(active.id);
              return;
            }
            const last = shown.length - 1;
            const to = {
              ArrowDown: Math.min(at + 1, last),
              ArrowUp: Math.max(at - 1, 0),
              Home: 0,
              End: last,
            }[e.key];
            if (to === undefined) return;
            e.preventDefault();
            show(shown[to].id);
            aim((x) => x + 1);
          }}
        >
          {shown.map((n) => {
            const page = visible(n);
            const brief = excerpt(page, needle);
            return (
              <button
                key={n.id}
                data-id={n.id}
                className={brief ? "nn-row" : "nn-row solo"}
                role="option"
                aria-selected={n.id === activeId}
                tabIndex={n.id === activeId ? 0 : -1}
                onClick={(e) => {
                  // WebKit doesn't focus buttons on click; arrows need it.
                  e.currentTarget.focus({ preventScroll: true });
                  show(n.id);
                }}
                onDoubleClick={() => write(n.id)}
              >
                <span className="nn-name">
                  <Hit text={digest(page).name} needle={needle} />
                </span>
                <span className="nn-when">
                  {n.pinned && <Pin size={12} aria-label={t("置顶")} />}
                  <time dateTime={new Date(n.created).toISOString()}>
                    {when(n.created, now)}
                  </time>
                </span>
                {brief && (
                  <span className="nn-brief">
                    <Hit text={brief} needle={needle} />
                  </span>
                )}
                {n.files.length > 0 && (
                  <Paperclip
                    className="nn-clip"
                    size={12}
                    aria-label={t("附件")}
                  />
                )}
              </button>
            );
          })}
          {!shown.length && filtered && (
            <button className="nn-reset" onClick={reset}>
              {t("清除筛选")}
            </button>
          )}
        </div>
      </aside>
      <section className="panel nn-pane" aria-label={t("随记")}>
        {!active ? (
          <div className="nn-blank" aria-hidden {...windowDrag}>
            {filtered ? <SearchX /> : <PenLine />}
          </div>
        ) : editing === active.id ? (
          <div className="nn-edit" key={active.id}>
            <header className="nn-bar" {...windowDrag}>
              <Stamp at={active.created} now={now} />
            </header>
            <NoteEditor
              update={update}
              toast={props.toast}
              source={active}
              place={place}
              finish={(_, __, keyed) => {
                edit("");
                if (keyed) aim((x) => x + 1);
              }}
            />
          </div>
        ) : (
          <NoteReader
            key={active.id}
            p={props}
            n={active}
            place={place}
            read={() => {
              select(active.id);
              read(active);
            }}
            edit={() => write(active.id)}
            pin={() => {
              select(active.id);
              change(active.id, (n) => {
                n.pinned = !n.pinned;
              });
            }}
            remove={() => remove(active.id)}
          />
        )}
      </section>
      {reading && (
        <NoteEditor
          update={update}
          toast={props.toast}
          source={reading}
          reading
          finish={() => read(undefined)}
        />
      )}
    </div>
  );
}

function when(at: number, now: number) {
  const day = localDay(at);
  return day === localDay(now)
    ? time(at)
    : day === localDay(dayStart(now, -1))
      ? t("昨天")
      : monthDay(at, now);
}

function Hit({ text, needle }: { text: string; needle: string }) {
  const at = needle ? text.toLowerCase().indexOf(needle) : -1;
  if (at < 0) return text;
  const end = at + needle.length;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, end)}</mark>
      {text.slice(end)}
    </>
  );
}
