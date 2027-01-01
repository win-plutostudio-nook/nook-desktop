import { expect, test } from "@playwright/test";
import { initial } from "../src/model";
import { fresh } from "../src/ai/presets";

test("a restored model needs its key, out-of-order translations bind to the right turn, and stop drains before minutes", async ({
  page,
}) => {
  const d = initial();
  const provider = fresh("deepseek");
  d.settings.ai = { ...d.settings.ai, on: true, providers: [provider] };
  d.settings.meeting = { translate: true, target: "zh", retention: 7 };
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript((settings) => {
    const events = new Map<string, number>(),
      callbacks: Function[] = [];
    const emit = (event: string, payload: object) =>
      callbacks[events.get(event)!]?.({ event, payload });
    const engine = (event: string, fields = {}) =>
      emit("meeting-engine", { event, ...fields });
    const rows = new Map([["nook:settings", JSON.stringify(settings)]]);
    let session = "";
    Object.assign(window, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: (fn: Function) => callbacks.push(fn) - 1,
        async invoke(cmd: string, a: any) {
          if (cmd === "index") return [...rows.keys()];
          if (cmd === "load") return rows.get(a.id) ?? null;
          if (cmd === "store") {
            for (const c of a.changes) rows.set(c.id, c.content);
            if (rows.has("nook:meetings"))
              sessionStorage.saved = rows.get("nook:meetings");
          }
          if (cmd === "ai_keys") return [!!sessionStorage.keyReady];
          if (cmd === "plugin:event|listen") {
            events.set(a.event, a.handler);
            return a.handler;
          }
          if (cmd === "meeting_engine") {
            const m = a.msg;
            if (m.op === "status")
              engine("model", {
                status: "ready",
                version: "test",
                bytes: 1,
                total: 1,
              });
            if (m.op === "devices")
              engine("devices", {
                inputs: ["Test"],
                outputs: [],
                system: false,
              });
            if (m.op === "start") {
              session = m.id;
              sessionStorage.started = "yes";
              engine("started", { session });
              engine("partial", { session, text: "Starting now" });
              setTimeout(() => {
                for (const at of [2000, 1000])
                  engine("line", {
                    session,
                    at,
                    id: crypto.randomUUID(),
                    speaker: "s1",
                    text: "Turn " + at,
                  });
              }, 100);
            }
            if (m.op === "stop") {
              engine("line", {
                session,
                at: 3000,
                id: crypto.randomUUID(),
                speaker: "s1",
                text: "Turn 3000",
              });
              engine("ended", { session, duration: 4000 });
            }
          }
          if (cmd === "ai_request") {
            const body = a.call.body;
            const input = JSON.parse(body.messages.at(-1).content);
            let content = "";
            if (input.current) {
              if (body.thinking?.type !== "disabled")
                throw Error("thinking enabled");
              await new Promise((r) =>
                setTimeout(r, input.current.endsWith("2000") ? 350 : 5),
              );
              content = input.current.replace("Turn", "发言");
            } else {
              content = JSON.stringify({
                title: "会议记录",
                summary: input.lines.map((x: string[]) => x[2]).join("/"),
                actions: [],
              });
            }
            const message = JSON.stringify({
              choices: [{ delta: { content }, finish_reason: "stop" }],
            });
            const stream = "data: " + message + "\n\ndata: [DONE]\n\n";
            for (const chunk of [stream.slice(0, 17), stream.slice(17), ""])
              a.chunks.onmessage(chunk);
          }
        },
      },
    });
  }, d.settings);
  await page.goto("/");
  await page.getByRole("button", { name: "会议", exact: true }).click();
  const start = page.getByRole("button", { name: "开始录音" });
  await start.click();
  await expect(page.getByText("请配置会议纪要模型和密钥")).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.started)).toBeUndefined();
  await page.evaluate(() => {
    sessionStorage.keyReady = "yes";
  });
  await start.click();
  await expect(page.getByText("发言 1000", { exact: true })).toBeVisible();
  await page.getByTitle("结束录音").click();
  await page.getByRole("button", { name: "结束", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => JSON.parse(sessionStorage.saved || "[]")[0]?.summary),
    )
    .toBe("Turn 1000/Turn 2000/Turn 3000");
  await expect
    .poll(() =>
      page.evaluate(() =>
        JSON.parse(sessionStorage.saved)[0].lines.map(
          (l: any) => l.translation,
        ),
      ),
    )
    .toEqual(["发言 1000", "发言 2000", "发言 3000"]);
  expect(errors).toEqual([]);
});
