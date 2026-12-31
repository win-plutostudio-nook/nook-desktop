import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { receive } from "./checklist";
import {
  ArrowLeft,
  ArrowRight,
  Briefcase,
  Check,
  ChevronDown,
  CornerDownRight,
  Ellipsis,
  History,
  Leaf,
  ListTodo,
  Pencil,
  Plus,
  Trash2,
  Undo2,
} from "lucide-react";
import { Modal } from "./Content";
import { RowPop } from "./RowPop";
// Explicit extension: on macOS and Windows "./daily" would find this file.
import { addDaily, convertDaily, lines, moveDaily } from "./dailyList";
import { current, pick, t } from "./i18n";
import {
  dayStart,
  localDay,
  monthDay,
  note,
  type Area,
  type DailyItem,
  type Data,
  type Props,
} from "./model";
import "./daily.css";

// The Markdown parser comes along only when an item goes to a note.
const NotePicker = lazy(() => import("./NotePicker"));

type Draft = { day: string; text: string };
type Menu = { id: string; x: number; y: number; from?: HTMLElement };
type Target = { day: string; before?: string };
type Touched = Pick<Data, "daily" | "tasks" | "notes">;
type Undo = { text: string; before: Touched; after?: Touched };
const touched = ["daily", "tasks", "notes"] as const;

// Unsent text survives a visit to another page, along with the day it is for.
const kept: (Draft | undefined)[] = [];

const dayAt = (delta: number) => localDay(dayStart(Date.now(), delta));
// Noon keeps the date right wherever midnight is skipped by a clock change.
const stamp = (day: string) => new Date(day + "T12:00").getTime();
const waiting = (item: DailyItem) =>
  !item.deleted && !item.forwarded && !item.converted;
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const composing = (e: KeyboardEvent) =>
  e.nativeEvent.isComposing || e.keyCode === 229;

