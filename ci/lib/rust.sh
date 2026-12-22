# shellcheck shell=sh
# Sourced by the checks that build the Tauri shell: the Rust workspace's own checks (formatting, Clippy with
# warnings as errors, the tests of every crate), in apps/app/src-tauri with the toolchain rust-toolchain.toml pins,
# and rust_cache, the yggdrasil package cache for Rust (below).
# CARGO_BUILD_JOBS bounds the build's parallel jobs (4 when unset), so a check fits a small agent.
CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-4}
export CARGO_BUILD_JOBS

# sccache, pinned: the release's x86_64 musl build, checked against the SHA-256 the release publishes.
SCCACHE_VERSION=0.21.0
SCCACHE_SHA256=178e37c0b0d48f8f95f72b6ea9e1f2c1327be93822dc98de36d25c851dc65c80 # sccache-v0.21.0-x86_64-unknown-linux-musl.tar.gz

# rust_cache: uses the package cache yggdrasil gives a check (its docs/setup.md, "Package caches"), and does nothing
# where it gives none (your own machine, the release agent):
#   YGG_CARGO_CACHE  $CARGO_HOME/registry and git become links into it: the crates Cargo downloads are kept.
#   SCCACHE_DIR      sccache (pinned) becomes Cargo's RUSTC_WRAPPER, keeping the dependencies' compiled crates there
#                    (CARGO_INCREMENTAL=0: sccache can't cache an incremental build). Its server stops when the
#                    script exits, writing what it still holds and its statistics to the log.
# cargo-xwin reads XWIN_CACHE_DIR by itself, and ci/lib/android.sh YGG_RUSTUP_CACHE. Call it after CARGO_HOME is
# known (the Rust image sets it; ci/lib/android.sh exports it) and before the first cargo command.
rust_cache() {
  if [ -n "${YGG_CARGO_CACHE:-}" ]; then
    cargo_home=${CARGO_HOME:-$HOME/.cargo}
    mkdir -p "$cargo_home"
    for part in registry git; do
      mkdir -p "$YGG_CARGO_CACHE/$part"
      if [ ! -L "$cargo_home/$part" ]; then
        rm -rf "${cargo_home:?}/$part"
        ln -s "$YGG_CARGO_CACHE/$part" "$cargo_home/$part"
      fi
    done
  fi
  if [ -n "${SCCACHE_DIR:-}" ]; then
    sccache_home=$(mktemp -d)
    curl -fsSL -o "$sccache_home/sccache.tar.gz" \
      "https://github.com/mozilla/sccache/releases/download/v$SCCACHE_VERSION/sccache-v$SCCACHE_VERSION-x86_64-unknown-linux-musl.tar.gz"
    echo "$SCCACHE_SHA256  $sccache_home/sccache.tar.gz" | sha256sum -c - >/dev/null
    tar -xzf "$sccache_home/sccache.tar.gz" -C "$sccache_home" --strip-components=1 \
      "sccache-v$SCCACHE_VERSION-x86_64-unknown-linux-musl/sccache"
    RUSTC_WRAPPER=$sccache_home/sccache
    CARGO_INCREMENTAL=0
    SCCACHE_IDLE_TIMEOUT=0
    export RUSTC_WRAPPER CARGO_INCREMENTAL SCCACHE_IDLE_TIMEOUT
    trap '"$RUSTC_WRAPPER" --stop-server >&2 || true' EXIT
  fi
}

rust_checks() {
  (
    cd apps/app/src-tauri || exit
    cargo fmt --all --check
    cargo clippy --workspace --all-targets --locked -- -D warnings
    cargo test --workspace --locked
  )
}
