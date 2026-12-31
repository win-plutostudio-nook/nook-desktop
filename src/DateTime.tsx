import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { current, pick } from "./i18n";
import { localDay } from "./model";
import { parseDateInput, parseTimeInput } from "./scheduleInput";
import "./datetime.css";

const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const pad = (n: number) => String(n).padStart(2, "0");
const hours = Array.from({ length: 24 }, (_, i) => pad(i));
const minutes = Array.from({ length: 60 }, (_, i) => pad(i));

/* —— 浮层 —— */

// Below, above, then beside the input: the panel never covers what is typed.
function place(anchor: HTMLElement, pop: HTMLElement) {
  const edge = 8,
    gap = 6;
  pop.style.maxHeight = "";
  const a = anchor.getBoundingClientRect();
  const w = pop.offsetWidth,
    h = pop.offsetHeight;
  const within = (n: number, size: number, room: number) =>
    Math.max(edge, Math.min(n, room - edge - size));
  const below = innerHeight - edge - gap - a.bottom,
    above = a.top - gap - edge;
  let left = within(a.left, w, innerWidth),
    top = a.bottom + gap,
    side = "down";
  if (h > below) {
    const right = a.right + gap + w <= innerWidth - edge;
    if (h <= above) {
      side = "up";
      top = a.top - gap - h;
    } else if (right || a.left - gap - w >= edge) {
      side = "beside";
      left = right ? a.right + gap : a.left - gap - w;
      top = within(a.top, h, innerHeight);
    } else {
      const room = Math.max(below, above);
      pop.style.maxHeight = room + "px";
      if (above > below) {
        side = "up";
        top = a.top - gap - room;
      }
    }
  }
  pop.dataset.side = side;
  pop.style.left = left + "px";
  pop.style.top = top + "px";
}

function Popover({
  anchor,
  pop,
  id,
  label,
  kind,
  close,
  children,
}: {
  anchor: RefObject<HTMLInputElement | null>;
  pop: RefObject<HTMLDivElement | null>;
  id: string;
  label: string;
  kind: string;
  close: () => void;
  children: ReactNode;
}) {
  const leave = useRef(close);
  leave.current = close;
  // A modal dialog makes the rest of the page inert, so the panel lives in it.
  const host = anchor.current!.closest("dialog") ?? document.body;
  // Any render may have moved the input.
  useLayoutEffect(() => place(anchor.current!, pop.current!));
  useEffect(() => {
    const input = anchor.current!;
    const follow = () => {
      if (pop.current) place(input, pop.current);
    };
    const scroll = (e: Event) => {
      if (pop.current?.contains(e.target as Node)) return;
      const view = input.closest(".task-scroll")?.getBoundingClientRect();
      const a = input.getBoundingClientRect();
      if (view && (a.bottom <= view.top || a.top >= view.bottom))
        leave.current();
      else follow();
    };
    const press = (e: PointerEvent) => {
      // Dismissing on the backdrop, or dragging out of the panel, ends in a
      // click on the dialog itself, which would otherwise close the task.
      const hold = (c: MouseEvent) => {
        if (c.target !== host) return;
        c.preventDefault();
        c.stopPropagation();
      };
      document.addEventListener("click", hold, { capture: true, once: true });
      document.addEventListener(
        "pointerdown",
        () => document.removeEventListener("click", hold, true),
        { capture: true, once: true },
      );
      const at = e.target as Node;
      if (at !== input && !pop.current?.contains(at)) leave.current();
    };
    const watch = new ResizeObserver(follow);
    watch.observe(host);
    window.addEventListener("resize", follow);
    document.addEventListener("scroll", scroll, true);
    document.addEventListener("pointerdown", press, true);
    return () => {
      watch.disconnect();
      window.removeEventListener("resize", follow);
      document.removeEventListener("scroll", scroll, true);
      document.removeEventListener("pointerdown", press, true);
    };
  }, [anchor, pop, host]);
  return createPortal(
    <div
      ref={pop}
      id={id}
      role="dialog"
      aria-label={label}
      className={"pop nd-pop nd-" + kind}
      // Keeps the caret in the input while the mouse works the panel.
      onMouseDown={(e) => e.preventDefault()}
    >
      {children}
    </div>,
    host,
  );
}

/* —— 可键入的输入框 —— */

type FieldProps = {
  label: string;
  value: string;
  onChange: (next: string) => void;
  // True while the text is not a usable value.
  onPending?: (pending: boolean) => void;
};

