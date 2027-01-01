import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowDown,
  Check,
  Highlighter,
  PenLine,
  Plus,
  UserRound,
} from "lucide-react";
import { pick } from "./i18n";
import type { Live, Line, Meeting } from "./meetingTypes";
import "./meetings.css";

const pad = (n: number) => String(n).padStart(2, "0");
/** 2:05, or 1:02:05 past the hour. */
export function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const rest = pad(Math.floor((s % 3600) / 60)) + ":" + pad(s % 60);
  return h ? h + ":" + rest : rest;
}
export function lasted(ms: number) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return pick("不到 1 分钟", "Under 1 min");
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h && pick(h + " 小时", h + " hr"), m && pick(m + " 分钟", m + " min")]
    .filter(Boolean)
    .join(" ");
}
export const languages = [
  ["zh", "中文"],
  ["en", "English"],
  ["Japanese", "日本語"],
  ["Korean", "한국어"],
  ["French", "Français"],
  ["German", "Deutsch"],
  ["Spanish", "Español"],
] as const;
export const nameless = () => pick("未命名会议", "Untitled meeting");
export const speakerName = (speakers: Record<string, string>, key: string) =>
  speakers[key]?.trim() || key || pick("发言人", "Speaker");
const order = (m: Pick<Meeting, "speakers" | "lines">) => [
  ...new Set([...Object.keys(m.speakers), ...m.lines.map((l) => l.speaker)]),
];
export const speakersOf = (m: Pick<Meeting, "speakers" | "lines">) =>
  order(m).map((key, i) => ({
    key,
    name: speakerName(m.speakers, key),
    tint: i % 6,
  }));

/**
 * What the two sides sound like: the microphone rises above the line, system
 * sound hangs below it. Paused, the trace stands still.
 */
export function Wave({
  live,
  height = 30,
}: {
  live: Pick<Live, "level" | "outputLevel" | "paused" | "mode">;
  height?: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const now = useRef(live);
  now.current = live;
  useEffect(() => {
    const el = ref.current!;
    const pen = el.getContext("2d")!;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const gap = 5;
    const trace: [number, number][] = [];
    let size = [0, 0];
    let shown: [number, number] = [0, 0];
    let last = 0;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      size = [el.clientWidth, el.clientHeight];
      el.width = size[0] * devicePixelRatio;
      el.height = size[1] * devicePixelRatio;
    });
    observer.observe(el);
    function draw(at: number) {
      frame = requestAnimationFrame(draw);
      const pace = calm ? 400 : 90;
      const { level, outputLevel, paused, mode } = now.current;
      if (at - last >= pace) {
        last = at;
        if (!paused) {
          const room = mode === "room";
          // Quiet speech still has to be seen moving.
          const loud = (n: number) => Math.min(1, Math.sqrt(Math.max(0, n)));
          trace.push([loud(level), loud(room ? level : outputLevel)]);
          if (trace.length > 400) trace.shift();
        }
      }
      const [w, h] = size;
      const style = getComputedStyle(el);
      const mine = style.getPropertyValue("--wave-in");
      const theirs = style.getPropertyValue("--wave-out");
      pen.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
      pen.clearRect(0, 0, w, h);
      pen.lineCap = "round";
      pen.lineWidth = 2.5;
      const mid = h / 2;
      const slide = paused || calm ? 0 : ((at - last) / pace) * gap;
      for (let i = 0; i * gap < w + gap; i++) {
        const x = w - 2 - i * gap - slide + gap;
        const [up, down] = trace[trace.length - 1 - i] ?? [0, 0];
        if (i === 0) shown = [up, down];
        const grow = i === 0 && !calm && !paused ? (at - last) / pace : 1;
        pen.globalAlpha = (paused ? 0.4 : 1) * Math.min(1, (x + 8) / 40);
        const reach = mid - 2;
        for (const [n, color, sign] of [
          [i ? up : shown[0] * grow, mine, -1],
          [i ? down : shown[1] * grow, theirs, 1],
        ] as const) {
          pen.strokeStyle = color;
          pen.beginPath();
          pen.moveTo(x, mid + sign * 0.5);
          pen.lineTo(x, mid + sign * (0.6 + n * reach));
          pen.stroke();
        }
      }
    }
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);
  return (
    <canvas className="mt-wave" ref={ref} style={{ height }} aria-hidden />
  );
}

