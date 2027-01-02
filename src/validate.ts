import { z } from "zod";
import {
  aiDefaults,
  backupVersion,
  defaultTrashDays,
  stages,
  trashPeriods,
  type Data,
} from "./model";
import { read } from "./drawing/scene";
import { migrateLegacyTasks, migrateShopping } from "./migrations";
const timestamp = z.number().int().min(0).max(253402300799999);
const entity = {
  id: z.uuid(),
  created: timestamp,
  deleted: timestamp.optional(),
};
const files = z.array(
  z.object({
    id: z.uuid(),
    name: z.string(),
    type: z.string(),
    size: z.number().int().nonnegative(),
  }),
);
const wallDay = z.iso.date().refine((s) => s >= "1000-01-01");
const wallTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const appointment = z.object({
  title: z.string().trim().min(1),
  body: z.string(),
  day: wallDay,
  time: wallTime.optional(),
  endDay: wallDay.optional(),
  endTime: wallTime.optional(),
  minutesBefore: z.array(z.int().min(0).max(525600)),
});
export const scheduleSchema = appointment
  .extend({
    ...entity,
    kind: z.enum(["event", "reminder"]),
    noteIds: z.array(z.uuid()).optional(),
    repeat: z
      .object({
        unit: z.enum(["day", "week", "month", "year"]),
        interval: z.int().min(1).max(10000),
        until: wallDay.optional(),
      })
      .optional(),
    next: wallDay.optional(),
    once: appointment.optional(),
    completed: timestamp.optional(),
    history: z.array(appointment.extend({ done: timestamp })).optional(),
  })
  .refine(
    (row) =>
      (!row.endDay || row.endDay >= row.day) &&
      (!row.endTime ||
        (row.endDay && row.endDay > row.day) ||
        (!!row.time && row.endTime > row.time)) &&
      (!row.repeat?.until || row.repeat.until >= (row.next ?? row.day)) &&
      (!row.next || (row.next >= row.day && !!row.repeat)) &&
      (!row.once || !!row.repeat),
  );
const cents = z.int().nonnegative();
export const loanSchema = z
  .object({
    ...entity,
    platform: z.string().trim().min(1),
    title: z.string(),
    body: z.string(),
    currency: z.string().regex(/^[A-Z]{3}$/),
    alarm: z
      .object({ daysBefore: z.int().min(0).max(365), time: wallTime })
      .optional(),
    installments: z.array(
      z
        .object({
          id: z.uuid(),
          day: wallDay,
          amount: cents,
          estimated: z.boolean().optional(),
          paid: cents.optional(),
          paidAt: timestamp.optional(),
        })
        .refine((row) => (row.paid ?? 0) <= row.amount),
    ),
  })
  .refine(
    (loan) =>
      new Set(loan.installments.map((r) => r.id)).size ===
      loan.installments.length,
  );

const choice = z.object({
  provider: z.uuid(),
  model: z.string().min(1).max(200),
  effort: z.string().max(20).optional(),
});
const timed = { id: z.uuid(), at: timestamp, text: z.string() };
export const meetingSchema = z
  .strictObject({
    ...entity,
    updated: timestamp,
    title: z.string(),
    eventId: z.uuid().optional(),
    mode: z.enum(["online", "room"]),
    duration: timestamp,
    summary: z.string(),
    speakers: z.record(z.string(), z.string()),
    notes: z.array(z.strictObject(timed)),
    lines: z.array(
      z.strictObject({
        ...timed,
        speaker: z.string(),
        star: z.boolean().optional(),
        translation: z.string().optional(),
        target: z.string().optional(),
      }),
    ),
    actions: z.array(
      z.strictObject({
        id: z.uuid(),
        title: z.string(),
        owner: z.string().optional(),
        due: wallDay.optional(),
        at: timestamp.optional(),
        taskId: z.uuid().optional(),
      }),
    ),
  })
  .refine((m) =>
    [m.lines, m.notes, m.actions].every(
      (rows) => new Set(rows.map((r) => r.id)).size === rows.length,
    ),
  );
