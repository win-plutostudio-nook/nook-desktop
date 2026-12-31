import { Check, ChevronRight, Plus, WalletCards } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { setQuickRefs } from "./access";
import { money, outstanding, totals } from "./finance";
import { pick } from "./i18n";
import { localDay, type Installment, type Loan, type Props } from "./model";
import { Amount, Beads, byDay, LoanSheet, stateOf } from "./LoanSheet";
import { drag } from "./storage";
import {
  addDays,
  dayLabel,
  monthEnd,
  monthShift,
  monthStart,
  weekday,
  weekStart,
} from "./when";
import "./repayments.css";

type Due = { loan: Loan; row: Installment };
type Period = "late" | "week" | "nextWeek" | "month" | "nextMonth" | "all";
const nearEnd = 3;

function spans(today: string): Record<Period, [string?, string?]> {
  const week = weekStart(today);
  const next = monthShift(monthStart(today), 1);
  return {
    late: [undefined, addDays(today, -1)],
    week: [week, addDays(week, 6)],
    nextWeek: [addDays(week, 7), addDays(week, 13)],
    month: [monthStart(today), monthEnd(today)],
    nextMonth: [next, monthEnd(next)],
    all: [undefined, undefined],
  };
}
const periodName = (k: Period) =>
  ({
    late: pick("已逾期", "Overdue"),
    week: pick("本周", "This week"),
    nextWeek: pick("下周", "Next week"),
    month: pick("本月", "This month"),
    nextMonth: pick("下月", "Next month"),
    all: pick("待还", "Outstanding"),
  })[k];

// Partial payments leave the rest due. An estimate can also be closed at the
// amount actually charged.
function Pay({ due, p, close }: { due: Due; p: Props; close: () => void }) {
  const { loan, row } = due;
  const rest = outstanding(row);
  const [amount, setAmount] = useState<number | undefined>(rest);
  const short = amount !== undefined && amount < rest;
  function pay(final: boolean) {
    if (!amount) return;
    p.update((d) => {
      const target = d.loans
        .find((x) => x.id === loan.id && !x.deleted)
        ?.installments.find((x) => x.id === row.id);
      if (!target || outstanding(target) !== rest) return;
      target.paid = (target.paid ?? 0) + amount;
      target.paidAt = Date.now();
      // More than was due is simply the real amount.
      if ((final && target.estimated) || target.paid > target.amount)
        target.amount = target.paid;
      if (!outstanding(target)) delete target.estimated;
    });
    close();
  }
  return (
    <form
      className="pay-now"
      onSubmit={(e) => {
        e.preventDefault();
        pay(!!row.estimated);
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        close();
      }}
    >
      <Amount
        focus
        label={pick("还款金额", "Payment amount")}
        value={amount}
        onChange={setAmount}
      />
      <button className="chip" aria-pressed="true" disabled={!amount}>
        <Check size={14} />
        {short && !row.estimated
          ? pick("部分还款", "Pay part")
          : pick("已还", "Paid")}
      </button>
      {short && row.estimated && (
        <button
          type="button"
          className="chip"
          disabled={!amount}
          onClick={() => pay(false)}
        >
          {pick("部分还款", "Pay part")}
        </button>
      )}
      {short && !!amount && (
        <small>
          {pick("余", "Left")} {money(rest - amount, loan.currency)}
        </small>
      )}
    </form>
  );
}