function weekday(day: string) {
  const date = new Date(stamp(day));
  return current() === "zh"
    ? "周" + "日一二三四五六"[date.getDay()]
    : date.toLocaleDateString("en-US", { weekday: "short" });
}
function dayName(day: string) {
  return day === dayAt(0)
    ? pick("今天", "today")
    : day === dayAt(1)
      ? pick("明天", "tomorrow")
      : day === dayAt(-1)
        ? pick("昨天", "yesterday")
        : monthDay(stamp(day), Date.now());
}
export function Daily(p: Props) {
  const root = useRef<HTMLElement>(null);
  const [, wake] = useState(0);
  const today = dayAt(0);
  const tomorrow = dayAt(1);
  const yesterday = dayAt(-1);
  const [open, disclose] = useState(false);
  const [past, showPast] = useState(false);
  const [menu, setMenu] = useState<Menu>();
  const [edit, setEdit] = useState<{ id: string; text: string }>();
  const [drag, setDrag] = useState<string>();
  const [target, setTarget] = useState<Target>();
  const [undo, setUndo] = useState<Undo>();
  const [listing, list] = useState<DailyItem>();
  const { daily, tasks, notes } = p.data;

  useEffect(() => {
    const timer = setTimeout(
      () => wake((n) => n + 1),
      dayStart(Date.now(), 1) - Date.now() + 50,
    );
    return () => clearTimeout(timer);
  }, [today, p.now]);

  function rows(day: string) {
    const items = daily.filter((i) => i.day === day && waiting(i));
    return {
      open: items.filter((i) => !i.done),
      done: items.filter((i) => i.done).sort((a, b) => a.done! - b.done!),
    };
  }
  const lists = [today, tomorrow].map((day) => ({ day, ...rows(day) }));
  const late = rows(yesterday).open;
  const menuItem = daily.find((i) => i.id === menu?.id && waiting(i));

  /* 位移动画：同列上下滑动，跨列从侧面进入 */
  const places = useRef<Map<string, { list: number; top: number }>>(undefined);
  const shownDay = useRef(today);
  const struck = useRef(false);
  useLayoutEffect(() => {
    const before = places.current;
    const now = new Map<string, { list: number; top: number }>();
    const still = !before || calm();
    // A finished row is struck out where it stands, then sinks.
    const delay = struck.current ? 150 : 0;
    struck.current = false;
    const easing = "cubic-bezier(0.22, 0.75, 0.28, 1)";
    root.current!.querySelectorAll(".dl-list").forEach((el, list) => {
      for (const row of el.querySelectorAll<HTMLElement>(".dl-row")) {
        const id = row.dataset.id!;
        const top = row.offsetTop;
        now.set(id, { list, top });
        if (still) continue;
        const was = before.get(id);
        if (was?.list === list && was.top === top) continue;
        const from =
          was?.list === list
            ? { transform: `translateY(${was.top - top}px)` }
            : {
                opacity: 0,
                transform: was
                  ? `translateX(${was.list > list ? 20 : -20}px)`
                  : "translateY(-5px)",
              };
        row.animate([from, {}], {
          duration: 240,
          delay: was?.list === list ? delay : 0,
          easing,
          fill: "backwards",
        });
      }
    });
    places.current = now;
    if (shownDay.current !== today) {
      shownDay.current = today;
      disclose(false);
      setMenu(undefined);
      setUndo(undefined);
      if (!still)
        for (const el of root.current!.querySelectorAll(".dl-head time"))
          el.animate([{ opacity: 0, transform: "translateX(14px)" }, {}], {
            duration: 420,
            easing,
          });
    }
  });

  // Undo is offered only while nothing else has touched the same records.
  useEffect(() => {
    if (!undo || daily === undo.before.daily) return;
    if (!undo.after) setUndo({ ...undo, after: { daily, tasks, notes } });
    else if (touched.some((k) => undo.after![k] !== p.data[k]))
      setUndo(undefined);
  }, [undo, daily, tasks, notes]);
  useEffect(() => {
    if (!undo?.after) return;
    const timer = setTimeout(() => setUndo(undefined), 7000);
    return () => clearTimeout(timer);
  }, [undo]);
  function act(text: string, fn: (d: Data) => void) {
    setUndo({ text, before: { daily, tasks, notes } });
    p.update(fn);
  }
  function revert({ before, after }: Undo) {
    setUndo(undefined);
    const latest = p.readData?.() ?? p.data;
    if (!after || touched.some((k) => latest[k] !== after[k])) return;
    p.update((d) => {
      d.daily = before.daily;
      if (after.tasks !== before.tasks) d.tasks = before.tasks;
      if (after.notes !== before.notes) d.notes = before.notes;
    });
  }

  // Focus follows a row once it has been drawn in its new place.
  const pending = useRef<{ id?: string; part: string }>(undefined);
  function focusRow(id: string | undefined, part = ".dl-title") {
    pending.current = { id, part };
  }
  useLayoutEffect(() => {
    const next = pending.current;
    if (!next) return;
    pending.current = undefined;
    const row = [
      ...root.current!.querySelectorAll<HTMLElement>(".dl-row"),
    ].find((el) => el.dataset.id === next.id);
    (
      row?.querySelector<HTMLElement>(next.part) ??
      root.current!.querySelector<HTMLElement>(".dl-add input")
    )?.focus();
  });
  const neighbour = (id: string) => {
    const all = lists.flatMap((l) => [...l.open, ...l.done]);
    const at = all.findIndex((i) => i.id === id);
    return (all[at + 1] ?? all[at - 1])?.id;
  };
  const change = (id: string, fn: (item: DailyItem) => void) =>
    p.update((d) => {
      const item = d.daily.find((i) => i.id === id);
      if (item) fn(item);
    });
  function check(item: DailyItem, e: MouseEvent) {
    struck.current = true;
    change(item.id, (i) => {
      if (i.done) delete i.done;
      else i.done = Date.now();
    });
    if (!e.detail) focusRow(item.id, ".dl-check");
  }
  function send(item: DailyItem, day: string, keyboard: boolean) {
    const next = neighbour(item.id);
    act(
      day === today
        ? pick("已移到今天", "Moved to today")
        : pick("已移到明天", "Moved to tomorrow"),
      (d) => moveDaily(d, item.id, day),
    );
    if (keyboard) focusRow(next);
  }
  function toNote(item: DailyItem, id: string | undefined, name: string) {
    list(undefined);
    const next = neighbour(item.id);
    act(pick("已移到随记", "Moved to a note"), (d) => {
      const row = d.daily.find((i) => i.id === item.id && waiting(i));
      let target = d.notes.find((n) => n.id === id && !n.deleted);
      if (!row || (id && !target)) return;
      if (!target) {
        d.notes.unshift({ ...note(""), title: name });
        target = d.notes[0];
      }
      receive(target, row.id, row.title);
      // Kept in the trash, so nothing is lost and nothing shows twice.
      row.deleted = Date.now();
    });
    focusRow(next);
  }
  function rename() {
    if (!edit) return;
    const title = edit.text.trim();
    if (title)
      change(edit.id, (i) => {
        if (i.title !== title) i.title = title;
      });
    setEdit(undefined);
  }

  function destination(e: DragEvent<HTMLElement>, day: string): Target {
    const list = e.currentTarget.querySelector<HTMLElement>(".dl-list")!;
    const box = list.getBoundingClientRect();
    if (e.clientY < box.top + 16) list.scrollTop -= 10;
    if (e.clientY > box.bottom - 16) list.scrollTop += 10;
    const next = [
      ...list.querySelectorAll<HTMLElement>(".dl-row:not(.done)"),
    ].find((el) => {
      const row = el.getBoundingClientRect();
      return e.clientY < row.top + row.height / 2;
    });
    return { day, before: next?.dataset.id };
  }
  function finishDrag() {
    setDrag(undefined);
    setTarget(undefined);
  }
  const dragging = (item: DailyItem) => ({
    draggable: !item.done && edit?.id !== item.id,
    onDragStart(e: DragEvent) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", item.title);
      setDrag(item.id);
    },
    onDragEnd: finishDrag,
  });

  function keys(e: KeyboardEvent<HTMLElement>, item: DailyItem, list: number) {
    const { day, open } = lists[list];
    const at = open.indexOf(item);
    if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      setEdit({ id: item.id, text: item.title });
    } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      const box = e.currentTarget.getBoundingClientRect();
      const from = e.currentTarget;
      setMenu({ id: item.id, x: box.left, y: box.bottom, from });
    } else if (e.altKey && at >= 0) {
      const before = { ArrowUp: at - 1, ArrowDown: at + 2 }[e.key];
      const side = { ArrowLeft: 0, ArrowRight: 1 }[e.key];
      if (before === undefined && side === undefined) return;
      e.preventDefault();
      if (side !== undefined) {
        if (side === list) return;
        send(item, lists[side].day, false);
      } else if (before! < 0 || before! > open.length) return;
      else p.update((d) => moveDaily(d, item.id, day, open[before!]?.id));
      focusRow(item.id);
    }
  }

  function row(item: DailyItem, list: number) {
    const done = !!item.done;
    const other = list
      ? pick("移到今天", "Move to today")
      : pick("移到明天", "Move to tomorrow");
    return (
      <li
        key={item.id}
        data-id={item.id}
        className={[
          "dl-row",
          done && "done",
          drag === item.id && "dragged",
          target?.before === item.id && drag !== item.id && "before",
          menu?.id === item.id && "active",
        ]
          .filter(Boolean)
          .join(" ")}
        {...dragging(item)}
        onContextMenu={(e) => {
          if (edit?.id === item.id) return;
          e.preventDefault();
          setMenu({ id: item.id, x: e.clientX, y: e.clientY });
        }}
      >
        <button
          className="dl-check"
          role="checkbox"
          aria-checked={done}
          aria-label={item.title}
          onClick={(e) => check(item, e)}
        >
          <i>{done && <Check size={11} strokeWidth={3.2} />}</i>
        </button>
        {edit?.id === item.id ? (
          <input
            autoFocus
            className="dl-rename"
            aria-label={pick("修改内容", "Rename")}
            value={edit.text}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setEdit({ id: item.id, text: e.target.value })}
            onBlur={rename}
            onKeyDown={(e) => {
              if (composing(e)) return;
              if (e.key !== "Enter" && e.key !== "Escape") return;
              e.preventDefault();
              e.stopPropagation();
              if (e.key === "Enter") rename();
              else setEdit(undefined);
              focusRow(item.id);
            }}
          />
        ) : (
          <span
            className="dl-title"
            role="button"
            tabIndex={0}
            title={item.title}
            aria-keyshortcuts="Enter Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight"
            onDoubleClick={() => setEdit({ id: item.id, text: item.title })}
            onKeyDown={(e) => keys(e, item, list)}
          >
            <span>{item.title}</span>
          </span>
        )}
        {edit?.id !== item.id && (
          <div className="dl-tools">
            {!done && (
              <button
                className="icon dl-send"
                title={other}
                onClick={(e) => send(item, lists[1 - list].day, !e.detail)}
              >
                {list ? <ArrowLeft size={15} /> : <ArrowRight size={15} />}
              </button>
            )}
            <button
              className="icon dl-more"
              title={t("更多操作")}
              aria-haspopup="menu"
              aria-expanded={menu?.id === item.id}
              onClick={(e) => {
                const from = e.currentTarget;
                const box = from.getBoundingClientRect();
                setMenu({ id: item.id, x: box.left, y: box.bottom + 4, from });
              }}
            >
              <Ellipsis size={15} />
            </button>
          </div>
        )}
      </li>
    );
  }

  function column(list: number) {
    const { day, open: todo, done } = lists[list];
    const total = todo.length + done.length;
    const name = list ? t("明天") : t("今天");
    return (
      <section
        className={target?.day === day ? "dl-day over" : "dl-day"}
        data-day={day}
        aria-label={name}
        onClick={(e) => {
          if (
            !(e.target as Element).closest(
              "button, input, .dl-row, .dl-late-row",
            )
          )
            e.currentTarget
              .querySelector<HTMLInputElement>(".dl-add input")
              ?.focus();
        }}
        onDragOver={(e) => {
          if (!drag) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          const next = destination(e, day);
          if (next.day !== target?.day || next.before !== target.before)
            setTarget(next);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null))
            setTarget(undefined);
        }}
        onDrop={(e) => {
          if (!drag) return;
          e.preventDefault();
          const { before } = destination(e, day);
          if (before !== drag) p.update((d) => moveDaily(d, drag, day, before));
          finishDrag();
        }}
      >
        <header className="dl-head">
          <h2>{name}</h2>
          <time dateTime={day}>
            {monthDay(stamp(day), Date.now())} {weekday(day)}
          </time>
          {done.length > 0 && (
            <span
              className="dl-count"
              aria-label={pick(
                `共 ${total} 项，完成 ${done.length} 项`,
                `${done.length} of ${total} done`,
              )}
            >
              {done.length}/{total}
            </span>
          )}
          <div className="dl-side">
            {!list && late.length > 0 && (
              <button
                className="dl-late-toggle"
                aria-expanded={open}
                onClick={() => disclose(!open)}
              >
                {pick("昨天未完成", "Left from yesterday")} {late.length}
                <ChevronDown size={14} />
              </button>
            )}
            {!!list && (
              <button
                className="icon dl-history"
                title={pick("往日清单", "Past days")}
                onClick={() => showPast(true)}
              >
                <History size={16} />
              </button>
            )}
          </div>
        </header>
        <div className="dl-list">
          {!list && open && late.length > 0 && (
            <div className="dl-late">
              <ul>
                {late.map((item) => (
                  <li
                    key={item.id}
                    className={
                      drag === item.id ? "dl-late-row dragged" : "dl-late-row"
                    }
                    {...dragging(item)}
                  >
                    <span title={item.title}>{item.title}</span>
                    <button
                      className="icon"
                      title={pick("移到今天", "Move to today")}
                      aria-label={pick(
                        "移到今天：" + item.title,
                        "Move to today: " + item.title,
                      )}
                      onClick={() => send(item, today, false)}
                    >
                      <CornerDownRight size={15} />
                    </button>
                  </li>
                ))}
              </ul>
              {late.length > 1 && (
                <button
                  className="dl-late-all"
                  onClick={() =>
                    act(pick("已移到今天", "Moved to today"), (d) => {
                      for (const item of late) moveDaily(d, item.id, today);
                    })
                  }
                >
                  {pick("全部移到今天", "Move all to today")}
                </button>
              )}
            </div>
          )}
          {todo.length > 0 && <ul>{todo.map((item) => row(item, list))}</ul>}
          {target?.day === day && !target.before && (
            <div className="dl-end" aria-hidden />
          )}
          <Composer
            list={list}
            day={day}
            count={todo.length}
            add={(day, titles) => p.update((d) => addDaily(d, day, titles))}
          />
          {done.length > 0 && <ul>{done.map((item) => row(item, list))}</ul>}
        </div>
      </section>
    );
  }

  return (
    <section
      className="panel daily"
      ref={root}
      aria-label={pick("日程清单", "Daily lists")}
    >
      {column(0)}
      {column(1)}
      {undo?.after && (
        <div className="pop dl-undo" role="status">
          {undo.text}
          <button onClick={() => revert(undo)}>
            <Undo2 size={14} />
            {t("撤销")}
          </button>
        </div>
      )}
      {menu && menuItem && (
        <RowMenu
          menu={menu}
          item={menuItem}
          today={today}
          close={(back) => {
            setMenu(undefined);
            if (!back) return;
            if (menu.from) menu.from.focus();
            else focusRow(menu.id);
          }}
          rename={() => setEdit({ id: menuItem.id, text: menuItem.title })}
          send={() =>
            send(menuItem, menuItem.day === today ? tomorrow : today, true)
          }
          convert={(area) => {
            const next = neighbour(menuItem.id);
            act(
              area === "work"
                ? pick("已转为工作任务", "Added to Work")
                : pick("已转为生活任务", "Added to Life"),
              (d) => convertDaily(d, menuItem.id, area),
            );
            focusRow(next);
          }}
          list={() => list(menuItem)}
          remove={() => {
            const next = neighbour(menuItem.id);
            act(t("已移至回收站"), (d) => {
              const item = d.daily.find((i) => i.id === menuItem.id);
              if (item) item.deleted = Date.now();
            });
            focusRow(next);
          }}
        />
      )}
      {listing && (
        <Suspense>
          <NotePicker
            p={p}
            title={listing.title}
            choose={(id, name) => void toNote(listing, id, name)}
            close={() => {
              list(undefined);
              focusRow(listing.id);
            }}
          />
        </Suspense>
      )}
      {past && (
        <Past
          daily={daily}
          today={today}
          move={(id) => p.update((d) => moveDaily(d, id, today))}
          close={() => showPast(false)}
        />
      )}
    </section>
  );
}

