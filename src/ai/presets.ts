import type { Interface, Kind, Provider, Region } from "../model";
// Per-service settings, from each provider's API documentation (December 2026).
export interface Preset {
  name: string;
  api: Interface;
  base: Record<Region, string>;
  efforts: string[];
  models: string[];
  // Has a model list endpoint.
  list: boolean;
  search: boolean;
  maxTokens?: number;
}
const chatEfforts = [
  "",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];
const one = (url: string) => ({ global: url, china: url });
export const presets: Record<Exclude<Kind, "custom">, Preset> = {
  openai: {
    name: "OpenAI",
    api: "responses",
    base: one("https://api.openai.com/v1"),
    efforts: chatEfforts,
    models: ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"],
    list: true,
    search: true,
  },
  anthropic: {
    name: "Anthropic",
    api: "anthropic",
    base: one("https://api.anthropic.com"),
    efforts: ["", "low", "medium", "high", "xhigh", "max"],
    models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
    list: true,
    search: true,
    maxTokens: 32000,
  },
  deepseek: {
    name: "DeepSeek",
    api: "chat",
    base: one("https://api.deepseek.com"),
    efforts: ["", "none", "low", "high", "max"],
    models: ["deepseek-flash", "deepseek-v4-pro"],
    list: true,
    search: false,
  },
  kimi: {
    name: "Kimi",
    api: "chat",
    base: {
      global: "https://api.moonshot.ai/v1",
      china: "https://api.moonshot.cn/v1",
    },
    efforts: ["", "low", "high", "max"],
    models: ["kimi-k3.1-pro", "kimi-k3.1-pro-highspeed", "kimi-k3"],
    list: true,
    search: false,
  },
  glm: {
    name: "GLM",
    api: "chat",
    base: {
      global: "https://api.z.ai/api/paas/v4",
      china: "https://open.bigmodel.cn/api/paas/v4",
    },
    efforts: ["", "low", "high", "max"],
    models: ["glm-5.4", "glm-5.3", "glm-5.3-flash", "glm-5.2"],
    list: false,
    search: false,
  },
};
export const kinds = Object.keys(presets) as Exclude<Kind, "custom">[];
const host = (base: string) => {
  try {
    return new URL(base).hostname;
  } catch {
    return "";
  }
};
/** The service a provider belongs to; services saved before 1.2.1 are matched by address. */
export function kindOf(p: Provider): Kind {
  if (p.kind) return p.kind;
  for (const k of kinds) {
    const x = presets[k];
    if (
      x.api === p.api &&
      Object.values(x.base).some((b) => host(b) === host(p.base))
    )
      return k;
  }
  return "custom";
}
export const presetOf = (p: Provider) => {
  const k = kindOf(p);
  return k === "custom" ? undefined : presets[k];
};
export const effortsOf = (p: Provider) =>
  presetOf(p)?.efforts ??
  (p.api === "anthropic" ? presets.anthropic.efforts : chatEfforts);
export const canSearch = (p: Provider) =>
  presetOf(p)?.search ?? p.api !== "chat";
export const canList = (p: Provider) => presetOf(p)?.list ?? true;
export function fresh(kind: Kind): Provider {
  const x = kind === "custom" ? undefined : presets[kind];
  return {
    id: crypto.randomUUID(),
    kind,
    ...(x && x.base.global !== x.base.china && { region: "global" as const }),
    name: x?.name ?? "",
    api: x?.api ?? "chat",
    base: x?.base.global ?? "",
    models: x?.models ?? [],
    model: x?.models[0] ?? "",
    effort: "",
    maxTokens: x?.maxTokens ?? 0,
    system: "",
    search: false,
  };
}
