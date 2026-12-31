import {
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type ComponentProps,
  type MouseEvent,
} from "react";
import { createPortal, flushSync } from "react-dom";
import {
  Bell,
  CalendarDays,
  ChevronDown,
  CornerUpRight,
  Eraser,
  ListPlus,
  Plus,
  SquareCheckBig,
  Sun,
  Trash2,
  Undo2,
} from "lucide-react";
import type { Components, ExtraProps } from "react-markdown";
import {
  add,
  brief,
  detail,
  finished,
  hide,
  moved,
  parse,
  remove,
  toggle,
  unhide,
  waiting,
  type Check,
  type List,
  type Place,
} from "./checklist";
import { Modal } from "./Content";
import { addDaily, lines } from "./dailyList";
import { DateField, TimeField } from "./DateTime";
import { pick, t } from "./i18n";
import { inert } from "./Markdown";
import {
  areas,
  dayStart,
  localDay,
  task,
  uid,
  type Area,
  type Data,
  type Props,
} from "./model";
import { at as moment } from "./planner";
import { RowPop } from "./RowPop";

type Spot = { x: number; y: number; from?: HTMLElement };
type Undo = {
  text: string;
  before: string;
  after: string;
  also?: (d: Data) => void;
};
type Api = {
  known: Map<number, Check>;
  lists: List[];
  rows: Check[];
  /** False when the note changed underneath and nothing was written. */
  add: (texts: string[], at?: number) => boolean;
  toggle: (row: Check) => void;
  clear: (rows: Check[]) => void;
  menu?: (row: Check, spot: Spot) => void;
  active?: number;
  born: boolean;
};
const Page = createContext<Api>(null!);
const Row = createContext<Check | undefined>(undefined);
type Part<T extends "li" | "ul" | "ol" | "input"> = ComponentProps<T> &
  ExtraProps;
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function Item({ node, children, ...rest }: Part<"li">) {
  const page = useContext(Page);
  const row = page.known.get(node!.position!.start.offset!);
  const ref = useRef<HTMLLIElement>(null);
  useLayoutEffect(() => {
    if (row && page.born && !calm())
      ref.current?.animate(
        [{ opacity: 0, transform: "translateY(-5px)" }, {}],
        {
          duration: 200,
          easing: "cubic-bezier(0.22, 0.75, 0.28, 1)",
        },
      );
  }, []);
  if (!row) return <li {...rest}>{children}</li>;
  if (row.moved) return null;
  const { menu } = page;
  return (
    <Row.Provider value={row}>
      <li
        ref={ref}
        className="ck-row"
        data-done={row.done || undefined}
        data-active={page.active === row.at || undefined}
        onContextMenu={
          menu &&
          ((e) => {
            // Selected words keep the usual menu, for copying.
            if (e.defaultPrevented || getSelection()?.toString()) return;
            e.preventDefault();
            menu(row, { x: e.clientX, y: e.clientY });
          })
        }
        onKeyDown={
          menu &&
          ((e) => {
            if (
              e.defaultPrevented ||
              !(e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))
            )
              return;
            e.preventDefault();
            const from = e.target as HTMLElement;
            const box = from.getBoundingClientRect();
            menu(row, { x: box.left, y: box.bottom + 4, from });
          })
        }
      >
        {children}
        {menu && (
          <button
            className="icon ck-more"
            title={pick("移到…", "Move to…")}
            aria-label={pick("移到…", "Move to…") + " " + row.text}
            aria-haspopup="menu"
            aria-expanded={page.active === row.at}
            onClick={(e) => {
              const from = e.currentTarget;
              const box = from.getBoundingClientRect();
              menu(row, { x: box.right - 190, y: box.bottom + 4, from });
            }}
          >
            <CornerUpRight size={15} />
          </button>
        )}
      </li>
    </Row.Provider>
  );
}
function Box({ node, ...rest }: Part<"input">) {
  const page = useContext(Page);
  const row = useContext(Row);
  if (!row) return <input {...rest} />;
  return (
    <input
      type="checkbox"
      className="ck-box"
      data-at={row.at}
      aria-label={row.text}
      checked={row.done}
      onChange={() => page.toggle(row)}
    />
  );
}
function group(Tag: "ul" | "ol") {
  return function Group({
    node,
    children,
    ref: _,
    ...rest
  }: Part<"ul"> | Part<"ol">) {
    const page = useContext(Page);
    const at = node!.position!.start.offset!;
    const list = page.lists.find((l) => l.at === at);
    return (
      <>
        <Tag {...rest}>{children}</Tag>
        {list && <Adder list={list} />}
      </>
    );
  };
}
const parts: Components = {
  ...inert,
  li: Item,
  input: Box,
  ul: group("ul"),
  ol: group("ol"),
};