export default function Repayments(p: Props) {
  const today = localDay(p.now);
  const [filter, pickFilter] = useState<{ period: Period; currency: string }>();
  const [opened, open] = useState<{ id?: string; platform?: string }>();
  const [paying, pay] = useState<string>();
  const [showDone, toggleDone] = useState(false);
  const loans = useMemo(
    () => p.data.loans.filter((x) => !x.deleted),
    [p.data.loans],
  );
  const ranges = useMemo(() => spans(today), [today]);
  const ledger = useMemo(() => {
    const sums = Object.fromEntries(
      Object.entries(ranges).map(([k, [from, to]]) => [
        k,
        new Map(totals(loans, from, to).map((x) => [x.currency, x])),
      ]),
    ) as Record<Period, Map<string, ReturnType<typeof totals>[number]>>;
    return [...sums.all.values()].map((all) => ({
      currency: all.currency,
      all,
      cells: (Object.keys(ranges) as Period[]).map(
        (k) => [k, sums[k].get(all.currency)] as const,
      ),
    }));
  }, [loans, ranges]);
  // A currency that was just cleared or removed must not leave an empty filter.
  const chosen = ledger.some((x) => x.currency === filter?.currency)
    ? filter
    : undefined;
  const dues = useMemo(
    () =>
      loans
        .flatMap((loan) =>
          loan.installments
            .filter((row) => outstanding(row))
            .map((row): Due => ({ loan, row })),
        )
        .sort((a, b) => byDay(a.row, b.row)),
    [loans],
  );
  const listed = useMemo(() => {
    if (!chosen) {
      const soon = dues.filter((x) => x.row.day <= ranges.nextMonth[1]!);
      return soon.length ? soon : dues.slice(0, 6);
    }
    const [from, to] = ranges[chosen.period];
    return dues.filter(
      ({ loan, row }) =>
        loan.currency === chosen.currency &&
        (!from || row.day >= from) &&
        (!to || row.day <= to),
    );
  }, [dues, chosen, ranges]);
  const groups: { name: string; late: boolean; rows: Due[] }[] = [];
  for (const due of listed) {
    const { day } = due.row;
    const name =
      day < today
        ? periodName("late")
        : day <= ranges.week[1]!
          ? periodName("week")
          : day <= ranges.nextWeek[1]!
            ? periodName("nextWeek")
            : day <= ranges.month[1]!
              ? periodName("month")
              : day <= ranges.nextMonth[1]!
                ? periodName("nextMonth")
                : day.slice(0, 7);
    if (groups.at(-1)?.name !== name)
      groups.push({ name, late: day < today, rows: [] });
    groups.at(-1)!.rows.push(due);
  }
  const plans = loans.map((loan) => {
    const rest = loan.installments.filter((x) => outstanding(x)).sort(byDay);
    return {
      loan,
      rest,
      left: rest.reduce((sum, x) => sum + outstanding(x), 0),
      settled: !rest.length && loan.installments.length > 0,
    };
  });
  type Plan = (typeof plans)[number];
  const platforms = new Map<string, Plan[]>();
  for (const plan of plans
    .filter((x) => !x.settled)
    .sort((a, b) =>
      (a.rest[0]?.day ?? "9").localeCompare(b.rest[0]?.day ?? "9"),
    )) {
    const list = platforms.get(plan.loan.platform) ?? [];
    list.push(plan);
    platforms.set(plan.loan.platform, list);
  }
  const settled = plans.filter((x) => x.settled);

  useEffect(() => {
    if (p.focusId && loans.some((x) => x.id === p.focusId))
      open({ id: p.focusId });
  }, [p.focusId]);
  const loan = opened?.id ? loans.find((x) => x.id === opened.id) : undefined;
  const loanId = loan?.id;
  useEffect(
    () => (loanId ? setQuickRefs([{ kind: "loan", id: loanId }]) : undefined),
    [loanId],
  );
  const add = pick("新建还款计划", "New repayment plan");
  const card = ({ loan, rest, left, settled }: Plan) => {
    const next = rest[0];
    const near = rest.length > 0 && rest.length <= nearEnd;
    return (
      <button
        key={loan.id}
        className={"pay-plan" + (near ? " near" : "")}
        onClick={() => open({ id: loan.id })}
      >
        <span className="pay-name">{loan.title}</span>
        <b>
          {settled
            ? money(
                loan.installments.reduce((sum, x) => sum + (x.paid ?? 0), 0),
                loan.currency,
              )
            : money(left, loan.currency)}
        </b>
        <Beads rows={loan.installments} today={today} />
        <small className={next && next.day < today ? "danger" : undefined}>
          {next
            ? dayLabel(next.day, p.now)
            : settled
              ? pick("已结清", "Paid off")
              : ""}
        </small>
        {rest.length > 0 && (
          <em>
            {near && rest.length === 1
              ? pick("最后一期", "Last one")
              : pick(`余 ${rest.length} 期`, `${rest.length} left`)}
          </em>
        )}
      </button>
    );
  };
  return (
    <div className="pay-page">
      <div className="page-head" {...drag}>
        <h1 {...drag}>{pick("还款", "Repayments")}</h1>
        <button
          className="primary pay-add"
          title={add}
          aria-label={add}
          onClick={() => open({})}
        >
          <Plus size={19} />
        </button>
      </div>
      {!loans.length ? (
        <button className="panel pay-empty" onClick={() => open({})}>
          <WalletCards size={34} strokeWidth={1.3} />
          {add}
        </button>
      ) : (
        <>
          {ledger.length > 0 && (
            <section
              className="panel pay-ledger"
              aria-label={pick("汇总", "Summary")}
            >
              {ledger.map(({ currency, all, cells }) => (
                <div
                  key={currency}
                  role="group"
                  aria-label={currency}
                  className="pay-money"
                >
                  <div className="pay-currency">
                    <b>{currency}</b>
                    <span
                      className="pay-meter"
                      role="img"
                      aria-label={pick(
                        `已还 ${money(all.paid, currency)}，共 ${money(all.total, currency)}`,
                        `${money(all.paid, currency)} paid of ${money(all.total, currency)}`,
                      )}
                      title={
                        money(all.paid, currency) +
                        " / " +
                        money(all.total, currency)
                      }
                    >
                      <i
                        data-state="paid"
                        style={{ flexGrow: Math.min(all.paid, all.total) }}
                      />
                      <i
                        data-state="open"
                        style={{ flexGrow: all.remaining - all.estimated }}
                      />
                      <i
                        data-state="guess"
                        style={{ flexGrow: all.estimated }}
                      />
                    </span>
                  </div>
                  {cells.map(([k, sum]) => {
                    const on =
                      chosen?.period === k && chosen.currency === currency;
                    const firm = sum ? sum.remaining - sum.estimated : 0;
                    return (
                      <button
                        key={k}
                        className={
                          "pay-cell" +
                          (sum?.remaining ? "" : " none") +
                          (k === "late" && sum?.remaining ? " danger" : "")
                        }
                        aria-pressed={on}
                        onClick={() =>
                          pickFilter(on ? undefined : { period: k, currency })
                        }
                      >
                        <small>{periodName(k)}</small>
                        {sum?.remaining ? (
                          <>
                            <b>
                              {firm ? "" : "≈ "}
                              {money(firm || sum.estimated, currency)}
                            </b>
                            {firm > 0 && sum.estimated > 0 && (
                              <span
                                title={pick("其中预估", "Estimated on top")}
                              >
                                + ≈ {money(sum.estimated, currency)}
                              </span>
                            )}
                          </>
                        ) : sum?.paid ? (
                          <b aria-label={pick("已还清", "All paid")}>
                            <Check size={17} />
                          </b>
                        ) : (
                          <b aria-label={pick("无", "None")}>–</b>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))}
            </section>
          )}
          <div className="pay-body">
            <section
              className="panel pay-due"
              aria-label={pick("待还", "Outstanding")}
            >
              {groups.map((group) => (
                <div key={group.name}>
                  <h2 className={group.late ? "danger" : undefined}>
                    {group.name}
                  </h2>
                  <ul>
                    {group.rows.map((due) => {
                      const { loan, row } = due;
                      const state = stateOf(row, today);
                      return (
                        <li key={row.id}>
                          <div className="pay-line">
                            <button
                              className="pay-tick"
                              aria-label={
                                pick("还款 ", "Pay ") +
                                loan.title +
                                " " +
                                dayLabel(row.day, p.now)
                              }
                              aria-expanded={paying === row.id}
                              onClick={() =>
                                pay(paying === row.id ? undefined : row.id)
                              }
                            >
                              <i data-state={row.estimated ? "guess" : state} />
                            </button>
                            <button
                              className="pay-open"
                              onClick={() => open({ id: loan.id })}
                            >
                              <span>{loan.title}</span>
                              <small>
                                {dayLabel(row.day, p.now)} {weekday(row.day)}
                              </small>
                            </button>
                            <span className="pay-sum">
                              <b>
                                {row.estimated && "≈ "}
                                {money(outstanding(row), loan.currency)}
                              </b>
                              {!!row.paid && (
                                <small>
                                  {pick("已还", "Paid")}{" "}
                                  {money(row.paid, loan.currency)}
                                </small>
                              )}
                            </span>
                          </div>
                          {paying === row.id && (
                            <Pay p={p} due={due} close={() => pay(undefined)} />
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
              {!groups.length && (
                <div className="pay-clear">
                  <Check size={26} strokeWidth={1.6} />
                </div>
              )}
            </section>
            <section
              className="panel pay-plans"
              aria-label={pick("计划", "Plans")}
            >
              {[...platforms].map(([name, list]) => (
                <div key={name}>
                  <h2>
                    <span>{name}</span>
                    <button
                      className="icon"
                      title={pick("在此平台新建", "New plan here")}
                      onClick={() => open({ platform: name })}
                    >
                      <Plus size={15} />
                    </button>
                  </h2>
                  {list.map(card)}
                </div>
              ))}
              {settled.length > 0 && (
                <div className="pay-settled">
                  <button
                    className="group-toggle"
                    aria-expanded={showDone}
                    onClick={() => toggleDone(!showDone)}
                  >
                    <ChevronRight size={15} />
                    {pick("已结清", "Paid off")} {settled.length}
                  </button>
                  {showDone && settled.map(card)}
                </div>
              )}
            </section>
          </div>
        </>
      )}
      {opened && (!opened.id || loan) && (
        <LoanSheet
          key={opened.id ?? "new"}
          p={p}
          loan={loan}
          platform={opened.platform}
          close={() => {
            open(undefined);
            if (p.focusId) p.go("repayments");
          }}
        />
      )}
    </div>
  );
}
