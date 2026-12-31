import { expect, test, type Page } from "@playwright/test";

// Exercise real MediaStream playback and teardown without a physical camera.
test.use({
  launchOptions: {
    executablePath: process.env.CHROMIUM_PATH,
    args: [
      "--use-fake-device-for-media-stream=device-count=2",
      "--use-fake-ui-for-media-stream",
    ],
  },
});

const mirror = (p: Page) =>
  p.getByRole("button", { name: "镜子", exact: true });
const preview = (p: Page) => p.locator('video[data-ready="true"]');
const track = (p: Page) =>
  preview(p).evaluateHandle(
    (video: HTMLVideoElement) =>
      (video.srcObject as MediaStream).getVideoTracks()[0],
  );

async function macDesktop(page: Page, access: string) {
  await page.addInitScript((access) => {
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
    sessionStorage.access = access;
    sessionStorage.calls = "";
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: () => 1,
        async invoke(cmd: string, args: { pending: boolean }) {
          if (cmd === "index") return [];
          if (cmd === "load") return null;
          if (cmd === "camera_access") {
            sessionStorage.calls += "check ";
            if (sessionStorage.access === "waiting")
              return new Promise((resolve) => {
                document.hasFocus = () => false;
                window.dispatchEvent(new Event("blur"));
                window.addEventListener(
                  "grant",
                  () => {
                    resolve("allowed");
                    if (sessionStorage.away) return;
                    setTimeout(() => {
                      Reflect.deleteProperty(document, "hasFocus");
                      window.dispatchEvent(new Event("focus"));
                    }, 60);
                  },
                  { once: true },
                );
              });
            return sessionStorage.access;
          }
          if (cmd === "camera_settings") sessionStorage.calls += "settings ";
          if (cmd === "mirror_camera" && args.pending)
            sessionStorage.calls += "arm ";
        },
      },
    });
  }, access);
  await page.reload();
  await expect(page.locator(".dashboard")).toBeVisible();
}
test.beforeEach(async ({ page }) => {
  page.on("pageerror", (error) => {
    throw error;
  });
  await page.addInitScript(() => {
    const media = navigator.mediaDevices;
    const capture = media.getUserMedia.bind(media);
    media.getUserMedia = (options) => {
      sessionStorage.request = JSON.stringify(options);
      return capture(options);
    };
  });
  await page.goto("/");
  await expect(page.locator(".dashboard")).toBeVisible();
});

test("opens only on click, mirrors video only, cycles cameras and returns to the board", async ({
  page: p,
}, info) => {
  await p.getByRole("button", { name: "看板", exact: true }).click();
  await expect(p.locator(".nk-list").first()).toBeVisible();
  expect(await p.evaluate(() => sessionStorage.request)).toBeUndefined();
  await mirror(p).click();
  const dialog = p.getByRole("dialog", { name: "镜子" });
  await expect(dialog.getByTitle("关闭")).toBeFocused();
  const first = await track(p);
  await expect(preview(p)).toHaveCSS("transform", "matrix(-1, 0, 0, 1, 0, 0)");
  expect(await p.evaluate(() => JSON.parse(sessionStorage.request))).toEqual({
    video: {
      facingMode: { ideal: "user" },
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30 },
    },
    audio: false,
  });
  expect(
    await preview(p).evaluate(
      (v: HTMLVideoElement) =>
        (v.srcObject as MediaStream).getAudioTracks().length,
    ),
  ).toBe(0);
  const cycle = dialog.getByTitle("切换摄像头");
  await cycle.click();
  const second = await track(p);
  const id = await first.evaluate((t) => t.getSettings().deviceId);
  expect(await first.evaluate((t) => t.readyState)).toBe("ended");
  expect(await second.evaluate((t) => t.getSettings().deviceId)).not.toBe(id);
  await cycle.click();
  const third = await track(p);
  expect(await second.evaluate((t) => t.readyState)).toBe("ended");
  expect(await third.evaluate((t) => t.getSettings().deviceId)).toBe(id);
  await p.screenshot({
    path: info.outputPath("mirror.png"),
    animations: "disabled",
  });
  await p.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(await third.evaluate((t) => t.readyState)).toBe("ended");
  await expect(p.locator(".nk-list").first()).toBeVisible();
  await expect(mirror(p)).toBeFocused();
});

