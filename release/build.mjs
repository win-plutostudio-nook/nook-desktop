// Each runner builds one native target. Export only verified packages.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import config from "../src-tauri/tauri.conf.json" with { type: "json" };
import { packages } from "./packages.mjs";

if (process.platform === "linux") {
  if (process.env.NOOK_LOCAL_LINUX !== "1" || process.env.CIRCLECI)
    throw Error("Use the local Linux build container");
} else if (
  process.env.CIRCLECI !== "true" ||
  process.env.CIRCLE_BRANCH !== "main"
) {
  throw Error("Run only in a fresh CircleCI main build");
}
if (pkg.version !== config.version) throw Error("Version mismatch");
const { builds, targets } = packages(pkg.version);
const build = builds[process.platform + "-" + process.arch];
const host = execFileSync("rustc", ["-vV"], { encoding: "utf8" }).match(
  /^host: (\S+)/m,
)?.[1];
if (!build || build.target !== host)
  throw Error("Unexpected Rust host: " + host);
const { target, bundles } = build;
const run = (file, ...args) => execFileSync(file, args, { stdio: "inherit" });
run(
  process.execPath,
  "node_modules/@tauri-apps/cli/tauri.js",
  "build",
  "--ci",
  "--config",
  JSON.stringify({
    bundle: {
      externalBin: [
        "binaries/nook-speech",
        ...(process.platform === "darwin" ? ["binaries/nook-system"] : []),
      ],
    },
  }),
  "--target",
  target,
  "--bundles",
  Object.keys(bundles).join(","),
  "--",
  "--locked",
);

const root = join("src-tauri", "target", target, "release", "bundle");
const files = Object.entries(bundles).map(([kind, name]) =>
  join(root, kind, name),
);
if (process.platform === "darwin") {
  run("bash", "tests/mac-install.sh", files[0]);
  files.push(join(root, "dmg", targets["darwin-aarch64"]));
} else if (process.platform === "win32") {
  run(
    "powershell.exe",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    "$ErrorActionPreference='Stop'; " +
      "$p=Start-Process -FilePath '" +
      files[0] +
      "' -ArgumentList '/S' -PassThru -Wait; exit $p.ExitCode",
  );
  run(process.execPath, "tests/smoke.mjs", target);
} else {
  run("dpkg-deb", "--info", files[0]);
  run("rpm", "-qip", files[1]);
}
for (const path of files) {
  const stat = statSync(path);
  if (!stat.isFile() || !stat.size) throw Error("Invalid package: " + path);
}
mkdirSync("artifacts");
for (const path of files) copyFileSync(path, join("artifacts", basename(path)));
