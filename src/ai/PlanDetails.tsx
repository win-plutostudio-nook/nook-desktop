import { CalendarX2, Paperclip, Trash2 } from "lucide-react";
import { read, type RefKind } from "../drawing/scene";
import { money, totals } from "../finance";
import { pick, t } from "../i18n";
import {
  alarmLabel,
  localDay,
  stages,
  time,
  type Appointment,
  type Board,
  type Installment,
  type Loan,
  type ScheduleEntry,
} from "../model";
import { at, currentSlot } from "../planner";
import { repeatLabel, weekday } from "../when";
import { Glyph } from "./Answer";
import type { Plan } from "./operations";
import "./plan-details.css";

type Row = Plan["rows"][number];
type Item = Row["after"];
type Source = NonNullable<Row["sources"]>[number];
type Fact = { name: string; was: string; now: string };
type Change = { key: string; was?: string; now?: string; kind?: RefKind };

const isLoan = (x?: Item): x is Loan => !!x && "installments" in x;
const isBoard = (x?: Item): x is Board => !!x && "scene" in x;
const isEntry = (x?: Item): x is ScheduleEntry => !!x && "minutesBefore" in x;

function titleOf(x: Item): string {
  if (isBoard(x)) return x.name;
  if (isLoan(x)) return x.platform + " · " + x.title;
  if (isEntry(x)) return currentSlot(x).title;
  return x.title || ("body" in x && x.body.split("\n")[0]) || t("随记");
}
/** The record a row is about, as its checkbox label. */
export const rowTitle = (row: Row): string => titleOf(row.after);

// Dates stay absolute here: a review may be read on a later day.
const date = (day: string) => day + " " + weekday(day);
const moment = (n: number) => date(localDay(n)) + " " + time(n);
function when(a: Appointment) {
  const end = [
    a.endDay && a.endDay !== a.day ? date(a.endDay) : "",
    a.endTime ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    date(a.day) +
    (a.time ? " " + a.time : pick(" 全天", " all day")) +
    (end ? " → " + end : "")
  );
}
const alerts = (a: Appointment) =>
  [...a.minutesBefore]
    .sort((x, y) => y - x)
    .map((n) => moment(at(a.day, a.time) - n * 60000))
    .join("\n");
function repeats(x: ScheduleEntry) {
  if (!x.repeat) return "";
  // The first date decides every later one, so a moved start is a real change.
  return (
    repeatLabel(x.repeat) +
    pick(" · 自 ", " · from ") +
    x.day +
    (x.repeat.until ? pick(" · 至 ", " · until ") + x.repeat.until : "")
  );
}

function named(id: string, row: Row, plan: Plan) {
  const hit =
    row.references?.find((x) => x.id === id) ??
    plan.rows.find((r) => r.after.id === id)?.after ??
    plan.rows.flatMap((r) => r.linkedBefore ?? []).find((x) => x.id === id);
  // Two unnamed records must still be told apart.
  return hit ? titleOf(hit) : "#" + id.slice(0, 8);
}

function facts(x: Item | undefined): Record<string, string> {
  if (!x) return {};
  if (isBoard(x)) return { [pick("名称", "Name")]: x.name };
  if (isLoan(x)) {
    const sum = totals([{ ...x, deleted: undefined }])[0];
    return {
      [pick("平台", "Platform")]: x.platform,
      [pick("标题", "Title")]: x.title,
      [pick("期数", "Installments")]: String(x.installments.length),
      [pick("合计", "Total")]: sum ? money(sum.total, sum.currency) : "",
      [pick("已还", "Paid")]: sum?.paid ? money(sum.paid, sum.currency) : "",
      [pick("待还", "Remaining")]: sum
        ? money(sum.remaining, sum.currency) +
          (sum.estimated
            ? pick("（含估算 ", " (") +
              money(sum.estimated, sum.currency) +
              pick("）", " estimated)")
            : "")
        : "",
      [pick("提醒", "Alert")]: x.alarm ? alarmLabel(x.alarm) : "",
      [pick("备注", "Notes")]: x.body,
    };
  }
  if (!isEntry(x)) return {};
  const slot = currentSlot({ ...x, once: undefined });
  return {
    [pick("类型", "Type")]:
      x.kind === "event" ? pick("日程", "Event") : pick("提醒", "Reminder"),
    [pick("标题", "Title")]: x.title,
    [pick("时间", "When")]: x.completed ? "" : when(slot),
    [pick("重复", "Repeat")]: repeats(x),
    [pick("提醒时间", "Alerts")]: x.completed ? "" : alerts(slot),
    [pick("正文", "Text")]: x.body,
    [pick("仅本次", "This time only")]: x.once
      ? [
          x.once.title,
          when(x.once),
          x.once.minutesBefore.length &&
            pick("提醒 ", "Alerts ") + alerts(x.once).replaceAll("\n", ", "),
          x.once.body,
        ]
          .filter(Boolean)
          .join("\n")
      : "",
    [pick("完成于", "Completed")]: x.completed ? moment(x.completed) : "",
  };
}
function changedFacts(row: Row): Fact[] {
  const was = facts(row.before);
  const now = row.action === "delete" ? {} : facts(row.after);
  return [...new Set([...Object.keys(was), ...Object.keys(now)])]
    .map((name) => ({ name, was: was[name] ?? "", now: now[name] ?? "" }))
    .filter((x) => x.was !== x.now);
}

