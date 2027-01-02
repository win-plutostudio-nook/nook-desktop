import { Channel, invoke } from "@tauri-apps/api/core";
import { cachedRoute, relayFor } from "../serverAI";
import { native } from "../storage";
import type { Provider } from "../model";
import { modelIds } from "./providers";
import { forgetUploads, multipart } from "./uploads";
// Desktop: Rust holds the key in the system keychain and makes the request.
// Browser (development and tests only): fetch with a key kept in localStorage.
const stash = "nook-ai-key:";
const controllers = new Map<string, AbortController>();
const kind = (p: Provider) => (p.api === "anthropic" ? "anthropic" : "openai");
export async function request(
  p: Provider,
  path: string,
  body: unknown,
  onChunk: (text: string) => void,
  id: string = crypto.randomUUID(),
) {
  const relay = relayFor(p, path);
  if (relay && !native) throw Error("Desktop only");
  if (native) {
    let end = () => {};
    const ended = new Promise<void>((res) => (end = res));
    const chunks = new Channel<string>();
    chunks.onmessage = (text) => (text ? onChunk(text) : end());
    await invoke("ai_request", {
      call: {
        id,
        relay,
        provider: p.id,
        kind: kind(p),
        path,
        body: body ?? null,
      },
      chunks,
    });
    await ended;
    return;
  }
  const key = localStorage.getItem(stash + p.id);
  if (!key) throw "未设置密钥";
  const ctl = new AbortController();
  controllers.set(id, ctl);
  try {
    const url =
      p.base.replace(/\/+$/, "") +
      path +
      (path === "/v1/models" ? "?limit=1000" : "");
    const headers: Record<string, string> =
      kind(p) === "anthropic"
        ? {
            "x-api-key": key,
            "anthropic-version": "2026-10-21",
            "anthropic-dangerous-direct-browser-access": "true",
          }
        : { authorization: "Bearer " + key };
    const upload = path === "/files";
    if (body && !upload) headers["content-type"] = "application/json";
    const res = await fetch(url, {
      method: body ? "POST" : "GET",
      headers,
      body: upload ? multipart(body) : body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: ctl.signal,
    }).catch(() => {
      throw ctl.signal.aborted ? "已停止" : "无法连接服务";
    });
    if (!res.ok)
      throw "HTTP " + res.status + " " + (await res.text()).slice(0, 600);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read().catch(() => {
        throw ctl.signal.aborted ? "已停止" : "连接中断";
      });
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      if (text) onChunk(text);
    }
  } finally {
    controllers.delete(id);
  }
}
export function cancel(id: string) {
  if (native) return invoke("ai_cancel", { id }).catch(() => {});
  controllers.get(id)?.abort();
}
/** Saves the base URL with the key. `null` keeps the saved key; "" deletes it. Returns whether a key is stored. */
export async function saveKey(p: Provider, key: string | null) {
  if (p.id.startsWith("server:") || p.serverRevision !== undefined)
    throw Error("Server provider");
  if (key !== null) forgetUploads(p.id);
  if (native)
    return invoke<boolean>("ai_secret", { provider: p.id, base: p.base, key });
  if (key === "") localStorage.removeItem(stash + p.id);
  else if (key) localStorage.setItem(stash + p.id, key.trim());
  return !!localStorage.getItem(stash + p.id);
}
export async function hasKeys(ids: string[]): Promise<boolean[]> {
  const local = ids.filter((id) => !id.startsWith("server:"));
  const found = !local.length
    ? []
    : native
      ? await invoke<boolean[]>("ai_keys", { providers: local })
      : local.map((id) => !!localStorage.getItem(stash + id));
  let i = 0;
  return ids.map((id) =>
    id.startsWith("server:") ? !!cachedRoute(id) : found[i++],
  );
}
export async function listModels(p: Provider, path: string) {
  let text = "";
  await request(p, path, null, (t) => (text += t));
  return modelIds(JSON.parse(text)).sort();
}
