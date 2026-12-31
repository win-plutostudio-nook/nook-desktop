import { z } from "zod";
import { localDay, stages, time } from "../model";
import type { Tool } from "./types";

const day = z.string().regex(/^\d{4}-\d\d-\d\d$/);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const date = z
  .string()
  .regex(/^\d{4}-\d\d-\d\d(T([01]\d|2[0-3]):[0-5]\d)?$/)
  .describe("Local YYYY-MM-DD or YYYY-MM-DDTHH:mm");
export function local(value: string, end = false) {
  const stamp = new Date(
    value.length === 10 ? value + (end ? "T23:59:59.999" : "T00:00") : value,
  ).getTime();
  if (
    !Number.isFinite(stamp) ||
    stamp < 0 ||
    localDay(stamp) !== value.slice(0, 10) ||
    (value.length > 10 && time(stamp) !== value.slice(11))
  )
    throw Error("Invalid local date or time: " + value);
  return stamp;
}
const id = z.string().trim().min(1).max(128);
const kind = z.enum(["task", "note"]);
const stage = z.enum(
  Object.keys(stages) as [keyof typeof stages, ...(keyof typeof stages)[]],
);
const area = z.enum(["work", "life"]);
const priority = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
]);
const title = z.string().trim().max(500);
const body = z.string().max(100000);
const page = {
  offset: z.int().min(0).optional(),
  limit: z.int().min(1).max(100).optional(),
};
// Keep stored calls and internal discriminants compatible. Only the tool vocabulary changes.
const internalKind = (value: unknown) =>
  value === "whiteboard" ? "board" : value;
export const toolKind = (kind: string) =>
  kind === "board" ? "whiteboard" : kind;
const recordKinds = [
  "task",
  "note",
  "daily",
  "schedule",
  "loan",
  "board",
] as const;
export const search = z.strictObject({
  query: z.string().max(500).optional(),
  kind: z.preprocess(internalKind, z.enum(["all", ...recordKinds])).optional(),
  day: day.optional().describe("Daily, schedule or loan, local YYYY-MM-DD"),
  area: area.optional(),
  status: z.enum([...stage.options, "open", "all"]).optional(),
  priority: priority.optional(),
  archived: z
    .boolean()
    .optional()
    .describe("true only archived, false only active, omit for both"),
  dateField: z
    .enum(["due", "done", "created", "updated", "archived"])
    .optional()
    .describe("Defaults to task due or note updated"),
  from: date.optional(),
  to: date.optional(),
  ...page,
});
export const get = z.strictObject({
  kind: z.preprocess(internalKind, z.enum(recordKinds)),
  id,
});
export const attachments = z.strictObject({
  kind: z.enum(["chat", "task", "note", "all"]).optional(),
  id: id.optional(),
  ...page,
});
const money = {
  amount: z
    .number()
    .min(-1e10)
    .max(1e10)
    .optional()
    .describe("Explicit receipt amount only, max 2 decimals, never stored"),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
};
const ref = id
  .optional()
  .describe("Unique batch alias for a creation, without $");
const common = {
  title: title.nullable().optional(),
  body: body.optional(),
  created: date.optional(),
};
const noteFields = {
  checklist: z
    .array(title.min(1))
    .min(1)
    .max(500)
    .optional()
    .describe("Append Markdown checkboxes"),
  pinned: z.boolean().optional(),
  updated: date.optional(),
};
const taskFields = {
  area: area.optional(),
  stage: stage.optional(),
  priority: priority.optional(),
  due: date.nullable().optional(),
  done: date
    .nullable()
    .optional()
    .describe("Completion timestamp. null reopens."),
  reminders: z
    .array(z.int().min(0).max(525600))
    .max(64)
    .optional()
    .describe(
      "Minute offsets require a due time. [] clears. For date-only tasks use alarmTimes instead.",
    ),
  alarmTimes: z
    .array(z.strictObject({ daysBefore: z.int().min(0).max(365), time: clock }))
    .max(64)
    .optional()
    .describe(
      "Local time on the due date (daysBefore 0) or an earlier calendar day. [] clears.",
    ),
  link: z
    .array(id)
    .max(500)
    .optional()
    .describe(
      "Add note IDs or $ref aliases to task. Links work in both directions.",
    ),
  unlink: z.array(id).max(500).optional().describe("Remove note IDs from task"),
};
const dry_run = z.boolean().optional();
export const createTask = z.strictObject({
  ...common,
  ...taskFields,
  title: title.min(1),
  area,
  notes: body.optional().describe("Legacy alias for body"),
  ref,
  ...money,
  dry_run,
});
export const createNote = z.strictObject({
  ...common,
  ...noteFields,
  body,
  ref,
  ...money,
  dry_run,
});
const action = z.strictObject({
  fromReminder: id
    .optional()
    .describe("Move this reminder to a new task, trash original"),
  action: z.enum(["create", "update", "delete", "archive"]),
  kind,
  id: id.optional(),
  ref,
  ...common,
  ...taskFields,
  ...noteFields,
  ...money,
});
export type Action = z.infer<typeof action>;
const dailyAction = z.strictObject({
  kind: z.literal("daily"),
  action: z.enum(["create", "update", "delete"]),
  id: id.optional(),
  title: title.min(1).optional(),
  day: day
    .optional()
    .describe("Creation or move destination, local YYYY-MM-DD"),
  done: z
    .boolean()
    .optional()
    .describe("Set true to complete or false to reopen"),
});
export type DailyAction = z.infer<typeof dailyAction>;
const change = {
  action: z.enum(["create", "update", "delete"]),
  id: id.optional(),
};
const repeat = z.strictObject({
  unit: z.enum(["day", "week", "month", "year"]),
  interval: z.int().min(1).max(365),
  until: day.optional(),
});
const scheduleAction = z.strictObject({
  ...change,
  kind: z.literal("schedule"),
  type: z.enum(["event", "reminder"]).optional(),
  title: title.min(1).optional(),
  body: body.optional(),
  day: day.optional(),
  time: clock.nullable().optional(),
  endDay: day.nullable().optional(),
  endTime: clock.nullable().optional(),
  minutesBefore: z.array(z.int().min(0).max(525600)).max(64).optional(),
  repeat: repeat.nullable().optional(),
  onlyThis: z.boolean().optional(),
  complete: z.literal(true).optional(),
  nextDay: day
    .or(z.literal("end"))
    .optional()
    .describe(
      "Explicit date chosen by user for a cross-day completion, or end if that choice ends the series",
    ),
  link: taskFields.link,
  unlink: taskFields.unlink,
  fromTask: id
    .optional()
    .describe("Move this task to a new schedule entry, trash original"),
});
const minor = z
  .int()
  .min(0)
  .max(1000000000000)
  .describe("Integer cents (100 per currency unit)");
