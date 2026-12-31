import { useSelection } from "./Selection";
import { Priority } from "./Priority";
import { drag as windowDrag } from "./storage";
import { useRef, useState, useLayoutEffect, type DragEvent } from "react";
import { createPortal } from "react-dom";
import {
  ArrowRightLeft,
  Check,
  CircleCheck,
  Clock,
  FileText,
  Flag,
  History,
  Paperclip,
  Pencil,
  Presentation,
  Trash2,
  X,
} from "lucide-react";
import {
  active,
  areas,
  dayStart,
  dueText,
  move,
  pending,
  stages,
  task,
  type Area,
  type Props,
  type Stage,
  type Task,
} from "./model";
import { Marker } from "./Content";
import { pick, t as tr } from "./i18n";
import "./kanban.css";

type BoardProps = Props & { area: Area; history: () => void };
const order = Object.keys(stages) as Stage[];
type Target = { stage: Stage; before?: string };
type Menu = { id: string; x: number; y: number };

type Shared = {
  drag?: string;
  setDrag: (id?: string) => void;
  // Board controls sit in the page head, which outlives a switch of sides.
  head: HTMLElement | null;
};
const sides = Object.keys(areas) as Area[];
const other = (area: Area): Area => (area === "work" ? "life" : "work");
const toSide = (area: Area) =>
  area === "work"
    ? pick("移到工作", "Move to Work")
    : pick("移到生活", "Move to Life");
function transfer(update: Props["update"], id: string, area: Area) {
  update((d) => {
    const row = d.tasks.find((x) => x.id === id && active(x));
    if (row) row.area = area;
  });
}

export default function Kanban(props: BoardProps) {
  const { area, go, data, update } = props;
  const [drag, setDrag] = useState<string>();
  const [over, hover] = useState(false);
  const [head, setHead] = useState<HTMLElement | null>(null);
  return (
    <div className="nk-page">
      <header className="page-head" {...windowDrag}>
        <h1 className="sr">{tr(areas[area])}</h1>
        <div
          className="nk-sides"
          role="tablist"
          aria-label={tr("区域")}
          onKeyDown={(e) => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            e.preventDefault();
            go(other(area));
            const next = e.currentTarget.querySelector<HTMLElement>(
              `[data-side="${other(area)}"]`,
            );
            next?.focus();
          }}
        >
          <Marker />
          {sides.map((side) => {
            const away = side !== area;
            const count = data.tasks.filter(
              (x) => pending(x) && x.area === side,
            ).length;
            return (
              <button
                key={side}
                data-side={side}
                role="tab"
                aria-label={tr(areas[side])}
                aria-selected={!away}
                tabIndex={away ? -1 : 0}
                className={away && drag ? (over ? "take over" : "take") : ""}
                onClick={() => away && go(side)}
                onDragOver={(e) => {
                  if (!drag || !away) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  hover(true);
                }}
                onDragLeave={() => hover(false)}
                onDrop={(e) => {
                  if (!drag || !away) return;
                  e.preventDefault();
                  transfer(update, drag, side);
                  hover(false);
                  setDrag(undefined);
                }}
              >
                {tr(areas[side])}
                {count > 0 && (
                  <small key={count} aria-hidden>
                    {count}
                  </small>
                )}
              </button>
            );
          })}
        </div>
        <div className="row" ref={setHead} />
      </header>
      <Board key={area} {...props} drag={drag} setDrag={setDrag} head={head} />
    </div>
  );
}

