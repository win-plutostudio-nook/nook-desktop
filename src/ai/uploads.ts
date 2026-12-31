import type { Provider } from "../model";
import type { Purpose } from "./attachments";
import { fileBytes, type Piece } from "./providers";
import { t } from "../i18n";

interface Upload {
  purpose: Purpose;
  name: string;
  data: string;
}
type Post = (body: Upload, chunk: (text: string) => void) => Promise<void>;
// Mirrors the desktop form in src-tauri/src/ai.rs. The purpose must precede the bytes.
export function multipart(value: unknown) {
  const { purpose, data, name } = value as Upload;
  const form = new FormData();
  form.append("purpose", purpose);
  form.append("expires_after[anchor]", "created_at");
  form.append("expires_after[seconds]", "86400");
  form.append("file", new Blob([fileBytes(data)]), name);
  return form;
}

interface Cached {
  key: string;
  id: string;
  until: number;
}
const prefix = "nook-ai-uploads:";
const validId = (id: unknown): id is string =>
  typeof id === "string" && /^file-[a-zA-Z0-9_-]+$/.test(id);
function cached(provider: string): Cached[] {
  try {
    const entries: Cached[] = JSON.parse(
      localStorage.getItem(prefix + provider) || "[]",
    );
    return entries.filter((e) => e.until > Date.now() + 30000 && validId(e.id));
  } catch {
    return [];
  }
}
function store(provider: string, items: Cached[]) {
  try {
    if (items.length)
      localStorage.setItem(
        prefix + provider,
        JSON.stringify(items.slice(-200)),
      );
    else localStorage.removeItem(prefix + provider);
  } catch {
    /* A full cache cannot invalidate a successful upload. */
  }
}
export const forgetUploads = (provider: string) => store(provider, []);

// Same content can be attached twice, or replayed by Quick Ask and the main window.
// Only the digest, opaque file id and expiry are cached on this device.
export async function uploadDocument(
  p: Provider,
  purpose: Purpose,
  name: string,
  data: string,
  signal: AbortSignal,
  post: Post,
) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(p.base + "\n" + purpose + "\n" + data),
  );
  const key = btoa(String.fromCharCode(...new Uint8Array(digest)));
  const get = async () => {
    if (signal.aborted) throw "已停止";
    const hit = cached(p.id).find((e) => e.key === key);
    if (hit) return hit.id;
    let buffer = "";
    const deadline = Date.now() + 86400000;
    await post({ name, data, purpose }, (s) => (buffer += s));
    let result;
    try {
      result = JSON.parse(buffer);
    } catch {
      throw t("文档上传失败");
    }
    if (!validId(result?.id)) throw t("文档上传失败");
    const until = Math.min(
      deadline,
      Number(result.expires_at) * 1000 || deadline,
    );
    store(p.id, [...cached(p.id), { key, id: result.id, until }]);
    return result.id;
  };
  return navigator.locks
    ? navigator.locks.request(prefix + p.id + ":" + key, { signal }, get)
    : get();
}

// A document removed outside Nook should be retriable without silently paying twice.
export function invalidateMissing(
  provider: string,
  files: Record<string, Piece>,
  error: string,
) {
  if (
    !/^HTTP (400|404|410)\b/i.test(error) ||
    !/file.*(?:expired|not.found|not.exist|deleted)|(?:expired|missing|unknown) file/i.test(
      error,
    )
  )
    return false;
  const ids = Object.values(files).flatMap((f) =>
    f.kind === "uploaded" ? [f.id] : [],
  );
  if (!ids.length) return false;
  const named: string[] = error.match(/file-[a-zA-Z0-9_-]+/g) ?? [];
  store(
    provider,
    cached(provider).filter(
      (e) => !ids.includes(e.id) || (named.length > 0 && !named.includes(e.id)),
    ),
  );
  return true;
}