const installment = z.strictObject({
  id: id
    .optional()
    .describe("Omit to append, supply to patch an existing installment"),
  day: day.optional(),
  amount: minor.optional(),
  estimated: z.boolean().optional(),
  paid: minor.optional().describe("Cumulative actual paid cents, 0 reopens"),
  paidAt: date.optional(),
  settle: z.literal(true).optional(),
  remove: z.literal(true).optional(),
  count: z
    .int()
    .min(1)
    .max(600)
    .optional()
    .describe("Generate this many monthly installments anchored to day"),
  fromTask: id
    .optional()
    .describe("Import one repayment task, verify due day, trash original"),
});
const loanAction = z.strictObject({
  ...change,
  kind: z.literal("loan"),
  platform: title.min(1).optional(),
  title: title.min(1).optional(),
  body: body.optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  alarm: z
    .strictObject({ daysBefore: z.int().min(0).max(365), time: clock })
    .nullable()
    .optional(),
  installments: z.array(installment).min(1).max(600).optional(),
  settle: z.literal(true).optional(),
  paidAt: date.optional(),
});
const boardAction = z.strictObject({
  ...change,
  kind: z.preprocess(internalKind, z.literal("board")),
  name: title.min(1).optional(),
  references: z
    .array(
      z.strictObject({
        kind: z.enum(["task", "note", "schedule"]),
        id,
        remove: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(100)
    .optional(),
});
export type PlanningAction = z.infer<
  typeof scheduleAction | typeof loanAction | typeof boardAction
>;
export const batch = z.strictObject({
  actions: z
    .array(
      z.union([action, dailyAction, scheduleAction, loanAction, boardAction]),
    )
    .min(1)
    .max(500),
  dry_run,
});
function tool(name: string, description: string, input: z.ZodType): Tool {
  const { $schema, ...schema } = z.toJSONSchema(input, {
    target: "draft-7",
    override({ jsonSchema }) {
      if (jsonSchema.const === "board") jsonSchema.const = "whiteboard";
      if (jsonSchema.enum?.includes("board"))
        jsonSchema.enum = jsonSchema.enum.map((value) =>
          typeof value === "string" ? toolKind(value) : value,
        );
    },
  });
  return { name, description, schema };
}
/** Provider-neutral schemas. All mutations require confirmation, including bulk actions. */
export const tools = [
  tool(
    "search_nook",
    "Kanban / 看板 uses kind task with area life or work. Search by all keywords in titles and bodies. Empty unfiltered query lists open tasks and recent notes. Inclusive local from/to. For daily lists use kind daily and optional day or from/to to read history. Without dates, yesterday through tomorrow. Filter by status open or done. Use kind schedule for calendar entries (day or both from/to for expanded slots), loan for repayment plans by due date, whiteboard only for explicit drawing canvas searches by name or text. Follow nextOffset until null.",
    search,
  ),
  tool(
    "create_task",
    "Create a Kanban task (看板任务) in life or work. Priority 0 highest, default 2. Date-only due ends at local end of day.",
    createTask,
  ),
  tool("create_note", "Create a Markdown note.", createNote),
  tool(
    "get_nook",
    "Get a complete record by kind and id with linked summaries.",
    get,
  ),
  tool(
    "list_attachments",
    "List attachment metadata only. Optionally restrict to one task or note by kind and id.",
    attachments,
  ),
  tool(
    "mutate_nook",
    "Propose one or many changes. dry_run previews. One action per target. Create tasks with title and area, notes with body. For kind daily create with title and day (today or tomorrow), update title or boolean done, move by updating day, delete by id. Yesterday only permits moving unfinished items to today. Other actions require id. Only done tasks may be archived. Update only specified fields. null clears due (including reminders) or note title. Use task link/unlink for either direction, including new tasks linking new notes via $ref. Task/note amount and currency are for receipt totals only. Schedule needs type, day, title. Omit times for all day. Update complete:true for current reminder, onlyThis:true for one edit. Loan needs platform, title, currency, installments with day and amount in cents. Patch by installment id, remove:true deletes one, settle:true pays balance. Group imported tasks under ONE loan with one fromTask per installment. A conversion trashes its source on approval. Kanban / 看板 uses task with area life or work. A whiteboard (白板) needs a name, references point to tasks, notes or schedule entries.",
    batch,
  ),
];
