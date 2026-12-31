import { drag as windowDrag } from "./storage";
import { useEffect, useRef, useState } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Check } from "lucide-react";
import { Priority } from "./Priority";
import { areas, type Area, type Task } from "./model";
import { pick, setLanguage, t, type Lang } from "./i18n";
export type Kind = "daily" | "task" | "note";
export const kindLabel = (kind: Kind) =>
  kind === "daily"
    ? pick("今日", "Today")
    : t(kind === "task" ? "任务" : "随记");
// One text, saved wherever the selected kind says. Shared by the quick
// window and the tray capture window; the main window owns the write.
export function useEntry(to: "ask" | "capture", finish: () => void) {
  const [body, setBody] = useState("");
  const [area, setArea] = useState<Area>("work");
  const [priority, setPriority] = useState<Task["priority"]>(2);
  const [state, set] = useState<"idle" | "busy" | "saved" | "error">("idle");
  const waiting = useRef(false);
  const done = useRef(finish);
  done.current = finish;
  useEffect(() => {
    let timer: number;
    // Window listeners also hear events addressed to other windows.
    const off = listen<boolean>("saved", (e) => {
      if (!waiting.current) return;
      waiting.current = false;
      if (!e.payload) return set("error");
      setBody("");
      setPriority(2);
      set("saved");
      timer = window.setTimeout(() => {
        set("idle");
        done.current();
      }, 380);
    });
    return () => {
      clearTimeout(timer);
      void off.then((f) => f());
    };
  }, []);
  async function save(kind: Kind) {
    if (waiting.current || state === "saved" || !body.trim()) return;
    waiting.current = true;
    set("busy");
    try {
      await emitTo("main", "entry", {
        kind,
        area,
        body,
        to,
        ...(kind === "task" && { priority }),
      });
    } catch {
      waiting.current = false;
      set("error");
    }
  }
  return {
    body,
    area,
    priority,
    state,
    save,
    setArea,
    setPriority,
    write(text: string) {
      setBody(text);
      if (state === "error") set("idle");
    },
  };
}
export function EntryFields({
  kind,
  entry,
  focusKey,
}: {
  kind: Kind;
  entry: ReturnType<typeof useEntry>;
  focusKey?: unknown;
}) {
  const { body, state } = entry;
  const field = useRef<HTMLTextAreaElement>(null);
  const locked = state === "busy" || state === "saved";
  useEffect(() => field.current?.focus(), [kind, focusKey, state === "error"]);
  return (
    <>
      <textarea
        ref={field}
        className="field"
        rows={kind === "note" ? 8 : 2}
        readOnly={locked}
        aria-label={kind === "task" ? t("任务名称") : kindLabel(kind)}
        value={body}
        onChange={(e) => entry.write(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (
            e.key === "Enter" &&
            !e.shiftKey &&
            (kind !== "note" || e.metaKey || e.ctrlKey)
          ) {
            e.preventDefault();
            void entry.save(kind);
          }
        }}
      />
      <div className="row">
        {kind === "task" && (
          <>
            <div className="tabbed" role="group" aria-label={t("区域")}>
              {(Object.keys(areas) as Area[]).map((a) => (
                <button
                  key={a}
                  aria-pressed={entry.area === a}
                  onClick={() => entry.setArea(a)}
                >
                  {t(areas[a])}
                </button>
              ))}
            </div>
            <Priority value={entry.priority} change={entry.setPriority} />
          </>
        )}
        <small
          role="status"
          className={state === "error" ? "danger" : undefined}
          style={{ marginLeft: "auto" }}
        >
          {state === "error"
            ? t("保存失败")
            : kind === "note"
              ? "Ctrl / ⌘ + Enter"
              : "Enter"}
        </small>
        <button
          className="primary"
          disabled={state !== "saved" && (state === "busy" || !body.trim())}
          onClick={() => void entry.save(kind)}
        >
          {state === "saved" ? (
            <Check
              size={18}
              aria-label={pick("已保存", "Saved")}
              style={{ animation: "pip 0.3s var(--spring)" }}
            />
          ) : (
            t("保存")
          )}
        </button>
      </div>
    </>
  );
}
export default function Capture() {
  const params = new URLSearchParams(location.search);
  const [kind, set] = useState<Kind>(
    params.get("capture") === "task" ? "task" : "note",
  );
  const [focus, refocus] = useState(0);
  const [, relabel] = useState<Lang>();
  const hide = () => void getCurrentWindow().destroy();
  const entry = useEntry("capture", hide);
  useEffect(() => {
    const theme = (dark: boolean) => {
      document.documentElement.dataset.theme = dark ? "dark" : "light";
    };
    theme(params.get("dark") === "true");
    const off = listen<[Kind, boolean, Lang]>("mode", (e) => {
      // The quick window's "mode" event starts with a boolean.
      if (typeof e.payload[0] !== "string") return;
      set(e.payload[0]);
      theme(e.payload[1]);
      relabel(setLanguage(e.payload[2]));
      refocus((n) => n + 1);
    });
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing && e.keyCode !== 229) hide();
    };
    window.addEventListener("keydown", key);
    return () => {
      void off.then((f) => f());
      window.removeEventListener("keydown", key);
    };
  }, []);
  return (
    <div className="capture" {...windowDrag}>
      <div className="row" {...windowDrag}>
        <div className="tabbed">
          {(["daily", "task", "note"] as const).map((k) => (
            <button key={k} aria-pressed={kind === k} onClick={() => set(k)}>
              {kindLabel(k)}
            </button>
          ))}
        </div>
      </div>
      <EntryFields kind={kind} entry={entry} focusKey={focus} />
    </div>
  );
}