/** Keeps the newest or current line in view until the reader scrolls away. */
export function useFollow(target: unknown, selector?: string) {
  const box = useRef<HTMLDivElement>(null);
  const [away, leave] = useState(false);
  const held = useRef(false);
  held.current = away;
  function settle(smooth = true) {
    const el = box.current;
    if (!el) return;
    const behavior =
      smooth && !matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "smooth"
        : "auto";
    if (!selector) return el.scrollTo({ top: el.scrollHeight, behavior });
    const row = el.querySelector<HTMLElement>(selector);
    if (!row) return;
    const offset =
      row.getBoundingClientRect().top - el.getBoundingClientRect().top;
    el.scrollTo({
      top: el.scrollTop + offset - el.clientHeight * 0.35,
      behavior,
    });
  }
  const first = useRef(true);
  useLayoutEffect(() => {
    if (!held.current) settle(!first.current);
    first.current = false;
  }, [target]);
  useEffect(() => {
    const el = box.current!;
    // Only the person scrolls with these; following itself never pauses.
    const atEnd = () => el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    const wheel = (e: WheelEvent) => {
      if (e.deltaY < 0 || selector) leave(true);
    };
    const key = (e: KeyboardEvent) => {
      if (["PageUp", "ArrowUp", "Home"].includes(e.key) && e.target === el)
        leave(true);
    };
    const press = (e: PointerEvent) => {
      if (e.target === el && e.offsetX > el.clientWidth) leave(true);
    };
    const touch = () => leave(true);
    const scroll = () => {
      if (!selector && held.current && atEnd()) leave(false);
    };
    el.addEventListener("wheel", wheel, { passive: true });
    el.addEventListener("touchmove", touch, { passive: true });
    el.addEventListener("keydown", key);
    el.addEventListener("pointerdown", press);
    el.addEventListener("scroll", scroll, { passive: true });
    // The newest words stay visible when the window or a bar changes size.
    const observer = new ResizeObserver(() => {
      if (!held.current) settle(false);
    });
    observer.observe(el);
    return () => {
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("touchmove", touch);
      el.removeEventListener("keydown", key);
      el.removeEventListener("pointerdown", press);
      el.removeEventListener("scroll", scroll);
      observer.disconnect();
    };
  }, []);
  return {
    box,
    away,
    back() {
      leave(false);
      held.current = false;
      settle();
    },
  };
}
export function Back({
  show,
  label,
  onClick,
}: {
  show: boolean;
  label: string;
  onClick: () => void;
}) {
  if (!show) return null;
  return (
    <button className="mt-back" onClick={onClick}>
      <ArrowDown size={14} />
      {label}
    </button>
  );
}

export function Hit({ text, needle }: { text: string; needle?: string }) {
  const at = needle ? text.toLowerCase().indexOf(needle) : -1;
  if (at < 0) return <>{text}</>;
  const end = at + needle!.length;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, end)}</mark>
      {text.slice(end)}
    </>
  );
}

