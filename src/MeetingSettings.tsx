import { useEffect, useState } from "react";
import { Download, Pause, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { Modal } from "./Content";
import { n as plural, pick, t } from "./i18n";
import { Sure } from "./MeetingBits";
import { controls, meetingDefaults, useMeetings } from "./meetings";
import type { MeetingSettings } from "./meetingTypes";
import type { Data, Props, Update } from "./model";

export const meetingSettings = (d: Data) =>
  d.settings.meeting ?? meetingDefaults();
export const setMeeting = (update: Update, patch: Partial<MeetingSettings>) =>
  update((d) => {
    d.settings.meeting = {
      ...(d.settings.meeting ?? meetingDefaults()),
      ...patch,
    };
  });

const size = (bytes: number) =>
  bytes >= 1e9
    ? (bytes / 1e9).toFixed(1) + " GB"
    : Math.round(bytes / 1e6) + " MB";

/** The speech model on this device. Its row is also its progress bar. */
export function ModelRow({ blocked }: { blocked?: boolean }) {
  const { model, live } = useMeetings();
  const { status, bytes, total } = model;
  const part = total ? Math.min(1, bytes / total) : 0;
  const moving = status === "downloading";
  const begun =
    moving || status === "paused" || (status === "error" && !!bytes);
  return (
    <div
      className="split mt-model"
      data-state={status}
      style={{ "--part": begun ? part : 0 } as React.CSSProperties}
    >
      <span>
        {pick("转写模型", "Transcription model")}
        <small role={status === "error" ? "alert" : undefined}>
          {status === "error" && (
            <b className="danger">
              {pick("下载失败", "Download failed")}
              {begun && " · "}
            </b>
          )}
          {begun
            ? size(bytes) + " / " + size(total)
            : [status === "ready" && model.version, total > 0 && size(total)]
                .filter(Boolean)
                .join(" · ")}
        </small>
      </span>
      {begun && (
        <small
          className="mt-percent"
          role="progressbar"
          aria-label={pick("下载进度", "Download progress")}
          aria-valuenow={Math.round(part * 100)}
        >
          {Math.round(part * 100)}%
        </small>
      )}
      <div className="row">
        {moving ? (
          <button className="subtle" onClick={() => controls.model("pause")}>
            <Pause size={15} />
            {pick("暂停", "Pause")}
          </button>
        ) : status === "ready" ? (
          <button
            className="subtle"
            disabled={!!live}
            onClick={() => controls.model("download")}
          >
            <RefreshCw size={15} />
            {pick("更新", "Update")}
          </button>
        ) : (
          <button
            className={blocked && !begun ? "primary" : "subtle"}
            onClick={() => controls.model("download")}
          >
            {status === "error" ? (
              <RotateCcw size={15} />
            ) : (
              <Download size={15} />
            )}
            {status === "error"
              ? t("重试")
              : status === "paused"
                ? pick("继续", "Resume")
                : pick("下载", "Download")}
          </button>
        )}
        {(status === "ready" || (begun && !moving)) && (
          <Sure
            ask={t("确认删除")}
            title={pick("删除模型", "Delete model")}
            disabled={!!live}
            onSure={() => controls.model("delete")}
          >
            <Trash2 size={16} />
          </Sure>
        )}
      </div>
    </div>
  );
}

const periods = [7, 30, 90, 0] as const;
/** Recordings and the speech model, in the settings window. */
export function MeetingPrefs(p: Props) {
  const { audio } = useMeetings();
  const settings = meetingSettings(p.data);
  const [pending, confirm] = useState<{
    days: MeetingSettings["retention"];
    count: number;
  }>();
  useEffect(() => controls.refresh(), []);
  function keep(days: MeetingSettings["retention"]) {
    const cutoff = Date.now() - days * 86400000;
    const count = days
      ? p.data.meetings.filter(
          (m) => audio.includes(m.id) && m.created < cutoff,
        ).length
      : 0;
    // Shortening the period deletes recordings, so it says how many first.
    if (count && !pending) return confirm({ days, count });
    setMeeting(p.update, { retention: days });
    confirm(undefined);
  }
  return (
    <section className="prefs-group" aria-label={pick("会议", "Meetings")}>
      <label className="split">
        {pick("会议录音保留", "Keep meeting recordings")}
        <select
          className="field"
          value={settings.retention}
          onChange={(e) =>
            keep(+e.target.value as MeetingSettings["retention"])
          }
        >
          {periods.map((n) => (
            <option key={n} value={n}>
              {n ? plural("{n} 天", n) : pick("永久", "Forever")}
            </option>
          ))}
        </select>
      </label>
      <ModelRow />
      {pending && (
        <Modal
          title={pick(
            `删除 ${pending.count} 段录音？`,
            `Delete ${pending.count} ${pending.count === 1 ? "recording" : "recordings"}?`,
          )}
          close={() => confirm(undefined)}
        >
          <div className="row">
            <small>
              {pick("纪要和逐字稿会保留", "Minutes and transcripts stay")}
            </small>
            <div className="row">
              <button
                className="subtle"
                data-focus
                onClick={() => confirm(undefined)}
              >
                {t("取消")}
              </button>
              <button
                className="subtle danger"
                onClick={() => keep(pending.days)}
              >
                {t("删除")}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
