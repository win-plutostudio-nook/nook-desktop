import { Bell, CalendarDays, Plus, X } from "lucide-react";
import { useRef, useState } from "react";
import { DateField, TimeField } from "./DateTime";
import { calendarAlarm } from "./logic";
import { pick } from "./i18n";
import { alarmLabel, localDay, time, type Task } from "./model";
import "./schedule.css";

type Props = { value: Task; onChange: (next: Task) => void };

function Count({
  label,
  value,
  max,
  onChange,
  min = 1,
}: {
  label: string;
  value: number;
  max: number;
  min?: number;
  onChange: (n: number) => void;
}) {
  const [blank, setBlank] = useState(false);
  return (
    <input
      className="field"
      aria-label={label}
      type="number"
      min={min}
      max={max}
      value={blank ? "" : value}
      onBlur={() => setBlank(false)}
      onChange={(e) => {
        setBlank(!e.target.value);
        if (e.target.value)
          onChange(Math.max(min, Math.min(max, Math.trunc(+e.target.value))));
      }}
    />
  );
}

function Reminders({ value: t, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState("time");
  const kind = t.dateOnly ? "time" : mode;
  const [days, setDays] = useState(0);
  const [clock, setClock] = useState("09:00");
  const [minutes, setMinutes] = useState(30);
  const [pending, setPending] = useState(false);
  const unread = useRef(false);
  const add = useRef<HTMLButtonElement>(null);
  const alarms = t.alarmTimes ?? [];
  const standard: [number, string, string][] = [
    [0, pick("到期时", "When due"), pick("到期时", "When due")],
    [
      10,
      pick("提前 10 分钟", "10 minutes before"),
      pick("提前 10 分钟", "10 min before"),
    ],
    [
      60,
      pick("提前 1 小时", "1 hour before"),
      pick("提前 1 小时", "1 hr before"),
    ],
    [1440, pick("提前一天", "1 day before"), pick("提前一天", "1 day before")],
  ];
  function toggle(n: number) {
    onChange({
      ...t,
      reminders: t.reminders.includes(n)
        ? t.reminders.filter((m) => m !== n)
        : [...t.reminders, n],
    });
  }
  const duplicate =
    kind === "time"
      ? alarms.some((a) => a.daysBefore === days && a.time === clock)
      : t.reminders.includes(minutes);
  const pills = [
    ...alarms.map((a, i) => ({
      at: calendarAlarm(t.due!, a),
      text: alarmLabel(a),
      remove: () =>
        onChange({ ...t, alarmTimes: alarms.filter((_, j) => i !== j) }),
    })),
    ...(t.dateOnly ? [] : t.reminders)
      .filter((n) => !standard.some(([m]) => m === n))
      .map((n) => ({
        at: t.due! - n * 60000,
        text: pick("提前 " + n + " 分钟", n + " min before"),
        remove: () => toggle(n),
      })),
  ].sort((a, b) => a.at - b.at);
  return (
    <div className="reminder-group">
      <div className="ns-line">
        <span className="ns-caption">
          <Bell size={15} />
          {t.stage === "hold"
            ? pick("已暂停提醒", "Reminders paused")
            : pick("提醒", "Reminders")}
        </span>
        {pills.map(({ text, remove }) => (
          <button
            type="button"
            className="subtle ns-pill"
            aria-label={pick("移除提醒 ", "Remove reminder ") + text}
            title={pick("移除 ", "Remove ") + text}
            key={text}
            onClick={() => {
              remove();
              add.current?.focus();
            }}
          >
            {text}
            <X size={13} />
          </button>
        ))}
        <button
          type="button"
          className="icon"
          ref={add}
          aria-expanded={open}
          title={pick("添加提醒", "Add reminder")}
          onClick={() => setOpen(!open)}
        >
          <Plus size={16} />
        </button>
      </div>
      {!t.dateOnly && (
        <div className="options">
          {standard.map(([n, label, short]) => (
            <label key={n}>
              <input
                type="checkbox"
                aria-label={label}
                checked={t.reminders.includes(n)}
                onChange={() => toggle(n)}
              />
              {short}
            </label>
          ))}
        </div>
      )}
      {open && (
        <div
          className="ns-line ns-custom"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              e.preventDefault();
              setOpen(false);
              add.current?.focus();
            }
          }}
        >
          {!t.dateOnly && (
            <select
              aria-label={pick("提醒方式", "Reminder type")}
              className="field"
              value={kind}
              onChange={(e) => setMode(e.target.value)}
            >
              <option value="time">{pick("指定时间", "Local time")}</option>
              <option value="minutes">
                {pick("提前分钟数", "Minutes before")}
              </option>
            </select>
          )}
          {kind === "time" ? (
            <>
              <span className="ns-line">
                {pick("提前", "")}
                <Count
                  min={0}
                  max={365}
                  label={pick("提前天数", "Days before")}
                  value={days}
                  onChange={setDays}
                />
                {pick("天", days === 1 ? "day before" : "days before")}
              </span>
              <TimeField
                label={pick("提醒时间", "Reminder time")}
                value={clock}
                onChange={setClock}
                onPending={setPending}
              />
            </>
          ) : (
            <Count
              label={pick("分钟数", "Minutes")}
              value={minutes}
              max={525600}
              onChange={setMinutes}
            />
          )}
          <button
            type="button"
            className="subtle"
            disabled={duplicate || (kind === "time" && !clock)}
            onPointerDown={() => {
              unread.current = kind === "time" && pending;
            }}
            onClick={(e) => {
              // This press just reset unusable text; show that, don't add it.
              if (e.detail && unread.current) return;
              if (kind === "time")
                onChange({
                  ...t,
                  alarmTimes: [...alarms, { daysBefore: days, time: clock }],
                });
              else toggle(minutes);
              setOpen(false);
              add.current?.focus();
            }}
          >
            {duplicate ? pick("已添加", "Added") : pick("添加", "Add")}
          </button>
        </div>
      )}
    </div>
  );
}