/** The open last line of a list. Enter keeps going. */
function Adder({ list }: { list?: List }) {
  const page = useContext(Page);
  const [text, write] = useState("");
  const done = list
    ? finished(page.rows.filter((r) => r.at >= list.at && r.at < list.end))
    : [];
  function save(value: string = text) {
    const texts = lines(value);
    if (texts.length && !page.add(texts, list?.at)) return;
    latest.current.text = "";
    write("");
  }
  const clear = () => page.clear(done);
  const latest = useRef({ text, save, clear });
  latest.current = { text, save, clear };
  // Going elsewhere with the keyboard doesn't blur the field first.
  useEffect(
    () => () => void (latest.current.text && latest.current.save()),
    [],
  );
  function paste(e: ClipboardEvent<HTMLInputElement>) {
    const pasted = e.clipboardData.getData("text/plain");
    if (!/[\r\n]/.test(pasted.trim())) return;
    e.preventDefault();
    const { value, selectionStart, selectionEnd } = e.currentTarget;
    save(
      value.slice(0, selectionStart ?? value.length) +
        pasted +
        value.slice(selectionEnd ?? value.length),
    );
  }
  return (
    <div className={list ? "ck-add" : "ck-add ck-first"}>
      <label>
        <Plus size={15} />
        <input
          value={text}
          aria-label={pick("添加清单项", "Add a list item")}
          placeholder={pick("添加一项", "Add an item")}
          enterKeyHint="enter"
          autoComplete="off"
          onChange={(e) => write(e.target.value)}
          onPaste={paste}
          onBlur={(e) => {
            // Only the window lost focus: still typing.
            if (!text || document.activeElement === e.target) return;
            const keep = () => latest.current.text && latest.current.save();
            // The new row moves the page, so a press elsewhere lands first.
            if (document.querySelector(":active"))
              addEventListener("pointerup", () => setTimeout(keep), {
                once: true,
              });
            else keep();
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
              e.preventDefault();
              save();
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              latest.current.text = "";
              write("");
              const el = e.currentTarget;
              // Blur once the words are gone, so they aren't saved.
              setTimeout(() => el.blur());
            }
          }}
        />
      </label>
      {done.length > 0 && (
        <button
          className="ck-clear"
          title={pick("清除已勾选", "Clear checked")}
          aria-label={pick(
            `清除已勾选 ${done.length} 项`,
            `Clear ${done.length} checked`,
          )}
          onClick={() => {
            // Unsent words join the list first, so undo covers only the clearing.
            if (text) flushSync(() => save());
            latest.current.clear();
          }}
        >
          <Eraser size={14} />
          {done.length}
        </button>
      )}
    </div>
  );
}

const View = memo(
  ({ body }: { body: ReturnType<typeof parse>["view"] }) => body,
);

/**
 * The rendered words of a note, with checklists that work in place.
 * With `p` and `id` its rows can also move to other parts of Nook.
 */