test("flip keeps playback running and remembers the direction of each camera locally", async ({
  page: p,
}, info) => {
  const flip = p.getByTitle("左右翻转");
  const cycle = p.getByTitle("切换摄像头");
  await mirror(p).click();
  const first = await track(p);
  await expect(flip).toHaveAttribute("aria-pressed", "true");
  await flip.click();
  await expect(preview(p)).toHaveCSS("transform", "none");
  expect(
    await first.evaluate(
      (t) =>
        t ===
        (
          document.querySelector("video")!.srcObject as MediaStream
        ).getVideoTracks()[0],
    ),
  ).toBe(true);
  await p.screenshot({
    path: info.outputPath("original.png"),
    animations: "disabled",
  });
  await cycle.click();
  await expect(preview(p)).toHaveCSS("transform", "matrix(-1, 0, 0, 1, 0, 0)");
  await cycle.click();
  await expect(preview(p)).toHaveCSS("transform", "none");
  await p.keyboard.press("Escape");
  await p.reload();
  await mirror(p).click();
  await expect(preview(p)).toHaveCSS("transform", "none");
  await flip.click();
  await expect(preview(p)).toHaveCSS("transform", "matrix(-1, 0, 0, 1, 0, 0)");
  await p.keyboard.press("Escape");
  await mirror(p).click();
  await expect(flip).toHaveAttribute("aria-pressed", "true");
});

test("two attached cameras with the same name keep independent directions", async ({
  page: p,
}) => {
  await p.evaluate(() => {
    for (const prototype of [
      MediaStreamTrack.prototype,
      MediaDeviceInfo.prototype,
    ])
      Object.defineProperty(prototype, "label", { get: () => "USB Camera" });
  });
  await mirror(p).click();
  await p.getByTitle("左右翻转").click();
  await expect(preview(p)).toHaveCSS("transform", "none");
  await p.getByTitle("切换摄像头").click();
  await expect(preview(p)).toHaveCSS("transform", "matrix(-1, 0, 0, 1, 0, 0)");
  await p.getByTitle("切换摄像头").click();
  await expect(preview(p)).toHaveCSS("transform", "none");
});

test("one camera, minimum window, close, lock, blur and hiding all release video", async ({
  page: p,
}, info) => {
  await p.setViewportSize({ width: 960, height: 600 });
  await p.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await p.evaluate(() => {
    const media = navigator.mediaDevices;
    const list = media.enumerateDevices.bind(media);
    media.enumerateDevices = async () =>
      (await list()).filter((d) => d.kind === "videoinput").slice(0, 1);
  });
  for (const action of ["close", "blur", "hide", "lock"]) {
    await mirror(p).click();
    const current = await track(p);
    await expect(p.getByTitle("切换摄像头")).toHaveCount(0);
    if (action === "close") {
      await p.screenshot({ path: info.outputPath("compact.png") });
      await p.getByTitle("关闭", { exact: true }).click();
    } else if (action === "lock")
      await p.evaluate(() => {
        // The quick window locked Nook.
        localStorage.setItem("nook:lock", '{"salt":"a","hash":"b"}');
        localStorage.setItem("nook:locked", "1");
        window.dispatchEvent(new Event("storage"));
      });
    else if (action === "blur")
      await p.evaluate(() => window.dispatchEvent(new Event("blur")));
    else
      await p.evaluate(() => {
        Object.defineProperty(document, "hidden", {
          value: true,
          configurable: true,
        });
        document.dispatchEvent(new Event("visibilitychange"));
        Reflect.deleteProperty(document, "hidden");
        document.dispatchEvent(new Event("visibilitychange"));
      });
    await p.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(p.getByRole("dialog", { name: "镜子" })).toHaveCount(0);
    expect(await current.evaluate((t) => t.readyState)).toBe("ended");
  }
});

