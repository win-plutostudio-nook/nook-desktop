import { drag as windowDrag } from "./storage";
import { dropFiles } from "./drop";
import {
  useState,
  useRef,
  useMemo,
  useEffect,
  type PointerEvent as PE,
} from "react";
import {
  MousePointer2,
  Hand,
  Pencil,
  Eraser,
  Type,
  Square,
  Circle,
  Diamond,
  MoveUpRight,
  Slash,
  Plus,
  Minus,
  Undo2,
  Redo2,
  Trash2,
  Download,
  Link2,
  Scan,
  ImagePlus,
  ChevronDown,
  PenLine,
} from "lucide-react";
import {
  board,
  move,
  uid,
  type Board,
  type Props,
  type ScheduleEntry,
} from "./model";
import { setQuickRefs } from "./access";
import { visible as shownNote } from "./checklist";
import { CompleteReminder } from "./CompleteReminder";
import { digest } from "./noteDigest";
import { complete, currentSlot, nextDates } from "./planner";
import { dayLabel } from "./when";
import {
  bounds,
  isConnector,
  isFrame,
  connect,
  clamp,
  insertReference,
  raster,
  read,
  type Point,
  type Shape,
  type View,
} from "./drawing/scene";
import { handwriting, layout } from "./drawing/label";
import { Mark } from "./drawing/Mark";
import { saveDrawing } from "./drawing/export";
import { current as language, pick, t as tr } from "./i18n";
import "./whiteboard.css";
export { insertReference };
const tools = [
  ["select", "选择", MousePointer2],
  ["hand", "平移", Hand],
  ["pen", "画笔", Pencil],
  ["eraser", "橡皮", Eraser],
  ["text", "文字", Type],
  ["rect", "矩形", Square],
  ["ellipse", "椭圆", Circle],
  ["diamond", "菱形", Diamond],
  ["line", "直线", Slash],
  ["arrow", "箭头", MoveUpRight],
] as const;
type Tool = (typeof tools)[number][0];
type Drag = {
  pointer: number;
  mode: Tool | "resize";
  start: Point;
  view: View;
  items: Shape[];
  shape?: Shape;
  next?: Shape[];
  camera?: View;
};
export default function Whiteboard(props: Props) {
  const { data, focusId, update } = props;
  const boards = data.boards.filter((b) => !b.deleted);
  const [id, setId] = useState(focusId);
  useEffect(() => {
    if (focusId) setId(focusId);
  }, [focusId]);
  const current = boards.find((b) => b.id === id) || boards[0];
  const [rename, setRename] = useState(false);
  function create() {
    const b = board(tr("未命名白板"));
    update((d) => {
      d.boards.unshift(b);
    });
    setId(b.id);
    setRename(true);
  }
  function changeName(value: string) {
    const name = value.trim();
    if (name && name !== current.name)
      update((d) => {
        const b = d.boards.find((b) => b.id === current.id)!;
        b.name = name;
        b.updated = Date.now();
      });
    setRename(false);
  }
  return (
    <section className="nb-root">
      <div className="page-head" {...windowDrag}>
        <div className="nb-row">
          <h1 {...windowDrag}>{tr("白板")}</h1>
          {current &&
            (rename ? (
              <input
                autoFocus
                className="field"
                key={current.id}
                aria-label={tr("白板名称")}
                defaultValue={current.name}
                onFocus={(e) => e.target.select()}
                onBlur={(e) => changeName(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter" && !e.nativeEvent.isComposing)
                    e.currentTarget.blur();
                  if (e.key === "Escape") {
                    e.currentTarget.value = current.name;
                    e.currentTarget.blur();
                  }
                }}
              />
            ) : (
              <>
                <label className="nb-choice">
                  {current.name}
                  <ChevronDown size={15} />
                  <select
                    aria-label={tr("切换白板")}
                    value={current.id}
                    onChange={(e) => setId(e.target.value)}
                  >
                    {boards.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="icon"
                  title={tr("重命名")}
                  onClick={() => setRename(true)}
                >
                  <PenLine size={16} />
                </button>
              </>
            ))}
        </div>
        {current && (
          <div className="nb-row">
            <button
              className="icon"
              title={tr("移至回收站")}
              onClick={() => {
                update((d) => {
                  d.boards.find((b) => b.id === current.id)!.deleted =
                    Date.now();
                });
                props.toast(tr("已移至回收站"));
              }}
            >
              <Trash2 size={17} />
            </button>
            <button className="primary" onClick={create}>
              <Plus size={17} />
              {tr("新建白板")}
            </button>
          </div>
        )}
      </div>
      {current ? (
        <Canvas key={current.id} {...props} b={current} />
      ) : (
        <div className="panel nb-empty">
          <button className="primary" onClick={create}>
            <Plus size={18} />
            {tr("新建白板")}
          </button>
        </div>
      )}
    </section>
  );
}
// Boards show what a note says, without its Markdown.
function noteText(n: Props["data"]["notes"][number]) {
  const { name, brief } = digest(shownNote(n));
  return n.title ? name : (name + " " + brief).trim();
}
const planKind = (s: ScheduleEntry) =>
  s.kind === "event" ? pick("日程", "Event") : pick("提醒", "Reminder");
function planTag(s: ScheduleEntry, now: number) {
  const { day, time } = currentSlot(s);
  return planKind(s) + " · " + dayLabel(day, now) + (time ? " " + time : "");
}
function Canvas({ b, ...p }: Props & { b: Board }) {
  const { data, update, toast, openTask, go, now } = p;
  const scene = useMemo(() => read(b.scene), [b.scene]);
  const [preview, setPreview] = useState<Shape[]>(),
    [camera, setCamera] = useState<View>();
  const items = preview || scene.items,
    v = camera || scene.view;
  const [tool, setTool] = useState<Tool>("select"),
    [color, setColor] = useState<string>();
  const [selected, select] = useState<string>(),
    chosen = items.find((a) => a.id === selected);
  const [finishing, finish] = useState<string>();
  // A quick question is about what is selected, never the whole board.
  const value = chosen?.value;
  const kind = chosen?.kind;
  useEffect(() => {
    if (!selected || !kind || !value || kind === "image") return;
    if (kind === "task" || kind === "note" || kind === "schedule")
      return setQuickRefs([{ kind, id: value }]);
    return setQuickRefs([{ kind: "board", id: b.id, shapeIds: [selected] }]);
  }, [selected, kind, value, b.id]);
  const [editor, edit] = useState<Shape>();
  const [menu, setMenu] = useState<"link" | "save">(),
    [query, search] = useState("");
  const svg = useRef<SVGSVGElement>(null),
    group = useRef<SVGGElement>(null),
    file = useRef<HTMLInputElement>(null);
  const past = useRef<Shape[][]>([]),
    future = useRef<Shape[][]>([]);
  const drag = useRef<Drag | null>(null),
    space = useRef(false);
  function persist(next: Shape[], view = v, record = true) {
    if (record) {
      past.current.push(scene.items);
      if (past.current.length > 80) past.current.shift();
      future.current = [];
    }
    update((d) => {
      const target = d.boards.find((a) => a.id === b.id);
      if (target) {
        target.scene = { items: next, view };
        if (next !== scene.items) target.updated = Date.now();
      }
    });
  }
  function history(redo = false) {
    const stack = redo ? future : past,
      other = redo ? past : future,
      next = stack.current.pop();
    if (next) {
      other.current.push(items);
      persist(next, v, false);
      select(undefined);
    }
  }
  function remove() {
    if (chosen) {
      persist(connect(items.filter((a) => a !== chosen)));
      select(undefined);
    }
  }
  function add(a: Shape) {
    persist([...items, a]);
    select(a.id);
    setTool("select");
  }
  // Recompute measured line breaks after the bundled fonts replace fallback glyphs.
  const [fontsReady, setFontsReady] = useState(false);
  useEffect(() => {
    let active = true;
    document.fonts.load("24px " + handwriting, "N间").then(
      () => {
        if (active) setFontsReady(true);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, []);
  const [draft, setDraft] = useState("");
  const writing = editor && layout(editor, draft);
  const centered = editor?.kind !== "text";
  const visible =
    writing && centered
      ? connect(items.map((i) => (i.id === editor?.id ? writing.shape : i)))
      : items;
  function beginText(a: Shape) {
    select(undefined);
    setDraft(a.value || "");
    edit(a);
  }
  function finishText(a: Shape, value: string) {
    edit(undefined);
    if ((value.trim() ? value : "") === (a.value || "")) return;
    const next = layout(a, value).shape;
    if (!items.some((i) => i.id === a.id)) add(next);
    else
      persist(
        connect(
          a.kind === "text" && !next.value
            ? items.filter((i) => i.id !== a.id)
            : items.map((i) => (i.id === a.id ? next : i)),
        ),
      );
  }
  const latest = useRef({ view: v, add });
  useEffect(() => {
    latest.current = { view: v, add };
  });
  function image(file: File, at?: Point) {
    const reader = new FileReader();
    const fail = () => toast(tr("图片无法读取"));
    reader.onerror = fail;
    reader.onload = () => {
      const value = String(reader.result);
      if (!raster.test(value)) return fail();
      const img = new Image();
      img.onerror = fail;
      img.onload = () => {
        if (!svg.current) return;
        const k = Math.min(1, 400 / img.width, 220 / img.height),
          id = uid();
        const { z } = latest.current.view;
        const { x, y } = at ?? latest.current.view;
        const w = (img.width * k) / z,
          h = (img.height * k) / z;
        latest.current.add({
          kind: "image",
          id,
          value,
          x: x - w / 2,
          y: y - h / 2,
          w,
          h,
        });
      };
      img.src = value;
    };
    reader.readAsDataURL(file);
  }
  function world(e: { clientX: number; clientY: number }, view = v) {
    const r = svg.current!.getBoundingClientRect();
    return {
      x: view.x + (e.clientX - r.left - r.width / 2) / view.z,
      y: view.y + (e.clientY - r.top - r.height / 2) / view.z,
    };
  }
  function zoom(f: number, p: Point = v) {
    const z = clamp(v.z * f);
    persist(
      items,
      { x: p.x + ((v.x - p.x) * v.z) / z, y: p.y + ((v.y - p.y) * v.z) / z, z },
      false,
    );
  }
  function fit() {
    const r = group.current!.getBBox(),
      el = svg.current!;
    persist(
      items,
      items.length
        ? {
            x: r.x + r.width / 2,
            y: r.y + r.height / 2,
            z: clamp(
              Math.min(
                1.5,
                (el.clientWidth - 110) / (r.width || 1),
                (el.clientHeight - 165) / (r.height || 1),
              ),
            ),
          }
        : { x: 0, y: 0, z: 1 },
      false,
    );
  }
  function cancel() {
    drag.current = null;
    setPreview(undefined);
    setCamera(undefined);
  }
  useEffect(() => {
    function outside(e: Event) {
      return (
        e.target instanceof Element &&
        e.target !== document.body &&
        (!e.target.closest(".nb-root") || !!e.target.closest("dialog"))
      );
    }
    function key(e: KeyboardEvent) {
      if (outside(e)) return;
      if (
        e.target instanceof HTMLElement &&
        e.target.closest("input,textarea,select,[contenteditable=true]")
      )
        return;
      if (e.key === "Escape") {
        cancel();
        select(undefined);
        setMenu(undefined);
        setTool("select");
        return;
      }
      if (drag.current) return;
      if (e.code === "Space" && !(e.target instanceof HTMLButtonElement)) {
        space.current = true;
        e.preventDefault();
      }
      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        if (k === "z" || k === "y") {
          e.preventDefault();
          history(k === "y" || e.shiftKey);
        }
      } else if (e.key === "Backspace" || e.key === "Delete") {
        e.preventDefault();
        remove();
      }
    }
    function up(e: KeyboardEvent) {
      if (e.code === "Space") space.current = false;
    }
    function reset() {
      space.current = false;
    }
    function paste(e: ClipboardEvent) {
      if (outside(e) || drag.current) return;
      if (
        e.target instanceof HTMLElement &&
        e.target.closest("input,textarea,[contenteditable=true]")
      )
        return;
      const f = Array.from(e.clipboardData?.files || []).find((f) =>
        f.type.startsWith("image/"),
      );
      if (f) {
        e.preventDefault();
        image(f);
      }
    }
    function wheel(e: WheelEvent) {
      e.preventDefault();
      if (!drag.current) zoom(Math.exp(-e.deltaY * 0.002), world(e));
    }
    const el = svg.current!;
    el.addEventListener("wheel", wheel, { passive: false });
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", reset);
    window.addEventListener("paste", paste);
    return () => {
      el.removeEventListener("wheel", wheel);
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", reset);
      window.removeEventListener("paste", paste);
    };
  });
  function hit(e: PE, shapes: Shape[], bind = false) {
    for (const el of document.elementsFromPoint(e.clientX, e.clientY)) {
      const id = el.closest("[data-shape]")?.getAttribute("data-shape");
      if (id) {
        const a = shapes.find((a) => a.id === id);
        if (a && (!bind || (!isConnector(a.kind) && a.kind !== "pen")))
          return a;
      }
    }
  }
  function down(e: PE<SVGSVGElement>) {
    if (drag.current || e.button > 1) return;
    if (editor) {
      if (document.activeElement instanceof HTMLTextAreaElement)
        document.activeElement.blur();
      return;
    }
    setMenu(undefined);
    const target = e.target as Element,
      mode =
        space.current || e.button === 1
          ? "hand"
          : target.hasAttribute("data-resize")
            ? "resize"
            : tool;
    const a = mode === "resize" ? chosen : hit(e, items, isConnector(mode)),
      start = world(e);
    if (mode === "select" && a) {
      const action = target.closest("[data-act]")?.getAttribute("data-act");
      if (action === "open")
        return a.kind === "task"
          ? openTask(a.value!)
          : go(a.kind === "schedule" ? "calendar" : "notes", a.value);
      if (action === "check" && a.kind === "schedule") {
        const entry = data.schedule.find((s) => s.id === a.value);
        if (!entry || entry.completed) return;
        if (nextDates(entry, now).ask) return finish(entry.id);
        return update((d) => {
          const row = d.schedule.find((s) => s.id === a.value);
          if (row) complete(row, Date.now());
        });
      }
      if (action === "check")
        return update((d) => {
          const task = d.tasks.find((t) => t.id === a.value);
          if (task) move(task, task.stage === "done" ? "todo" : "done");
        });
    }
    if (mode === "text") {
      e.preventDefault();
      beginText({ ...start, id: uid(), kind: "text", w: 0, h: 32.4, color });
      return;
    }
    e.currentTarget.focus();
    e.currentTarget.setPointerCapture(e.pointerId);
    const d: Drag = { pointer: e.pointerId, items, start, view: v, mode };
    drag.current = d;
    if (mode === "hand") return;
    if (mode === "select" || mode === "resize") {
      select(a?.id);
      d.shape = a;
      return;
    }
    select(undefined);
    if (mode === "eraser") {
      motion(e);
      return;
    }
    d.shape = {
      ...start,
      w: 0,
      h: 0,
      id: uid(),
      kind: mode,
      color,
      ...(mode === "pen"
        ? { points: [[0, 0]] }
        : isConnector(mode)
          ? { from: a?.id }
          : {}),
    };
    if (mode === "pen") motion(e);
  }
  function motion(e: PE<SVGSVGElement>) {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    const { mode, start, shape: a, view } = d,
      p = world(e, view),
      dx = p.x - start.x,
      dy = p.y - start.y;
    if (mode === "hand") {
      d.camera = { x: view.x - dx, y: view.y - dy, z: view.z };
      setCamera(d.camera);
      return;
    }
    if (mode === "eraser") {
      const prev = d.next || d.items,
        found = hit(e, prev);
      if (!found) return;
      d.next = connect(prev.filter((i) => i !== found));
    } else if (a) {
      let n = { ...a };
      if (mode === "select") {
        if (!d.next && Math.hypot(dx, dy) * view.z < 3) return;
        n.x += dx;
        n.y += dy;
        delete n.from;
        delete n.to;
      } else if (mode === "resize") {
        if (isConnector(a.kind)) {
          n.w += dx;
          n.h += dy;
          n.to = hit(e, d.items, true)?.id;
        } else {
          n.w = Math.max(8 / view.z, a.w + dx);
          n.h = Math.max(8 / view.z, a.h + dy);
          if (["text", "image", "task", "note", "schedule"].includes(a.kind)) {
            const scale = Math.max(
              0.05,
              (n.w * a.w + n.h * a.h) / (a.w * a.w + a.h * a.h),
            );
            n.w = a.w * scale;
            n.h = a.h * scale;
          }
          if (isFrame(a.kind) && a.value) {
            const fitted = layout(n).shape;
            n.w = fitted.w;
            n.h = fitted.h;
          }
          if (a.points)
            n.points = a.points.map(([x, y]) => [
              (x * n.w) / a.w,
              (y * n.h) / a.h,
            ]);
        }
      } else if (mode === "pen") {
        const pts = a.points!;
        const last = pts[pts.length - 1];
        if (Math.hypot(last[0] - dx, last[1] - dy) * view.z > 0.65)
          pts.push([dx, dy]);
      } else if (isConnector(mode)) {
        const dest = hit(e, d.items, true);
        n.to = dest?.id === a.from ? undefined : dest?.id;
        n.w = dx;
        n.h = dy;
      } else Object.assign(n, bounds({ ...a, w: dx, h: dy }));
      if (mode === "pen") {
        d.next = [...d.items, n];
        setPreview(d.next);
        return;
      }
      d.next = connect(
        mode === "select" || mode === "resize"
          ? d.items.map((i) => (i === a ? n : i))
          : [...d.items, n],
      );
    }
    if (d.next) setPreview(d.next);
  }
  function end(e: PE<SVGSVGElement>) {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    if (d.camera) persist(d.items, d.camera, false);
    if (d.next) {
      const a = d.next[d.next.length - 1];
      if (d.mode === "pen") {
        const pts = a.points!;
        let left = 0,
          top = 0,
          right = 0,
          bottom = 0;
        for (const [x, y] of pts) {
          left = Math.min(left, x);
          right = Math.max(right, x);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
        }
        d.next[d.next.length - 1] = {
          ...a,
          x: a.x + left,
          y: a.y + top,
          w: Math.max(1, right - left),
          h: Math.max(1, bottom - top),
          points: pts.map(([x, y]) => [x - left, y - top]),
        };
      } else if (!["eraser", "select", "resize"].includes(d.mode)) {
        if (Math.hypot(a.w, a.h) * v.z < 3) {
          cancel();
          return;
        }
        select(a.id);
        setTool("select");
      }
      persist(d.next);
    }
    cancel();
  }
  const box = chosen && bounds(chosen),
    pad = 6 / v.z;
  const refs =
    menu === "link"
      ? [
          ...data.tasks
            .filter((t) => !t.deleted && !t.archived)
            .map((t) => ({
              kind: "task" as const,
              id: t.id,
              label: t.title,
              tag: tr("任务"),
            })),
          ...data.notes
            .filter((n) => !n.deleted)
            .map((n) => ({
              kind: "note" as const,
              id: n.id,
              label: noteText(n),
              tag: tr("随记"),
            })),
          ...data.schedule
            .filter((s) => !s.deleted && !s.completed)
            .map((s) => ({ s, slot: currentSlot(s) }))
            .sort((a, b) => b.slot.day.localeCompare(a.slot.day))
            .map(({ s, slot }) => ({
              kind: "schedule" as const,
              id: s.id,
              label: slot.title,
              tag: dayLabel(slot.day, now),
            })),
        ].filter((r) => r.label.toLowerCase().includes(query.toLowerCase()))
      : [];
  return (
    <div className="nb-canvas panel">
      <svg
        className="nb-surface"
        tabIndex={0}
        aria-label={tr("画布")}
        ref={svg}
        {...dropFiles((files, e) => {
          const at = world(e);
          files
            .filter((f) => f.type.startsWith("image/"))
            .forEach((f, i) =>
              image(f, { x: at.x + i * 24, y: at.y + i * 24 }),
            );
        })}
        style={{
          cursor:
            tool === "select"
              ? "default"
              : tool === "hand"
                ? "grab"
                : tool === "text"
                  ? "text"
                  : "crosshair",
          backgroundPosition: `calc(50% - ${v.x * v.z}px) calc(50% - ${v.y * v.z}px)`,
          backgroundSize: `${24 * v.z * 2 ** -Math.floor(Math.log2(v.z))}px ${24 * v.z * 2 ** -Math.floor(Math.log2(v.z))}px`,
        }}
        onDoubleClick={(e) => {
          if (tool !== "select" || space.current || e.button !== 0) return;
          const node = document.elementFromPoint(e.clientX, e.clientY);
          const id = node?.closest("[data-shape]")?.getAttribute("data-shape");
          const a = items.find((i) => i.id === id);
          if (node?.closest("[data-resize],[data-act]")) return;
          if (!a)
            beginText({
              ...world(e),
              id: uid(),
              kind: "text",
              w: 0,
              h: 32.4,
              color,
            });
          else if (a.kind === "text" || isFrame(a.kind) || isConnector(a.kind))
            beginText(a);
        }}
        onPointerDown={down}
        onPointerMove={motion}
        onPointerUp={end}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
      >
        <g style={{ transform: "translate(50%,50%)" }}>
          <g transform={`scale(${v.z}) translate(${-v.x} ${-v.y})`}>
            <g ref={group}>
              {visible.map((a) => {
                const t =
                  a.kind === "task"
                    ? data.tasks.find((t) => t.id === a.value && !t.deleted)
                    : undefined;
                const n =
                  a.kind === "note"
                    ? data.notes.find((n) => n.id === a.value && !n.deleted)
                    : undefined;
                const s =
                  a.kind === "schedule"
                    ? data.schedule.find((s) => s.id === a.value && !s.deleted)
                    : undefined;
                return (
                  <Mark
                    key={a.id + String(fontsReady) + language()}
                    a={a}
                    editing={editor?.id === a.id}
                    label={
                      t?.title ??
                      (n && noteText(n)) ??
                      (s && currentSlot(s).title)
                    }
                    tag={
                      a.kind === "task"
                        ? tr("任务")
                        : a.kind === "note"
                          ? tr("随记")
                          : s && planTag(s, now)
                    }
                    check={!!t || s?.kind === "reminder"}
                    done={t?.stage === "done" || !!s?.completed}
                  />
                );
              })}
            </g>
            {box && chosen && (
              <g stroke="#839f58" strokeWidth={1.5 / v.z}>
                <rect
                  pointerEvents="none"
                  x={box.x - pad}
                  y={box.y - pad}
                  width={box.w + 2 * pad}
                  height={box.h + 2 * pad}
                  rx={pad}
                  fill="none"
                  strokeDasharray={`${pad} ${pad / 2}`}
                />
                <circle
                  data-resize=""
                  cx={chosen.x + chosen.w + (chosen.w < 0 ? -pad : pad)}
                  cy={chosen.y + chosen.h + (chosen.h < 0 ? -pad : pad)}
                  r={pad}
                  fill="white"
                  style={{ cursor: "nwse-resize" }}
                />
              </g>
            )}
          </g>
        </g>
      </svg>
      {editor && writing && (
        <textarea
          key={editor.id}
          autoFocus
          aria-label={tr("文字")}
          className="nb-editor"
          style={{
            left: `calc(50% + ${(editor.x + (centered ? editor.w / 2 : 0) - v.x) * v.z}px)`,
            top: `calc(50% + ${(editor.y + (centered ? editor.h / 2 : 0) - v.y) * v.z}px)`,
            width: writing.inputWidth,
            height: writing.height + 1,
            fontSize: writing.size,
            transformOrigin: centered ? "center" : "top left",
            transform: `${centered ? "translate(-50%, -50%)" : ""} scale(${v.z})`,
            textAlign: centered ? "center" : "left",
            fontFamily: handwriting,
            color: editor.color,
          }}
          value={draft}
          onChange={(e) => setDraft(e.currentTarget.value)}
          wrap={isFrame(editor.kind) ? "soft" : "off"}
          onBlur={(e) => finishText(editor, e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Escape") edit(undefined);
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }}
        />
      )}
      <div className="nb-bar nb-top">
        {tools.map(([key, title, Icon]) => (
          <button
            key={key}
            className="icon"
            title={tr(title)}
            aria-pressed={key === tool}
            onClick={() => {
              setTool(key);
              select(undefined);
              setMenu(undefined);
              svg.current?.focus();
            }}
          >
            <Icon size={18} />
          </button>
        ))}
        <i />
        {["", "#e06853", "#538bce", "#72a55c"].map((ink, i) => (
          <button
            className="nb-ink"
            key={ink}
            title={tr(["墨色", "珊瑚", "蓝色", "草绿"][i])}
            aria-pressed={(chosen?.color ?? color ?? "") === ink}
            onClick={() => {
              setColor(ink || undefined);
              if (chosen)
                persist(
                  items.map((a) =>
                    a === chosen ? { ...a, color: ink || undefined } : a,
                  ),
                );
            }}
          >
            <span style={{ background: ink || "currentColor" }} />
          </button>
        ))}
        <i />
        <button
          className="icon"
          title={tr("添加图片")}
          onClick={() => file.current?.click()}
        >
          <ImagePlus size={18} />
        </button>
        <input
          hidden
          ref={file}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) image(f);
            e.target.value = "";
          }}
        />
        <button
          className="icon"
          title={tr("添加引用")}
          aria-pressed={menu === "link"}
          onClick={() => {
            search("");
            setMenu(menu === "link" ? undefined : "link");
          }}
        >
          <Link2 size={18} />
        </button>
      </div>
      {menu === "link" && (
        <div className="nb-pop nb-links">
          <input
            autoFocus
            className="field"
            aria-label={tr("搜索")}
            placeholder={tr("搜索")}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {refs.map((r) => (
            <button
              key={r.id}
              onClick={() => {
                const next = read(insertReference(scene, r.kind, r.id));
                add(next.items[next.items.length - 1]);
                setMenu(undefined);
              }}
            >
              <small>{r.tag}</small>
              <span>{r.label}</span>
            </button>
          ))}
          {!refs.length && <small>{tr("暂无匹配内容")}</small>}
        </div>
      )}
      <div className="nb-bar nb-left">
        <button
          className="icon"
          title={tr("撤销")}
          disabled={!past.current.length}
          onClick={() => history()}
        >
          <Undo2 size={17} />
        </button>
        <button
          className="icon"
          title={tr("重做")}
          disabled={!future.current.length}
          onClick={() => history(true)}
        >
          <Redo2 size={17} />
        </button>
        {chosen && (
          <button className="icon" title={tr("删除所选")} onClick={remove}>
            <Trash2 size={17} />
          </button>
        )}
      </div>
      <div className="nb-bar nb-right">
        <button className="icon" title={tr("缩小")} onClick={() => zoom(0.8)}>
          <Minus size={16} />
        </button>
        <button title={tr("实际大小")} onClick={() => zoom(1 / v.z)}>
          {Math.round(v.z * 100)}%
        </button>
        <button className="icon" title={tr("放大")} onClick={() => zoom(1.25)}>
          <Plus size={16} />
        </button>
        <button className="icon" title={tr("适应画布")} onClick={fit}>
          <Scan size={17} />
        </button>
        <i />
        <button
          className="icon"
          title={tr("导出")}
          disabled={!items.length}
          onClick={() => setMenu(menu === "save" ? undefined : "save")}
        >
          <Download size={17} />
        </button>
      </div>
      {finishing && data.schedule.some((s) => s.id === finishing) && (
        <CompleteReminder
          p={p}
          entry={data.schedule.find((s) => s.id === finishing)!}
          close={() => finish(undefined)}
        />
      )}
      {menu === "save" && (
        <div className="nb-pop nb-save">
          {(["png", "svg"] as const).map((format) => (
            <button
              key={format}
              onClick={() => {
                setMenu(undefined);
                saveDrawing(group.current!, b.name, format).catch(() =>
                  toast(tr("导出失败")),
                );
              }}
            >
              {tr("导出")} {format.toUpperCase()}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
