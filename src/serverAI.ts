import {
  serverProvider,
  type Feature,
  type ServerAI,
} from "nook-ai-core/server";
import { allowed } from "./access";
import { api, cloudLink } from "./cloud";
import { pick } from "./i18n";
import type { AISettings, Module, Provider } from "./model";
import { runtimeAI } from "./storage";

export type { ServerAI };
let cache:
  | { link: NonNullable<ReturnType<typeof cloudLink>>; config: ServerAI }
  | undefined;
const pairing = Symbol("pairing");
let generation = 0;
let settled = 0;

function unavailable() {
  return Error(pick("请刷新服务器 AI 设置", "Refresh server AI settings"));
}
function cached() {
  return cache?.link === cloudLink() ? cache?.config : undefined;
}

export async function loadServerAI(): Promise<ServerAI> {
  const current = ++generation;
  try {
    const config = await api<ServerAI>("/ai");
    const link = cloudLink();
    if (
      !link ||
      !config?.revision ||
      !Array.isArray(config.modules) ||
      !Array.isArray(config.providers) ||
      !config.routes
    )
      throw unavailable();
    // Concurrent windows or consumers can refresh while a run is in progress.
    // A late completion must never restore an older configuration.
    if (current > settled) {
      settled = current;
      cache = { link, config: structuredClone(config) };
    } else if (cached()?.revision !== config.revision) throw unavailable();
    return config;
  } catch (e) {
    if (current > settled) {
      settled = current;
      cache = undefined;
    }
    throw e;
  }
}

export function serverFeature(
  ai: AISettings,
  feature: Feature,
): Provider | undefined {
  const config = cached();
  if (ai.source !== "server" || !config) return;
  const provider = serverProvider(config, feature);
  // A pending request must not follow a later pairing with the same revision.
  if (provider) return Object.assign(provider, { [pairing]: cloudLink() });
}

export function serverRevision(p: Provider) {
  return p.serverRevision;
}

// Only the chat route is selectable. Brief and meeting code resolve their
// own routes, even if chat is disabled or the local model list is nonempty.
export function effectiveAI(ai: AISettings): AISettings {
  if (ai.source !== "server") return ai;
  const chat = serverFeature(ai, "chat");
  const grants = new Set(cached()?.modules);
  const access: AISettings["access"] = {};
  const modules: Module[] = [
    "work",
    "life",
    "daily",
    "notes",
    "boards",
    "calendar",
    "repayments",
  ];
  for (const m of modules)
    access[m] = {
      chat: grants.has(m) && allowed(ai, m, "chat"),
      brief: allowed(ai, m, "brief"),
    };
  const view = {
    ...ai,
    [runtimeAI]: true,
    providers: chat ? [chat] : [],
    defaultProvider: chat?.id,
    briefModel: undefined,
    meetingAccess: !!ai.meetingAccess && grants.has("meetings"),
    access,
  };
  return view;
}

export async function refreshAI(ai: AISettings): Promise<AISettings> {
  if (ai.source === "server") await loadServerAI();
  return effectiveAI(ai);
}

export function cachedRoute(id: string) {
  const config = cached();
  const feature = (["chat", "today", "translation", "minutes"] as const).find(
    (f) => id === "server:" + f,
  );
  if (config && feature) return serverProvider(config, feature);
}

export function relayFor(p: Provider, path: string) {
  if (!p.id.startsWith("server:") && p.serverRevision === undefined) return;
  const link = cloudLink();
  const route = cachedRoute(p.id);
  if (
    !link ||
    !route ||
    !(pairing in p) ||
    p[pairing] !== link ||
    route.serverRevision !== p.serverRevision ||
    route.model !== p.model ||
    route.api !== p.api ||
    path !==
      {
        responses: "/responses",
        chat: "/chat/completions",
        anthropic: "/v1/messages",
      }[route.api]
  )
    throw unavailable();
  return { ...link, revision: p.serverRevision };
}
