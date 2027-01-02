import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowUp,
  ArrowUpRight,
  CalendarDays,
  Check,
  Copy,
  Eye,
  Highlighter,
  Languages,
  Link2,
  Pause,
  PenLine,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { Marker, Modal } from "./Content";
import { DateField } from "./DateTime";
import { pick, t } from "./i18n";
import {
  Back,
  clock,
  lasted,
  LineRow,
  nameless,
  speakerName,
  SpeakerPop,
  speakersOf,
  Sure,
  turnsOf,
  useDraft,
  useFollow,
  type Turn,
} from "./MeetingBits";
import { Cited } from "./MeetingText";
import { aiReady } from "./MeetingLive";
import { meetingSettings } from "./MeetingSettings";
import { controls } from "./meetings";
import type { Action, Meeting, MeetingState } from "./meetingTypes";
import {
  areas,
  localDay,
  monthDay,
  time,
  uid,
  type Area,
  type Props,
  type Task,
} from "./model";
import { currentSlot } from "./planner";
import { Priority } from "./Priority";
import { dayLabel, daysBetween } from "./when";
import "./ai/ai.css";
import "./sheet.css";

type Change = (fn: (m: Meeting) => void) => void;

function CopyButton({ text, label }: { text: () => string; label: string }) {
  const [copied, mark] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => mark(false), 1400);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      className="icon"
      title={label}
      onClick={() =>
        void navigator.clipboard.writeText(text()).then(
          () => mark(true),
          () => {},
        )
      }
    >
      {copied ? <Check size={16} /> : <Copy size={16} />}
    </button>
  );
}

/** What a tab offers sits beside the tabs, clear of its text. */
function Tools({
  slot,
  children,
}: {
  slot: HTMLElement | null;
  children: ReactNode;
}) {
  return slot && createPortal(children, slot);
}

function EventLink({ p, m, change }: { p: Props; m: Meeting; change: Change }) {
  const [show, toggle] = useState(false);
  const [q, filter] = useState("");
  const day = localDay(m.created);
  const linked = p.data.schedule.find((e) => e.id === m.eventId && !e.deleted);
  const title = pick("关联日程", "Link an event");
  const rows = useMemo(
    () =>
      !show
        ? []
        : p.data.schedule
            .filter((e) => !e.deleted && e.kind === "event")
            .map((e) => ({ e, slot: currentSlot(e) }))
            .filter(({ slot }) =>
              slot.title.toLowerCase().includes(q.trim().toLowerCase()),
            )
            // The closest day first.
            .sort(
              (a, b) =>
                Math.abs(daysBetween(day, a.slot.day)) -
                Math.abs(daysBetween(day, b.slot.day)),
            )
            .slice(0, 60),
    [show, q, p.data.schedule, day],
  );
  return (
    <>
      {linked ? (
        <span className="mt-link">
          <button onClick={() => p.go("calendar", linked.id)}>
            <CalendarDays size={14} />
            <span>{currentSlot(linked).title}</span>
          </button>
          <button
            title={pick("取消关联", "Unlink")}
            onClick={() => change((x) => void delete x.eventId)}
          >
            <X size={13} />
          </button>
        </span>
      ) : (
        <button
          className="mt-link"
          title={title}
          onClick={() => {
            filter("");
            toggle(true);
          }}
        >
          <Link2 size={14} />
          {pick("日程", "Event")}
        </button>
      )}
      {show && (
        <Modal title={title} close={() => toggle(false)}>
          <input
            className="field"
            data-focus
            aria-label={title}
            placeholder={t("搜索")}
            value={q}
            onChange={(e) => filter(e.target.value)}
          />
          <div className="results">
            {rows.map(({ e, slot }) => (
              <button
                className="result"
                key={e.id}
                onClick={() => {
                  change((x) => void (x.eventId = e.id));
                  toggle(false);
                }}
              >
                <CalendarDays size={16} />
                <span>{slot.title}</span>
                <small>
                  {dayLabel(slot.day, p.now)} {slot.time}
                </small>
              </button>
            ))}
            {!rows.length && <small>{t("没有匹配项")}</small>}
          </div>
        </Modal>
      )}
    </>
  );
}

