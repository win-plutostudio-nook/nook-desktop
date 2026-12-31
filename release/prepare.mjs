// Run from the Nook directory with verified build products in an isolated folder.
// No network calls, private key material stays on the signing machine.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import config from "../src-tauri/tauri.conf.json" with { type: "json" };
import pkg from "../package.json" with { type: "json" };
import { macIntelFallback, packages } from "./packages.mjs";

const {
  version,
  plugins: { updater },
} = config;
if (!process.argv[2] || !process.env.TAURI_SIGNING_PRIVATE_KEY_PATH)
  throw Error(
    "Set TAURI_SIGNING_PRIVATE_KEY_PATH and supply the package directory",
  );
if (pkg.version !== version || !/^\d+\.\d+\.\d+$/.test(version))
  throw Error("Expected matching stable versions");
const dir = resolve(process.argv[2]);
const { targets, artifacts } = packages(version);
for (const name of artifacts) {
  const stat = statSync(join(dir, name));
  if (!stat.isFile() || stat.size === 0) throw Error("Invalid package " + name);
}
function sign(name) {
  const file = join(dir, name);
  execFileSync(
    process.execPath,
    [
      "node_modules/@tauri-apps/cli/tauri.js",
      "signer",
      "sign",
      "--app-version",
      version,
      file,
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  return readFileSync(file + ".sig", "utf8").trim();
}
const files = {};
for (const name of artifacts) {
  files[name] = {
    url: new URL("v" + version + "/" + name, updater.endpoints[0]).href,
    signature: sign(name),
    sha256: createHash("sha256")
      .update(readFileSync(join(dir, name)))
      .digest("hex"),
  };
}
const platforms = Object.fromEntries(
  Object.entries(targets).map(([target, name]) => [target, files[name]]),
);
const manifest = {
  version,
  macIntelFallback,
  pub_date: new Date().toISOString(),
  platforms,
  files,
};
writeFileSync(
  join(dir, "latest.json"),
  JSON.stringify(manifest, null, 2) + "\n",
);
sign("latest.json");
