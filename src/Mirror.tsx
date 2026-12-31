import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  CameraOff,
  FlipHorizontal2,
  LoaderCircle,
  Maximize,
  Minimize,
  SwitchCamera,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { Modal } from "./Content";
import { desktopFocus } from "./desktop";
import { isFullscreen, setFullscreen } from "./fullscreen";
import { t } from "./i18n";
import { isLocked, onLock } from "./Lock";
import { drag, mac, native } from "./storage";
import "./mirror.css";

const messages = {
  denied: "未允许访问摄像头",
  restricted: "系统限制了摄像头访问",
  settings: "无法打开系统设置",
  missing: "未找到摄像头",
  busy: "摄像头被占用或无法启动",
  disconnected: "摄像头已断开",
  unavailable: "摄像头不可用",
};
type CameraError = keyof typeof messages;
function cameraError(error: unknown): CameraError {
  switch ((error as Error)?.name) {
    case "NotAllowedError":
    case "SecurityError":
      // On macOS we already checked system permission before asking WebKit.
      return mac ? "unavailable" : "denied";
    case "NotFoundError":
    case "OverconstrainedError":
      return "missing";
    case "NotReadableError":
    case "AbortError":
      return "busy";
    default:
      return "unavailable";
  }
}

// A driver may already mirror its feed. Keep just the correction on this device.
function orientation(
  track: MediaStreamTrack,
  cameras: MediaDeviceInfo[],
  requested?: string,
) {
  const id = track.getSettings().deviceId || requested || "";
  const label = track.label;
  // Some webviews rotate device IDs on reload. Use a unique device name
  // when possible, but distinguish two attached cameras of the same model.
  const unique = label && cameras.filter((d) => d.label === label).length === 1;
  const key = unique ? "nook:mirror:name:" + label : "nook:mirror:id:" + id;
  let mirrored = true;
  try {
    mirrored = localStorage.getItem(key) !== "original";
  } catch {
    // Storage may be unavailable in a private webview.
  }
  return { id, label, key, mirrored };
}

// Switching to or from fullscreen can take focus away for a moment.
const settling = 1500;

/** Native fullscreen, given back on close unless the window already had it. */
function useFullscreen() {
  const [full, setFull] = useState<boolean>();
  const [failed, fail] = useState(false);
  const before = useRef(false);
  const owned = useRef(false);
  const until = useRef(0);
  const switching = useRef(false);
  useEffect(() => {
    if (!native) return;
    let live = true;
    void isFullscreen().then(
      (on) => {
        if (!live) return;
        before.current = on;
        setFull(on);
      },
      () => {},
    );
    // The system can also leave fullscreen, for example from the title bar.
    const resized = () => {
      if (switching.current) return;
      void isFullscreen().then(
        (on) => {
          if (!live || switching.current) return;
          if (!on) owned.current = before.current = false;
          setFull(on);
        },
        () => {},
      );
    };
    window.addEventListener("resize", resized);
    return () => {
      live = false;
      window.removeEventListener("resize", resized);
      if (owned.current) void setFullscreen(false).catch(() => {});
      owned.current = false;
    };
  }, []);
  async function toggle() {
    if (full === undefined || switching.current) return;
    const on = !full;
    const had = owned.current;
    switching.current = true;
    until.current = Date.now() + settling;
    // Claimed first, so closing during the switch still restores the window.
    owned.current = on && !before.current;
    fail(false);
    try {
      await setFullscreen(on);
      setFull(on);
    } catch {
      owned.current = had;
      fail(true);
    } finally {
      switching.current = false;
    }
  }
  return { full, failed, owned, until, toggle };
}

