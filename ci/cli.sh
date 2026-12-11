#!/bin/sh
# The `cli` check: the `mosaic` single executables for Linux and Windows build (IR-25), and the CLI's end-to-end
# suite passes against the Linux one. yggdrasil.yml runs it in the pinned Node.js image from the repository's root;
# it runs the same way on your machine (Linux x64, Node.js 26.14.0: apps/cli/scripts/build-sea.ts says why).
#
# The build fetches Windows' node.exe from nodejs.org and the keychain's add-ons from the npm registry, each
# checked against its pinned checksum. The executables are not archived: the release build attaches them.
set -eu

# The repository's root, wherever this is run from.
cd "$(dirname "$0")/.."

npm ci --no-audit --no-fund

npm run build:cli
# Vitest runs as many workers as the host has processors; yggdrasil's YGG_CPUS, when set, is the check's own share.
npm run test:cli-e2e -- ${YGG_CPUS:+"--maxWorkers=$YGG_CPUS"}
