# Mosaic UI

The apps of [Mosaic](https://git.techcraftsmen.net/artur-rios/mosaic-docs) and its command-line interface, `mosaic`,
from one TypeScript codebase. Everything a device stores or sends is end-to-end encrypted; the
[server](https://git.techcraftsmen.net/artur-rios/mosaic-api) never sees a passphrase, an unwrapped key or
plaintext.

The requirements, use cases and operations of the whole product live in
[mosaic-docs](https://git.techcraftsmen.net/artur-rios/mosaic-docs); this repository's part is the clients.

- An npm workspace: `packages/core` (shared), `apps/app` (the app) and `apps/cli` (the CLI).
- TypeScript, strict; Vite; Vitest; ESLint and Prettier.
- The local database is SQLite through Drizzle, with its migrations bundled into each build and applied at start.
- The CLI runs on Node.js and ships as a single executable for Linux x64 and Windows x64.

## The CLI

```bash
mosaic --version
mosaic --help
mosaic about --json
```

`--json`, before or after the command, makes every answer machine-readable: the result as JSON on stdout and exit
status 0, or `{"error":{"code","message"}}` on stderr and a non-zero status. Warnings go to stderr, so stdout holds the
result alone.

| Exit status | Meaning                        |
| ----------- | ------------------------------ |
| 0           | Done                           |
| 1           | An unexpected failure          |
| 2           | The command line is wrong      |
| 3           | Not available yet              |
| 4           | The local data cannot be used  |
| 5           | Secure storage cannot be used  |
| 6           | The remote cannot be reached   |
| 7           | Sign in again                  |
| 8           | The remote refused the request |

| Variable              | What it does                                                                                                                                               |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MOSAIC_CLI_DATA_DIR` | The data folder. By default `$XDG_DATA_HOME/mosaic-cli` (or `~/.local/share/mosaic-cli`) on Linux and `%APPDATA%\mosaic-cli` on Windows                    |
| `MOSAIC_CLI_KEY_FILE` | `1` keeps keys in `keys.json` in the data folder, readable only by you, where there is no system keychain. Weaker than a keychain: the CLI warns each time |

The executable keeps the keychain's add-on (`keyring.*.node`) beside it: copy both together. Without it the CLI
still runs, with no secure storage.

## Build and test

Requires Node.js 26 (`.nvmrc`).

```bash
npm ci
npm run lint && npm run typecheck
npm test                 # or npm run coverage, with the 90% line gate
npm run build:cli        # apps/cli/dist/linux-x64/mosaic, apps/cli/dist/win-x64/mosaic.exe
npm run test:cli-e2e
```

CI (Jenkins, through `yggdrasil.yml`) runs these checks, which also run on a machine of your own:

- `lint-and-test` (`ci/lint-and-test.sh`): lint and formatting, types, the migrations check, and the unit tests with
  coverage.
- `cli` (`ci/cli.sh`): the CLI's executables build and pass its end-to-end suite.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [CHANGELOG.md](CHANGELOG.md).

## License

[Artur Rios Attribution License](LICENSE).
