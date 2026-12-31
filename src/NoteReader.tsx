import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  Ellipsis,
  ListPlus,
  Maximize2,
  PanelsTopLeft,
  Pencil,
  Pin,
  PinOff,
  Trash2,
} from "lucide-react";
import { drag as windowDrag } from "./storage";
import {
  areas,
  localDay,
  monthDay,
  task,
  time,
  type Area,
  type Note,
  type Props,
} from "./model";
import { Files } from "./Content";
import NoteBody from "./NoteBody";
import { visible } from "./checklist";
import { Related } from "./Related";
import { portion, settle } from "./NoteEditor";
import { digest } from "./noteDigest";
import { current, t } from "./i18n";

export function Stamp({ at, now }: { at: number; now: number }) {
  const zh = current() === "zh";
  const day =
    localDay(at) === localDay(now)
      ? t("今天")
      : zh
        ? localDay(at)
        : monthDay(at, now) + ",";
  return (
    <time dateTime={new Date(at).toISOString()} {...windowDrag}>
      {day + (zh ? "\u3000" : " ") + time(at)}
    </time>
  );
}

export default function NoteReader({
  p,
  n,
  place,
  read,
  edit,
  pin,
  remove,
}: {
  p: Props;
  n: Note;
  place: RefObject<number>;
  read: () => void;
  edit: () => void;
  pin: () => void;
  remove: () => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => settle(scroller.current!, place.current), []);
  function convert(area: Area) {
    const page = visible(n);
    const created = task(digest(page).name.slice(0, 80), area);
    created.body = page.body;
    created.files = n.files.map((f) => ({ ...f }));
    created.noteIds = [n.id];
    p.update((d) => {
      d.tasks.unshift(created);
    });
    p.toast(t("已添加到{area}", { area: t(areas[area]) }));
  }
  return (
    <article className="nn-card">
      <header className="nn-bar" {...windowDrag}>
        <Stamp at={n.created} now={p.now} />
        <div className="nn-actions">
          <button className="icon" title={t("专注阅读")} onClick={read}>
            <Maximize2 size={15} />
          </button>
          <button
            className="icon"
            title={t(n.pinned ? "取消置顶" : "置顶")}
            aria-pressed={n.pinned}
            onClick={pin}
          >
            {n.pinned ? <PinOff size={16} /> : <Pin size={16} />}
          </button>
          <button className="icon" title={t("编辑随记")} onClick={edit}>
            <Pencil size={16} />
          </button>
          <More
            convert={convert}
            board={() => p.link("note", n.id)}
            remove={remove}
          />
        </div>
      </header>
      <div
        className="nn-read"
        ref={scroller}
        tabIndex={0}
        onScroll={(e) => {
          place.current = portion(e.currentTarget);
        }}
      >
        {n.title && <h2 className="nn-title">{n.title}</h2>}
        <NoteBody
          body={n.body}
          p={p}
          id={n.id}
          commit={(before, after, also) => {
            let done = false;
            p.update((d) => {
              const row = d.notes.find((x) => x.id === n.id);
              if (!row || row.deleted || row.body !== before) return;
              row.body = after;
              row.updated = Date.now();
              also?.(d);
              done = true;
            });
            return done;
          }}
        />
        <Files files={n.files} />
      </div>
      <div className="nn-links">
        <Related p={p} kind="note" id={n.id} />
      </div>
    </article>
  );
}

function More({
  convert,
  board,
  remove,
}: {
  convert: (area: Area) => void;
  board: () => void;
  remove: () => void;
}) {
  const [open, show] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) show(false);
    };
    const close = () => show(false);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("blur", close);
    };
  }, [open]);
  const run = (action: () => void) => () => {
    show(false);
    trigger.current?.focus();
    action();
  };
  return (
    <div
      className="nn-more"
      ref={root}
      onKeyDown={(e) => {
        if (!open) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          show(false);
          trigger.current?.focus();
          return;
        }
        const step = {
          ArrowUp: -1,
          ArrowLeft: -1,
          ArrowDown: 1,
          ArrowRight: 1,
        }[e.key];
        if (!step) return;
        e.preventDefault();
        const items = Array.from(
          root.current!.querySelectorAll<HTMLElement>(".pop button"),
        );
        const at = items.indexOf(e.target as HTMLElement);
        const to = at < 0 ? (step > 0 ? 0 : items.length - 1) : at + step;
        items[(to + items.length) % items.length].focus();
      }}
    >
      <button
        ref={trigger}
        className="icon"
        title={t("更多操作")}
        aria-expanded={open}
        onClick={(e) => {
          // WebKit doesn't focus buttons on click; arrows and Escape need it.
          e.currentTarget.focus({ preventScroll: true });
          show(!open);
        }}
      >
        <Ellipsis size={18} />
      </button>
      {open && (
        <div className="pop" role="group" aria-label={t("更多操作")}>
          <div className="nn-convert" role="group" aria-label={t("转为任务")}>
            <ListPlus size={17} />
            <span>{t("转为任务")}</span>
            {(["work", "life"] as const).map((area) => (
              <button key={area} onClick={run(() => convert(area))}>
                {t(areas[area])}
              </button>
            ))}
          </div>
          <button title={t("关联白板")} onClick={run(board)}>
            <PanelsTopLeft size={16} />
            {t("关联白板")}
          </button>
          <button
            className="nn-delete"
            title={t("移至回收站")}
            onClick={run(remove)}
          >
            <Trash2 size={16} />
            {t("移至回收站")}
          </button>
        </div>
      )}
    </div>
  );
}
