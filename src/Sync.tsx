import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Check,
  Copy,
  Laptop,
  Link2,
  QrCode,
  Pause,
  RefreshCw,
  Unlink,
  X,
} from "lucide-react";
import { encode } from "uqr";
import { api, connect, type Session } from "./cloud";
import { Modal } from "./Content";
import { pick, t } from "./i18n";
import { localDay, monthDay, time } from "./model";
import { ServerAdmin } from "./ServerAdmin";
import type { Cloud } from "./useCloud";
import "./sync.css";

type Role = Session["role"];
const roles = (): [Role, string][] => [
  ["admin", pick("管理", "Admin")],
  ["write", pick("读写", "Edit")],
  ["read", pick("只读", "View")],
];
const roleName = (role: Role) => roles().find(([r]) => r === role)?.[1] ?? role;
const moment = (at: number, now = Date.now()) =>
  localDay(at) === localDay(now)
    ? time(at)
    : monthDay(at, now) + " " + time(at);
/** Transport errors are short English codes. Say what they mean here. */
function explain(text: string) {
  if (!text) return "";
  const status = /^HTTP (\d+)/.exec(text)?.[1];
  if (status === "401") return pick("授权已失效", "Access has ended");
  if (status === "403") return pick("没有权限", "Not allowed");
  if (status === "429")
    return pick("尝试过多，请稍后再试", "Too many attempts. Try again later");
  if (status === "409" || text === "Sync changed")
    return pick("内容已变化，请重试", "Something changed. Try again");
  if (status && +status >= 500)
    return pick(`服务器出错（${status}）`, `Server error (${status})`);
  if (status)
    return pick(
      `服务器未接受请求（${status}）`,
      `The server refused the request (${status})`,
    );
  if (text === "Sync interrupted")
    return pick("同步已中断", "Sync interrupted");
  if (text === "Sync timeout")
    return pick("服务器响应超时", "The server took too long");
  if (text === "Sync confirmation required")
    return pick("合并前需要重新确认", "Check again before merging");
  if (text === "Sync marker failed")
    return pick(
      "同步进度未能保存到此设备，请重新检查",
      "Sync progress could not be saved on this device. Check again",
    );
  if (text === "Sync local write failed")
    return pick(
      "未能将数据保存到此设备",
      "Couldn’t save the data on this device",
    );
  if (text === "Backup cancelled")
    return pick("备份已取消，尚未合并", "Backup cancelled. Not merged");
  if (text === "Use an HTTPS origin")
    return pick("请输入 HTTPS 地址", "Enter an HTTPS address");
  if (text === "System credential store unavailable")
    return pick("系统钥匙串不可用", "System keychain unavailable");
  if (text === "Cannot reach Nook server")
    return pick("无法连接服务器", "Couldn’t reach the server");
  if (text === "Nook workspace changed" || text === "Device changed")
    return pick("服务器或设备已更换", "The server or device has changed");
  if (/32 MiB|too large/.test(text))
    return pick("内容超过大小限制", "Something is over the size limit");
  if (/^(Invalid|Missing|Attachment|Nook workspace)|^附件/.test(text))
    return pick("数据校验失败", "Data check failed");
  return pick("操作未完成", "That didn’t finish");
}
const reason = (e: unknown) =>
  explain(e instanceof Error ? e.message : String(e));
const refused = (e: unknown) =>
  /^HTTP 4(00|03|04|09|10)/.test(e instanceof Error ? e.message : "");
const count = (value: number, zh: string, one: string, many = one + "s") =>
  pick(`${value} ${zh}`, `${value} ${value === 1 ? one : many}`);

