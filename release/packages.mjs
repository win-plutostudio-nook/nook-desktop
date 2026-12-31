// The last Intel DMG stays downloadable as an archive, never as an update.
export const macIntelFallback = "1.2.4";

export function packages(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error("Expected stable version");
  const prefix = "Nook_" + version + "_";
  const targets = {
    "darwin-aarch64": prefix + "aarch64.app.tar.gz",
    "windows-x86_64": prefix + "x64-setup.exe",
    "linux-x86_64-deb": prefix + "amd64.deb",
    "linux-x86_64-rpm": "Nook-" + version + "-1.x86_64.rpm",
  };
  const macDmg = prefix + "aarch64.dmg";
  const builds = {
    "darwin-arm64": {
      target: "aarch64-apple-darwin",
      bundles: { dmg: macDmg },
    },
    "win32-x64": {
      target: "x86_64-pc-windows-msvc",
      bundles: { nsis: targets["windows-x86_64"] },
    },
    "linux-x64": {
      target: "x86_64-unknown-linux-gnu",
      bundles: {
        deb: targets["linux-x86_64-deb"],
        rpm: targets["linux-x86_64-rpm"],
      },
    },
  };
  return { targets, builds, artifacts: [...Object.values(targets), macDmg] };
}