export function Mirror({ close }: { close: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [request, start] = useState<{ id?: string }>({});
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [source, setSource] = useState<ReturnType<typeof orientation>>();
  const [error, setError] = useState<CameraError>();
  const [ready, setReady] = useState(false);
  const [still, rest] = useState(false);
  const screen = useFullscreen();
  const keys = useRef((_: KeyboardEvent) => {});
  keys.current = (e) => {
    if (e.key !== "Escape" || isLocked()) return;
    // Handled here, as a repeated Escape can close a dialog on its own.
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    if (screen.full && screen.owned.current) void screen.toggle();
    else close();
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);
  // Controls step aside while nobody is using them.
  useEffect(() => {
    rest(false);
    if (!ready) return;
    let timer: number;
    const wake = () => {
      rest(false);
      clearTimeout(timer);
      timer = window.setTimeout(() => rest(true), 2500);
    };
    wake();
    const events = ["pointermove", "pointerdown", "keydown"] as const;
    for (const type of events) window.addEventListener(type, wake, true);
    return () => {
      clearTimeout(timer);
      for (const type of events) window.removeEventListener(type, wake, true);
    };
  }, [ready]);

  function flip() {
    if (!source) return;
    setSource({ ...source, mirrored: !source.mirrored });
    try {
      if (source.mirrored) localStorage.setItem(source.key, "original");
      else localStorage.removeItem(source.key);
    } catch {
      // Flipping still works for the current preview.
    }
  }

  // Each open, switch or retry owns one request, including any late response.
  useLayoutEffect(() => {
    const player = video.current!;
    const media = navigator.mediaDevices;
    let stream: MediaStream | undefined;
    let disposed = false;
    let pending = true;
    let blurred = false;
    let resume: (() => void) | undefined;
    let inventory = 0;

    function done() {
      if (pending && native) void invoke("mirror_camera", { pending: false });
      pending = false;
    }
    function stop() {
      resume?.();
      done();
      stream?.getTracks().forEach((track) => {
        track.onended = null;
        track.stop();
      });
      stream = undefined;
      player.srcObject = null;
    }
    function dismiss() {
      if (disposed) return;
      disposed = true;
      stop();
      close();
    }
    // Leaving Nook turns the camera off. During a fullscreen switch, decide
    // once it has settled instead.
    function leave() {
      const wait = screen.until.current - Date.now();
      if (wait <= 0) return dismiss();
      window.setTimeout(() => {
        if (document.hidden || (blurred && !document.hasFocus())) dismiss();
      }, wait);
    }
    function visibility() {
      if (document.hidden) leave();
    }
    function focus() {
      blurred = false;
      resume?.();
    }
    function blur() {
      // The system permission sheet can temporarily take focus.
      blurred = true;
      if (!pending) leave();
    }
    function fail(reason: CameraError) {
      if (disposed) return;
      stop();
      setReady(false);
      setError(reason);
      if (media && reason !== "denied" && reason !== "restricted")
        void devices();
    }
    async function devices() {
      const revision = ++inventory;
      let inputs: MediaDeviceInfo[] = [];
      try {
        const list = await media.enumerateDevices();
        inputs = list.filter((d) => d.kind === "videoinput" && d.deviceId);
      } catch {
        // Device discovery is optional for a single-camera preview.
      }
      if (!disposed && revision === inventory) setCameras(inputs);
      return inputs;
    }
    async function open() {
      setSource(undefined);
      setReady(false);
      setError(undefined);
      try {
        if (mac) {
          const access = await invoke<"allowed" | "denied" | "restricted">(
            "camera_access",
          );
          if (disposed) return;
          // The system sheet can resolve before the main window regains
          // focus. Keep the camera off until then, and never wait indefinitely
          // if the user has switched to a different app.
          if (blurred && !document.hasFocus()) {
            await new Promise<void>((resolve) => {
              const timer = window.setTimeout(() => resume?.(), 500);
              resume = () => {
                window.clearTimeout(timer);
                resume = undefined;
                resolve();
              };
            });
          }
          if (disposed) return;
          if (document.hidden || (blurred && !document.hasFocus()))
            return dismiss();
          if (access === "denied" || access === "restricted")
            return fail(access);
          if (access !== "allowed") return fail("unavailable");
        }
        if (native) await invoke("mirror_camera", { pending: true });
        if (disposed) return;
        const incoming = await media.getUserMedia({
          audio: false,
          video: {
            ...(request.id
              ? { deviceId: { exact: request.id } }
              : { facingMode: { ideal: "user" } }),
            // The default is often 640 × 480, too soft for a whole screen.
            width: { ideal: 1280 },
            height: { ideal: 720 },
            frameRate: { ideal: 30 },
          },
        });
        done();
        if (disposed || document.hidden || (blurred && !document.hasFocus())) {
          incoming.getTracks().forEach((track) => track.stop());
          dismiss();
          return;
        }
        stream = incoming;
        const track = stream.getVideoTracks()[0];
        if (!track || track.readyState === "ended") return fail("disconnected");
        track.onended = () => fail("disconnected");
        player.srcObject = stream;
        const [inputs] = await Promise.all([devices(), player.play()]);
        if (disposed || !stream) return;
        setSource(orientation(track, inputs, request.id));
        setReady(true);
      } catch (err) {
        if (disposed || (!pending && !stream)) return;
        if (blurred && !document.hasFocus()) return dismiss();
        fail(cameraError(err));
      }
    }

    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    for (const target of [window, desktopFocus]) {
      target.addEventListener("blur", blur, options);
      target.addEventListener("focus", focus, options);
    }
    window.addEventListener("pagehide", dismiss, options);
    document.addEventListener("visibilitychange", visibility, options);
    media?.addEventListener("devicechange", devices, options);
    const unlisten = onLock(dismiss);
    if (document.hidden || isLocked()) dismiss();
    else void open();
    return () => {
      unlisten();
      disposed = true;
      stop();
      listeners.abort();
    };
  }, [request]);

  const active = source?.id || request.id;
  const index = Math.max(
    0,
    cameras.findIndex((camera) =>
      active ? camera.deviceId === active : camera.label === source?.label,
    ),
  );
  const name = source?.label || t("摄像头 {n}", { n: index + 1 });
  return (
    <Modal
      title={t("镜子")}
      close={close}
      action={
        <div className="mirror-tools">
          {ready && (
            <button
              className="icon"
              title={t("左右翻转")}
              aria-label={t("左右翻转")}
              aria-pressed={source?.mirrored}
              onClick={flip}
            >
              <FlipHorizontal2 size={19} />
            </button>
          )}
          {cameras.length > 1 && (
            <button
              className="icon"
              title={t("切换摄像头")}
              aria-label={t("切换摄像头")}
              disabled={!ready && !error}
              onClick={() =>
                start({ id: cameras[(index + 1) % cameras.length].deviceId })
              }
            >
              <SwitchCamera size={20} />
            </button>
          )}
          {screen.full !== undefined && (
            <button
              className="icon"
              title={t(screen.full ? "退出全屏" : "全屏")}
              aria-label={t(screen.full ? "退出全屏" : "全屏")}
              disabled={!ready && !error}
              onClick={() => void screen.toggle()}
            >
              {screen.full ? <Minimize size={19} /> : <Maximize size={19} />}
            </button>
          )}
        </div>
      }
    >
      <div
        className="mirror-frame"
        data-ready={ready}
        data-still={still || undefined}
        data-full={screen.full || undefined}
        onDoubleClick={(e) => {
          if (e.target === e.currentTarget && ready) void screen.toggle();
        }}
      >
        {mac && <div className="mirror-drag" {...drag} />}
        <video
          ref={video}
          aria-label={t("镜子")}
          muted
          playsInline
          disablePictureInPicture
          data-ready={ready}
          data-mirrored={source?.mirrored}
        />
        {error ? (
          <div className="mirror-error">
            <CameraOff aria-hidden />
            <span role="alert">{t(messages[error])}</span>
            {mac && (error === "denied" || error === "settings") ? (
              <button
                className="subtle"
                onClick={() =>
                  void invoke("camera_settings").catch(() =>
                    setError("settings"),
                  )
                }
              >
                {t("打开系统设置")}
              </button>
            ) : (
              <button
                className="subtle"
                onClick={() => start(error === "busy" ? { ...request } : {})}
              >
                {t("重试")}
              </button>
            )}
          </div>
        ) : (
          <div role="status" className="mirror-status">
            {!ready && <LoaderCircle aria-hidden />}
            <span>{ready ? name : t("正在启动摄像头")}</span>
          </div>
        )}
        {screen.failed && (
          <small role="alert" className="mirror-note">
            {t("无法切换全屏")}
          </small>
        )}
      </div>
    </Modal>
  );
}