function Field({
  label,
  value,
  onChange,
  onPending,
  kind,
  title,
  placeholder,
  parse,
  whole,
  panel,
}: FieldProps & {
  kind: "date" | "time";
  title: string;
  placeholder: string;
  parse: (raw: string) => string | undefined;
  // Text complete enough to apply while still typing.
  whole: RegExp;
  panel: (
    shown: string,
    choose: (next: string, done: boolean) => void,
  ) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string>();
  const [bad, setBad] = useState(false);
  const [seen, see] = useState(value);
  const input = useRef<HTMLInputElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const id = useId();
  // Changed from elsewhere, such as the clear button: drop the stale text.
  if (seen !== value) {
    see(value);
    if (text !== undefined && parse(text) !== value) {
      setText(undefined);
      setBad(false);
    }
  }
  const shown = text === undefined ? value : (parse(text) ?? value);

  function draft(next?: string) {
    setText(next);
    setBad(false);
    onPending?.(next !== undefined && !parse(next));
  }
  function type(raw: string) {
    draft(raw);
    const next = parse(raw);
    if (next && next !== value && whole.test(raw.trim())) onChange(next);
  }
  // Applies the text; false leaves both the text and the value untouched.
  function settle() {
    if (text === undefined) return true;
    const next = parse(text);
    if (next === undefined) return false;
    draft();
    if (next !== value) onChange(next);
    return true;
  }
  function refuse() {
    setBad(true);
    if (!calm())
      input.current?.animate(
        [0, -4, 4, -2, 0].map((x) => ({ transform: `translateX(${x}px)` })),
        { duration: 220, easing: "ease-out" },
      );
  }
  function shut() {
    if (pop.current?.contains(document.activeElement))
      input.current?.focus({ preventScroll: true });
    setOpen(false);
  }
  function choose(next: string, done: boolean) {
    draft();
    if (next !== value) onChange(next);
    if (done) shut();
  }
  function keys(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      shut();
      // The dialog saves from a window listener right after this one.
      if (flushSync(settle)) return;
      e.preventDefault();
      e.stopPropagation();
      refuse();
      return;
    }
    if (e.key === "Escape") {
      if (!open && (text === undefined || parse(text) === value)) return;
      e.preventDefault();
      e.stopPropagation();
      shut();
      draft();
      return;
    }
    if (e.target !== input.current) {
      if (e.key !== "Tab") return;
      e.preventDefault();
      const stops = [
        ...pop.current!.querySelectorAll<HTMLButtonElement>(
          "button:not(:disabled)",
        ),
      ].filter((b) => b.tabIndex >= 0);
      const at = stops.indexOf(document.activeElement as HTMLButtonElement);
      stops[
        (at + (e.shiftKey ? -1 : 1) + stops.length) % stops.length
      ]?.focus();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (settle()) setOpen(false);
      else refuse();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) setOpen(true);
      else
        pop.current
          ?.querySelector<HTMLElement>("[data-cells] [tabindex='0']")
          ?.focus({ preventScroll: true });
    }
  }
  function blur(e: FocusEvent) {
    const to = e.relatedTarget as Node | null;
    if (to && (to === input.current || pop.current?.contains(to))) return;
    // Only the window lost focus; editing resumes when it returns.
    if (document.activeElement === e.target) return;
    if (!settle()) draft();
    setOpen(false);
  }
  return (
    <span className="nd-field" onKeyDown={keys} onBlur={blur}>
      <input
        ref={input}
        className={"field nd-input nd-" + kind + "-input"}
        type="text"
        role="combobox"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-invalid={bad || undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        value={text ?? value}
        onChange={(e) => type(e.target.value)}
        onClick={() => setOpen(true)}
      />
      {open && (
        <Popover
          anchor={input}
          pop={pop}
          id={id}
          label={title}
          kind={kind}
          close={shut}
        >
          {panel(shown, choose)}
        </Popover>
      )}
    </span>
  );
}

/* —— 滚动列：时、分、年 —— */

