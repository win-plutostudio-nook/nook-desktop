import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowUpRight, BellRing } from "lucide-react";
import { pick } from "./i18n";
import { notificationStatus, type NotificationStatus } from "./notifications";

export function NotificationSettings() {
  const [status, setStatus] = useState<NotificationStatus | "error">();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const revision = useRef(0);

  async function refresh(request = false) {
    const id = ++revision.current;
    try {
      const state = await notificationStatus(request);
      if (id === revision.current) setStatus(state);
    } catch {
      if (id === revision.current) setStatus("error");
    }
  }
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === "visible") {
        setError("");
        void refresh();
      }
    };
    check();
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      revision.current++;
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);

  async function act(button: HTMLButtonElement) {
    setError("");
    setBusy(true);
    try {
      if (status === "prompt" || status === "error")
        await refresh(status === "prompt");
      else if (status === "denied") await invoke("notification_settings");
      else {
        if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
          button.querySelector("svg")?.animate(
            [0, -16, 12, -6, 0].map((angle) => ({
              transform: `rotate(${angle}deg)`,
            })),
            { duration: 320, easing: "ease-out" },
          );
        await invoke("test_notification");
      }
    } catch {
      setError(
        status === "denied"
          ? pick("无法打开系统设置", "Couldn’t open settings")
          : pick("发送失败", "Couldn’t send"),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="split notification-row">
      {pick("系统通知", "System notifications")}
      <div className="row" aria-live="polite">
        <small>
          {error ||
            (status === "allowed"
              ? pick("已允许", "Allowed")
              : status === "denied"
                ? pick("已关闭", "Off")
                : status === "error"
                  ? pick("无法读取权限", "Status unavailable")
                  : "")}
        </small>
        {status && (
          <button
            className="subtle"
            key={status}
            disabled={busy}
            aria-busy={busy}
            onClick={(e) => void act(e.currentTarget)}
          >
            {status === "prompt" ? (
              pick("允许通知", "Allow notifications")
            ) : status === "denied" ? (
              <>
                {pick("打开系统设置", "Open system settings")}
                <ArrowUpRight size={15} />
              </>
            ) : status === "error" ? (
              pick("重试", "Retry")
            ) : (
              <>
                <BellRing size={15} />
                {pick("发送测试通知", "Send test notification")}
              </>
            )}
          </button>
        )}
      </div>
    </div>
  );
}
