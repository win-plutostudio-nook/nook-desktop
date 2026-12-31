// Ephemeral native CI runners only. Check that the packaged process stays up
// and creates its local database. Browser interaction tests run separately.
import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
if (
  process.env.CIRCLECI !== "true" ||
  process.platform !== "win32" ||
  process.arch !== "x64" ||
  process.argv[2] !== "x86_64-pc-windows-msvc"
)
  throw Error("Windows x64 CircleCI runners only");
const dir = process.env.APPDATA;
const bin = resolve(
  "src-tauri",
  "target",
  process.argv[2],
  "release",
  "nook.exe",
);
const child = spawn(bin, [], { stdio: "inherit" });
try {
  const started = Date.now();
  const path = join(dir, "app.nook.jianbai", "nook.sqlite3");
  // Keep the minimum uptime check and allow a cold WebView startup on CI.
  await wait(7000);
  for (;;) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null)
      throw Error(
        `Startup failed (exit ${child.exitCode}, signal ${child.signalCode})`,
      );
    const db = await stat(path).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    const elapsed = Date.now() - started;
    if (db?.size) {
      console.log(`Desktop running, SQLite initialized at check +${elapsed}ms`);
      break;
    }
    if (elapsed >= 60000) throw Error(`Database not initialized at ${path}`);
    await wait(500);
  }
} finally {
  child.kill();
}
