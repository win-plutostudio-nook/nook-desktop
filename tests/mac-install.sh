#!/usr/bin/env bash
# Run only on an ephemeral Mac runner with no previous Nook installation.
set -euo pipefail
[[ "${CIRCLECI:-}" == true && "$(uname)" == Darwin && "$(uname -m)" == arm64 && $# == 1 ]]
db="$HOME/Library/Application Support/app.nook.jianbai/nook.sqlite3"
app="$HOME/Applications/Nook.app"
[[ ! -e "$app" && ! -e "$db" ]]
mkdir -p "$HOME/Applications"
volume=$(mktemp -d "${TMPDIR:-/tmp}/nook-volume.XXXXXX")
mounted=false
cleanup() {
  if [[ "$mounted" == true ]]; then hdiutil detach "$volume"; fi
  if [[ -d "$app" ]]; then
    pkill -f "^$app/Contents/MacOS/nook( |$)" || true
    rm -rf "$app"
  fi
  if [[ "$mounted" == false ]]; then rm -f "$volume/entitlements.plist"; fi
  rmdir "$volume" 2>/dev/null || true
}
trap cleanup EXIT

hdiutil verify "$1"
hdiutil attach -nobrowse -readonly -mountpoint "$volume" "$1"
mounted=true
ditto "$volume/Nook.app" "$app"
hdiutil detach "$volume"
mounted=false

binary="$app/Contents/MacOS/nook"
test -s "$app/Contents/_CodeSignature/CodeResources"
codesign --verify --deep --strict --verbose=2 "$app"
codesign --display --verbose=3 "$app"
test "$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")" = app.nook.jianbai
test "$(lipo -archs "$binary")" = arm64
test "$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")" = "$(node -p 'require("./package.json").version')"
# Check the installed signature, not only the source entitlement file.
usage=$(plutil -extract NSCameraUsageDescription raw "$app/Contents/Info.plist")
test -n "$usage"
codesign --display --entitlements - --xml "$app" > "$volume/entitlements.plist"
test "$(/usr/libexec/PlistBuddy -c 'Print :com.apple.security.device.camera' "$volume/entitlements.plist")" = true
test "$(/usr/libexec/PlistBuddy -c 'Print :com.apple.security.device.audio-input' "$volume/entitlements.plist")" = true
test -n "$(plutil -extract NSMicrophoneUsageDescription raw "$app/Contents/Info.plist")"
test -x "$app/Contents/MacOS/nook-speech"
test -x "$app/Contents/MacOS/nook-system"
file "$binary"

# Policy assessment is separate from bundle integrity. An ad-hoc identity
# does not establish a trusted developer or satisfy notarization.
if ! spctl --assess --type execute --verbose=4 "$app"; then
  echo "Gatekeeper does not automatically trust this private build."
fi
open -n "$app"
for ((attempt=1; attempt<=30; attempt++)); do
  if [[ -s "$db" ]]; then break; fi
  sleep 1
done
test -s "$db"
sleep 3
pgrep -f "^$binary( |$)"
test "$(sqlite3 -readonly "$db" 'PRAGMA quick_check;')" = ok
echo "Installed Nook.app started and the database passed quick_check."

# The updater installs a tarball, not the disk image. Package the same
# verified app, without AppleDouble entries, and verify it after extraction.
archive="${1%.dmg}.app.tar.gz"
COPYFILE_DISABLE=1 /usr/bin/tar -czf "$archive" -C "$HOME/Applications" Nook.app
mkdir -p "$volume"
/usr/bin/tar -xzf "$archive" -C "$volume"
codesign --verify --deep --strict --verbose=2 "$volume/Nook.app"
diff -qr "$app" "$volume/Nook.app"
rm -rf "$volume/Nook.app"