export default function NoteBody({
  body,
  commit,
  p,
  id,
}: {
  body: string;
  /** Replaces `before`; false when the note no longer reads that way. */
  commit: (before: string, after: string, also?: (d: Data) => void) => boolean;
  p?: Props;
  id?: string;
}) {
  const { view, rows, lists, known } = useMemo(
    () => parse(body, parts),
    [body],
  );
  const root = useRef<HTMLDivElement>(null);
  const live = useRef({ body, commit });
  live.current = { body, commit };
  const born = useRef(false);
  useEffect(() => {
    born.current = true;
  }, []);
  const [undo, offer] = useState<Undo>();
  const [menu, open] = useState<{ row: Check; spot: Spot }>();
  const [remind, plan] = useState<Check>();
  useEffect(() => {
    if (undo && undo.after !== body) offer(undefined);
  }, [undo, body]);
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => offer(undefined), 7000);
    return () => clearTimeout(timer);
  }, [undo]);

  // The keyboard stays in the list while rows come and go.
  const pending = useRef<number | "add">(undefined);
  useLayoutEffect(() => {
    const to = pending.current;
    pending.current = undefined;
    if (to === undefined) return;
    const fields = (query: string) =>
      Array.from(root.current!.querySelectorAll<HTMLElement>(query));
    const boxes = fields(".ck-box");
    const next =
      to === "add" ? undefined : (boxes[to] ?? boxes[boxes.length - 1]);
    (next ?? fields(".ck-add input").at(-1))?.focus({
      preventScroll: next !== undefined,
    });
  }, [body]);
  const place = (row: Check) =>
    Array.from(root.current!.querySelectorAll(".ck-box")).findIndex(
      (el) => el.getAttribute("data-at") === String(row.at),
    );

  function drop(gone: Check[], text: string) {
    const after = remove(body, gone);
    pending.current = Math.max(0, place(gone[0]));
    if (commit(body, after)) offer({ text, before: body, after });
  }
  function send(
    row: Check,
    kind: Place,
    text: string,
    make: (d: Data) => string,
  ) {
    let after = "";
    let made = "";
    pending.current = Math.max(0, place(row));
    // Check that the row can be marked before anything is created.
    if (!hide(body, row, kind, "x"))
      return p!.toast(pick("这一项无法移动", "This item can't be moved"));
    const key =
      kind === "schedule" ? "schedule" : kind === "task" ? "tasks" : kind;
    p!.update((d) => {
      const n = d.notes.find((n) => n.id === id);
      if (!n || n.deleted || n.body !== body) return;
      made = make(d);
      n.body = after = hide(body, row, kind, made)!;
      n.updated = Date.now();
    });
    if (!made) return;
    offer({
      text,
      before: body,
      after,
      also: (d) => {
        const at = d[key].findIndex((x) => x.id === made);
        if (at >= 0) d[key].splice(at, 1);
      },
    });
  }
  const daily = (row: Check, delta: number) =>
    send(
      row,
      "daily",
      delta
        ? pick("已移到明天", "Moved to tomorrow")
        : pick("已移到今天", "Moved to today"),
      (d) => {
        addDaily(d, localDay(dayStart(Date.now(), delta)), [brief(row)]);
        d.daily[d.daily.length - 1].fromNote = id;
        return d.daily[d.daily.length - 1].id;
      },
    );
  const convert = (row: Check, area: Area) =>
    send(row, "task", t("已添加到{area}", { area: t(areas[area]) }), (d) => {
      const made = task(row.text, area);
      made.body = detail(row);
      made.noteIds = [id!];
      d.tasks.unshift(made);
      return made.id;
    });
  function back(row: Check) {
    const after = unhide(body, row);
    const noteId = id!;
    const { kind, id: targetId } = row.moved!;
    let taken: number | undefined;
    pending.current = undefined;
    const ok = commit(body, after, (d) => {
      const found = waiting(d, { kind, id: targetId }, noteId);
      if (found) taken = found.deleted = Date.now();
    });
    if (ok)
      offer({
        text: pick("已放回清单", "Back on the list"),
        before: body,
        after,
        also: (d) => {
          const all =
            kind === "daily" ? d.daily : kind === "task" ? d.tasks : d.schedule;
          const found = all.find((x) => x.id === targetId);
          if (found && taken && found.deleted === taken) delete found.deleted;
        },
      });
  }

  const api: Api = {
    known,
    lists,
    rows,
    born: born.current,
    active: menu?.row.at,
    add(texts, at) {
      const { body: now, commit } = live.current;
      const typing = root.current?.contains(document.activeElement);
      const ok = commit(now, add(now, texts, now === body ? at : undefined));
      // The first row brings its own list, with its own last line.
      if (ok && typing && at === undefined) pending.current = "add";
      return ok;
    },
    toggle: (row) => void commit(body, toggle(body, row)),
    clear: (rows) =>
      drop(rows, pick(`已清除 ${rows.length} 项`, `Cleared ${rows.length}`)),
    menu: p && id ? (row, spot) => open({ row, spot }) : undefined,
  };
  const away = moved(rows);
  const run = (fn: () => void) => () => {
    open(undefined);
    fn();
  };
  return (
    <div className="md ck" ref={root}>
      <Page.Provider value={api}>
        <View body={view} />
        {!lists.length && <Adder />}
      </Page.Provider>
      {p && away.length > 0 && (
        <details className="ck-away">
          <summary>
            {pick("已移走", "Moved")} {away.length}
            <ChevronDown size={14} />
          </summary>
          <ul>
            {away.map((row) => (
              <Away key={row.at} p={p} row={row} back={() => back(row)} />
            ))}
          </ul>
        </details>
      )}
      {undo && (
        <div className="pop dl-undo ck-undo" role="status">
          {undo.text}
          <button
            onClick={() => {
              offer(undefined);
              commit(undo.after, undo.before, undo.also);
            }}
          >
            <Undo2 size={14} />
            {t("撤销")}
          </button>
        </div>
      )}
      {menu && (
        <RowPop
          at={menu.spot}
          label={menu.row.text}
          close={(keep) => {
            open(undefined);
            if (keep) menu.spot.from?.focus();
          }}
        >
          <div className="dl-split" role="group">
            <Sun size={15} />
            <span>{pick("清单", "Daily list")}</span>
            <button role="menuitem" onClick={run(() => daily(menu.row, 0))}>
              {t("今天")}
            </button>
            <button role="menuitem" onClick={run(() => daily(menu.row, 1))}>
              {t("明天")}
            </button>
          </div>
          <div className="dl-split" role="group">
            <ListPlus size={15} />
            <span>{pick("任务", "Task")}</span>
            {(["work", "life"] as const).map((area) => (
              <button
                role="menuitem"
                key={area}
                onClick={run(() => convert(menu.row, area))}
              >
                {t(areas[area])}
              </button>
            ))}
          </div>
          <button role="menuitem" onClick={run(() => plan(menu.row))}>
            <Bell size={15} />
            {pick("提醒…", "Reminder…")}
          </button>
          <hr />
          <button
            role="menuitem"
            className="danger"
            onClick={run(() => drop([menu.row], pick("已移除", "Removed")))}
          >
            <Trash2 size={15} />
            {pick("移除", "Remove")}
          </button>
        </RowPop>
      )}
      {remind &&
        createPortal(
          <Remind
            text={remind.text}
            close={() => plan(undefined)}
            save={(day, time) => {
              plan(undefined);
              send(
                remind,
                "schedule",
                pick("已设为提醒", "Reminder set"),
                (d) => {
                  const made = uid();
                  d.schedule.push({
                    id: made,
                    created: Date.now(),
                    kind: "reminder",
                    title: remind.text,
                    body: detail(remind),
                    day,
                    ...(time ? { time } : {}),
                    minutesBefore: [0],
                    noteIds: [id!],
                  });
                  return made;
                },
              );
            }}
          />,
          document.body,
        )}
    </div>
  );
}

