import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronDown, DatabaseBackup, RefreshCw, Server } from "lucide-react";
import { api } from "./cloud";
import { TimeField } from "./DateTime";
import { pick } from "./i18n";
import { localDay, monthDay, time } from "./model";
import type { ServerAI } from "nook-ai-core/server";
import {
  badDraft,
  outgoing,
  ServerAIFields,
  withoutKeys,
  type ServerDraft,
} from "./ServerAIAdmin";
import type { Cloud } from "./useCloud";
import "./admin.css";

type Config = {
  todayEnabled: boolean;
  time: string;
  timezone: string;
  language: "zh" | "en";
  modules: string[];
  provider: string;
  todayModel: string;
  chatModel: string;
  /** Null leaves it to the API; an older server sends neither. */
  todayMaxTokens?: number | null;
  chatMaxTokens?: number | null;
  todayKeySet: boolean;
  chatKeySet: boolean;
  /** Absent on an older server, which has one service and two models. */
  ai?: ServerAI;
};
type Key = "todayKey" | "chatKey";
type Limit = "todayMaxTokens" | "chatMaxTokens";
type Edits = Partial<Omit<Config, "provider" | "ai" | `${Key}Set`>> & {
  ai?: ServerDraft;
};
type Event = { at: number; event: string; device: string };

const moduleNames = (): [string, string][] => [
  ["daily", pick("每日清单", "Daily lists")],
  ["tasks", pick("任务", "Tasks")],
  ["schedule", pick("日程", "Calendar")],
  ["loans", pick("还款", "Repayments")],
  ["notes", pick("随记", "Notes")],
  ["boards", pick("白板名称", "Whiteboard names")],
  ["items", pick("购物", "Shopping")],
];
/** Blank is null, the API’s own default; undefined is not a usable limit. */
function parseLimit(text: string) {
  const t = text.trim();
  const n = Number(t);
  if (!t) return null;
  return /^\d+$/.test(t) && n > 0 && Number.isSafeInteger(n) ? n : undefined;
}
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
const stamp = (at: number, now = Date.now()) =>
  localDay(at) === localDay(now)
    ? time(at)
    : monthDay(at, now) + " " + time(at);
const statusOf = (e: unknown) =>
  Number(/^HTTP (\d+)/.exec(e instanceof Error ? e.message : String(e))?.[1]);
/** Only the status is used, so nothing sent can come back in a message. */
function explain(e: unknown) {
  const status = statusOf(e);
  if (status === 400)
    return pick("服务器没有接受，请检查内容", "Not accepted. Check the values");
  if (status === 401) return pick("授权已失效", "Access has ended");
  if (status === 403) return pick("没有权限", "Not allowed");
  if (status === 409)
    return pick(
      "已在别处修改。再次保存会覆盖",
      "Changed elsewhere. Saving again replaces it",
    );
  if (status === 429)
    return pick("操作过多，请稍后再试", "Too many attempts. Try again later");
  if (status >= 500) return pick("服务器出错", "The server had a problem");
  return pick("无法连接服务器", "Couldn’t reach the server");
}
/** An answer that arrives after leaving, or after a newer one, is dropped. */
function useLatest() {
  const turn = useRef(0);
  useEffect(() => () => void turn.current++, []);
  return useCallback(() => {
    const mine = ++turn.current;
    return () => mine === turn.current;
  }, []);
}

