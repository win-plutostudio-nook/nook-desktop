import { produce } from "immer";
import {
  Bell,
  CalendarDays,
  Check,
  CircleAlert,
  History,
  Plus,
  Presentation,
  Repeat as Again,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { DateField, TimeField } from "./DateTime";
import { pick, t } from "./i18n";
import {
  localDay,
  time as clockOf,
  uid,
  type Appointment,
  type Props,
  type Repeat,
  type ScheduleEntry,
} from "./model";
import { MeetingLinks } from "./MeetingLinks";
import { at, conflicts, currentSlot, editEntry, occurrences } from "./planner";
import { Cadence, Choice, NoteLinks, Sheet, Stepper, Until } from "./Sheet";
import { addDays, dayLabel, daysBetween, span, unitLabel } from "./when";

type Kind = ScheduleEntry["kind"];
const usual: Record<Kind, number[]> = { event: [], reminder: [0] };
type Form = Appointment & {
  kind: Kind;
  repeat?: Repeat;
  noteIds: string[];
};
const clock = (minutes: number) =>
  [Math.floor(minutes / 60), minutes % 60]
    .map((x) => String(x).padStart(2, "0"))
    .join(":");
const slotOf = (f: Form): Appointment => {
  const single = f.kind === "reminder";
  return {
    title: f.title.trim(),
    body: f.body,
    day: f.day,
    time: f.time,
    endDay: !single && f.endDay && f.endDay > f.day ? f.endDay : undefined,
    endTime: single || !f.time ? undefined : f.endTime,
    minutesBefore: [...f.minutesBefore].sort((a, b) => a - b),
  };
};

const unit = { minute: 1, hour: 60, day: 1440, week: 10080 };
type Unit = keyof typeof unit;
const unitName = (u: Unit, n: number) =>
  u === "minute"
    ? pick("分钟", "min")
    : u === "hour"
      ? pick("小时", "hr")
      : unitLabel(u, n);
export function alertLabel(minutes: number, allDay: boolean) {
  if (allDay) {
    const days = Math.ceil((minutes - 540) / 1440);
    const when = clock(540 - minutes + days * 1440);
    const name =
      days <= 0
        ? pick("当天", "On the day")
        : pick(
            `提前 ${days} 天`,
            `${days} ${days === 1 ? "day" : "days"} before`,
          );
    return name + " " + when;
  }
  if (!minutes) return pick("准时", "On time");
  const u = (["week", "day", "hour", "minute"] as const).find(
    (k) => minutes % unit[k] === 0,
  )!;
  const n = minutes / unit[u];
  return pick(`提前 ${n} ${unitName(u, n)}`, `${n} ${unitName(u, n)} before`);
}

function Alerts({
  value,
  allDay,
  onChange,
}: {
  value: number[];
  allDay: boolean;
  onChange: (next: number[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [n, setN] = useState(allDay ? 3 : 30);
  const [chosen, setUnit] = useState<Unit>(allDay ? "day" : "minute");
  const u = allDay && unit[chosen] < 1440 ? "day" : chosen;
  const common = allDay ? [0, 1440] : [0, 10, 60, 1440];
  const rows = [...new Set([...common, ...value])].sort((a, b) => a - b);
  const flip = (m: number) =>
    onChange(value.includes(m) ? value.filter((x) => x !== m) : [...value, m]);
  const next = Math.min(525600, n * unit[u]);
  return (
    <div className="plan-line" role="group" aria-label={pick("提醒", "Alerts")}>
      <Bell size={15} />
      {rows.map((m) => (
        <button
          type="button"
          className="chip"
          key={m}
          aria-pressed={value.includes(m)}
          onClick={() => flip(m)}
        >
          {alertLabel(m, allDay)}
        </button>
      ))}
      <button
        type="button"
        className="icon"
        aria-expanded={open}
        title={pick("添加提醒", "Add alert")}
        onClick={() => setOpen(!open)}
      >
        {open ? <X size={15} /> : <Plus size={15} />}
      </button>
      {open && (
        <span className="plan-line">
          {pick("提前", "")}
          <Stepper
            label={pick("提前量", "Lead time")}
            value={n}
            onChange={setN}
          />
          <select
            className="field"
            aria-label={pick("提前单位", "Lead time unit")}
            value={u}
            onChange={(e) => setUnit(e.target.value as Unit)}
          >
            {(Object.keys(unit) as Unit[])
              .filter((k) => !allDay || unit[k] >= 1440)
              .map((k) => (
                <option key={k} value={k}>
                  {unitName(k, n)}
                </option>
              ))}
          </select>
          {pick("", "before")}
          <button
            type="button"
            className="chip"
            disabled={value.includes(next)}
            onClick={() => {
              onChange([...value, next]);
              setOpen(false);
            }}
          >
            {pick("添加", "Add")}
          </button>
        </span>
      )}
    </div>
  );
}

function Past({
  entry,
  open,
  now,
}: {
  entry: ScheduleEntry;
  open?: number;
  now: number;
}) {
  const rows = [...(entry.history ?? [])].sort((a, b) => b.done - a.done);
  if (!rows.length) return null;
  return (
    <details className="past" open={open !== undefined || !!entry.completed}>
      <summary>
        <History size={15} />
        {pick("完成记录", "Completed")} <span>{rows.length}</span>
      </summary>
      {rows.map((row) => (
        <details key={row.done} open={row.done === open}>
          <summary>
            <Check size={14} />
            <span>{dayLabel(row.day, now)}</span>
            <small>{row.title !== currentSlot(entry).title && row.title}</small>
          </summary>
          <div>
            <p>
              {pick("计划", "Planned")} {span(row, now)}
            </p>
            <p>
              {pick("完成", "Done")} {dayLabel(localDay(row.done), now)}{" "}
              {clockOf(row.done)}
            </p>
            {row.body && <p className="past-body">{row.body}</p>}
          </div>
        </details>
      ))}
    </details>
  );
}

export function ScheduleSheet({
  p,
  entry,
  day,
  past,
  close,
}: {
  p: Props;
  // Absent while creating on `day`.
  entry?: ScheduleEntry;
  day: string;
  // Completion time of the history record that was opened.
  past?: number;
  close: () => void;
}) {
  const [initial] = useState<Form>(() =>
    entry
      ? {
          ...currentSlot(entry),
          kind: entry.kind,
          repeat: entry.repeat,
          noteIds: entry.noteIds ?? [],
        }
      : {
          kind: "event",
          title: "",
          body: "",
          day,
          minutesBefore: [],
          noteIds: [],
        },
  );
  const [opened] = useState(entry);
  const [f, set] = useState(initial);
  const [scope, askScope] = useState(false);
  const [stale, warn] = useState(false);
  const closed = !!entry?.completed;
  const event = f.kind === "event";
  const allDay = !f.time;
  const slot = slotOf(f);
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  const moved = !same(slot, slotOf(initial));
  const paced = !same(f.repeat, initial.repeat);
  const linked = !same(f.noteIds, initial.noteIds);
  const dirty = moved || paced || linked || f.kind !== initial.kind;
  const ends = slot.endDay ?? slot.day;
  const backwards =
    !!slot.endTime && ends === slot.day && slot.endTime <= slot.time!;
  const change = (patch: Partial<Form>) => {
    askScope(false);
    set((old) => ({ ...old, ...patch }));
  };
  // The end follows the start, so moving an entry keeps its length.
  function setDay(next: string) {
    if (!next) return;
    change({
      day: next,
      endDay: f.endDay && addDays(next, daysBetween(f.day, f.endDay)),
      repeat:
        f.repeat?.until && f.repeat.until < next
          ? { ...f.repeat, until: next }
          : f.repeat,
    });
  }
  function setTime(next: string) {
    if (!next) return change({ time: undefined, endTime: undefined });
    if (!event) return change({ time: next });
    const minutes = (s: string) => +s.slice(0, 2) * 60 + +s.slice(3);
    if (f.time && !f.endTime) return change({ time: next });
    const length = f.time
      ? daysBetween(f.day, ends) * 1440 + minutes(f.endTime!) - minutes(f.time)
      : daysBetween(f.day, ends) * 1440 + 60;
    const end = minutes(next) + length;
    const days = Math.max(0, Math.floor(end / 1440));
    change({
      time: next,
      endTime: clock(((end % 1440) + 1440) % 1440),
      endDay: days ? addDays(f.day, days) : undefined,
    });
  }
  function apply(row: ScheduleEntry, onlyThis: boolean) {
    if (moved || paced) editEntry(row, { ...slot, repeat: f.repeat }, onlyThis);
    if (linked) row.noteIds = f.noteIds;
  }
  const blank = !slot.title;
  const draft = useMemo<ScheduleEntry>(() => {
    if (opened) return produce(opened, (row) => void apply(row, false));
    return {
      id: "draft",
      created: 0,
      ...slot,
      kind: f.kind,
      repeat: f.repeat,
      noteIds: f.noteIds,
    };
  }, [f]);
  const clashes = useMemo(
    () =>
      closed || backwards || (opened && !moved && !paced)
        ? []
        : conflicts(
            p.data.schedule.filter((x) => !x.deleted),
            draft,
          ),
    [draft, p.data.schedule],
  );
  const today = localDay(p.now);
  const coming = useMemo(() => {
    if (!f.repeat || closed) return [];
    const from = !event || draft.day > today ? draft.day : today;
    const reach = { day: 4, week: 28, month: 125, year: 1470 }[f.repeat.unit];
    return occurrences(
      [draft],
      from,
      addDays(from, Math.min(36500, reach * f.repeat.interval)),
    ).slice(0, 4);
  }, [draft, today]);
  function commit(onlyThis: boolean) {
    if (!opened) {
      const row = { ...draft, id: uid(), created: Date.now() };
      p.update((d) => {
        d.schedule.push(row);
      });
      return close();
    }
    const latest = (p.readData?.() ?? p.data).schedule.find(
      (x) => x.id === opened.id,
    );
    if (!latest || latest.deleted || !same(latest, opened)) return warn(true);
    p.update((d) => {
      const row = d.schedule.find((x) => x.id === opened.id);
      if (row) apply(row, onlyThis);
    });
    close();
  }
  function save() {
    if (opened?.repeat && !event && moved && !paced) askScope(true);
    else commit(false);
  }
  const kinds = [
    ["event", pick("日程", "Event")],
    ["reminder", pick("提醒", "Reminder")],
  ] as const;
  return (
    <Sheet
      title={kinds.find(([k]) => k === f.kind)![1]}
      close={close}
      dirty={dirty}
      valid={!blank && !backwards}
      save={save}
      saveLabel={clashes.length ? pick("仍然保存", "Save anyway") : undefined}
      error={
        stale
          ? pick(
              "原内容有新改动，请重新打开",
              "This changed elsewhere. Reopen to review.",
            )
          : undefined
      }
      remove={
        entry &&
        (() => {
          p.update((d) => {
            const row = d.schedule.find((x) => x.id === entry.id);
            if (row) row.deleted = Date.now();
          });
          p.toast(t("移至回收站"));
          close();
        })
      }
      tools={
        entry &&
        ((leave) => (
          <button
            className="icon"
            title={t("关联白板")}
            onClick={() =>
              leave(() => {
                close();
                p.link("schedule", entry.id);
              })
            }
          >
            <Presentation size={18} />
          </button>
        ))
      }
      ask={
        scope
          ? {
              cancel: () => askScope(false),
              view: (
                <>
                  <button
                    className="subtle scope-one"
                    autoFocus
                    onClick={() => commit(true)}
                  >
                    {pick("仅这次", "Only this one")}
                  </button>
                  <button className="primary" onClick={() => commit(false)}>
                    {pick("这次及以后", "This and later")}
                  </button>
                </>
              ),
            }
          : undefined
      }
    >
      {(leave) => (
        <>
          <textarea
            className={"edit-name" + (closed ? " finished" : "")}
            rows={1}
            data-focus={entry ? undefined : true}
            aria-label={pick("名称", "Title")}
            placeholder={pick("名称", "Title")}
            readOnly={closed}
            value={f.title}
            onChange={(e) =>
              change({ title: e.target.value.replace(/\n/g, " ") })
            }
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              if (dirty && !blank && !backwards) save();
            }}
          />
          {!entry && (
            <div className="plan-line">
              <Choice
                label={pick("类型", "Type")}
                value={f.kind}
                options={kinds}
                onChange={(kind) =>
                  change({
                    kind,
                    time: kind === "reminder" ? (f.time ?? "09:00") : f.time,
                    minutesBefore: same(f.minutesBefore, usual[f.kind])
                      ? usual[kind]
                      : f.minutesBefore,
                  })
                }
              />
            </div>
          )}
          {closed ? (
            <div className="plan-line">
              <CalendarDays size={15} />
              {span(slot, p.now)}
            </div>
          ) : (
            <>
              <div className="plan-line">
                <CalendarDays size={15} />
                <DateField
                  label={pick("日期", "Date")}
                  value={f.day}
                  onChange={setDay}
                />
                {!allDay && (
                  <TimeField
                    label={pick("时间", "Time")}
                    value={f.time ?? ""}
                    onChange={setTime}
                  />
                )}
                {event && (
                  <>
                    <span aria-hidden>–</span>
                    <DateField
                      label={pick("结束日期", "End date")}
                      value={ends}
                      min={f.day}
                      onChange={(next) => next && change({ endDay: next })}
                    />
                    {!allDay && (
                      <TimeField
                        label={pick("结束时间", "End time")}
                        value={f.endTime ?? ""}
                        onChange={(next) =>
                          change({ endTime: next || undefined })
                        }
                      />
                    )}
                  </>
                )}
                <button
                  type="button"
                  className="chip"
                  aria-pressed={allDay}
                  onClick={() => setTime(allDay ? "09:00" : "")}
                >
                  {pick("全天", "All day")}
                </button>
              </div>
              {backwards && (
                <p role="alert" className="danger">
                  {pick("结束要晚于开始", "End must be after the start")}
                </p>
              )}
              {clashes.length > 0 && (
                <div className="clash" role="status">
                  <CircleAlert size={16} />
                  <span>
                    {clashes.slice(0, 3).map((x) => (
                      <b key={x.id}>
                        {x.title}
                        {x.time && (
                          <small>
                            {x.time}
                            {x.endTime && "–" + x.endTime}
                          </small>
                        )}
                      </b>
                    ))}
                    {clashes.length > 3 && <small>+{clashes.length - 3}</small>}
                  </span>
                </div>
              )}
              <Alerts
                key={String(allDay)}
                value={f.minutesBefore}
                allDay={allDay}
                onChange={(minutesBefore) => change({ minutesBefore })}
              />
              <div className="plan-line">
                <Again size={15} />
                <button
                  type="button"
                  className="chip"
                  aria-pressed={!!f.repeat}
                  onClick={() =>
                    change({
                      repeat: f.repeat
                        ? undefined
                        : (initial.repeat ?? { unit: "week", interval: 1 }),
                    })
                  }
                >
                  {pick("重复", "Repeat")}
                </button>
                {f.repeat && (
                  <Until
                    value={f.repeat.until}
                    min={f.day}
                    onChange={(until) => {
                      const { unit, interval } = f.repeat!;
                      change({
                        repeat: until
                          ? { unit, interval, until }
                          : { unit, interval },
                      });
                    }}
                  />
                )}
              </div>
              {f.repeat && (
                <div className="cadence">
                  <Cadence
                    value={f.repeat}
                    onChange={(repeat) => change({ repeat })}
                  />
                  <ol aria-label={pick("接下来", "Coming up")}>
                    {coming.map((x) => (
                      <li key={x.slot}>{dayLabel(x.day, p.now)}</li>
                    ))}
                  </ol>
                </div>
              )}
            </>
          )}
          {(!closed || f.body) && (
            <textarea
              className="task-notes"
              aria-label={t("备注")}
              placeholder={t("备注")}
              readOnly={closed}
              value={f.body}
              onChange={(e) => change({ body: e.target.value })}
            />
          )}
          <NoteLinks
            p={p}
            ids={f.noteIds}
            leave={leave}
            change={(noteIds) => change({ noteIds })}
          />
          {entry?.kind === "event" && (
            <MeetingLinks
              p={p}
              from={(m) => m.eventId === entry.id}
              leave={leave}
              record={entry.id}
            />
          )}
          {entry && <Past entry={entry} open={past} now={p.now} />}
        </>
      )}
    </Sheet>
  );
}

// A date-only reminder is late from the following day.
export const overdue = (slot: Appointment, now: number) =>
  slot.time ? at(slot.day, slot.time) < now : slot.day < localDay(now);
