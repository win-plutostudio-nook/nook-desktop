import { useState, type ReactNode } from "react";
import { produce } from "immer";
import { ChevronDown, KeyRound, Plus, Trash2 } from "lucide-react";
import type { Feature, ServerAI } from "nook-ai-core/server";
import {
  canSearch,
  effortsOf,
  fresh,
  kinds,
  presetOf,
  presets,
} from "./ai/presets";
import { pick, t } from "./i18n";
import type { Provider, Region } from "./model";
import "./ai/ai.css";

/** A key is only ever typed here. Absent keeps the saved one, empty clears it. */
type Service = ServerAI["providers"][number] & { key?: string };
export type ServerDraft = Omit<ServerAI, "providers"> & {
  providers: Service[];
};

const features = (): [Feature, string][] => [
  ["chat", pick("提问", "Ask")],
  ["today", pick("每日简报", "Daily brief")],
  ["minutes", pick("会议纪要", "Meeting minutes")],
  ["translation", pick("实时翻译", "Live translation")],
];
const modules = (): [string, string][] => [
  ["work", t("工作")],
  ["life", t("生活")],
  ["daily", pick("每日清单", "Daily lists")],
  ["notes", pick("随记", "Notes")],
  ["boards", pick("白板", "Whiteboards")],
  ["calendar", pick("日历", "Calendar")],
  ["repayments", pick("还款", "Repayments")],
  ["meetings", pick("会议记录", "Meetings")],
];
const badModel = (v: string) => !/^[!-~]{1,256}$/.test(v);
const badKey = (v = "") => !/^[!-~]{0,8192}$/.test(v);
const modelsOf = (p: Provider) => [
  ...new Set([p.model, ...p.models].filter(Boolean)),
];
const lost = (d: ServerDraft, feature: Feature) => {
  const route = d.routes[feature];
  const p = d.providers.find((x) => x.id === route?.provider);
  return !!route && !(p && modelsOf(p).includes(route.model));
};
const badService = (p: Service) =>
  !p.name.trim() ||
  p.name.length > 256 ||
  badKey(p.key) ||
  p.models.some(badModel);
/** What the server would refuse is not sent. */
export const badDraft = (d: ServerDraft) =>
  d.providers.some(badService) || features().some(([f]) => lost(d, f));
/** The whole of it, on top of the revision last seen, without key status. */
export const outgoing = (d: ServerDraft, revision: string) => ({
  ...d,
  revision,
  providers: d.providers.map(({ keySet, ...p }) => ({
    ...p,
    name: p.name.trim(),
  })),
});
/** Keys that were sent are not kept or sent again. */
export const withoutKeys = (d: ServerDraft, sent: ServerDraft) =>
  produce(d, (next) => {
    for (const p of next.providers)
      if (p.key === sent.providers.find((x) => x.id === p.id)?.key)
        delete p.key;
  });

function Choose({
  label,
  value,
  bad,
  change,
  children,
}: {
  label: string;
  value: string;
  bad?: boolean;
  change: (v: string) => void;
  children: ReactNode;
}) {
  return (
    <span className="pick">
      <select
        className="field"
        aria-label={label}
        aria-invalid={bad || undefined}
        value={value}
        onChange={(e) => change(e.target.value)}
      >
        {children}
      </select>
      <ChevronDown size={14} aria-hidden />
    </span>
  );
}

