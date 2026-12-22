#!/bin/sh
# The `windows` check: the Windows app's NSIS installer, cross-compiled on Linux with cargo-xwin
# (apps/app/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/). yggdrasil.yml runs it as root in the pinned
# Rust image: this installs NSIS and LLVM with apt, cargo-xwin (pinned) with cargo, and fetches Node.js (ci/lib/).
# On your own machine it needs those packages installed (it names the missing ones), or run it in CI's image:
# ci-check windows.
#
# cargo-xwin fetches Microsoft's C runtime and Windows SDK headers and libraries on its first run, and Tauri's
# bundler its NSIS plugins from Tauri's own releases on GitHub. Tauri calls building Windows installers on Linux
# experimental; the release build makes the installer the same way.
set -eu

cd "$(dirname "$0")/.."
. ci/lib/apt.sh
. ci/lib/node.sh
. ci/lib/rust.sh

CARGO_XWIN_VERSION=0.24.2

apt_install nsis clang lld llvm
rust_cache
(cd apps/app/src-tauri && rustup target add x86_64-pc-windows-msvc >/dev/null)
command -v cargo-xwin >/dev/null 2>&1 && [ "$(cargo-xwin --version)" = "cargo-xwin $CARGO_XWIN_VERSION" ] \
  || cargo install --locked --quiet "cargo-xwin@$CARGO_XWIN_VERSION"

npm ci --no-audit --no-fund
cd apps/app
npx tauri build --ci --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis
ls -l src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/*.exe
