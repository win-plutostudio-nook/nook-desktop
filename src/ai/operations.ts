import {
  localDay,
  dayStart,
  type DailyItem,
  time,
  pending,
  task,
  note,
  uid,
  type Task,
  type Note,
  type Data,
  type Attachment,
} from "../model";
import type { Board, Loan, ScheduleEntry } from "../model";
import { conflicts, currentSlot, occurrences } from "../planner";
import { totals } from "../finance";
import {
  checkMigration,
  planningRow,
  can,
  requireAccess,
  visible,
  boardText,
  reminderSeed,
} from "./planning";
import { moveDaily } from "../dailyList";
import { moved, parse } from "../checklist";
import type { Call } from "./types";
import {
  tools,
  toolKind,
  local,
  search,
  get,
  attachments,
  createNote,
  createTask,
  batch,
  type Action,
  type DailyAction,
  type PlanningAction,
} from "./operationSchemas";
export { tools };

type RecordItem = Task | Note;
type Kind = "task" | "note";
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const iso = (stamp?: number) =>
  stamp === undefined ? undefined : new Date(stamp).toISOString();
function summary(x: RecordItem) {
  const common = { id: x.id, title: x.title, created: iso(x.created) };
  return "stage" in x
    ? {
        ...common,
        kind: "task" as const,
        area: x.area,
        stage: x.stage,
        priority: x.priority,
        due:
          x.due === undefined
            ? undefined
            : localDay(x.due) + (x.dateOnly ? "" : "T" + time(x.due)),
        done: iso(x.done),
        archived: !!x.archived,
        details: x.body.slice(0, 400) || undefined,
      }
    : {
        ...common,
        kind: "note" as const,
        updated: iso(x.updated),
        pinned: x.pinned,
        text: x.body.slice(0, 600),
      };
}
function matches(query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return (x: RecordItem) => {
    if (x.deleted || !words.length) return !x.deleted;
    const text = ((x.title ?? "") + "\n" + x.body).toLowerCase();
    return words.every((w) => text.includes(w));
  };
}
const dueOrder = (a: Task, b: Task) =>
  (a.due ?? Infinity) - (b.due ?? Infinity);