/** Today, AI and activity of the server itself. Device settings live elsewhere. */
export function ServerAdmin({ cloud }: { cloud: Cloud }) {
  const { session } = cloud;
  if (!session || session.role !== "admin" || session.temporary) return null;
  // Another account or server starts clean: no typed key may follow.
  return <Admin key={session.workspace + session.id} cloud={cloud} />;
}
function Admin({ cloud }: { cloud: Cloud }) {
  const [shown, show] = useState<"ai" | "log">();
  const [unsaved, mark] = useState(false);
  const denied = (e: unknown) => {
    if ([401, 403].includes(statusOf(e)))
      void cloud.refreshSession().catch(() => {});
  };
  const toggle = (id: "ai" | "log") => () =>
    show((now) => (now === id ? undefined : id));
  return (
    <section
      className="prefs-group admin"
      aria-label={pick("服务器管理", "Server admin")}
    >
      <Fold
        icon={<Server size={17} aria-hidden />}
        title={pick("服务器今日与 AI", "Server Today and AI")}
        note={
          unsaved
            ? pick("有未保存的更改", "Unsaved changes")
            : pick(
                "用于网页和选择服务器 AI 的设备",
                "For Nook Web and devices using server AI",
              )
        }
        open={shown === "ai"}
        toggle={toggle("ai")}
      >
        <Ai cloud={cloud} mark={mark} denied={denied} />
      </Fold>
      <Fold
        icon={<DatabaseBackup size={17} aria-hidden />}
        title={pick("服务器记录与备份", "Server activity and backup")}
        open={shown === "log"}
        toggle={toggle("log")}
      >
        <Activity denied={denied} />
      </Fold>
    </section>
  );
}
/** Mounted on first opening and kept, so closing it loses nothing typed. */
function Fold({
  icon,
  title,
  note,
  open,
  toggle,
  children,
}: {
  icon: ReactNode;
  title: string;
  note?: string;
  open: boolean;
  toggle: () => void;
  children: ReactNode;
}) {
  const [used, use] = useState(open);
  if (open && !used) use(true);
  return (
    <div className="admin-fold">
      <button
        type="button"
        className="admin-head"
        aria-expanded={open}
        onClick={toggle}
      >
        {icon}
        <span>
          {title}
          {note && <small>{note}</small>}
        </span>
        <ChevronDown size={16} aria-hidden />
      </button>
      <div className="admin-body" inert={!open}>
        <div>{used && children}</div>
      </div>
    </div>
  );
}

