import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type UIEvent,
} from "react";
import {
  Check,
  Eye,
  FilePenLine,
  Hash,
  ListTodo,
  Maximize2,
  Minimize2,
  Type,
} from "lucide-react";
import { flushPendingWrites } from "./storage";
import { note, type Attachment, type Note, type Props } from "./model";
import { Modal, FilePicker, Files, addFiles } from "./Content";
import NoteBody from "./NoteBody";
import { checkLines, continueList } from "./noteKeys";
import { dropFiles } from "./drop";
import { pick, t } from "./i18n";

/** How far a scroller is, 0 to 1, so reading and editing share a position. */
export const portion = (el: HTMLElement) =>
  el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight);
export function settle(el: HTMLElement, at: number) {
  el.scrollTop = at * (el.scrollHeight - el.clientHeight);
}

type EditorProps = Pick<Props, "update" | "toast"> & {
  /** The note to edit; without one this is the quick composer. */
  source?: Note;
  /** Opens in focus mode, rendered. */
  reading?: boolean;
  place?: RefObject<number>;
  /**
   * quiet: the save came from using another part of the page.
   * keyed: it was asked for from inside the editor.
   */
  finish: (quiet: boolean, id: string, keyed: boolean) => void;
};

export default function NoteEditor({
  reading = false,
  source,
  place,
  finish,
  update,
  toast,
}: EditorProps) {
  const [initial] = useState(() => source ?? note(""));
  const [draft, render] = useState(initial);
  const current = useRef(initial);
  // What the store last received, so saving only writes fields changed here.
  const base = useRef(initial);
  const [open, setOpen] = useState(false);
  const [named, showTitle] = useState(!!initial.title);
  const titled = named || !!source;
  const [preview, toggle] = useState(reading);
  const [focus, enlarge] = useState(reading);
  const [over, hover] = useState(false);
  const focused = useRef(focus);
  focused.current = focus;
  const input = useRef<HTMLTextAreaElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLElement>(null);
  const line = !source && !focus && !open && !titled && !preview;
  // In the reading pane the text fills the space instead of growing.
  const fill = !!source && !focus;
  useLayoutEffect(() => {
    const el = input.current;
    if (!el || fill) return;
    if (line) {
      // At rest the stylesheet sets a single line.
      el.style.height = "";
      return;
    }
    function resize() {
      if (!el) return;
      const top = el.scrollTop;
      el.style.height = "auto";
      el.style.height = el.scrollHeight + 2 + "px";
      el.scrollTop = top;
    }
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [draft.body, focus, preview, line, titled]);
  // Runs after the text is sized, so the panel unfolds to its real height.
  const height = useRef(0);
  const shape = useRef(line);
  useLayoutEffect(() => {
    const turned = shape.current !== line;
    shape.current = line;
    const el = editor.current;
    if (!el || source || focus) return;
    const from = height.current;
    const to = el.offsetHeight;
    height.current = to;
    if (
      turned &&
      from &&
      from !== to &&
      !matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      el.animate(
        [
          { height: from + "px", overflow: "hidden" },
          { height: to + "px", overflow: "hidden" },
        ],
        { duration: 180, easing: "cubic-bezier(0.22, 0.75, 0.28, 1)" },
      );
  });
  useLayoutEffect(() => {
    const el = preview ? page.current : input.current;
    if (el && fill && place) settle(el, place.current);
  }, [preview, fill]);
  function track(e: UIEvent<HTMLElement>) {
    if (fill && place) place.current = portion(e.currentTarget);
  }
  // Saving with a button or shortcut leaves the composer ready for the next.
  const again = useRef(false);
  useLayoutEffect(() => {
    if (!again.current || !input.current || focus) return;
    again.current = false;
    input.current.focus();
  });
  const mounted = useRef(true);
  function replace(next: Note) {
    current.current = next;
    render(next);
    setOpen(true);
  }
  const blank = (row: Note) =>
    !row.title?.trim() && !row.body.trim() && !row.files.length;
  function commit(row: Note) {
    if (blank(row)) return;
    const from = base.current;
    base.current = row;
    const at = Date.now();
    const title = row.title?.trim();
    update((d) => {
      const existing = d.notes.find((n) => n.id === row.id);
      if (existing) {
        if (
          row.title === from.title &&
          row.body === from.body &&
          row.files === from.files
        )
          return;
        if (row.title !== from.title) {
          if (title) existing.title = title;
          else delete existing.title;
        }
        if (row.body !== from.body) existing.body = row.body;
        if (row.files !== from.files) existing.files = row.files;
        existing.updated = at;
      } else if (!source) {
        const added = { ...row, created: at, updated: at };
        if (title) added.title = title;
        else delete added.title;
        d.notes.unshift(added);
      }
    });
  }
  function rest() {
    enlarge(false);
    toggle(false);
    showTitle(!!source?.title);
    const next = source ?? note("");
    base.current = next;
    replace(next);
    setOpen(false);
  }
  // Saving moves the page, so a press elsewhere is allowed to land first.
  const pressed = useRef<Element | null>(null);
  const latest = useRef(save);
  latest.current = save;
  useEffect(() => {
    mounted.current = true;
    function press(e: PointerEvent) {
      const at = e.target as Element;
      pressed.current =
        focused.current || editor.current?.contains(at) ? null : at;
    }
    function release(e: PointerEvent) {
      const at = pressed.current;
      // Scrollbars swallow the release; the next plain move stands in for it.
      if (!at || (e.type === "pointermove" && e.buttons)) return;
      pressed.current = null;
      const quiet = !!at.closest(".nn-list, .nn-tags, .nn-tools, .nn-pane");
      setTimeout(() => {
        if (
          mounted.current &&
          !focused.current &&
          !editor.current?.contains(document.activeElement)
        )
          void latest.current(quiet);
      });
    }
    const ends = ["pointerup", "pointercancel", "pointermove"] as const;
    document.addEventListener("pointerdown", press, true);
    for (const type of ends) document.addEventListener(type, release, true);
    return () => {
      document.removeEventListener("pointerdown", press, true);
      for (const type of ends)
        document.removeEventListener(type, release, true);
      mounted.current = false;
      if (current.current !== initial) commit(current.current);
    };
  }, []);
  const [saving, setSaving] = useState(false);
  async function save(quiet = false, keyed = false) {
    if (saving) return;
    const row = current.current;
    if (blank(row)) {
      rest();
      if (source) finish(quiet, row.id, keyed);
      return;
    }
    if (row !== initial) {
      commit(row);
      if (focus) {
        setSaving(true);
        try {
          await flushPendingWrites();
        } catch {
          toast(t("随记保存失败"));
          return;
        } finally {
          setSaving(false);
        }
        if (!mounted.current || current.current !== row) return;
      }
    }
    rest();
    again.current = keyed && !source;
    finish(quiet, row.id, keyed);
  }
  function attach(added: Attachment[]) {
    if (!added.length) return;
    if (mounted.current && current.current.id === draft.id) {
      replace({
        ...current.current,
        files: [...current.current.files, ...added],
      });
    } else {
      update((d) => {
        const existing = d.notes.find((n) => n.id === draft.id);
        if (existing) existing.files.push(...added);
        else if (!source)
          d.notes.unshift({
            ...draft,
            files: added,
            created: Date.now(),
            updated: Date.now(),
          });
      });
    }
  }
  async function add(files: File[]) {
    try {
      attach(await addFiles(files));
    } catch {
      toast(t("附件添加失败"));
    }
  }
  const panel = (
    <section
      ref={editor}
      className={
        "nn-editor" + (fill ? "" : " panel") + (line ? " nn-line" : "")
      }
      data-over={over || undefined}
      tabIndex={-1}
      onBlur={(e) => {
        if (
          focus ||
          pressed.current ||
          e.currentTarget.contains(e.relatedTarget)
        )
          return;
        // Only the window lost focus: keep the words, stay in the text.
        if (source && document.activeElement === e.target)
          commit(current.current);
        else save();
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        const done =
          e.key === "Enter"
            ? e.ctrlKey || e.metaKey
            : e.key === "Escape" &&
              fill &&
              !(e.target as Element).closest("dialog");
        if (!done) return;
        e.preventDefault();
        save(false, true);
      }}
      onPaste={(e) => {
        const files = Array.from(e.clipboardData.files);
        if (!files.length) return;
        e.preventDefault();
        void add(files);
      }}
      {...dropFiles((files) => void add(files), hover)}
    >
      {preview ? (
        <div className="nn-preview" tabIndex={0} ref={page} onScroll={track}>
          {draft.title?.trim() && <h2 className="nn-title">{draft.title}</h2>}
          <NoteBody
            body={draft.body}
            commit={(before, after) => {
              if (current.current.body !== before) return false;
              replace({ ...current.current, body: after });
              return true;
            }}
          />
        </div>
      ) : (
        <div className={titled ? "nn-write titled" : "nn-write"}>
          {titled ? (
            <input
              className="nn-title"
              autoFocus={!source && !draft.title}
              value={draft.title ?? ""}
              aria-label={pick("标题", "Title")}
              placeholder={pick("标题", "Title")}
              onChange={(e) => replace({ ...draft, title: e.target.value })}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey) return;
                if (e.key === "Backspace" && !draft.title) showTitle(false);
                else if (e.key !== "Enter" && e.key !== "ArrowDown") return;
                e.preventDefault();
                input.current?.focus();
              }}
            />
          ) : (
            <button
              className="icon"
              title={pick("添加标题", "Add title")}
              onClick={() => showTitle(true)}
            >
              <Type size={16} />
            </button>
          )}
          <textarea
            autoFocus
            data-focus
            rows={1}
            ref={input}
            value={draft.body}
            aria-label={t(source ? "编辑随记" : "新随记")}
            placeholder={t("记下此刻…")}
            onScroll={track}
            onChange={(e) => replace({ ...draft, body: e.target.value })}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (
                e.key === "Enter" &&
                !(e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) &&
                continueList(e.currentTarget)
              )
                e.preventDefault();
            }}
          />
        </div>
      )}
      <Files
        files={draft.files}
        onRemove={(file) => {
          // The pressed button goes away; keep the keyboard in the editor.
          (input.current ?? editor.current)?.focus();
          replace({
            ...current.current,
            files: current.current.files.filter((f) => f.id !== file.id),
          });
        }}
      />
      <footer
        role="toolbar"
        aria-label={pick("随记工具", "Note tools")}
        onKeyDown={(e) => {
          const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
          if (!step) return;
          const tools = Array.from(
            e.currentTarget.querySelectorAll<HTMLElement>("button"),
          );
          const at = tools.indexOf(e.target as HTMLElement);
          if (at < 0) return;
          e.preventDefault();
          tools[(at + step + tools.length) % tools.length].focus();
        }}
      >
        <button
          title={t(focus ? "退出专注" : "专注编辑")}
          className="icon"
          onClick={() => {
            if (reading) save();
            else enlarge(!focus);
          }}
        >
          {focus ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </button>
        {!preview && !line && (
          <button
            className="icon"
            title={t("添加标签")}
            onClick={() => {
              const field = input.current!;
              const prefix =
                field.selectionStart &&
                !/\s/.test(field.value[field.selectionStart - 1])
                  ? " #"
                  : "#";
              field.setRangeText(
                prefix,
                field.selectionStart,
                field.selectionStart,
                "end",
              );
              replace({ ...draft, body: field.value });
              field.focus();
            }}
          >
            <Hash size={17} />
          </button>
        )}
        <FilePicker onPick={add} />
        {!preview && (
          <button
            className="icon"
            title={pick("清单", "Checklist")}
            onClick={() => checkLines(input.current!)}
          >
            <ListTodo size={17} />
          </button>
        )}
        {!line && (
          <>
            <button
              className="icon"
              title={t(preview ? "继续编辑" : "预览 Markdown")}
              onClick={() => toggle(!preview)}
            >
              {preview ? <FilePenLine size={17} /> : <Eye size={17} />}
            </button>
            <button
              className="primary"
              title={t("保存随记")}
              onClick={() => save(false, true)}
            >
              <Check size={18} />
            </button>
          </>
        )}
      </footer>
    </section>
  );
  return focus ? (
    <Modal
      wide
      title={t("随记")}
      busy={saving}
      close={() => {
        if (reading) save();
        else enlarge(false);
      }}
    >
      {panel}
    </Modal>
  ) : (
    panel
  );
}
