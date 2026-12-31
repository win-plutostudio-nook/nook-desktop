import { allowed } from "../access";
import { visible as visibleNote } from "../checklist";
import {
  board,
  localDay,
  time,
  uid,
  type Data,
  type Board,
  type Module,
  type ScheduleEntry,
  type Loan,
  type Task,
  type Installment,
} from "../model";
import { read, insertReference } from "../drawing/scene";
import { complete, currentSlot, editEntry, nextDates, shift } from "../planner";
import { local, type PlanningAction } from "./operationSchemas";
import type { Row } from "./operations";

export function can(d: Data, module: Module) {
  return allowed(d.settings.ai, module, "chat");
}
export function requireAccess(d: Data, module: Module) {
  if (!can(d, module)) throw Error("Module unavailable: " + module);
}
export function visible(d: Data) {
  return {
    ...d,
    tasks: d.tasks.filter((t) => can(d, t.area)),
    notes: can(d, "notes") ? d.notes.map(visibleNote) : [],
    daily: can(d, "daily") ? d.daily : [],
    boards: can(d, "boards") ? d.boards : [],
    schedule: can(d, "calendar") ? d.schedule : [],
    loans: can(d, "repayments") ? d.loans : [],
  };
}
export function boardText(b: Board, d: Data) {
  const text: string[] = [],
    references: { kind: string; id: string; title: string }[] = [];
  for (const item of read(b.scene).items) {
    if (!item.value || item.kind === "image") continue;
    if (item.kind === "schedule") {
      const target = d.schedule.find((x) => x.id === item.value && !x.deleted);
      if (target)
        references.push({
          kind: item.kind,
          id: target.id,
          title: currentSlot(target).title,
        });
    } else if (item.kind === "task" || item.kind === "note") {
      const target = (item.kind === "task" ? d.tasks : d.notes).find(
        (x) => x.id === item.value && !x.deleted,
      );
      if (target)
        references.push({
          kind: item.kind,
          id: target.id,
          title: target.title || target.body.slice(0, 80),
        });
    } else text.push(item.value);
  }
  return {
    kind: "whiteboard",
    id: b.id,
    name: b.name,
    updated: b.updated,
    text,
    references,
  };
}

