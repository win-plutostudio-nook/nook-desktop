import { dayStart, localDay, type Data } from "./model";
import { at, currentSlot, occurrences } from "./planner";
import { reminders, calendarAlarm } from "./logic";
import { outstanding } from "./finance";

type PlannedAlarm = {
  at: number;
  key: string;
  title: string;
  category: "event" | "reminder" | "repayment";
  when: string;
};
export function alarmsFor(
  data: Pick<Data, "tasks" | "schedule" | "loans">,
  now: number,
) {
  const rows: PlannedAlarm[] = [];
  const today = localDay(now);
  for (const entry of data.schedule) {
    if (entry.deleted || entry.completed) continue;
    // Schedule a rolling year of meetings in Rust so the webview may sleep.
    // A repeating reminder advances only when the user completes its current slot.
    const slots =
      entry.kind === "reminder"
        ? [currentSlot(entry)]
        : !entry.repeat
          ? [entry]
          : occurrences(
              [entry],
              today,
              localDay(
                dayStart(
                  now,
                  366 + Math.ceil(Math.max(0, ...entry.minutesBefore) / 1440),
                ),
              ),
            );
    for (const event of slots) {
      for (const n of new Set(event.minutesBefore)) {
        const slot = new Date(at(event.day, event.time));
        // All-day alerts use local wall time across a daylight saving boundary.
        const alarm = event.time
          ? +slot - n * 60000
          : slot.setMinutes(slot.getMinutes() - n);
        rows.push({
          at: alarm,
          key: [entry.id, event.day, alarm].join("/"),
          category: entry.kind,
          title: event.title,
          when: event.day + (event.time ? " " + event.time : ""),
        });
      }
    }
  }
  for (const loan of data.loans) {
    if (loan.deleted || !loan.alarm) continue;
    for (const row of loan.installments) {
      if (!outstanding(row)) continue;
      const alarm = calendarAlarm(at(row.day), loan.alarm);
      rows.push({
        at: alarm,
        key: [loan.id, row.id, alarm].join("/"),
        title: loan.platform + " · " + loan.title,
        when: row.day,
        category: "repayment",
      });
    }
  }
  return [...reminders(data.tasks), ...rows].sort((a, b) => a.at - b.at);
}