test("temporary permission focus loss is allowed, a late grant after close is discarded", async ({
  page: p,
}) => {
  await p.evaluate(() => {
    const media = navigator.mediaDevices;
    const capture = media.getUserMedia.bind(media);
    media.getUserMedia = async (options) => {
      window.dispatchEvent(new Event("blur"));
      const stream = await capture(options);
      await new Promise<void>((resolve) => {
        sessionStorage.grant = "waiting";
        window.addEventListener(
          "grant",
          () => {
            window.dispatchEvent(new Event("focus"));
            resolve();
            setTimeout(
              () => (sessionStorage.state = stream.getTracks()[0].readyState),
              0,
            );
          },
          { once: true },
        );
      });
      return stream;
    };
  });
  for (const cancel of [true, false]) {
    await mirror(p).click();
    await p.waitForFunction(() => sessionStorage.grant === "waiting");
    if (cancel) await p.keyboard.press("Escape");
    await p.evaluate(() => {
      sessionStorage.clear();
      window.dispatchEvent(new Event("grant"));
    });
    await expect
      .poll(() => p.evaluate(() => sessionStorage.state))
      .toBe(cancel ? "ended" : "live");
    if (cancel) await expect(p.locator("dialog")).toHaveCount(0);
    else await expect(preview(p)).toBeVisible();
  }
});

test.describe("camera errors", () => {
  test.use({ locale: "en-US" });
  test("denied, absent, busy and disconnected cameras can be retried", async ({
    page: p,
  }, info) => {
    await p.evaluate(() => {
      const media = navigator.mediaDevices;
      const capture = media.getUserMedia.bind(media);
      const errors = ["NotAllowedError", "NotFoundError", "NotReadableError"];
      media.getUserMedia = async (options) => {
        const error = errors.shift();
        if (error) throw new DOMException("", error);
        return capture(options);
      };
    });
    await p.getByRole("button", { name: "Mirror" }).click();
    const alert = p.getByRole("alert");
    const retry = p.getByRole("button", { name: "Retry" });
    await expect(alert).toHaveText("Camera access denied");
    await p.screenshot({
      path: info.outputPath("denied.png"),
      animations: "disabled",
    });
    await retry.click();
    await expect(alert).toHaveText("No camera found");
    await retry.click();
    await expect(alert).toContainText("Camera is busy");
    await retry.click();
    const current = await track(p);
    await current.evaluate((t) => t.dispatchEvent(new Event("ended")));
    await expect(alert).toHaveText("Camera disconnected");
    expect(await current.evaluate((t) => t.readyState)).toBe("ended");
    await retry.click();
    await expect(preview(p)).toBeVisible();
  });
});

test("macOS checks on opening, offers Settings after denial and only arms video once authorized", async ({
  page: p,
}) => {
  await macDesktop(p, "denied");
  const calls = () => p.evaluate(() => sessionStorage.calls);
  expect(await calls()).toBe("");
  await mirror(p).click();
  await expect(p.getByRole("alert")).toHaveText("未允许访问摄像头");
  expect(await calls()).toBe("check ");
  expect(await p.evaluate(() => sessionStorage.request)).toBeUndefined();
  await p.getByRole("button", { name: "打开系统设置" }).click();
  expect(await calls()).toBe("check settings ");
  await p.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
    sessionStorage.access = "allowed";
    window.dispatchEvent(new Event("focus"));
  });
  await expect(p.locator("dialog")).toHaveCount(0);
  await mirror(p).click();
  await expect(preview(p)).toBeVisible();
  expect(await calls()).toBe("check settings check arm ");
  expect(await p.evaluate(() => JSON.parse(sessionStorage.request).audio)).toBe(
    false,
  );
});