type Pick = {
  title: string;
  area: Area;
  priority: Task["priority"];
  due: string;
};
function Actions({
  p,
  m,
  change,
  jump,
  failed,
}: {
  p: Props;
  m: Meeting;
  change: Change;
  jump: (at: number) => void;
  failed: boolean;
}) {
  const [picked, choose] = useState<Record<string, Pick>>({});
  const [sending, send] = useState<string[]>([]);
  const taskOf = (a: Action) =>
    a.taskId
      ? p.data.tasks.find((x) => x.id === a.taskId && !x.deleted)
      : undefined;
  const open = m.actions.filter((a) => !taskOf(a));
  const chosen = open.filter((a) => picked[a.id]);
  const waiting = sending.some((id) => open.some((a) => a.id === id));
  // Created, refused or never answered: the button comes back either way.
  useEffect(() => {
    if (!sending.length) return;
    if (!waiting || failed) {
      if (!failed) choose({});
      return send([]);
    }
    const timer = setTimeout(() => send([]), 8000);
    return () => clearTimeout(timer);
  }, [sending, waiting, failed]);
  if (!m.actions.length) return null;
  const draft = (a: Action): Pick => ({
    title: a.title,
    area: "work",
    priority: 2,
    due: a.due ?? "",
  });
  const edit = (id: string, patch: Partial<Pick>) =>
    choose((all) => ({ ...all, [id]: { ...all[id], ...patch } }));
  function create() {
    const rows = chosen.map((a) => ({
      id: a.id,
      ...picked[a.id],
      title: picked[a.id].title.trim(),
      due: picked[a.id].due || undefined,
    }));
    const stale = chosen.filter((a) => a.taskId).map((a) => a.id);
    // Its task is gone, so the old link gives way to a new one.
    if (stale.length)
      change((x) => {
        for (const a of x.actions) if (stale.includes(a.id)) delete a.taskId;
      });
    send(rows.map((r) => r.id));
    controls.tasks(m.id, rows);
  }
  const ready =
    chosen.length > 0 && chosen.every((a) => picked[a.id].title.trim());
  return (
    <section className="mt-actions" aria-label={pick("行动项", "Action items")}>
      <header>
        <h3>{pick("行动项", "Action items")}</h3>
        {open.length > 1 && (
          <button
            className="mt-all"
            onClick={() =>
              choose(
                chosen.length === open.length
                  ? {}
                  : Object.fromEntries(
                      open.map((a) => [a.id, picked[a.id] ?? draft(a)]),
                    ),
              )
            }
          >
            {chosen.length === open.length
              ? pick("取消全选", "Clear")
              : pick("全选", "Select all")}
          </button>
        )}
        {chosen.length > 0 && (
          <button
            className="primary"
            disabled={!ready || waiting}
            aria-busy={waiting}
            onClick={create}
          >
            {pick(
              `创建 ${chosen.length} 个任务`,
              `Create ${chosen.length} ${chosen.length === 1 ? "task" : "tasks"}`,
            )}
          </button>
        )}
      </header>
      <ul>
        {m.actions.map((a) => {
          const task = taskOf(a);
          const row = !task && picked[a.id];
          return (
            <li key={a.id} data-on={!!row || undefined}>
              {task ? (
                <Check
                  className="mt-made"
                  size={16}
                  aria-label={pick("已创建任务", "Task created")}
                />
              ) : (
                <input
                  type="checkbox"
                  aria-label={a.title}
                  checked={!!row}
                  disabled={waiting}
                  onChange={() =>
                    choose(({ [a.id]: old, ...rest }) =>
                      old ? rest : { ...rest, [a.id]: draft(a) },
                    )
                  }
                />
              )}
              <div>
                {row ? (
                  <input
                    className="mt-action-name"
                    aria-label={t("任务名称")}
                    value={row.title}
                    onChange={(e) => edit(a.id, { title: e.target.value })}
                  />
                ) : task ? (
                  <button
                    className="mt-task"
                    title={pick("打开任务", "Open task")}
                    onClick={() => p.openTask(task.id)}
                  >
                    <span className={task.stage === "done" ? "finished" : ""}>
                      {task.title}
                    </span>
                    <ArrowUpRight size={14} />
                  </button>
                ) : (
                  <span>{a.title}</span>
                )}
                {row && (
                  <div className="mt-fields">
                    <div className="tabbed" role="group" aria-label={t("区域")}>
                      {(Object.keys(areas) as Area[]).map((k) => (
                        <button
                          key={k}
                          aria-pressed={row.area === k}
                          onClick={() => edit(a.id, { area: k })}
                        >
                          {t(areas[k])}
                        </button>
                      ))}
                    </div>
                    <Priority
                      value={row.priority}
                      change={(priority) => edit(a.id, { priority })}
                    />
                    <DateField
                      label={pick("到期日期", "Due date")}
                      value={row.due}
                      onChange={(due) => edit(a.id, { due })}
                    />
                  </div>
                )}
              </div>
              {a.owner && <small>{a.owner}</small>}
              {a.due && !row && !task && (
                <small>{dayLabel(a.due, p.now)}</small>
              )}
              {a.at !== undefined && (
                <button className="mt-cite" onClick={() => jump(a.at!)}>
                  {clock(a.at)}
                </button>
              )}
              {task ? (
                <i className="mt-gap" />
              ) : (
                <button
                  className="icon"
                  title={pick("移除", "Remove")}
                  onClick={() =>
                    change(
                      (x) =>
                        void (x.actions = x.actions.filter(
                          (y) => y.id !== a.id,
                        )),
                    )
                  }
                >
                  <X size={14} />
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Minutes({
  p,
  m,
  state,
  change,
  jump,
  setup,
  needle,
  slot,
}: {
  p: Props;
  m: Meeting;
  state: MeetingState;
  change: Change;
  jump: (at: number) => void;
  setup: () => void;
  needle: string;
  slot: HTMLElement | null;
}) {
  const [editing, edit] = useState(false);
  const draft = useDraft(m.summary, (next) =>
    change((x) => void (x.summary = next)),
  );
  const field = useRef<HTMLTextAreaElement>(null);
  const phase = state.busy[m.id];
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = el.scrollHeight + "px";
  }, [editing, draft.text]);
  useEffect(() => {
    if (phase) edit(false);
  }, [phase]);
  const again = () => (aiReady(p.data) ? controls.summarize(m.id) : setup());
  return (
    <div className="mt-scroll mt-minutes">
      <Tools slot={slot}>
        {phase && (
          <span className="ai-think live mt-phase" role="status">
            <Sparkles size={15} />
            <span>{phase}</span>
          </span>
        )}
        {!phase && m.summary && (
          <>
            <CopyButton
              label={pick("复制纪要", "Copy minutes")}
              text={() => draft.text}
            />
            <Sure
              ask={pick("覆盖当前纪要", "Replace these minutes")}
              title={pick("重新生成", "Write again")}
              onSure={again}
            >
              <RefreshCw size={16} />
            </Sure>
            <button
              className="icon"
              aria-pressed={editing}
              title={
                editing
                  ? pick("预览", "Preview")
                  : pick("编辑纪要", "Edit minutes")
              }
              onClick={() => {
                draft.commit();
                edit(!editing);
              }}
            >
              {editing ? <Eye size={17} /> : <PenLine size={16} />}
            </button>
          </>
        )}
      </Tools>
      {editing ? (
        <textarea
          ref={field}
          className="mt-editor"
          autoFocus
          aria-label={pick("会议纪要", "Minutes")}
          value={draft.text}
          onChange={(e) => draft.set(e.target.value)}
          onBlur={draft.commit}
        />
      ) : m.summary ? (
        <div key={phase ? "old" : "new"} data-stale={!!phase || undefined}>
          <Cited body={m.summary} jump={jump} needle={needle} />
        </div>
      ) : phase ? (
        <div className="mt-writing" aria-hidden>
          <i />
          <i />
          <i />
          <i />
        </div>
      ) : (
        <div className="mt-empty">
          <button
            className="subtle"
            disabled={!m.lines.length && !m.notes.length}
            onClick={again}
          >
            <Sparkles size={16} />
            {m.lines.length || m.notes.length
              ? pick("生成纪要", "Write minutes")
              : pick("没有听到内容", "Nothing was heard")}
          </button>
        </div>
      )}
      <Actions p={p} m={m} change={change} jump={jump} failed={!!state.error} />
    </div>
  );
}

const Passage = memo(function Passage({
  turn,
  name,
  tint,
  current,
  needle,
  translated,
  star,
  seek,
  assign,
  fix,
  open,
}: {
  turn: Turn;
  name: string;
  tint: number;
  current?: string;
  needle: string;
  translated: boolean;
  star: (id: string) => void;
  seek?: (at: number) => void;
  assign: (lines: string[], at: DOMRect) => void;
  fix: (id: string, text: string) => void;
  open: (speaker: string, lines: string[], at: DOMRect) => void;
}) {
  return (
    <section className="mt-turn" data-tint={tint}>
      <h3>
        <button
          title={pick("发言人", "Speaker")}
          onClick={(e) =>
            open(
              turn.speaker,
              turn.lines.map((l) => l.id),
              e.currentTarget.getBoundingClientRect(),
            )
          }
        >
          <i aria-hidden />
          {name}
        </button>
      </h3>
      {turn.lines.map((line) => (
        <LineRow
          key={line.id}
          line={line}
          current={line.id === current}
          needle={needle}
          translated={translated}
          star={star}
          seek={seek}
          assign={assign}
          fix={fix}
        />
      ))}
    </section>
  );
});

function Transcript({
  m,
  state,
  change,
  seek,
  target,
  needle,
  slot,
}: {
  m: Meeting;
  state: MeetingState;
  change: Change;
  seek?: (at: number) => void;
  /** A moment opened from the minutes or an answer. */
  target?: { at: number; turn: number };
  needle: string;
  slot: HTMLElement | null;
}) {
  const [starred, only] = useState(false);
  const [bilingual, both] = useState(true);
  const [pop, show] = useState<{
    at: DOMRect;
    lines: string[];
    speaker?: string;
  }>();
  const people = useMemo(() => speakersOf(m), [m.speakers, m.lines]);
  const turns = useMemo(
    () => turnsOf(starred ? m.lines.filter((l) => l.star) : m.lines),
    [m.lines, starred],
  );
  const playing = state.playing?.id === m.id ? state.playing : undefined;
  const moment = playing?.at ?? target?.at;
  const current = useMemo(
    () =>
      moment === undefined
        ? undefined
        : (m.lines.filter((l) => l.at <= moment + 250).at(-1) ?? m.lines[0])
            ?.id,
    [moment, m.lines],
  );
  const follow = useFollow(current, '[aria-current="true"]');
  const arrived = useRef(0);
  useLayoutEffect(() => {
    if (!target || target.turn === arrived.current) return;
    arrived.current = target.turn;
    only(false);
    follow.back();
  }, [target]);
  useEffect(() => {
    if (needle && !current)
      follow.box.current
        ?.querySelector("mark")
        ?.scrollIntoView({ block: "center" });
  }, [needle]);
  // Handlers stay the same, so playback only redraws the line it reaches.
  const act = useRef({ change, seek });
  act.current = { change, seek };
  const [hands] = useState(() => ({
    star: (id: string) =>
      act.current.change((x) => {
        const line = x.lines.find((l) => l.id === id);
        if (!line) return;
        if (line.star) delete line.star;
        else line.star = true;
      }),
    // The old translation no longer says the same; its language stays known.
    fix: (id: string, text: string) =>
      act.current.change((x) => {
        const line = x.lines.find((l) => l.id === id);
        if (!line) return;
        line.text = text;
        delete line.translation;
      }),
    seek: (at: number) => act.current.seek?.(at),
    assign: (lines: string[], at: DOMRect) => show({ lines, at }),
    open: (speaker: string, lines: string[], at: DOMRect) =>
      show({ speaker, lines, at }),
  }));
  const stars = m.lines.filter((l) => l.star).length;
  const translated = m.lines.some((l) => l.translation);
  const missing = m.lines.some((l) => l.target && !l.translation);
  const text = () =>
    turns
      .map((turn) =>
        [
          `${speakerName(m.speakers, turn.speaker)}  ${clock(turn.lines[0].at)}`,
          ...turn.lines.flatMap((l) =>
            bilingual && l.translation ? [l.text, l.translation] : [l.text],
          ),
        ].join("\n"),
      )
      .join("\n\n");
  return (
    <div className="mt-captions">
      <div className="mt-scroll" ref={follow.box} tabIndex={0}>
        <Tools slot={slot}>
          {missing && !state.busy[m.id] && (
            <button
              className="subtle"
              onClick={() => controls.retryTranslation(m.id)}
            >
              <RefreshCw size={14} />
              {pick("补全翻译", "Finish translation")}
            </button>
          )}
          {stars > 0 && (
            <button
              className="chip"
              aria-pressed={starred}
              title={pick("只看重点", "Marked only")}
              onClick={() => only(!starred)}
            >
              <Highlighter size={14} />
              {stars}
            </button>
          )}
          {translated && (
            <button
              className="icon"
              aria-pressed={bilingual}
              title={pick("显示翻译", "Show translation")}
              onClick={() => both(!bilingual)}
            >
              <Languages size={16} />
            </button>
          )}
          {m.lines.length > 0 && (
            <CopyButton
              label={pick("复制逐字稿", "Copy transcript")}
              text={text}
            />
          )}
        </Tools>
        {turns.map((turn) => {
          const who = people.find((s) => s.key === turn.speaker)!;
          return (
            <Passage
              key={turn.lines[0].id}
              turn={turn}
              name={who.name}
              tint={who.tint}
              current={
                turn.lines.some((l) => l.id === current) ? current : undefined
              }
              needle={needle}
              translated={bilingual}
              star={hands.star}
              seek={seek && hands.seek}
              assign={hands.assign}
              fix={hands.fix}
              open={hands.open}
            />
          );
        })}
        {!m.lines.length && (
          <p className="mt-hush still">
            {pick("没有听到内容", "Nothing was heard")}
          </p>
        )}
      </div>
      <Back
        show={follow.away && !!playing}
        label={pick("跟随播放", "Follow")}
        onClick={follow.back}
      />
      {pop && (
        <SpeakerPop
          key={pop.lines[0] + (pop.speaker ?? "")}
          at={pop.at}
          speaker={pop.speaker}
          all={people}
          close={() => show(undefined)}
          rename={(key, name) => change((x) => void (x.speakers[key] = name))}
          give={(key) =>
            change((x) => {
              let to = key;
              if (!to) {
                to = uid();
                // The record keeps keys apart; the name can be changed after.
                x.speakers[to] = pick(
                  `发言人 ${people.length + 1}`,
                  `Speaker ${people.length + 1}`,
                );
              }
              for (const l of x.lines)
                if (pop.lines.includes(l.id)) l.speaker = to;
            })
          }
        />
      )}
    </div>
  );
}

function NoteRow({
  note,
  change,
  jump,
}: {
  note: Meeting["notes"][number];
  change: Change;
  jump: (at: number) => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const draft = useDraft(note.text, (text) =>
    change((x) => {
      const row = x.notes.find((n) => n.id === note.id);
      if (row && text.trim()) row.text = text;
    }),
  );
  useLayoutEffect(() => {
    const el = field.current!;
    el.style.height = "auto";
    el.style.height = el.scrollHeight + "px";
  }, [draft.text]);
  return (
    <li>
      <button className="mt-cite" onClick={() => jump(note.at)}>
        {clock(note.at)}
      </button>
      <textarea
        ref={field}
        rows={1}
        aria-label={pick("个人笔记", "Personal note")}
        value={draft.text}
        onChange={(e) => draft.set(e.target.value)}
        onBlur={draft.commit}
      />
      <button
        className="icon"
        title={pick("删除笔记", "Delete note")}
        onClick={() =>
          change(
            (x) => void (x.notes = x.notes.filter((n) => n.id !== note.id)),
          )
        }
      >
        <X size={14} />
      </button>
    </li>
  );
}
function Notes({
  m,
  at,
  change,
  jump,
}: {
  m: Meeting;
  at: number;
  change: Change;
  jump: (at: number) => void;
}) {
  const [text, write] = useState("");
  const rows = [...m.notes].sort((a, b) => a.at - b.at);
  return (
    <div className="mt-scroll mt-notes">
      <form
        className="mt-note-box"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          change(
            (x) => void x.notes.push({ id: uid(), at, text: text.trim() }),
          );
          write("");
        }}
      >
        <span className="mt-at">{clock(at)}</span>
        <input
          aria-label={pick("新笔记", "New note")}
          placeholder={pick("记一笔", "Jot a note")}
          value={text}
          onChange={(e) => write(e.target.value)}
        />
        <button
          className="icon"
          title={pick("添加", "Add")}
          disabled={!text.trim()}
        >
          <Plus size={17} />
        </button>
      </form>
      <ul>
        {rows.map((note) => (
          <NoteRow key={note.id} note={note} change={change} jump={jump} />
        ))}
      </ul>
    </div>
  );
}

function AskTab({
  p,
  m,
  state,
  jump,
  setup,
}: {
  p: Props;
  m: Meeting;
  state: MeetingState;
  jump: (at: number) => void;
  setup: () => void;
}) {
  const [text, write] = useState("");
  const talk = state.chat[m.id] ?? [];
  const last = talk.at(-1);
  const waiting = last?.role === "user" && !state.error;
  const follow = useFollow(talk.length + "|" + last?.text.length);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => controls.loadChat(m.id), [m.id]);
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = el.scrollHeight + "px";
  }, [text]);
  // A question that failed is taken back; its words return to the box.
  const asked = useRef<{ text: string; after: number }>(undefined);
  useEffect(() => {
    const sent = asked.current;
    if (!sent || (talk.length <= sent.after && !state.error)) return;
    if (talk.length === sent.after + 1) return;
    asked.current = undefined;
    if (talk.length <= sent.after) write((now) => now || sent.text);
  }, [talk.length, state.error]);
  function ask() {
    if (!text.trim() || waiting) return;
    asked.current = { text: text.trim(), after: talk.length };
    controls.ask(m.id, text.trim());
    write("");
    follow.back();
  }
  return (
    <div className="mt-captions mt-ask">
      <div className="mt-scroll" ref={follow.box} tabIndex={0}>
        {talk.map((msg, i) =>
          msg.role === "user" ? (
            <div className="ai-user" key={i}>
              <div className="ai-bubble">{msg.text}</div>
            </div>
          ) : (
            <div className="ai-reply" key={i}>
              <Cited body={msg.text} jump={jump} />
            </div>
          ),
        )}
        {waiting && (
          <div className="mt-dots" role="status" aria-label={t("思考中")}>
            <i />
            <i />
            <i />
          </div>
        )}
        {!talk.length && (
          <div className="ai-blank" aria-hidden>
            <Sparkles />
          </div>
        )}
      </div>
      <Back
        show={follow.away}
        label={pick("回到最新", "Latest")}
        onClick={follow.back}
      />
      {aiReady(p.data, "chat") ? (
        <form
          className="ai-compose mt-compose"
          onSubmit={(e) => {
            e.preventDefault();
            ask();
          }}
        >
          <textarea
            ref={field}
            rows={1}
            aria-label={pick("问这场会议", "Ask about this meeting")}
            placeholder={pick("问这场会议", "Ask about this meeting")}
            value={text}
            onChange={(e) => write(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key !== "Enter" ||
                e.shiftKey ||
                e.nativeEvent.isComposing ||
                e.keyCode === 229
              )
                return;
              e.preventDefault();
              ask();
            }}
          />
          <button
            className="primary ai-send"
            disabled={!text.trim() || waiting}
            aria-label={pick("发送", "Send")}
          >
            <ArrowUp size={18} />
          </button>
        </form>
      ) : (
        <button className="subtle mt-setup-ai" onClick={setup}>
          {pick("配置 AI 服务", "Set up an AI service")}
        </button>
      )}
    </div>
  );
}

const rates = [1, 1.25, 1.5, 2, 0.75];
function Player({
  m,
  state,
  rate,
  setRate,
  kept,
}: {
  m: Meeting;
  state: MeetingState;
  rate: number;
  setRate: (n: number) => void;
  kept: string;
}) {
  const playing = state.playing?.id === m.id ? state.playing : undefined;
  const moving = !!playing && !playing.paused;
  // Nothing plays over a recording in progress.
  const taken = !!state.live;
  const [held, hold] = useState<number>();
  const at = Math.min(m.duration, held ?? playing?.at ?? 0);
  const share = (n: number) =>
    m.duration ? Math.min(100, (n / m.duration) * 100) + "%" : "0%";
  function release() {
    if (held === undefined) return;
    controls.play(m.id, held, rate);
    hold(undefined);
  }
  return (
    <footer
      className="mt-player"
      aria-label={pick("录音回放", "Recording")}
      data-playing={moving || undefined}
    >
      <button
        className="primary mt-play"
        disabled={taken}
        title={moving ? pick("暂停", "Pause") : pick("播放", "Play")}
        onClick={() =>
          moving
            ? controls.pausePlayback()
            : controls.play(m.id, playing ? undefined : 0, rate)
        }
      >
        {moving ? (
          <Pause size={17} fill="currentColor" />
        ) : (
          <Play size={17} fill="currentColor" />
        )}
      </button>
      <time>{clock(at)}</time>
      <div
        className="mt-track"
        style={{ "--at": share(at) } as React.CSSProperties}
      >
        {m.lines
          .filter((l) => l.star)
          .map((l) => (
            <i key={l.id} style={{ left: share(l.at) }} aria-hidden />
          ))}
        <input
          type="range"
          disabled={taken}
          min={0}
          max={Math.max(1, m.duration)}
          step={1000}
          value={at}
          aria-label={pick("播放位置", "Position")}
          aria-valuetext={clock(at)}
          onChange={(e) => hold(+e.target.value)}
          onPointerUp={release}
          onKeyUp={release}
          onBlur={release}
        />
      </div>
      <time>{clock(m.duration)}</time>
      <button
        className="mt-rate"
        title={pick("播放速度", "Playback speed")}
        onClick={() => {
          const next = rates[(rates.indexOf(rate) + 1) % rates.length];
          setRate(next);
          if (moving) controls.play(m.id, undefined, next);
        }}
      >
        {rate}×
      </button>
      <Sure
        ask={pick("删除录音", "Delete recording")}
        title={pick("删除录音", "Delete recording") + kept}
        aria-label={pick("删除录音", "Delete recording")}
        disabled={taken}
        onSure={() => controls.deleteAudio(m.id)}
      >
        <Trash2 size={16} />
      </Sure>
    </footer>
  );
}

type Tab = "minutes" | "transcript" | "notes" | "ask";
export function MeetingDetail({
  p,
  m,
  state,
  needle,
  remove,
  setup,
}: {
  p: Props;
  m: Meeting;
  state: MeetingState;
  needle: string;
  remove: () => void;
  setup: () => void;
}) {
  const busy = state.busy[m.id];
  // A search opens where the words are.
  const [tab, go] = useState<Tab>(() => {
    const has = (s: string) => s.toLowerCase().includes(needle);
    if (needle && !has(m.summary)) {
      if (m.lines.some((l) => has(l.text) || has(l.translation ?? "")))
        return "transcript";
      if (m.notes.some((n) => has(n.text))) return "notes";
    }
    return m.summary || m.actions.length || busy || !m.lines.length
      ? "minutes"
      : "transcript";
  });
  const [target, aim] = useState<{ at: number; turn: number }>();
  const [slot, place] = useState<HTMLElement | null>(null);
  const [rate, setRate] = useState(state.playing?.rate || 1);
  const audio = state.audio.includes(m.id);
  const change: Change = (fn) =>
    p.update((d) => {
      const row = d.meetings.find((x) => x.id === m.id);
      if (!row) return;
      fn(row);
      row.updated = Date.now();
    });
  const title = useDraft(m.title, (next) =>
    change((x) => void (x.title = next.trim())),
  );
  const seek =
    audio && !state.live
      ? (at: number) => controls.play(m.id, at, rate)
      : undefined;
  function jump(at: number) {
    go("transcript");
    aim((old) => ({ at, turn: (old?.turn ?? 0) + 1 }));
    seek?.(at);
  }
  const tabs = [
    ["minutes", pick("纪要", "Minutes")],
    ["transcript", pick("逐字稿", "Transcript")],
    ["notes", pick("笔记", "Notes")],
    ["ask", pick("追问", "Ask")],
  ] as const;
  const days = meetingSettings(p.data).retention;
  const kept = days
    ? pick("，保留到 ", ". Kept until ") +
      monthDay(m.created + days * 86400000, p.now)
    : "";
  return (
    <article className="mt-detail">
      <header className="mt-head">
        <div className="mt-head-row">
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
          <button
            className="icon"
            title={t("移至回收站")}
            disabled={!!busy}
            onClick={remove}
          >
            <Trash2 size={17} />
          </button>
        </div>
        <div className="mt-facts">
          <time dateTime={new Date(m.created).toISOString()}>
            {dayLabel(localDay(m.created), p.now)} {time(m.created)}
          </time>
          <span>{lasted(m.duration)}</span>
          <span>
            {m.mode === "online"
              ? pick("线上", "Online")
              : pick("线下", "In person")}
          </span>
          <EventLink p={p} m={m} change={change} />
        </div>
        <div className="mt-bar">
          <div className="mt-tabs" role="tablist">
            <Marker />
            {tabs.map(([key, name], i) => (
              <button
                key={key}
                role="tab"
                id={"mt-tab-" + key}
                aria-selected={tab === key}
                aria-controls="mt-panel"
                tabIndex={tab === key ? 0 : -1}
                onClick={() => go(key)}
                onKeyDown={(e) => {
                  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
                  if (!step) return;
                  e.preventDefault();
                  const to = tabs[(i + step + tabs.length) % tabs.length][0];
                  go(to);
                  document.getElementById("mt-tab-" + to)?.focus();
                }}
              >
                {name}
                {key === "notes" && m.notes.length > 0 && (
                  <small>{m.notes.length}</small>
                )}
              </button>
            ))}
          </div>
          <div className="mt-tools" ref={place} />
        </div>
      </header>
      <div
        className="mt-panel"
        id="mt-panel"
        role="tabpanel"
        aria-labelledby={"mt-tab-" + tab}
        key={tab}
      >
        {tab === "minutes" ? (
          <Minutes
            p={p}
            m={m}
            state={state}
            change={change}
            jump={jump}
            setup={setup}
            needle={needle}
            slot={slot}
          />
        ) : tab === "transcript" ? (
          <Transcript
            m={m}
            state={state}
            change={change}
            seek={seek}
            target={target}
            needle={needle}
            slot={slot}
          />
        ) : tab === "notes" ? (
          <Notes
            m={m}
            at={state.playing?.id === m.id ? state.playing.at : m.duration}
            change={change}
            jump={jump}
          />
        ) : (
          <AskTab p={p} m={m} state={state} jump={jump} setup={setup} />
        )}
      </div>
      {audio && (
        <Player m={m} state={state} rate={rate} setRate={setRate} kept={kept} />
      )}
    </article>
  );
}