/** Poll while mounted, one request at a time. */
function usePoll(work: () => Promise<unknown>, gap: number, on = true) {
  const latest = useRef(work);
  latest.current = work;
  useEffect(() => {
    if (!on) return;
    let timer: number | undefined,
      live = true;
    const step = async () => {
      if (!document.hidden) await latest.current().catch(() => {});
      if (live) timer = window.setTimeout(step, gap);
    };
    void step();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [gap, on]);
}
/** Drains until the code expires, then reports it once. */
function Countdown({ until, done }: { until: number; done: () => void }) {
  const [total] = useState(() => Math.max(0, until - Date.now()));
  useEffect(() => {
    const timer = setTimeout(done, total);
    return () => clearTimeout(timer);
  }, []);
  return (
    <i
      className="sync-drain"
      aria-hidden
      style={{ animationDuration: total + "ms" }}
    />
  );
}
/** The first press arms the button, the second one acts. */
function Sure({
  label,
  sure,
  act,
  disabled,
  children,
}: {
  disabled?: boolean;
  label: string;
  sure: string;
  act: () => Promise<void>;
  children?: ReactNode;
}) {
  const [armed, arm] = useState(false);
  const [busy, wait] = useState(false);
  return (
    <button
      className={"subtle" + (armed ? " danger" : "")}
      disabled={busy || disabled}
      onBlur={() => arm(false)}
      onClick={() => {
        if (!armed) return arm(true);
        wait(true);
        void act().finally(() => {
          wait(false);
          arm(false);
        });
      }}
    >
      {children}
      {armed ? sure : label}
    </button>
  );
}

function Pair({ cloud }: { cloud: Cloud }) {
  const [url, setUrl] = useState("");
  const [name, setName] = useState(() =>
    navigator.platform.startsWith("Mac")
      ? "Mac"
      : navigator.platform.startsWith("Win")
        ? "Windows"
        : "Linux",
  );
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const [request, ask] = useState<{
    id: string;
    secret: string;
    code: string;
    expires: number;
  }>();
  const misses = useRef(0);
  usePoll(
    async () => {
      if (!request) return;
      try {
        if (await cloud.approve(url.trim(), request)) ask(undefined);
        misses.current = 0;
      } catch (e) {
        // One dropped request is not a refusal.
        if (!refused(e) && ++misses.current < 3) return;
        ask(undefined);
        fail(
          refused(e)
            ? pick("请求已被拒绝或过期", "Request denied or expired")
            : reason(e),
        );
      }
    },
    2000,
    !!request,
  );
  async function start() {
    if (busy || !url.trim() || !name.trim()) return;
    asked = undefined;
    wait(true);
    fail("");
    misses.current = 0;
    try {
      ask(await connect(url.trim(), name.trim()));
    } catch (e) {
      fail(reason(e));
    } finally {
      wait(false);
    }
  }
  if (request)
    return (
      <section className="sync-code" aria-live="polite">
        <small>
          {pick("在已连接的设备上输入", "Enter on a connected device")}
        </small>
        <output aria-label={pick("配对码", "Pairing code")}>
          {[...request.code].map((c, i) => (
            <span key={i} style={{ animationDelay: i * 40 + "ms" }}>
              {c}
            </span>
          ))}
        </output>
        <Countdown
          key={request.id}
          until={request.expires}
          done={() => {
            ask(undefined);
            fail(pick("配对码已过期", "The code expired"));
          }}
        />
        <button className="subtle" onClick={() => ask(undefined)}>
          {t("取消")}
        </button>
      </section>
    );
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
    >
      {cloud.ended && (
        <small role="status" className="danger">
          {pick("此设备的授权已结束", "This device’s access has ended")}
        </small>
      )}
      <label className="sync-field">
        {pick("服务器或邀请链接", "Server or invite link")}
        <input
          className="field"
          data-focus
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="https://"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
      </label>
      <label className="sync-field">
        {pick("设备名称", "Device name")}
        <input
          className="field"
          maxLength={64}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <div className="row">
        <small role="status" className="danger">
          {error}
        </small>
        <button
          className="primary"
          aria-busy={busy}
          disabled={busy || !url.trim() || !name.trim()}
        >
          <Link2 size={16} />
          {pick("连接", "Connect")}
        </button>
      </div>
    </form>
  );
}

