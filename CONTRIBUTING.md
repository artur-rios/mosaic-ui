# Contributing

How work reaches this repository. The process across Mosaic's repositories, its issue statuses and stage gates, is
the [Development Workflow Document](https://git.techcraftsmen.net/artur-rios/mosaic-docs/src/branch/develop/docs/requirements/Development%20Workflow%20Document.md);
how tests are written is the
[Testing Specification Document](https://git.techcraftsmen.net/artur-rios/mosaic-docs/src/branch/develop/docs/requirements/Testing%20Specification%20Document.md).

## Prerequisites

- Node.js 26 (`.nvmrc`; `engines` in `package.json`) and its npm. Building the CLI's executables needs exactly the
  release `apps/cli/scripts/build-sea.ts` pins, on Linux x64.
- Docker, to run a CI check in its image (`ci/*.sh` run the same way on your machine).

## Project structure

```
packages/core/          @mosaic/core: what the app and the CLI share
├── src/                  the interfaces (storage, platform, remotes), the record store, errors
│   ├── storage/            Drizzle schema, migrations (generated, bundled into the build), migrator
│   ├── remotes/            server, folder, dropbox, onedrive
│   ├── node/               Node.js implementations (@mosaic/core/node), for the CLI and the tests
│   └── testing/            in-memory fakes and contract suites (@mosaic/core/testing), for tests only
apps/cli/               @mosaic/cli: the `mosaic` command-line interface
├── src/                  commands, output, the Node.js platform (data folder, keychain, key file)
├── scripts/build-sea.ts  makes the single executables
└── e2e/                  the end-to-end suite, run against the built executable
apps/app/               @mosaic/app: the app (Tauri 2; the web version is the same build)
ci/                     the CI checks' scripts
```

The core never imports `node:*` outside `src/node/` and `src/testing/` (ESLint enforces it), so the app can use it.

## Build, lint and test

```bash
npm ci
npm run lint            # ESLint and Prettier (npm run format fixes the formatting)
npm run typecheck
npm test                # the unit tests of every workspace
npm run coverage        # the same, with the 90% line gate; the report is in coverage/
npm run build:cli       # apps/cli/dist/linux-x64/mosaic and apps/cli/dist/win-x64/mosaic.exe
npm run test:cli-e2e    # the CLI's end-to-end suite, against the Linux executable just built
```

- Write the failing test first, then the code.
- Name tests `given …, when …, then …`, with `// Arrange`, `// Act` and `// Assert`.
- Never skip a test, focus one (`.only`) or lower the coverage gate.
- An implementation of a core interface passes its contract suite from `@mosaic/core/testing`, as the fakes do.

## Migrations

The local database's schema is `packages/core/src/storage/schema.ts`. After changing it:

```bash
npm run db:generate --workspace @mosaic/core
```

drizzle-kit writes the migration into `packages/core/src/storage/migrations/`. Commit it with the schema: the build
bundles it, and the app and the CLI apply what a database lacks when they open it. The `lint-and-test` check fails
when the schema has changes no migration holds. Never edit a migration that has been released.

## Dependencies

`.npmrc` saves exact versions, and `package-lock.json` is committed. Renovate proposes updates (`renovate.json`). The
CLI's build pins one Node.js release and the checksum of its Windows `node.exe` (`apps/cli/scripts/build-sea.ts`):
when the `cli` check's image moves to another release, update both.

## Branches and pull requests

```
feature/<name> ─┐
fix/<name> ─────┴─▶ develop ──▶ release/x.y.z ──▶ main  (tag vx.y.z)
```

- `develop` and `main` are protected. Work branches from `develop` as `feature/uc-##-use-case-name`,
  `feature/<topic>` or `fix/<topic>`, and arrives through a pull request into `develop`.
- A pull request says what changes and why, how it was tested, and what the owner must do after merging.
- Jenkins runs every check of `yggdrasil.yml` and posts it as a commit status.
- The owner reviews and merges with a merge commit. A pull request that changes `yggdrasil.yml` is merged by the
  owner.

## Commits and the changelog

- Commit messages are lowercase [Conventional Commits](https://www.conventionalcommits.org/) (`feat`, `fix`,
  `docs`, `chore`, `build`, `test`, `refactor`).
- The subject is at most 50 characters in the imperative, followed by a blank line and a body wrapped at 72 that
  says why.
- Every change a user would notice goes under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md), in the pull
  request that makes it.

## Versioning

The apps and the CLI share one version, `version` in the root `package.json`, which `apps/cli/package.json` repeats
(a test fails when the two differ) and `mosaic --version` reports. It follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html); the CLI's commands, options, JSON output and exit
statuses are part of its public surface. The release flow is described here once the release section of
`yggdrasil.yml` exists.
