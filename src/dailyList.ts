import { task, uid, type Area, type DailyItem, type Data } from "./model";

export function addDaily(d: Data, day: string, titles: string[]) {
  const created = Date.now();
  for (const raw of titles) {
    const title = raw.trim();
    if (title) d.daily.push({ id: uid(), day, title, created });
  }
}

function available(item: DailyItem) {
  return !item.deleted && !item.forwarded && !item.converted;
}

// Each list belongs to a local calendar date. Old dates become history
// simply by falling outside the two displayed dates, even after sleeping.
export function moveDaily(d: Data, id: string, day: string, beforeId?: string) {
  const index = d.daily.findIndex((item) => item.id === id && available(item));
  if (index < 0 || beforeId === id) return;
  const row = d.daily[index];
  if (row.done && day !== row.day) return;
  if (day > row.day) {
    // Keep yesterday's title immutable, even after subsequent edits.
    d.daily[index] = { ...row, id: uid(), sourceId: id, forwarded: day };
  } else {
    d.daily.splice(index, 1);
    if (day < row.day) {
      // Dragging an item back undoes the forward, without counting it twice.
      const previous = d.daily.findIndex(
        (i) => i.sourceId === id && i.day === day && i.forwarded === row.day,
      );
      if (previous >= 0) d.daily.splice(previous, 1);
    }
  }
  const before = beforeId
    ? d.daily.findIndex(
        (i) => i.id === beforeId && i.day === day && available(i),
      )
    : -1;
  d.daily.splice(before < 0 ? d.daily.length : before, 0, { ...row, day });
}

export function convertDaily(d: Data, id: string, area: Area) {
  const row = d.daily.find((i) => i.id === id && available(i));
  if (!row || row.done) return;
  row.converted = area;
  d.tasks.unshift(task(row.title, area));
}

// A pasted list brings its bullets, numbers and checkboxes along.
export const lines = (text: string) =>
  text
    .split(/\r\n|\r|\n/)
    .map((line) =>
      line
        .replace(
          /^\s*(?:(?:[-*+•·]\s+)?\[[ xX]?\]\s+|[-*+•·]\s+|\d+(?:[.)]\s+|、\s*))/,
          "",
        )
        .trim(),
    )
    .filter(Boolean);