const recent = (a: Note, b: Note) => b.updated - a.updated;
/** Legacy compact lookup, with the original independent task and note limits. */
export function find(
  tasks: Task[],
  notes: Note[],
  query: string,
  kind = "all",
) {
  const hit = matches(query);
  const keyword = query.trim();
  return [
    ...(kind === "note"
      ? []
      : tasks
          .filter((t) => hit(t) && (keyword || pending(t)))
          .sort(keyword ? (a, b) => b.created - a.created : dueOrder)
          .slice(0, 20)),
    ...(kind === "task"
      ? []
      : notes
          .filter(hit)
          .sort(recent)
          .slice(0, keyword ? 20 : 5)),
  ].map(summary);
}
function page<T>(
  rows: T[],
  { offset = 0, limit = 40 }: { offset?: number; limit?: number },
  render: (x: T) => unknown = (x) => x,
) {
  return JSON.stringify({
    items: rows.slice(offset, offset + limit).map(render),
    total: rows.length,
    nextOffset: offset + limit < rows.length ? offset + limit : null,
  });
}
function dailyDays(at: number) {
  return [-1, 0, 1].map((delta) => localDay(dayStart(at, delta)));
}
function currentDaily(item: DailyItem, days?: string[]) {
  return (
    (!days || days.includes(item.day)) &&
    !item.forwarded &&
    !item.converted &&
    !item.deleted
  );
}
function lookup(data: Data, args: unknown) {
  const a = search.parse(args);
  const from = a.from ? local(a.from) : -Infinity,
    to = a.to ? local(a.to, true) : Infinity;
  if (from > to) throw Error("Reversed date range");
  if (a.kind === "board" || a.kind === "schedule" || a.kind === "loan") {
    if (
      a.area ||
      a.priority !== undefined ||
      a.archived !== undefined ||
      a.dateField ||
      a.status ||
      (a.day && (a.from || a.to))
    )
      throw Error("Invalid planning filter");
    const words = a.query?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
    const hit = (...parts: (string | undefined)[]) =>
      words.every((w) => parts.join(" ").toLowerCase().includes(w));
    if (a.day) local(a.day);
    const start = a.day ?? a.from?.slice(0, 10),
      end = a.day ?? a.to?.slice(0, 10);
    if (a.kind === "board") {
      requireAccess(data, "boards");
      if (start || end) throw Error("Whiteboards have no due date");
      return page(
        data.boards
          .filter((b) => !b.deleted)
          .map((b) => boardText(b, data))
          .filter((b) =>
            hit(b.name, ...b.text, ...b.references.map((r) => r.title)),
          ),
        a,
      );
    }
    if (a.kind === "loan") {
      requireAccess(data, "repayments");
      const loans = data.loans
        .filter(
          (x) => !x.deleted && hit(x.platform, x.title, x.body, x.currency),
        )
        .map((x) => ({
          ...x,
          installments: x.installments.filter(
            (r) => (!start || r.day >= start) && (!end || r.day <= end),
          ),
        }))
        .filter((x) => x.installments.length);
      return JSON.stringify({
        ...JSON.parse(page(loans, a)),
        unit: "cents",
        totals: totals(loans),
      });
    }
    requireAccess(data, "calendar");
    const entries = data.schedule.filter(
      (s) => !s.deleted && hit(s.title, s.body, s.once?.title, s.once?.body),
    );
    if (start || end) {
      if (
        !start ||
        !end ||
        Date.parse(end) - Date.parse(start) > 366 * 86400000
      )
        throw Error("Specify both from/to within one year or day");
      const history = data.schedule.flatMap((entry) =>
        entry.deleted
          ? []
          : (entry.history ?? [])
              .filter(
                (slot) =>
                  slot.day >= start &&
                  slot.day <= end &&
                  hit(slot.title, slot.body),
              )
              .map((slot) => ({
                ...slot,
                slot: slot.day,
                projected: false,
                entry,
              })),
      );
      const slots = [...history, ...occurrences(entries, start, end)].sort(
        (x, y) =>
          x.day.localeCompare(y.day) ||
          (x.time ?? "").localeCompare(y.time ?? ""),
      );
      return page(slots, a, ({ entry, ...slot }) => ({
        ...slot,
        id: entry.id,
        type: entry.kind,
        repeat: entry.repeat,
      }));
    }
    return page(entries, a, (x) => ({
      ...currentSlot(x),
      type: x.kind,
      id: x.id,
      repeat: x.repeat,
      completed: x.completed,
    }));
  }
  if (a.kind === "daily") {
    requireAccess(data, "daily");
    const days = dailyDays(Date.now());
    const dated = !!(a.day || a.from || a.to);
    if (a.day) local(a.day);
    if (
      (a.day && (a.day > days[2] || a.from || a.to)) ||
      a.dateField ||
      a.area ||
      a.priority !== undefined ||
      a.archived !== undefined ||
      (a.status && !["all", "open", "done"].includes(a.status))
    )
      throw Error("Invalid daily filter");
    const words = a.query?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
    const items = data.daily.filter(
      (x) =>
        currentDaily(x, dated ? undefined : days) &&
        (!a.day || x.day === a.day) &&
        local(x.day, true) >= from &&
        local(x.day) <= to &&
        (!a.status ||
          a.status === "all" ||
          (a.status === "done") === !!x.done) &&
        words.every((w) => x.title.toLowerCase().includes(w)),
    );
    return page(items, a, (x) => ({
      kind: "daily",
      id: x.id,
      day: x.day,
      title: x.title,
      done: !!x.done,
    }));
  }
  if (a.day) throw Error("day requires kind daily");
  const dates = !!(a.from || a.to || a.dateField);
  const field = a.dateField ?? "due";
  const hit = matches(a.query ?? "");
  const taskOnly =
    a.status !== undefined ||
    a.area !== undefined ||
    a.priority !== undefined ||
    a.archived !== undefined;
  const open = !taskOnly && !dates && !a.query?.trim();
  const inRange = (at?: number) =>
    !dates || (at !== undefined && at >= from && at <= to);
  const tasks =
    a.kind === "note" || field === "updated"
      ? []
      : data.tasks
          .filter(
            (t) =>
              hit(t) &&
              (!a.area || a.area === t.area) &&
              (a.priority === undefined || t.priority === a.priority) &&
              (a.archived === undefined || !!t.archived === a.archived) &&
              (open || a.status === "open"
                ? pending(t)
                : !a.status || a.status === "all" || t.stage === a.status) &&
              inRange(t[field]),
          )
          .sort(
            dates
              ? (x, y) => x[field]! - y[field]!
              : a.query?.trim()
                ? (x, y) => y.created - x.created
                : dueOrder,
          );
  const notes =
    a.kind === "task" ||
    taskOnly ||
    (a.dateField && a.dateField !== "updated" && a.dateField !== "created")
      ? []
      : data.notes
          .filter(
            (n) =>
              hit(n) && inRange(field === "created" ? n.created : n.updated),
          )
          .sort(recent);
  const rows: RecordItem[] = [...tasks, ...notes];
  return page(rows, a, summary);
}
/** Returns a JSON read result or undefined for a recognized mutation. Invalid requests throw. */
export function readTool(
  c: Call,
  data: Data,
  files: Attachment[],
): string | undefined {
  if (["create_task", "create_note", "mutate_nook"].includes(c.name))
    return undefined;
  data = visible(data);
  const args = JSON.parse(c.args || "{}");
  if (c.name === "search_nook") return lookup(data, args);
  if (c.name === "get_nook") {
    const a = get.parse(args);
    if (a.kind === "board") {
      const b = data.boards.find((x) => x.id === a.id && !x.deleted);
      if (!b) throw Error("Whiteboard unavailable");
      return JSON.stringify(boardText(b, data));
    }
    if (a.kind === "loan") {
      const x = data.loans.find((x) => x.id === a.id && !x.deleted);
      if (!x) throw Error("Loan unavailable");
      return JSON.stringify({ ...x, unit: "cents", totals: totals([x]) });
    }
    if (a.kind === "schedule") {
      const s = data.schedule.find((x) => x.id === a.id && !x.deleted);
      if (!s) throw Error("Schedule unavailable");
      return JSON.stringify({
        ...s,
        current: currentSlot(s),
        noteIds: can(data, "notes") ? s.noteIds : undefined,
        linkedNotes: data.notes
          .filter((n) => !n.deleted && s.noteIds?.includes(n.id))
          .map(summary),
      });
    }
    if (a.kind === "daily") {
      const x = data.daily.find((x) => x.id === a.id);
      if (!x || !currentDaily(x)) throw Error("Daily item unavailable");
      return JSON.stringify({ ...x, fromNote: undefined });
    }
    if (a.kind === "task") {
      const t = data.tasks.find((t) => t.id === a.id && !t.deleted);
      if (!t) throw Error("Task unavailable");
      return JSON.stringify({
        ...t,
        noteIds: can(data, "notes") ? t.noteIds : undefined,
        linkedNotes: data.notes
          .filter((n) => !n.deleted && t.noteIds?.includes(n.id))
          .map(summary),
      });
    }
    const n = data.notes.find((n) => n.id === a.id && !n.deleted);
    if (!n) throw Error("Note unavailable");
    return JSON.stringify({
      ...n,
      linkedSchedule: data.schedule
        .filter((s) => !s.deleted && s.noteIds?.includes(n.id))
        .map((s) => ({ id: s.id, ...currentSlot(s) })),
      linkedTasks: data.tasks
        .filter((t) => !t.deleted && t.noteIds?.includes(n.id))
        .map(summary),
    });
  }
  if (c.name === "list_attachments") {
    const a = attachments.parse(args);
    if (a.id && a.kind !== "task" && a.kind !== "note")
      throw Error("Specify task or note for id");
    const items: Array<Attachment & { kind: Kind | "chat"; ownerId?: string }> =
      [];
    function add(
      kind: Kind | "chat",
      attachments: Attachment[],
      ownerId?: string,
    ) {
      for (const { id, name, type, size } of attachments)
        items.push({ kind, ownerId, id, name, type, size });
    }
    if (!a.kind || a.kind === "all" || a.kind === "chat") add("chat", files);
    let found = false;
    for (const kind of ["task", "note"] as const) {
      if (a.kind && a.kind !== "all" && a.kind !== kind) continue;
      for (const x of kind === "task" ? data.tasks : data.notes) {
        if (x.deleted || (a.id && x.id !== a.id)) continue;
        found = true;
        add(kind, x.files, x.id);
      }
    }
    if (a.id && !found) throw Error("Record unavailable");
    return page(items, a);
  }
  throw Error("Unknown tool");
}