export function Schedule(props: Props) {
  const { value: t, onChange } = props;
  const day = t.due ? localDay(t.due) : "",
    clock = t.due && !t.dateOnly ? time(t.due) : "";
  function date(day: string, clock: string) {
    if (!day)
      return onChange({
        ...t,
        due: undefined,
        dateOnly: undefined,
        reminders: [],
        alarmTimes: undefined,
      });
    const due = new Date(day + "T" + (clock || "23:59:59.999")).getTime();
    if (!Number.isFinite(due) || due < 0 || due > 253402300799999) return;
    onChange({
      ...t,
      due,
      dateOnly: !clock,
      reminders: clock ? t.reminders : [],
    });
  }
  if (t.stage === "long") return null;
  return (
    <details className="schedule" open={!!day}>
      <summary>
        <CalendarDays size={16} />
        {day
          ? pick("截止与提醒", "Due date and reminders")
          : pick("添加截止日期", "Add due date")}
      </summary>
      <div className="ns-line">
        <DateField
          label={pick("截止日期", "Due date")}
          value={day}
          onChange={(next) => date(next, clock)}
        />
        <TimeField
          label={pick("截止时间", "Due time")}
          value={clock}
          onChange={(next) => date(day || localDay(Date.now()), next)}
        />
        {clock && (
          <button
            type="button"
            className="subtle"
            onClick={() => date(day, "")}
          >
            {pick("仅日期", "Date only")}
          </button>
        )}
        {day && (
          <button
            type="button"
            className="icon"
            title={pick("清除截止日期", "Clear deadline")}
            onClick={() => date("", "")}
          >
            <X size={15} />
          </button>
        )}
      </div>
      {day && t.stage !== "done" && t.stage !== "reject" && (
        <Reminders {...props} />
      )}
    </details>
  );
}
