import { CalendarSync, CornerDownRight, Flag } from "lucide-react";
import { Modal } from "./Content";
import { pick } from "./i18n";
import type { Props, ScheduleEntry } from "./model";
import { complete, currentSlot, nextDates } from "./planner";
import { dayLabel, weekday } from "./when";
import "./sheet.css";

// A repeating reminder finished on another day: keep its rhythm or restart it.
export function CompleteReminder({
  p,
  entry,
  close,
}: {
  p: Props;
  entry: ScheduleEntry;
  close: () => void;
}) {
  const next = nextDates(entry, p.now);
  const slot = currentSlot(entry);
  function choose(reset: boolean) {
    p.update((d) => {
      const row = d.schedule.find((x) => x.id === entry.id);
      // Another window or a notification may have finished it meanwhile.
      if (
        row &&
        !row.deleted &&
        !row.completed &&
        currentSlot(row).day === slot.day
      )
        complete(row, p.now, reset);
    });
    close();
  }
  const option = (reset: boolean) => {
    const day = reset ? next.reset : next.keep;
    const name = reset
      ? pick("从今天重新计", "Restart from today")
      : pick("按原定日期", "Keep the schedule");
    return (
      <button
        key={String(reset)}
        data-focus={reset ? undefined : true}
        className="next-choice"
        onClick={() => choose(reset)}
      >
        {!day ? (
          <Flag size={18} />
        ) : reset ? (
          <CalendarSync size={18} />
        ) : (
          <CornerDownRight size={18} />
        )}
        <b>
          {day ? dayLabel(day, p.now) : pick("到此结束", "Ends here")}
          {day && <small>{weekday(day)}</small>}
        </b>
        <span>{name}</span>
      </button>
    );
  };
  return (
    <Modal title={pick("下次提醒", "Next reminder")} close={close}>
      <p className="next-from">
        <span>{slot.title}</span>
        <s>{dayLabel(slot.day, p.now)}</s>
      </p>
      <div className="next-choices">
        {option(false)}
        {option(true)}
      </div>
    </Modal>
  );
}