function Board({
  area,
  history,
  toast,
  data,
  update,
  now,
  focusId,
  openTask,
  link,
  drag,
  setDrag,
  head,
}: BoardProps & Shared) {
  const [adding, setAdding] = useState<Partial<Record<Stage, boolean>>>({});
  const [menu, setMenu] = useState<Menu>();
  const [target, setTarget] = useState<Target>();
  const cards = useRef(new Map<string, HTMLButtonElement>());
  const pop = useRef<HTMLDivElement>(null);
  const tasks = data.tasks.filter((t) => active(t) && t.area === area);
  const bulk = useSelection(
    order.flatMap((k) => tasks.filter((x) => x.stage === k)),
    update,
    toast,
  );
  const selected = tasks.find((t) => t.id === menu?.id);
  const focused = tasks.find((t) => t.id === focusId);
  const [highlight, setHighlight] = useState<string>();

  function reveal(id: string) {
    const el = cards.current.get(id);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "nearest" });
  }
  useLayoutEffect(() => {
    if (!focused) return;
    reveal(focused.id);
    setHighlight(focused.id);
    const timer = setTimeout(() => setHighlight(undefined), 1800);
    return () => clearTimeout(timer);
  }, [focused?.id]);
  useLayoutEffect(() => {
    if (!menu || !pop.current) return;
    const el = pop.current;
    el.style.left =
      Math.max(6, Math.min(menu.x, innerWidth - el.offsetWidth - 6)) + "px";
    el.style.top =
      Math.max(6, Math.min(menu.y, innerHeight - el.offsetHeight - 6)) + "px";
    el.querySelector("button")?.focus();
    function outside(e: Event) {
      if (!el.contains(e.target as Node)) setMenu(undefined);
    }
    function close() {
      setMenu(undefined);
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [menu]);

  function place(id: string, { stage, before }: Target) {
    if (id === before) return;
    update((d) => {
      const from = d.tasks.findIndex(
        (t) => t.id === id && active(t) && t.area === area,
      );
      if (from < 0) return;
      const [item] = d.tasks.splice(from, 1);
      if (item.stage !== stage) move(item, stage);
      const index = d.tasks.findIndex((t) => t.id === before);
      d.tasks.splice(index < 0 ? d.tasks.length : index, 0, item);
    });
    requestAnimationFrame(() => reveal(id));
  }
  function destination(e: DragEvent<HTMLElement>, stage: Stage): Target {
    const list = e.currentTarget.querySelector<HTMLElement>(".nk-list")!;
    const bounds = list.getBoundingClientRect();
    if (e.clientY < bounds.top + 18) list.scrollTop -= 16;
    if (e.clientY > bounds.bottom - 18) list.scrollTop += 16;
    const next = [...list.querySelectorAll<HTMLElement>(".nk-card")].find(
      (el) => {
        const box = el.getBoundingClientRect();
        return e.clientY < box.top + box.height / 2;
      },
    );
    return { stage, before: next?.dataset.id };
  }
  function finishDrag() {
    setDrag(undefined);
    setTarget(undefined);
  }
  function column(stage: Stage) {
    const items = tasks.filter((t) => t.stage === stage);
    const over = target?.stage === stage;
    return (
      <section
        key={stage}
        aria-label={tr(stages[stage])}
        className={"panel nk-column nk-" + stage + (over ? " nk-over" : "")}
        onDoubleClick={(e) => {
          if (
            !bulk.active &&
            !(e.target as Element).closest("button,.nk-compose")
          )
            setAdding((prev) => ({ ...prev, [stage]: true }));
        }}
        onDragOver={(e) => {
          if (!drag) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          setTarget(destination(e, stage));
        }}
        onDrop={(e) => {
          if (!drag) return;
          e.preventDefault();
          place(drag, destination(e, stage));
          finishDrag();
        }}
      >
        <h2>
          <i />
          {tr(stages[stage])}
          <span>{items.length}</span>
        </h2>
        <div className="nk-list">
          {items.map((t, i) => (
            <button
              key={t.id}
              data-id={t.id}
              ref={(el) => {
                if (el) cards.current.set(t.id, el);
                else cards.current.delete(t.id);
              }}
              className={[
                "nk-card",
                drag === t.id && "nk-drag",
                highlight === t.id && "nk-focus",
                target?.before === t.id && "nk-before",
              ]
                .filter(Boolean)
                .join(" ")}
              draggable={!bulk.active}
              aria-pressed={bulk.active ? bulk.checked(t.id) : undefined}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", t.id);
                setDrag(t.id);
              }}
              onDragEnd={finishDrag}
              onClick={(e) => {
                if (!bulk.click(e, t.id)) openTask(t.id);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                if (bulk.active) return;
                setMenu({ id: t.id, x: e.clientX, y: e.clientY });
              }}
              onKeyDown={(e) => {
                if (bulk.active) return;
                if (
                  e.key === "ContextMenu" ||
                  (e.shiftKey && e.key === "F10")
                ) {
                  e.preventDefault();
                  const box = e.currentTarget.getBoundingClientRect();
                  setMenu({ id: t.id, x: box.left, y: box.bottom });
                }
                if (
                  !e.altKey ||
                  !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(
                    e.key,
                  )
                )
                  return;
                e.preventDefault();
                const destinationStage =
                  order[
                    order.indexOf(stage) + (e.key === "ArrowLeft" ? -1 : 1)
                  ];
                if (e.key === "ArrowUp") {
                  if (i > 0) place(t.id, { stage, before: items[i - 1].id });
                } else if (e.key === "ArrowDown") {
                  if (i + 1 < items.length)
                    place(t.id, { stage, before: items[i + 2]?.id });
                } else if (destinationStage)
                  place(t.id, { stage: destinationStage });
              }}
            >
              <span
                className={stage === "done" ? "nk-title finished" : "nk-title"}
              >
                {t.title}
              </span>
              <Details item={t} now={now} />
            </button>
          ))}
          {over && !target.before && <div className="nk-end" />}
          {adding[stage] && (
            <Composer
              stage={stage}
              cancel={() => setAdding((prev) => ({ ...prev, [stage]: false }))}
              create={(title, priority) => {
                const item = { ...task(title, area, stage), priority };
                update((d) => {
                  d.tasks.push(item);
                });
                requestAnimationFrame(() => {
                  if (document.activeElement === document.body) reveal(item.id);
                });
              }}
            />
          )}
        </div>
        {!bulk.active && !adding[stage] && (
          <button
            type="button"
            className="nk-space"
            aria-label={tr("新增{stage}", { stage: tr(stages[stage]) })}
            onClick={() => setAdding((prev) => ({ ...prev, [stage]: true }))}
          />
        )}
      </section>
    );
  }
  return (
    <>
      {head &&
        createPortal(
          <>
            {bulk.controls}
            <button
              className="icon"
              title={tr("历史")}
              aria-label={tr("历史")}
              onClick={history}
            >
              <History size={19} />
            </button>
          </>,
          head,
        )}
      <div
        className="nk-grid"
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null))
            setTarget(undefined);
        }}
      >
        {order.slice(0, 4).map(column)}
        <div className="nk-stack">
          {column("hold")}
          {column("reject")}
        </div>
      </div>
      {menu &&
        selected &&
        createPortal(
          <div
            ref={pop}
            className="nk-menu"
            onContextMenu={(e) => e.preventDefault()}
            onClick={() => setMenu(undefined)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setMenu(undefined);
                reveal(selected.id);
              }
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const buttons = [...e.currentTarget.querySelectorAll("button")];
                buttons[
                  (buttons.indexOf(
                    document.activeElement as HTMLButtonElement,
                  ) +
                    (e.key === "ArrowDown" ? 1 : -1) +
                    buttons.length) %
                    buttons.length
                ].focus();
              }
            }}
          >
            <button onClick={() => openTask(selected.id)}>
              <Pencil />
              {tr("编辑")}
            </button>
            <button onClick={() => link("task", selected.id)}>
              <Presentation />
              {tr("关联白板")}
            </button>
            <button onClick={() => transfer(update, selected.id, other(area))}>
              <ArrowRightLeft />
              {toSide(other(area))}
            </button>
            <hr />
            {order.map((stage) => (
              <button
                key={stage}
                className={"nk-" + stage}
                onClick={() => {
                  if (selected.stage !== stage) place(selected.id, { stage });
                }}
              >
                <i />
                {tr(stages[stage])}
                {selected.stage === stage && <Check />}
              </button>
            ))}
            <hr />
            <button
              className="nk-delete"
              onClick={() =>
                update((d) => {
                  const t = d.tasks.find((t) => t.id === selected.id);
                  if (t && active(t)) t.deleted = Date.now();
                })
              }
            >
              <Trash2 />
              {tr("移至回收站")}
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}