function ServiceRow({
  p,
  saved,
  expanded,
  toggle,
  edit,
  drop,
}: {
  p: Service;
  saved?: Service;
  expanded: boolean;
  toggle: () => void;
  edit: (fn: (p: Service) => void) => void;
  drop: () => void;
}) {
  const [models, setModels] = useState(p.models.join("\n"));
  const [doomed, doom] = useState(false);
  const preset = presetOf(p);
  // The server drops a key once its address changes.
  const kept = !!saved?.keySet && saved.base === p.base && saved.api === p.api;
  const keyed = p.key === undefined ? kept : !!p.key;
  const region = p.region ?? "global";
  const regional = !!preset && preset.base.global !== preset.base.china;
  const regions: [Region, string][] = [
    ["global", t("国际")],
    ["china", t("中国")],
  ];
  return (
    <div className="ai-service" data-open={expanded || undefined}>
      <button
        type="button"
        className="ai-service-head"
        aria-expanded={expanded}
        onClick={toggle}
      >
        <span>{p.name || t("未命名服务")}</span>
        <small>
          {[
            preset ? p.name !== preset.name && preset.name : t("自定义"),
            regional && regions.find(([r]) => r === region)![1],
          ]
            .filter(Boolean)
            .join(" · ")}
        </small>
        <KeyRound
          size={15}
          className={keyed ? "ai-keyed" : "ai-unkeyed"}
          aria-label={keyed ? t("已保存密钥") : t("未设置密钥")}
        />
        <ChevronDown size={16} className="ai-chev" aria-hidden />
      </button>
      {expanded && (
        <div className="ai-service-body">
          <label className="split">
            {t("名称")}
            <input
              className="field"
              aria-label={pick("服务名称", "Service name")}
              aria-invalid={!p.name.trim()}
              maxLength={256}
              value={p.name}
              onChange={(e) => edit((x) => void (x.name = e.target.value))}
            />
          </label>
          {regional && (
            <div className="split">
              {t("地区")}
              <div className="tabbed" role="group" aria-label={t("地区")}>
                {regions.map(([r, label]) => (
                  <button
                    key={r}
                    type="button"
                    aria-pressed={region === r}
                    onClick={() =>
                      edit((x) => {
                        x.region = r;
                        x.base = preset.base[r];
                      })
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {!preset && (
            <div className="split admin-provider">
              <span>
                {t("地址")}
                <small>
                  {pick("只能在服务器上修改", "Changed on the server only")}
                </small>
              </span>
              <output>{p.base}</output>
            </div>
          )}
          <div className="split">
            {pick("密钥", "API key")}
            <span className="admin-key">
              <input
                className="field"
                type="password"
                aria-label={pick("服务密钥", "Service API key")}
                aria-invalid={badKey(p.key)}
                autoComplete="new-password"
                spellCheck={false}
                placeholder={
                  p.key === ""
                    ? pick("保存后清除", "Cleared on save")
                    : kept
                      ? pick("已设置，输入以更换", "Set. Type to replace")
                      : pick("未设置", "Not set")
                }
                value={p.key ?? ""}
                onChange={(e) => {
                  const key = e.target.value.trim();
                  edit((x) => {
                    if (key) x.key = key;
                    else delete x.key;
                  });
                }}
              />
              {kept && !p.key && (
                <button
                  type="button"
                  className="subtle"
                  onClick={() =>
                    edit((x) => {
                      if (x.key === "") delete x.key;
                      else x.key = "";
                    })
                  }
                >
                  {p.key === "" ? pick("保留", "Keep") : t("清除")}
                </button>
              )}
            </span>
          </div>
          <label className="split top">
            {t("模型")}
            <textarea
              className="field"
              rows={3}
              spellCheck={false}
              aria-label={pick("服务模型", "Service models")}
              aria-invalid={p.models.some(badModel)}
              placeholder={t("每行一个模型 ID")}
              value={models}
              onChange={(e) => {
                setModels(e.target.value);
                const list = e.target.value
                  .split(/[\n,]/)
                  .map((m) => m.trim())
                  .filter(Boolean);
                edit((x) => {
                  x.models = [...new Set(list)];
                  if (!x.models.includes(x.model)) x.model = x.models[0] ?? "";
                });
              }}
            />
          </label>
          <label className="split">
            <span>
              {pick("输出上限", "Output limit")}
              <small>{pick("单位 token", "In tokens")}</small>
            </span>
            <input
              className="field"
              inputMode="numeric"
              aria-label={pick("服务输出上限", "Service output limit")}
              placeholder={pick("API 默认", "API default")}
              value={p.maxTokens || ""}
              onChange={(e) =>
                edit((x) => {
                  const n = Number(e.target.value.replace(/\D/g, ""));
                  x.maxTokens = Math.min(n, 10_000_000);
                })
              }
            />
          </label>
          <label className="split top">
            {t("系统提示词")}
            <textarea
              className="field"
              rows={2}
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
          <div className="row admin-drop">
            <button
              type="button"
              className={"subtle" + (doomed ? " danger" : "")}
              onBlur={() => doom(false)}
              onClick={() => (doomed ? drop() : doom(true))}
            >
              <Trash2 size={15} aria-hidden />
              {doomed ? t("确认删除") : t("删除服务")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Services, which one does each job, and what Ask may read on any device. */
export function ServerAIFields({
  saved,
  draft,
  change,
}: {
  saved: ServerAI;
  draft: ServerDraft;
  change: (next: ServerDraft) => void;
}) {
  const [open, expand] = useState<string>();
  const edit = (fn: (d: ServerDraft) => void) =>
    change(produce(draft, (d) => void fn(d)));
  return (
    <>
      <fieldset aria-label={pick("服务器 AI 服务", "Server AI services")}>
        <h3>{t("AI 服务")}</h3>
        <div className="ai-services">
          {draft.providers.map((p, i) => (
            <ServiceRow
              key={p.id}
              p={p}
              saved={saved.providers.find((x) => x.id === p.id)}
              expanded={open === p.id}
              toggle={() => expand(open === p.id ? undefined : p.id)}
              edit={(fn) => edit((d) => fn(d.providers[i]))}
              drop={() => edit((d) => void d.providers.splice(i, 1))}
            />
          ))}
          <div className="ai-add" role="group" aria-label={t("添加服务")}>
            <Plus size={16} aria-hidden />
            {kinds.map((kind) => (
              <button
                key={kind}
                type="button"
                className="subtle"
                onClick={() => {
                  const next = fresh(kind);
                  edit((d) => void d.providers.push(next));
                  expand(next.id);
                }}
              >
                {presets[kind].name}
              </button>
            ))}
          </div>
        </div>
      </fieldset>
      <fieldset aria-label={pick("服务器模型", "Server models")}>
        <h3>{pick("模型", "Models")}</h3>
        {features().map(([id, name]) => {
          const route = draft.routes[id];
          const provider = draft.providers.find(
            (p) => p.id === route?.provider,
          );
          const bad = lost(draft, id);
          const value = route ? route.provider + "\n" + route.model : "";
          return (
            <div className="split admin-route" key={id}>
              <span>
                {name}
                {bad && (
                  <small role="status" className="danger">
                    {pick("请重新选择模型", "Choose another model")}
                  </small>
                )}
              </span>
              <Choose
                label={name + " · " + t("模型")}
                value={value}
                bad={bad}
                change={(v) =>
                  edit((d) => {
                    const [provider, model] = v.split("\n");
                    const p = d.providers.find((x) => x.id === provider);
                    if (!p) delete d.routes[id];
                    else
                      d.routes[id] = {
                        provider,
                        model,
                        effort:
                          route?.provider === provider
                            ? route.effort
                            : p.effort,
                      };
                  })
                }
              >
                <option value="">{pick("未设置", "Not set")}</option>
                {bad && (
                  <option value={value} disabled>
                    {pick("已移除", "Removed") + " · " + route!.model}
                  </option>
                )}
                {draft.providers.flatMap((p) =>
                  modelsOf(p).map((m) => (
                    <option key={p.id + m} value={p.id + "\n" + m}>
                      {(p.name || t("未命名服务")) + " · " + m}
                    </option>
                  )),
                )}
              </Choose>
              {route && provider && !bad && (
                <Choose
                  label={name + " · " + t("思考强度")}
                  value={route.effort}
                  change={(effort) =>
                    edit((d) => void (d.routes[id]!.effort = effort))
                  }
                >
                  {effortsOf(provider).map((x) => (
                    <option key={x} value={x}>
                      {x || t("默认强度")}
                    </option>
                  ))}
                </Choose>
              )}
            </div>
          );
        })}
      </fieldset>
      <fieldset>
        <div
          className="admin-modules"
          role="group"
          aria-label={pick("提问可以使用", "Ask can use")}
        >
          <span>
            {pick("提问可以使用", "Ask can use")}
            <small>
              {pick("各设备可进一步收紧", "Each device can narrow this")}
            </small>
          </span>
          <div>
            {modules().map(([m, name]) => (
              <button
                key={m}
                type="button"
                aria-pressed={draft.modules.includes(m)}
                onClick={() =>
                  edit((d) => {
                    const on = d.modules.includes(m);
                    const next = on
                      ? d.modules.filter((x) => x !== m)
                      : [...d.modules, m];
                    // In a fixed order, so on and off again is no change.
                    const order = [
                      ...new Set([
                        ...saved.modules,
                        ...modules().map(([x]) => x),
                      ]),
                    ];
                    d.modules = next.sort(
                      (a, b) => order.indexOf(a) - order.indexOf(b),
                    );
                  })
                }
              >
                {name}
              </button>
            ))}
          </div>
        </div>
      </fieldset>
    </>
  );
}
