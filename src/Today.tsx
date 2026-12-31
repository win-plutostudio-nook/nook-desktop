import { Daily } from "./Daily";
import { useSelection, type Selection } from "./Selection";
import { drag as windowDrag } from "./storage";
import { setQuickRefs } from "./access";
import { money, outstanding, parseAmount } from "./finance";
import {
  at,
  complete,
  currentSlot,
  nextDates,
  occurrences,
  type Occurrence,
} from "./planner";
import { visible } from "./checklist";
import { digest } from "./noteDigest";
import { Markdown } from "./Content";
import { follow, reachable } from "./refs";
import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  ArrowUpRight,
  Bell,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  HandCoins,
  RefreshCw,
  Sparkles,
  Undo2,
} from "lucide-react";
import {
  areas,
  dayStart,
  dueText,
  localDay,
  monthDay,
  move,
  pending,
  time,
  type Area,
  type Data,
  type Installment,
  type Loan,
  type Props,
  type QuickRef,
  type ScheduleEntry,
  type Task,
} from "./model";
import { groups } from "./logic";
import { current, locale, n, pick, t as tr } from "./i18n";
import "./today.css";

const CompleteReminder = lazy(() =>
  import("./Calendar").then((m) => ({ default: m.CompleteReminder })),
);
// Noon keeps the date right wherever midnight is skipped by a clock change.
const noon = (day: string) => at(day, "12:00");
const next = (day: string, delta = 1) => localDay(dayStart(noon(day), delta));
function dayName(day: string, now: number) {
  const today = localDay(now);
  return day === today
    ? tr("今天")
    : day === next(today)
      ? tr("明天")
      : day === next(today, -1)
        ? tr("昨天")
        : monthDay(noon(day), now);
}
const weekday = (day: string) =>
  new Date(noon(day)).toLocaleDateString(locale(), { weekday: "short" });
const loanName = (loan: Loan) =>
  [loan.platform, loan.title].filter(Boolean).join(" · ");

type Due = { loan: Loan; row: Installment };
const dues = (loans: Loan[]): Due[] =>
  loans
    .filter((loan) => !loan.deleted)
    .flatMap((loan) =>
      loan.installments
        .filter((row) => outstanding(row) > 0)
        .map((row) => ({ loan, row })),
    );
const owed = ({ loan, row }: Due) =>
  (row.estimated ? "≈ " : "") + money(outstanding(row), loan.currency);

/* 完成：对勾先落笔，行再收走；7 秒内可撤销 */
type Kept = "tasks" | "schedule" | "loans";
type Undo = { text: string; revert: () => void };
type Act = <K extends Kept>(
  text: string,
  list: K,
  id: string,
  fn: (row: Data[K][number]) => void,
) => void;
function useUndo(p: Props) {
  const [undo, set] = useState<Undo>();
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => set(undefined), 7000);
    return () => clearTimeout(timer);
  }, [undo]);
  const act: Act = (text, list, id, fn) => {
    const find = (d: Data) =>
      (d[list] as { id: string }[]).find((row) => row.id === id);
    const read = () => p.readData?.() ?? p.data;
    const before = find(read());
    if (!before) return;
    p.update((d) => fn(find(d) as Data[typeof list][number]));
    const after = find(read());
    if (after === before) return;
    set({
      text,
      revert() {
        set(undefined);
        // Never overwrite a change made since.
        if (find(read()) !== after) return;
        p.update((d) => {
          const rows = d[list] as { id: string }[];
          rows[rows.findIndex((row) => row.id === id)] = before;
        });
      },
    });
  };
  const pill = undo && (
    <div className="pop td-undo" role="status">
      <span>{undo.text}</span>
      <button onClick={undo.revert}>
        <Undo2 size={14} />
        {tr("撤销")}
      </button>
    </div>
  );
  return { act, pill };
}