type RecordValue = RecordItem | DailyItem | Board | ScheduleEntry | Loan;
export type Row = {
  conflicts?: string[];
  /** Approving this row also moves every source to Trash. Display all titles before confirmation. */
  sources?: (Task | ScheduleEntry)[];
  /** Existing board targets, used for labels and optimistic concurrency checks. */
  references?: (Task | ScheduleEntry)[];
  referenceChanges?: {
    kind: Kind | "schedule";
    id: string;
    remove?: boolean;
  }[];
  id: string;
  callId: string;
  kind: Kind | "daily" | PlanningAction["kind"];
  action: Action["action"];
  before?: RecordValue;
  after: RecordValue;
  reviewedDay?: string;
  historyBefore?: DailyItem[];
  dependsOn?: string[];
  amount?: number;
  currency?: string;
  linkedBefore?: Note[];
};
/** Serializable transaction snapshot. Row IDs (not record IDs) identify selections. */
export type Plan = { rows: Row[] };

function actions(c: Call): (Action | DailyAction | PlanningAction)[] {
  const args = JSON.parse(c.args);
  if (c.name === "mutate_nook") return batch.parse(args).actions;
  if (c.name === "create_note") {
    const { dry_run, ...fields } = createNote.parse(args);
    return [{ action: "create", kind: "note", ...fields }];
  }
  if (c.name === "create_task") {
    const { dry_run, notes, ...fields } = createTask.parse(args);
    if (notes !== undefined && fields.body !== undefined)
      throw Error("Specify body or notes, not both");
    if (notes !== undefined) fields.body = notes;
    return [{ action: "create", kind: "task", ...fields }];
  }
  throw Error("Not a mutation");
}
function validate(a: Action) {
  const { action, kind, id, ref, amount, currency, ...fields } = a;
  if (action === "create" ? id !== undefined : !id || ref)
    throw Error("Existing records require id, only creations accept ref");
  if (
    (amount === undefined) !== (currency === undefined) ||
    (amount !== undefined && Number(amount.toFixed(2)) !== amount)
  )
    throw Error("Provide amount (up to 2 decimals) and currency together");
  const keys = Object.keys(fields);
  if (action === "update" && !keys.length) throw Error("Empty update");
  if ((action === "archive" || action === "delete") && keys.length)
    throw Error("Unexpected fields on archive or delete");
  if (kind === "note") {
    if (
      action === "archive" ||
      keys.some(
        (k) =>
          ![
            "title",
            "body",
            "created",
            "pinned",
            "updated",
            "checklist",
          ].includes(k),
      )
    )
      throw Error("Invalid note operation");
  } else if (a.checklist || a.updated !== undefined || a.pinned !== undefined)
    throw Error("Invalid task fields");
}
function dailyRow(a: DailyAction, callId: string, data: Data, at: number): Row {
  const days = dailyDays(at);
  const [yesterday, today, tomorrow] = days;
  const meta = {
    id: uid(),
    callId,
    kind: a.kind,
    action: a.action,
    reviewedDay: today,
  };
  if (a.day !== undefined && a.day !== today && a.day !== tomorrow)
    throw Error("Daily destination must be today or tomorrow");
  if (a.action === "create") {
    if (!a.day || !a.title || a.id || a.done !== undefined)
      throw Error("Create daily items with day and title only");
    return {
      ...meta,
      after: { id: uid(), created: at, day: a.day, title: a.title },
    };
  }
  const before = data.daily.find((x) => x.id === a.id);
  if (!before || !currentDaily(before, days))
    throw Error("Daily item unavailable");
  const after = { ...before };
  if (
    before.day === yesterday &&
    (a.action !== "update" ||
      a.day !== today ||
      a.title !== undefined ||
      a.done !== undefined)
  )
    throw Error("Only move unfinished yesterday items to today");
  if (a.action === "delete") {
    if (a.day || a.title || a.done !== undefined)
      throw Error("Delete daily items by id only");
    after.deleted = at;
  } else {
    if (a.day && a.day !== before.day) {
      if (before.done) throw Error("Completed daily items cannot move");
      after.day = a.day;
    }
    if (a.title) after.title = a.title;
    if (a.done === true) after.done ??= at;
    if (a.done === false) delete after.done;
    if (same(before, after)) throw Error("No daily changes");
  }
  return {
    ...meta,
    before,
    after,
    historyBefore:
      after.day !== before.day
        ? data.daily.filter((x) => x.sourceId === before.id)
        : undefined,
  };
}

