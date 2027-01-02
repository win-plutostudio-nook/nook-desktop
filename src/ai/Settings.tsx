import { useEffect, useState } from "react";
import { produce } from "immer";
import { ChevronDown, Download, KeyRound, Plus, Trash2 } from "lucide-react";
import { Modal } from "../Content";
import { KeyField } from "../Dialogs";
import { t, pick } from "../i18n";
import type {
  AISettings as Preferences,
  Interface,
  Kind,
  Module,
  Props,
  Provider,
  Region,
} from "../model";
import type { Choice } from "../meetingTypes";
import { meetingSettings, setMeeting } from "../MeetingSettings";
import { allowed } from "../access";
import type { ServerAI } from "nook-ai-core/server";
import type { ServerState } from "../useServerAI";
import { adapter, reason } from "./providers";
import { hasKeys, listModels, saveKey } from "./transport";
import {
  canList,
  canSearch,
  effortsOf,
  fresh,
  kindOf,
  kinds,
  presetOf,
  presets,
} from "./presets";
import "./ai.css";
const apis: [Interface, string][] = [
  ["chat", "OpenAI Chat Completions"],
  ["responses", "OpenAI Responses"],
  ["anthropic", "Anthropic Messages"],
];
const regions: [Region, string][] = [
  ["global", "国际"],
  ["china", "中国"],
];
const validBase = (s: string) => {
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
};
function Service({
  p,
  saved,
  expanded,
  toggle,
  edit,
  drop,
  keyed,
}: {
  p: Provider;
  saved: boolean;
  expanded: boolean;
  toggle: () => void;
  edit: (fn: (p: Provider) => void) => void;
  drop: () => void;
  keyed: (on: boolean) => void;
}) {
  const [key, setKey] = useState("");
  const [note, say] = useState("");
  const [busy, wait] = useState(false);
  const [doomed, doom] = useState(false);
  const [models, setModels] = useState(p.models.join("\n"));
  const preset = presetOf(p);
  async function storeKey(value: string | null) {
    try {
      keyed(await saveKey(p, value));
      setKey("");
      say("");
    } catch (e) {
      say(t(reason(e)));
    }
  }
  async function fetchModels() {
    wait(true);
    say("");
    try {
      const ids = await listModels(p, adapter(p.api, kindOf(p)).models);
      const merged = [...new Set([...p.models, ...ids])];
      setModels(merged.join("\n"));
      edit((x) => {
        x.models = merged;
        if (!x.model) x.model = ids[0] ?? "";
      });
      say(t("已获取 {n} 个模型", { n: ids.length }));
    } catch (e) {
      say(t(reason(e)));
    } finally {
      wait(false);
    }
  }
  return (
    <div className="ai-service" data-open={expanded || undefined}>
      <button
        className="ai-service-head"
        aria-expanded={expanded}
        onClick={toggle}
      >
        <span>{p.name || t("未命名服务")}</span>
        <small>
          {preset
            ? [
                p.name !== preset.name && preset.name,
                preset.base.global !== preset.base.china &&
                  t(p.region === "china" ? "中国" : "国际"),
              ]
                .filter(Boolean)
                .join(" · ")
            : apis.find((a) => a[0] === p.api)?.[1]}
        </small>
        <KeyRound
          size={15}
          className={saved ? "ai-keyed" : "ai-unkeyed"}
          aria-label={t(saved ? "已保存密钥" : "未设置密钥")}
        />
        <ChevronDown size={16} className="ai-chev" />
      </button>
      {expanded && (
        <div className="ai-service-body">
          <label className="ai-row">
            {t("名称")}
            <input
              className="field"
              value={p.name}
              onChange={(e) => edit((x) => void (x.name = e.target.value))}
            />
          </label>
          {preset ? (
            preset.base.global !== preset.base.china && (
              <div className="ai-row">
                {t("地区")}
                <span
                  className="ai-seg"
                  role="radiogroup"
                  aria-label={t("地区")}
                >
                  {regions.map(([r, label]) => (
                    <button
                      key={r}
                      role="radio"
                      aria-checked={(p.region ?? "global") === r}
                      onClick={() => {
                        if ((p.region ?? "global") === r) return;
                        edit((x) => {
                          x.region = r;
                          x.base = preset.base[r];
                        });
                        // Keys are issued per region.
                        if (saved) void storeKey("");
                      }}
                    >
                      {t(label)}
                    </button>
                  ))}
                </span>
              </div>
            )
          ) : (
            <>
              <label className="ai-row">
                {t("接口")}
                <select
                  className="field"
                  value={p.api}
                  onChange={(e) =>
                    edit((x) => {
                      x.api = e.target.value as Interface;
                      if (x.api === "anthropic" && !x.maxTokens)
                        x.maxTokens = 32000;
                      if (!effortsOf(x).includes(x.effort)) x.effort = "";
                    })
                  }
                >
                  {apis.map(([v, label]) => (
                    <option key={v} value={v}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="ai-row">
                {t("地址")}
                <input
                  className="field"
                  spellCheck={false}
                  placeholder="https://"
                  value={p.base}
                  aria-invalid={!!p.base && !validBase(p.base)}
                  onChange={(e) =>
                    edit((x) => void (x.base = e.target.value.trim()))
                  }
                  onBlur={() =>
                    saved && validBase(p.base) && void storeKey(null)
                  }
                />
              </label>
            </>
          )}
          <div className="ai-row">
            {t("API 密钥")}
            <span className="ai-inline">
              <input
                className="field"
                type="password"
                aria-label={t("API 密钥")}
                autoComplete="off"
                spellCheck={false}
                placeholder={saved ? "••••••••" : ""}
                value={key}
                onChange={(e) => setKey(e.target.value)}
                onKeyDown={(e) =>
                  e.key === "Enter" && key.trim() && void storeKey(key)
                }
              />
              {key.trim() ? (
                <button
                  className="subtle"
                  disabled={!validBase(p.base)}
                  onClick={() => void storeKey(key)}
                >
                  {t("保存")}
                </button>
              ) : (
                saved && (
                  <button className="subtle" onClick={() => void storeKey("")}>
                    {t("清除")}
                  </button>
                )
              )}
            </span>
          </div>
          <div className="ai-row top">
            {t("模型")}
            <span className="ai-stack">
              <textarea
                className="field"
                rows={3}
                spellCheck={false}
                aria-label={t("模型")}
                placeholder={t("每行一个模型 ID")}
                value={models}
                onChange={(e) => setModels(e.target.value)}
                onBlur={() =>
                  edit((x) => {
                    x.models = [
                      ...new Set(
                        models
                          .split(/[\n,]/)
                          .map((m) => m.trim())
                          .filter(Boolean),
                      ),
                    ];
                  })
                }
              />
              {canList(p) && (
                <button
                  className="subtle"
                  disabled={busy || !saved}
                  onClick={() => void fetchModels()}
                >
                  <Download size={15} />
                  {t("从服务获取")}
                </button>
              )}
            </span>
          </div>
          <label className="ai-row">
            {t("默认模型")}
            <select
              className="field"
              value={p.model}
              onChange={(e) => edit((x) => void (x.model = e.target.value))}
            >
              <option value="">{t("无")}</option>
              {[...new Set([p.model, ...p.models].filter(Boolean))].map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          <label className="ai-row">
            {t("默认思考强度")}
            <select
              className="field"
              value={p.effort}
              onChange={(e) => edit((x) => void (x.effort = e.target.value))}
            >
              {effortsOf(p).map((x) => (
                <option key={x} value={x}>
                  {x || t("默认强度")}
                </option>
              ))}
            </select>
          </label>
          <label className="ai-row">
            {t("最大输出 tokens")}
            <input
              className="field"
              inputMode="numeric"
              placeholder={t("服务默认")}
              value={p.maxTokens || ""}
              onChange={(e) =>
                edit((x) => {
                  const n = parseInt(
                    e.target.value.replace(/\D/g, "") || "0",
                    10,
                  );
                  x.maxTokens = Math.min(n, 10_000_000);
                })
              }
            />
          </label>
          <label className="ai-row top">
            {t("系统提示词")}
            <textarea
              className="field"
              rows={3}
              value={p.system}
              onChange={(e) => edit((x) => void (x.system = e.target.value))}
            />
          </label>
          {canSearch(p) && (
            <label className="split">
              {t("联网搜索")}
              <input
                type="checkbox"
                checked={p.search}
                onChange={(e) =>
                  edit((x) => void (x.search = e.target.checked))
                }
              />
            </label>
          )}
          <div className="row">
            <small role="status">{note}</small>
            <button
              className={"subtle" + (doomed ? " danger" : "")}
              onBlur={() => doom(false)}
              onClick={() => (doomed ? drop() : doom(true))}
            >
              <Trash2 size={15} />
              {doomed ? t("确认删除") : t("删除服务")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
const modules = (): [Module, string][] => [
  ["work", t("工作")],
  ["life", t("生活")],
  ["daily", pick("今日清单", "Daily lists")],
  ["calendar", pick("日历", "Calendar")],
  ["notes", pick("随记", "Notes")],
  ["boards", pick("白板", "Whiteboards")],
  ["repayments", pick("还款", "Repayments")],
];
const nameOf = (p: Provider) => p.name || p.base || t("未命名服务");
const modelsOf = (p: Provider) => [
  ...new Set([p.model, ...p.models].filter(Boolean)),
];
/** A model and effort of its own for one job, or whatever is the default. */
function ModelRows({
  ai,
  id,
  chosen,
  label,
  effortLabel,
  lost,
  off,
  quick,
  choose,
}: {
  ai: Preferences;
  id: string;
  chosen?: Choice;
  label: string;
  effortLabel: string;
  lost: string;
  /** What "none" is called here. */
  off?: string;
  /** Answers have to keep up with speech. */
  quick?: boolean;
  choose: (next?: Choice) => void;
}) {
  const provider = ai.providers.find((p) => p.id === chosen?.provider);
  // A removed service or model stays selected and marked until the user decides.
  const missing =
    chosen && !(provider && modelsOf(provider).includes(chosen.model));
  const usual =
    ai.providers.length === 1
      ? ai.providers[0]
      : ai.providers.find((p) => p.id === ai.defaultProvider);
  const efforts = provider ? effortsOf(provider) : [];
  const effort = chosen?.effort ?? provider?.effort ?? "";
  const value = (id: string, model: string) => id + "\n" + model;
  return (
    <>
      <label className="ai-row">
        {label}
        <select
          className="field"
          aria-label={label}
          aria-invalid={missing || undefined}
          aria-describedby={missing ? id + "-missing" : undefined}
          value={chosen ? value(chosen.provider, chosen.model) : ""}
          onChange={(e) => {
            const [id, model] = e.target.value.split("\n");
            const next = ai.providers.find((p) => p.id === id);
            choose(
              next && {
                provider: id,
                model,
                effort:
                  id === provider?.id
                    ? effort
                    : quick && kindOf(next) === "deepseek"
                      ? "none"
                      : next.effort,
              },
            );
          }}
        >
          <option value="">
            {pick("跟随默认", "Follow default") +
              " · " +
              (usual?.model
                ? nameOf(usual) + " · " + usual.model
                : pick("未设置", "not set"))}
          </option>
          {missing && (
            <option value={value(chosen.provider, chosen.model)} disabled>
              {(provider
                ? pick("模型已移除", "Model removed")
                : pick("服务已移除", "Service removed")) +
                " · " +
                chosen.model}
            </option>
          )}
          {ai.providers.flatMap((p) =>
            modelsOf(p).map((m) => (
              <option key={value(p.id, m)} value={value(p.id, m)}>
                {nameOf(p) + " · " + m}
              </option>
            )),
          )}
        </select>
        {missing && (
          <small id={id + "-missing"} className="ai-brief-note danger">
            {lost}
          </small>
        )}
      </label>
      {chosen && provider && !missing && (
        <label className="ai-row">
          {effortLabel}
          <select
            className="field"
            aria-label={effortLabel}
            value={efforts.includes(effort) ? effort : ""}
            onChange={(e) => choose({ ...chosen, effort: e.target.value })}
          >
            {efforts.map((x) => (
              <option key={x} value={x}>
                {(x === "none" && off) || x || t("默认强度")}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}
const features = () =>
  [
    ["chat", pick("提问", "Ask")],
    ["today", pick("每日简报", "Daily brief")],
    ["minutes", pick("会议纪要", "Meeting minutes")],
    ["translation", pick("实时翻译", "Live translation")],
  ] as const;
/** Where AI runs from. Each side keeps its own services when it is not in use. */
function Source({
  ai,
  linked,
  change,
}: {
  ai: Preferences;
  linked: boolean;
  change: (fn: (a: Preferences) => void) => void;
}) {
  const source = ai.source ?? "local";
  const name = pick("AI 来源", "AI source");
  return (
    <div className="ai-row">
      {name}
      <span className="ai-seg" role="radiogroup" aria-label={name}>
        {(
          [
            ["local", pick("本机", "This device")],
            ["server", pick("服务器", "Server")],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            role="radio"
            aria-checked={source === id}
            disabled={id === "server" && source !== id && !linked}
            onClick={() => change((a) => void (a.source = id))}
          >
            {label}
          </button>
        ))}
      </span>
      {!linked && (
        <small className="ai-brief-note">
          {pick(
            "服务器需先配对，并有编辑权限",
            "The server needs a paired device that can edit",
          )}
        </small>
      )}
    </div>
  );
}
/** What the server uses for each job. Only its admins can change it. */
function ServerRoutes({
  config,
  failed,
  retry,
}: {
  config?: ServerAI;
  failed: boolean;
  /** Absent while there is no server to ask. */
  retry?: () => void;
}) {
  if (!config)
    return failed ? (
      <div className="ai-row">
        <small role="status" className="danger">
          {pick("无法读取服务器 AI", "Couldn’t load server AI")}
        </small>
        {retry && (
          <button className="subtle ai-retry" onClick={retry}>
            {t("重试")}
          </button>
        )}
      </div>
    ) : (
      <div className="ai-row" aria-busy="true" />
    );
  return (
    <dl className="ai-routes">
      {features().map(([id, name]) => {
        const route = config.routes[id];
        const p = config.providers.find((x) => x.id === route?.provider);
        return (
          <div className="ai-row" key={id}>
            <dt>{name}</dt>
            <dd data-off={!p || p.keySet === false || undefined}>
              {!p || !route
                ? pick("未设置", "Not set")
                : p.keySet === false
                  ? t("未设置密钥")
                  : [p.name, route.model, route.effort]
                      .filter(Boolean)
                      .join(" · ")}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
function Writes({
  ai,
  change,
}: {
  ai: Preferences;
  change: (fn: (a: Preferences) => void) => void;
}) {
  const mode = ai.writeMode ?? "confirm";
  const name = pick("AI 更改记录", "AI changes");
  const modes = [
    ["confirm", pick("每次确认", "Always ask"), ""],
    [
      "create",
      pick("自动新建", "Auto-create"),
      pick("修改和删除仍需确认", "Edits and deletions still ask"),
    ],
    [
      "direct",
      pick("全部自动", "Automatic"),
      pick(
        "包括修改和删除，不再确认",
        "Edits and deletions too, without asking",
      ),
    ],
  ] as const;
  const note = modes.find(([id]) => id === mode)?.[2];
  return (
    <div className="ai-row">
      {name}
      <span className="ai-seg" role="radiogroup" aria-label={name}>
        {modes.map(([id, label]) => (
          <button
            key={id}
            role="radio"
            aria-checked={mode === id}
            onClick={() => change((a) => void (a.writeMode = id))}
          >
            {label}
          </button>
        ))}
      </span>
      {note && (
        <small
          role="status"
          className={"ai-brief-note" + (mode === "direct" ? " danger" : "")}
        >
          {note}
        </small>
      )}
    </div>
  );
}
function Brief({
  ai,
  fixed,
  change,
}: {
  ai: Preferences;
  /** The server chose the model. */
  fixed: boolean;
  change: (fn: (a: Preferences) => void) => void;
}) {
  const often = ai.briefFrequency ?? "once";
  return (
    <section className="ai-brief" aria-labelledby="ai-brief-title">
      <h3 id="ai-brief-title">{pick("每日简报", "Daily brief")}</h3>
      <div className="ai-row">
        {pick("更新频率", "Refresh")}
        <span
          className="ai-seg"
          role="radiogroup"
          aria-label={pick("更新频率", "Refresh")}
        >
          {(
            [
              ["once", pick("每天一次", "Once a day")],
              ["three", pick("最多三次", "Up to 3 times")],
              ["manual", pick("手动", "Manual")],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              role="radio"
              aria-checked={often === mode}
              onClick={() => change((a) => void (a.briefFrequency = mode))}
            >
              {label}
            </button>
          ))}
        </span>
        {often === "three" && (
          <small className="ai-brief-note">
            {pick(
              "早、午、晚有重要变化时",
              "On meaningful changes, morning to evening",
            )}
          </small>
        )}
      </div>
      {!fixed && (
        <ModelRows
          ai={ai}
          id="ai-brief"
          chosen={ai.briefModel}
          label={pick("简报模型", "Brief model")}
          effortLabel={pick("简报思考强度", "Brief effort")}
          lost={pick("请重新选择简报模型", "Choose another brief model")}
          choose={(next) =>
            change((a) => {
              if (next) a.briefModel = next;
              else delete a.briefModel;
            })
          }
        />
      )}
    </section>
  );
}
function MeetingModels(p: Props) {
  const ai = p.data.settings.ai;
  const saved = meetingSettings(p.data);
  const jobs = [
    [
      "minutesModel",
      pick("纪要模型", "Minutes model"),
      pick("纪要深度思考", "Minutes thinking"),
    ],
    [
      "translationModel",
      pick("翻译模型", "Translation model"),
      pick("翻译深度思考", "Translation thinking"),
    ],
  ] as const;
  return (
    <section className="ai-brief" aria-labelledby="ai-meetings-title">
      <h3 id="ai-meetings-title">{pick("会议", "Meetings")}</h3>
      {jobs.map(([key, label, effortLabel]) => (
        <ModelRows
          key={key}
          ai={ai}
          id={"ai-" + key}
          chosen={saved[key]}
          label={label}
          effortLabel={effortLabel}
          lost={pick("请重新选择模型", "Choose another model")}
          off={pick("关闭", "Off")}
          quick={key === "translationModel"}
          choose={(next) => setMeeting(p.update, { [key]: next })}
        />
      ))}
    </section>
  );
}
function Access({
  ai,
  open,
  change,
}: {
  ai: Preferences;
  /** What the server lets Ask use. It can only take away from this device. */
  open?: string[];
  change: (fn: (a: Preferences) => void) => void;
}) {
  const columns = [
    ["chat", pick("提问", "Ask")],
    ["brief", pick("每日简报", "Daily brief")],
  ] as const;
  const shut = (module: string) => !!open && !open.includes(module);
  return (
    <table className="ai-access">
      <caption>
        {pick("可发送给 AI 服务", "Shared with AI services")}
        {[...modules().map(([m]) => m as string), "meetings"].some(shut) && (
          <small>
            {pick("灰色项由服务器关闭", "Dimmed items are off on the server")}
          </small>
        )}
      </caption>
      <thead>
        <tr>
          <td />
          {columns.map(([mode, name]) => (
            <th key={mode} scope="col">
              {name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {modules().map(([module, name]) => (
          <tr key={module}>
            <th scope="row">{name}</th>
            {columns.map(([mode, label]) => (
              <td key={mode}>
                <label>
                  <input
                    type="checkbox"
                    aria-label={name + " · " + label}
                    disabled={mode === "chat" && shut(module)}
                    checked={
                      allowed(ai, module, mode) &&
                      !(mode === "chat" && shut(module))
                    }
                    onChange={(e) => {
                      const on = e.target.checked;
                      change((a) => {
                        (a.access ??= {})[module] = {
                          chat: allowed(a, module, "chat"),
                          brief: allowed(a, module, "brief"),
                          [mode]: on,
                        };
                      });
                    }}
                  />
                </label>
              </td>
            ))}
          </tr>
        ))}
        <tr>
          <th scope="row">{pick("会议记录", "Meetings")}</th>
          <td>
            <label>
              <input
                type="checkbox"
                aria-label={
                  pick("会议记录", "Meetings") + " · " + columns[0][1]
                }
                disabled={shut("meetings")}
                checked={!!ai.meetingAccess && !shut("meetings")}
                onChange={(e) => {
                  const on = e.target.checked;
                  change((a) => void (a.meetingAccess = on));
                }}
              />
            </label>
          </td>
          <td />
        </tr>
      </tbody>
    </table>
  );
}
export default function AISettings(
  p: Props & { close: () => void; linked: boolean; server: ServerState },
) {
  const ai = p.data.settings.ai;
  const remote = ai.source === "server";
  const { config, failed, reload } = p.server;
  useEffect(() => {
    // Opening shows what the server uses now, not when Nook started.
    if (remote && p.linked && config) reload();
  }, []);
  const [keys, setKeys] = useState<Record<string, boolean>>({});
  const [open, expand] = useState<string | undefined>(
    ai.providers.length === 1 ? ai.providers[0].id : undefined,
  );
  const [msg, set] = useState("");
  const change = (fn: (a: typeof ai) => void) =>
    p.update((d) => {
      d.settings.ai = produce(d.settings.ai, fn);
    });
  useEffect(() => {
    const ids = ai.providers.map((x) => x.id);
    void hasKeys(ids)
      .then((list) =>
        setKeys(Object.fromEntries(ids.map((id, i) => [id, list[i]]))),
      )
      .catch(() => set(t("系统钥匙串不可用")));
  }, []);
  return (
    <Modal title={t("AI 服务")} close={p.close} wide>
      <Source ai={ai} linked={p.linked} change={change} />
      {remote ? (
        <ServerRoutes
          config={config}
          failed={failed || !p.linked}
          retry={p.linked ? reload : undefined}
        />
      ) : (
        <div className="ai-services">
          {ai.providers.length > 1 && (
            <label className="ai-row">
              {pick("默认服务", "Default service")}
              <select
                className="field"
                value={ai.defaultProvider ?? ""}
                onChange={(e) =>
                  change((a) => {
                    a.defaultProvider = e.target.value || undefined;
                  })
                }
              >
                <option value="">{pick("选择服务", "Select service")}</option>
                {ai.providers.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name || x.base}
                  </option>
                ))}
              </select>
            </label>
          )}
          {ai.providers.map((x, i) => (
            <Service
              key={x.id}
              p={x}
              saved={!!keys[x.id]}
              expanded={open === x.id}
              toggle={() => expand(open === x.id ? undefined : x.id)}
              edit={(fn) => change((a) => fn(a.providers[i]))}
              keyed={(on) => setKeys({ ...keys, [x.id]: on })}
              drop={() => {
                void saveKey(x, "").catch(() => {});
                change((a) => {
                  a.providers.splice(i, 1);
                  if (a.defaultProvider === x.id) delete a.defaultProvider;
                });
              }}
            />
          ))}
          <div className="ai-add" role="group" aria-label={t("添加服务")}>
            <Plus size={16} aria-hidden />
            {[...kinds, "custom" as const].map((k: Kind) => (
              <button
                key={k}
                className="subtle"
                onClick={() => {
                  const next = fresh(k);
                  change((a) => void a.providers.push(next));
                  expand(next.id);
                }}
              >
                {k === "custom" ? t("自定义") : presets[k].name}
              </button>
            ))}
          </div>
        </div>
      )}
      {p.serverToday ? (
        <section
          className="ai-brief"
          aria-label={pick("每日简报", "Daily brief")}
        >
          <div className="ai-row">
            {pick("每日简报", "Daily brief")}
            <small>{pick("由服务器生成", "Written by the server")}</small>
          </div>
        </section>
      ) : (
        (remote || !!(ai.providers.length || ai.briefModel)) && (
          <Brief ai={ai} fixed={remote} change={change} />
        )
      )}
      {!remote &&
        !!(
          ai.providers.length ||
          meetingSettings(p.data).minutesModel ||
          meetingSettings(p.data).translationModel
        ) && <MeetingModels {...p} />}
      <Writes ai={ai} change={change} />
      <Access
        ai={ai}
        open={remote ? config?.modules : undefined}
        change={change}
      />
      <KeyField
        label={t("打开 AI 页")}
        value={ai.tabKey}
        taken={["CommandOrControl+K", ai.askKey]}
        warn={set}
        change={(v) => change((a) => void (a.tabKey = v))}
      />
      {msg && <small role="status">{msg}</small>}
    </Modal>
  );
}