function Details({ item: t, now }: { item: Task; now: number }) {
  const late =
    t.due && !t.done && (t.dateOnly ? t.due < dayStart(now) : t.due < now);
  const priority = "P" + t.priority;
  return (
    <span className="nk-meta">
      <span
        className={"nk-p" + t.priority}
        title={tr("优先级") + " " + priority}
      >
        <Flag size={11} />
        {priority}
      </span>
      {t.body.trim() && (
        <span title={tr("备注")}>
          <FileText size={13} />
        </span>
      )}
      {!!t.files.length && (
        <span title={tr("附件")}>
          <Paperclip size={13} />
          {t.files.length}
        </span>
      )}
      {!!t.due && (
        <span title={tr("到期")} className={late ? "nk-late" : ""}>
          <Clock size={12} />
          {dueText(t, now)}
        </span>
      )}
      {!!t.done && (
        <span title={tr("完成")}>
          <CircleCheck size={12} />
          {dueText({ ...t, due: t.done, dateOnly: false }, now)}
        </span>
      )}
    </span>
  );
}

function Composer({
  stage,
  cancel,
  create,
}: {
  stage: Stage;
  cancel: () => void;
  create: (title: string, priority: Task["priority"]) => void;
}) {
  const [priority, setPriority] = useState<Task["priority"]>(2);
  const [title, setTitle] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    input.current?.parentElement?.scrollIntoView({ block: "nearest" });
    input.current?.focus();
  }, []);
  function submit() {
    if (!title.trim()) return;
    create(title.trim(), priority);
    cancel();
  }
  return (
    <div
      className="nk-card nk-compose"
      onBlur={(e) => {
        if (!title.trim() && !e.currentTarget.contains(e.relatedTarget))
          cancel();
      }}
    >
      <textarea
        ref={input}
        rows={2}
        aria-label={tr("新增{stage}", { stage: tr(stages[stage]) })}
        placeholder={tr("任务标题")}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Escape") cancel();
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div className="row">
        <Priority
          value={priority}
          change={(v) => {
            setPriority(v);
            input.current?.focus();
          }}
        />
        <button className="icon" title={tr("取消创建")} onClick={cancel}>
          <X size={15} />
        </button>
        <button
          className="icon"
          disabled={!title.trim()}
          title={tr("创建任务")}
          onClick={submit}
        >
          <Check size={16} />
        </button>
      </div>
    </div>
  );
}