const schema = z.object({
  version: z.literal([1, 2, backupVersion]),
  data: z.object({
    meetings: z.array(meetingSchema).default([]),
    applied: z
      .array(
        z.object({
          key: z.string().regex(/^[0-9a-f]{64}$/),
          results: z.array(z.string()),
        }),
      )
      .max(128)
      .default([]),
    daily: z
      .array(
        z
          .object({
            ...entity,
            day: z.iso.date(),
            title: z.string().trim().min(1),
            done: timestamp.optional(),
            forwarded: z.iso.date().optional(),
            sourceId: z.uuid().optional(),
            fromNote: z.uuid().optional(),
            converted: z.enum(["work", "life"]).optional(),
          })
          .refine(
            (r) =>
              [r.done, r.forwarded, r.converted].filter((x) => x !== undefined)
                .length <= 1 &&
              (!r.forwarded || r.forwarded > r.day),
          ),
      )
      .default([]),
    tasks: z.array(
      z.object({
        ...entity,
        title: z.string(),
        body: z.string(),
        area: z.enum(["work", "life"]),
        stage: z.enum(Object.keys(stages) as [string, ...string[]]),
        priority: z.int().min(0).max(3),
        due: timestamp.optional(),
        dateOnly: z.boolean().optional(),
        noteIds: z.array(z.uuid()).optional(),
        alarmTimes: z
          .array(
            z.object({
              daysBefore: z.int().min(0).max(365),
              time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
            }),
          )
          .optional(),
        reminders: z.array(z.int().min(0).max(525600)),
        done: timestamp.optional(),
        archived: timestamp.optional(),
        files,
      }),
    ),
    schedule: z.array(scheduleSchema).default([]),
    loans: z.array(loanSchema).default([]),
    notes: z.array(
      z.object({
        ...entity,
        body: z.string(),
        title: z.string().optional(),
        pinned: z.boolean(),
        updated: timestamp,
        files,
      }),
    ),
    items: z.array(
      z.object({ ...entity, name: z.string(), bought: timestamp.optional() }),
    ),
    boards: z.array(
      z.object({
        ...entity,
        name: z.string(),
        updated: timestamp,
        scene: z.unknown(),
      }),
    ),
    settings: z.object({
      meeting: z
        .object({
          translationModel: choice.optional(),
          minutesModel: choice.optional(),
          retention: z.literal([0, 7, 30, 90]),
          translate: z.boolean(),
          target: z.string().min(1).max(80),
        })
        .optional(),
      theme: z.enum(["system", "light", "dark"]),
      font: z.enum(["hand", "system"]).default("hand"),
      language: z.enum(["system", "zh", "en"]).default("system"),
      archiveDays: z.int().min(0).max(3650),
      trashDays: z.literal(trashPeriods).default(defaultTrashDays),
      background: z.boolean(),
      menuBar: z.boolean().default(false),
      taskKey: z.string().max(80),
      noteKey: z.string().max(80),
      launch: z.boolean(),
      ai: z
        .object({
          source: z.enum(["local", "server"]).optional(),
          writeMode: z.enum(["confirm", "create", "direct"]).optional(),
          meetingAccess: z.boolean().optional(),
          defaultProvider: z.uuid().optional(),
          briefFrequency: z.enum(["once", "three", "manual"]).optional(),
          briefModel: z
            .object({
              provider: z.uuid(),
              model: z.string().min(1).max(200),
              effort: z.string().max(20).optional(),
            })
            .optional(),
          on: z.boolean(),
          access: z
            .partialRecord(
              z.enum([
                "work",
                "life",
                "daily",
                "notes",
                "calendar",
                "boards",
                "repayments",
              ]),
              z.object({ chat: z.boolean(), brief: z.boolean() }),
            )
            .optional(),
          providers: z
            .array(
              z.object({
                id: z.uuid(),
                kind: z
                  .enum([
                    "openai",
                    "anthropic",
                    "deepseek",
                    "kimi",
                    "glm",
                    "custom",
                  ])
                  .optional(),
                region: z.enum(["global", "china"]).optional(),
                name: z.string().max(80),
                api: z.enum(["responses", "chat", "anthropic"]),
                base: z.string().max(400),
                models: z.array(z.string().max(200)).max(500),
                model: z.string().max(200),
                effort: z.string().max(20),
                maxTokens: z.int().min(0).max(10_000_000),
                system: z.string().max(100_000),
                search: z.boolean(),
              }),
            )
            .max(50),
          askKey: z.string().max(80),
          tabKey: z.string().max(80),
        })
        .default(aiDefaults),
    }),
  }),
  files: z.record(z.string().regex(/^file:[a-f0-9-]{36}$/), z.string()),
  chats: z
    .record(
      z.string().regex(/^((chat|aifile):[a-f0-9-]{36}|ai:chats|ai:trash)$/),
      z.string(),
    )
    .default({}),
});
export function parseBackup(text: string) {
  const raw = JSON.parse(text);
  if (
    (raw?.version === 2 || raw?.version === backupVersion) &&
    (!Array.isArray(raw?.data?.schedule) || !Array.isArray(raw?.data?.loans))
  )
    throw Error("备份缺少日历或还款数据");
  if (raw?.version === backupVersion && !Array.isArray(raw?.data?.meetings))
    throw Error("备份缺少会议数据");
  migrateLegacyTasks(raw?.data?.tasks);
  const input = schema.parse(raw);
  const d = input.data as Data;
  const all = [
    ...d.meetings,
    ...d.tasks,
    ...d.notes,
    ...d.boards,
    ...d.items,
    ...d.daily,
    ...d.schedule,
    ...d.loans,
  ];
  if (new Set(all.map((e) => e.id)).size !== all.length) throw Error("重复 ID");
  const checked = new Set<string>();
  for (const entry of [...d.tasks, ...d.notes])
    for (const file of entry.files) {
      const key = "file:" + file.id;
      if (!(key in input.files) || atob(input.files[key]).length !== file.size)
        throw Error("附件校验失败");
      checked.add(key);
    }
  if (checked.size !== Object.keys(input.files).length) throw Error("无效附件");
  for (const t of d.tasks) {
    if (
      (!t.due && (t.reminders.length || t.alarmTimes?.length)) ||
      (t.stage === "long" && (t.due || t.reminders.length)) ||
      (t.stage === "done") !== !!t.done
    )
      throw Error("任务状态错误");
  }
  for (const b of d.boards) {
    if (b.scene === null) continue;
    const scene = read(b.scene);
    if (scene.items.length !== (b.scene as { items: unknown[] })?.items?.length)
      throw Error("白板校验失败");
    b.scene = scene;
  }
  const listed = input.chats["ai:chats"];
  const ids = listed
    ? z.array(z.object({ id: z.uuid() }).loose()).parse(JSON.parse(listed))
    : [];
  const trash = input.chats["ai:trash"];
  if (trash)
    ids.push(
      ...z
        .array(
          z.object({
            id: z.uuid(),
            deleted: timestamp,
            title: z.string(),
            updated: timestamp,
          }),
        )
        .parse(JSON.parse(trash)),
    );
  if (new Set(ids.map((x) => x.id)).size !== ids.length)
    throw Error("对话校验失败");
  const stored = Object.keys(input.chats).filter((k) => k.startsWith("chat:"));
  if (
    stored.length !== ids.length ||
    ids.some(({ id }) => !("chat:" + id in input.chats))
  )
    throw Error("对话校验失败");
  for (const k of stored) JSON.parse(input.chats[k]);
  migrateShopping(d);
  return { data: d, files: input.files, chats: input.chats };
}