function Ai({
  cloud,
  mark,
  denied,
}: {
  cloud: Cloud;
  mark: (unsaved: boolean) => void;
  denied: (e: unknown) => void;
}) {
  const [saved, setSaved] = useState<Config>();
  const [edits, edit] = useState<Edits>({});
  const [keys, setKeys] = useState<Record<Key, string>>({
    todayKey: "",
    chatKey: "",
  });
  // Only what cannot be a limit yet is kept as text; the rest are edits.
  const [odd, setOdd] = useState<Partial<Record<Limit, string>>>({});
  const [pending, halfTyped] = useState(false);
  const [resets, reset] = useState(0);
  const [busy, wait] = useState(false);
  const [status, say] = useState<{ text: string; bad?: boolean }>();
  const latest = useLatest();
  const load = useCallback(async () => {
    const live = latest();
    say(undefined);
    try {
      const config = await api<Config>("/admin/config");
      if (live()) setSaved(config);
    } catch (e) {
      if (!live()) return;
      say({ text: explain(e), bad: true });
      denied(e);
    }
  }, []);
  useEffect(() => void load(), []);

  // Only what differs is sent, so another admin’s change is not undone.
  const changes = Object.fromEntries(
    Object.entries(edits).filter(
      ([k, v]) => saved && !same(v, saved[k as keyof Config]),
    ),
  ) as Edits;
  const typed = Object.fromEntries(
    Object.entries(keys)
      .map(([k, v]) => [k, v.trim()])
      .filter(([, v]) => v),
  ) as Partial<Record<Key, string>>;
  const badLimit = Object.values(odd).some((v) => v !== undefined);
  const dirty =
    badLimit || Object.keys(changes).length + Object.keys(typed).length > 0;
  useEffect(() => mark(dirty), [dirty]);
  if (!saved)
    return status ? (
      <div className="row admin-foot">
        <small role="status" className="danger">
          {status.text}
        </small>
        <button className="subtle" onClick={() => void load()}>
          {pick("重试", "Try again")}
        </button>
      </div>
    ) : (
      <div className="admin-wait" aria-busy="true" />
    );

  const now = { ...saved, ...edits };
  const patch = (next: Edits) => {
    say(undefined);
    edit((e) => ({ ...e, ...next }));
  };
  const badModel = (v: string) => !/^[!-~]{1,256}$/.test(v.trim());
  const badKey = (v: string) => !/^[!-~]{0,8192}$/.test(v.trim());
  const invalid =
    pending ||
    badLimit ||
    (saved.ai
      ? !!now.ai && badDraft(now.ai)
      : badModel(now.todayModel) || badModel(now.chatModel)) ||
    badKey(keys.todayKey) ||
    badKey(keys.chatKey);

  async function send(
    body: Edits & Partial<Record<Key, string>>,
    done: string,
    sent: Edits = {},
  ) {
    if (busy) return;
    const live = latest();
    wait(true);
    say(undefined);
    try {
      if (body.todayKey || body.chatKey) {
        // A key belongs to the address it was typed for.
        const fresh = await api<Config>("/admin/config");
        if (!live()) return;
        if (fresh.provider !== saved!.provider) {
          setSaved(fresh);
          say({
            text: pick(
              "服务地址已变化，确认后再保存",
              "The provider changed. Check it, then save again",
            ),
            bad: true,
          });
          return;
        }
      }
      const next = await api<Config>("/admin/config", {
        ...body,
        ...(body.ai && { ai: outgoing(body.ai, saved!.ai!.revision) }),
      });
      if (body.todayEnabled !== undefined)
        // Saved either way; the next sync refreshes the session too.
        void cloud.refreshSession().catch(() => {});
      if (!live()) return;
      setSaved(next);
      // Anything typed while this was on its way is still unsaved.
      edit((e) => {
        const left = Object.fromEntries(
          Object.entries(e).filter(
            ([k, v]) => !(k in sent && same(v, sent[k as keyof Edits])),
          ),
        ) as Edits;
        if (left.ai && sent.ai) left.ai = withoutKeys(left.ai, sent.ai);
        return left;
      });
      setKeys((k) => ({
        todayKey: k.todayKey.trim() === body.todayKey ? "" : k.todayKey,
        chatKey: k.chatKey.trim() === body.chatKey ? "" : k.chatKey,
      }));
      say({ text: done });
    } catch (e) {
      if (!live()) return;
      if (body.ai && statusOf(e) === 409) {
        // The edits stay; what they are measured against is the newer one.
        const newer = await api<Config>("/admin/config").catch(() => undefined);
        if (!live()) return;
        if (newer) setSaved(newer);
      }
      say({ text: explain(e), bad: true });
      denied(e);
    } finally {
      wait(false);
    }
  }
  const model = (k: "todayModel" | "chatModel", label: string) => (
    <label className="split">
      {pick("模型", "Model")}
      <input
        className="field"
        aria-label={label}
        aria-invalid={badModel(now[k])}
        maxLength={256}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        value={now[k]}
        onChange={(e) => patch({ [k]: e.target.value })}
      />
    </label>
  );
  const limit = (k: Limit, label: string) => {
    if (saved[k] === undefined) return null;
    const bad = odd[k] !== undefined;
    return (
      <label className="split">
        <span>
          {pick("输出上限", "Output limit")}
          <small role="status">
            {bad
              ? pick("请输入正整数", "Enter a whole number above 0")
              : pick("单位 token", "In tokens")}
          </small>
        </span>
        <input
          className="field"
          inputMode="numeric"
          aria-label={label}
          aria-invalid={bad}
          autoComplete="off"
          placeholder={pick("API 默认", "API default")}
          value={odd[k] ?? now[k] ?? ""}
          onChange={(e) => {
            const text = e.target.value;
            const n = parseLimit(text);
            setOdd((o) => ({ ...o, [k]: n === undefined ? text : undefined }));
            if (n === undefined) say(undefined);
            else patch({ [k]: n });
          }}
        />
      </label>
    );
  };
  const secret = (k: Key, label: string, clear: string) => {
    const set = saved[`${k}Set`];
    return (
      <div className="split">
        {pick("密钥", "API key")}
        <span className="admin-key">
          <input
            className="field"
            type="password"
            aria-label={label}
            aria-invalid={badKey(keys[k])}
            autoComplete="new-password"
            spellCheck={false}
            placeholder={
              set
                ? pick("已设置，输入以更换", "Set. Type to replace")
                : pick("未设置", "Not set")
            }
            value={keys[k]}
            onChange={(e) => {
              say(undefined);
              setKeys({ ...keys, [k]: e.target.value });
            }}
          />
          {set && !keys[k] && (
            <Sure
              label={pick("清除", "Clear")}
              name={clear}
              sure={pick("确认清除", "Confirm clear")}
              disabled={busy}
              act={() =>
                void send({ [k]: "" }, pick("已清除密钥", "Key cleared"))
              }
            />
          )}
        </span>
      </div>
    );
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!dirty || invalid) return;
        const body: Edits = { ...changes };
        for (const k of ["todayModel", "chatModel"] as const)
          if (body[k] !== undefined) body[k] = body[k].trim();
        void send({ ...body, ...typed }, pick("已保存", "Saved"), changes);
      }}
    >
      {saved.ai && now.ai && (
        <ServerAIFields
          key={resets}
          saved={saved.ai}
          draft={now.ai}
          change={(ai) => patch({ ai })}
        />
      )}
      <fieldset aria-label={pick("服务器今日简报", "Server daily brief")}>
        <h3>{pick("今日简报", "Daily brief")}</h3>
        <label className="split">
          {pick("每天自动生成", "Write one every day")}
          <input
            type="checkbox"
            checked={now.todayEnabled}
            onChange={(e) => patch({ todayEnabled: e.target.checked })}
          />
        </label>
        <div className="split">
          {pick("时间", "Time")}
          <TimeField
            key={resets}
            label={pick("简报时间", "Brief time")}
            value={now.time}
            onChange={(time) => time && patch({ time })}
            onPending={halfTyped}
          />
        </div>
        <label className="split">
          {pick("时区", "Time zone")}
          <span className="pick">
            <select
              className="field"
              aria-label={pick("时区", "Time zone")}
              value={now.timezone}
              onChange={(e) => patch({ timezone: e.target.value })}
            >
              {zones(saved.timezone).map((z) => (
                <option key={z}>{z}</option>
              ))}
            </select>
            <ChevronDown size={14} aria-hidden />
          </span>
        </label>
        <div className="split">
          {pick("语言", "Language")}
          <div
            className="tabbed"
            role="group"
            aria-label={pick("简报语言", "Brief language")}
          >
            {(["zh", "en"] as const).map((l) => (
              <button
                key={l}
                type="button"
                aria-pressed={now.language === l}
                onClick={() => patch({ language: l })}
              >
                {l === "zh" ? "中文" : "English"}
              </button>
            ))}
          </div>
        </div>
        <div
          className="admin-modules"
          role="group"
          aria-label={pick("简报可以读取", "The brief can read")}
        >
          <span>{pick("简报可以读取", "The brief can read")}</span>
          <div>
            {moduleNames().map(([m, name]) => (
              <button
                key={m}
                type="button"
                aria-pressed={now.modules.includes(m)}
                onClick={() =>
                  patch({
                    // In a fixed order, so on and off again is no change.
                    modules: toggled(saved.modules, now.modules, m),
                  })
                }
              >
                {name}
              </button>
            ))}
          </div>
        </div>
        {!saved.ai && (
          <>
            {model("todayModel", pick("简报模型", "Brief model"))}
            {limit(
              "todayMaxTokens",
              pick("简报输出上限", "Brief output limit"),
            )}
            {secret(
              "todayKey",
              pick("简报密钥", "Brief API key"),
              pick("清除简报密钥", "Clear brief key"),
            )}
          </>
        )}
      </fieldset>
      {!saved.ai && (
        <>
          <fieldset aria-label={pick("服务器对话", "Server chat")}>
            <h3>{pick("网页版对话", "Chat in Nook Web")}</h3>
            {model("chatModel", pick("对话模型", "Chat model"))}
            {limit("chatMaxTokens", pick("对话输出上限", "Chat output limit"))}
            {secret(
              "chatKey",
              pick("对话密钥", "Chat API key"),
              pick("清除对话密钥", "Clear chat key"),
            )}
          </fieldset>
          <div className="split admin-provider">
            <span>
              {pick("服务地址", "Provider")}
              <small>
                {pick(
                  "在服务器上修改，密钥会随之清除",
                  "Changed on the server, which clears both keys",
                )}
              </small>
            </span>
            <output>{saved.provider}</output>
          </div>
        </>
      )}
      <div className="row admin-foot">
        <small role="status" className={status?.bad ? "danger" : ""}>
          {status?.text}
        </small>
        {dirty && (
          <div className="row">
            <button
              type="button"
              className="subtle"
              disabled={busy}
              onClick={() => {
                edit({});
                setOdd({});
                halfTyped(false);
                reset((n) => n + 1);
                setKeys({ todayKey: "", chatKey: "" });
                say(undefined);
              }}
            >
              {pick("还原", "Reset")}
            </button>
            <button
              className="primary"
              aria-busy={busy}
              disabled={busy || invalid}
            >
              {pick("保存", "Save")}
            </button>
          </div>
        )}
      </div>
    </form>
  );
}
function toggled(saved: string[], now: string[], m: string) {
  const next = now.includes(m) ? now.filter((x) => x !== m) : [...now, m];
  const order = [...new Set([...saved, ...moduleNames().map(([id]) => id)])];
  return next.sort((a, b) => order.indexOf(a) - order.indexOf(b));
}
function zones(current: string) {
  const all =
    typeof Intl.supportedValuesOf === "function"
      ? Intl.supportedValuesOf("timeZone")
      : [];
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return [...new Set([current, here, ...all])];
}
/** The first press arms the button, the second one acts. */
function Sure({
  label,
  name,
  sure,
  disabled,
  act,
}: {
  label: string;
  name: string;
  sure: string;
  disabled: boolean;
  act: () => void;
}) {
  const [armed, arm] = useState(false);
  return (
    <button
      type="button"
      className={"subtle" + (armed ? " danger" : "")}
      aria-label={armed ? sure : name}
      disabled={disabled}
      onBlur={() => arm(false)}
      onClick={() => {
        arm(!armed);
        if (armed) act();
      }}
    >
      {armed ? sure : label}
    </button>
  );
}

