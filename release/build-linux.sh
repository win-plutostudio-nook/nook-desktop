#!/usr/bin/env bash
# Only the committed Nook repository enters the local build, without .git or keys.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(uname -s)-$(uname -m)" == Linux-x86_64 && -z "${CIRCLECI:-}" ]]
revision=$(git rev-parse --verify "HEAD^{commit}")
if ! git diff --quiet "$revision" -- .; then
  echo "Commit the Nook changes first so all three builds use the same revision." >&2
  exit 1
fi
mkdir -p artifacts
out=$(mktemp -d "artifacts/linux-$revision.XXXXXX")
git archive "$revision" -- . | docker buildx build --builder default \
  --platform linux/amd64 --file release/linux.Dockerfile \
  --output "type=local,dest=$out" -
test -s "$out"/Nook_*_amd64.deb
test -s "$out"/Nook-*-1.x86_64.rpm
echo "Linux x64 packages for $revision: $out"
