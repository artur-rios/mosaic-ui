# shellcheck shell=sh
# Sourced by the checks that build the Android app, in the pinned Android SDK image (which has the SDK, a JDK and
# accepted licences, but no Rust): the pinned NDK and build tools through sdkmanager (which checks Google's
# checksums), Rust through rustup-init (its pinned checksum) with the toolchain rust-toolchain.toml pins, and the
# Android targets the build compiles for. Gradle runs without its daemon and with a 2 GB heap, so the check fits a
# small agent.
ANDROID_NDK_PACKAGE_VERSION=30.0.16248370
ANDROID_BUILD_TOOLS=37.0.0
RUSTUP_VERSION=1.29.3
RUSTUP_SHA256=b1c8cb14e30889e7e2999e6b69e62d9e9b9ffc0f4df8180564d306d9680e6c55 # x86_64-unknown-linux-gnu

: "${ANDROID_HOME:?the Android SDK image sets ANDROID_HOME}"
yes | sdkmanager --install "ndk;$ANDROID_NDK_PACKAGE_VERSION" "build-tools;$ANDROID_BUILD_TOOLS" >/dev/null
NDK_HOME=$ANDROID_HOME/ndk/$ANDROID_NDK_PACKAGE_VERSION
export NDK_HOME

CARGO_HOME=${CARGO_HOME:-$HOME/.cargo}
# In yggdrasil's package cache when the check has one (YGG_RUSTUP_CACHE): the toolchain and its Android targets are
# installed once, not in every check.
RUSTUP_HOME=${YGG_RUSTUP_CACHE:-${RUSTUP_HOME:-$HOME/.rustup}}
export CARGO_HOME RUSTUP_HOME
if ! command -v rustup >/dev/null 2>&1 && [ ! -x "$CARGO_HOME/bin/rustup" ]; then
  # rustup-init acts on the name it is run by: it keeps its own.
  rustup_dir=$(mktemp -d)
  curl -fsSL -o "$rustup_dir/rustup-init" \
    "https://static.rust-lang.org/rustup/archive/$RUSTUP_VERSION/x86_64-unknown-linux-gnu/rustup-init"
  echo "$RUSTUP_SHA256  $rustup_dir/rustup-init" | sha256sum -c - >/dev/null
  chmod +x "$rustup_dir/rustup-init"
  "$rustup_dir/rustup-init" -y -q --profile minimal --default-toolchain none --no-modify-path
  rm -rf "$rustup_dir"
fi
PATH=$CARGO_HOME/bin:$PATH
export PATH
# Tauri's CLI also runs rustc outside src-tauri: the pinned toolchain is the default one too.
rustup default "$(sed -n 's/^channel = "\(.*\)"$/\1/p' apps/app/src-tauri/rust-toolchain.toml)" >/dev/null
(cd apps/app/src-tauri && rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android \
  i686-linux-android >/dev/null)

GRADLE_OPTS="-Dorg.gradle.daemon=false -Dorg.gradle.jvmargs=-Xmx2g"
CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-4}
export GRADLE_OPTS CARGO_BUILD_JOBS
