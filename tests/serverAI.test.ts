import { test } from "node:test";
import assert from "node:assert/strict";
import { backupVersion, initial, type AISettings } from "../src/model";
import { fresh } from "../src/ai/presets";
import type { ServerAI } from "../src/serverAI";

test("desktop server routes stay tied to the device and never replace local settings", async () => {
  const origin = "https://nook.example";
  const device = { id: "one", workspace: "test", role: "write" };
  const local = fresh("deepseek");
  const route = { provider: "configured", model: "demo", effort: "" };
  const config: ServerAI = {
    revision: "first",
    providers: [{ ...local, id: route.provider, keySet: true, api: "chat" }],
    modules: ["work", "life", "meetings"],
    routes: { chat: route, minutes: route, today: route },
  };
  let status = 200;
  const calls: string[] = [];
  const id = crypto.randomUUID();
  const body = { model: route.model, stream: true };
  let release!: () => void;
  const slow = new Promise<void>((resolve) => {
    release = resolve;
  });
  let delay = false;
  let streaming = false;
  let abort: (() => void) | undefined;
  Object.assign(globalThis, {
    document: { documentElement: { dataset: {} } },
    isTauri: true,
    localStorage: { setItem() {}, removeItem() {} },
    window: {
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        async invoke(cmd: string, args: any) {
          calls.push(cmd);
          if (cmd === "cloud_request") {
            const reply = (data: unknown) => ({ origin, status, data });
            switch (args.path) {
              case "/session":
                return reply(device);
              case "/logout":
                return reply({});
              case "/ai": {
                if (args.device !== device.id)
                  throw Error("Nook workspace changed");
                assert.equal(args.host, origin);
                const result = reply(structuredClone(config));
                if (delay) await slow;
                return result;
              }
            }
          }
          if (cmd === "ai_request") {
            assert.deepEqual(args.call, {
              id,
              provider: "server:chat",
              path: "/chat/completions",
              kind: "openai",
              body,
              relay: { host: origin, device: "one", revision: "first" },
            });
            args.chunks.onmessage("data: 间");
            if (streaming)
              return new Promise<void>((_, reject) => {
                abort = () => reject(Error("cancelled"));
              });
            queueMicrotask(() => {
              args.chunks.onmessage("白\n\n");
              args.chunks.onmessage("");
            });
            return;
          }
          if (cmd === "ai_cancel") {
            assert.equal(args.id, id);
            assert.ok(abort);
            return abort();
          }
          assert.fail(cmd);
        },
      },
    },
  });
  const { effectiveAI, refreshAI, serverFeature, loadServerAI } =
    await import("../src/serverAI");
  const { request, cancel, saveKey, hasKeys } =
    await import("../src/ai/transport");
  const { meetingProvider } = await import("../src/meetingAI");
  const { briefProvider } = await import("../src/ai/brief");
  const { persist } = await import("../src/storage");
  const { parseBackup } = await import("../src/validate");
  const { disconnect } = await import("../src/cloud");
  const d = initial();
  const raw: AISettings = {
    ...d.settings.ai,
    on: true,
    source: "server",
    writeMode: "create",
    meetingAccess: true,
    providers: [local],
    defaultProvider: local.id,
    access: { life: { chat: false, brief: true } },
  };
  d.settings.ai = raw;
  const original = structuredClone(raw);
  const own = { ...raw, source: "local" as const };
  assert.equal(await refreshAI(own), own);
  assert.deepEqual(effectiveAI(raw).providers, []);
  assert.deepEqual(calls, []);
  const view = await refreshAI(raw);
  assert.equal(view.access?.work?.chat, true);
  assert.equal(view.access?.life?.chat, false);
  assert.equal(view.access?.notes?.chat, false);
  assert.equal(view.meetingAccess, true);
  assert.equal(view.providers.length, 1);
  const [p] = view.providers;
  assert.equal(p.id, "server:chat");
  assert.equal(p.serverRevision, "first");
  assert.equal(serverFeature(raw, "minutes")?.id, "server:minutes");
  assert.equal(serverFeature(raw, "today")?.id, "server:today");
  assert.equal(serverFeature(raw, "translation"), undefined);
  assert.equal(meetingProvider(d.settings, "minutes").id, "server:minutes");
  assert.throws(() => meetingProvider(d.settings, "translation"));
  assert.equal(briefProvider(raw)?.id, "server:today");
  assert.deepEqual(await hasKeys([p.id, "server:translation"]), [true, false]);
  await assert.rejects(saveKey(p, ""));
  await assert.rejects(request(p, "/files", {}, () => {}));
  await assert.rejects(
    persist({ ...d, settings: { ...d.settings, ai: view } }),
  );
  const backup = parseBackup(
    JSON.stringify({ version: backupVersion, data: d, files: {} }),
  );
  assert.deepEqual(backup.data.settings.ai, original);
  assert.deepEqual(calls, ["cloud_request", "cloud_request"]);
  let stream = "";
  const send = () =>
    request(p, "/chat/completions", body, (t) => (stream += t), id);
  await send();
  assert.equal(stream, "data: 间白\n\n");
  streaming = true;
  const interrupted = assert.rejects(send(), /cancelled/);
  await cancel(id);
  await interrupted;
  streaming = false;
  assert.equal(calls.at(-1), "ai_cancel");
  delay = true;
  const old = loadServerAI();
  delay = false;
  config.revision = "second";
  config.modules = [];
  assert.equal((await refreshAI(raw)).meetingAccess, false);
  release();
  await assert.rejects(old);
  await assert.rejects(send());
  assert.equal(effectiveAI(raw).providers[0].serverRevision, "second");
  status = 403;
  await assert.rejects(refreshAI(raw), /403/);
  assert.deepEqual(effectiveAI(raw).providers, []);
  status = 200;
  await loadServerAI();
  await disconnect();
  assert.equal(serverFeature(raw, "minutes"), undefined);
  device.id = "two";
  config.revision = "first";
  await loadServerAI();
  await assert.rejects(send());
  device.id = "three";
  await assert.rejects(loadServerAI(), /workspace changed/);
  assert.equal(serverFeature(raw, "chat"), undefined);
  await loadServerAI();
  assert.equal(serverFeature(raw, "chat")?.id, "server:chat");
  assert.equal(calls.filter((c) => c === "ai_request").length, 2);
  assert.deepEqual(raw, original);
});
