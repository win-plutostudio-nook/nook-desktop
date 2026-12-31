// Keep the bucket private. Never serve arbitrary R2 keys or allow writes.
const artifact =
  /^v(\d+\.\d+\.\d+)\/Nook(?:_\1_(?:(?:aarch64|x64)\.(?:dmg|app\.tar\.gz)|x64-setup\.exe|amd64\.deb)|-\1-1\.x86_64\.rpm)(?:\.sig)?$/;
export default {
  async fetch(request, { RELEASES }) {
    const { method } = request;
    if (method !== "GET" && method !== "HEAD")
      return new Response(null, {
        status: 405,
        headers: { Allow: "GET, HEAD" },
      });
    const key = new URL(request.url).pathname.slice(1);
    const manifest = key === "latest.json" || key === "latest.json.sig";
    if (!manifest && !artifact.test(key))
      return new Response(null, { status: 404 });
    const head = method === "HEAD";
    const object = head ? await RELEASES.head(key) : await RELEASES.get(key);
    if (!object) return new Response(null, { status: 404 });
    const headers = new Headers({
      "Content-Type":
        key === "latest.json" ? "application/json" : "application/octet-stream",
      "Content-Length": String(object.size),
      "Cache-Control": manifest
        ? "no-store"
        : "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex",
      ETag: object.httpEtag,
    });
    if (!manifest)
      headers.set(
        "Content-Disposition",
        'attachment; filename="' + key.split("/")[1] + '"',
      );
    return new Response(head ? null : object.body, { headers });
  },
};