function editNote(a: Action, before: Note, at: number) {
  const n = copy(before);
  if (a.action === "delete") {
    n.deleted = at;
    return n;
  }
  if (a.title !== undefined) n.title = a.title || undefined;
  if ([a.body, ...(a.checklist ?? [])].some((s) => s?.includes("<!--nook:")))
    throw Error("Reserved checklist marker");
  if (a.body !== undefined) {
    // The model only sees open/checked rows. Preserve moved rows and their
    // reverse links even if it replaces the entire visible Markdown body.
    const kept = before.body.includes("<!--nook:")
      ? moved(parse(before.body).rows).map((row) =>
          before.body.slice(row.at, row.end),
        )
      : [];
    n.body = [a.body, ...kept].filter(Boolean).join("\n\n");
  }
  if (a.checklist) {
    if (a.checklist.some((x) => /[\r\n]/.test(x)))
      throw Error("One line per checkbox");
    n.body = [n.body, ...a.checklist.map((x) => "- [ ] " + x)]
      .filter(Boolean)
      .join("\n");
    if (n.body.length > 100000) throw Error("Checklist too long");
  }
  if (!n.body.trim() && !n.title && !n.files.length) throw Error("Empty note");
  if (a.pinned !== undefined) n.pinned = a.pinned;
  if (a.created) n.created = local(a.created);
  n.updated = a.updated ? local(a.updated) : at;
  return n;
}

