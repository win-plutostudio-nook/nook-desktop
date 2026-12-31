import {
  Bell,
  Check,
  ChevronRight,
  CircleCheckBig,
  ListPlus,
  Trash2,
  Undo2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { DateField, TimeField } from "./DateTime";
import { money, outstanding, parseAmount } from "./finance";
import { pick, t } from "./i18n";
import {
  localDay,
  uid,
  type Installment,
  type Loan,
  type Props,
  type Repeat,
} from "./model";
import { at, shift } from "./planner";
import { Cadence, Choice, Sheet, Stepper } from "./Sheet";
import { dayLabel } from "./when";

export const parseMoney = (text: string) =>
  parseAmount(text.replace(/[,，\s]/g, ""));
const plain = (amount: number) => (amount / 100).toFixed(amount % 100 ? 2 : 0);

// Unusable text never reaches the plan; leaving the field restores the amount.
export function Amount({
  label,
  value,
  onChange,
  focus,
}: {
  label: string;
  value?: number;
  onChange: (next?: number) => void;
  focus?: boolean;
}) {
  const [text, setText] = useState<string>();
  const shown = text ?? (value === undefined ? "" : plain(value));
  return (
    <input
      className="field pay-amount"
      inputMode="decimal"
      autoComplete="off"
      autoFocus={focus}
      placeholder="0.00"
      aria-label={label}
      aria-invalid={
        (!!text?.trim() && parseMoney(text) === undefined) || undefined
      }
      value={shown}
      onFocus={(e) => e.target.select()}
      onBlur={() => setText(undefined)}
      onChange={(e) => {
        const raw = e.target.value;
        setText(raw);
        const next = parseMoney(raw);
        if (next !== undefined) onChange(next);
        else if (!raw.trim()) onChange(undefined);
      }}
    />
  );
}

export type State = "paid" | "part" | "late" | "open" | "guess";
export const stateOf = (row: Installment, today: string): State =>
  !outstanding(row)
    ? "paid"
    : row.day < today
      ? "late"
      : row.paid
        ? "part"
        : row.estimated
          ? "guess"
          : "open";
export const byDay = (a: Installment, b: Installment) =>
  a.day.localeCompare(b.day);

// One bead per installment; long plans merge equal neighbours into a strip.
export function Beads({ rows, today }: { rows: Installment[]; today: string }) {
  const runs: { state: State; count: number }[] = [];
  const merge = rows.length > 36;
  for (const row of [...rows].sort(byDay)) {
    const state = stateOf(row, today);
    const last = runs.at(-1);
    if (merge && last?.state === state) last.count++;
    else runs.push({ state, count: 1 });
  }
  return (
    <span className={"beads" + (merge ? " merged" : "")} aria-hidden>
      {runs.map((x, i) => (
        <i
          key={i}
          data-state={x.state}
          style={merge ? { flexGrow: x.count } : undefined}
        />
      ))}
    </span>
  );
}

// Applied once typing is over. Paying more than was due is the real amount,
// and a fully paid installment is no longer an estimate.
function tidy(row: Installment): Installment {
  if (!row.paid || row.paid < row.amount) return row;
  const { estimated: _, ...rest } = row;
  return { ...rest, amount: row.paid };
}

const currencies = [
  "CNY",
  "HKD",
  "TWD",
  "USD",
  "EUR",
  "GBP",
  "JPY",
  "KRW",
  "SGD",
  "AUD",
  "CAD",
  "MYR",
  "THB",
  "INR",
];

function Generator({
  loan,
  today,
  add,
}: {
  loan: Loan;
  today: string;
  add: (rows: Installment[]) => void;
}) {
  const last = [...loan.installments].sort(byDay).at(-1);
  const [rule, setRule] = useState<Repeat>({ unit: "month", interval: 1 });
  const [picked, setStart] = useState<string>();
  const [count, setCount] = useState(12);
  const [mode, setMode] = useState<"each" | "total">("each");
  const [amount, setAmount] = useState(last?.amount);
  const [estimated, guess] = useState(false);
  const start = picked ?? (last ? shift(last.day, rule, 1) : today);
  const rows = useMemo(() => {
    if (!amount) return [];
    // Splitting a total keeps every cent: the last installment takes the rest.
    const each = mode === "each" ? amount : Math.floor(amount / count);
    return Array.from({ length: count }, (_, i) => ({
      day: shift(start, rule, i),
      amount: mode === "total" && i === count - 1 ? amount - each * i : each,
    })).filter((x) => x.amount > 0 && x.day.length === 10);
  }, [start, rule, count, amount, mode]);
  return (
    <div className="pay-make">
      <Cadence
        value={rule}
        onChange={setRule}
        units={["day", "week", "month", "year"]}
      />
      <div className="plan-line">
        <DateField
          label={pick("首期日期", "First date")}
          value={start}
          onChange={(day) => setStart(day || undefined)}
        />
        <span aria-hidden>×</span>
        <Stepper
          label={pick("期数", "Installments")}
          value={count}
          max={600}
          onChange={setCount}
        />
      </div>
      <div className="plan-line">
        <Choice
          label={pick("金额方式", "Amount is")}
          value={mode}
          onChange={setMode}
          options={[
            ["each", pick("每期", "Each")],
            ["total", pick("总额", "Total")],
          ]}
        />
        <Amount
          label={pick("金额", "Amount")}
          value={amount}
          onChange={setAmount}
        />
        <button
          type="button"
          className="chip"
          aria-pressed={estimated}
          onClick={() => guess(!estimated)}
        >
          ≈ {pick("预估", "Estimate")}
        </button>
      </div>
      <div className="plan-line pay-preview">
        <span aria-live="polite">
          {rows.length > 0 && (
            <>
              <b>
                {money(
                  rows.reduce((sum, x) => sum + x.amount, 0),
                  loan.currency,
                )}
              </b>{" "}
              {rows[0].day}
              {rows.length > 1 && " → " + rows.at(-1)!.day}
            </>
          )}
        </span>
        <button
          type="button"
          className="chip"
          aria-pressed="true"
          disabled={!rows.length}
          onClick={() =>
            add(
              rows.map((x) => ({
                id: uid(),
                ...x,
                ...(estimated ? { estimated } : {}),
              })),
            )
          }
        >
          <ListPlus size={15} />
          {pick(
            `加入 ${rows.length} 期`,
            `Add ${rows.length} ${rows.length === 1 ? "installment" : "installments"}`,
          )}
        </button>
      </div>
    </div>
  );
}

function Row({
  row,
  currency,
  now,
  open,
  toggle,
  change,
  remove,
}: {
  row: Installment;
  currency: string;
  now: number;
  open: boolean;
  toggle: () => void;
  change: (next: Installment) => void;
  remove: () => void;
}) {
  const state = stateOf(row, localDay(now));
  const rest = outstanding(row);
  function pay(paid?: number) {
    const { paid: _, paidAt = now, ...next } = row;
    change(paid ? { ...next, paid, paidAt } : next);
  }
  return (
    <li data-state={state} className={open ? "opened" : undefined}>
      <button
        type="button"
        className="pay-row"
        aria-expanded={open}
        onClick={toggle}
      >
        <i data-state={state}>
          {state === "paid" && <Check size={10} strokeWidth={4} />}
        </i>
        <span>{row.day}</span>
        {row.paid && rest ? (
          <small>
            {pick("余", "Left")} {money(rest, currency)}
          </small>
        ) : (
          row.paidAt && <small>{dayLabel(localDay(row.paidAt), now)}</small>
        )}
        <b>
          {row.estimated && "≈ "}
          {money(row.amount, currency)}
        </b>
      </button>
      {open && (
        <div className="pay-edit">
          <div className="plan-line">
            <DateField
              label={pick("到期日", "Due date")}
              value={row.day}
              onChange={(day) => day && change({ ...row, day })}
            />
            <Amount
              label={pick("应还", "Amount due")}
              value={row.amount}
              onChange={(amount) =>
                amount !== undefined && change({ ...row, amount })
              }
            />
            <button
              type="button"
              className="chip"
              aria-pressed={!!row.estimated}
              onClick={() => {
                const next = { ...row, estimated: true };
                if (row.estimated) delete (next as Installment).estimated;
                change(next);
              }}
            >
              ≈ {pick("预估", "Estimate")}
            </button>
            <button
              type="button"
              className="icon"
              title={pick("删除此期", "Delete installment")}
              onClick={remove}
            >
              <Trash2 size={15} />
            </button>
          </div>
          <div className="plan-line">
            {pick("已还", "Paid")}
            <Amount
              label={pick("已还金额", "Amount paid")}
              value={row.paid}
              onChange={pay}
            />
            {rest > 0 && (
              <button
                type="button"
                className="chip"
                onClick={() => pay(row.amount)}
              >
                <Check size={14} />
                {pick("全部", "All")}
              </button>
            )}
            {row.paidAt !== undefined && (
              <DateField
                label={pick("还款日", "Paid on")}
                value={localDay(row.paidAt)}
                max={localDay(now)}
                onChange={(day) =>
                  day && change({ ...row, paidAt: at(day, "12:00") })
                }
              />
            )}
          </div>
        </div>
      )}
    </li>
  );
}

export function LoanSheet({
  p,
  loan,
  platform = "",
  close,
}: {
  p: Props;
  loan?: Loan;
  platform?: string;
  close: () => void;
}) {
  const [opened] = useState(loan);
  const [initial] = useState<Loan>(
    () =>
      loan ?? {
        id: uid(),
        created: Date.now(),
        platform,
        title: "",
        currency:
          p.data.loans.filter((x) => !x.deleted).at(-1)?.currency ??
          pick("CNY", "USD"),
        body: "",
        installments: [],
      },
  );
  const [f, set] = useState(initial);
  const [open, toggle] = useState<string>();
  const [making, make] = useState(!loan);
  const [settling, settle] = useState<{ amount?: number }>();
  const [before, keep] = useState<Installment[]>();
  const [stale, warn] = useState(false);
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  const today = localDay(p.now);
  const rows = f.installments;
  const left = rows.reduce((sum, x) => sum + outstanding(x), 0);
  // A long paid stretch folds away so the next installment stays in view.
  // An open row never folds while it is being edited.
  const [past, showPast] = useState(false);
  const due = rows.filter((x) => outstanding(x) || x.id === open);
  const paidRows = rows.filter((x) => !outstanding(x));
  const folds = paidRows.length > 3;
  const change = (patch: Partial<Loan>) => set((old) => ({ ...old, ...patch }));
  function plan(installments: Installment[]) {
    keep(undefined);
    settle(undefined);
    change({ installments });
  }
  // Order only settles once a row closes, so a date edit never moves the row
  // out from under the pointer.
  function flip(id: string) {
    toggle(open === id ? undefined : id);
    set((old) => ({
      ...old,
      installments: old.installments.map(tidy).sort(byDay),
    }));
  }
  // What was paid stays; the open remainder becomes one payment made today.
  function closeOut(amount: number) {
    keep(rows);
    toggle(undefined);
    change({
      installments: [
        ...rows.flatMap((row) => {
          if (!outstanding(row)) return [row];
          if (!row.paid) return [];
          const { estimated: _, ...done } = row;
          return [{ ...done, amount: row.paid }];
        }),
        { id: uid(), day: today, amount, paid: amount, paidAt: p.now },
      ].sort(byDay),
    });
    settle(undefined);
  }
  const named = f.title.trim() || f.platform.trim();
  function save() {
    const next: Loan = {
      ...f,
      title: f.title.trim() || named,
      platform: f.platform.trim() || named,
      installments: rows.map(tidy).sort(byDay),
    };
    if (!opened)
      p.update((d) => {
        d.loans.push(next);
      });
    else {
      const latest = (p.readData?.() ?? p.data).loans.find(
        (x) => x.id === opened.id,
      );
      if (!latest || latest.deleted || !same(latest, opened)) return warn(true);
      p.update((d) => {
        const i = d.loans.findIndex((x) => x.id === opened.id);
        if (i >= 0) d.loans[i] = next;
      });
    }
    close();
  }
  const platforms = [
    ...new Set(p.data.loans.filter((x) => !x.deleted).map((x) => x.platform)),
  ];
  const saving = settling?.amount === undefined ? 0 : left - settling.amount;
  return (
    <Sheet
      title={pick("还款计划", "Repayment plan")}
      close={close}
      dirty={!same(f, initial)}
      valid={!!named}
      save={save}
      error={
        stale
          ? pick(
              "原计划有新改动，请重新打开",
              "This plan changed elsewhere. Reopen to review.",
            )
          : undefined
      }
      remove={
        loan &&
        (() => {
          p.update((d) => {
            const row = d.loans.find((x) => x.id === loan.id);
            if (row) row.deleted = Date.now();
          });
          p.toast(t("移至回收站"));
          close();
        })
      }
    >
      {() => (
        <>
          <textarea
            className="edit-name"
            rows={1}
            data-focus={loan ? undefined : true}
            aria-label={pick("名称", "Name")}
            placeholder={pick("名称", "Name")}
            value={f.title}
            onChange={(e) =>
              change({ title: e.target.value.replace(/\n/g, " ") })
            }
          />
          <div className="plan-line">
            <input
              className="field pay-platform"
              list="pay-platforms"
              aria-label={pick("平台", "Platform")}
              placeholder={pick("平台", "Platform")}
              value={f.platform}
              onChange={(e) => change({ platform: e.target.value })}
            />
            <datalist id="pay-platforms">
              {platforms.map((x) => (
                <option key={x} value={x} />
              ))}
            </datalist>
            <select
              className="field"
              aria-label={pick("币种", "Currency")}
              value={f.currency}
              onChange={(e) => change({ currency: e.target.value })}
            >
              {[...new Set([...currencies, f.currency])].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </div>
          <div
            className="plan-line"
            role="group"
            aria-label={pick("提醒", "Alert")}
          >
            <Bell size={15} />
            {[
              ...new Set([
                0,
                1,
                3,
                7,
                ...(f.alarm ? [f.alarm.daysBefore] : []),
              ]),
            ]
              .sort((a, b) => a - b)
              .map((n) => (
                <button
                  type="button"
                  className="chip"
                  key={n}
                  aria-pressed={f.alarm?.daysBefore === n}
                  onClick={() =>
                    change({
                      alarm:
                        f.alarm?.daysBefore === n
                          ? undefined
                          : { daysBefore: n, time: f.alarm?.time ?? "09:00" },
                    })
                  }
                >
                  {n
                    ? pick(
                        `提前 ${n} 天`,
                        `${n} ${n === 1 ? "day" : "days"} before`,
                      )
                    : pick("当天", "On the day")}
                </button>
              ))}
            {f.alarm && (
              <>
                <Stepper
                  label={pick("提前天数", "Days before")}
                  value={f.alarm.daysBefore}
                  min={0}
                  max={365}
                  onChange={(daysBefore) =>
                    change({ alarm: { ...f.alarm!, daysBefore } })
                  }
                />
                <TimeField
                  label={pick("提醒时间", "Alert time")}
                  value={f.alarm.time}
                  onChange={(time) =>
                    time && change({ alarm: { ...f.alarm!, time } })
                  }
                />
              </>
            )}
          </div>
          <textarea
            className="task-notes pay-notes"
            aria-label={t("备注")}
            placeholder={t("备注")}
            value={f.body}
            onChange={(e) => change({ body: e.target.value })}
          />
          <div className="plan-group">
            <div className="pay-tools">
              <Beads rows={rows} today={today} />
              {before && (
                <button
                  type="button"
                  className="chip"
                  onClick={() => plan(before)}
                >
                  <Undo2 size={14} />
                  {pick("撤销结清", "Undo payoff")}
                </button>
              )}
              {left > 0 && (
                <button
                  type="button"
                  className="chip"
                  aria-expanded={!!settling}
                  onClick={() => {
                    make(false);
                    settle(settling ? undefined : { amount: left });
                  }}
                >
                  <CircleCheckBig size={14} />
                  {pick("提前结清", "Pay off early")}
                </button>
              )}
              <button
                type="button"
                className="chip"
                aria-expanded={making}
                onClick={() => {
                  settle(undefined);
                  make(!making);
                }}
              >
                <ListPlus size={15} />
                {pick("添加", "Add")}
              </button>
            </div>
            {settling && (
              <div className="pay-make plan-line">
                <s>{money(left, f.currency)}</s>
                <Amount
                  focus
                  label={pick("实际结清金额", "Actual payoff amount")}
                  value={settling.amount}
                  onChange={(amount) => settle({ amount })}
                />
                {saving !== 0 && (
                  <small>
                    {saving > 0 ? "−" : "+"}
                    {money(Math.abs(saving), f.currency)}
                  </small>
                )}
                <button
                  type="button"
                  className="chip"
                  aria-pressed="true"
                  disabled={!settling.amount}
                  onClick={() => closeOut(settling.amount!)}
                >
                  <Check size={14} />
                  {pick("结清", "Pay off")}
                </button>
              </div>
            )}
            {making && (
              <Generator
                key={rows.length}
                loan={f}
                today={today}
                add={(added) => {
                  plan([...rows, ...added].sort(byDay));
                  make(false);
                }}
              />
            )}
            <ol className="pay-rows">
              {folds && (
                <li>
                  <button
                    type="button"
                    className="pay-row pay-folded"
                    aria-expanded={past}
                    onClick={() => showPast(!past)}
                  >
                    <ChevronRight size={15} />
                    {pick("已还", "Paid")} {paidRows.length}
                  </button>
                </li>
              )}
              {(folds && !past ? due : rows).map((row) => (
                <Row
                  key={row.id}
                  row={row}
                  currency={f.currency}
                  now={p.now}
                  open={open === row.id}
                  toggle={() => flip(row.id)}
                  change={(next) =>
                    plan(rows.map((x) => (x.id === row.id ? next : x)))
                  }
                  remove={() => plan(rows.filter((x) => x.id !== row.id))}
                />
              ))}
            </ol>
          </div>
        </>
      )}
    </Sheet>
  );
}
