import { type Data, type Item, note } from "./model";
import { systemLang } from "./i18n";

// On disk, clearing items and adding notes are a single transaction. Keep
// trashed rows separate so their original deletion times and recovery survive.
export function migrateShopping(d: Data) {
  if (!d.items.length) return false;
  const lang =
    d.settings.language === "system" ? systemLang() : d.settings.language;
  const title = lang === "zh" ? "购物清单" : "Shopping list";
  const line = (item: Item) =>
    "- [" +
    (item.bought ? "x" : " ") +
    "] " +
    item.name.replace(/[\r\n]+/g, " ").replace(/([\\`*_\[\]~<>])/g, "\\$1");
  const active = d.items.filter((i) => !i.deleted);
  if (active.length)
    d.notes.unshift({ ...note(active.map(line).join("\n")), title });
  for (const item of d.items) {
    if (item.deleted)
      d.notes.push({
        ...note(line(item)),
        title,
        id: item.id,
        created: item.created,
        deleted: item.deleted,
      });
  }
  d.items = [];
  return true;
}

// Old versions stored each occurrence as a task. Strip its scheduling metadata
// even in the trash so restoring it won't trigger migration on the next start.
const legacyFields = [
  "recurrence",
  "seriesId",
  "occurrence",
  "seriesAnchor",
  "seriesStart",
  "seriesTail",
] as const;

export function migrateLegacyTasks(tasks: unknown, now = Date.now()) {
  if (!Array.isArray(tasks)) return false;
  let changed = false;
  for (const row of tasks) {
    if (!row || typeof row !== "object") continue;
    // Only discard valid legacy offsets. Leave malformed backups for validation.
    if (
      row.dateOnly === true &&
      row.due &&
      Array.isArray(row.reminders) &&
      row.reminders.length &&
      row.reminders.every(
        (n: number) => Number.isInteger(n) && n >= 0 && n <= 525600,
      )
    ) {
      row.reminders = [];
      changed = true;
    }
    if (
      (row.seriesId || row.recurrence) &&
      row.stage !== "done" &&
      !row.archived
    )
      row.deleted ??= now;
    for (const key of legacyFields) {
      if (!(key in row)) continue;
      delete row[key];
      changed = true;
    }
  }
  return changed;
}