export type Turn = { speaker: string; lines: Line[] };
/** Consecutive lines by one person. A long speech still gets a fresh time. */
export function turnsOf(lines: Line[]): Turn[] {
  const out: Turn[] = [];
  for (const line of lines) {
    const turn = out.at(-1);
    if (
      turn &&
      turn.speaker === line.speaker &&
      line.at - turn.lines[0].at < 120000
    )
      turn.lines.push(line);
    else out.push({ speaker: line.speaker, lines: [line] });
  }
  return out;
}
export function LineRow({
  line,
  current,
  needle,
  translated = true,
  star,
  seek,
  assign,
  fix,
}: {
  line: Line;
  current?: boolean;
  needle?: string;
  translated?: boolean;
  star: (id: string) => void;
  seek?: (at: number) => void;
  assign?: (lines: string[], at: DOMRect) => void;
  /** Corrects what was heard. */
  fix?: (id: string, text: string) => void;
}) {
  const [editing, edit] = useState(false);
  return (
    <div
      className="mt-line"
      data-line={line.id}
      data-star={line.star || undefined}
      aria-current={current || undefined}
    >
      {seek ? (
        <button
          className="mt-at"
          title={pick("从这里播放", "Play from here")}
          onClick={() => seek(line.at)}
        >
          {clock(line.at)}
        </button>
      ) : (
        <span className="mt-at">{clock(line.at)}</span>
      )}
      <div className="mt-words">
        {editing ? (
          <LineEditor
            text={line.text}
            close={(next) => {
              edit(false);
              if (next && next !== line.text) fix?.(line.id, next);
            }}
          />
        ) : (
          <span
            className="mt-ink"
            onDoubleClick={fix ? () => edit(true) : undefined}
          >
            <Hit text={line.text} needle={needle} />
          </span>
        )}
        {translated && line.translation && line.translation !== line.text && (
          <p className="mt-translation" key={line.translation}>
            <Hit text={line.translation} needle={needle} />
          </p>
        )}
      </div>
      <div className="mt-line-tools">
        {fix && (
          <button
            className="icon"
            title={pick("修改原文", "Correct the words")}
            onClick={() => edit(true)}
          >
            <PenLine size={14} />
          </button>
        )}
        {assign && (
          <button
            className="icon"
            title={pick("更改这句的发言人", "Change who said this")}
            onClick={(e) =>
              assign([line.id], e.currentTarget.getBoundingClientRect())
            }
          >
            <UserRound size={14} />
          </button>
        )}
        <button
          className="icon"
          aria-pressed={!!line.star}
          title={
            line.star ? pick("取消重点", "Unmark") : pick("标重点", "Mark")
          }
          onClick={() => star(line.id)}
        >
          <Highlighter size={14} />
        </button>
      </div>
    </div>
  );
}