function Activity({ denied }: { denied: (e: unknown) => void }) {
  const [events, setEvents] = useState<Event[]>();
  const [names, setNames] = useState<Record<string, string>>({});
  const [busy, wait] = useState(false);
  const [loading, setLoading] = useState(false);
  const [status, say] = useState<{ text: string; bad?: boolean }>();
  const latest = useLatest();
  const load = useCallback(async () => {
    const live = latest();
    setLoading(true);
    try {
      const [log, list] = await Promise.all([
        api<{ events: Event[] }>("/admin/audit"),
        // Names are a nicety; the log is readable without them.
        api<{ devices: { id: string; name: string }[] }>(
          "/admin/devices",
        ).catch(() => undefined),
      ]);
      if (!live()) return;
      setEvents(log.events);
      if (list)
        setNames(Object.fromEntries(list.devices.map((d) => [d.id, d.name])));
      say((s) => (s?.bad ? undefined : s));
    } catch (e) {
      if (!live()) return;
      say({ text: explain(e), bad: true });
      denied(e);
    } finally {
      if (live()) setLoading(false);
    }
  }, []);
  useEffect(() => void load(), []);
  async function backup() {
    wait(true);
    say(undefined);
    try {
      await api("/admin/backup", {});
      say({ text: pick("备份完成", "Backed up") });
      void load();
    } catch (e) {
      say({ text: explain(e), bad: true });
      denied(e);
    } finally {
      wait(false);
    }
  }
  const last = events?.find((e) => e.event === "backup")?.at;
  const who = (id: string) =>
    names[id] ??
    (id === "server"
      ? pick("服务器", "Server")
      : id === "cli"
        ? pick("服务器命令行", "Server command line")
        : /^[0-9a-f-]{36}$/.test(id)
          ? pick("其他设备", "Another device")
          : id);
  return (
    <>
      <div className="split">
        <span>
          {pick("备份", "Backup")}
          <small>
            {last
              ? pick("上次 ", "Last ") + stamp(last)
              : pick("保存在服务器上", "Kept on the server")}
          </small>
        </span>
        <button
          className="primary"
          aria-busy={busy}
          disabled={busy}
          onClick={() => void backup()}
        >
          {busy
            ? pick("正在备份", "Backing up")
            : pick("立即备份", "Back up now")}
        </button>
      </div>
      <div className="split admin-log-head">
        <span>{pick("最近记录", "Recent activity")}</span>
        <small role="status" className={status?.bad ? "danger" : ""}>
          {status?.text}
        </small>
        <button
          className="icon"
          title={pick("刷新记录", "Refresh activity")}
          aria-busy={loading}
          disabled={loading}
          onClick={() => void load()}
        >
          <RefreshCw size={16} />
        </button>
      </div>
      {events && !events.length && (
        <small className="admin-empty">
          {pick("还没有记录", "Nothing yet")}
        </small>
      )}
      {!!events?.length && (
        <ol
          className="admin-log"
          tabIndex={0}
          aria-label={pick("服务器记录", "Server activity")}
        >
          {events.map((e, i) => (
            <li key={e.at + ":" + (events.length - i)}>
              <time>{stamp(e.at)}</time>
              <span className={e.event === "today.failed" ? "danger" : ""}>
                {told(e.event, names)}
              </span>
              <small>{e.device && who(e.device)}</small>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
/** Some events carry details, as in approve:ID:ROLE. */
function told(event: string, names: Record<string, string>) {
  const [kind, id, role] = event.split(":");
  const about = id && names[id] ? pick("：", ": ") + names[id] : "";
  const roles: Record<string, string> = {
    admin: pick("管理", "Admin"),
    write: pick("读写", "Edit"),
    read: pick("只读", "View"),
  };
  const texts: Record<string, string> = {
    init: pick("服务器已建立", "Server set up"),
    login: pick("登录", "Signed in"),
    logout: pick("退出", "Signed out"),
    "pair.request": pick("请求配对", "Asked to pair"),
    approve: pick("批准设备", "Approved a device"),
    deny: pick("拒绝配对", "Denied a device"),
    revoke: pick("移除设备", "Removed a device"),
    recover: pick("移除全部设备", "Removed every device"),
    backup: pick("备份", "Backed up"),
    restore: pick("从备份恢复", "Restored a backup"),
    "passkey.register": pick("添加通行密钥", "Added a passkey"),
    "sync.push": pick("上传更改", "Sent changes"),
    "config.updated": pick("修改服务器设置", "Changed server settings"),
    "chat.request": pick("AI 提问", "Asked the AI"),
    "today.manual": pick("手动生成简报", "Refreshed the brief"),
    "today.scheduled": pick("自动生成简报", "Wrote the daily brief"),
    "today.failed": pick("简报生成失败", "Brief failed"),
  };
  return (
    (texts[kind] ?? kind) + about + (roles[role] ? ` (${roles[role]})` : "")
  );
}
