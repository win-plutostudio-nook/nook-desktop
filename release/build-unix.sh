#!/usr/bin/env bash
# Run on the CircleCI Mac or inside the local Linux build container.
set -euo pipefail

case "$(uname -s)-$(uname -m)" in
  Darwin-arm64)
    [[ "${CIRCLECI:-}" == true && "${CIRCLE_BRANCH:-}" == main ]]
    target=aarch64-apple-darwin
    node_os=darwin-arm64
    node_sha=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14
    rustup_sha=217d1f3386b158fa54c14e234bf59b060abfb955d511e2603e94ace0467796f8
    ;;
  Linux-x86_64)
    [[ "${NOOK_LOCAL_LINUX:-}" == 1 && -z "${CIRCLECI:-}" ]]
    target=x86_64-unknown-linux-gnu
    node_os=linux-x64
    node_sha=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937
    rustup_sha=dd881cd289f588cae10e098b675fe77e2dc66cba7246a2ef2381f33a0f363c13
    ;;
  *) echo "Unsupported host" >&2; exit 1 ;;
esac

tools=$(mktemp -d "${TMPDIR:-/tmp}/nook-tools.XXXXXX")
fetch() {
  curl -fsSL --retry 3 "$1" -o "$tools/$2"
  echo "$3  $tools/$2" | shasum -a 256 -c -
}
fetch "https://nodejs.org/dist/v24.24.0/node-v24.24.0-$node_os.tar.gz" node.tgz "$node_sha"
tar -xzf "$tools/node.tgz" -C "$tools" --strip-components=1
export PATH="$tools/bin:$HOME/.cargo/bin:$PATH"
if ! command -v rustup >/dev/null; then
  fetch "https://static.rust-lang.org/rustup/archive/1.29.4/$target/rustup-init" rustup-init "$rustup_sha"
  chmod +x "$tools/rustup-init"
  "$tools/rustup-init" -y --profile minimal --no-modify-path --default-toolchain none
fi
rustup toolchain install stable --profile minimal --no-self-update
export RUSTUP_TOOLCHAIN=stable
npm ci --no-audit --no-fund
npm test
cargo test --locked --manifest-path src-tauri/Cargo.toml
python=python3
if [[ $target == aarch64-apple-darwin ]]; then
  if ! python3 -c 'import sys; assert (3,11) <= sys.version_info[:2] <= (3,13)'; then
    brew list python@3.12 >/dev/null 2>&1 || brew install python@3.12
    python="$(brew --prefix python@3.12)/bin/python3.12"
  fi
fi
"$python" -m venv "$tools/speech"
"$tools/speech/bin/python" -m pip install --disable-pip-version-check -r speech/requirements.txt
"$tools/speech/bin/python" -m unittest discover -s speech
"$tools/speech/bin/python" speech/build.py "$target"
node release/build.mjs