function LineEditor({
  text,
  close,
}: {
  text: string;
  /** Without text, nothing changes. */
  close: (text?: string) => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [draft, set] = useState(text);
  const done = useRef(false);
  const end = (next?: string) => {
    if (done.current) return;
    done.current = true;
    close(next?.replace(/\s*\n\s*/g, " ").trim());
  };
  useLayoutEffect(() => {
    const el = field.current!;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  useLayoutEffect(() => {
    const el = field.current!;
    el.style.height = "auto";
    el.style.height = el.scrollHeight + "px";
  }, [draft]);
  return (
    <textarea
      ref={field}
      className="mt-line-editor"
      rows={1}
      aria-label={pick("原文", "Words")}
      value={draft}
      onChange={(e) => set(e.target.value)}
      onBlur={() => end(draft)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === "Enter") {
          e.preventDefault();
          end(draft);
        } else if (e.key === "Escape") {
          e.stopPropagation();
          end();
        }
      }}
    />
  );
}

/** Rename a speaker everywhere, or give these lines to someone else. */
export function SpeakerPop({
  at,
  speaker,
  all,
  rename,
  give,
  close,
}: {
  at: DOMRect;
  /** Present when the name itself was opened. */
  speaker?: string;
  all: ReturnType<typeof speakersOf>;
  rename: (key: string, name: string) => void;
  give: (key: string | undefined) => void;
  close: () => void;
}) {
  const pop = useRef<HTMLFormElement>(null);
  const mine = all.find((s) => s.key === speaker);
  const [name, set] = useState(mine?.name ?? "");
  const leave = useRef(close);
  leave.current = close;
  useLayoutEffect(() => {
    const el = pop.current!;
    const from = document.activeElement as HTMLElement | null;
    el.style.left = Math.min(at.left, innerWidth - el.offsetWidth - 8) + "px";
    const below = at.bottom + 6;
    el.style.top =
      (below + el.offsetHeight > innerHeight - 8
        ? Math.max(8, at.top - el.offsetHeight - 6)
        : below) + "px";
    el.querySelector<HTMLElement>("input,button")?.focus();
    el.querySelector("input")?.select();
    const outside = (e: Event) => {
      if (!el.contains(e.target as Node)) leave.current();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("wheel", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("wheel", outside, true);
      if (from?.isConnected) from.focus({ preventScroll: true });
    };
  }, []);
  return createPortal(
    <form
      ref={pop}
      className="pop mt-pop"
      role="dialog"
      aria-label={pick("发言人", "Speaker")}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          close();
        }
      }}
      onSubmit={(e) => {
        e.preventDefault();
        if (mine && name.trim() && name.trim() !== mine.name)
          rename(mine.key, name.trim());
        close();
      }}
    >
      {mine && (
        <div className="mt-rename">
          <input
            className="field"
            aria-label={pick("发言人名称", "Speaker name")}
            value={name}
            maxLength={80}
            onChange={(e) => set(e.target.value)}
          />
          <button
            className="icon"
            title={pick("全部改名", "Rename everywhere")}
            disabled={!name.trim() || name.trim() === mine.name}
          >
            <Check size={16} />
          </button>
        </div>
      )}
      <small>
        {mine
          ? pick("这一段改为", "Give this part to")
          : pick("这一句改为", "Give this line to")}
      </small>
      {all
        .filter((s) => s.key !== speaker)
        .map((s) => (
          <button
            type="button"
            className="mt-who"
            key={s.key}
            data-tint={s.tint}
            onClick={() => {
              give(s.key);
              close();
            }}
          >
            <i aria-hidden />
            {s.name}
          </button>
        ))}
      <button
        type="button"
        className="mt-who"
        onClick={() => {
          give(undefined);
          close();
        }}
      >
        <Plus size={13} />
        {pick("新发言人", "New speaker")}
      </button>
    </form>,
    document.body,
  );
}

/** Typing stays here; the record changes when the field is left. */
export function useDraft(value: string, save: (next: string) => void) {
  const [draft, set] = useState<string>();
  const latest = useRef({ draft, value, save });
  latest.current = { draft, value, save };
  const commit = () => {
    const now = latest.current;
    if (now.draft !== undefined && now.draft !== now.value) now.save(now.draft);
    now.draft = undefined;
    set(undefined);
  };
  // Leaving the page unmounts the field before it can blur.
  useEffect(
    () => () => {
      const now = latest.current;
      if (now.draft !== undefined && now.draft !== now.value)
        now.save(now.draft);
    },
    [],
  );
  return { text: draft ?? value, set, commit };
}

/** Two presses instead of a question. Moving on takes the first one back. */
export function Sure({
  ask,
  children,
  className = "icon",
  onSure,
  ...rest
}: {
  ask: string;
  className?: string;
  onSure: () => void;
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "onClick">) {
  const [armed, arm] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => arm(false), 4000);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <button
      {...rest}
      className={armed ? "mt-sure" : className}
      onBlur={() => arm(false)}
      onKeyDown={(e) => {
        if (e.key === "Escape" && armed) {
          e.stopPropagation();
          arm(false);
        }
      }}
      onClick={(e) => {
        // WebKit doesn't focus buttons on click; leaving has to disarm.
        e.currentTarget.focus();
        if (armed) onSure();
        arm(!armed);
      }}
    >
      {armed ? ask : children}
    </button>
  );
}