function importTask(d: Data, id: string) {
  const t = d.tasks.find((x) => x.id === id && !x.deleted);
  if (!t) throw Error("Source task unavailable");
  requireAccess(d, t.area);
  return t;
}
function appointment(
  a: Extract<PlanningAction, { kind: "schedule" }>,
  before?: ScheduleEntry,
  source?: Task,
) {
  const base =
    before &&
    (a.onlyThis
      ? currentSlot(before)
      : currentSlot({ ...before, once: undefined }));
  const kind = a.type ?? before?.kind;
  const title = a.title ?? base?.title ?? source?.title;
  const day =
    a.day ?? base?.day ?? (source?.due ? localDay(source.due) : undefined);
  if (!kind || !day || !title)
    throw Error("Missing schedule type, title or day");
  if (before && kind !== before.kind) throw Error("Cannot change entry type");
  if (
    a.onlyThis &&
    (!before?.repeat ||
      kind !== "reminder" ||
      a.repeat !== undefined ||
      a.link ||
      a.unlink)
  )
    throw Error("Only current repeating reminder details can be overridden");
  const clock =
    a.time === undefined
      ? (base?.time ??
        (source?.due && !source.dateOnly ? time(source.due) : undefined))
      : (a.time ?? undefined);
  const endDay =
    a.endDay === undefined ? base?.endDay : (a.endDay ?? undefined);
  const endTime =
    a.endTime === undefined
      ? a.time === null
        ? undefined
        : base?.endTime
      : (a.endTime ?? undefined);
  const repeat =
    a.repeat === undefined ? before?.repeat : (a.repeat ?? undefined);
  const start = local(day + (clock ? "T" + clock : ""));
  const end = local((endDay ?? day) + (endTime ? "T" + endTime : ""), true);
  if (
    end < start ||
    (endTime && (!clock || end === start)) ||
    (kind === "reminder" && (endDay || endTime)) ||
    (clock && endDay && !endTime)
  )
    throw Error("Invalid schedule interval");
  if (repeat?.until && local(repeat.until, true) < start)
    throw Error("Repeat ends before current slot");
  const offsets = source
    ? [
        ...source.reminders,
        ...(source.alarmTimes ?? []).map((x) => {
          const minutes = (s: string) => +s.slice(0, 2) * 60 + +s.slice(3);
          return (
            x.daysBefore * 1440 + minutes(clock ?? "09:00") - minutes(x.time)
          );
        }),
      ]
    : [];
  const minutesBefore = [
    ...new Set(
      a.minutesBefore ??
        base?.minutesBefore ??
        (offsets.length ? offsets : kind === "reminder" ? [0] : []),
    ),
  ];
  if (minutesBefore.some((x) => x < 0 || x > 525600))
    throw Error("Specify replacement minutesBefore for these task alarms");
  return {
    kind,
    title,
    day,
    time: clock,
    endDay,
    endTime,
    body: a.body ?? base?.body ?? source?.body ?? "",
    minutesBefore,
    repeat,
  };
}
export function reminderSeed(d: Data, id: string) {
  requireAccess(d, "calendar");
  const source = d.schedule.find(
    (x) => x.id === id && !x.deleted && !x.completed && x.kind === "reminder",
  );
  if (!source) throw Error("Reminder unavailable");
  const slot = currentSlot(source);
  const due = local(slot.day + (slot.time ? "T" + slot.time : ""), true);
  const alarmTimes = slot.time
    ? undefined
    : slot.minutesBefore.map((n) => {
        const offset = 540 - n,
          minutes = ((offset % 1440) + 1440) % 1440;
        return {
          daysBefore: -Math.floor(offset / 1440),
          time: [Math.floor(minutes / 60), minutes % 60]
            .map((v) => String(v).padStart(2, "0"))
            .join(":"),
        };
      });
  return {
    source,
    fields: {
      title: slot.title,
      body: slot.body,
      due,
      dateOnly: !slot.time,
      reminders: slot.time ? slot.minutesBefore : [],
      alarmTimes,
      noteIds: source.noteIds,
    },
  };
}
type LoanEdit = Extract<PlanningAction, { kind: "loan" }>;
function payment(
  x: Installment,
  paid: number,
  paidAt: string | undefined,
  now: number,
) {
  if (paid > x.amount || (!paid && paidAt))
    throw Error("Invalid actual payment");
  x.paid = paid || undefined;
  x.paidAt = paid ? (paidAt ? local(paidAt) : now) : undefined;
  if (paid === x.amount) delete x.estimated;
  if (x.paidAt && x.paidAt > now) throw Error("Payment date is in the future");
}
function editLoan(
  d: Data,
  a: LoanEdit,
  before: Loan | undefined,
  now: number,
  sources: Task[],
): Loan {
  const title = a.title ?? before?.title,
    platform = a.platform ?? before?.platform,
    currency = a.currency ?? before?.currency;
  if (!title || !platform || !currency)
    throw Error("Missing loan title, platform or currency");
  if (before && currency !== before.currency)
    throw Error("Cannot relabel existing amounts in another currency");
  if ((a.settle && a.installments) || (!a.settle && a.paidAt))
    throw Error("Settle the whole loan separately");
  const rows = new Map(before?.installments.map((x) => [x.id, { ...x }]));
  const touched = new Set<string>();
  for (const patch of a.installments ?? []) {
    const {
      id,
      remove,
      count,
      fromTask,
      day,
      amount,
      estimated,
      paid,
      paidAt,
      settle,
    } = patch;
    if (id && (!rows.has(id) || touched.has(id) || fromTask || count))
      throw Error("Unknown or repeated installment");
    if (id) touched.add(id);
    if (remove) {
      if (!id || Object.keys(patch).length !== 2)
        throw Error("Remove installment by id only");
      rows.delete(id);
      continue;
    }
    const source = fromTask ? importTask(d, fromTask) : undefined;
    if (source) {
      if (count || !day || source.stage === "reject")
        throw Error(
          "Verify a single source task and actual repayment date per installment",
        );
      sources.push(source);
    }
    const prev = id ? rows.get(id) : undefined;
    const anchor = day ?? prev?.day,
      value = amount ?? prev?.amount;
    if (source?.done && (!paidAt || (!paid && !settle)))
      throw Error(
        "Verify actual payment and paidAt for completed source tasks",
      );
    if (!anchor || !value || rows.size + (id ? 0 : (count ?? 1)) > 600)
      throw Error("Need due date and positive cents, up to 600 installments");
    local(anchor);
    if (settle && paid !== undefined) throw Error("Specify paid or settle");
    for (let i = 0; i < (count ?? 1); i++) {
      const date = shift(anchor, { unit: "month", interval: 1 }, i);
      if (date.length !== 10) throw Error("Invalid generated date");
      local(date);
      const x: Installment = {
        ...prev,
        id: id ?? uid(),
        day: date,
        amount: value,
        estimated: estimated ?? prev?.estimated,
      };
      if (settle || paid !== undefined || paidAt) {
        payment(x, settle ? value : (paid ?? x.paid ?? 0), paidAt, now);
      }
      if ((x.paid ?? 0) > value) throw Error("Amount below recorded payments");
      if (x.paid === value) delete x.estimated;
      rows.set(x.id, x);
    }
  }
  if (!rows.size) throw Error("A plan needs at least one installment");
  const installments = [...rows.values()].sort((x, y) =>
    x.day.localeCompare(y.day),
  );
  if (a.settle)
    for (const x of installments)
      if (x.paid !== x.amount) payment(x, x.amount, a.paidAt, now);
  return {
    id: before?.id ?? uid(),
    created: before?.created ?? now,
    title,
    currency,
    platform,
    body: a.body ?? before?.body ?? "",
    alarm: a.alarm === undefined ? before?.alarm : (a.alarm ?? undefined),
    installments,
  };
}
export function planningRow(
  d: Data,
  a: PlanningAction,
  callId: string,
  now: number,
  resolve: (id: string) => string,
  userText?: string,
): Row {
  const { action, kind, id, ...fields } = a;
  const meta = { action, kind, callId, id: uid() };
  requireAccess(
    d,
    kind === "schedule"
      ? "calendar"
      : kind === "loan"
        ? "repayments"
        : "boards",
  );
  if (
    (action === "create") === !!id ||
    (action === "delete" && Object.keys(fields).length) ||
    (action === "update" && !Object.keys(fields).length)
  )
    throw Error("Invalid planning action or id");
  function find<T extends Board | ScheduleEntry | Loan>(all: T[]) {
    const before = all.find((x) => x.id === id && !x.deleted);
    if (id && !before) throw Error("Record unavailable");
    return before;
  }
  if (a.kind === "board") {
    const before = find(d.boards);
    if (action === "delete" && before)
      return { ...meta, before, after: { ...before, deleted: now } };
    const name = a.name ?? before?.name;
    if (!name) throw Error("Missing whiteboard name");
    const after = { ...(before ?? board(name)), name, updated: now };
    const references: (Task | ScheduleEntry)[] = [];
    for (const r of a.references ?? []) {
      let target: Task | ScheduleEntry | undefined;
      if (r.kind === "task") target = importTask(d, r.id);
      if (r.kind === "schedule") {
        requireAccess(d, "calendar");
        target = d.schedule.find((x) => !x.deleted && x.id === r.id);
        if (!target) throw Error("Schedule unavailable");
      }
      if (target) references.push(target);
      const value = target?.id ?? resolve(r.id);
      const scene = read(after.scene);
      const items = scene.items.filter(
        (x) => x.kind !== r.kind || x.value !== value,
      );
      if ((items.length !== scene.items.length) !== !!r.remove)
        throw Error("Duplicate or missing reference");
      after.scene = r.remove
        ? { ...scene, items }
        : insertReference(scene, r.kind, value);
    }
    return {
      ...meta,
      before,
      after,
      references,
      referenceChanges: a.references,
    };
  }
  if (a.kind === "loan") {
    const before = find(d.loans);
    if (action === "delete" && before)
      return { ...meta, before, after: { ...before, deleted: now } };
    const sources: Task[] = [];
    const after = editLoan(d, a, before, now, sources);
    return { ...meta, before, after, sources };
  }
  const before = find(d.schedule);
  if (action === "delete" && before)
    return { ...meta, before, after: { ...before, deleted: now } };
  if (before?.completed) throw Error("Reminder already complete");
  if (a.complete) {
    if (
      !before ||
      before.kind !== "reminder" ||
      Object.keys(fields).some((k) => !["complete", "nextDay"].includes(k))
    )
      throw Error("Complete one current reminder by id");
    const choices = nextDates(before, now);
    const keep = choices.keep ?? "end";
    const reset = choices.reset ?? "end";
    if (
      choices.ask &&
      (!a.nextDay ||
        ![keep, reset].includes(a.nextDay) ||
        !(a.nextDay === "end"
          ? /\bend\b|结束/i.test(userText ?? "")
          : userText?.includes(a.nextDay)))
    )
      throw Error(
        "Ask user to reply with an explicit next date (or end / 结束 if offered): " +
          JSON.stringify({ keep, reset }),
      );
    if (!choices.ask && a.nextDay) throw Error("No date choice needed");
    const after = { ...before, history: [...(before.history ?? [])] };
    complete(after, now, a.nextDay === reset);
    return { ...meta, before, after, reviewedDay: localDay(now) };
  }
  if (a.nextDay || (before && a.fromTask))
    throw Error("Invalid schedule conversion");
  const source = a.fromTask ? importTask(d, a.fromTask) : undefined;
  if (source && (source.done || source.archived || source.stage === "reject"))
    throw Error("Choose an open task");
  const patch = appointment(a, before, source);
  const after: ScheduleEntry = before
    ? { ...before }
    : { ...patch, created: now, id: uid(), noteIds: source?.noteIds };
  // Linking a note must not discard an outstanding one-time edit.
  if (
    before &&
    Object.keys(fields).some(
      (k) => !["link", "unlink", "type", "onlyThis"].includes(k),
    )
  )
    editEntry(after, patch, !!a.onlyThis);
  if (a.link || a.unlink) {
    const remove = new Set(a.unlink?.map(resolve)),
      add = a.link?.map(resolve) ?? [];
    if (add.some((x) => remove.has(x))) throw Error("Conflicting links");
    after.noteIds = [
      ...new Set([
        ...(after.noteIds ?? []).filter((x) => !remove.has(x)),
        ...add,
      ]),
    ];
  }
  return { ...meta, before, after, sources: source ? [source] : undefined };
}