function editTask(
  a: Action,
  source: Task,
  at: number,
  resolve: (id: string) => string,
): Task {
  const t = { ...source };
  if (a.action === "delete") return { ...t, deleted: at };
  if (a.action === "archive") {
    if (t.stage !== "done") throw Error("Only completed tasks can be archived");
    return { ...t, archived: at };
  }
  if (a.title !== undefined) {
    if (!a.title) throw Error("Missing task title");
    t.title = a.title;
  }
  if (a.body !== undefined) t.body = a.body;
  if (a.area) t.area = a.area;
  if (a.priority !== undefined) t.priority = a.priority;
  if (a.created) t.created = local(a.created);
  const stage =
    a.stage ?? (a.done === null ? "todo" : a.done ? "done" : t.stage);
  if (a.stage || a.done !== undefined) {
    if (a.done !== undefined && !!a.done !== (stage === "done"))
      throw Error("Inconsistent completion");
    t.stage = stage;
    t.done = a.done
      ? local(a.done)
      : stage === "done"
        ? (t.done ?? at)
        : undefined;
    if (t.done === 0) throw Error("Invalid completion");
  }
  if (a.due) {
    t.due = local(a.due, true);
    t.dateOnly = a.due.length === 10;
    if (t.dateOnly) t.reminders = [];
  }
  if (a.due === null || stage === "long") {
    if (stage === "long" && a.due)
      throw Error("Long-term task cannot have due date");
    t.due = undefined;
    t.dateOnly = undefined;
    t.reminders = [];
    t.alarmTimes = undefined;
  }
  if (t.dateOnly && a.reminders?.length)
    throw Error(
      "Minute offsets require a due time. Use alarmTimes with daysBefore and time.",
    );
  if (a.reminders) t.reminders = [...new Set(a.reminders)];
  if (a.alarmTimes)
    t.alarmTimes = [
      ...new Map(
        a.alarmTimes.map((x) => [x.daysBefore + "/" + x.time, x]),
      ).values(),
    ];
  if (a.link?.length || a.unlink?.length) {
    const add = (a.link ?? []).map(resolve);
    const remove = new Set((a.unlink ?? []).map(resolve));
    if (add.some((id) => remove.has(id))) throw Error("Conflicting links");
    t.noteIds = [
      ...new Set([
        ...(t.noteIds ?? []).filter((id) => !remove.has(id)),
        ...add,
      ]),
    ];
  }
  if (!t.due && (t.reminders.length || t.alarmTimes?.length))
    throw Error("Reminders require a due date");
  if (
    (t.stage === "long" && t.due) ||
    (t.stage === "done") !== !!t.done ||
    (t.archived && t.stage !== "done")
  )
    throw Error("Invalid task state");
  return t;
}
// Desktop IPC can reorder object keys. Array order remains significant.
function snapshot(value: unknown) {
  return JSON.stringify(value, (_, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((key) => [key, x[key]]),
        )
      : x,
  );
}
const same = (a: unknown, b: unknown) => snapshot(a) === snapshot(b);

