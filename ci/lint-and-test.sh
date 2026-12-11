#!/bin/sh
# The `lint-and-test` check: lint and formatting, types, the schema's migrations, and the unit tests with the 90%
# line coverage gate. yggdrasil.yml runs it in the pinned Node.js image from the repository's root; it runs the same
# way on your machine (Node.js 26, from anywhere in the checkout).
#
# The coverage report is written to coverage/ (index.html, lcov.info), which the check archives. Vitest writes it
# before it applies the threshold, so a build under 90% still has the report that shows why.
set -eu

# The repository's root, wherever this is run from.
cd "$(dirname "$0")/.."

npm ci --no-audit --no-fund

npm run lint
npm run typecheck

# A schema change committed without its migration builds, and fails on the first device that needs the column:
# drizzle-kit, run on a copy of the migrations, must find nothing to add. It exits 0 even when it fails, and takes
# its output folder relative to the package, so the check reads what it says as well as what it wrote.
copy=$(mktemp -d)
trap 'rm -rf "$copy"' EXIT
cp -R packages/core/src/storage/migrations/. "$copy"
generated=$(cd packages/core && npx drizzle-kit generate --dialect sqlite --schema ./src/storage/schema.ts \
  --out "$(realpath --relative-to=. "$copy")" 2>&1) || true
printf '%s\n' "$generated"
if ! printf '%s\n' "$generated" | grep -q 'No schema changes' \
  || ! diff -r packages/core/src/storage/migrations "$copy"; then
  echo "ci/lint-and-test.sh: the schema has changes no migration holds (or drizzle-kit failed): run" \
    "npm run db:generate --workspace @mosaic/core" >&2
  exit 1
fi

# Vitest runs as many workers as the host has processors; yggdrasil's YGG_CPUS, when set, is the check's own share.
npm run coverage -- ${YGG_CPUS:+"--maxWorkers=$YGG_CPUS"}
