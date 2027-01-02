import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  CalendarDays,
  Check,
  Highlighter,
  Languages,
  Mic,
  Pause,
  PictureInPicture2,
  Play,
  Plus,
  Square,
  StickyNote,
  Users,
  Volume2,
} from "lucide-react";
import { pick } from "./i18n";
import {
  Back,
  clock,
  languages,
  LineRow,
  nameless,
  speakerName,
  speakersOf,
  Sure,
  turnsOf,
  useDraft,
  useFollow,
  Wave,
} from "./MeetingBits";
import { meetingSettings, ModelRow, setMeeting } from "./MeetingSettings";
import { controls, useMeetings } from "./meetings";
import type { Live, Meeting, MeetingState, Mode } from "./meetingTypes";
import { localDay, type Data, type Props } from "./model";
import { occurrences } from "./planner";
import { serverFeature } from "./serverAI";
import "./sheet.css";

/** Meetings need a model to write their minutes and to answer. */
export function aiReady(d: Data, purpose: "minutes" | "chat" = "minutes") {
  if (d.settings.ai.source === "server")
    return d.settings.ai.on && !!serverFeature(d.settings.ai, purpose);
  const { on, providers, defaultProvider } = d.settings.ai;
  const usual =
    providers.length === 1
      ? providers[0]
      : providers.find((p) => p.id === defaultProvider);
  const own = d.settings.meeting?.minutesModel?.provider;
  return on && !!(usual?.model || providers.some((p) => p.id === own));
}

