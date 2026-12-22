#!/bin/sh
# The `linux` check: the Rust workspace's formatting, lints and tests, then the Linux app's AppImage and .deb
# (apps/app/src-tauri/target/release/bundle/). yggdrasil.yml runs it as root in the pinned Rust image, which lacks
# WebKitGTK and Node.js: this installs the one with apt and fetches the other (ci/lib/). On your own machine it needs
# those packages installed (it names the missing ones), or run it in CI's image: ci-check linux.
#
# Tauri's bundler fetches the AppImage's tools (linuxdeploy and its plugins) from Tauri's own releases on GitHub.
set -eu

cd "$(dirname "$0")/.."
. ci/lib/apt.sh
. ci/lib/node.sh
. ci/lib/rust.sh

# shellcheck disable=SC2086 # one word per package
apt_install $TAURI_LINUX_PACKAGES
rust_cache

npm ci --no-audit --no-fund
# The shell's crate embeds the web build (tauri.conf.json's frontendDist), so it is built first.
npm run build --workspace @mosaic/app
rust_checks

# No FUSE in a container: the AppImage tools unpack themselves instead of mounting.
APPIMAGE_EXTRACT_AND_RUN=1
export APPIMAGE_EXTRACT_AND_RUN
cd apps/app
npx tauri build --ci --bundles appimage,deb
ls -l src-tauri/target/release/bundle/appimage/*.AppImage src-tauri/target/release/bundle/deb/*.deb
