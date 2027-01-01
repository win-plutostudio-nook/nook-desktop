import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AudioLines, CalendarDays, Mic, Search, X } from "lucide-react";
import { pick, t } from "./i18n";
import { clock, Hit, lasted, nameless } from "./MeetingBits";
import { MeetingDetail } from "./MeetingDetail";
import { eventIn } from "./MeetingLinks";
import { LivePage, Setup, type Prefill } from "./MeetingLive";
import { controls, useMeetings } from "./meetings";
import type { Meeting } from "./meetingTypes";
import { localDay, time, type Props } from "./model";
import { currentSlot } from "./planner";
import { drag } from "./storage";
import { dayLabel, weekday } from "./when";

/** Where the words were found, or nothing when they were not. */
function match(m: Meeting, needle: string) {
  if (!needle) return "";
  const has = (s?: string) => !!s && s.toLowerCase().includes(needle);
  const around = (s: string) => {
    const flat = s.replace(/\[[\d:]+\]|[#*>`_]/g, "").replace(/\s+/g, " ");
    const at = flat.toLowerCase().indexOf(needle);
    return at > 14 ? "…" + flat.slice(at - 10) : flat;
  };
  if (has(m.title)) return "";
  if (has(m.summary)) return around(m.summary);
  for (const l of m.lines) {
    if (has(l.text)) return around(l.text);
    if (has(l.translation)) return around(l.translation!);
  }
  for (const n of m.notes) if (has(n.text)) return around(n.text);
  const action = m.actions.find((a) => has(a.title));
  return action?.title;
}

export default function Meetings(p: Props & { setup: () => void }) {
  const { data, now, focusId } = p;
  const state = useMeetings();
  const { live } = state;
  const [query, search] = useState("");
  const needle = query.trim().toLowerCase();
  const all = useMemo(
    () =>
      data.meetings
        .filter((m) => !m.deleted && m.id !== live?.id)
        .sort((a, b) => b.created - a.created),
    [data.meetings, live?.id],
  );
  const shown = useMemo(
    () =>
      all
        .map((m) => ({ m, hit: match(m, needle) }))
        .filter((x) => x.hit !== undefined),
    [all, needle],
  );
  const [selected, select] = useState(() => live?.id ?? "");
  const [starting, prepare] = useState<Prefill & { key: number }>();
  // Opening a result again goes to its words, wherever the reader was.
  const [reveal, aim] = useState("");
  const list = useRef<HTMLDivElement>(null);
  function show(id: string) {
    select(id);
    prepare(undefined);
  }
  function record(prefill: Prefill = {}) {
    prepare({ ...prefill, key: Date.now() });
  }
  // A recording takes the page when it begins, and keeps it when it ends.
  useEffect(() => {
    if (live) show(live.id);
  }, [live?.id]);
  useEffect(() => {
    if (!focusId) return;
    const event = data.schedule.find((e) => e.id === eventIn(focusId));
    if (event && !live)
      record({ title: currentSlot(event).title, eventId: event.id });
    else if (!event) {
      search("");
      show(focusId);
    }
    // Consumed, so the same link works again.
    p.go("meetings");
  }, [focusId]);
  const active = all.find((m) => m.id === selected) ?? shown[0]?.m;
  const recording = !!live && !starting && selected === live.id;
  const current = recording ? live.id : starting ? "" : active?.id;
  useLayoutEffect(() => {
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [current]);
  function remove(m: Meeting) {
    const at = shown.findIndex((x) => x.m.id === m.id);
    show((shown[at + 1] ?? shown[at - 1])?.m.id ?? "");
    if (state.playing?.id === m.id && !state.playing.paused)
      controls.pausePlayback();
    p.update((d) => {
      const row = d.meetings.find((x) => x.id === m.id);
      if (row) row.deleted = row.updated = Date.now();
    });
    p.toast(t("已移至回收站"));
  }
  const order = [...(live ? [live.id] : []), ...shown.map((x) => x.m.id)];
  let day = "";
  return (
    <div className="mt-page">
      <aside className="mt-side">
        <div className="page-head" {...drag}>
          <h1 {...drag}>{pick("会议", "Meetings")}</h1>
          {!live && (
            <button
              className="primary"
              aria-pressed={!!starting}
              onClick={() => record()}
            >
              <Mic size={16} />
              {pick("录音", "Record")}
            </button>
          )}
        </div>
        <label className="field mt-search">
          <Search size={15} />
          <input
            type="search"
            aria-label={pick("搜索会议", "Search meetings")}
            placeholder={pick("搜索会议", "Search meetings")}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <div
          className="mt-list"
          ref={list}
          role="listbox"
          aria-label={pick("会议", "Meetings")}
          onKeyDown={(e) => {
            const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
            if (!step || !order.length) return;
            e.preventDefault();
            const at = order.indexOf(current ?? "");
            const to =
              order[Math.max(0, Math.min(order.length - 1, at + step))];
            show(to);
            requestAnimationFrame(() =>
              list.current
                ?.querySelector<HTMLElement>('[aria-selected="true"]')
                ?.focus(),
            );
          }}
        >
          {live && (
            <button
              className="mt-row is-live"
              role="option"
              aria-selected={recording}
              data-paused={live.paused || undefined}
              onClick={() => show(live.id)}
            >
              <b className="mt-rec" aria-hidden />
              <span className="mt-row-name">
                {data.meetings.find((m) => m.id === live.id)?.title ||
                  live.title ||
                  nameless()}
              </span>
              <time>{clock(live.duration)}</time>
            </button>
          )}
          {shown.map(({ m, hit }) => {
            const on = localDay(m.created);
            const head = on !== day && (day = on);
            const phase = state.busy[m.id];
            return (
              <div key={m.id} role="presentation">
                {head && (
                  <h2 role="presentation">
                    {dayLabel(on, now)}
                    <small>{weekday(on)}</small>
                  </h2>
                )}
                <button
                  className="mt-row"
                  role="option"
                  aria-selected={m.id === current}
                  tabIndex={m.id === current ? 0 : -1}
                  onClick={(e) => {
                    // WebKit doesn't focus buttons on click; arrows need it.
                    e.currentTarget.focus({ preventScroll: true });
                    show(m.id);
                    aim(needle);
                  }}
                >
                  <span className="mt-row-name">
                    <Hit text={m.title || nameless()} needle={needle} />
                  </span>
                  <time>{time(m.created)}</time>
                  {hit ? (
                    <span className="mt-row-hit">
                      <Hit text={hit} needle={needle} />
                    </span>
                  ) : (
                    <span className="mt-row-facts">
                      {phase ? (
                        <span className="ai-think live">
                          <span>{phase}</span>
                        </span>
                      ) : (
                        lasted(m.duration)
                      )}
                    </span>
                  )}
                  <span className="mt-row-marks">
                    {m.eventId && (
                      <CalendarDays
                        size={13}
                        aria-label={pick("已关联日程", "Linked to an event")}
                      />
                    )}
                    {state.audio.includes(m.id) && (
                      <AudioLines
                        size={13}
                        aria-label={pick("有录音", "Has a recording")}
                      />
                    )}
                  </span>
                </button>
              </div>
            );
          })}
          {!shown.length && needle && (
            <p className="mt-none" role="status">
              {t("没有匹配项")}
            </p>
          )}
        </div>
      </aside>
      <section className="panel mt-main">
        {state.error && (
          <div className="mt-error" role="alert">
            <span>{state.error}</span>
            <button
              className="icon"
              title={t("关闭")}
              onClick={() => controls.clearError()}
            >
              <X size={15} />
            </button>
          </div>
        )}
        {recording ? (
          <LivePage
            key={live.id}
            live={live}
            row={data.meetings.find((m) => m.id === live.id)}
            rename={(title) =>
              p.update((d) => {
                const row = d.meetings.find((m) => m.id === live.id);
                if (!row) return;
                row.title = title.trim();
                row.updated = Date.now();
              })
            }
          />
        ) : active && !starting ? (
          <MeetingDetail
            key={active.id + reveal}
            p={p}
            m={active}
            state={state}
            needle={needle}
            remove={() => remove(active)}
            setup={p.setup}
          />
        ) : !live ? (
          <Setup
            key={starting?.key}
            p={p}
            state={state}
            setup={p.setup}
            prefill={starting}
          />
        ) : null}
      </section>
    </div>
  );
}