/** The always-present last line of a list. */
function Composer({
  list,
  day,
  count,
  add,
}: {
  list: number;
  day: string;
  count: number;
  add: (day: string, titles: string[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [draft, set] = useState(kept[list]);
  function replace(next: Draft | undefined) {
    kept[list] = next;
    set(next);
  }
  // The first character fixes the calendar day, read from the clock rather than
  // from the column, whose heading changes under the draft at midnight.
  const write = (text: string) =>
    replace(text ? { day: draft?.day ?? dayAt(list), text } : undefined);
  function save(text: string) {
    const titles = lines(text);
    if (titles.length) add(draft?.day ?? dayAt(list), titles);
    replace(undefined);
  }
  useLayoutEffect(() => {
    if (document.activeElement === input.current)
      input.current?.scrollIntoView({ block: "nearest" });
  }, [count]);
  function paste(e: ClipboardEvent<HTMLInputElement>) {
    const text = e.clipboardData.getData("text/plain");
    if (!/[\r\n]/.test(text.trim())) return;
    e.preventDefault();
    const el = e.currentTarget;
    const from = el.selectionStart ?? el.value.length;
    save(
      el.value.slice(0, from) + text + el.value.slice(el.selectionEnd ?? from),
    );
  }
  return (
    <label className="dl-add">
      <Plus size={15} />
      <input
        ref={input}
        value={draft?.text ?? ""}
        placeholder={pick("添加一项", "Add an item")}
        aria-label={
          list
            ? pick("添加到明天", "Add to tomorrow")
            : pick("添加到今天", "Add to today")
        }
        enterKeyHint="done"
        autoComplete="off"
        onChange={(e) => write(e.target.value)}
        onPaste={paste}
        onKeyDown={(e) => {
          if (composing(e)) return;
          if (e.key === "Enter") {
            e.preventDefault();
            save(e.currentTarget.value);
          } else if (e.key === "Escape") {
            e.stopPropagation();
            replace(undefined);
            e.currentTarget.blur();
          }
        }}
      />
      {draft && draft.day !== day && (
        <small role="status">
          {pick("存入", "Saves to ") + dayName(draft.day)}
        </small>
      )}
    </label>
  );
}

function RowMenu({
  menu,
  item,
  today,
  close,
  rename,
  send,
  convert,
  list,
  remove,
}: {
  menu: Menu;
  item: DailyItem;
  today: string;
  close: (back: boolean) => void;
  rename: () => void;
  send: () => void;
  convert: (area: Area) => void;
  list: () => void;
  remove: () => void;
}) {
  const run = (fn: () => void) => () => {
    close(false);
    fn();
  };
  return (
    <RowPop at={menu} label={item.title} close={close}>
      <button role="menuitem" onClick={run(rename)}>
        <Pencil size={15} />
        {pick("修改", "Rename")}
      </button>
      {!item.done && (
        <>
          <button role="menuitem" onClick={run(send)}>
            {item.day === today ? (
              <ArrowRight size={15} />
            ) : (
              <ArrowLeft size={15} />
            )}
            {item.day === today
              ? pick("移到明天", "Move to tomorrow")
              : pick("移到今天", "Move to today")}
          </button>
          <hr />
          <button role="menuitem" onClick={run(() => convert("work"))}>
            <Briefcase size={15} />
            {pick("转为工作任务", "Turn into a Work task")}
          </button>
          <button role="menuitem" onClick={run(() => convert("life"))}>
            <Leaf size={15} />
            {pick("转为生活任务", "Turn into a Life task")}
          </button>
          <button role="menuitem" onClick={run(list)}>
            <ListTodo size={15} />
            {pick("移到随记…", "Move to a note…")}
          </button>
        </>
      )}
      <hr />
      <button role="menuitem" className="danger" onClick={run(remove)}>
        <Trash2 size={15} />
        {t("移至回收站")}
      </button>
    </RowPop>
  );
}

const pastStep = 14;
function Past({
  daily,
  today,
  move,
  close,
}: {
  daily: DailyItem[];
  today: string;
  move: (id: string) => void;
  close: () => void;
}) {
  const [limit, extend] = useState(pastStep);
  const days = new Map<string, DailyItem[]>();
  for (const item of daily)
    if (!item.deleted && item.day < today)
      days.set(item.day, [...(days.get(item.day) ?? []), item]);
  const order = [...days.keys()].sort().reverse();
  return (
    <Modal title={pick("往日清单", "Past days")} close={close}>
      <div className="dl-past" tabIndex={0}>
        {!order.length && <small>{t("暂无记录")}</small>}
        {order.slice(0, limit).map((day) => {
          const items = days.get(day)!;
          return (
            <section key={day}>
              <h3>
                <time dateTime={day}>
                  {monthDay(stamp(day), Date.now())} {weekday(day)}
                </time>
                <span>
                  {pick("完成 ", "")}
                  {items.filter((i) => i.done).length}/{items.length}
                  {pick("", " done")}
                </span>
              </h3>
              <ul>
                {items.map((item) => {
                  const left = waiting(item) && !item.done;
                  return (
                    <li key={item.id} className={item.done ? "done" : ""}>
                      <i>
                        {item.done && <Check size={11} strokeWidth={3.2} />}
                      </i>
                      <span>{item.title}</span>
                      <small>
                        {item.forwarded
                          ? pick("移到", "Moved to ") + dayName(item.forwarded)
                          : item.converted
                            ? item.converted === "work"
                              ? pick("转为工作任务", "Now a Work task")
                              : pick("转为生活任务", "Now a Life task")
                            : left && pick("未完成", "Not done")}
                      </small>
                      {left && (
                        <button
                          className="icon"
                          title={pick("移到今天", "Move to today")}
                          onClick={() => move(item.id)}
                        >
                          <CornerDownRight size={15} />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
        {order.length > limit && (
          <button className="subtle" onClick={() => extend(limit + pastStep)}>
            {pick("更早", "Show earlier")}
          </button>
        )}
      </div>
    </Modal>
  );
}
