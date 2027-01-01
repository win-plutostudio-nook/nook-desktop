import {
  active,
  dayStart,
  localDay,
  pending,
  type Task,
  type Data,
  type Entity,
} from "./model";
export function groups(tasks: Task[], now: number) {
  const result: {
    late: Task[];
    doing: Task[];
    today: Task[];
  } = { late: [], doing: [], today: [] };
  for (const t of tasks) {
    if (!pending(t)) continue;
    if (t.due && t.due < now) result.late.push(t);
    else if (t.stage === "doing") result.doing.push(t);
    else if (t.due && t.due < dayStart(now, 1)) result.today.push(t);
  }
  for (const list of [result.late, result.doing, result.today])
    list.sort(
      (a, b) =>
        (a.due ?? Infinity) - (b.due ?? Infinity) || a.priority - b.priority,
    );
  return result;
}
// Trash uses elapsed hours. Preview and removal must use the same cutoff.
export function expiredTrash(d: Data, days: number, now: number) {
  const ids = new Set<string>();
  if (!days) return ids;
  const cutoff = now - days * 86400000;
  for (const list of [
    d.tasks,
    d.notes,
    d.boards,
    d.items,
    d.meetings,
    d.daily,
    d.schedule,
    d.loans,
  ])
    for (const row of list)
      if (row.deleted && row.deleted <= cutoff) ids.add(row.id);
  return ids;
}

export function cleanTrash(d: Data, ids: ReadonlySet<string>) {
  if (!ids.size) return;
  function keep<T extends Entity>(list: T[]) {
    const kept = list.filter((row) => !row.deleted || !ids.has(row.id));
    return kept.length === list.length ? list : kept;
  }
  d.tasks = keep(d.tasks);
  d.schedule = keep(d.schedule);
  d.loans = keep(d.loans);
  const notes = keep(d.notes);
  if (d.notes !== notes) {
    for (const row of d.daily)
      if (row.fromNote && ids.has(row.fromNote)) delete row.fromNote;
    for (const task of [...d.tasks, ...d.schedule])
      if (task.noteIds?.some((id) => ids.has(id)))
        task.noteIds = task.noteIds.filter((id) => !ids.has(id));
    d.notes = notes;
  }
  d.boards = keep(d.boards);
  d.items = keep(d.items);
  d.meetings = keep(d.meetings);
  d.daily = keep(d.daily);
}

export function maintain(d: Data, now: number) {
  // Archive at local midnight, including on 23- and 25-hour days.
  const days = d.settings.archiveDays;
  const cutoff = dayStart(now, 1 - days);
  for (const t of d.tasks) {
    if (days && active(t) && t.stage === "done" && t.done && t.done < cutoff)
      t.archived = now;
  }
  cleanTrash(d, expiredTrash(d, d.settings.trashDays, now));
}
export function calendarAlarm(
  due: number,
  alarm: NonNullable<Task["alarmTimes"]>[number],
) {
  const [h, m] = alarm.time.split(":").map(Number);
  const d = new Date(due);
  return new Date(
    d.getFullYear(),
    d.getMonth(),
    d.getDate() - alarm.daysBefore,
    h,
    m,
  ).getTime();
}
export function reminders(tasks: Task[]) {
  return tasks
    .filter((t) => pending(t) && t.due)
    .flatMap((t) => {
      const due = t.due!;
      const alerts = new Map<
        number,
        { minutes: number } | { daysBefore: number; dueDay: string }
      >();
      if (!t.dateOnly)
        for (const minutes of t.reminders)
          alerts.set(due - minutes * 60000, { minutes });
      for (const alarm of t.alarmTimes ?? []) {
        const at = calendarAlarm(due, alarm);
        if (Number.isFinite(at) && !alerts.has(at))
          alerts.set(
            at,
            t.dateOnly
              ? { daysBefore: alarm.daysBefore, dueDay: localDay(due) }
              : { minutes: Math.round((due - at) / 60000) },
          );
      }
      return Array.from(alerts, ([at, timing]) => ({
        at,
        // A changed deadline must not re-fire the same task at the same instant.
        key: [t.id, at].join("/"),
        title: t.title,
        ...timing,
      }));
    })
    .sort((a, b) => a.at - b.at);
}
