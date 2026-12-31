#!/bin/sh
# The release files (`release.build` in yggdrasil.yml, IR-17), run on the release agent from the checkout of the
# release's tag, as root in the pinned Android SDK image. Everything lands in dist/, named with the version:
#
#   mosaic-<version>-linux-x86_64.AppImage (+ .sig)   the Linux app, and its updater signature
#   mosaic-<version>-amd64.deb                        the Linux app for Debian and Ubuntu
#   mosaic-<version>-windows-x64-setup.exe (+ .sig)   the Windows app's NSIS installer, cross-compiled with cargo-xwin
#   mosaic-<version>-android.apk                      the Android app, signed with the release key
#   mosaic-cli-<version>-linux-x64.tar.gz             the `mosaic` executable for Linux, with its keychain add-on
#   mosaic-cli-<version>-windows-x64.zip              the `mosaic` executable for Windows, with its keychain add-on
#   latest.json                                       the update manifest the desktop apps check
#
# RELEASE_VERSION is the tag without its v (set by the pipeline; "dev" when run by hand). The signing values come
# from the Jenkins credentials of the catalog's releaseCredentials:
#   KEYSTORE_BASE64                      the Android keystore, base64-encoded (mosaic-ui-android-keystore)
#   MOSAIC_UI_KEYSTORE_PASSWORD          its password (mosaic-ui-android-keystore-password)
#   MOSAIC_UI_KEY_ALIAS                  the key's alias (mosaic-ui-android-key-alias)
#   MOSAIC_UI_KEY_PASSWORD               the key's password, default the keystore's (mosaic-ui-android-key-password)
#   TAURI_SIGNING_PRIVATE_KEY            the updater's private key (mosaic-ui-updater-private-key)
#   TAURI_SIGNING_PRIVATE_KEY_PASSWORD   its password (mosaic-ui-updater-private-key-password)
#   MOSAIC_UPDATER_PUBLIC_KEY            the updater's public key, built into the apps (mosaic-ui-updater-public-key)
# A release refuses to start without them. Run by hand without them, it builds unsigned files with no updater and
# no manifest: never distribute those.
set -eu

cd "$(dirname "$0")/.."
root=$PWD
version=${RELEASE_VERSION:-dev}
github=https://github.com/artur-rios/mosaic-ui/releases/download/v$version

if [ "$version" != dev ]; then
  for name in KEYSTORE_BASE64 MOSAIC_UI_KEYSTORE_PASSWORD MOSAIC_UI_KEY_ALIAS TAURI_SIGNING_PRIVATE_KEY \
    MOSAIC_UPDATER_PUBLIC_KEY; do
    if [ -z "$(printenv "$name" || true)" ]; then
      echo "ci/release-build.sh: release $version needs $name (a Jenkins credential of releaseCredentials); it is empty" >&2
      exit 1
    fi
  done
fi

. ci/lib/apt.sh
. ci/lib/node.sh
. ci/lib/android.sh

CARGO_XWIN_VERSION=0.24.2
# shellcheck disable=SC2086 # one word per package
apt_install $TAURI_LINUX_PACKAGES nsis clang lld llvm zip
(cd apps/app/src-tauri && rustup target add x86_64-pc-windows-msvc >/dev/null)
command -v cargo-xwin >/dev/null 2>&1 && [ "$(cargo-xwin --version)" = "cargo-xwin $CARGO_XWIN_VERSION" ] \
  || cargo install --locked --quiet "cargo-xwin@$CARGO_XWIN_VERSION"

rm -rf dist
mkdir dist
npm ci --no-audit --no-fund

# ---- The mosaic executables ----
npm run build:cli
tar -czf "dist/mosaic-cli-$version-linux-x64.tar.gz" -C apps/cli/dist/linux-x64 .
(cd apps/cli/dist/win-x64 && zip -qr "$root/dist/mosaic-cli-$version-windows-x64.zip" .)

# ---- Windows and Linux ----
# With the updater's keys, the apps check the manifest's signatures with the public key (src-tauri/src/lib.rs), and
# Tauri signs the AppImage and the installer with the private one. Tauri's CLI checks that private key against
# plugins > updater > pubkey, which tauri.conf.json leaves empty, and refuses to sign without it ("Missing comment
# in public key"): the public key goes into the build's configuration too.
config='{}'
if [ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ] && [ -n "${MOSAIC_UPDATER_PUBLIC_KEY:-}" ]; then
  config=$(node -e 'process.stdout.write(JSON.stringify({bundle: {createUpdaterArtifacts: true},
    plugins: {updater: {pubkey: process.env.MOSAIC_UPDATER_PUBLIC_KEY}}}))')
else
  echo "WARNING: no updater keys: the desktop apps have no updater and are unsigned. Do not distribute them." >&2
  unset MOSAIC_UPDATER_PUBLIC_KEY TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD || true
fi
APPIMAGE_EXTRACT_AND_RUN=1
export APPIMAGE_EXTRACT_AND_RUN
(
  cd apps/app
  npx tauri build --ci --bundles appimage,deb --config "$config"
  npx tauri build --ci --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis --config "$config"
)
bundle=apps/app/src-tauri/target
cp "$bundle"/release/bundle/appimage/*.AppImage "dist/mosaic-$version-linux-x86_64.AppImage"
cp "$bundle"/release/bundle/deb/*.deb "dist/mosaic-$version-amd64.deb"
cp "$bundle"/x86_64-pc-windows-msvc/release/bundle/nsis/*-setup.exe "dist/mosaic-$version-windows-x64-setup.exe"
if [ "$config" != '{}' ]; then
  cp "$bundle"/release/bundle/appimage/*.AppImage.sig "dist/mosaic-$version-linux-x86_64.AppImage.sig"
  cp "$bundle"/x86_64-pc-windows-msvc/release/bundle/nsis/*-setup.exe.sig \
    "dist/mosaic-$version-windows-x64-setup.exe.sig"
  node apps/app/scripts/update-manifest.ts "$version" dist "$github" >dist/latest.json
fi
unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD || true

# ---- Android ----
# The keystore is written to a private temporary folder for the build's Gradle signing (gen/android/app's
# build.gradle.kts reads MOSAIC_UI_KEYSTORE_PATH and the passwords), and removed after.
suffix=-unsigned
if [ -n "${KEYSTORE_BASE64:-}" ]; then
  keystore_dir=$(mktemp -d)
  trap 'rm -rf "$keystore_dir"' EXIT
  printf '%s' "$KEYSTORE_BASE64" | base64 -d >"$keystore_dir/mosaic-ui-release.jks"
  MOSAIC_UI_KEYSTORE_PATH=$keystore_dir/mosaic-ui-release.jks
  export MOSAIC_UI_KEYSTORE_PATH
  suffix=''
else
  echo "WARNING: no Android keystore: the APK is unsigned. Do not distribute it." >&2
fi
unset KEYSTORE_BASE64
(cd apps/app && npx tauri android build --ci --apk)
apk=$(find apps/app/src-tauri/gen/android/app/build/outputs/apk/universal/release -name '*.apk' | head -n 1)
cp "$apk" "dist/mosaic-$version-android$suffix.apk"

ls -l dist
