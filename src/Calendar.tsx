import {
  Bell,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Plus,
  Repeat as Again,
  SquareCheckBig,
  WalletCards,
} from "lucide-react";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { setQuickRefs } from "./access";
import { CompleteReminder } from "./CompleteReminder";
import { money, outstanding } from "./finance";
import { current, pick } from "./i18n";
import {
  localDay,
  time as clockOf,
  type Data,
  type Props,
  type ScheduleEntry,
} from "./model";
import { complete, currentSlot, nextDates, occurrences } from "./planner";
import { overdue, ScheduleSheet } from "./ScheduleSheet";
import { drag } from "./storage";
import {
  addDays,
  dayLabel,
  daysBetween,
  monthEnd,
  monthLabel,
  monthShift,
  monthStart,
  weekday,
  weekStart,
} from "./when";
import "./calendar.css";
export { CompleteReminder };

const sources = {
  event: [CalendarDays, () => pick("日程", "Events")],
  reminder: [Bell, () => pick("提醒", "Reminders")],
  task: [SquareCheckBig, () => pick("任务", "Tasks")],
  loan: [WalletCards, () => pick("还款", "Repayments")],
} as const;
type Source = keyof typeof sources;
type Mark = {
  key: string;
  source: Source;
  id: string;
  title: string;
  from: string;
  to: string;
  time?: string;
  endTime?: string;
  done?: boolean;
  late?: boolean;
  // A later turn of a repeating reminder.
  projected?: boolean;
  repeats?: boolean;
  amount?: string;
  estimated?: boolean;
  past?: number;
  // Present when the reminder can be finished here.
  entry?: ScheduleEntry;
};

function reminderMark(entry: ScheduleEntry, now: number): Mark {
  const slot = currentSlot(entry);
  return {
    key: entry.id,
    source: "reminder",
    id: entry.id,
    title: slot.title,
    from: slot.day,
    to: slot.day,
    time: slot.time,
    late: overdue(slot, now),
    repeats: !!entry.repeat,
    entry,
  };
}

function collect(
  d: Data,
  from: string,
  to: string,
  now: number,
  hidden: Source[],
): Mark[] {
  const marks: Mark[] = [];
  const today = localDay(now);
  const add = (m: Mark) => {
    if (m.to >= from && m.from <= to && !hidden.includes(m.source))
      marks.push(m);
  };
  for (const o of occurrences(d.schedule, from, to)) {
    if (o.entry.kind === "reminder" && !o.projected)
      add(reminderMark(o.entry, now));
    else
      add({
        key: o.entry.id + o.slot,
        source: o.entry.kind,
        id: o.entry.id,
        title: o.title,
        from: o.day,
        to: o.endDay ?? o.day,
        time: o.time,
        endTime: o.endTime,
        projected: o.projected,
        repeats: !!o.entry.repeat,
      });
  }
  for (const entry of d.schedule) {
    if (entry.deleted) continue;
    for (const h of entry.history ?? [])
      add({
        key: entry.id + "/" + h.done,
        source: "reminder",
        id: entry.id,
        title: h.title,
        from: h.day,
        to: h.day,
        time: h.time,
        done: true,
        past: h.done,
      });
  }
  for (const t of d.tasks) {
    if (t.deleted || !t.due || t.stage === "reject") continue;
    const day = localDay(t.due);
    const done = t.stage === "done";
    add({
      key: t.id,
      source: "task",
      id: t.id,
      title: t.title,
      from: day,
      to: day,
      time: t.dateOnly ? undefined : clockOf(t.due),
      done,
      late: !done && t.due < now,
    });
  }
  for (const loan of d.loans) {
    if (loan.deleted) continue;
    for (const row of loan.installments) {
      const rest = outstanding(row);
      add({
        key: row.id,
        source: "loan",
        id: loan.id,
        title: loan.title || loan.platform,
        from: row.day,
        to: row.day,
        amount: money(rest || row.amount, loan.currency),
        estimated: row.estimated && rest > 0,
        done: !rest,
        late: rest > 0 && row.day < today,
      });
    }
  }
  const length = (m: Mark) => daysBetween(m.from, m.to);
  return marks.sort(
    (a, b) =>
      a.from.localeCompare(b.from) ||
      length(b) - length(a) ||
      (a.time ?? "").localeCompare(b.time ?? "") ||
      Number(!!a.done) - Number(!!b.done),
  );
}

function Glyph({ m }: { m: Mark }) {
  return (
    <i className={"glyph glyph-" + m.source} aria-hidden>
      {m.done && <Check size={9} strokeWidth={4} />}
    </i>
  );
}
const tone = (m: Mark) =>
  [
    "is-" + m.source,
    m.done && "is-done",
    m.late && "is-late",
    m.projected && "is-projected",
    m.estimated && "is-estimated",
  ]
    .filter(Boolean)
    .join(" ");