type Shared = Props & {
  bulk: Selection;
  act: Act;
  ask: (id: string) => void;
};
/** One actionable row, whatever it stands for. */
function Line({
  title,
  hint,
  glyph,
  meta,
  late,
  tick,
  className = "",
  picked,
  finish,
  open,
}: {
  title: string;
  hint?: string;
  glyph?: ReactNode;
  meta?: ReactNode;
  late?: boolean;
  tick?: string;
  className?: string;
  picked?: ReactNode;
  // run plays the check first; an extra step may skip it.
  finish: (run: (fn: () => void) => void) => void;
  open: (e: React.MouseEvent) => void;
}) {
  const [done, set] = useState(false);
  const timer = useRef(0);
  function run(fn: () => void) {
    set(true);
    timer.current = window.setTimeout(() => {
      fn();
      set(false);
    }, 240);
  }
  return (
    <div className={"task-line " + className + (done ? " checking" : "")}>
      {picked ?? (
        <button
          className={"tick " + (tick ?? "")}
          aria-label={tr("完成 {title}", { title })}
          onClick={() => !done && finish(run)}
        >
          <i>{done && <Check size={14} strokeWidth={3} />}</i>
        </button>
      )}
      <button className="task-title" title={hint ?? title} onClick={open}>
        {glyph}
        <span>{title}</span>
      </button>
      {meta && <time className={late ? "late" : ""}>{meta}</time>}
    </div>
  );
}
function TaskLine({ t, p }: { t: Task; p: Shared }) {
  const { bulk } = p;
  return (
    <Line
      title={t.title}
      hint={tr(areas[t.area]) + " · " + t.title}
      tick={t.stage}
      className={bulk.checked(t.id) ? "chosen" : ""}
      late={!!t.due && t.due < p.now}
      meta={
        t.due && localDay(t.due) === localDay(p.now) && !t.dateOnly
          ? time(t.due)
          : dueText(t, p.now)
      }
      picked={
        bulk.active ? (
          <input
            type="checkbox"
            aria-label={t.title}
            checked={bulk.checked(t.id)}
            onChange={() => {}}
            onClick={(e) => bulk.click(e, t.id)}
          />
        ) : undefined
      }
      finish={(run) =>
        run(() =>
          p.act(tr("完成"), "tasks", t.id, (row) => {
            if (row.stage === t.stage) move(row, "done");
          }),
        )
      }
      open={(e) => {
        if (!bulk.click(e, t.id)) p.openTask(t.id);
      }}
    />
  );
}
function finishReminder(
  entry: ScheduleEntry,
  p: Shared,
  run: (fn: () => void) => void,
) {
  if (nextDates(entry, Date.now()).ask) p.ask(entry.id);
  else
    run(() =>
      p.act(tr("完成"), "schedule", entry.id, (row) =>
        complete(row, Date.now()),
      ),
    );
}
function ReminderLine({ entry, p }: { entry: ScheduleEntry; p: Shared }) {
  const slot = currentSlot(entry);
  return (
    <Line
      title={slot.title}
      glyph={<Bell size={14} aria-label={pick("提醒", "Reminder")} />}
      late
      meta={dayName(slot.day, p.now) + (slot.time ? " " + slot.time : "")}
      finish={(run) => finishReminder(entry, p, run)}
      open={() => p.go("calendar", entry.id)}
    />
  );
}
function LoanLine({ due, p }: { due: Due; p: Shared }) {
  const { loan, row } = due;
  const [amount, edit] = useState<string>();
  const late = row.day < localDay(p.now);
  function pay(actual: number) {
    p.act(pick("已还款", "Paid"), "loans", loan.id, (l) => {
      const item = l.installments.find((x) => x.id === row.id);
      if (!item) return;
      if (item.estimated) {
        item.amount = actual;
        delete item.estimated;
      }
      item.paid = actual;
      item.paidAt = Date.now();
    });
  }
  const value = amount === undefined ? undefined : parseAmount(amount);
  // An estimate becomes the real figure as it is paid.
  if (amount !== undefined)
    return (
      <form
        className="task-line td-pay"
        onSubmit={(e) => {
          e.preventDefault();
          if (value) pay((row.paid ?? 0) + value);
        }}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.stopPropagation();
          edit(undefined);
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) edit(undefined);
        }}
      >
        <HandCoins size={16} aria-hidden />
        <span>{loanName(loan)}</span>
        <input
          autoFocus
          className="field"
          inputMode="decimal"
          aria-label={pick("实际还款金额", "Amount paid") + " " + loan.currency}
          aria-invalid={!value}
          value={amount}
          onFocus={(e) => e.target.select()}
          onChange={(e) => edit(e.target.value)}
        />
        <small>{loan.currency}</small>
        <button
          className="icon"
          title={pick("确认还款", "Mark as paid")}
          disabled={!value}
        >
          <Check size={17} />
        </button>
      </form>
    );
  return (
    <Line
      title={loanName(loan)}
      glyph={<HandCoins size={14} aria-label={pick("还款", "Repayment")} />}
      late={late}
      meta={(late ? dayName(row.day, p.now) + "  " : "") + owed(due)}
      finish={(run) => {
        if (row.estimated) edit((outstanding(row) / 100).toFixed(2));
        else run(() => pay(row.amount));
      }}
      open={() => p.go("repayments", loan.id)}
    />
  );
}
type Entry = { key: string; when: number; node: ReactNode };
function Group({
  title,
  rows,
  tone,
}: {
  title: string;
  rows: Entry[];
  tone?: "late" | "doing";
}) {
  if (!rows.length) return null;
  return (
    <section className="task-group" data-tone={tone}>
      <h2 className="group-title">
        {title}
        <span>{rows.length}</span>
      </h2>
      {rows.map((row) => (
        <div key={row.key}>{row.node}</div>
      ))}
    </section>
  );
}

