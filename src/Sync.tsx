import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Check,
  Copy,
  Laptop,
  Link2,
  QrCode,
  RefreshCw,
  Unlink,
  X,
} from "lucide-react";
import { encode } from "uqr";
import { api, connect, type Session } from "./cloud";
import { Modal } from "./Content";
import { pick, t } from "./i18n";
import { localDay, monthDay, time } from "./model";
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
  if (status === "409") return pick("内容已变化，请重试", "Changed. Try again");
  if (text === "Use an HTTPS origin")
    return pick("请输入 HTTPS 地址", "Enter an HTTPS address");
  if (text.includes("32 MiB"))
    return pick("有内容超过 32 MB", "An item is larger than 32 MB");
  if (/^(Invalid|Missing|Attachment|Nook workspace)/.test(text))
    return pick("数据校验失败，未做更改", "Data check failed. Nothing changed");
  return pick("无法连接服务器", "Couldn’t reach the server");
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
  children,
}: {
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
      disabled={busy}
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

export function SyncButton({
  cloud,
  open,
}: {
  cloud: Cloud;
  open: () => void;
}) {
  if (!cloud.linked && !cloud.ended) return null;
  const alert =
    cloud.ended || cloud.error || cloud.preview || cloud.conflicts > 0;
  const label = pick("同步", "Sync");
  return (
    <button
      className="rail-foot sync-foot"
      aria-label={label}
      title={label + (cloud.at ? " · " + moment(cloud.at) : "")}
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
  const { session, preview } = cloud;
  return (
    <Modal title={pick("同步与设备", "Sync and devices")} close={close}>
      {!cloud.linked ? (
        <Pair cloud={cloud} />
      ) : !session ? (
        <div className="row">
          <small role="status">{explain(cloud.error)}</small>
          <button
            className="primary"
            aria-busy={cloud.busy}
            disabled={cloud.busy}
            onClick={() => void cloud.run({ manual: true })}
          >
            {t("重试")}
          </button>
        </div>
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
              <small role="status" className={cloud.error ? "danger" : ""}>
                {explain(cloud.error) || (cloud.at ? moment(cloud.at) : "")}
              </small>
              {!preview && (
                <button
                  className="icon sync-now"
                  title={pick("立即同步", "Sync now")}
                  aria-label={pick("立即同步", "Sync now")}
                  aria-busy={cloud.busy}
                  aria-disabled={cloud.busy}
                  onClick={() => {
                    if (!cloud.busy) void cloud.run({ manual: true });
                  }}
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
          {preview && (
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
                  disabled={cloud.busy}
                  aria-busy={cloud.busy}
                  onClick={() => void cloud.run({ confirm: true })}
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
                onChange={(e) => cloud.set({ auto: e.target.checked })}
              />
            </label>
            <label className="split">
              {pick("同步 AI 对话", "Sync AI chats")}
              <input
                type="checkbox"
                checked={cloud.chats}
                onChange={(e) => cloud.set({ chats: e.target.checked })}
              />
            </label>
          </section>
          {session.role === "admin" && <Devices self={session.id} />}
          <div className="row">
            <small role="status" className="danger">
              {error}
            </small>
            <Sure
              label={pick("断开连接", "Disconnect")}
              sure={pick("确认断开", "Confirm disconnect")}
              act={() => cloud.leave().catch((e) => fail(reason(e)))}
            >
              <Unlink size={15} />
            </Sure>
          </div>
        </>
      )}
    </Modal>
  );
}