const headRoom = 34;
const laneHeight = 23;

function Week({
  start,
  month,
  day,
  today,
  now,
  marks,
  room,
  select,
  create,
  open,
}: {
  start: string;
  month: string;
  day: string;
  today: string;
  now: number;
  marks: Mark[];
  room: number;
  select: (day: string) => void;
  create: (day: string) => void;
  open: (m: Mark) => void;
}) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const lanes: number[] = [];
  const placed = marks
    .filter((m) => m.to >= start && m.from <= days[6])
    .map((m) => {
      const a = Math.max(0, daysBetween(start, m.from));
      const b = Math.min(6, daysBetween(start, m.to));
      let lane = lanes.findIndex((end) => end < a);
      if (lane < 0) lane = lanes.length;
      lanes[lane] = b;
      return { m, a, b, lane };
    });
  const shown = lanes.length > room ? Math.max(0, room - 1) : room;
  return (
    <div className="cal-week" role="row">
      {days.map((d, i) => {
        const here = placed.filter((x) => x.a <= i && x.b >= i);
        const more = here.filter((x) => x.lane >= shown).length;
        return (
          <div
            key={d}
            role="gridcell"
            aria-selected={d === day}
            className={
              "cal-day" +
              (d.slice(0, 7) === month.slice(0, 7) ? "" : " cal-out") +
              (i > 4 ? " cal-weekend" : "")
            }
          >
            <button
              data-day={d}
              tabIndex={d === day ? 0 : -1}
              aria-current={d === today ? "date" : undefined}
              aria-keyshortcuts="Enter"
              aria-label={
                dayLabel(d, now) +
                " " +
                weekday(d) +
                (here.length
                  ? pick(
                      `，${here.length} 项`,
                      `, ${here.length} ${here.length === 1 ? "item" : "items"}`,
                    )
                  : "")
              }
              onClick={() => select(d)}
              onDoubleClick={() => create(d)}
            >
              <span>{+d.slice(8)}</span>
              {d === today && (
                <svg viewBox="0 0 40 34" aria-hidden>
                  <path
                    pathLength="1"
                    d="M29 6C20 1 7 5 4 14 1 25 12 32 23 30c11-2 16-11 12-19C32 5 23 3 15 5"
                  />
                </svg>
              )}
            </button>
            {more > 0 && (
              <em aria-hidden>
                {shown ? "+" + more : "•".repeat(Math.min(4, more))}
              </em>
            )}
          </div>
        );
      })}
      <div className="cal-lanes">
        {placed
          .filter((x) => x.lane < shown)
          .map(({ m, a, b, lane }) => (
            <button
              key={m.key}
              tabIndex={-1}
              className={
                "cal-mark " +
                tone(m) +
                (m.from < start ? " runs-in" : "") +
                (m.to > days[6] ? " runs-out" : "") +
                (m.source === "event" && (!m.time || m.from !== m.to)
                  ? " cal-bar"
                  : "")
              }
              style={
                {
                  gridColumn: `${a + 1} / ${b + 2}`,
                  gridRow: lane + 1,
                } as CSSProperties
              }
              title={[m.time, m.title, m.amount].filter(Boolean).join("  ")}
              onClick={() => open(m)}
            >
              {m.source !== "event" && <Glyph m={m} />}
              {m.time && m.from >= start && <time>{m.time}</time>}
              <span>{m.title}</span>
            </button>
          ))}
      </div>
    </div>
  );
}

function Line({
  m,
  day,
  now,
  open,
  finish,
}: {
  m: Mark;
  day?: string;
  now: number;
  open: (m: Mark) => void;
  finish: (entry: ScheduleEntry) => void;
}) {
  const many = m.from !== m.to;
  const when = !day
    ? dayLabel(m.from, now) + (m.time ? " " + m.time : "")
    : many
      ? (day === m.from && m.time) || (day === m.to && m.endTime)
        ? day === m.from
          ? m.time + " →"
          : "→ " + m.endTime
        : `${daysBetween(m.from, day) + 1}/${daysBetween(m.from, m.to) + 1}`
      : m.time
        ? m.time + (m.endTime ? "–" + m.endTime : "")
        : "";
  return (
    <li className={"cal-line " + tone(m)}>
      {m.entry ? (
        <button
          className="cal-tick"
          aria-label={pick("完成 ", "Complete ") + m.title}
          onClick={() => finish(m.entry!)}
        >
          <Glyph m={m} />
        </button>
      ) : (
        <span className="cal-tick">
          <Glyph m={m} />
        </span>
      )}
      <button className="cal-open" onClick={() => open(m)}>
        <span>{m.title}</span>
        {(when || m.repeats) && (
          <small>
            {when}
            {m.repeats && <Again size={11} />}
          </small>
        )}
      </button>
      {m.amount && <b>{m.amount}</b>}
    </li>
  );
}

