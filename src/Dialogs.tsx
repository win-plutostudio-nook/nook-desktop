import { produce } from "immer";
import { Related } from "./Related";
import { Schedule } from "./Schedule";
import { NotificationSettings } from "./NotificationSettings";
import { Changelog } from "./Changelog";
import { LockSettings } from "./Lock";
import { MeetingLinks } from "./MeetingLinks";
import { MeetingPrefs } from "./MeetingSettings";
import { cleanTrash, expiredTrash } from "./logic";
import { Priority } from "./Priority";
import { setQuickRefs } from "./access";
import { expiredChats, purgeChats } from "./ai/store";
import { visible, plain } from "./checklist";
import { digest } from "./noteDigest";
import { currentSlot } from "./planner";
import { useEffect, useMemo, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { version } from "../package.json";
import {
  Archive,
  ArrowUpRight,
  Ellipsis,
  ChevronDown,
  Download,
  Eye,
  History,
  PenLine,
  Presentation,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import {
  areas,
  stages,
  trashPeriods,
  move,
  localDay,
  time,
  board,
  type Area,
  type Stage,
  type Props,
  type Task,
  type Settings,
} from "./model";
import { FilePicker, Files, Modal, Markdown, addFiles } from "./Content";
import { dropFiles } from "./drop";
import { backup, restore, native, mac, flushPendingWrites } from "./storage";
import { insertReference } from "./drawing/scene";
import { current, n as plural, pick, t as tr } from "./i18n";
type Box = Props & { close: () => void };
export function Detail(p: Box & { t: Task }) {
  const [initial] = useState(p.t);
  const [conflict, warn] = useState(false);
  const [t, setDraft] = useState(initial);
  const [edit, editing] = useState(!t.body);
  const [more, toggleMore] = useState(false);
  const [pending, confirmLeave] = useState<() => void>();
  const normalized = (r: Task) =>
    JSON.stringify([
      r.title.trim(),
      r.area,
      r.stage,
      r.created,
      r.done,
      r.priority,
      r.due,
      r.dateOnly,
      [...r.reminders].sort(),
      r.alarmTimes,
      r.noteIds,
      r.body,
      r.files,
      r.archived,
    ]);
  const dirty = normalized(t) !== normalized(initial);
  useEffect(
    () => setQuickRefs([{ kind: "task", id: initial.id }]),
    [initial.id],
  );
  function change(fn: (task: Task) => void) {
    confirmLeave(undefined);
    setDraft((prev) =>
      produce(prev, (row) => {
        fn(row);
      }),
    );
  }
  function leave(action: () => void) {
    toggleMore(false);
    if (dirty) confirmLeave(() => action);
    else action();
  }
  useEffect(() => {
    function guard(e: Event) {
      if (!dirty) return;
      e.preventDefault();
      const action = (e as CustomEvent<() => void>).detail;
      leave(() => {
        p.close();
        action();
      });
    }
    function shortcut(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        save();
      }
    }
    window.addEventListener("keydown", shortcut);
    window.addEventListener("nook-leave-task", guard);
    return () => {
      window.removeEventListener("keydown", shortcut);
      window.removeEventListener("nook-leave-task", guard);
    };
  });
  function save() {
    submit("edit");
  }
  function submit(action: "edit" | "delete") {
    if (action === "edit" && (!dirty || !t.title.trim())) return;
    const latest = (p.readData?.() ?? p.data).tasks.find(
      (x) => x.id === initial.id,
    );
    if (
      !latest ||
      latest.deleted ||
      normalized(initial) !==
        normalized({ ...latest, archived: initial.archived })
    ) {
      warn(true);
      return;
    }
    p.update((d) => {
      const index = d.tasks.findIndex((r) => r.id === initial.id);
      if (index < 0) return;
      if (action === "delete") {
        d.tasks[index].deleted = Date.now();
        return;
      }
      // A completed task may have been auto-archived while the editor was open.
      const archived = t.stage === "done" ? d.tasks[index].archived : undefined;
      d.tasks[index] = { ...t, title: t.title.trim(), archived };
    });
    p.close();
  }
  function close() {
    if (more) toggleMore(false);
    else if (pending) confirmLeave(undefined);
    else leave(p.close);
  }
  function removeOrArchive(key: "deleted" | "archived") {
    leave(() => {
      if (key === "deleted") {
        confirmLeave(undefined);
        submit("delete");
        return;
      }
      p.update((d) => {
        const row = d.tasks.find((r) => r.id === initial.id);
        if (row) row[key] = Date.now();
      });
      p.close();
    });
  }
  async function attach(files: File[]) {
    try {
      const added = await addFiles(files, true);
      change((r) => r.files.push(...added));
    } catch {
      p.toast(tr("附件添加失败"));
    }
  }
  const done = t.stage === "done";
  return (
    <Modal title={tr(t.archived ? "已归档" : "任务")} close={close}>
      <div className="task-sheet" {...dropFiles((files) => void attach(files))}>
        <div className="task-scroll">
          <textarea
            className={"edit-name" + (done ? " finished" : "")}
            rows={1}
            aria-label={tr("任务名称")}
            value={t.title}
            onChange={(e) => change((r) => (r.title = e.target.value))}
          />
          <div className="row attributes">
            <label className="pick">
              <select
                className="field"
                aria-label={tr("区域")}
                value={t.area}
                onChange={(e) =>
                  change((r) => (r.area = e.target.value as Area))
                }
              >
                {Object.entries(areas).map(([k, v]) => (
                  <option key={k} value={k}>
                    {tr(v + "区")}
                  </option>
                ))}
              </select>
              <ChevronDown size={13} />
            </label>
            <label className="pick">
              <select
                className="field status"
                aria-label={tr("任务状态")}
                value={t.stage}
                onChange={(e) =>
                  change((r) => move(r, e.target.value as Stage))
                }
              >
                {Object.entries(stages).map(([k, v]) => (
                  <option key={k} value={k}>
                    {tr(v)}
                  </option>
                ))}
              </select>
              <ChevronDown size={13} />
            </label>
            <Priority
              value={t.priority}
              change={(v) => change((r) => (r.priority = v))}
            />
          </div>
          {t.stage !== "long" && <Schedule value={t} onChange={setDraft} />}
          <Related
            p={p}
            kind="task"
            id={t.id}
            draft={t.noteIds ?? []}
            leave={leave}
            change={(ids) =>
              change((r) => {
                r.noteIds = ids;
              })
            }
          />
          <MeetingLinks
            p={p}
            from={(m) => m.actions.some((a) => a.taskId === initial.id)}
            leave={leave}
          />
          {t.done && (
            <small>
              {tr("{date} {time} 完成", {
                date: localDay(t.done),
                time: time(t.done),
              })}
            </small>
          )}
          <div className="row">
            <small>{tr("备注")}</small>
            <button
              className="icon"
              title={tr(edit ? "预览 Markdown" : "编辑备注")}
              onClick={() => editing(!edit)}
            >
              {edit ? <Eye size={18} /> : <PenLine size={17} />}
            </button>
          </div>
          {edit ? (
            <textarea
              className="task-notes"
              placeholder={tr("添加描述…")}
              aria-label={tr("任务备注")}
              value={t.body}
              onPaste={(e) => {
                const files = Array.from(e.clipboardData.files);
                if (!files.length) return;
                e.preventDefault();
                void attach(files);
              }}
              onChange={(e) => change((r) => (r.body = e.target.value))}
            />
          ) : (
            <div className="task-notes" onDoubleClick={() => editing(true)}>
              <Markdown body={t.body} />
            </div>
          )}
          <Files
            files={t.files}
            onRemove={(file) =>
              change((r) => {
                r.files = r.files.filter((f) => f.id !== file.id);
              })
            }
          >
            <FilePicker onPick={attach} />
          </Files>
        </div>
        {conflict && (
          <p role="alert">
            {pick(
              "原任务有新改动，请重新打开",
              "Task changed. Reopen to review.",
            )}
          </p>
        )}
        {pending ? (
          <div key="discard" className="modal-actions leave" role="alert">
            <strong>{tr("有未保存的更改")}</strong>
            <button
              className="subtle"
              autoFocus
              onClick={() => confirmLeave(undefined)}
            >
              {tr("继续编辑")}
            </button>
            <button className="danger subtle" onClick={pending}>
              {tr("放弃更改")}
            </button>
          </div>
        ) : (
          <div className="modal-actions">
            <div className="task-more">
              <button
                className="icon"
                title={tr("更多操作")}
                aria-expanded={more}
                onClick={() => toggleMore(!more)}
              >
                <Ellipsis size={19} />
              </button>
              {more && (
                <div className="pop">
                  {initial.stage === "done" && !initial.archived && (
                    <button
                      title={tr("归档")}
                      onClick={() => removeOrArchive("archived")}
                    >
                      <Archive size={16} />
                      {tr("归档")}
                    </button>
                  )}
                  <button
                    className="danger"
                    title={tr("移至回收站")}
                    onClick={() => removeOrArchive("deleted")}
                  >
                    <Trash2 size={16} />
                    {tr("移至回收站")}
                  </button>
                </div>
              )}
            </div>
            <button
              className="icon"
              title={tr("关联白板")}
              onClick={() => leave(() => p.link("task", initial.id))}
            >
              <Presentation size={18} />
            </button>
            {!initial.archived && (
              <button
                className="subtle"
                onClick={() => leave(() => p.go(initial.area, initial.id))}
              >
                {tr("定位原卡")}
                <ArrowUpRight size={15} />
              </button>
            )}
            <button
              className="primary"
              disabled={!dirty || !t.title.trim()}
              onClick={save}
            >
              {tr("保存")}
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
export function SearchBox(p: Box) {
  const [q, set] = useState("");
  const [at, mark] = useState(0);
  const needle = q.toLowerCase().trim();
  const { data, go, openTask } = p;
  // Transcripts are long, so they are joined once rather than on every key.
  const spoken = useMemo(
    () =>
      data.meetings.map((m) =>
        [
          m.summary,
          ...m.lines.flatMap((l) => [l.text, l.translation ?? ""]),
          ...m.notes.map((n) => n.text),
        ].join(" "),
      ),
    [data.meetings],
  );
  const rows = [
    ...data.tasks.map((t) => ({
      ...t,
      label: t.title,
      more: t.body + " " + t.files.map((f) => f.name).join(" "),
      kind: tr(t.archived ? "归档" : areas[t.area]),
      action: () => openTask(t.id),
    })),
    ...data.notes.map((n) => ({
      ...n,
      label: digest(visible(n)).name,
      more: plain(n.body) + " " + n.files.map((f) => f.name).join(" "),
      kind: tr("随记"),
      action: () => go("notes", n.id),
    })),
    ...data.boards.map((b) => ({
      ...b,
      label: b.name,
      more: "",
      kind: tr("白板"),
      action: () => go("boards", b.id),
    })),
    ...data.schedule.map((s) => ({
      ...s,
      label: currentSlot(s).title,
      more: [s.title, currentSlot(s).body, s.body].join(" "),
      kind:
        s.kind === "event" ? pick("日程", "Event") : pick("提醒", "Reminder"),
      action: () => go("calendar", s.id),
    })),
    ...data.meetings.map((m, i) => ({
      ...m,
      label: m.title || pick("未命名会议", "Untitled meeting"),
      more: spoken[i],
      kind: pick("会议", "Meeting"),
      action: () => go("meetings", m.id),
    })),
    ...data.loans.map((l) => ({
      ...l,
      label: [l.platform, l.title].filter(Boolean).join(" · "),
      more: l.body,
      kind: pick("还款", "Repayment"),
      action: () => go("repayments", l.id),
    })),
  ]
    .filter(
      (r) =>
        !r.deleted && (r.label + " " + r.more).toLowerCase().includes(needle),
    )
    .sort((a, b) => b.created - a.created)
    .slice(0, 100);
  return (
    <Modal title={tr("搜索")} close={p.close}>
      <input
        data-focus
        autoFocus
        placeholder={tr("搜索 Nook")}
        aria-activedescendant={rows[at] && "found-" + at}
        className="field"
        value={q}
        onChange={(e) => {
          set(e.target.value);
          mark(0);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
          if (step && rows.length) {
            e.preventDefault();
            const next = (at + step + rows.length) % rows.length;
            mark(next);
            document
              .getElementById("found-" + next)
              ?.scrollIntoView({ block: "nearest" });
          }
          if (e.key === "Enter") {
            e.preventDefault();
            rows[at]?.action();
          }
        }}
      />
      <div className="results">
        {rows.map((r, i) => (
          <button
            className={i === at ? "result active" : "result"}
            id={"found-" + i}
            key={r.id}
            onClick={r.action}
          >
            <small>{r.kind}</small>
            <span
              className={
                ("stage" in r && r.stage === "done") ||
                ("completed" in r && r.completed)
                  ? "finished"
                  : ""
              }
            >
              {r.label}
            </span>
            <ArrowUpRight size={15} />
          </button>
        ))}
        {!rows.length && <small>{tr(q ? "没有匹配项" : "暂无记录")}</small>}
      </div>
    </Modal>
  );
}
export function LinkBox(
  p: Box & { kind: Parameters<Props["link"]>[0]; id: string },
) {
  const existing = p.data.boards.filter((b) => !b.deleted);
  const [name, set] = useState("");
  function add(target?: string) {
    const next = board(
      name.trim() || tr("白板 {n}", { n: existing.length + 1 }),
    );
    p.update((d) => {
      if (!target) d.boards.unshift(next);
      const b = d.boards.find((b) => b.id === (target || next.id))!;
      b.scene = insertReference(b.scene, p.kind, p.id);
      b.updated = Date.now();
    });
    p.go("boards", target || next.id);
  }
  return (
    <Modal title={tr("关联白板")} close={p.close}>
      <div className="row">
        <input
          className="field"
          style={{ flex: 1 }}
          placeholder={tr("新白板名称")}
          value={name}
          onChange={(e) => set(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) add();
          }}
        />
        <button className="primary" onClick={() => add()}>
          {tr("新建并关联")}
        </button>
      </div>
      <div className="results">
        {existing.map((b) => (
          <button key={b.id} className="result" onClick={() => add(b.id)}>
            <Presentation size={17} />
            <span>{b.name}</span>
          </button>
        ))}
      </div>
    </Modal>
  );
}
const mod = () => (navigator.platform.startsWith("Mac") ? "⌘" : "Ctrl");
export const keyLabel = (key: string) => key.replace("CommandOrControl", mod());
// Shortcut recorder: press a combination with Ctrl/⌘ or Alt; Backspace clears.
export function shortcutOf(e: {
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}) {
  if (
    !/^(Key[A-Z]|Digit\d)$/.test(e.code) ||
    !(e.metaKey || e.ctrlKey || e.altKey)
  )
    return "";
  return [
    (e.metaKey || e.ctrlKey) && "CommandOrControl",
    e.altKey && "Alt",
    e.shiftKey && "Shift",
    e.code.slice(-1),
  ]
    .filter(Boolean)
    .join("+");
}
export function KeyField(p: {
  label: string;
  value: string;
  taken: string[];
  warn: (text: string) => void;
  change: (value: string) => void;
}) {
  return (
    <label className="split">
      {p.label}
      <input
        type="text"
        className="field"
        readOnly
        placeholder={tr("无")}
        value={keyLabel(p.value)}
        onKeyDown={(e) => {
          if (e.key === "Tab" || e.key === "Escape") return;
          e.preventDefault();
          if (["Backspace", "Delete"].includes(e.key)) {
            p.change("");
            return;
          }
          const shortcut = shortcutOf(e);
          if (!shortcut) return;
          if (p.taken.includes(shortcut)) p.warn(tr("快捷键重复"));
          else {
            p.warn("");
            p.change(shortcut);
          }
        }}
      />
    </label>
  );
}
export function Preferences(
  p: Box & {
    history: () => void;
    quit: () => void;
    ai: () => void;
    sync: () => void;
    synced: string;
  },
) {
  const s = p.data.settings;
  const [msg, set] = useState("");
  const [busy, wait] = useState(false);
  const [log, showLog] = useState(false);
  const [available, offer] = useState<string | null>(null);
  const [status, report] = useState("");
  const [pendingTrash, confirmTrash] = useState<{
    days: number;
    ids: Set<string>;
  }>();
  async function changeRetention(days: number) {
    const now = Date.now();
    const chats = await expiredChats(days, now);
    const ids = expiredTrash(p.readData?.() ?? p.data, days, now);
    for (const id of chats) ids.add("chat:" + id);
    // Time can cross another expiry boundary while the dialog is open.
    if (
      ids.size &&
      (!pendingTrash ||
        pendingTrash.days !== days ||
        ids.size !== pendingTrash.ids.size ||
        [...ids].some((id) => !pendingTrash.ids.has(id)))
    ) {
      confirmTrash({ days, ids });
      return;
    }
    await purgeChats(chats);
    p.update((d) => {
      d.settings.trashDays = days;
      cleanTrash(d, ids);
    });
    confirmTrash(undefined);
  }
  function setTrashDays(days: number) {
    void changeRetention(days).catch(() => set(tr("保存失败")));
  }
  async function updateApp() {
    wait(true);
    set("");
    try {
      if (!available) {
        report(tr("正在检查…"));
        const next = await invoke<string | null>("check_update");
        offer(next);
        report(next ? "" : tr("已是最新版本"));
        return;
      }
      report(tr("正在下载…"));
      const progress = new Channel<number>();
      progress.onmessage = (n) => report(tr("正在下载 {n}%", { n }));
      await invoke("download_update", { version: available, progress });
      report(tr("正在安装并重启…"));
      await flushPendingWrites().catch(() => {
        throw "保存失败，已停止更新";
      });
      await invoke("install_update");
    } catch (reason) {
      offer(null);
      report("");
      set(tr(typeof reason === "string" ? reason : "更新失败，请重试"));
    } finally {
      wait(false);
    }
  }
  const change = (patch: Partial<Settings>) =>
    p.update((d) => {
      Object.assign(d.settings, patch);
    });
  async function launch(on: boolean) {
    try {
      const api = await import("@tauri-apps/plugin-autostart");
      await (on ? api.enable() : api.disable());
      change({ launch: on });
    } catch {
      set(tr("无法更改开机启动"));
    }
  }
  async function transfer(importing: boolean) {
    set("");
    wait(true);
    try {
      if (importing) await restore(p.data);
      else if (await backup(p.data)) set(tr("已导出备份"));
    } catch {
      set(tr(importing ? "未导入，请检查备份格式和附件" : "无法导出备份"));
    } finally {
      wait(false);
    }
  }
  return (
    <Modal
      title={tr("设置")}
      busy={busy}
      close={() => {
        if (!busy) p.close();
      }}
    >
      <section className="prefs-group">
        <div className="split">
          {tr("外观")}
          <div className="tabbed" role="group" aria-label={tr("外观")}>
            {(["system", "light", "dark"] as const).map((key, i) => (
              <button
                key={key}
                aria-pressed={s.theme === key}
                onClick={() => change({ theme: key })}
              >
                {tr(["跟随系统", "浅色", "深色"][i])}
              </button>
            ))}
          </div>
        </div>
        <div className="split">
          {pick("字体", "Font")}
          <div
            className="tabbed"
            role="group"
            aria-label={pick("字体", "Font")}
          >
            {(["system", "hand"] as const).map((key) => (
              <button
                key={key}
                data-font={key}
                aria-pressed={(s.font ?? "hand") === key}
                onClick={() => change({ font: key })}
              >
                {key === "system"
                  ? pick("系统", "System")
                  : pick("手写", "Handwritten")}
              </button>
            ))}
          </div>
        </div>
        <div className="split">
          {tr("语言")}
          <div className="tabbed" role="group" aria-label={tr("语言")}>
            {(["system", "zh", "en"] as const).map((key) => (
              <button
                key={key}
                lang={key === "zh" ? "zh-CN" : key === "en" ? "en" : undefined}
                aria-pressed={(s.language ?? "system") === key}
                onClick={() => {
                  void p.commitData!((d) => {
                    d.settings.language = key;
                  }).catch(() => set(tr("保存失败")));
                }}
              >
                {key === "system"
                  ? tr("跟随系统")
                  : key === "zh"
                    ? "中文"
                    : "English"}
              </button>
            ))}
          </div>
        </div>
      </section>
      <section className="prefs-group">
        <label className="split">
          {tr("完成后自动归档")}
          <select
            className="field"
            aria-label={tr("自动归档")}
            value={s.archiveDays}
            onChange={(e) => change({ archiveDays: +e.target.value })}
          >
            {[1, 3, 7, 14, 30, 90, 0].map((n) => (
              <option key={n} value={n}>
                {n === 0
                  ? pick("关闭", "Never")
                  : n === 1
                    ? tr("次日 00:00")
                    : tr("{n} 天后 00:00", { n })}
              </option>
            ))}
          </select>
        </label>
        <label className="split">
          {tr("回收站自动清理")}
          <select
            className="field"
            aria-label={tr("回收站自动清理")}
            value={s.trashDays}
            onChange={(e) => setTrashDays(+e.target.value)}
          >
            {trashPeriods.map((n) => (
              <option key={n} value={n}>
                {n ? plural("{n} 天", n) : tr("永不清理")}
              </option>
            ))}
          </select>
        </label>
        {pendingTrash && (
          <Modal
            title={plural("立即永久删除 {n} 项？", pendingTrash.ids.size)}
            close={() => confirmTrash(undefined)}
          >
            <div className="row">
              <small>{plural("回收站保留 {n} 天", pendingTrash.days)}</small>
              <div className="row">
                <button
                  className="subtle"
                  data-focus
                  onClick={() => confirmTrash(undefined)}
                >
                  {tr("取消")}
                </button>
                <button
                  className="subtle danger"
                  onClick={() => setTrashDays(pendingTrash.days)}
                >
                  {tr("永久删除")}
                </button>
              </div>
            </div>
          </Modal>
        )}
        <button className="result" disabled={busy} onClick={p.history}>
          <History size={18} />
          <span>{tr("归档与回收站")}</span>
          <ArrowUpRight size={16} />
        </button>
      </section>
      {native && (
        <section className="prefs-group">
          <label className="split">
            {tr(mac ? "关闭窗口后在后台运行" : "关闭窗口后在托盘运行")}
            <input
              type="checkbox"
              checked={s.background}
              onChange={(e) => change({ background: e.target.checked })}
            />
          </label>
          {mac && (
            <label className="split">
              {tr("在菜单栏显示图标")}
              <input
                type="checkbox"
                checked={s.menuBar}
                onChange={async (e) => {
                  const visible = e.target.checked;
                  try {
                    await invoke("menu_bar", { visible });
                    change({ menuBar: visible });
                  } catch {
                    set(tr("无法更改菜单栏图标"));
                  }
                }}
              />
            </label>
          )}
          <label className="split">
            {tr("开机启动")}
            <input
              type="checkbox"
              checked={s.launch}
              onChange={(e) => launch(e.target.checked)}
            />
          </label>
          <NotificationSettings />
          <KeyField
            label={pick("全局快捷键", "Global shortcut")}
            value={s.ai.askKey}
            taken={["CommandOrControl+K", s.ai.tabKey]}
            warn={set}
            change={(v) =>
              p.update((d) => {
                d.settings.ai.askKey = v;
              })
            }
          />
        </section>
      )}
      <section className="prefs-group">
        <label className="split">
          AI
          <input
            type="checkbox"
            checked={s.ai.on}
            onChange={(e) =>
              p.update((d) => {
                d.settings.ai.on = e.target.checked;
              })
            }
          />
        </label>
        {s.ai.on && (
          <button className="result" disabled={busy} onClick={p.ai}>
            <Sparkles size={18} />
            <span>{tr("AI 服务")}</span>
            {s.ai.source === "server" && (
              <small>{pick("服务器", "Server")}</small>
            )}
            <ArrowUpRight size={16} />
          </button>
        )}
      </section>
      <MeetingPrefs {...p} />
      <section className="prefs-group">
        <button className="result" disabled={busy} onClick={p.sync}>
          <RefreshCw size={18} />
          <span>{pick("同步与设备", "Sync and devices")}</span>
          <small>{p.synced}</small>
          <ArrowUpRight size={16} />
        </button>
      </section>
      <LockSettings />
      <div className="row">
        <button
          className="subtle"
          disabled={busy}
          onClick={() => transfer(false)}
        >
          <Download size={16} />
          {tr("导出备份")}
        </button>
        <button
          className="subtle"
          disabled={busy}
          onClick={() => transfer(true)}
        >
          <Upload size={16} />
          {tr("导入备份")}
        </button>
      </div>
      {msg && <small role="status">{msg}</small>}
      {log && <Changelog close={() => showLog(false)} />}
      <div className="row prefs-foot">
        <small>
          {current() === "zh" ? "Nook · 间白\u3000" : "Nook "}
          {version}
        </small>
        <button className="subtle" onClick={() => showLog(true)}>
          {pick("更新日志", "Changelog")}
        </button>
        {native && (
          <>
            <button
              aria-live="polite"
              className={available ? "primary" : "subtle"}
              disabled={busy}
              onClick={updateApp}
            >
              {status ||
                (available
                  ? tr("下载并更新到 {v}", { v: available })
                  : tr("检查更新"))}
            </button>
            <button className="subtle" disabled={busy} onClick={p.quit}>
              {tr("退出间白")}
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}