function Invite() {
  const [invite, set] = useState<{ url: string; expires: number }>();
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const [copied, copy] = useState(false);
  const code = useMemo(() => {
    if (!invite) return;
    const { data, size } = encode(invite.url, { ecc: "M", border: 3 });
    let path = "";
    data.forEach((row, y) =>
      row.forEach((on, x) => {
        if (on) path += `M${x} ${y}h1v1h-1z`;
      }),
    );
    return { path, size };
  }, [invite]);
  async function make() {
    wait(true);
    fail("");
    copy(false);
    try {
      set(await api("/pair/invite", {}));
    } catch (e) {
      fail(reason(e));
    } finally {
      wait(false);
    }
  }
  if (!invite || !code)
    return (
      <button className="result" disabled={busy} onClick={() => void make()}>
        <QrCode size={18} />
        <span>{error || pick("添加设备", "Add a device")}</span>
      </button>
    );
  return (
    <div className="sync-invite">
      <svg
        role="img"
        aria-label={pick("邀请二维码", "Invite QR code")}
        viewBox={`0 0 ${code.size} ${code.size}`}
        shapeRendering="crispEdges"
      >
        <path d={code.path} />
      </svg>
      <Countdown
        key={invite.url}
        until={invite.expires}
        done={() => set(undefined)}
      />
      <div className="row">
        <button
          className="subtle"
          onClick={() =>
            void navigator.clipboard.writeText(invite.url).then(
              () => copy(true),
              () => fail(pick("无法复制", "Couldn’t copy")),
            )
          }
        >
          {copied ? <Check size={15} /> : <Copy size={15} />}
          {error ||
            (copied ? pick("已复制", "Copied") : pick("复制链接", "Copy link"))}
        </button>
        <button
          className="icon"
          title={pick("收起二维码", "Hide QR code")}
          onClick={() => set(undefined)}
        >
          <X size={16} />
        </button>
      </div>
    </div>
  );
}

type Pending = {
  id: string;
  name: string;
  temporary: boolean;
  expires: number;
};
function Approval({
  request,
  settled,
}: {
  request: Pending;
  settled: () => void;
}) {
  const [code, set] = useState("");
  const [role, choose] = useState<Role>("write");
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const form = useRef<HTMLFormElement>(null);
  async function answer(path: string, body: object) {
    wait(true);
    fail("");
    try {
      await api(path, body);
      settled();
    } catch (e) {
      fail(
        path === "/admin/approve" && refused(e)
          ? pick("配对码不正确或已过期", "Code is wrong or expired")
          : reason(e),
      );
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
        form.current?.animate(
          [0, -7, 6, -3, 0].map((x) => ({ transform: `translateX(${x}px)` })),
          { duration: 280, easing: "ease-out" },
        );
    } finally {
      wait(false);
    }
  }
  return (
    <form
      ref={form}
      className="sync-request"
      aria-label={request.name}
      onSubmit={(e) => {
        e.preventDefault();
        if (code.length === 8 && !busy)
          void answer("/admin/approve", {
            id: request.id,
            code,
            role,
          });
      }}
    >
      <div className="row">
        <b>{request.name}</b>
        {request.temporary && <small>{pick("临时", "Temporary")}</small>}
      </div>
      <div className="row">
        <input
          className="field"
          aria-label={pick("配对码", "Pairing code")}
          placeholder={pick("配对码", "Pairing code")}
          autoComplete="off"
          spellCheck={false}
          value={code}
          inputMode="numeric"
          onChange={(e) => set(e.target.value.replace(/\D/g, "").slice(0, 8))}
        />
        <div
          className="tabbed"
          role="group"
          aria-label={pick("权限", "Access")}
        >
          {roles()
            // The server never lets a temporary device administer it.
            .filter(([value]) => value !== "admin" || !request.temporary)
            .map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={role === value}
                onClick={() => choose(value)}
              >
                {label}
              </button>
            ))}
        </div>
      </div>
      <div className="row">
        <small role="status" className="danger">
          {error}
        </small>
        <div className="row">
          <button
            type="button"
            className="subtle"
            disabled={busy}
            onClick={() => void answer("/admin/deny", { id: request.id })}
          >
            {pick("拒绝", "Deny")}
          </button>
          <button className="primary" disabled={busy || code.length < 8}>
            {pick("批准", "Approve")}
          </button>
        </div>
      </div>
    </form>
  );
}

