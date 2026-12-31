import assert from "node:assert/strict";
import test from "node:test";
import { packages } from "../release/packages.mjs";

test("future releases require five native files and offer no Intel Mac update", () => {
  const { artifacts, builds, targets } = packages("2.0.0");
  assert.deepEqual(
    Object.values(builds).map((x) => x.target),
    [
      "aarch64-apple-darwin",
      "x86_64-pc-windows-msvc",
      "x86_64-unknown-linux-gnu",
    ],
  );
  assert.deepEqual(targets, {
    "darwin-aarch64": "Nook_2.0.0_aarch64.app.tar.gz",
    "windows-x86_64": "Nook_2.0.0_x64-setup.exe",
    "linux-x86_64-deb": "Nook_2.0.0_amd64.deb",
    "linux-x86_64-rpm": "Nook-2.0.0-1.x86_64.rpm",
  });
  const installers = Object.values(builds).flatMap((x) =>
    Object.values(x.bundles),
  );
  assert.ok(installers.includes("Nook_2.0.0_aarch64.dmg"));
  assert.deepEqual(
    artifacts.sort(),
    [...installers, targets["darwin-aarch64"]].sort(),
  );
});
