import type { Submission } from "./ai/writes";
import { invoke } from "@tauri-apps/api/core";
import { listen, emitTo } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { notificationStatus } from "./notifications";
import { register, unregisterAll } from "@tauri-apps/plugin-global-shortcut";
import { useEffect, useRef } from "react";
import { flushPendingWrites, mac, native } from "./storage";
import { alarmsFor } from "./alarms";
import { selectedRefs } from "./access";
import { addDaily } from "./dailyList";
import { current, t } from "./i18n";
import {
  localDay,
  task,
  note,
  type Data,
  type Props,
  type Area,
  type Task,
} from "./model";
export type Entry = {
  kind: "note" | "task" | "daily";
  to?: "capture" | "ask";
  body: string;
  area: Area;
  priority?: Task["priority"];
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const capture = (kind: string) =>
  invoke("capture", {
    kind,
    dark: document.documentElement.dataset.theme === "dark",
    lang: current(),
  });
const ask = () =>
  invoke("ask", {
    refs: selectedRefs(),
    dark: document.documentElement.dataset.theme === "dark",
    lang: current(),
  });
let shortcuts = Promise.resolve();
// Keep the native listener alive for the window lifetime. A queued blur
// can arrive after the webview has already dismissed a dialog.
export const desktopFocus = new EventTarget();
export function useSystem(
  p: Props,
  read: () => Data,
  close: (quit: boolean) => void,
) {
  const {
    toast,
    data: { tasks, schedule, loans, settings: s },
  } = p;
  useEffect(() => {
    if (!native) return;
    const listeners = [
      getCurrentWindow().onFocusChanged(({ payload }) => {
        desktopFocus.dispatchEvent(new Event(payload ? "focus" : "blur"));
      }),
      listen<boolean>("closing", (e) => close(e.payload)),
      listen<string>("quick", (e) => capture(e.payload)),
      listen<{ id: string; batch: Submission }>("changes", async (e) => {
        const { id, batch } = e.payload;
        if (!uuid.test(id)) return;
        try {
          const { submitBatch } = await import("./ai/writes");
          const outputs = await submitBatch(p.commitData!, batch);
          await emitTo("ask", "changes-saved", { id, outputs });
        } catch (err) {
          await emitTo("ask", "changes-saved", {
            id,
            error: String(err),
          }).catch(() => {});
        }
      }),
      listen<Entry>("entry", async (e) => {
        const { body, area, kind } = e.payload;
        const to = e.payload.to === "ask" ? "ask" : "capture";
        if (!body.trim()) return;
        try {
          await p.commitData!((d) => {
            if (kind === "daily")
              addDaily(d, localDay(Date.now()), body.split(/\r?\n/));
            else if (kind === "task") {
              const row = {
                ...task(body, area === "life" ? "life" : "work"),
                priority: e.payload.priority ?? 2,
              };
              d.tasks.unshift(row);
            } else d.notes.unshift(note(body));
          });
        } catch {
          await emitTo(to, "saved", false);
          return;
        }
        await emitTo(to, "saved", true);
      }),
    ];
    return () => listeners.forEach((u) => u.then((stop) => stop()));
  }, []);
  useEffect(() => {
    if (!native) return;
    shortcuts = shortcuts
      .then(async () => {
        await unregisterAll();
        const key = s.ai.askKey;
        if (key)
          await register(key, (e) => {
            if (e.state === "Pressed")
              ask().catch(() => toast(t("无法打开 AI 窗口")));
          }).catch(() =>
            toast(
              t("全局快捷键不可用") +
                " · " +
                key.replace("CommandOrControl", "Ctrl/⌘"),
            ),
          );
      })
      .catch(() => toast(t("全局快捷键不可用")));
  }, [s.ai.askKey]);
  const today = localDay(p.now);
  // Restoring a backup seeds the clock without causing an OS permission sheet.
  const previous = useRef<Set<string> | undefined>(undefined);
  const previousDay = useRef(today);
  const checked = useRef(false);
  useEffect(() => {
    if (!native) return;
    const alarms = alarmsFor({ tasks, schedule, loans }, Date.now());
    void invoke("schedule", { alarms }).catch(() => toast(t("提醒服务不可用")));
    const before = previous.current;
    const rolledOver = previousDay.current !== today;
    previousDay.current = today;
    previous.current = new Set(alarms.map((a) => a.key));
    if (!mac || checked.current || !before || rolledOver) return;
    const added = alarms.filter((a) => !before.has(a.key));
    if (!added.length) return;
    void flushPendingWrites().then(
      async () => {
        if (checked.current || !added.some((a) => previous.current?.has(a.key)))
          return;
        checked.current = true;
        try {
          const status = await notificationStatus(true);
          if (status === "denied") toast(t("系统通知未开启"));
        } catch {
          checked.current = false;
          toast(t("提醒服务不可用"));
        }
      },
      () => {},
    );
  }, [tasks, schedule, loans, today]);
}