// Recheck destinations when approval arrives. A source edited by another window
// or a matching destination added during review must never cause a second alarm.
export function checkMigration(d: Data, row: Row, others: Row[]) {
  if (!row.sources?.length) return;
  const target = row.after;
  const other = others
    .filter((r) => r !== row && r.action !== "delete")
    .map((r) => r.after);
  const key = (x: string) => x.trim().toLowerCase();
  if ("installments" in target) {
    const matches = [
      ...d.loans,
      ...other.filter((x): x is Loan => "installments" in x),
    ].filter(
      (x) =>
        !x.deleted &&
        key(x.title) === key(target.title) &&
        key(x.platform) === key(target.platform) &&
        x.currency === target.currency,
    );
    if (matches.some((x) => x.id !== target.id))
      throw Error(
        "Possible duplicate repayment plan. Verify existing loan and append there.",
      );
    const existing = new Set(
      row.before && "installments" in row.before
        ? row.before.installments.map((x) => x.id)
        : [],
    );
    const seen = new Set<string>();
    for (const x of [...target.installments].sort(
      (a, b) => Number(existing.has(b.id)) - Number(existing.has(a.id)),
    )) {
      const signature = x.day + "/" + x.amount;
      if (!existing.has(x.id) && seen.has(signature))
        throw Error(
          "Possible duplicate installment. Verify due dates and amounts.",
        );
      seen.add(signature);
    }
  } else if ("kind" in target) {
    const slot = currentSlot(target);
    if (
      [
        ...d.schedule,
        ...other.filter((x): x is ScheduleEntry => "kind" in x),
      ].some(
        (x) =>
          !x.deleted &&
          !x.completed &&
          currentSlot(x).day === slot.day &&
          key(currentSlot(x).title) === key(slot.title),
      )
    )
      throw Error("Possible duplicate calendar entry");
  } else if ("stage" in target) {
    if (
      [...d.tasks, ...other.filter((x): x is Task => "stage" in x)].some(
        (x) =>
          can(d, x.area) &&
          !x.deleted &&
          !x.done &&
          !x.archived &&
          key(x.title) === key(target.title) &&
          x.due === target.due,
      )
    )
      throw Error("Possible duplicate task");
  }
}