/** Validate the entire proposal on private copies, reserving IDs before resolving cross-call links. */
export function prepare(calls: Call[], data: Data, userText?: string): Plan {
  const at = Date.now();
  if (
    !calls.length ||
    calls.some((c) => !c.id) ||
    new Set(calls.map((c) => c.id)).size !== calls.length
  )
    throw Error("Missing or duplicate calls");
  const pending = calls.flatMap((c) =>
    actions(c).map((a) => ({ a, callId: c.id, id: uid(), target: uid() })),
  );
  const aliases = new Map<string, (typeof pending)[number]>();
  for (const item of pending) {
    const a = item.a;
    if ("ref" in a && a.ref) {
      if (aliases.has(a.ref)) throw Error("Duplicate ref");
      aliases.set(a.ref, item);
    }
  }
  const deleted = new Set(
    pending.filter(({ a }) => a.action === "delete").map(({ a }) => a.id),
  );
  const touched = new Set<string>();
  const rows = pending.map(({ a, callId, id, target }) => {
    const deps = new Set<string>(),
      linked = new Map<string, Note>();
    function resolve(value: string) {
      requireAccess(data, "notes");
      if (value.startsWith("$")) {
        const ref = aliases.get(value.slice(1));
        if (!ref || ref.a.kind !== "note") throw Error("Unknown note ref");
        deps.add(ref.id);
        return ref.target;
      }
      const n = data.notes.find((n) => n.id === value && !n.deleted);
      if (!n || deleted.has(value)) throw Error("Linked note unavailable");
      linked.set(value, n);
      return value;
    }
    let row: Row;
    if (a.kind === "daily") {
      requireAccess(data, "daily");
      row = dailyRow(a, callId, data, at);
    } else if (
      a.kind === "schedule" ||
      a.kind === "loan" ||
      a.kind === "board"
    ) {
      row = planningRow(data, a, callId, at, resolve, userText);
    } else {
      validate(a);
      const meta = {
        id,
        callId,
        kind: a.kind,
        action: a.action,
        amount: a.amount,
        currency: a.currency,
      };
      if (a.kind === "note") {
        requireAccess(data, "notes");
        const before = data.notes.find((n) => n.id === a.id && !n.deleted);
        if (a.id && !before) throw Error("Note unavailable");
        row = {
          ...meta,
          before,
          after: editNote(a, before ?? { ...note(""), id: target }, at),
        };
      } else {
        if (a.fromReminder && a.action !== "create")
          throw Error("Conversion requires a new task");
        const imported = a.fromReminder
          ? reminderSeed(data, a.fromReminder)
          : undefined;
        if (a.action === "create" && (!(a.title || imported) || !a.area))
          throw Error("Task requires title and area");
        const before = data.tasks.find(
          (t) => t.id === a.id && !t.deleted && !t.archived,
        );
        if (a.id && !before) throw Error("Task unavailable");
        if (before) requireAccess(data, before.area);
        if (a.area) requireAccess(data, a.area);
        const seed = before ?? {
          ...task(a.title ?? "", a.area ?? "life"),
          ...imported?.fields,
          id: target,
        };
        row = {
          ...meta,
          before,
          after: editTask(a, seed, at, resolve),
          sources: imported ? [imported.source] : undefined,
        };
      }
    }
    if (deps.size) row.dependsOn = [...deps];
    if (linked.size) row.linkedBefore = [...linked.values()];
    for (const x of [row.after, ...(row.sources ?? [])]) {
      if (touched.has(x.id))
        throw Error("Overlapping changes, combine into one action per record");
      touched.add(x.id);
    }
    return row;
  });
  for (const row of rows)
    if (
      row.references?.some(
        (t) =>
          deleted.has(t.id) ||
          rows.some((r) => r.sources?.some((x) => x.id === t.id)),
      )
    )
      throw Error("Whiteboard target will be removed");
  for (const row of rows) checkMigration(data, row, rows);
  // Include overlaps within a bulk proposal, even if the model never looked
  // at the calendar. Edited events replace their originals for this check.
  const proposed = rows.flatMap(({ after }) =>
    "kind" in after && after.kind === "event" ? [after] : [],
  );
  if (proposed.length) {
    const calendar = [
      ...data.schedule.filter((e) => !touched.has(e.id)),
      ...proposed,
    ];
    for (const row of rows) {
      const e = row.after;
      if ("kind" in e && e.kind === "event" && !e.deleted) {
        const titles = conflicts(calendar, e).map((x) => x.title);
        if (titles.length) row.conflicts = titles;
      }
    }
  }
  return copy({ rows });
}