type Device = {
  id: string;
  name: string;
  role: Role;
  temporary: boolean;
  expires: number;
  lastSeen: number;
};
function Devices({ self }: { self: string }) {
  const [requests, setRequests] = useState<Pending[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [error, fail] = useState("");
  const load = async () => {
    try {
      const [a, b] = await Promise.all([
        api<{ requests: Pending[] }>("/admin/pending"),
        api<{ devices: Device[] }>("/admin/devices"),
      ]);
      setRequests(a.requests);
      setDevices(b.devices);
      fail("");
    } catch (e) {
      fail(reason(e));
    }
  };
  usePoll(load, 4000);
  return (
    <>
      {requests.map((r) => (
        <Approval key={r.id} request={r} settled={() => void load()} />
      ))}
      <section
        className="prefs-group sync-devices"
        aria-label={pick("设备", "Devices")}
      >
        {devices.map((d) => (
          <div className="split" key={d.id}>
            <Laptop size={17} aria-hidden />
            <span>
              {d.name}
              <small>
                {[
                  roleName(d.role),
                  d.temporary && pick("临时", "Temporary"),
                  d.id === self
                    ? pick("此设备", "This device")
                    : d.lastSeen && moment(d.lastSeen),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
            </span>
            {d.id !== self && (
              <Sure
                label={pick("移除", "Remove")}
                sure={pick("确认移除", "Confirm removal")}
                act={() =>
                  api("/admin/revoke", { id: d.id }).then(load, (e) =>
                    fail(reason(e)),
                  )
                }
              />
            )}
          </div>
        ))}
        <Invite />
      </section>
      {error && (
        <small role="status" className="danger">
          {error}
        </small>
      )}
    </>
  );
}

type Stage = NonNullable<Cloud["progress"]>["stage"];
const stageName = (stage?: Stage) => {
  switch (stage) {
    case "checking":
      return pick("正在检查", "Checking");
    case "preparing":
      return pick("正在整理", "Preparing");
    case "downloading":
      return pick("正在下载", "Downloading");
    case "backup":
      return pick("保存备份", "Save the backup");
    case "uploading":
      return pick("正在上传", "Uploading");
    case "verifying":
      return pick("正在核对", "Verifying");
    case "applying":
      return pick("正在写入此设备", "Saving to this device");
    case "today":
      return pick("正在更新今日", "Updating Today");
    default:
      return pick("正在同步", "Syncing");
  }
};
// What was last asked for here. It outlives the dialog, as the sync does.
let asked: { confirm: boolean; at: number } | undefined;
function begin(cloud: Cloud, confirm: boolean) {
  if (cloud.busy) return;
  asked = { confirm, at: Date.now() };
  void cloud.run(confirm ? { confirm: true } : { manual: true });
}
// When progress last moved. Kept here so reopening the dialog shows the
// whole wait, not the time since it opened.
let moved: { step: string; at: number } | undefined;
function track({ busy, progress }: Cloud) {
  const step = [progress?.stage, progress?.done, progress?.total].join();
  if (!busy) moved = undefined;
  else if (moved?.step !== step) moved = { step, at: Date.now() };
}
const waited = (seconds: number) => {
  const text =
    seconds < 60
      ? pick(`${seconds} 秒`, `${seconds}s`)
      : Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  return pick("已等待 ", "Waiting ") + text;
};

function Progress({ cloud }: { cloud: Cloud }) {
  const [pressed, press] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(timer);
  }, []);
  track(cloud);
  const { stage, done = 0, total = 0 } = cloud.progress ?? {};
  // A press that came too late has no effect, so don't claim one.
  const stopping = pressed && stage !== "applying";
  const counted = total > 0;
  // One request can carry every record. Until a reply there is no fraction.
  const partway = counted && done > 0;
  const label = stopping ? pick("正在停止", "Stopping") : stageName(stage);
  const seconds = Math.floor((Date.now() - (moved?.at ?? Date.now())) / 1000);
  return (
    <section
      className="sync-run"
      aria-label={pick("同步进度", "Sync progress")}
    >
      <div className="row">
        <span>
          <b key={label} role="status">
            {label}
          </b>
          {(counted || seconds >= 2) && (
            <small>
              {[
                counted &&
                  pick(`${done} / ${total} 条`, `${done} of ${total} records`),
                seconds >= 2 && waited(seconds),
              ]
                .filter(Boolean)
                .join(" · ")}
            </small>
          )}
        </span>
        <button
          className="subtle"
          disabled={stopping || stage === "applying"}
          onClick={() => {
            press(true);
            cloud.stop();
          }}
        >
          <Pause size={15} />
          {pick("停止", "Stop")}
        </button>
      </div>
      <div
        className="sync-bar"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={partway ? total : undefined}
        aria-valuenow={partway ? done : undefined}
        data-counted={partway || undefined}
      >
        <i
          style={
            partway
              ? { transform: `scaleX(${Math.min(1, done / total)})` }
              : undefined
          }
        />
      </div>
    </section>
  );
}

/** A finished, stopped or failed run, with the way on from there. */
function Outcome({
  cloud,
  start,
}: {
  cloud: Cloud;
  start: (confirm: boolean) => void;
}) {
  const { error, stopped, preview, at, busy, failedStage: stage } = cloud;
  const merging = !!preview && !!asked?.confirm;
  // That request didn't succeed. A later background sync isn't its result.
  if ((error || stopped) && !merging) asked = undefined;
  if (!error && !stopped && !merging) {
    if (preview) return null;
    // Also where a merge left unfinished before a restart picks up again.
    if (!at && !busy)
      return (
        <section className="sync-run" data-state="stopped">
          <div className="row">
            <b role="status">{pick("尚未同步", "Not synced yet")}</b>
            <button className="primary" onClick={() => start(false)}>
              {pick("开始检查", "Check now")}
            </button>
          </div>
        </section>
      );
    if (!asked || at < asked.at) return null;
    return (
      <section className="sync-run" data-state="done">
        <div className="row">
          <Check size={18} aria-hidden />
          <b role="status">
            {asked.confirm
              ? pick("合并完成", "Merged")
              : pick("已同步", "Synced")}
          </b>
          <small>{moment(at)}</small>
        </div>
      </section>
    );
  }
  const cancelled = error === "Backup cancelled";
  const again =
    error === "Sync confirmation required" || error === "Sync marker failed";
  const recheck = !merging || again;
  // Once uploading has begun, the server may already hold some records.
  const partial =
    !cancelled &&
    (stage
      ? ["uploading", "verifying", "applying"].includes(stage)
      : stopped && merging);
  return (
    <section className="sync-run" data-state={error ? "failed" : "stopped"}>
      <div className="row">
        <span>
          <b role="status">
            {error
              ? explain(error)
              : stopped
                ? pick("同步已停止", "Sync stopped")
                : pick("合并尚未完成", "Merge not finished")}
          </b>
          {stage && !cancelled && !again && (
            <small>{pick("停在：", "Stopped at: ") + stageName(stage)}</small>
          )}
          {partial && (
            <small>
              {pick(
                "部分内容可能已上传",
                "Some records may already be uploaded",
              )}
            </small>
          )}
          {stopped && !cloud.auto && (
            <small>{pick("自动同步已暂停", "Automatic sync is paused")}</small>
          )}
        </span>
        <button
          className="primary"
          disabled={busy}
          onClick={() => start(!recheck)}
        >
          {recheck
            ? preview || again
              ? pick("重新检查", "Check again")
              : pick("重试", "Retry")
            : cancelled
              ? pick("备份并合并", "Back up and merge")
              : pick("继续合并", "Resume merge")}
        </button>
      </div>
    </section>
  );
}

export function SyncButton({
  cloud,
  open,
}: {
  cloud: Cloud;
  open: () => void;
}) {
  track(cloud);
  if (!cloud.linked && !cloud.ended) return null;
  const alert =
    !cloud.busy &&
    (cloud.ended ||
      cloud.error ||
      cloud.stopped ||
      cloud.preview ||
      cloud.conflicts > 0);
  const label = pick("同步", "Sync");
  const detail = cloud.progress
    ? stageName(cloud.progress.stage)
    : cloud.at
      ? moment(cloud.at)
      : "";
  return (
    <button
      className="rail-foot sync-foot"
      aria-label={label}
      title={label + (detail && " · " + detail)}
      aria-busy={cloud.busy}
      data-alert={alert ? "" : undefined}
      onClick={open}
    >
      <RefreshCw aria-hidden />
      <span>{label}</span>
    </button>
  );
}

export function SyncBox({ cloud, close }: { cloud: Cloud; close: () => void }) {
  const [error, fail] = useState("");
  const { session, preview, busy } = cloud;
  // Routine background checks finish quickly and stay out of the way.
  const [slow, linger] = useState(busy);
  useEffect(() => {
    if (!busy) return linger(false);
    const timer = setTimeout(() => linger(true), 400);
    return () => clearTimeout(timer);
  }, [busy]);
  const started = useRef(false);
  if (!busy) started.current = false;
  const start = (confirm: boolean) => {
    started.current = !busy;
    begin(cloud, confirm);
  };
  // Turning these on starts a check, which replaces any earlier attempt.
  const choose = (patch: { auto?: boolean; chats?: boolean }) => {
    if (busy) return;
    if (patch.auto || patch.chats !== undefined) {
      asked = { confirm: false, at: Date.now() };
      started.current = true;
    }
    cloud.set(patch);
  };
  const running = busy && (slow || started.current);
  // Counts describe the moment before a merge began, so they go once it does.
  const offered = preview && !(asked?.confirm ?? false) && !running;
  return (
    <Modal title={pick("同步与设备", "Sync and devices")} close={close}>
      {!cloud.linked ? (
        <Pair cloud={cloud} />
      ) : !session ? (
        <>
          {running ? (
            <Progress cloud={cloud} />
          ) : (
            <div className="row">
              <small role="status">
                {explain(cloud.error) ||
                  (cloud.stopped ? pick("同步已停止", "Sync stopped") : "")}
              </small>
              <button
                className="primary"
                disabled={busy}
                onClick={() => start(false)}
              >
                {t("重试")}
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <section className="prefs-group">
            <div className="split sync-status">
              <span>
                {session.name}
                <small>
                  {[
                    roleName(session.role),
                    session.temporary &&
                      pick("到期 ", "Until ") + moment(session.expires),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </span>
              <small>{cloud.at ? moment(cloud.at) : ""}</small>
              {!preview && !running && (
                <button
                  className="icon sync-now"
                  title={pick("立即同步", "Sync now")}
                  aria-label={pick("立即同步", "Sync now")}
                  aria-busy={busy}
                  aria-disabled={busy}
                  onClick={() => start(false)}
                >
                  <RefreshCw size={17} />
                </button>
              )}
            </div>
            {cloud.conflicts > 0 && (
              <div className="split">
                <span>
                  {count(
                    cloud.conflicts,
                    "处冲突，两个版本均已保留",
                    "conflict, both versions kept",
                    "conflicts, both versions kept",
                  )}
                </span>
                <button
                  className="icon"
                  title={pick("知道了", "Dismiss")}
                  onClick={() => cloud.set({ conflicts: 0 })}
                >
                  <Check size={16} />
                </button>
              </div>
            )}
          </section>
          {running ? (
            <Progress cloud={cloud} />
          ) : (
            <Outcome cloud={cloud} start={start} />
          )}
          {offered && (
            <section
              className="sync-merge"
              aria-label={pick("首次同步", "First sync")}
            >
              <dl>
                <div>
                  <dt>{pick("此设备", "This device")}</dt>
                  <dd>{preview.local}</dd>
                </div>
                <i aria-hidden />
                <div>
                  <dt>{pick("服务器", "Server")}</dt>
                  <dd>{preview.remote}</dd>
                </div>
              </dl>
              <div className="row">
                <small>
                  {preview.conflicts > 0 &&
                    count(
                      preview.conflicts,
                      "处冲突，保留两个版本",
                      "conflict, keeps both versions",
                      "conflicts, keeps both versions",
                    )}
                </small>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => start(true)}
                >
                  {pick("备份并合并", "Back up and merge")}
                </button>
              </div>
            </section>
          )}
          <section className="prefs-group">
            <label className="split">
              {pick("自动同步", "Sync automatically")}
              <input
                type="checkbox"
                checked={cloud.auto}
                disabled={busy}
                onChange={(e) => choose({ auto: e.target.checked })}
              />
            </label>
            <label className="split">
              {pick("同步 AI 对话", "Sync AI chats")}
              <input
                type="checkbox"
                checked={cloud.chats}
                disabled={busy}
                onChange={(e) => choose({ chats: e.target.checked })}
              />
            </label>
          </section>
          {session.role === "admin" && <Devices self={session.id} />}
          {session.role === "admin" && !session.temporary && (
            <ServerAdmin cloud={cloud} />
          )}
          <div className="row">
            <small role="status" className="danger">
              {error}
            </small>
            <Sure
              label={pick("断开连接", "Disconnect")}
              sure={pick("确认断开", "Confirm disconnect")}
              disabled={running}
              act={() => {
                asked = undefined;
                return cloud.leave().catch((e) => fail(reason(e)));
              }}
            >
              <Unlink size={15} />
            </Sure>
          </div>
        </>
      )}
    </Modal>
  );
}
