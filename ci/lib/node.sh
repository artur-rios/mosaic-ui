# shellcheck shell=sh
# Sourced by the checks whose image is not the Node.js one (linux, windows, android, the release build): puts
# Node.js 26.14.0 on PATH, the release the lint-and-test image carries. When `node` already is that release (the
# Node.js image, a developer's machine) it does nothing; otherwise it fetches the official build from nodejs.org,
# checked against its pinned checksum.
NODE_VERSION=26.14.0
NODE_SHA256=9d71dc178e15eb59247e7acfc863b1ad501d0c8feffbec81ff775d43cfb0e8f1 # node-v26.14.0-linux-x64.tar.xz

if [ "$(node --version 2>/dev/null || true)" != "v$NODE_VERSION" ]; then
  node_home=${NODE_HOME_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/mosaic-ci/node-v$NODE_VERSION}
  if [ ! -x "$node_home/bin/node" ]; then
    node_archive=$(mktemp)
    curl -fsSL -o "$node_archive" "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.xz"
    echo "$NODE_SHA256  $node_archive" | sha256sum -c - >/dev/null
    mkdir -p "$node_home"
    tar -xJf "$node_archive" -C "$node_home" --strip-components=1
    rm -f "$node_archive"
  fi
  PATH=$node_home/bin:$PATH
  export PATH
fi
