import { Check, FileText, Link2, Minus, Plus, Trash2, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Modal } from "./Content";
import { visible } from "./checklist";
import { digest } from "./noteDigest";
import { DateField } from "./DateTime";
import { pick, t } from "./i18n";
import type { Props, Repeat } from "./model";
import { repeatLabel, unitLabel } from "./when";
import "./sheet.css";

export type Leave = (action: () => void) => void;

// The editor shell shared by calendar entries and repayment plans: it keeps
// unsaved work, answers Ctrl/⌘ S and yields to navigation like the task sheet.
export function Sheet({
  title,
  close,
  dirty,
  valid,
  save,
  saveLabel,
  remove,
  tools,
  ask,
  error,
  children,
}: {
  title: string;
  close: () => void;
  dirty: boolean;
  valid: boolean;
  save: () => void;
  saveLabel?: string;
  remove?: () => void;
  tools?: (leave: Leave) => ReactNode;
  // Replaces the footer while a choice is pending.
  ask?: { view: ReactNode; cancel: () => void };
  error?: string;
  children: (leave: Leave) => ReactNode;
}) {
  const [pending, confirm] = useState<() => void>();
  const leave: Leave = (action) => {
    if (dirty) confirm(() => action);
    else action();
  };
  const ready = dirty && valid;
  useEffect(() => {
    function guard(e: Event) {
      if (!dirty) return;
      e.preventDefault();
      const action = (e as CustomEvent<() => void>).detail;
      confirm(() => () => {
        close();
        action();
      });
    }
    function shortcut(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (ready && !ask) save();
      }
    }
    window.addEventListener("keydown", shortcut);
    window.addEventListener("nook-leave-task", guard);
    return () => {
      window.removeEventListener("keydown", shortcut);
      window.removeEventListener("nook-leave-task", guard);
    };
  });
  return (
    <Modal
      title={title}
      close={() => {
        if (ask) ask.cancel();
        else if (pending) confirm(undefined);
        else leave(close);
      }}
    >
      <div className="task-sheet plan-sheet">
        <div className="task-scroll">{children(leave)}</div>
        {error && <p role="alert">{error}</p>}
        {pending ? (
          <div key="discard" className="modal-actions leave" role="alert">
            <strong>{t("有未保存的更改")}</strong>
            <button
              className="subtle"
              autoFocus
              onClick={() => confirm(undefined)}
            >
              {t("继续编辑")}
            </button>
            <button className="danger subtle" onClick={pending}>
              {t("放弃更改")}
            </button>
          </div>
        ) : ask ? (
          <div key="ask" className="modal-actions leave">
            {ask.view}
          </div>
        ) : (
          <div key="actions" className="modal-actions">
            {remove && (
              <button
                className="icon"
                title={t("移至回收站")}
                onClick={() => leave(remove)}
              >
                <Trash2 size={17} />
              </button>
            )}
            {tools?.(leave)}
            <button className="primary" disabled={!ready} onClick={save}>
              {saveLabel ?? t("保存")}
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}

export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (next: T) => void;
}) {
  return (
    <div className="tabbed" role="group" aria-label={label}>
      {options.map(([k, text]) => (
        <button
          type="button"
          key={k}
          aria-pressed={k === value}
          onClick={() => onChange(k)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export function Stepper({
  label,
  value,
  min = 1,
  max = 999,
  onChange,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  onChange: (n: number) => void;
}) {
  const [blank, setBlank] = useState(false);
  const set = (n: number) =>
    onChange(Math.max(min, Math.min(max, Math.trunc(n))));
  return (
    <span className="stepper">
      <button
        type="button"
        tabIndex={-1}
        aria-label={label + " −1"}
        disabled={value <= min}
        onClick={() => set(value - 1)}
      >
        <Minus size={13} />
      </button>
      <input
        aria-label={label}
        type="number"
        min={min}
        max={max}
        value={blank ? "" : value}
        onBlur={() => setBlank(false)}
        onChange={(e) => {
          setBlank(!e.target.value);
          if (e.target.value) set(+e.target.value);
        }}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label={label + " +1"}
        disabled={value >= max}
        onClick={() => set(value + 1)}
      >
        <Plus size={13} />
      </button>
    </span>
  );
}

const presets: Repeat[] = [
  { unit: "day", interval: 1 },
  { unit: "week", interval: 1 },
  { unit: "week", interval: 2 },
  { unit: "month", interval: 1 },
  { unit: "year", interval: 1 },
];
export function Cadence({
  value,
  onChange,
  units = ["day", "week", "month", "year"],
}: {
  value: Repeat;
  onChange: (next: Repeat) => void;
  units?: Repeat["unit"][];
}) {
  const set = (next: Repeat) => onChange({ ...value, ...next });
  return (
    <div className="plan-line">
      <div
        className="tabbed"
        role="group"
        aria-label={pick("重复周期", "Frequency")}
      >
        {presets
          .filter((x) => units.includes(x.unit))
          .map((x) => (
            <button
              type="button"
              key={x.unit + x.interval}
              aria-pressed={
                x.unit === value.unit && x.interval === value.interval
              }
              onClick={() => set(x)}
            >
              {repeatLabel(x)}
            </button>
          ))}
      </div>
      <span className="plan-line">
        {pick("每", "Every")}
        <Stepper
          label={pick("间隔", "Interval")}
          value={value.interval}
          onChange={(interval) => set({ ...value, interval })}
        />
        <select
          className="field"
          aria-label={pick("间隔单位", "Interval unit")}
          value={value.unit}
          onChange={(e) =>
            set({ ...value, unit: e.target.value as Repeat["unit"] })
          }
        >
          {units.map((unit) => (
            <option key={unit} value={unit}>
              {unitLabel(unit, value.interval)}
            </option>
          ))}
        </select>
      </span>
    </div>
  );
}

export function Until({
  value,
  min,
  onChange,
}: {
  value?: string;
  min: string;
  onChange: (next?: string) => void;
}) {
  return (
    <span className="plan-line">
      {pick("止于", "Until")}
      <DateField
        label={pick("重复结束日期", "Repeat until")}
        value={value ?? ""}
        min={min}
        onChange={(day) => onChange(day || undefined)}
      />
      {value ? (
        <button
          type="button"
          className="icon"
          title={pick("一直重复", "Repeat forever")}
          onClick={() => onChange(undefined)}
        >
          <X size={14} />
        </button>
      ) : (
        <span aria-label={pick("一直重复", "Repeats forever")}>∞</span>
      )}
    </span>
  );
}

export function NoteLinks({
  p,
  ids,
  change,
  leave,
}: {
  p: Props;
  ids: string[];
  change: (ids: string[]) => void;
  leave: Leave;
}) {
  const [show, toggle] = useState(false);
  const [q, filter] = useState("");
  const rows = p.data.notes
    .filter((n) => !n.deleted)
    .map((n) => ({
      id: n.id,
      title: digest(visible(n)).name,
    }));
  const title = pick("关联随记", "Link notes");
  const flip = (id: string) =>
    change(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  return (
    <div className="related">
      {rows
        .filter((x) => ids.includes(x.id))
        .map((x) => (
          <span key={x.id}>
            <button
              type="button"
              title={x.title}
              onClick={() => leave(() => p.go("notes", x.id))}
            >
              <FileText size={14} />
              <span>{x.title}</span>
            </button>
            <button
              type="button"
              title={pick("取消关联", "Unlink")}
              onClick={() => flip(x.id)}
            >
              <X size={13} />
            </button>
          </span>
        ))}
      <button
        type="button"
        className="subtle"
        aria-label={title}
        title={title}
        onClick={() => {
          filter("");
          toggle(true);
        }}
      >
        <Link2 size={15} />
        {pick("随记", "Note")}
      </button>
      {show && (
        <Modal title={title} close={() => toggle(false)}>
          <input
            className="field"
            data-focus
            aria-label={title}
            placeholder={pick("搜索", "Search")}
            value={q}
            onChange={(e) => filter(e.target.value)}
          />
          <div className="results">
            {rows
              .filter((x) => x.title.toLowerCase().includes(q.toLowerCase()))
              .map((x) => (
                <button
                  type="button"
                  className="result"
                  key={x.id}
                  aria-pressed={ids.includes(x.id)}
                  onClick={() => flip(x.id)}
                >
                  <FileText size={16} />
                  <span>{x.title}</span>
                  {ids.includes(x.id) && <Check size={16} />}
                </button>
              ))}
          </div>
        </Modal>
      )}
    </div>
  );
}
