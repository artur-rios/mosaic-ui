# shellcheck shell=sh
# Sourced by the checks that build the Tauri shell: the Rust workspace's own checks (formatting, Clippy with
# warnings as errors, the tests of every crate), in apps/app/src-tauri with the toolchain rust-toolchain.toml pins.
# CARGO_BUILD_JOBS bounds the build's parallel jobs (4 when unset), so a check fits a small agent.
CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-4}
export CARGO_BUILD_JOBS

rust_checks() {
  (
    cd apps/app/src-tauri || exit
    cargo fmt --all --check
    cargo clippy --workspace --all-targets --locked -- -D warnings
    cargo test --workspace --locked
  )
}
