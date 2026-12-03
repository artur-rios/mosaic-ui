# Changelog

All notable changes to the Mosaic apps and the `mosaic` CLI are recorded in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- The npm workspace: the shared core (`packages/core`), the app (`apps/app`) and the CLI (`apps/cli`), with strict
  TypeScript, ESLint, Prettier, Vitest and a 90% line coverage gate.
- The core: the storage, platform and remote interfaces with their in-memory fakes; the local database through
  Drizzle, with its migrations bundled into the build and applied at start; the Node.js database, vault folder,
  keychain and notifier; the server remote's HTTP client and its live connection to `/hubs/sync`; the folder remote;
  and the Dropbox and OneDrive remotes, which say they are not available yet.
- The `mosaic` CLI: `--version`, `--help`, a global `--json` (the result on stdout, `{"error":{"code","message"}}`
  on stderr and a meaningful exit status) and `mosaic about`, which opens the data folder, applies its migrations
  and reports the version, data folder and schema version. The data folder is `$XDG_DATA_HOME/mosaic-cli` (or
  `~/.local/share/mosaic-cli`) on Linux and `%APPDATA%\mosaic-cli` on Windows, or `MOSAIC_CLI_DATA_DIR`. Without a
  system keychain, `MOSAIC_CLI_KEY_FILE=1` keeps keys in a file only the user can read, with a warning that it is
  weaker.
- The CLI as single executables, `mosaic` for Linux x64 and `mosaic.exe` for Windows x64, each with the keychain's
  add-on beside it (`npm run build:cli`), and its end-to-end suite (`npm run test:cli-e2e`).