export function Translate({
  on,
  target,
  change,
}: {
  on: boolean;
  target: string;
  change: (on: boolean, target: string) => void;
}) {
  const known = languages.some(([k]) => k === target);
  return (
    <div className="mt-translate" data-on={on || undefined}>
      <button
        className="icon"
        role="switch"
        aria-checked={on}
        aria-label={pick("实时翻译", "Live translation")}
        title={pick("实时翻译", "Live translation")}
        onClick={() => change(!on, target)}
      >
        <Languages size={17} />
      </button>
      {on && (
        <select
          aria-label={pick("翻译为", "Translate to")}
          value={target}
          onChange={(e) => change(true, e.target.value)}
        >
          {!known && <option value={target}>{target}</option>}
          {languages.map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

/** Time, mark, pause, end: the same in the page and in the floating window. */
export function Transport({ live, size = 18 }: { live: Live; size?: number }) {
  const [marked, mark] = useState(0);
  return (
    <div className="mt-transport">
      <button
        className="icon mt-mark"
        title={pick("标重点", "Mark this moment")}
        onClick={() => {
          controls.mark();
          mark((n) => n + 1);
        }}
      >
        <Highlighter size={size} />
        {marked > 0 && <i key={marked} aria-hidden />}
      </button>
      <button
        className="icon"
        title={live.paused ? pick("继续", "Resume") : pick("暂停", "Pause")}
        onClick={() => controls.pause()}
      >
        {live.paused ? <Play size={size} /> : <Pause size={size} />}
      </button>
      <Sure
        className="icon mt-end"
        ask={pick("结束", "End")}
        title={pick("结束录音", "End recording")}
        onSure={() => controls.end()}
      >
        <Square size={size - 4} fill="currentColor" />
      </Sure>
    </div>
  );
}

/** What has been said, with the sentence still being spoken at the end. */
export function Captions({
  live,
  notes = [],
  plain,
}: {
  live: Live;
  notes?: Meeting["notes"];
  /** Without names and tools, for the floating window. */
  plain?: boolean;
}) {
  const last = live.lines.at(-1);
  const follow = useFollow(
    [last?.id, last?.translation, live.partial, notes.length].join("|"),
  );
  // The floating window only holds the latest lines, so count from the one seen.
  const seen = useRef(last?.id);
  if (!follow.away) seen.current = last?.id;
  const fresh =
    live.lines.length - 1 - live.lines.findIndex((l) => l.id === seen.current);
  const turns = useMemo(() => turnsOf(live.lines), [live.lines]);
  const people = useMemo(() => speakersOf(live), [live.speakers, live.lines]);
  const star = (id: string) => controls.mark(id);
  const spoken: { at: number; view: ReactNode }[] = turns.map((turn) => {
    const who = people.find((s) => s.key === turn.speaker);
    return {
      at: turn.lines[0].at,
      view: (
        <section
          className="mt-turn"
          key={turn.lines[0].id}
          data-tint={who?.tint ?? 0}
        >
          <h3>
            <i aria-hidden />
            {speakerName(live.speakers, turn.speaker)}
          </h3>
          {turn.lines.map((line) => (
            <LineRow
              key={line.id}
              line={line}
              translated={live.translate}
              star={star}
            />
          ))}
        </section>
      ),
    };
  });
  const jotted = notes.map((n) => ({
    at: n.at,
    view: (
      <p className="mt-jot" key={n.id}>
        <StickyNote size={13} />
        {n.text}
      </p>
    ),
  }));
  return (
    <div className={"mt-captions" + (plain ? " plain" : "")}>
      <div
        className="mt-scroll"
        ref={follow.box}
        tabIndex={0}
        role="log"
        aria-label={pick("实时转写", "Live transcript")}
      >
        {[...spoken, ...jotted].sort((a, b) => a.at - b.at).map((x) => x.view)}
        {live.partial ? (
          <p className="mt-partial">{live.partial}</p>
        ) : (
          !live.lines.length && (
            <p className="mt-hush" data-paused={live.paused || undefined}>
              {live.paused
                ? pick("已暂停", "Paused")
                : pick("正在听", "Listening")}
            </p>
          )
        )}
      </div>
      <Back
        show={follow.away}
        label={
          fresh > 0
            ? pick(`${fresh} 句新内容`, `${fresh} new`)
            : pick("回到最新", "Latest")
        }
        onClick={follow.back}
      />
    </div>
  );
}

export function LivePage({
  live,
  row,
  rename,
}: {
  live: Live;
  row?: Meeting;
  rename: (title: string) => void;
}) {
  const title = useDraft(row?.title ?? live.title, rename);
  const [note, write] = useState("");
  const [saved, save] = useState(0);
  const untranslated =
    live.translate &&
    live.lines.slice(0, -3).some((l) => l.target && !l.translation);
  function jot() {
    if (!note.trim()) return;
    controls.note(note.trim());
    write("");
    save((n) => n + 1);
  }
  return (
    <div className="mt-live" data-paused={live.paused || undefined}>
      <header className="mt-live-head">
        <b className="mt-rec" aria-hidden />
        <input
          className="mt-title"
          aria-label={pick("会议标题", "Meeting title")}
          placeholder={nameless()}
          value={title.text}
          onChange={(e) => title.set(e.target.value)}
          onBlur={title.commit}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing)
              e.currentTarget.blur();
          }}
        />
        {untranslated && (
          <button
            className="subtle"
            onClick={() => controls.retryTranslation(live.id)}
          >
            {pick("重试翻译", "Retry translation")}
          </button>
        )}
        <Translate
          on={live.translate}
          target={live.target}
          change={controls.translate}
        />
        <button
          className="icon"
          title={pick("悬浮窗", "Floating window")}
          onClick={() => controls.float()}
        >
          <PictureInPicture2 size={17} />
        </button>
      </header>
      <Captions live={live} notes={row?.notes} />
      <form
        className="mt-note-box"
        onSubmit={(e) => {
          e.preventDefault();
          jot();
        }}
      >
        <StickyNote size={15} aria-hidden />
        <input
          aria-label={pick("个人笔记", "Personal note")}
          placeholder={pick("记一笔", "Jot a note")}
          value={note}
          onChange={(e) => write(e.target.value)}
        />
        {saved > 0 && !note && (
          <Check
            key={saved}
            className="mt-saved"
            size={16}
            aria-label={pick("已保存", "Saved")}
          />
        )}
      </form>
      <footer className="mt-deck">
        <time role="timer">{clock(live.duration)}</time>
        <Wave live={live} height={44} />
        <Transport live={live} size={20} />
      </footer>
    </div>
  );
}

/** An icon that fills and ripples with what it hears. */
function Ear({
  level,
  on,
  children,
}: {
  level: number;
  on: boolean;
  children: ReactNode;
}) {
  const loud = on ? Math.min(1, Math.sqrt(Math.max(0, level))) : 0;
  return (
    <span
      className="mt-ear"
      style={{ "--loud": loud } as React.CSSProperties}
      aria-hidden
    >
      {children}
    </span>
  );
}

export type Prefill = { title?: string; eventId?: string };
export function Setup({
  p,
  state,
  setup,
  prefill,
}: {
  p: Props;
  state: MeetingState;
  setup: () => void;
  prefill?: Prefill;
}) {
  const { devices, preview, model, starting } = state;
  const saved = meetingSettings(p.data);
  const ready = aiReady(p.data);
  const [chosen, choose] = useState<Mode>();
  const mode = chosen ?? (devices.system ? "online" : "room");
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [title, name] = useState(prefill?.title ?? "");
  const [eventId, tie] = useState(prefill?.eventId);
  const today = localDay(p.now);
  const events = useMemo(
    () =>
      occurrences(p.data.schedule, today, today)
        .filter((o) => o.entry.kind === "event")
        .map((o) => ({ id: o.entry.id, title: o.title, time: o.time })),
    [p.data.schedule, today],
  );
  const online = mode === "online";
  const options = {
    mode,
    input: input || undefined,
    output: (online && output) || undefined,
  };
  useEffect(() => controls.refresh(), []);
  useEffect(() => {
    if (!ready || starting) return;
    controls.preview(options);
  }, [ready, model.status, mode, input, output]);
  useEffect(() => () => controls.preview(), []);
  const able = model.status === "ready";
  const modes = [
    {
      key: "online" as const,
      name: pick("线上会议", "Online"),
      hint: devices.system
        ? pick("麦克风和系统声音", "Microphone and system sound")
        : pick("此设备无法录制系统声音", "System sound isn’t available here"),
      ears: (
        <>
          <Ear level={preview.level} on={online}>
            <Mic size={21} />
          </Ear>
          <Ear level={preview.outputLevel} on={online}>
            <Volume2 size={21} />
          </Ear>
        </>
      ),
    },
    {
      key: "room" as const,
      name: pick("线下会议", "In person"),
      hint: pick("麦克风", "Microphone"),
      ears: (
        <Ear level={preview.level} on={!online}>
          <Users size={21} />
        </Ear>
      ),
    },
  ];
  return (
    <div className="mt-setup">
      <input
        className="mt-title"
        aria-label={pick("会议标题", "Meeting title")}
        placeholder={pick("会议标题", "Meeting title")}
        value={title}
        onChange={(e) => name(e.target.value)}
      />
      {events.length > 0 && (
        <div
          className="mt-events"
          role="group"
          aria-label={pick("关联今天的日程", "Link today’s event")}
        >
          {events.map((e) => (
            <button
              key={e.id}
              className="chip"
              aria-pressed={eventId === e.id}
              onClick={() => {
                const before = events.find((x) => x.id === eventId);
                if (eventId === e.id) return tie(undefined);
                tie(e.id);
                if (!title.trim() || title === before?.title) name(e.title);
              }}
            >
              <CalendarDays size={14} />
              {e.time && <time>{e.time}</time>}
              <span>{e.title}</span>
            </button>
          ))}
        </div>
      )}
      <div
        className="mt-modes"
        role="radiogroup"
        aria-label={pick("会议方式", "Meeting type")}
      >
        {modes.map((m) => (
          <button
            key={m.key}
            role="radio"
            aria-checked={mode === m.key}
            disabled={m.key === "online" && !devices.system}
            onClick={() => choose(m.key)}
          >
            <span className="mt-ears">{m.ears}</span>
            <strong>{m.name}</strong>
            <small>{m.hint}</small>
          </button>
        ))}
      </div>
      <div className="mt-devices">
        <label>
          <Mic size={15} aria-hidden />
          <select
            className="field"
            aria-label={pick("麦克风", "Microphone")}
            value={input}
            onChange={(e) => setInput(e.target.value)}
          >
            <option value="">{pick("默认麦克风", "Default microphone")}</option>
            {devices.inputs.map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
        </label>
        {online && (
          <label>
            <Volume2 size={15} aria-hidden />
            <select
              className="field"
              aria-label={pick("系统声音", "System sound")}
              value={output}
              onChange={(e) => setOutput(e.target.value)}
            >
              <option value="">{pick("默认输出", "Default output")}</option>
              {devices.outputs.map((d) => (
                <option key={d}>{d}</option>
              ))}
            </select>
          </label>
        )}
        <Translate
          on={saved.translate}
          target={saved.target}
          change={(translate, target) =>
            setMeeting(p.update, { translate, target })
          }
        />
      </div>
      {!ready ? (
        <button className="primary mt-go" onClick={setup}>
          <Plus size={18} />
          {pick("配置 AI 服务", "Set up an AI service")}
        </button>
      ) : able ? (
        <button
          className="primary mt-go"
          disabled={starting}
          aria-busy={starting}
          onClick={() =>
            controls.start({
              ...options,
              eventId,
              title: title.trim() || undefined,
            })
          }
        >
          <i className="mt-dot" aria-hidden />
          {starting
            ? pick("正在启动", "Starting")
            : pick("开始录音", "Start recording")}
        </button>
      ) : (
        <div className="prefs-group">
          <ModelRow blocked />
        </div>
      )}
    </div>
  );
}