test("macOS system restrictions and WebKit failures are distinct from user denial", async ({
  page: p,
}) => {
  await macDesktop(p, "restricted");
  await mirror(p).click();
  await expect(p.getByRole("alert")).toHaveText("系统限制了摄像头访问");
  expect(await p.evaluate(() => sessionStorage.calls)).toBe("check ");
  await p.evaluate(() => {
    sessionStorage.access = "allowed";
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException("", "NotAllowedError");
    };
  });
  await p.getByRole("button", { name: "重试" }).click();
  await expect(p.getByRole("alert")).toHaveText("摄像头不可用");
  await expect(p.getByRole("button", { name: "打开系统设置" })).toHaveCount(0);
});

test("macOS permission sheet can take focus, but a late approval cannot start a closed mirror", async ({
  page: p,
}) => {
  await macDesktop(p, "waiting");
  await mirror(p).click();
  await p.waitForFunction(() => sessionStorage.calls === "check ");
  await p.keyboard.press("Escape");
  await expect(p.locator("dialog")).toHaveCount(0);
  await p.evaluate(() => {
    sessionStorage.away = "yes";
    window.dispatchEvent(new Event("grant"));
    sessionStorage.removeItem("away");
  });
  await mirror(p).click();
  await p.waitForFunction(() => sessionStorage.calls === "check check ");
  expect(await p.evaluate(() => sessionStorage.request)).toBeUndefined();
  await p.evaluate(() => window.dispatchEvent(new Event("grant")));
  await expect(preview(p)).toBeVisible();
  expect(await p.evaluate(() => sessionStorage.calls)).toBe("check check arm ");
});

test("granting access while another app stays focused never starts the camera", async ({
  page: p,
}) => {
  await macDesktop(p, "waiting");
  await mirror(p).click();
  await p.waitForFunction(() => sessionStorage.calls === "check ");
  await p.evaluate(() => {
    sessionStorage.away = "yes";
    window.dispatchEvent(new Event("grant"));
  });
  await expect(p.locator("dialog")).toHaveCount(0);
  expect(await p.evaluate(() => sessionStorage.calls)).toBe("check ");
  expect(await p.evaluate(() => sessionStorage.request)).toBeUndefined();
});

test("fills the window without stretching, and controls step aside", async ({
  page: p,
}) => {
  await mirror(p).click();
  await expect(preview(p)).toHaveCSS("object-fit", "cover");
  for (const size of [
    { width: 960, height: 600 },
    { width: 1920, height: 900 },
  ]) {
    await p.setViewportSize(size);
    expect(await preview(p).boundingBox()).toEqual({ x: 0, y: 0, ...size });
  }
  const tools = p.locator("dialog .modal-head");
  await p.mouse.move(300, 300);
  await expect(tools).toHaveCSS("opacity", "1");
  await expect(tools).toHaveCSS("opacity", "0");
  await p.mouse.move(320, 320);
  await expect(tools).toHaveCSS("opacity", "1");
  // A browser preview has no native window to switch.
  await expect(p.getByTitle("全屏", { exact: true })).toHaveCount(0);
});

// A native window whose fullscreen state the test can read and change.
async function desktopWindow(page: Page, full: boolean) {
  await page.addInitScript((full) => {
    const state = { full, sets: [] as boolean[], refuse: false };
    Object.assign(window, {
      isTauri: true,
      screenState: state,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: () => 1,
        async invoke(cmd: string, args: { value: boolean }) {
          if (cmd === "index") return [];
          if (cmd === "load") return null;
          if (cmd === "plugin:window|is_fullscreen") return state.full;
          if (cmd === "plugin:window|set_fullscreen") {
            state.sets.push(args.value);
            if (state.refuse) throw Error("refused");
            await new Promise((done) => setTimeout(done, 80));
            state.full = args.value;
            window.dispatchEvent(new Event("resize"));
          }
        },
      },
    });
  }, full);
  await page.reload();
  await expect(page.locator(".dashboard")).toBeVisible();
}
type Native = { full: boolean; sets: boolean[]; refuse: boolean };
const state = (p: Page) =>
  p.evaluate(() => (window as unknown as { screenState: Native }).screenState);
