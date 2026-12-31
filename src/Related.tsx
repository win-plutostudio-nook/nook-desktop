import { useState } from "react";
import {
  Bell,
  CalendarDays,
  Check,
  FileText,
  Link2,
  SquareCheckBig,
  X,
} from "lucide-react";
import { visible } from "./checklist";
import { Modal } from "./Content";
import { pick } from "./i18n";
import { localDay, type Props } from "./model";
import { digest } from "./noteDigest";
import { currentSlot } from "./planner";
import { dayLabel } from "./when";

export function Related({
  p,
  kind,
  id,
  draft,
  change,
  leave,
}: {
  p: Props;
  kind: "task" | "note";
  id: string;
  draft?: string[];
  change?: (ids: string[]) => void;
  leave?: (action: () => void) => void;
}) {
  const [show, toggle] = useState(false);
  const [q, filter] = useState("");
  const task = kind === "task";
  const ids = draft ?? p.data.tasks.find((x) => x.id === id)?.noteIds ?? [];
  type Line = {
    id: string;
    title: string;
    linked?: boolean;
    Glyph: typeof FileText;
    when?: string;
    plan?: boolean;
  };
  const rows: Line[] = task
    ? p.data.notes
        .filter((n) => !n.deleted)
        .map((n) => ({
          id: n.id,
          title: digest(visible(n)).name,
          linked: ids.includes(n.id),
          Glyph: FileText,
        }))
    : [
        ...p.data.tasks
          .filter((x) => !x.deleted)
          .map((x) => ({
            id: x.id,
            title: x.title,
            linked: x.noteIds?.includes(id),
            Glyph: SquareCheckBig,
          })),
        ...p.data.schedule
          .filter((x) => !x.deleted)
          .map((x) => ({ x, slot: currentSlot(x) }))
          .filter(
            ({ x, slot }) =>
              x.noteIds?.includes(id) ||
              (!x.completed &&
                (x.repeat ||
                  x.kind === "reminder" ||
                  (slot.endDay ?? slot.day) >= localDay(p.now))),
          )
          .sort((a, b) => a.slot.day.localeCompare(b.slot.day))
          .map(({ x, slot }) => ({
            id: x.id,
            title: slot.title,
            linked: x.noteIds?.includes(id),
            Glyph: x.kind === "event" ? CalendarDays : Bell,
            when: dayLabel(slot.day, p.now),
            plan: true,
          })),
      ];
  const title = task
    ? pick("关联随记", "Link notes")
    : pick("关联任务和日程", "Link tasks and events");
  function flip({ id: other, plan }: Line) {
    const flipId = (all: string[], value: string) =>
      all.includes(value) ? all.filter((x) => x !== value) : [...all, value];
    if (task && change) change(flipId(ids, other));
    else
      p.update((d) => {
        const t = plan
          ? d.schedule.find((x) => x.id === other)
          : d.tasks.find((x) => x.id === (task ? id : other));
        if (t && !t.deleted)
          t.noteIds = flipId(t.noteIds ?? [], task ? other : id);
      });
  }
  function visit({ id: other, plan }: Line) {
    const action = () =>
      task
        ? p.go("notes", other)
        : plan
          ? p.go("calendar", other)
          : p.openTask(other);
    if (leave) leave(action);
    else action();
  }
  return (
    <div className="related">
      {rows
        .filter((x) => x.linked)
        .map((x) => (
          <span key={x.id}>
            <button title={x.title} onClick={() => visit(x)}>
              <x.Glyph size={14} />
              <span>{x.title}</span>
            </button>
            <button title={pick("取消关联", "Unlink")} onClick={() => flip(x)}>
              <X size={13} />
            </button>
          </span>
        ))}
      <button
        className="subtle"
        aria-label={title}
        title={title}
        onClick={() => {
          filter("");
          toggle(true);
        }}
      >
        <Link2 size={15} />
        {pick("关联", "Link")}
      </button>
      {show && (
        <Modal title={title} close={() => toggle(false)}>
          <input
            className="field"
            data-focus
            aria-label={title}
            placeholder={pick("搜索", "Search")}
            value={q}
            onChange={(e) => filter(e.target.value)}
          />
          <div className="results">
            {rows
              .filter((x) => x.title.toLowerCase().includes(q.toLowerCase()))
              .map((x) => (
                <button
                  className="result"
                  key={x.id}
                  aria-pressed={!!x.linked}
                  onClick={() => flip(x)}
                >
                  <x.Glyph size={16} />
                  <span>{x.title}</span>
                  {x.when && <small>{x.when}</small>}
                  {x.linked && <Check size={16} />}
                </button>
              ))}
          </div>
        </Modal>
      )}
    </div>
  );
}