const glyphs = { daily: Sun, task: SquareCheckBig, schedule: CalendarDays };
/** Where a row went, how it's doing there, and the way back. */
function Away({ p, row, back }: { p: Props; row: Check; back: () => void }) {
  const { kind, id } = row.moved!;
  const { data } = p;
  const Glyph = glyphs[kind];
  const item = data.daily.find((i) => i.id === id && !i.deleted);
  const done =
    kind === "daily"
      ? item?.done
      : kind === "task"
        ? data.tasks.find((x) => x.id === id && !x.deleted)?.done
        : data.schedule.find((x) => x.id === id && !x.deleted)?.completed;
  const there =
    kind === "daily"
      ? !!item && !item.converted
      : (kind === "task" ? data.tasks : data.schedule).some(
          (x) => x.id === id && !x.deleted,
        );
  function visit() {
    if (kind === "daily") p.go("today");
    else if (kind === "task") p.openTask(id);
    else p.go("calendar", id);
  }
  return (
    <li data-done={!!done || undefined}>
      <button className="ck-to" disabled={!there} onClick={visit}>
        <Glyph size={14} />
        <span>{row.text}</span>
      </button>
      <button
        className="icon"
        title={pick("放回清单", "Put back")}
        aria-label={pick("放回清单：", "Put back: ") + row.text}
        onClick={back}
      >
        <Undo2 size={14} />
      </button>
    </li>
  );
}

function Remind({
  text,
  close,
  save,
}: {
  text: string;
  close: () => void;
  save: (day: string, time: string) => void;
}) {
  const day = (delta: number) => localDay(dayStart(Date.now(), delta));
  const [date, setDate] = useState(day(1));
  const [time, setTime] = useState("09:00");
  const ready =
    !!date && (time ? moment(date, time) > Date.now() : date >= day(0));
  return (
    <Modal title={pick("提醒", "Reminder")} close={close}>
      <p className="ck-remind">{text}</p>
      <div className="ck-remind">
        <DateField
          label={pick("日期", "Date")}
          value={date}
          min={day(0)}
          onChange={setDate}
        />
        <TimeField
          label={pick("时间", "Time")}
          value={time}
          onChange={setTime}
        />
        <button
          className="primary"
          data-focus
          disabled={!ready}
          onClick={() => save(date, time)}
        >
          {t("保存")}
        </button>
      </div>
    </Modal>
  );
}