function moduleOf(x: RecordValue) {
  return "stage" in x
    ? x.area
    : "pinned" in x
      ? "notes"
      : "scene" in x
        ? "boards"
        : "installments" in x
          ? "repayments"
          : "kind" in x
            ? "calendar"
            : "daily";
}

function receipt(rows: Row[], total: number, d: Data) {
  const cents = new Map<string, number>();
  const items = rows.map((r) => {
    if (r.currency && r.amount !== undefined)
      cents.set(
        r.currency,
        (cents.get(r.currency) ?? 0) + Math.round(r.amount * 100),
      );
    return {
      action: r.action,
      kind: toolKind(r.kind),
      id: r.after.id,
      link:
        r.kind === "daily" ? undefined : "nook://" + r.kind + "/" + r.after.id,
      day: "day" in r.after ? r.after.day : undefined,
      noteIds:
        can(d, "notes") && "stage" in r.after ? r.after.noteIds : undefined,
      trashed: r.sources?.map((x) => x.id),
    };
  });
  const totals = Object.fromEntries([...cents].map(([k, v]) => [k, v / 100]));
  return JSON.stringify({
    saved: !!rows.length,
    modules: [
      ...new Set(
        rows.flatMap((r) => [
          moduleOf(r.after),
          ...(r.before ? [moduleOf(r.before)] : []),
          ...(r.sources ?? []).map(moduleOf),
          ...(r.references ?? []).map(moduleOf),
          ...(r.linkedBefore?.length ||
          ("noteIds" in r.after && r.after.noteIds?.length && can(d, "notes"))
            ? ["notes"]
            : []),
        ]),
      ),
    ],
    count: rows.length,
    skipped: total - rows.length,
    items,
    link: items.length === 1 ? items[0].link : undefined,
    totals,
  });
}
/** Commit checked row IDs to a mutable Data draft. Verify all dependencies and snapshots before writing anything. */
export function commitPlan(
  d: Data,
  plan: Plan,
  selected: string[],
): Record<string, string> {
  const ids = new Set(selected);
  const rows = plan.rows.filter((r) => ids.has(r.id));
  if (ids.size !== selected.length || rows.length !== ids.size)
    throw Error("Invalid selection");
  const existing = new Map(
    [
      ...d.notes,
      ...d.tasks,
      ...d.daily,
      ...d.schedule,
      ...d.loans,
      ...d.boards,
    ].map((x) => [x.id, x]),
  );
  const daily = rows.some((r) => r.kind === "daily")
    ? { ...d, daily: [...d.daily] }
    : undefined;
  const today = localDay(Date.now());
  const updates = new Map<string, RecordValue>();
  for (const r of rows) {
    requireAccess(d, moduleOf(r.after));
    if (r.before) requireAccess(d, moduleOf(r.before));
    if (r.reviewedDay && r.reviewedDay !== today)
      throw Error("Date changed since preview");
    for (const x of [
      ...(r.linkedBefore ?? []),
      ...(r.references ?? []),
      ...(r.sources ?? []),
    ]) {
      requireAccess(d, moduleOf(x));
      if (!same(x, existing.get(x.id)))
        throw Error("Linked note or source changed since preview");
    }
    for (const x of r.sources ?? []) {
      if (updates.has(x.id)) throw Error("Duplicate source");
      updates.set(x.id, { ...copy(x), deleted: Date.now() });
    }
    checkMigration(d, r, rows);
    if (r.kind === "daily") {
      const { before, after } = r;
      if (
        !daily ||
        !("day" in after) ||
        "kind" in after ||
        r.reviewedDay !== today ||
        !same(before, existing.get(after.id)) ||
        (r.historyBefore &&
          !same(
            r.historyBefore,
            d.daily.filter((x) => x.sourceId === after.id),
          ))
      )
        throw Error("Daily list changed since preview");
      if (!before) daily.daily.push(copy(after));
      else {
        if (!("day" in before)) throw Error("Invalid daily preview");
        if (before.day !== after.day) moveDaily(daily, after.id, after.day);
        const index = daily.daily.findIndex((x) => x.id === after.id);
        if (index < 0 || daily.daily[index].day !== after.day)
          throw Error("Daily move failed");
        daily.daily[index] = copy(after);
      }
      continue;
    }
    if (r.dependsOn?.some((id) => !ids.has(id)))
      throw Error("Select the linked note as well");

    const { before, after } = r;
    if ("stage" in after && after.dateOnly && after.reminders.length)
      throw Error("Minute offsets require a due time");
    if (
      ("day" in after && !("kind" in after)) ||
      updates.has(after.id) ||
      !same(before, existing.get(after.id))
    )
      throw Error("Record changed since preview");
    updates.set(after.id, copy(after));
  }
  const results = Object.fromEntries(
    [...new Set(plan.rows.map((r) => r.callId))].map((id) => [
      id,
      receipt(
        rows.filter((r) => r.callId === id),
        plan.rows.filter((r) => r.callId === id).length,
        d,
      ),
    ]),
  );
  if (daily) d.daily = daily.daily;
  if (!updates.size) return results;
  function merge<T extends RecordValue>(records: T[], kind: Row["kind"]): T[] {
    const added = rows
      .filter((r) => r.kind === kind && !r.before)
      .map((r) => updates.get(r.after.id) as T);
    return [...added, ...records.map((x) => (updates.get(x.id) as T) ?? x)];
  }
  d.tasks = merge(d.tasks, "task");
  d.notes = merge(d.notes, "note");
  d.boards = merge(d.boards, "board");
  d.schedule = merge(d.schedule, "schedule");
  d.loans = merge(d.loans, "loan");
  return results;
}