function Column({
  label,
  items,
  value,
  hint,
  onPick,
}: {
  label: string;
  items: string[];
  value: string;
  // Where an empty column rests.
  hint?: string;
  onPick: (item: string, byKey: boolean) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  const ready = useRef(false);
  const rest = value || hint || items[0];
  const [seen, see] = useState(rest);
  const [cursor, setCursor] = useState(rest);
  if (seen !== rest) {
    see(rest);
    setCursor(rest);
  }
  useLayoutEffect(() => {
    const el = box.current!;
    const item = el.querySelector<HTMLElement>("[tabindex='0']");
    if (!item) return;
    el.scrollTo({
      top: item.offsetTop - (el.clientHeight - item.offsetHeight) / 2,
      behavior: ready.current && !calm() ? "smooth" : "auto",
    });
    ready.current = true;
    if (moved.current) item.focus({ preventScroll: true });
    moved.current = false;
  }, [cursor]);
  return (
    <div
      ref={box}
      className="nd-col"
      role="listbox"
      aria-label={label}
      data-cells
      onKeyDown={(e) => {
        const at = items.indexOf(cursor);
        const to = {
          ArrowUp: at - 1,
          ArrowDown: at + 1,
          PageUp: at - 5,
          PageDown: at + 5,
          Home: 0,
          End: items.length - 1,
        }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        const next = items[Math.max(0, Math.min(items.length - 1, to))];
        if (next === cursor) return;
        moved.current = true;
        setCursor(next);
      }}
    >
      {items.map((item) => (
        <button
          type="button"
          role="option"
          key={item}
          tabIndex={item === cursor ? 0 : -1}
          aria-selected={item === value}
          className={!value && item === hint ? "nd-now" : undefined}
          onClick={(e) => onPick(item, !e.detail)}
        >
          {item}
        </button>
      ))}
    </div>
  );
}

/* —— 时间 —— */

function Clock({
  value,
  choose,
}: {
  value: string;
  choose: (next: string, done: boolean) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [now] = useState(() => pad(new Date().getHours()));
  const [hour = "", minute = ""] = value.split(":");
  function enter(column: number) {
    box.current?.children[column]
      ?.querySelector<HTMLElement>("[tabindex='0']")
      ?.focus({ preventScroll: true });
  }
  return (
    <div
      className="nd-clock"
      ref={box}
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        enter(e.key === "ArrowLeft" ? 0 : 1);
      }}
    >
      <Column
        label={pick("时", "Hour")}
        items={hours}
        value={hour}
        hint={now}
        onPick={(h, byKey) => {
          choose(h + ":" + (minute || "00"), false);
          if (byKey) enter(1);
        }}
      />
      <Column
        label={pick("分", "Minute")}
        items={minutes}
        value={minute}
        hint="00"
        onPick={(m) => choose((hour || now) + ":" + m, true)}
      />
    </div>
  );
}

export function TimeField(props: FieldProps) {
  return (
    <Field
      {...props}
      kind="time"
      title={pick("选择时间", "Choose time")}
      placeholder="--:--"
      parse={parseTimeInput}
      whole={/^(\d{1,2}[:：]\d{2}|\d{4})$/}
      panel={(shown, choose) => <Clock value={shown} choose={choose} />}
    />
  );
}

/* —— 日期 —— */

