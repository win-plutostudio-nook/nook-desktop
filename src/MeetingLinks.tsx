import { AudioLines, Mic } from "lucide-react";
import { pick } from "./i18n";
import { nameless } from "./MeetingBits";
import { useMeetings } from "./meetings";
import type { Meeting } from "./meetingTypes";
import type { Props } from "./model";

const prefix = "event:";
/** Opens the recorder for a calendar event: go("meetings", fromEvent(id)). */
export const fromEvent = (id: string) => prefix + id;
export const eventIn = (focus: string) =>
  focus.startsWith(prefix) ? focus.slice(prefix.length) : undefined;

/** The way back from a task or an event to where it was discussed. */
export function MeetingLinks({
  p,
  from,
  leave,
  record,
}: {
  p: Props;
  from: (m: Meeting) => boolean;
  leave: (action: () => void) => void;
  /** The event to start a recording for. */
  record?: string;
}) {
  const { live, starting } = useMeetings();
  const rows = p.data.meetings.filter((m) => !m.deleted && from(m));
  if (!rows.length && !record) return null;
  return (
    <div className="related" aria-label={pick("会议", "Meetings")}>
      {rows.map((m) => (
        <span key={m.id}>
          <button
            type="button"
            title={m.title || nameless()}
            onClick={() => leave(() => p.go("meetings", m.id))}
          >
            <AudioLines size={14} />
            <span>{m.title || nameless()}</span>
          </button>
        </span>
      ))}
      {record && (
        <button
          type="button"
          className="subtle"
          disabled={!!live || starting}
          onClick={() => leave(() => p.go("meetings", fromEvent(record)))}
        >
          <Mic size={14} />
          {pick("录音", "Record")}
        </button>
      )}
    </div>
  );
}

/** Recording goes on behind every page, so the rail says so. */
export function RecordingDot() {
  const { live } = useMeetings();
  if (!live) return null;
  return (
    <b
      className="mt-rec"
      data-paused={live.paused || undefined}
      role="img"
      aria-label={
        live.paused
          ? pick("录音已暂停", "Recording paused")
          : pick("正在录音", "Recording")
      }
    />
  );
}