/* 今日时间线：一笔划到此刻 */
function starts(o: Occurrence, today: string) {
  return o.day < today || !o.time ? 0 : at(o.day, o.time);
}
function ends(o: Occurrence) {
  if (o.endTime) return at(o.endDay ?? o.day, o.endTime);
  if (o.time && !o.endDay) return at(o.day, o.time) + 3600000;
  return at(next(o.endDay ?? o.day), "00:00");
}
function Moment({ o, p, today }: { o: Occurrence; p: Shared; today: string }) {
  const [done, set] = useState(false);
  const event = o.entry.kind === "event";
  const running = !event || (starts(o, today) <= p.now && ends(o) > p.now);
  const over = event && ends(o) <= p.now;
  const from = o.day < today ? "" : o.time;
  const till =
    event && o.endTime && (o.endDay ?? o.day) === today ? o.endTime : "";
  return (
    <li
      className={[
        "tl-row",
        o.entry.kind,
        over && "over",
        event && running && "running",
        done && "checking",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <time>
        {!event && o.day < today
          ? dayName(o.day, p.now)
          : from || (till ? "–" : pick("全天", "All day"))}
      </time>
      {event ? (
        <i className="tl-bar" aria-hidden />
      ) : (
        <button
          className="tick"
          aria-label={tr("完成 {title}", { title: o.title })}
          onClick={() =>
            !done &&
            finishReminder(o.entry, p, (fn) => {
              set(true);
              setTimeout(() => {
                fn();
                set(false);
              }, 240);
            })
          }
        >
          <i>{done && <Check size={13} strokeWidth={3} />}</i>
        </button>
      )}
      <button
        className="tl-title"
        title={o.title}
        onClick={() => p.go("calendar", o.entry.id)}
      >
        {o.title}
      </button>
      {till && <time className="tl-till">{till}</time>}
    </li>
  );
}
function useDay(p: Props, loans: Due[]) {
  const today = localDay(p.now);
  const last = next(today, 6);
  const { schedule } = p.data;
  const all = useMemo(
    () => occurrences(schedule, today, last),
    [schedule, today, last],
  );
  // Yesterday's reminder stays quiet here until nine, then joins Overdue.
  const waiting = useMemo(
    () =>
      schedule
        .filter((e) => e.kind === "reminder" && !e.deleted && !e.completed)
        .map((entry): Occurrence => {
          const slot = currentSlot(entry);
          return { ...slot, entry, slot: slot.day, projected: false };
        })
        .filter((o) => (o.endDay ?? o.day) < today && !missed(o.entry, p.now)),
    [schedule, today, p.now],
  );
  const now = all
    .filter((o) => o.day <= today && !o.projected)
    .sort((a, b) => starts(a, today) - starts(b, today));
  const before = now.filter((o) => starts(o, today) <= p.now);
  const after = now.filter((o) => starts(o, today) > p.now);
  const ahead = [
    ...all
      // Later repeats of a reminder still waiting today would only be noise.
      .filter((o) => o.day > today && !o.projected)
      .map((o) => ({
        key: o.entry.id + o.slot,
        day: o.day,
        time: o.time,
        title: o.title,
        glyph: o.entry.kind === "reminder" ? Bell : undefined,
        open: () => p.go("calendar", o.entry.id),
        meta: o.time,
      })),
    ...loans
      .filter((d) => d.row.day > today && d.row.day <= last)
      .map((d) => ({
        key: d.row.id,
        day: d.row.day,
        time: "",
        title: loanName(d.loan),
        glyph: HandCoins,
        open: () => p.go("repayments", d.loan.id),
        meta: owed(d),
      })),
  ].sort(
    (a, b) =>
      a.day.localeCompare(b.day) || (a.time ?? "").localeCompare(b.time ?? ""),
  );
  return { waiting, before, after, ahead: ahead.slice(0, 12) };
}
type Day = ReturnType<typeof useDay>;
function Timeline({ p, day }: { p: Shared; day: Day }) {
  const today = localDay(p.now);
  const line = (o: Occurrence) => (
    <Moment key={o.entry.id + o.slot} o={o} p={p} today={today} />
  );
  // How much of the day has passed sets how far the stroke has been drawn.
  const start = dayStart(p.now);
  const passed = (p.now - start) / (dayStart(p.now, 1) - start);
  return (
    <article className="panel timeline">
      <ol aria-label={pick("今日日程", "Today's schedule")}>
        {day.waiting.map(line)}
        {day.before.map(line)}
        <li
          className="tl-now"
          style={{ "--passed": passed } as CSSProperties}
          aria-label={pick("现在 ", "Now ") + time(p.now)}
        >
          <time>{time(p.now)}</time>
          <i aria-hidden />
        </li>
        {day.after.map(line)}
      </ol>
      <Ahead rows={day.ahead} today={today} />
    </article>
  );
}
function Ahead({ rows, today }: { rows: Day["ahead"]; today: string }) {
  if (!rows.length) return null;
  return (
    <ul className="ahead" aria-label={pick("未来几天", "Coming up")}>
      {rows.map((row, i) => (
        <li key={row.key}>
          <time dateTime={row.day}>
            {rows[i - 1]?.day !== row.day &&
              (row.day === next(today)
                ? tr("明天")
                : weekday(row.day) + " " + Number(row.day.slice(-2)))}
          </time>
          <button title={row.title} onClick={row.open}>
            {row.glyph && <row.glyph size={13} aria-hidden />}
            <span>{row.title}</span>
          </button>
          {row.meta && <small>{row.meta}</small>}
        </li>
      ))}
    </ul>
  );
}
/** A reminder asks for attention from 09:00 on the day after it was set for. */
function missed(entry: ScheduleEntry, now: number) {
  const slot = currentSlot(entry);
  const today = localDay(now);
  return (slot.endDay ?? slot.day) < today && at(today) <= now;
}

/* 日期气泡：任意一天有什么 */
function Peek({
  p,
  tasks,
  loans,
  day,
  pickDay,
  close,
}: {
  p: Props;
  tasks: Task[];
  loans: Due[];
  day: string;
  pickDay: (day: string) => void;
  close: () => void;
}) {
  const date = new Date(noon(day));
  const year = date.getFullYear(),
    month = date.getMonth();
  const first = new Date(year, month, 1);
  const start = dayStart(first.getTime(), -((first.getDay() + 6) % 7));
  const days = Array.from({ length: 42 }, (_, i) =>
    localDay(dayStart(start, i)),
  );
  const { schedule } = p.data;
  const found = [
    ...tasks
      .filter((x) => x.due && pending(x))
      .map((x) => ({
        key: x.id,
        from: localDay(x.due!),
        to: localDay(x.due!),
        title: x.title,
        meta: x.dateOnly ? "" : time(x.due!),
        open: () => p.openTask(x.id),
      })),
    ...occurrences(schedule, days[0], days[41]).map((o) => ({
      key: o.entry.id + o.slot,
      from: o.day,
      to: o.endDay ?? o.day,
      title: o.title,
      meta: o.time ?? "",
      open: () => p.go("calendar", o.entry.id),
    })),
    ...loans.map((d) => ({
      key: d.row.id,
      from: d.row.day,
      to: d.row.day,
      title: loanName(d.loan),
      meta: owed(d),
      open: () => p.go("repayments", d.loan.id),
    })),
  ];
  const on = (key: string) => found.filter((x) => x.from <= key && x.to >= key);
  const list = on(day).sort((a, b) => a.meta.localeCompare(b.meta));
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const out = (e: PointerEvent) => {
      if (!ref.current?.parentElement?.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("pointerdown", out);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", out);
      document.removeEventListener("keydown", key);
    };
  }, [close]);
  const turn = (delta: number) =>
    pickDay(localDay(new Date(year, month + delta, 1).getTime()));
  return (
    <div className="peek pop" ref={ref}>
      <div className="row">
        <b>
          {current() === "zh"
            ? year + "年" + (month + 1) + "月"
            : date.toLocaleDateString("en-US", {
                year: "numeric",
                month: "long",
              })}
        </b>
        <div className="row">
          <button className="icon" title={tr("上月")} onClick={() => turn(-1)}>
            <ChevronLeft size={17} />
          </button>
          <button onClick={() => pickDay(localDay(p.now))}>{tr("今天")}</button>
          <button className="icon" title={tr("下月")} onClick={() => turn(1)}>
            <ChevronRight size={17} />
          </button>
        </div>
      </div>
      <div className="month">
        {(current() === "zh"
          ? [..."一二三四五六日"]
          : ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"]
        ).map((w, i) => (
          <small key={i}>{w}</small>
        ))}
        {days.map((key) => (
          <button
            key={key}
            title={key}
            aria-pressed={day === key}
            className={
              (Number(key.slice(5, 7)) !== month + 1 ? "faint" : "") +
              (on(key).length ? " marked" : "")
            }
            onClick={() => pickDay(key)}
          >
            {Number(key.slice(-2))}
          </button>
        ))}
      </div>
      <button className="peek-day" onClick={() => p.go("calendar", day)}>
        {dayName(day, p.now)}
        {list.length > 0 && <small>{n("{n} 项", list.length)}</small>}
        <ArrowUpRight
          size={15}
          aria-label={pick("打开日历", "Open calendar")}
        />
      </button>
      {list.map((row) => (
        <button
          className="result"
          key={row.key}
          onClick={() => {
            close();
            row.open();
          }}
        >
          <span>{row.title}</span>
          {row.meta}
        </button>
      ))}
    </div>
  );
}

/* 简报的来源：一处直接打开，多处就地展开挑选 */
function describe(d: Data, { kind, id }: QuickRef, now: number) {
  const match = (row: { id: string }) => row.id === id;
  if (kind === "task") {
    const x = d.tasks.find(match)!;
    const due = dueText(x, now);
    return {
      title: x.title,
      meta: tr(areas[x.area]) + (due ? " · " + due : ""),
    };
  }
  if (kind === "schedule") {
    const entry = d.schedule.find(match)!;
    const slot = currentSlot(entry);
    return {
      title: slot.title,
      meta: [
        entry.kind === "event"
          ? pick("日程", "Event")
          : pick("提醒", "Reminder"),
        entry.kind === "event" && entry.repeat
          ? pick("重复", "Repeating")
          : [dayName(slot.day, now), slot.time].filter(Boolean).join(" "),
      ].join(" · "),
    };
  }
  if (kind === "loan")
    return {
      title: loanName(d.loans.find(match)!),
      meta: pick("还款", "Repayment"),
    };
  if (kind === "note") {
    return {
      title: digest(visible(d.notes.find(match)!)).name,
      meta: pick("随记", "Note"),
    };
  }
  if (kind === "board")
    return { title: d.boards.find(match)!.name, meta: tr("白板") };
  return { title: dayName(id, now), meta: pick("日期", "Date") };
}
function BriefLine({
  line: { text, sources },
  p,
}: {
  line: NonNullable<Props["brief"]>[number];
  p: Props;
}) {
  const [open, expand] = useState(false);
  const list = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const refs = sources.filter((ref) => reachable(p.data, ref));
  if (!refs.length) return <li>{text}</li>;
  if (refs.length === 1)
    return (
      <li>
        <button onClick={() => follow(p, refs[0])}>
          {text}
          <ArrowUpRight size={14} aria-hidden />
        </button>
      </li>
    );
  return (
    <li
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.stopPropagation();
        expand(false);
        toggle.current?.focus();
      }}
    >
      <button
        ref={toggle}
        aria-expanded={open}
        aria-controls={open ? list : undefined}
        onClick={() => expand(!open)}
      >
        {text}
        <ChevronDown size={14} aria-hidden />
      </button>
      {open && (
        <ul id={list} aria-label={pick("来源", "Sources")}>
          {refs.map((ref) => {
            const { title, meta } = describe(p.data, ref, p.now);
            return (
              <li key={ref.kind + ref.id}>
                <button onClick={() => follow(p, ref)}>
                  <span>{title}</span> <small>{meta}</small>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

function RefreshBrief({ p }: { p: Props }) {
  const { refreshBrief, briefBusy: busy, briefFailed: failed } = p;
  // Only a failure the user asked for is worth interrupting them with.
  const asked = useRef<"" | "clicked" | "running">("");
  useEffect(() => {
    if (!asked.current) return;
    if (busy) asked.current = "running";
    else if (failed || asked.current === "running") {
      asked.current = "";
      if (failed)
        p.toast(
          pick(
            "简报刷新失败，请重试",
            "Couldn’t refresh the brief. Try again.",
          ),
        );
    }
  }, [busy, failed]);
  const label = pick("刷新简报", "Refresh brief");
  return (
    <button
      className={"icon brief-refresh" + (failed && !busy ? " failed" : "")}
      title={label}
      aria-label={label}
      aria-busy={!!busy}
      // Stays focusable, so keyboard focus is not lost while it runs.
      aria-disabled={!!busy}
      onClick={() => {
        if (busy) return;
        asked.current = "clicked";
        refreshBrief?.();
      }}
    >
      <RefreshCw size={17} aria-hidden />
    </button>
  );
}

export default function Today(p: Props) {
  const [area, set] = useState<Area | "">("");
  const [day, pickDay] = useState<string>();
  const [asking, ask] = useState<string>();
  const { data, now } = p;
  const today = localDay(now);
  const tasks = useMemo(
    () => data.tasks.filter((x) => !area || x.area === area),
    [area, data.tasks],
  );
  const loans = useMemo(() => dues(data.loans), [data.loans]);
  const date = day ?? today;
  useEffect(() => setQuickRefs([{ kind: "date", id: date }]), [date]);
  const filtered = !!area;
  useEffect(() => {
    p.briefFiltered?.(filtered);
    return () => p.briefFiltered?.(false);
  }, [filtered]);
  const plan = useDay(p, loans);
  // Without anything on today's clock, one panel is enough for the whole day.
  const timed =
    !area && plan.waiting.length + plan.before.length + plan.after.length > 0;
  const g = groups(tasks, now);
  const bulk = useSelection(
    [...g.late, ...g.doing, ...g.today],
    p.update,
    p.toast,
  );
  const { act, pill } = useUndo(p);
  const shared: Shared = { ...p, bulk, act, ask };
  const asked = data.schedule.find((e) => e.id === asking && !e.deleted);

  const line = (x: Task): Entry => ({
    key: x.id,
    when: x.due ?? Infinity,
    node: <TaskLine t={x} p={shared} />,
  });
  const loanLine = (due: Due): Entry => ({
    key: due.row.id,
    when: at(due.row.day, "23:59"),
    node: <LoanLine due={due} p={shared} />,
  });
  // Dates, reminders and money belong to the whole day, not to one area.
  const whole = !area && !bulk.active;
  const late = [
    ...g.late.map(line),
    ...(whole
      ? [
          ...data.schedule
            .filter(
              (e) =>
                e.kind === "reminder" &&
                !e.deleted &&
                !e.completed &&
                missed(e, now),
            )
            .map((entry): Entry => {
              const slot = currentSlot(entry);
              return {
                key: entry.id,
                when: at(slot.day, slot.time),
                node: <ReminderLine entry={entry} p={shared} />,
              };
            }),
          ...loans.filter((d) => d.row.day < today).map(loanLine),
        ]
      : []),
  ].sort((a, b) => a.when - b.when);
  const due = [
    ...g.today.map(line),
    ...(whole ? loans.filter((d) => d.row.day === today).map(loanLine) : []),
  ];
  const doing = g.doing.map(line);
  return (
    <div className="dashboard">
      <header className="page-head" {...windowDrag}>
        <div className="date-title">
          <h1>
            <button
              className="date"
              aria-expanded={!!day}
              onClick={() => pickDay(day ? undefined : today)}
            >
              {new Date(now).toLocaleDateString(locale(), {
                month: "long",
                day: "numeric",
              })}
              <span>
                {new Date(now).toLocaleDateString(locale(), {
                  weekday: "short",
                })}
              </span>
              <ChevronDown size={18} />
            </button>
          </h1>
          {day && (
            <Peek
              p={p}
              tasks={tasks}
              loans={loans}
              day={day}
              pickDay={pickDay}
              close={() => pickDay(undefined)}
            />
          )}
        </div>
        <div className="row">
          {p.refreshBrief && !filtered && <RefreshBrief p={p} />}
          {bulk.controls}
          <label className="area-filter">
            {tr(area ? areas[area] + "区" : "全部区域")}{" "}
            <ChevronDown size={17} />
            <select
              aria-label={tr("筛选区域")}
              value={area}
              onChange={(e) => {
                bulk.reset();
                set(e.target.value as Area | "");
              }}
            >
              <option value="">{tr("全部区域")}</option>
              <option value="work">{tr("工作区")}</option>
              <option value="life">{tr("生活区")}</option>
            </select>
          </label>
        </div>
      </header>
      {!area && <Daily {...p} />}
      <div className={timed ? "dashboard-grid" : "dashboard-grid solo"}>
        <article className="panel agenda">
          {p.serverToday?.text && !area && (
            <section
              className="today-brief today-server"
              aria-label={pick("AI 简报", "AI brief")}
            >
              <Sparkles size={16} aria-hidden />
              <div>
                <Markdown body={p.serverToday.text} />
                <small>{time(p.serverToday.at)}</small>
              </div>
            </section>
          )}
          {!!p.brief?.length && !area && (
            <section
              className="today-brief"
              aria-label={pick("AI 简报", "AI brief")}
            >
              <Sparkles size={16} aria-hidden />
              <ul>
                {p.brief.map((line, i) => (
                  <BriefLine key={i + line.text} line={line} p={p} />
                ))}
              </ul>
            </section>
          )}
          <Group title={tr("已逾期")} rows={late} tone="late" />
          <Group title={tr("进行中")} rows={doing} tone="doing" />
          <Group title={tr("今日到期")} rows={due} />
          {!late.length && !doing.length && !due.length && (
            <div className="quiet">
              <CheckCheck size={30} strokeWidth={1.4} />
              {tr("今日暂无待处理任务")}
            </div>
          )}
          {!area && !timed && <Ahead rows={plan.ahead} today={today} />}
        </article>
        {timed && <Timeline p={shared} day={plan} />}
      </div>
      {pill}
      {asked && (
        <Suspense fallback={null}>
          <CompleteReminder p={p} entry={asked} close={() => ask(undefined)} />
        </Suspense>
      )}
    </div>
  );
}