function dateOf(day: string) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function Calendar({
  value,
  min,
  max,
  onPick,
}: {
  value: string;
  min: string;
  max: string;
  onPick: (day: string) => void;
}) {
  const low = dateOf(min),
    high = dateOf(max);
  const bound = (d: Date) => (d < low ? min : d > high ? max : localDay(+d));
  const today = localDay(Date.now());
  const soon = dateOf(today);
  soon.setDate(soon.getDate() + 1);
  const tomorrow = localDay(+soon);

  // The cursor is the keyboard position and also decides the visible month.
  const [cursor, setCursor] = useState(() => bound(dateOf(value || today)));
  const [seen, see] = useState(value);
  const [jump, setJump] = useState(false);
  const at = dateOf(cursor);
  const year = at.getFullYear(),
    month = at.getMonth();
  const [base, setBase] = useState(year);
  if (seen !== value) {
    see(value);
    if (value) setCursor(bound(dateOf(value)));
  }
  if (year < base - 10 || year > base + 30) setBase(year);

  const grid = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  const page = year * 12 + month;
  const last = useRef(page);
  useLayoutEffect(() => {
    const turn = Math.sign(page - last.current);
    last.current = page;
    if (turn && !calm())
      grid.current?.animate(
        [
          { opacity: 0.2, transform: `translateX(${turn * 12}px)` },
          { opacity: 1, transform: "none" },
        ],
        { duration: 180, easing: "cubic-bezier(0.22, 0.75, 0.28, 1)" },
      );
  }, [page]);
  useLayoutEffect(() => {
    if (moved.current)
      grid.current
        ?.querySelector<HTMLElement>("[tabindex='0']")
        ?.focus({ preventScroll: true });
    moved.current = false;
  }, [cursor, jump]);

  // Keeps the day where the target month allows it: Jan 31 -> Feb 28.
  function shifted(y: number, m: number) {
    const end = new Date(y, m + 1, 0).getDate();
    return bound(new Date(y, m, Math.min(at.getDate(), end)));
  }
  const turnTo = (y: number, m: number) => setCursor(shifted(y, m));
  const step = (n: number) =>
    jump ? turnTo(year + n, month) : turnTo(year, month + n);
  const names =
    current() === "zh"
      ? Array.from({ length: 12 }, (_, i) => i + 1 + "月")
      : "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
  const from = Math.max(low.getFullYear(), base - 10),
    to = Math.min(high.getFullYear(), base + 30);
  const offset = (new Date(year, month, 1).getDay() + 6) % 7;
  const weekday = (at.getDay() + 6) % 7;
  return (
    <>
      <div className="nd-head">
        <button
          type="button"
          className="nd-title"
          aria-expanded={jump}
          onClick={() => setJump(!jump)}
        >
          {current() === "zh"
            ? year + "年" + names[month]
            : names[month] + " " + year}
          <ChevronDown size={14} />
        </button>
        <button
          type="button"
          className="icon"
          title={
            jump
              ? pick("上一年", "Previous year")
              : pick("上月", "Previous month")
          }
          disabled={new Date(year, jump ? 0 : month, 0) < low}
          onClick={() => step(-1)}
        >
          <ChevronLeft size={16} />
        </button>
        <button
          type="button"
          className="icon"
          title={
            jump ? pick("下一年", "Next year") : pick("下月", "Next month")
          }
          disabled={new Date(year, jump ? 12 : month + 1, 1) > high}
          onClick={() => step(1)}
        >
          <ChevronRight size={16} />
        </button>
      </div>
      {jump ? (
        <div className="nd-body nd-jump">
          <Column
            label={pick("年份", "Year")}
            items={Array.from({ length: to - from + 1 }, (_, i) =>
              String(from + i),
            )}
            value={String(year)}
            onPick={(y) => turnTo(+y, month)}
          />
          <div className="nd-months">
            {names.map((name, i) => (
              <button
                type="button"
                key={name}
                aria-pressed={i === month}
                disabled={
                  new Date(year, i + 1, 0) < low || new Date(year, i, 1) > high
                }
                onClick={(e) => {
                  // By key, focus moves on to the days; the mouse leaves it.
                  moved.current = !e.detail;
                  turnTo(year, i);
                  setJump(false);
                }}
              >
                {name}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="nd-body">
          <div className="nd-week" aria-hidden="true">
            {(current() === "zh"
              ? [..."一二三四五六日"]
              : ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"]
            ).map((w) => (
              <span key={w}>{w}</span>
            ))}
          </div>
          <div
            className="nd-days"
            ref={grid}
            data-cells
            onKeyDown={(e) => {
              const days = {
                ArrowLeft: -1,
                ArrowRight: 1,
                ArrowUp: -7,
                ArrowDown: 7,
                Home: -weekday,
                End: 6 - weekday,
              }[e.key];
              const months = { PageUp: -1, PageDown: 1 }[e.key];
              if (days === undefined && !months) return;
              e.preventDefault();
              const next = months
                ? shifted(year, month + months * (e.shiftKey ? 12 : 1))
                : bound(new Date(year, month, at.getDate() + (days ?? 0)));
              moved.current = next !== cursor;
              setCursor(next);
            }}
          >
            {Array.from({ length: 42 }, (_, i) => {
              const d = new Date(year, month, 1 - offset + i),
                day = localDay(+d);
              return (
                <button
                  type="button"
                  key={i}
                  aria-label={day}
                  aria-pressed={day === value}
                  aria-current={day === today ? "date" : undefined}
                  className={d.getMonth() === month ? undefined : "nd-out"}
                  tabIndex={day === cursor ? 0 : -1}
                  disabled={d < low || d > high}
                  onClick={() => onPick(day)}
                >
                  {d.getDate()}
                </button>
              );
            })}
          </div>
        </div>
      )}
      <div className="nd-foot">
        {[
          [today, pick("今天", "Today")],
          [tomorrow, pick("明天", "Tomorrow")],
        ].map(([day, name]) => (
          <button
            type="button"
            key={day}
            disabled={day < min || day > max}
            onClick={() => onPick(day)}
          >
            {name}
          </button>
        ))}
      </div>
    </>
  );
}

export function DateField({
  min = "1970-01-01",
  max = "9999-12-31",
  ...props
}: FieldProps & { min?: string; max?: string }) {
  return (
    <Field
      {...props}
      kind="date"
      title={pick("选择日期", "Choose date")}
      placeholder="YYYY-MM-DD"
      parse={(raw) => parseDateInput(raw, min, max)}
      whole={/^\d{4}-\d{2}-\d{2}$/}
      panel={(shown, choose) => (
        <Calendar
          value={shown}
          min={min}
          max={max}
          onPick={(day) => choose(day, true)}
        />
      )}
    />
  );
}