function installment(x: Installment, currency: string) {
  return [
    date(x.day),
    money(x.amount, currency) +
      (x.estimated ? pick(" 估算", " estimated") : ""),
    x.paid
      ? pick("已还 ", "paid ") +
        money(x.paid, currency) +
        (x.paidAt ? pick(" 于 ", " on ") + moment(x.paidAt) : "")
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
function installments(row: Row): Change[] {
  if (!isLoan(row.after)) return [];
  const { currency } = row.after;
  const texts = (x?: Item) =>
    new Map(
      isLoan(x)
        ? x.installments.map((i) => [i.id, installment(i, currency)])
        : [],
    );
  return compare(
    texts(row.before),
    row.action === "delete" ? new Map() : texts(row.after),
  );
}
// Removals come first: they are what a quick glance must not miss.
function compare(was: Map<string, string>, now: Map<string, string>): Change[] {
  const removed = [...was]
    .filter(([key]) => !now.has(key))
    .map(([key, text]) => ({ key, was: text }));
  const rest = [...now]
    .filter(([key, text]) => was.get(key) !== text)
    .map(([key, text]) => ({ key, was: was.get(key), now: text }));
  return [...removed, ...rest];
}
function links(row: Row, plan: Plan): Change[] {
  const { before, after, action } = row;
  const kinds = new Map<string, RefKind>();
  const collect = (x?: Item) => {
    const out = new Map<string, string>();
    if (isEntry(x))
      for (const id of x.noteIds ?? []) {
        kinds.set(id, "note");
        out.set(id, named(id, row, plan));
      }
    // The drawing itself holds resolved targets, unlike the requested changes.
    if (isBoard(x))
      for (const { kind, value } of read(x.scene).items)
        if (
          value &&
          (kind === "task" || kind === "note" || kind === "schedule")
        ) {
          kinds.set(value, kind);
          out.set(value, named(value, row, plan));
        }
    return out;
  };
  // Deleting a record says nothing about each of its links.
  if (action === "delete") return [];
  return compare(collect(before), collect(after)).map((x) => ({
    ...x,
    kind: kinds.get(x.key),
  }));
}

function Changes({ name, rows }: { name: string; rows: Change[] }) {
  if (!rows.length) return null;
  const count = (f: (x: Change) => boolean) => rows.filter(f).length;
  const tally = [
    [count((x) => x.now === undefined), pick("移除", "removed"), "danger"],
    [count((x) => x.was === undefined), pick("新增", "added"), ""],
    [
      count((x) => x.was !== undefined && x.now !== undefined),
      pick("修改", "changed"),
      "",
    ],
  ] as const;
  return (
    <section className="plan-changes">
      <h4>
        {name}
        {tally.map(
          ([n, label, tone]) =>
            !!n && (
              <small key={label} className={tone}>
                {pick(label + " " + n, n + " " + label)}
              </small>
            ),
        )}
      </h4>
      <ul tabIndex={rows.length > 8 ? 0 : undefined} aria-label={name}>
        {rows.map((x) => (
          <li
            key={x.key}
            data-change={
              x.now === undefined
                ? "removed"
                : x.was === undefined
                  ? "added"
                  : "changed"
            }
          >
            {x.kind && <Glyph kind={x.kind} />}
            <span>
              {x.was !== undefined && <del>{x.was}</del>}
              {x.now !== undefined && <ins>{x.now}</ins>}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function sourceFacts(x: Source) {
  if (isEntry(x))
    return [
      pick("提醒", "Reminder"),
      when(currentSlot(x)),
      x.repeat && repeats(x) + pick("（整个系列）", " (whole series)"),
      x.history?.length &&
        pick(
          x.history.length + " 条完成记录",
          x.history.length + " past completions",
        ),
    ];
  return [
    t(stages[x.stage]),
    x.due && date(localDay(x.due)) + (x.dateOnly ? "" : " " + time(x.due)),
  ];
}
// What the new record does not carry over stays only with the trashed original.
function leftBehind(x: Source, row: Row) {
  if (isEntry(x) || !isLoan(row.after)) return [];
  return [
    x.body.trim() && pick("正文", "Text"),
    x.noteIds?.length &&
      pick(
        x.noteIds.length + " 条随记关联",
        x.noteIds.length +
          (x.noteIds.length === 1 ? " note link" : " note links"),
      ),
  ].filter(Boolean);
}
/** Conflicts and records going to Trash. Keep these outside any collapsed section. */
export function PlanNotices({ row }: { row: Row }) {
  const sources = row.sources ?? [];
  const overlap = row.conflicts ?? [];
  if (!sources.length && !overlap.length) return null;
  return (
    <div className="plan-notices">
      {!!overlap.length && (
        <section>
          <h4>
            <CalendarX2 size={14} aria-hidden />
            {pick(
              "时间冲突 " + overlap.length,
              overlap.length +
                (overlap.length === 1 ? " time conflict" : " time conflicts"),
            )}
          </h4>
          <ul>
            {overlap.map((title, i) => (
              <li key={i}>{title}</li>
            ))}
          </ul>
        </section>
      )}
      {!!sources.length && (
        <section data-trash>
          <h4>
            <Trash2 size={14} aria-hidden />
            {pick(
              "原记录移至回收站 " + sources.length,
              sources.length +
                (sources.length === 1 ? " original" : " originals") +
                " moved to Trash",
            )}
          </h4>
          <ul tabIndex={sources.length > 6 ? 0 : undefined}>
            {sources.map((x) => {
              const files = "files" in x ? x.files : [];
              const left = leftBehind(x, row);
              return (
                <li key={x.id}>
                  <strong>{titleOf(x)}</strong>
                  <small>{sourceFacts(x).filter(Boolean).join(" · ")}</small>
                  {!!files.length && (
                    <small className="danger">
                      <Paperclip size={12} aria-hidden />{" "}
                      {pick(
                        files.length +
                          " 个附件不会转移，仅随原记录留在回收站：",
                        (files.length === 1
                          ? "1 file is"
                          : files.length + " files are") +
                          " not carried over and will remain only in Trash: ",
                      )}
                      {files.map((f) => f.name).join(pick("、", ", "))}
                    </small>
                  )}
                  {!!left.length && (
                    <small className="danger">
                      {pick("不会转移：", "Not carried over: ")}
                      {left.join(pick("、", ", "))}
                    </small>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

function Completion({ row }: { row: Row }) {
  const { before, after } = row;
  if (!isEntry(before) || !isEntry(after)) return null;
  if ((after.history?.length ?? 0) <= (before.history?.length ?? 0))
    return null;
  return (
    <p className="plan-done">
      <b>{pick("完成本次", "Complete")}</b> {when(currentSlot(before))}
      <br />
      <b>{pick("下次", "Next")}</b>{" "}
      {after.completed
        ? pick("无，提醒结束", "None, the reminder ends")
        : when(currentSlot(after))}
    </p>
  );
}
/**
 * Review of one schedule, repayment or board change. Other kinds render only
 * their notices. Pass notices={false} when PlanNotices is placed separately.
 */
export function PlanDetails({
  row,
  plan,
  notices = true,
}: {
  row: Row;
  plan: Plan;
  notices?: boolean;
}) {
  const shapes =
    row.action === "delete" && isBoard(row.after)
      ? read(row.after.scene).items.length
      : 0;
  return (
    <div className="plan-details">
      {notices && <PlanNotices row={row} />}
      <Completion row={row} />
      {changedFacts(row).map((x) => (
        <div className="change-field" key={x.name}>
          <small>{x.name}</small>
          <span>
            {x.was && <del>{x.was}</del>}
            {x.now || (row.action !== "delete" && "—")}
          </span>
        </div>
      ))}
      {!!shapes && (
        <div className="change-field">
          <small>{pick("画布内容", "Canvas")}</small>
          <del>{pick(shapes + " 项", shapes + " items")}</del>
        </div>
      )}
      <Changes
        name={pick("各期明细", "Installment details")}
        rows={installments(row)}
      />
      <Changes name={pick("关联", "Links")} rows={links(row, plan)} />
    </div>
  );
}
