#!/bin/sh
# The `android` check: the Kotlin plugin's unit tests, and the Android app's APK for 64-bit ARM, unsigned
# (apps/app/src-tauri/gen/android/app/build/outputs/apk/). The release build signs its APK, for every ABI
# (ci/release-build.sh). yggdrasil.yml runs it as root in the pinned Android SDK image, which has no Rust or Node.js:
# ci/lib/ installs them, with the pinned NDK and build tools. On your own machine it needs the Android SDK
# (ANDROID_HOME), or run it in CI's image: ci-check android.
set -eu

cd "$(dirname "$0")/.."
. ci/lib/node.sh
. ci/lib/android.sh
. ci/lib/rust.sh

rust_cache

npm ci --no-audit --no-fund
cd apps/app
npx tauri android build --ci --apk --target aarch64
(cd src-tauri/gen/android && ./gradlew --no-daemon --quiet :tauri-plugin-mosaic-vault:testDebugUnitTest)
find src-tauri/gen/android/app/build/outputs/apk -name '*.apk' -exec ls -l {} +