const enter = (p: Page) => p.getByTitle("全屏", { exact: true });
const exit = (p: Page) => p.getByTitle("退出全屏", { exact: true });

test("native fullscreen is entered on request and given back on every way out", async ({
  page: p,
}) => {
  await desktopWindow(p, false);
  await mirror(p).click();
  await expect(preview(p)).toBeVisible();
  expect((await state(p)).sets).toEqual([]);
  await enter(p).click();
  await expect(exit(p)).toBeVisible();
  // Escape leaves fullscreen first and the mirror second.
  const running = await track(p);
  await p.keyboard.press("Escape");
  await expect(enter(p)).toBeVisible();
  expect(await running.evaluate((t) => t.readyState)).toBe("live");
  await p.keyboard.press("Escape");
  await expect(p.locator("dialog")).toHaveCount(0);
  expect(await running.evaluate((t) => t.readyState)).toBe("ended");
  expect((await state(p)).sets).toEqual([true, false]);
  // Closing restores the window, even before the switch has finished.
  await mirror(p).click();
  await expect(preview(p)).toBeVisible();
  await enter(p).click();
  await p.getByTitle("关闭", { exact: true }).click();
  await expect
    .poll(async () => (await state(p)).sets)
    .toEqual([true, false, true, false]);
  await expect.poll(async () => (await state(p)).full).toBe(false);
});

test("a window that was already fullscreen stays fullscreen", async ({
  page: p,
}) => {
  await desktopWindow(p, true);
  await mirror(p).click();
  await expect(exit(p)).toBeEnabled();
  await p.keyboard.press("Escape");
  await expect(p.locator("dialog")).toHaveCount(0);
  // Off and on again is still the state it came with.
  await mirror(p).click();
  await expect(preview(p)).toBeVisible();
  await exit(p).click();
  await enter(p).click();
  await expect(exit(p)).toBeVisible();
  await p.getByTitle("关闭", { exact: true }).click();
  await p.waitForTimeout(300);
  expect(await state(p)).toMatchObject({ full: true, sets: [false, true] });
});

test("a switch may take focus briefly, but staying away stops the camera", async ({
  page: p,
}) => {
  await desktopWindow(p, false);
  const away = (on: boolean) =>
    p.evaluate((on) => {
      if (on) document.hasFocus = () => false;
      else Reflect.deleteProperty(document, "hasFocus");
      window.dispatchEvent(new Event(on ? "blur" : "focus"));
    }, on);
  await mirror(p).click();
  const running = await track(p);
  await enter(p).click();
  await away(true);
  await away(false);
  await p.waitForTimeout(1700);
  expect(await running.evaluate((t) => t.readyState)).toBe("live");
  await exit(p).click();
  await away(true);
  await expect(p.locator("dialog")).toHaveCount(0);
  expect(await running.evaluate((t) => t.readyState)).toBe("ended");
});

test("leaving fullscreen from the system and a refused switch are both reflected", async ({
  page: p,
}) => {
  await desktopWindow(p, false);
  await mirror(p).click();
  await enter(p).click();
  await expect(exit(p)).toBeVisible();
  await p.evaluate(() => {
    (window as unknown as { screenState: Native }).screenState.full = false;
    window.dispatchEvent(new Event("resize"));
  });
  await expect(enter(p)).toBeVisible();
  await p.evaluate(() => {
    (window as unknown as { screenState: Native }).screenState.refuse = true;
  });
  await enter(p).click();
  await expect(p.getByRole("alert")).toHaveText("无法切换全屏");
  await p.keyboard.press("Escape");
  await expect(p.locator("dialog")).toHaveCount(0);
  expect((await state(p)).sets).toEqual([true, true]);
});