const hiddenKey = "nook:calendar-hidden";
function savedHidden(): Source[] {
  try {
    const rows = JSON.parse(localStorage.getItem(hiddenKey) || "[]");
    return Array.isArray(rows) ? rows.filter((x) => x in sources) : [];
  } catch {
    return [];
  }
}
type Open = { day: string; id?: string; past?: number };

export default function Calendar(p: Props) {
  const today = localDay(p.now);
  const [day, setDay] = useState(today);
  const [month, setMonth] = useState(monthStart(today));
  const [turn, setTurn] = useState(0);
  const [hidden, hide] = useState(savedHidden);
  const [opened, show] = useState<Open>();
  const [finishing, setFinishing] = useState<string>();
  const [checked, check] = useState<string>();
  const [room, setRoom] = useState(3);
  const grid = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  const start = weekStart(month);
  const weeks = Math.ceil((daysBetween(start, monthEnd(month)) + 1) / 7);
  const end = addDays(start, weeks * 7 - 1);
  const marks = useMemo(
    () => collect(p.data, start, end, p.now, hidden),
    [
      p.data.schedule,
      p.data.tasks,
      p.data.loans,
      start,
      end,
      p.now,
      hidden,
      current(),
    ],
  );
  const listed = marks.filter((m) => m.from <= day && m.to >= day);
  const late = useMemo(
    () =>
      hidden.includes("reminder")
        ? []
        : p.data.schedule
            .filter((x) => x.kind === "reminder" && !x.deleted && !x.completed)
            .map((x) => reminderMark(x, p.now))
            .filter((m) => m.late)
            .sort((a, b) => a.from.localeCompare(b.from)),
    [p.data.schedule, p.now, hidden],
  );
  const missed = late.filter((m) => m.from !== day);

  function select(next: string) {
    // Leaving the linked date lets the same link work again later.
    if (p.focusId) p.go("calendar");
    setDay(next);
  }
  function turnTo(next: string, on?: string) {
    setTurn(next < month ? -1 : next > month ? 1 : 0);
    setMonth(next);
    select(on ?? (monthStart(today) === next ? today : next));
  }
  function walk(next: string) {
    refocus.current = true;
    const target = monthStart(next);
    if (target !== month) turnTo(target, next);
    else select(next);
  }
  const create = (on: string) => {
    setDay(on);
    show({ day: on });
  };
  function open(m: Mark) {
    if (m.source === "task") p.openTask(m.id);
    else if (m.source === "loan") p.go("repayments", m.id);
    else show({ day: m.from, id: m.id, past: m.past });
  }
  function finish(entry: ScheduleEntry) {
    if (checked) return;
    const next = nextDates(entry, p.now);
    if (next.ask && next.keep !== next.reset) return setFinishing(entry.id);
    check(entry.id);
    const slot = currentSlot(entry).day;
    setTimeout(() => {
      p.update((d) => {
        const row = d.schedule.find((x) => x.id === entry.id);
        if (row && !row.deleted && currentSlot(row).day === slot)
          complete(row, Date.now());
      });
      check(undefined);
    }, 190);
  }
  useEffect(() => {
    const id = p.focusId;
    if (!id) return;
    const entry = p.data.schedule.find((x) => x.id === id && !x.deleted);
    const on = entry
      ? currentSlot(entry).day
      : /^\d{4}-\d\d-\d\d$/.test(id)
        ? id
        : undefined;
    if (!on) return;
    setDay(on);
    setMonth(monthStart(on));
    if (entry) show({ day: on, id });
  }, [p.focusId]);
  const entry = opened?.id
    ? p.data.schedule.find((x) => x.id === opened.id && !x.deleted)
    : undefined;
  const selected = entry?.id ?? day;
  useEffect(
    () => setQuickRefs([{ kind: entry ? "schedule" : "date", id: selected }]),
    [selected],
  );
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    grid.current
      ?.querySelector<HTMLElement>(`[data-day="${day}"]`)
      ?.focus({ preventScroll: true });
  }, [day, month]);
  useLayoutEffect(() => {
    const el = grid.current!;
    const measure = () =>
      setRoom(
        Math.max(
          0,
          Math.floor((el.clientHeight / weeks - headRoom - 3) / laneHeight),
        ),
      );
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
    // The grid is replaced on every turn, so follow the current one.
  }, [weeks, month]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        document.querySelector("dialog[open]") ||
        (e.target as HTMLElement).matches?.("input,textarea,select")
      )
        return;
      const k = e.key.toLowerCase();
      if (k === "n") create(day);
      else if (k === "t") walk(today);
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const done = finishing && p.data.schedule.find((x) => x.id === finishing);
  const add = pick("新建", "New");
  return (
    <div className="cal-page">
      <div className="page-head" {...drag}>
        <h1 {...drag} aria-live="polite">
          {current() === "zh" ? +month.slice(5, 7) + "月" : monthLabel(month)}
          <small>{month.slice(0, 4)}</small>
        </h1>
        <div className="cal-nav">
          <button
            className="icon"
            title={pick("上月", "Previous month")}
            onClick={() => turnTo(monthShift(month, -1))}
          >
            <ChevronLeft size={19} />
          </button>
          <button
            className="subtle"
            disabled={day === today && month === monthStart(today)}
            onClick={() => turnTo(monthStart(today), today)}
          >
            {pick("今天", "Today")}
          </button>
          <button
            className="icon"
            title={pick("下月", "Next month")}
            onClick={() => turnTo(monthShift(month, 1))}
          >
            <ChevronRight size={19} />
          </button>
        </div>
        <div
          className="cal-sources"
          role="group"
          aria-label={pick("显示内容", "Show")}
        >
          {(Object.keys(sources) as Source[]).map((k) => {
            const [Icon, name] = sources[k];
            return (
              <button
                key={k}
                title={name()}
                aria-label={name()}
                aria-pressed={!hidden.includes(k)}
                onClick={() => {
                  const next = hidden.includes(k)
                    ? hidden.filter((x) => x !== k)
                    : [...hidden, k];
                  hide(next);
                  try {
                    localStorage.setItem(hiddenKey, JSON.stringify(next));
                  } catch {
                    /* The choice still holds until the page is left. */
                  }
                }}
              >
                <Icon size={16} />
                <span>{name()}</span>
              </button>
            );
          })}
        </div>
        <button
          className="primary cal-add"
          title={add + "  N"}
          aria-label={add}
          onClick={() => create(day)}
        >
          <Plus size={19} />
        </button>
      </div>
      <div className="cal-body">
        <section className="panel cal-month">
          <div className="cal-names" aria-hidden>
            {Array.from({ length: 7 }, (_, i) => (
              <span key={i}>{weekday(addDays(start, i))}</span>
            ))}
          </div>
          <div
            className="cal-grid"
            key={month}
            data-turn={turn}
            role="grid"
            aria-label={pick("月历", "Month")}
            ref={grid}
            onKeyDown={(e) => {
              if (!(e.target as HTMLElement).dataset.day) return;
              if (e.key === "Enter") {
                e.preventDefault();
                create(day);
                return;
              }
              const step = {
                ArrowLeft: -1,
                ArrowRight: 1,
                ArrowUp: -7,
                ArrowDown: 7,
                Home: -daysBetween(weekStart(day), day),
                End: 6 - daysBetween(weekStart(day), day),
              }[e.key];
              const months = { PageUp: -1, PageDown: 1 }[e.key];
              if (step === undefined && !months) return;
              e.preventDefault();
              walk(months ? monthShift(day, months) : addDays(day, step!));
            }}
          >
            {Array.from({ length: weeks }, (_, i) => (
              <Week
                key={i}
                start={addDays(start, i * 7)}
                {...{ month, day, today, marks, room, select, create, open }}
                now={p.now}
              />
            ))}
          </div>
        </section>
        <aside className="panel cal-agenda" aria-label={dayLabel(day, p.now)}>
          <header key={day}>
            <b>{+day.slice(8)}</b>
            <span>
              {weekday(day)}
              <small>{dayLabel(day, p.now)}</small>
            </span>
          </header>
          <div className="cal-lists">
            {[missed, listed].map((rows, i) => (
              <Fragment key={i}>
                {(i > 0 || rows.length > 0) && (
                  <ul
                    className={i ? undefined : "cal-missed"}
                    aria-label={i ? undefined : pick("已逾期", "Overdue")}
                  >
                    {rows.map((m) => (
                      <Line
                        key={m.key}
                        m={
                          m.entry && checked === m.id ? { ...m, done: true } : m
                        }
                        day={i ? day : undefined}
                        now={p.now}
                        open={open}
                        finish={finish}
                      />
                    ))}
                  </ul>
                )}
              </Fragment>
            ))}
            <button
              className="cal-blank"
              aria-label={add + " " + dayLabel(day, p.now)}
              onClick={() => create(day)}
            >
              <Plus size={17} />
            </button>
          </div>
        </aside>
      </div>
      {opened && (!opened.id || entry) && (
        <ScheduleSheet
          key={opened.id ?? "new"}
          p={p}
          entry={entry}
          day={opened.day}
          past={opened.past}
          close={() => {
            show(undefined);
            if (p.focusId) p.go("calendar");
          }}
        />
      )}
      {done && (
        <CompleteReminder
          p={p}
          entry={done}
          close={() => setFinishing(undefined)}
        />
      )}
    </div>
  );
}
