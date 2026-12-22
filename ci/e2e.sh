#!/bin/sh
# The `e2e` check (IR-15): the app's Playwright journeys in Chromium against mosaic-api built from source, with
# PostgreSQL and a fake Heimdall (playwright.config.ts), and the CLI's end-to-end suite against its built
# executable, whose journeys against the server (apps/cli/e2e/server) Playwright runs with the app's. yggdrasil.yml
# runs it as root in the pinned Node.js image with the agent's Docker engine (docker: true): this installs git with
# apt, and Chromium with the system libraries it needs through Playwright.
# On your own machine it needs Docker, git and Playwright's Chromium (`npx playwright install --with-deps
# chromium`); or run it in CI's image: ci-check e2e.
#
# mosaic-api comes from MOSAIC_API_IMAGE, MOSAIC_API_SOURCE, or a shallow clone of MOSAIC_API_GIT_URL at
# MOSAIC_API_REF (apps/app/e2e/support/mosaic-api-image.ts).
set -eu

cd "$(dirname "$0")/.."
. ci/lib/apt.sh

apt_install git ca-certificates

npm ci --no-audit --no-fund
if [ "$(id -u)" -eq 0 ]; then
  npx playwright install --with-deps chromium
else
  npx playwright install chromium
fi

npm run build:cli
# Vitest runs as many workers as the host has processors; yggdrasil's YGG_CPUS, when set, is the check's own share.
# Playwright needs no such limit: playwright.config.ts runs one worker.
npm run test:cli-e2e -- ${YGG_CPUS:+"--maxWorkers=$YGG_CPUS"}
npx playwright test
