# Changelog

All notable changes to the Mosaic apps and the `mosaic` CLI are recorded in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- A new device can scan the QR code another device shows in "Add a device", instead of typing its code: "Pair this
  device" offers "Scan the QR code" beside the code. The Android app scans with the system's camera and Google Play
  services; the web version and the Windows and Linux apps open the camera themselves and read the code on the
  device, sending the picture nowhere. Both devices still show the security code to compare. A QR code that is not a
  Mosaic pairing code is refused, and can be scanned again. Where there is no camera, or Mosaic is not allowed to use
  it, the screen says so and the code is typed, as before. The camera closes when the code is read, when scanning is
  stopped, when the screen is left and when the app is hidden.

### Changed

- The app has a new look, in both themes: neutral surfaces, a teal accent, and the fonts Geist and JetBrains Mono,
  which the app serves itself.
- The navigation follows the window: a bar at the bottom on a phone, a rail at the side from 600 px and a sidebar from
  1024 px, with the current place marked. The sync state shows above the screen.
- Dialogs open over a dimmed app. On a phone a form takes the whole window, and a question comes up from the bottom.
- A screen's main action is filled in the accent, and the button that confirms a deletion in red. The Delete of an
  open note, drawing, task or event, which asks nothing, has a red edge and red words instead.
- On a touch screen the app's buttons, fields and navigation links are at least 48 px tall, with a few exceptions. The
  largest is the calendar, whose entries are 36 px in a month and for all-day ones, and as tall as their time among the
  hours.
- On a touch screen the hours of the calendar's week and day are half as tall again, so a half-hour event is 36 px tall.
- What has the keyboard's focus shows it with the same ring everywhere.
- On a phone the focus history and the plans show as cards instead of tables, and a board's columns scroll sideways
  inside the board.
- A table view scrolls sideways inside itself, its first column staying in place.
- In a window under 1024 px a roadmap lists the work items with no dates under the timeline. What is done on it is muted
  and struck through.
- In the calendar's week and day an entry shows its title before its time. The calendar's four views are one control.
- The app draws a note's diagrams in the new colors, and exports them so. The CLI's exports keep theirs.
- The public pages have the app's look, in light and in dark, and their lines of text stop at a width that is easy to
  read.
- Mosaic has a new icon in the browser, on Windows, on Linux and on Android, where it can take the launcher's shape and
  the system's colors. The browser's own bar is light or dark as the system is.
- The server's owner's password reset lands on the app's own reset page, as a User's does. The forgot-password screen
  and `mosaic forgot-password --owner` tell the owner what they tell a User: they said Heimdall emails a link to its
  own page, which stopped being true with the server's 1.0.0.

### Fixed

- A roadmap zoomed just after it was scrolled opens in that zoom the next time: the scrolling, kept a moment later or
  as the screen went, put back the zoom it was scrolled in.
- The header fits a phone: it was wider than the window, so the whole page scrolled sideways.
- An error is in the error color: a field's was in the accent, and a refused sign-in's looked like any other text.
- Links in the light theme, and the edges of fields and the hints inside them, have enough contrast to be read.
- The notes suggested after `[[` can be read in the dark theme: they were near-white on a light list.
- A table view can be read on a phone: its columns were squeezed to a letter or two a line.
- The calendar's week shows its days' names and today's number whole on a phone: they were cut.
- The Android app has Mosaic's icon: it had the placeholder of the framework it is built with.

## [1.0.3] - 2026-12-23

### Fixed

- The web version says why its data cannot be opened when the browser is the reason: Mosaic open in another tab
  (its data opens in one tab at a time), or a browser that does not let it keep files, as in a private window. It
  said only that the data could not be opened.
- The pages the checkout and the customer area return to send the User back to the tab Mosaic is open in, instead of
  offering to open it again in a second tab, whose data cannot be opened.
- The web version opens in Firefox without waiting for an answer to its "store data in persistent storage" question:
  it stayed on "Opening Mosaic…" until the User answered.
- Sync's live connection reaches the server in Firefox: the web version's Content-Security-Policy allowed https:
  but not wss:, which Firefox does not count under it, so sync fell back to polling.

## [1.0.2] - 2026-12-23

### Fixed

- The release's validation finds the release build's files where the pipeline puts them (`build/dist/`), so the
  desktop apps, APK and update manifest that 1.0.1 built are published: it looked in `build/` and refused the
  release as having no AppImage.

## [1.0.1] - 2026-12-22

### Fixed

- The release build signs the Windows and Linux apps' updates: Tauri refused the updater's private key because the
  configuration it checks it against had no public key, so 1.0.0's desktop apps, APK and update manifest were never
  published.

## [1.0.0] - 2026-12-22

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
- The app's shell: React with routing, a light, dark or system theme, the home screen with the app's version,
  whether the server answers and whether the data on this device is ready, and the pages Heimdall's links open,
  `/reset-password` and `/invitation`.
- The web version: the device's database in SQLite (WebAssembly, on the Origin Private File System), the vault in
  the Origin Private File System, secrets in IndexedDB encrypted by a key the browser keeps non-extractable, and
  the browser's notifications. It is a progressive web app that opens offline, served by an image that also answers
  `/healthz` and serves the public pages (features, prices, terms, refund policy, privacy).
- The installed apps, in Tauri 2: an NSIS installer for Windows, an AppImage and a `.deb` for Linux, and an APK for
  Android. They keep the database through Tauri's SQL plugin, the vault folder through its file system plugin (on
  Android, the folder the user picks, through the Storage Access Framework), secrets in the OS keychain (Windows
  Credential Manager, the Secret Service, the Android Keystore), and send system notifications. They open
  Heimdall's password-reset and invitation links (`mosaic://reset-password`, `mosaic://invitation`), and the Windows
  and Linux apps offer each newer release, checked against the signed update manifest of the release.
- The app's end-to-end journeys in Playwright, against mosaic-api built from source with PostgreSQL and a fake
  Heimdall (`npx playwright test`).
- Registering with an invitation (UC-01): the invitation link checks its code, then offers a form with the privacy
  notice, which must be accepted before the form can be sent. Registering makes the device's X25519 and Ed25519 keys
  (libsodium), signs the device in with their public halves, keeps the device session in secure storage and goes on
  to creating the vault. The app says when the invitation cannot be used, which fields need correcting, when the
  email already has an account, when registration is unavailable and how long to wait after too many attempts.
- Signing in with a password (UC-02): `/sign-in`, linked from the shell, signs the device in with an email and a
  password and the device's public keys, answers Heimdall's two-factor challenge with a code from the authenticator
  app or the email, or a recovery code, and can ask for a new email code. It keeps the device session in secure
  storage and goes on to creating the vault, or to unlocking it when the account has one. The app says when the
  email or password is wrong (a locked identity and one of another scope read the same), when the code is wrong,
  when the sign-in has expired and starts over, when sign-in is unavailable and how long to wait after too many
  attempts.
- `mosaic sign-in` (UC-02): signs the CLI in as a full device, keeping its keys and session in the keychain or the
  opted-in key file. The password is asked without echo, or read from standard input with `--password-stdin`; a
  second factor is typed at the terminal or passed with `--code` or `--recovery-code` on the same command.
  `--json` answers `{accountId, deviceId, hasVault}`. A global `--no-input` (and any input that is not a terminal)
  makes a command fail naming the missing option instead of asking. `MOSAIC_CLI_SERVER_URL` names the server
  instead of the build's default.
- Signing in with Google (UC-03): "Continue with Google" on the sign-in screen, and on the invitation's form once
  the privacy notice is accepted, which registers with the invitation's code. The web version goes to Google's page
  and back to `/sign-in/google`; the Windows and Linux apps sign in in the system browser through a loopback
  redirect, with PKCE; the Android app uses Credential Manager's Google account sheet. Each attempt asks Google for a
  new ID token bound to a new nonce, and none of Google's code is loaded. The app says when Mosaic is invite-only,
  when the email already has a password account, when Google has not verified the email, when signing in with Google
  is unavailable and how long to wait after too many attempts; cancelling at Google goes back with nothing wrong.
  Google is offered only where the build names the platform's client: `VITE_GOOGLE_CLIENT_ID` (web and Android),
  `VITE_GOOGLE_DESKTOP_CLIENT_ID` and `VITE_GOOGLE_DESKTOP_CLIENT_SECRET` (Windows, Linux and the CLI).
- `mosaic sign-in --google` (UC-03): prints the address of Google's sign-in page and signs in once the browser comes
  back to a loopback port; `--invitation-code` registers with an invitation. It fails under `--no-input` or without
  a terminal, and in a build without the Google desktop client.
- Resetting a forgotten password (UC-04): "Forgot your password?" on the sign-in screen leads to `/forgot-password`,
  which asks the server to email a link and says only that one may be on its way, whoever the address belongs to.
  The link's page, `/reset-password?token=…` (and `mosaic://reset-password` in the installed apps), sets the new
  password, says that the vault passphrase did not change and offers to sign in. The app says when the link no
  longer works and offers a new one, why a new password is refused, when password reset is unavailable and how long
  to wait after too many attempts.
- `mosaic forgot-password` and `mosaic reset-password` (UC-04): ask for the reset link with `--email`, then set the
  new password with the link or its token (`--token`), asked twice without echo or read with `--password-stdin`.
  `--json` answers `{requested}` and `{passwordChanged, vaultPassphraseChanged}`.
- Renewing the device session (UC-05): the app and the CLI renew the session through the core with its single-use
  renewal token when the access token is about to expire, or when the server refuses it, and send the request again;
  requests that need a renewal at once share one, and the web version's tabs renew under one browser lock, so a
  renewal token is never spent twice. When the server cannot be reached, or cannot renew the session right now, the
  session is kept and the app goes on offline; so too when the server limits renewals (429), which are then not sent
  again until its `Retry-After` is over. When the session has ended, it is removed and the app says so and asks to
  sign in again.
- `mosaic session renew` (UC-05): renews the CLI's session now, for a scheduled job that keeps an idle CLI signed in;
  `--json` answers `{accountId, deviceId, accessTokenExpiresAt, renewalTokenExpiresAt}`, never a token. An ended
  session, or a CLI that is not signed in, exits 7.
- Signing out (UC-06): a signed-in device's header offers "Sign out" in place of "Sign in". The server ends the
  device session, then the device's session and its own keys leave secure storage, and the app shows the sign-in
  screen saying the device is signed out; the vault folder of an installed app stays. Offline, the device signs out
  all the same and the app says the session ends when it expires, or when another device removes this one. When
  changes are waiting to upload the app warns first, and cancelling signs nothing out (none are waiting until sync
  arrives). Once the device holds no session, the sign-in screens start over rather than lead on to the vault, after
  a sign-out as after a session that ended.
- `mosaic sign-out` (UC-06): signs the CLI out the same way, its data folder kept. With changes waiting it asks at a
  terminal, or needs `--yes`, and otherwise fails naming it. `--json` answers `{signedOut, serverSession}`, where
  `serverSession` is `ended`, `not-ended` (the server could not be reached) or `none` (the CLI was not signed in).
- Viewing the account (UC-07): a signed-in device's header links `/account`, which shows the identity's name and
  email (as the server last copied them from Heimdall at a sign-in; an account that has not signed in since says
  they come with the next sign-in), the account's creation date, the plan and its renewal date on a server with
  payments (none without), and the storage used against the quota, or "no limit". It links the privacy notice, now
  at `/privacy` too, and lists the devices, the vault passphrase and closing the account as not available in this
  version yet. The details are kept in the device's database, without any secret, so that offline the screen shows
  the last ones received and says they may be out of date; signing out removes them. A refused access token is
  renewed and the request sent again; an agent device is refused. The privacy notice now says that Mosaic's server
  keeps a copy of the name and email, refreshed at each sign-in and deleted with the account, and that each device
  keeps the last details it received until it signs out.
- `mosaic account` (UC-07): reports the same details, as text or with `--json`
  (`{name, email, createdAt, plan, storage: {storedBytes, quotaBytes}, current, receivedAt}`, never a token). When
  the server cannot be reached it reports the details it last received, kept in the data folder, with an
  `account-out-of-date` warning on stderr; `mosaic sign-out` removes them. An agent device is refused (exit 8).
- Closing the account (UC-08): the account screen's "Close the account" opens `/account/close`, which explains what
  the server deletes and what stays on the devices, then asks for the password, or Google where the app offers it,
  and a confirmation; an identity with two-factor authentication then gives its code or a recovery code. The server
  deletes the account, and the device removes its session, its keys and the account details it kept, and shows the
  sign-in screen saying the account is closed. Cancelling sends nothing. A failed re-authentication, an agent device,
  Heimdall unavailable or an unreachable server each say that nothing was deleted, the last that closing needs a
  connection. The web version's Google confirmation goes to Google and back through `/sign-in/google`, which hands
  the token to the closure instead of signing in.
- Every device now removes its keys and the account details it kept, beside its session, when a renewal finds the
  session ended, as when the account was closed from another device: the next sign-in makes new keys.
- `mosaic account close` (UC-08): closes the account from the CLI the same way. It explains what is deleted and asks to
  confirm at a terminal, or takes `--yes` (and fails naming it under `--no-input`); the password is asked without echo
  or read with `--password-stdin`, the code taken from `--code` or `--recovery-code` or typed, and `--google` confirms
  in a browser instead. `--json` answers `{"closed":true}`. A failed re-authentication exits 8
  (`reauthentication-failed`), an agent device 8, an account whose email the server does not know yet 7
  (`account-email-unknown`: sign in again first), and an unreachable server 6; in each case nothing is deleted.
- Creating the vault's keys (UC-09): `/vault/new`, where registering or signing in leads when the account has no
  vault, asks for a vault passphrase twice and warns that losing both it and the recovery key makes the vault
  unrecoverable. The app then makes the vault key and the personal content key, wraps the vault key with keys Argon2id
  derives from the passphrase and from a new recovery key (libsodium's moderate limits, kept in each envelope), and
  shows the recovery key once, as eight groups of four characters, with the same warning. Once the User confirms they
  saved it, the envelopes and the wrapped content key, marked `Personal` (a project's would be `Project`), go to the
  server (`POST /api/vault`) and the keys into the
  device's secure storage; the passphrase, the recovery key and every unwrapped key never leave the device. Two
  passphrases that differ, or none, ask again; "Not now" forgets the keys and sends nothing; a vault another device
  created meanwhile leads to `/vault/unlock`, which says so; and an unreachable server says turning on sync needs a
  connection and keeps the same recovery key for a second try. Syncing the vault's items comes with UC-15.
- Signing out, closing the account and a session found ended now remove the vault key and the content keys too.
- `mosaic sign-in` now says, for an account without a vault, to create it in the Mosaic app: the CLI joins a vault
  that exists and never creates one.
- Unlocking the vault on a device (UC-10): `/vault/unlock`, where signing in leads when the account has a vault, asks
  for the vault passphrase once, reads the envelopes and the wrapped content keys from the server (`GET /api/vault`,
  `GET /api/keys`), derives the key on the device with the envelope's own salt and Argon2id limits while it says the
  vault is being unlocked, unwraps the vault key and every content key, keeps the one the server marks `Personal` as
  the personal key, and keeps them all in the device's secure storage, then goes on to the home screen; a device that already holds the keys goes there without asking. A wrong passphrase
  says so and offers the recovery key (not available yet, UC-13), pairing from another device is offered too (not
  available yet, UC-11), and an unreachable server says unlocking needs a connection the first time. Envelopes asking
  for Argon2id limits past 16 operations or 1 GiB, or a key changed on the server, are refused as unreadable, and keys
  of which none, or more than one, is marked `Personal` are refused rather than guessed (`personal-key-unknown`).
  Nothing goes back to the server, and syncing the vault's items comes with UC-15.
- Every remote keeps a content key's kind, `Personal` or `Project`: the folder remote's `keys/<key id>` file is now a
  JSON file holding the kind and the wrapped key. The kind is bound into the key's wrapping too: each content key is
  wrapped by the vault key (XChaCha20-Poly1305, format 1) with the additional data
  `mosaic:content-key:<kind>:<key id>:1` (`personal` or `project`, the identifier in lowercase), so a server that
  relabels a project's key as the personal one, or the other way round, gets a key that no longer opens: unlocking then
  fails as unreadable and keeps nothing, and no personal item is ever encrypted with a project's key. Content keys
  wrapped before this change (only ever in test databases) no longer open.
- `mosaic vault unlock` joins the account's vault as a full device with the vault passphrase, asked without echo (again
  after a wrong one, three times at most) or read with `--passphrase-stdin`, never from an argument; the keys go to the
  keychain or the key file. `--json` answers `{"unlocked":true,"alreadyUnlocked":false}`, `true` when the CLI already
  held the keys and asked nothing. A wrong passphrase exits 8 (`vault-secret-wrong`), an account without a vault 8
  (`vault-not-found`), keys without a single personal one 8 (`personal-key-unknown`), and under `--no-input` without `--passphrase-stdin` it fails naming the option. `mosaic sign-in`
  now says, for an account with a vault, to unlock it with `mosaic vault unlock`.
- Pairing a device (UC-11): the account screen's "Add a device" (`/devices/add`) opens a pairing on the configured
  server for a full device, or for an agent device and its projects (none can be chosen until projects exist, so the
  screen says the vault has none), with the warning that an agent device paired through a folder or a drive reaches
  every file of it. It shows a QR code, drawn as SVG on the device, and an 8-character code (`XXXX-XXXX`, no
  look-alike characters) with the time it stops working, then the device that asks, by name, platform, client and
  kind, with its security code, to approve or decline. Both devices show the security code, a fingerprint of the new
  device's public keys (`XXXX XXXX XXXX XXXX`), and the User approves only when they match, so keys swapped on the way
  are caught. Approving seals the vault key, or each project's content key, to that device's public
  key with a libsodium sealed box bound to what the key is; no key leaves the device unsealed. On a new device,
  `/pair` (linked from the sign-in screen and from unlocking the vault, which offered it as not available yet) takes
  the code, waits for the approval, then keeps the device session and the keys it received once every one opens and
  is the key it says, and goes on to the vault's home. Expired, declined, already used and unknown codes say so.
  Scanning the QR code with a camera is not available yet: the code is typed.
- `mosaic pair --code <code> [--name <name>]` joins a vault as the full or agent device the pairing was opened for:
  the code is asked at a terminal when omitted, and under `--no-input` it fails naming `--code`. It waits while the
  other device approves it, then keeps the session and the vault's keys, or an agent device's projects' keys, in the
  keychain or the key file. It prints its security code while it waits. `--json` answers
  `{"paired":true,"accountId","deviceId","deviceKind","contentKeyIds","fingerprint"}`. A
  CLI already signed in is refused (`already-signed-in`); an unknown, expired, declined or used code exits 8, a code
  that cannot be one exits 2.
- `mosaic device add [--kind full|agent] [--project <projectId>]…` adds a device from a CLI that holds the vault's
  keys: it prints the code, waits for a device to ask, prints its name, platform, kind and security code, and asks
  `[y/N]` at a terminal. Under `--no-input` or without a terminal it fails, since approving is always a person's
  answer. An agent device is refused, and an agent device to add needs at least one project (none exist yet).
- Signing out and closing the account now also remove an agent device's projects' keys.
- Changing the vault passphrase (UC-12): the account screen's "Change the vault passphrase" (`/vault/passphrase`)
  asks for the current passphrase and the new one twice, with the warning that losing both the passphrase and the
  recovery key makes the vault unrecoverable. The device reads the passphrase envelope from the server, opens it with
  the current passphrase, derives a key from the new one with a fresh salt at libsodium's moderate Argon2id limits
  while it says this takes a moment, wraps the same vault key again, and replaces only the passphrase envelope
  (`PUT /api/vault/passphrase-envelope`, naming the wrapped key it replaces); the recovery envelope, the content keys
  and every item stay as they are, and every device keeps its keys. A wrong current passphrase, a new one empty or
  typed differently, an unreachable server, too many changes, and a change made meanwhile on another device each say
  so, and nothing changes. The remotes gain `replacePassphraseEnvelope`: the server's and the folder's, which refuse
  an envelope replaced since it was read (`remote-envelope-changed`); the Dropbox and OneDrive remotes say it is not
  available yet.
- `mosaic vault change-passphrase` changes the vault passphrase from a CLI that holds the vault's keys: the current
  passphrase and the new one twice are asked without echo, or read with `--passphrase-stdin` as two lines, the
  current one then the new one. `--json` answers `{"changed":true}`. A wrong current passphrase or a change made
  meanwhile on another device exits 8 and changes nothing, a CLI without the vault's keys and an agent device are
  refused, and under `--no-input` without `--passphrase-stdin` it fails naming the option.
- Recovering the vault (UC-13): the unlock screen now offers "Use the recovery key" (`/vault/recover`), which asks for
  the recovery key shown when the vault was created (read ignoring case, spaces and hyphens, with O, I and L as 0, 1
  and 1) and a new passphrase twice, with the warning that losing both the passphrase and the recovery key makes the
  vault unrecoverable. The device reads the envelopes and the content keys from the server, opens the recovery
  envelope and every content key with the recovery key, wraps the vault key with a key derived from the new passphrase
  with a fresh salt at libsodium's moderate Argon2id limits while it says this takes a moment, replaces the passphrase
  envelope (`PUT /api/vault/passphrase-envelope`, naming the one it read), and only then keeps the keys in its secure
  storage and goes on to the vault, reminding the User to keep the recovery key safe. The recovery envelope does not
  change, so the same recovery key keeps working. Text that cannot be a recovery key, a recovery key that does not
  open the vault (which repeats that without the passphrase or the recovery key the vault cannot be recovered), a new
  passphrase empty or typed differently, an unreachable server, too many changes, and a passphrase changed meanwhile
  on another device each say so, and nothing changes. The recovery key and the passphrases never leave the device.
- `mosaic vault recover` recovers the vault with its recovery key: the recovery key and the new passphrase twice are
  asked without echo, or read with `--passphrase-stdin` as two lines, the recovery key then the new passphrase.
  `--json` answers `{"recovered":true}`. Text that cannot be a recovery key exits 2 (`recovery-key-invalid`), a
  recovery key that does not open the vault 8 (`vault-secret-wrong`), a passphrase changed meanwhile on another
  device 8 (`remote-envelope-changed`), and keys the CLI could not keep once the new passphrase is set 5
  (`recovered-keys-not-kept`); nothing changes in the first three. An agent device is refused, and under
  `--no-input` without `--passphrase-stdin` it fails naming the option. `mosaic vault unlock` now names
  `mosaic vault recover` after a wrong passphrase.
- Managing devices (UC-14): the account screen now leads to Devices (`/devices`), which lists the account's devices
  still signed in (`GET /api/devices`), this one marked, each with its platform, client, kind, sign-in date and last
  activity, and an agent device's projects ("Change projects" is not available yet). Removing another device asks
  first, then the server ends its session and revokes its keys (`DELETE /api/devices/{id}`); the app says it is signed
  out, that the keys it held are due to be replaced, which comes with a later version, offers to change the vault
  passphrase meanwhile, and reminds the User to change the account password if the device was lost or stolen. The
  device in use is pointed to signing out instead, a device already removed is said to be gone, and an agent device
  cannot remove devices. In the browser, a removed device is told through its hub connection and signs out at once,
  removing its keys and the account details it kept, and says why; the installed apps and the CLI find it at their
  next request. The folder vault and the Dropbox and OneDrive remotes say managing devices is not available yet.
- `mosaic device list` lists the account's devices (`--json`:
  `{"devices":[{"id","name","platform","client","kind","projects","signedInAt","lastActiveAt","current"}],"keysDue"}`),
  and `mosaic device remove <id>` removes another one once confirmed at a terminal, or with `--yes`; under
  `--no-input` without `--yes` it fails naming it
  (`--json`: `{"removed":true,"deviceId","name","keyReplacement","keysDue"}`). Removing this CLI exits 8
  (`current-device-removal`) and points to `mosaic sign-out`, a device the account does not have exits 8
  (`device-not-found`), and an agent device is refused.
- Syncing changes (UC-15): every change is encrypted on the device with its content key (XChaCha20-Poly1305, its
  item, key and format bound as additional data), signed with the device's Ed25519 key, and uploaded on the revision
  it was based on (`PUT /api/items/{id}`); every other device's change is read from the change feed
  (`GET /api/changes`, from the last revision seen) and downloaded (`GET /api/items/{id}/content`), its signature
  checked against the account's devices (an agent device only in its projects, and never deleting), decrypted, and
  applied. A note another device changed meanwhile merges three-way, line by line; a record keeps each field's later
  change; a file becomes a conflict copy. Changes wait in the device's records while it is offline and upload when it
  is back, and an expired access token is renewed and the upload sent again. The device syncs when it starts, when
  the hub announces `ItemsChanged`, when the network returns, shortly after each change and on a timer while changes
  wait. The header shows the sync state: synced, syncing, offline with the changes waiting, a full quota with the
  use and the quota, an item past the item limit by name, a subscription needed on the hosted server (which, with
  payments on, refuses every upload until billing exists, so nothing syncs through it yet), changes set aside
  because their signature does not hold, and "Sync now"; "See plans" and "See bigger plans" are shown but not
  available yet (UC-72, UC-73). Creating, unlocking, recovering and joining the vault start a sync; signing out warns
  about changes not uploaded, and signing out, closing the account and an ended session remove the sync records.
- The installed apps now keep the live connection to the server's hub too, by long polling through Tauri's HTTP
  plugin: a device removed or an account closed elsewhere signs them out at once, as in the browser.
- `mosaic sync` syncs once (`--json`:
  `{"status","pulled","pushed","merged","conflictCopies","rejected","pending","items"}`): it exits 6
  (`remote-unavailable`) when the server cannot be reached, saying how many changes wait, 8 with `quota-exceeded`,
  `item-too-large`, `subscription-required`, `agent-device-refused` or `vault-locked` when an upload or the sync is
  refused, and 7 when the session has ended. `mosaic sync status` reports what the data folder holds without reaching
  the server (`--json`: `{"items","pending","rejected","failures":[{"itemId","name","reason"}]}`). `mosaic sign-out`
  now asks first when changes wait in the data folder.
- A device removed (or signed out) since stays a signer of what it uploaded before: the device list now carries the
  removed signers with the last revision each one's signature is accepted for (`removedSigners`), so an item it wrote
  last is still read by every other device, while a revision it signs after its removal is set aside
  (`removed-device`). The Devices screen and `mosaic device list` still show only signed-in devices.
- A device refuses a downloaded revision that would take an item back to an older version: one numbered at or before
  the revision it holds, or whose signed base revision is older than that one, as a remote replaying an old revision
  would serve. It is set aside as `rollback` and the device keeps its own version.
- The local database's second migration, `0001_sync_item`: the sync records (each item, its revision and merge base,
  whether a change waits, and why one was set aside or refused) and the change feed's cursor.
- Creating a note (UC-18): signed in, the header links Notes (`/notes`), which shows the vault folder's file tree,
  folders first, notes without their `.md`. "New note", at the top of the tree or on a folder, asks for the note's
  name, its folder (an existing one, or a new path made with the note) and, once a templates folder is set, a
  template or a blank note; with none set it says so and offers to choose one. A name that is empty, holds
  `\ / : * ? " < > |` or a control character, is a name Windows reserves (`CON`, `NUL`, `COM1`…), ends with a space
  or a period, is longer than 255 bytes, or is already a note's or folder's name in that folder in any case is refused
  saying why, and the form asks again. The note is created as a Markdown file of the vault folder, the template's
  content copied into it, and opens for writing in a plain text editor that saves as you type (the full editor comes
  with UC-19); it uploads at once, its folder and name inside the encrypted envelope only, and appears in every other
  device's vault folder and file tree. The Today dashboard's new-note action comes with the dashboard (UC-38).
- The vault folder: the Windows and Linux apps keep it in `Mosaic` in the user's Documents folder, created when
  missing (the apps' file system access is limited to it); the Android app in its own storage until UC-54 lets a
  folder be chosen; the web version in the browser's private storage; the CLI in `vault` under its data folder.
- Notes now live in the vault folder as Markdown files instead of the device's database, which keeps only the index
  and the sync state; notes already synced into the database move to files the first time the device opens it. Two
  devices that create a note of the same name in a folder each keep both, the later one numbered (`Idea 1.md`).
  Signing out of the web version deletes its copy of the vault folder; the installed apps and the CLI keep theirs.
- `mosaic note create <name> [--folder <folder>] [--template <name>]` creates a note in the CLI's vault folder with the
  same rules, then syncs once (`--json`: `{"itemId","path","synced"}`): a name or folder it cannot have exits 2
  (`name-invalid`, `folder-name-invalid`), a template without a templates folder exits 2
  (`templates-folder-not-set`, `template-not-found`), and an unreachable server leaves the note waiting with a
  `sync-pending` warning. `mosaic note templates-folder <folder>` sets the templates folder and `mosaic note templates`
  lists its templates (`--json`: `{"folder","templates"}`). An agent device is refused.
- Writing a note (UC-19): a note opens in a Markdown editor (CodeMirror 6). In live preview, the default, formatting
  shows as you type and the Markdown marks show only on the line being written; edit mode shows the Markdown as typed.
  Read (or Ctrl+E) shows the note rendered and goes back in one action; HTML in a note is not run or shown, links keep
  only web, mail and in-note addresses, and images load nothing, standing as their description. A formatting toolbar
  (bold, italic, strikethrough, inline code, heading, lists, task list, quote, link, code block) writes plain Markdown
  at the selection; it is one tab stop, moved along with the arrow keys, and Ctrl+B, Ctrl+I and Ctrl+K are shortcuts.
  The note is saved a moment after typing stops, when the editor loses focus, when the notes close and when the page
  is hidden, only when its text changed, and only the bytes of what changed are written: CRLF or LF line breaks, a
  last line with or without a break, a BOM, tabs and every other byte stay as they were.
- A change from another device or app while a note is open is merged into it three-way with what was typed, the
  cursor staying where it was, and the note says so; when both changed the same lines the note keeps what was typed
  and the other version is saved beside it as `<note> (conflict copy from <device>, <date>).md`. A save that fails
  keeps the text and says why (no permission, the disk or the browser's storage full, the vault folder gone, the
  vault locked), and is tried again at the next change.
- Settings (`/settings`), linked from the header: the writing mode (live preview, or edit mode with read mode) and
  whether the formatting toolbar shows, kept on this device only.
- `mosaic note edit <note> [--from <file> | --stdin]` writes a note from the CLI: without either it opens `$VISUAL`,
  else `$EDITOR`, on a private copy (a folder and file only the user can read, removed when the editor exits), which
  needs a terminal; with `--no-input` or without one it exits 2 naming `--from` and `--stdin`. The note is found by
  its path in any case, `.md` optional (`note-not-found`, exit 2), and saved only when its text changed, byte for byte
  outside the changes, then synced once (`--json`: `{"itemId","path","changed","outcome","conflictCopy","synced"}`).
  An agent device is refused.
- The local database's third migration, `0002_vault_file`: the vault folder's index (each note file's path, item,
  modification time and hash), and a sync record's body may be empty when its note is a file.
- Organizing the vault (UC-20): the file tree's "New folder", at its top or on a folder, makes an empty folder, which
  every other device gets while still empty. Every note, file and folder has Rename and Move; Move picks the folder
  from a list that leaves out its own folder and, for a folder, itself and those inside it, since a folder cannot go
  into itself. A note or folder can also be dragged onto a folder or the tree, Move being the keyboard's way to do the
  same. Names follow the same rules as a new note's in the target folder. A rename or a move is the same item under
  its new, encrypted name, never a deleted item and a new one; a folder moves with everything in it, and a folder a
  move empties stays, as in Obsidian. The open note follows a rename or move of itself or its folder.
- Links follow what moved: every `[[Note]]`, `[[Note|alias]]`, `[[Note#Heading]]`, `![[file]]`, `[text](path.md)`
  and `![alt](file)` in the vault's notes that leads to a renamed or moved note, file or folder is rewritten to lead
  to it again, its alias and heading kept and its style kept (a bare name, a path from the vault's top, a relative
  path, URL encoding); only the link text changes, every other byte of those notes staying as it was. Links are read
  as Obsidian resolves them, and those in code blocks, inline code and `%% comments %%` are left alone.
- An organizing operation interrupted part way, by a crash or a closed tab, is finished the next time the notes are
  used: it is planned whole and kept on the device while it runs, each step checking what is already done. Two
  devices that rename the same folder differently at the same time end with one name on both, the whole folder under
  it.
- `mosaic folder create <path>`, `mosaic folder rename <folder> <name>`, `mosaic folder move <folder> <to>`,
  `mosaic note rename <note> <name>` and `mosaic note move <note> <folder>` organize the CLI's vault folder with the
  same rules and link rewriting, then sync once (`--json`: `{"itemId","path","synced"}` for a new folder,
  `{"kind","from","to","moved","updated","links","synced"}` otherwise; `/` is the vault's top). A name it cannot have
  exits 2 (`name-invalid`, `folder-name-invalid`), as do a folder moved into itself (`folder-into-itself`) and a path
  that is not there (`note-not-found`, `entry-not-found`). An agent device is refused.
- Linking notes (UC-21): typing `[[` in the editor suggests the vault's notes by name (`![[`, every file) and writes
  the shortest link that leads to the one picked, as Obsidian does; `[[Note#` suggests that note's headings and `|`
  starts an alias. Links are followed by Ctrl+click (Cmd+click), Alt+Enter, a click in live preview off the line being
  written, or a click or Enter on them in read mode, where they are links that never leave the app. The note opens at
  the heading named, or at its start with a notice when the heading is gone; a link to a note that does not exist yet
  is shown dashed and labelled as missing, and following it opens the new-note form with its name and folder filled
  in.
- Backlinks (FR-NO-12): under the open note, the notes linking to it, each link's line as context, opening the note
  at that line. They follow the notes as they are saved, created, renamed, moved, deleted or arrive from other
  devices.
- The link index: every link of the vault's notes, kept in the local database, resolved as Obsidian resolves links
  and resolved again when a file is created, renamed, moved or deleted, links to nothing kept. Files changed by other
  apps are indexed again by size and time, and a missing index is rebuilt from the files. Renaming or moving now
  reads only the notes that may link to what moved.
- The local database's fourth migration, `0003_note_link`: the link index (`note_link`) and the files it has read
  (`note_link_file`).
- `mosaic note links <note>` and `mosaic note backlinks <note>`: a note's links with where each leads, and the notes
  linking to it with each link's line, after one sync (`--json`: `{"path","links"}` and `{"path","backlinks"}`); a
  `notes-out-of-date` warning when the server cannot be reached. An agent device is refused.
- Searching the vault (UC-22): above the Notes screen's file tree, a search of the notes' full text, names and
  folders, in any case and with or without accents, each word matching the words it starts, `"quoted words"` a
  phrase. The results take the tree's place, best first, each with the part of its note around a match, the matches
  marked; the arrow keys move through them, and a result opens its note at the matched line. A search nothing
  matches says so. The web version says its results cover only the notes the browser has downloaded.
- Tags (FR-NO-13): `#tags` in the notes' text as Obsidian reads them (not in code, comments or front matter, not
  only digits, nested with `/`), in any case. A tag picked from the vault's tags lists the notes with it, or one
  nested under it, alone or with the words searched; a tag pressed in read mode does the same.
- The note index, the link index widened: with each note's links it keeps its tags and its text, searched through
  SQLite's FTS5 (`unicode61` with accents removed), on the web, the installed apps and the CLI alike. It follows the
  notes as they are saved, renamed, moved, deleted, synced in or changed by other apps.
- The local database's fifth migration, `0004_note_search`: the notes' tags (`note_tag`), their text (`note_text`)
  and its full-text index (`note_search`); the note index is read again from the files after the upgrade.
- `mosaic note search [words...] [--tag <tag>] [--limit <n>]` and `mosaic note tags`: the notes matching, best first,
  with each one's context and line, and the vault's tags with their notes counted, after one sync (`--json`:
  `{"tag","total","results":[{"path","title","context","line"}]}` with matches as offsets, and
  `{"tags":[{"tag","notes"}]}`); a search nothing matches exits 0 with no result. An agent device is refused.
- Adding an attachment (UC-23): Attach a file above the editor, a file dropped onto the text or pasted adds it to
  the vault's attachments folder (`attachments` at the vault's top, or the folder set on the Settings screen for this
  device) under its name, made valid and numbered when taken, and its embed `![[name]]` goes in at the cursor, by the
  shortest link; an image pasted is named `Pasted image YYYYMMDDHHMMSS.png`, as Obsidian names it. PNG, JPEG, GIF,
  WebP, BMP and SVG images and PDFs show inside the note, in live preview and in read mode, from the vault's bytes
  only: images through an address of those bytes in the page, an SVG as a picture that runs no script, PDFs drawn
  page by page by pdf.js, loaded only when a note shows one, with its worker and decoders in the app's build. A link
  to another file opens it with the system: in its app on Windows, Linux and Android, as a download on the web;
  programs, installers and scripts are never started. An attachment syncs as an item of its own, its bytes as they
  are. A file larger than the account's item limit is refused before it is copied, saying the limit: the app reads
  the account's details, the item limit with them, once the device is signed in, and keeps them for offline use. Where
  the limit is not known (a server that does not say it, nothing read yet), the file is copied, stays on the device
  and the sync says so with the limit the server refused it at, and the next one is refused before it is copied.
- `mosaic note attach <note> <file>`: copies the file into the attachments folder, embeds it at the note's end and
  syncs once (`--json`: `{"itemId","path","note","embed","synced"}`). It reads the account's item limit first (or the
  one kept from before, offline): a file larger than it is refused before anything is copied, exit 8
  (`attachment-too-large`) naming the limit. Where the limit is not known, a file the server refuses for its size
  stays on the device and the command exits 8 (`item-too-large`) naming the limit. `mosaic note attachments-folder
<folder>` sets the device's attachments folder. An agent device is refused.
- `mosaic account --json` also says the account's item limit, `storage.itemBytes` (null for no limit, no plan yet,
  or a server that does not say it).
- Pinning a note (UC-24): Pin, beside Rename and Move in the file tree and beside Read on the open note, pins a note,
  and the same action, then Unpin, unpins it. The pinned notes show by name in a Pinned section above the file tree,
  each opening its note, and are marked in the tree; the Today dashboard will list them. A pin is a record that syncs
  to every device as an encrypted item of its own, naming the note by its item, so it follows the note when it is
  renamed, moved or edited anywhere; two devices pinning or unpinning at once end with the latest change on both. A
  note deleted, to the Trash on any device or from the vault folder by another app, loses its pin, and keeps none when
  it comes back.
- `mosaic note pin <note>` and `mosaic note unpin <note>`: sync, pin or unpin the note as asked (a note already so is
  left so) and sync again (`--json`: `{"itemId","path","pinned","changed","synced"}`). `mosaic note pinned` lists the
  pinned notes by name after one sync, removing the pins of notes deleted since (`--json`:
  `{"notes":[{"itemId","path","title"}]}`). An agent device is refused.
- Mermaid diagrams (UC-25): a ` ```mermaid ` code block shows as its diagram, drawn by Pele (`pele` 1.13.0), in
  live preview in place of the block while the cursor is elsewhere, and in read mode. With the cursor in the block,
  its text shows to be edited with the diagram below it, drawn again as the typing pauses; a click on a diagram puts
  the cursor in its block. Invalid text shows the error in the diagram's place, and the rest of the note as usual. The
  diagram is in the theme's colors and is drawn again when the theme switches or follows the system's. It is an image
  of the SVG drawn on the device: nothing in the text runs, links or loads anything, and the diagram is named by its
  `accTitle` or `title` for screen readers. Pele loads with the first diagram shown. The CLI keeps diagrams as the
  text they are.
- Drawings (UC-26): New drawing, in the file tree and on each folder, makes an Excalidraw drawing (`.excalidraw`, in
  Excalidraw's own format, which Excalidraw and Obsidian open as it is), named as a note is. A drawing opens full
  screen on Excalidraw's canvas (`@excalidraw/excalidraw` 0.18.1), from the tree, a link or its preview, in the app's
  theme, and Close goes back to where it was opened from. What is drawn is saved a second after drawing stops, when
  the page is hidden or left and when the canvas closes, and syncs as an encrypted item of its own; when another
  device changed the drawing meanwhile, the canvas shows their change if nothing was drawn here, and otherwise keeps
  this drawing and saves theirs as a conflict copy, saying so. An embed `![[Plan.excalidraw]]` shows the drawing's
  preview in live preview and read mode, in the theme's colors, and opens it when pressed; another device's change
  shows in it. A file that is not a valid drawing is not opened, and never written. Excalidraw, its styles and its
  fonts load with the first drawing or preview, from the app itself: nothing of a drawing loads from outside, and
  Excalidraw's AI and Mermaid tools, web embeds, libraries, collaboration, file loading and export are off. The web
  version caches Excalidraw and its Latin fonts to work offline, and its CJK font (13 MB) as it is used. The Windows,
  Linux and Android apps' content security policy now lets the app read its own files with `fetch`, as Excalidraw does
  to put its fonts in a preview.
- `mosaic drawing create <name> [--folder <folder>]` makes an empty drawing and syncs once (`--json`:
  `{"itemId","path","synced"}`), and `mosaic drawing list` lists the vault's drawings after one sync (`--json`:
  `{"drawings":[{"path","itemId"}]}`). Drawings are drawn in the app. An agent device is refused.
- `mosaic drawing export <drawing> --format png|svg [--output <file>] [--force]` (UC-27) writes a drawing of the vault
  as an image after one sync: Excalidraw's SVG, light, with its fonts written in, or a PNG of it at twice its size
  (`--json`: `{"path","format","output","bytes"}`). The executable draws it itself, with Excalidraw under jsdom and
  resvg, and holds Excalidraw's Latin fonts, their TrueType copies made at build time with Excalidraw's own WOFF2
  decoder, and resvg's WebAssembly: nothing is fetched, and the build fails if the renderer names a CDN. It holds no
  CJK font, so Chinese, Japanese or Korean text is left out of a PNG. An existing file is replaced only with
  `--force` (exit 2, `output-exists`); an invalid drawing exits 4 (`drawing-invalid`). An agent device is refused.
  The renderer is a bundle of its own in the executable, loaded by this command alone, so the others start as fast as
  before. The CLI now depends on jsdom 31.0.1, @excalidraw/excalidraw 0.18.1, React 19.3.1 and @resvg/resvg-wasm
  2.6.2.
- Exporting a diagram or a drawing (UC-27): Export, on a Mermaid diagram drawn in live preview or read mode and on the
  drawing's canvas, saves it as a PNG or an SVG image. A diagram's image is the SVG the note shows, in the theme it
  shows in and on that theme's background, named after the note (`Plan diagram.svg`); its PNG is drawn at twice its
  size. A drawing's are Excalidraw's own, drawn as it is on the canvas, saved or not yet, its fonts in the SVG from the
  app's own copy. The Windows, Linux and Android apps ask where to save it with the system's save dialog; the web
  version downloads it. Save to the vault adds it to the attachments folder instead, as an attachment that syncs,
  under an unused name and within the item limit. An invalid diagram offers no export. The installed apps' capability
  adds the save dialog (`dialog:allow-save`), which lets the app write the one file the User chose.
- Deleting to the Trash (UC-50): Delete beside each file and folder of the tree, on the open note and on the drawing's
  canvas puts it in the Trash at once, with no confirmation, the Trash being the undo; typing or drawing waiting is
  saved first. A folder goes with everything in it at one time (AF-01), as one entry the Trash will restore together
  (UC-51). The file leaves the vault folder for the device's Trash area, a folder of the app's own outside the vault
  (`trash` beside `vault` in the browser's private files, `trash` in the app's data folder on Windows, Linux and
  Android, `trash` in the CLI's data folder), kept by item until the Trash is emptied. Each item uploads marked
  trashed with its deletion time, in its signed revision, and the other devices move their copy to their own Trash
  area; the notes' search, tags and backlinks drop it, links to it lead nowhere, and a pinned note's pin is released.
  The folder a deletion empties stays, as in Obsidian. A change wins over a deletion: a note, drawing or file edited,
  renamed or moved on one device while another deleted it comes back out of every Trash with the change (of a folder
  deleted, only what was changed comes back, in its folder; the rest stays in the Trash), its pin still released, and
  the deleting device says “Plan” came back from the Trash, naming the device that edited it. Typing still waiting in
  a note another device deleted is saved, and brings it back the same way, as are strokes still waiting in a drawing,
  whose canvas stays open and says what brought it back. Two deletions keep the later time, and a
  note restored on one device while renamed in the Trash on another comes back. An open note or drawing another device
  deleted, with nothing waiting to be saved, closes and says which device did. The installed apps' capability lets the app read
  and write `$APPDATA/trash`. The device's database adds `sync_item.base_trashed_at` (migration 0005).
- `mosaic note delete <note>`, `mosaic drawing delete <drawing>`, `mosaic attachment delete <file>` and
  `mosaic folder delete <folder>` (UC-50) move what they name to the Trash and sync once (`--json`:
  `{"kind","path","trashedAt","files","folders","unpinned","synced"}`). An agent device is refused (AF-05).
- Resolving a conflict copy (UC-16): a note, drawing or file with a conflict copy beside it is marked in the file tree,
  and the open note says "Conflict copy from <device>, <date>" for each of its copies. Open side by side shows the copy,
  read-only, beside the note, which stays editable (two panes on a wide screen, a Note / Copy toggle on a narrow one);
  Open the copy edits it as an ordinary note, and Delete the copy moves it to the Trash, after which the mark goes on
  every device. A drawing's canvas lists its copies with the same actions. Which file a copy belongs to is read from
  its name, so copies made by another device or another app count; renaming or moving a file takes its copies along.
- `mosaic note conflicts` (UC-16) lists, after one sync, the notes, drawings and files with conflict copies and their
  copies (`--json`: `{"files":[{"path","kind","copies":[{"path","device","date"}]}]}`); a copy is deleted with
  `mosaic note delete` (`drawing delete`, `attachment delete`).
- Restoring from the Trash (UC-51): Trash, in the header beside Notes, lists every note, drawing, file and folder
  deleted, the latest first, each with its deletion date and the days left before it is purged, 30 days after its
  deletion by the device's calendar ("1 day left", "Last day", and "Purged soon" once the 30 days are over and
  until the purge runs), or says the Trash is empty. A folder deleted with what was in it is one entry, such as
  "Folder with 2 files and 1 folder", restored whole. Restore puts an entry back where it was, with no confirmation,
  making again the folders it was in when they are gone; it uploads untrashed, and every device moves its copy back,
  into the tree, search, tags and backlinks, a note's pin staying released. A file whose name was taken since comes
  back numbered, `Plan 1.md`, and the Trash says so (AF-01). The list follows every sync, so what another device
  deletes or restores shows at once. A restore never reads as an edit made after the deletion on the devices holding
  the item in their Trash: only a change that won over a deletion says so, as `"overruledDeletion": true` in its
  item's encrypted header, which older readers ignore. The device's database adds `sync_item.overruled_deletion`
  (migration 0006).
- `mosaic trash list` and `mosaic trash restore <path or id>` (UC-51) list the Trash after one sync and restore one of
  its entries, then sync once (`--json`:
  `{"entries":[{"id","kind","path","trashedAt","purgeAt","daysLeft","expired","files","folders"}]}` and
  `{"id","kind","from","path","files","folders","renamed","synced"}`). An agent device is refused.
- Deleting permanently (UC-52): each entry of the Trash has Delete permanently, and the Trash has Empty the Trash. Both
  ask first, saying the item, or the folder with what went with it, is deleted from every device and cannot be
  restored. A folder entry goes whole, with the pins released with its notes. The entry leaves the Trash at once; the
  deletion is sent to the server (`DELETE /api/items/{id}`), after uploading the item's Trash change if it had not yet,
  and once done its file leaves the device's Trash area. Offline, it waits among the changes the sync status counts,
  through a restart, and is sent once the connection returns (AF-01). Every other device removes the item when the
  change feed names its deletion, from its Trash, or from its vault folder if it holds the item there with no change
  waiting. A note, drawing or file held out of the Trash with a change to its text, strokes or name not synced yet, the
  open editor's typing and the canvas's strokes still waiting included, is kept instead, when the feed names the
  deletion or the server refuses its upload (410): as a new item, in the same content key, at the same path or a
  numbered name if that path is taken now, uploaded like any new file; the deleted item stays deleted (FR-SY-27). The
  editor or canvas stays open on it, and the notes say “Plan” came back: you changed it after it was deleted. Of a
  folder deleted with its notes, only the changed ones come back, their folder with them. A restoring that reached the
  server first wins instead: the server refuses the deletion, the item comes back, and the Trash says it was restored
  on another device. The device's database adds `sync_item.deleting` (migration 0007), and `sync_item.base_hash`
  (migration 0008), the hash of the body a drawing or file was last synced with, which tells a change of one restored
  here from the restoring alone.
- `mosaic trash delete <path or id>` and `mosaic trash empty` (UC-52) delete permanently, then sync once (`--json`:
  `{"id","kind","path","files","folders","synced","restoredElsewhere"}` and
  `{"entries":[{"id","kind","path"}],"synced","restoredElsewhere"}`). At a terminal they ask first; with `--no-input`,
  or without a terminal, they need `--yes` (exit 2 otherwise), and an answer other than yes deletes nothing
  (`trash-deletion-cancelled`). An unreachable server leaves the deletion waiting with a `sync-pending` warning. An
  agent device is refused (AF-03).
- Purging expired Trash items (UC-53): what the server's daily purge deletes, 30 days after it was put in the Trash,
  leaves every device at its next sync the way a permanent deletion does: from its Trash, or kept as a new item when
  this device changed it out of the Trash without syncing (FR-SY-28). On its last day an entry of the Trash says "Last
  day" (`last day` in `mosaic trash list`), not "Purged today": the purge runs once a day and may take it only the next
  day. In the core, a folder remote can purge its Trash once a day and record the day (UC-53 AF-03); no vault syncs
  through a folder yet, so nothing calls it until UC-56.
- Creating a project (UC-28): Projects in the header lists the vault's projects with their kind, key and open work
  items, and New project creates a normal or an issue project with a name, unique ignoring case, and a key suggested
  from it (1 to 20 lowercase letters, digits and hyphens, unique), each refusal said under its field; the new
  project's board opens with its columns, To do, Doing and Done, or To do, Doing and Closed.
  `mosaic project create --kind normal|issue <name> [--key <key>]` and `mosaic project list` do the same from the CLI
  (exit 2 for a refused name or key, 8 on an agent device). A project gets its own content key, stored on the server
  wrapped by the vault key ahead of its records (`PUT /api/keys/{id}`), so a device given only that project can read it
  later; its columns, Board view and issue counter are encrypted records that sync, of format 1. A project created
  offline waits with its key. A device that receives a project made on another device reads its new key from the server first. Two devices
  offline that give two projects one name or key are settled once both sync: the younger project's is numbered
  (`Work 2`, `work-2`) on every device. A project created by an agent device is rejected by the other devices.
- The migration `0009_content_key_upload` adds the `content_key_upload` table: the projects' content keys made on the
  device and not yet stored on the server, wrapped by the vault key.
- The vault's Inbox (FR-PJ-03): every vault has one, a normal project named Inbox, key `inbox`, with the columns To
  do, Doing and Done and a Board view, listed first in the app and by `mosaic project list`; no project can take its
  name or key. The device that creates the vault makes it, before its first sync; a full device that unlocks, recovers
  or pairs into a vault without one makes it then, in the app after its first sync, in the CLI unless the server holds
  it or the vault, read once, has one (it uploads with the next sync). An agent device never makes it. Its items'
  identifiers and its content key are derived from the vault key, so two devices making it at once, offline or not,
  make the same items, which merge into one Inbox, and the same key: a device whose wrapping of a key the server
  refuses as taken checks that the server's opens to the same key, and goes on. A device that holds an Inbox under
  other identifiers, as once the vault key is replaced (FR-VK-20), makes none.
- Renaming a project (UC-29): Rename in a project's board changes its name, its key, or both, the new name unique
  ignoring case and the key valid and unique as on creation, its own free to it, each refusal said under its field; a
  new key moves the board to the new key's path, here and on another device whose board of the project is open once
  the change syncs. `mosaic project rename <project> [--name <name>] [--key <key>]` does the same from the CLI (exit 2
  for a refused name or key, or a key no project has, 8 on an agent device). Only the fields changed are saved, so two
  devices renaming one project offline keep, for each field, the change made last, and the Inbox's rename wins over
  the records every device made it with. Two projects renamed, or one renamed and one created, offline with one name or
  key are settled as on creation: the project created first keeps it. The old key addresses nothing: every record of a
  project, and later its issues, names it by its identifier. The Inbox can be renamed too, and the name Inbox and the
  key `inbox` stay left to it: no other project takes them (`project-name-reserved`, `project-key-reserved`).
- Managing a board's columns (UC-30): New column on a project's board adds one before its last column, which keeps
  holding what is done, until the board has 8 (AF-01); a column is renamed in its own form, its name unique in the
  board ignoring case (AF-03), reordered by dragging it onto another column or with its Move left and Move right
  buttons, and removed while the board has more than 2 (AF-02), the board asking where its work items go when it holds
  some, the column to its left suggested. `mosaic project column add|rename|move|remove|list` does the same from the
  CLI (exit 2 for a refused name, bound or position, 8 on an agent device). Positions are real numbers, so two devices
  reordering offline keep each one's move; a removed column keeps its record, naming where its work items went, so a
  work item moved into it offline goes there too, or to the first column. A board merged past 8 columns keeps them,
  one left below 2 gets back the column removed last, and two columns given one name keep it for the older, the newer
  numbered. Work items plug into the board through a seam that tasks now fill (UC-32), and issues will.
- Deleting a project (UC-31): Delete in a project's board asks to confirm, and, when the project holds work items,
  where they go: a normal project's tasks to the Inbox or the Trash with it, an issue project's issues and milestones
  to another issue project or the Trash, which is the only way when there is no other issue project. The project goes
  to the Trash with its columns, its views and its issue counter, one entry there, and the Inbox's board opens; its
  name and key are free meanwhile, and restoring it from the Trash brings it back whole, under a numbered name and key
  (`Work 2`, `work-2`) when another project took them. Deleting it permanently, emptying the Trash and the purge take
  the whole entry. The Inbox cannot be deleted. `mosaic project delete <project>`, with `--tasks inbox|trash` or
  `--issues <key>|trash` and `--yes`, does the same from the CLI, asking at a terminal and needing `--yes` and the
  option of the project's kind otherwise (exit 2), and `mosaic trash list|restore|delete|empty` show and handle the
  project's entry (exit 8 for either on an agent device). A project another device changed, or whose column or view
  it changed, before the deletion reached it comes back whole, and the projects list says so, naming that device
  (FR-SY-27); a column added to it offline goes to the Trash with it. Only a full device deletes or restores a project,
  and the other devices reject an agent device's change that would put a project's records in the Trash. Work items
  plug into the deletion through a seam that tasks now fill (UC-32), and issues and milestones will.
- Creating a task (UC-32): New task on a normal project's board opens the task form, with a title, the project it
  goes to (the board's at first, or another normal project, the Inbox among them) and, optionally, a
  Markdown description, start and due dates, a due time, tags, an estimate in Pomodoro sessions, linked notes and
  subtasks; the task shows as a card at the end of the board's first column, with its due date, tags, estimate,
  subtasks done and linked notes (each opening its note), or, in another project, the board says where it went and
  offers to open it; the projects list counts the open ones. Each refusal is said under its field: a
  title empty or over 200 characters, a due time without a due date, an estimate that is not a whole number of 1 or
  more, and a start date after the due date; a linked note that does not exist is offered for creation, then linked.
  An issue project holds issues, not tasks. `mosaic task create <title>` does the same from the CLI, in the project
  `--project` names or the Inbox, with `--description` or `--description-file`, `--start`, `--due`, `--due-time`,
  `--tag`, `--estimate`, `--link` and `--subtask` (exit 2 for a refused detail, a missing note offered at a terminal),
  and `mosaic task list [--project <key>]` lists the tasks. A task is an encrypted record of its project, merged field
  by field, each tag, link and subtask a field of its own, so changes two devices make offline are all kept; a link
  names the note's item, so it follows the note when it is renamed or moved. A removed column moves its tasks, and
  deleting a project moves them to the Inbox's first column under the Inbox's key or puts them in the Trash with it,
  restored with it. An agent device creates tasks only in its projects, and links no notes: the other devices reject
  its task naming a project it was not given.
- Editing a task (UC-33): a task's card opens its detail, where its fields are changed and saved with the same
  refusals as creating one, only the fields changed written, so what another device changed meanwhile in other fields
  stays; its subtasks are ticked, added, renamed, moved and removed, and its linked notes opened, added (a missing one
  offered for creation) and removed. Picking another normal project moves the task to the end of that board's first
  column, open again if it was done, under that project's key; when two devices move one task offline, the later move
  wins and the key follows it. Delete puts the task in the Trash on its own, listed under its title and project:
  restored, it goes back to its column, to the first column when that is gone, or to the Inbox when its project is in
  the Trash or gone; a change another device made after it was deleted brings it back, which the board says. The CLI
  gains `mosaic task show <task>`, `mosaic task edit <task>` (`--title`, `--description` or `--description-file`,
  `--start`/`--no-start`, `--due`/`--no-due`, `--due-time`/`--no-due-time`, `--add-tag`, `--remove-tag`,
  `--estimate`/`--no-estimate`, `--link`, `--unlink`, `--project`), `mosaic task subtask` (`add`, `check`,
  `uncheck`, `rename`, `move`, `remove`) and `mosaic task delete <task>`, a task given by its id or the start of it,
  which `mosaic task list` now shows first on each line; `mosaic trash` lists, restores and deletes tasks. An agent device edits its projects'
  tasks and moves them between its projects only; it deletes no task and links no note, and the other devices reject
  its change that would.
- Moving a task across columns (UC-34): a task's card is dragged onto another column or card, or moved with Alt and
  the arrow keys from its focused title, each move said on the board; it takes a position between its new neighbours,
  the column numbered again only when there is no room. A task entering the board's last column is done, its card
  ticked and struck through, and one leaving it is open again; ticking a card moves it to the end of the last column,
  unticking it to the end of the first. A column moved or removed so that another is last now makes that column's tasks
  done and reopens the old last column's, and a full device settles after each sync any task two devices' changes
  left done out of the last column or open in it, at a completion time every device reads the same. The CLI gains
  `mosaic task move <task> [--column <name>] [--to <n>]`, `mosaic task done <task>` and `mosaic task reopen <task>`.
  An agent device moves its projects' tasks.
- Repeating tasks (UC-35): the task dialog's Repeat setting makes a task repeat every week on chosen days, every month
  on a day (the last day of a month without it), every N days, weeks or months, or N days after it is completed, and
  Stop repeating ends it, the task and its due date staying. A task without a due date gets the first day the rule
  allows from today, today included; a rule with no day of the week, or a number below 1, is refused saying why. A
  repeating task's card shows a sign naming its rule. The rule is one field of the task's record, so two devices
  setting rules offline keep the later one whole. The CLI gains `mosaic task repeat <task>` with `--weekdays`,
  `--day-of-month`, `--every` and `--unit`, `--after-completion` or `--stop`, and `mosaic task show` says the rule. An
  agent device makes its projects' tasks repeat.
- Completing a repeating task (UC-36): a repeating task made done, ticked, moved into the last column, or in a column
  made last, gets its next occurrence at the end of the board's first column, with its title, description, tags,
  estimate, links, subtasks unticked, due time and rule. Its due date is the next one the schedule allows after the
  due date, stepped on to today or later when the task was overdue, or the completion date plus the days after
  completion; its start date moves as far. Every N months keeps the day of the month the rule started on, so the 31st
  falls on a shorter month's last day and comes back after it. One open occurrence at a time: a done occurrence
  reopened and done again makes no second one, and neither do two devices completing it offline, which make the same
  occurrence; one deleted is not made again. Reopening a completed occurrence leaves its next one as it is. The board
  says when the next one is due, and `mosaic task done` and `mosaic task move` say it too (`--json`: `next`). An
  agent device makes it in its project, without links, which it cannot read.
- Turning a checklist line into a task (UC-37): in a note, an unticked checklist line (`- [ ] Buy paint`, with `-`, `*`,
  `+` or a number) offers Make a task beside it, in live preview and in read mode, and Ctrl+Shift+Enter makes one of the
  line at the cursor. The task form opens with the line's text as the title, the note linked and the Inbox picked, or
  another normal project; a text over 200 characters puts its first 200 in the title and the rest in the description,
  and says so. Once the task is made, at the end of the project's first column, the line becomes a link to it,
  `- [Buy paint](mosaic://task/<id>)`, keeping its indentation and list marker, and the note is saved. When the note
  changed meanwhile, the line is found again by its text; when it is gone or no longer one line, the note is left as
  it is, which is said. Lines in code, ticked lines and empty ones offer nothing, and checklist lines never show in a
  project's views. Following a link to a task, in a note or as a `mosaic://task/<id>` link to the installed apps, opens
  its board with the task; one in the Trash or gone says so. The CLI gains `mosaic task from-line <note> <line>
[--project <key>]`, which an agent device cannot use.
- The Today dashboard (UC-38): once the vault is unlocked, the app opens on it. It lists the open tasks due today or
  overdue from every project, the Inbox included, overdue first and marked "Overdue", the oldest first, then today's
  by due time, each opening its board with the task; when nothing is due it says the day is clear. Below them come the
  pinned notes, the 8 notes changed most recently on any device, a New note action, links to the boards and to the
  drawings, and the version, server and data status the home screen showed. The lists follow the other devices' changes
  as they sync, and move to the new day at midnight, or when the app shows again after it. The CLI gains
  `mosaic today [--json]`, which prints the same lists after one sync; on an agent device its notes lists are null. Each
  revision now carries the time its content or name last changed, encrypted with it, so every device orders the
  recent notes the same way; revisions made before keep the time this device received them.
- Planning a work item for today (UC-39): an open task is added to today from its dialog, from a compact action on
  its card, reached by keyboard, or from the dashboard's suggestions, and removed the same ways; nothing is offered
  for a done task or one due today or overdue. The dashboard lists the planned tasks after the due ones, until done,
  the oldest plan first, an earlier day's said ("planned Dec 7"), a task both due and planned once among the due; and
  suggests up to 8 open tasks, those started first, then those due within 7 days, each saying why, after the
  clear-day message on a clear day. The plan syncs to every device as a field of the task, and two devices planning
  and unplanning it offline keep the later change; a repeating task's next occurrence is not planned. The CLI gains
  `mosaic today add <task>` and `mosaic today remove <task>`, `mosaic today --json` the keys `planned` and
  `suggestions`, and every task's JSON `plannedFor`; `mosaic task show` says the plan.
- Browsing the calendar (UC-40): the calendar (`/calendar`), linked from the dashboard, shows by month (weeks from
  Monday), week, day or agenda (the days with entries from the first day shown through the next 30) the tasks with a
  due date, from every project, the Inbox included, on that date: at their due time in the week and day views, in
  the all-day row without one. Done ones stay, muted, struck through and ticked. Each says its kind, title, project,
  time and done state to screen readers; a day with more than 3 in the month shows 2 and "+N more", which opens the
  day. Previous, next and Today move between periods, the view and the day stay in the address
  (`/calendar?view=week&date=2026-12-09`) through a reload and the history, and the arrow keys, Home, End, Page Up and
  Page Down move between days, Enter opening one. Following a task opens it in its dialog on its board. The calendar
  follows the other devices' changes as they sync and moves to the new day at midnight. The CLI gains
  `mosaic calendar [--from <date>] [--to <date>] [--json]`, today through the next 7 days by default, each entry with
  its `kind`; an agent device is refused, the calendar being a full device's.
- Managing events (UC-41): New event on the calendar, a day's empty space in the month or a time slot in the week and
  day views opens the event's dialog: a title, a start and an end or All day, a place, notes, reminders and a repeat
  (every N days, weeks on chosen days, months or years, ending never, on a day or after up to 999 times). Events sync
  encrypted and merge field by field; a repeat is an iCalendar rule kept with the time zone that set it, so its time
  stays across daylight saving changes, and a rule from another app is kept and shown as "Custom repeat". Each
  occurrence of a repeating event shows on its day in the event color, and opens the event's dialog, where saving or
  deleting asks "this occurrence or the whole series": one occurrence is changed on its own or skipped, the whole series
  changed, its changed and skipped occurrences moving with it when it moves, or put in the Trash, as its own entry,
  restored or deleted permanently there. Reminders are scheduled with
  the system on Android, and notified on the desktop and web while Mosaic is open, those missed in the last 15 minutes
  at start; each device notifies each once, and the browser asks its permission when a first reminder is set. The CLI
  gains `mosaic event add|edit|delete|show`, with the form's options as flags and `--occurrence` with `--this` or
  `--series`; `mosaic calendar` lists the events' occurrences (`kind` `event`), and `mosaic trash` the deleted events.
- Rescheduling a work item on the calendar (UC-42): a work item is dragged onto another day, in the month, a column of
  the week or the day (its time slots and all-day row included) or a day of the agenda, or moved by Alt and the arrow
  keys while focused, a day left and right and a week up and down, keeping the focus; its due date becomes that day,
  its due time stays and its start date moves by as many days, and the calendar says where it went. Done ones move
  too. It saves and syncs like any edit, so another device shows it there live and a change to another field merges.
  A repeating task's occurrence moves alone: its rule, and the day every N months keeps, stay as they are, and the
  occurrence remembers the day its rule gave it, so its next occurrence is the first the rule allows after both that
  day and the day it was moved to (every 3 days moved a day later stays on its 3-day grid; a Monday task moved to
  Wednesday comes back the next Monday). A due date changed in the task's form still moves the whole series, as
  before. Events do not move by dragging: they are changed in their dialog. `mosaic task reschedule <task> <date>`
  does the same as a drag (`--json`: `{"task","from","changed","synced"}`); a task without a due date exits 2
  (`task-not-due`).
- Subscribing to a calendar (UC-43): Subscribed calendars, on the calendar, lists the account's subscribed calendars
  with when this device last refreshed each, refreshes them, and subscribes to another by its name, its private
  iCalendar address (https or http) and a color of a palette of 8, the first unused preselected. The calendar is
  fetched and read before it is saved: an address that cannot be reached, answers an error, redirects more than 3
  times, is larger than 10 MB, takes longer than 20 seconds or is not a calendar saves nothing, saying why. The
  subscription syncs encrypted, so every device of the account shows it; each device fetches the feed itself and keeps
  it in its own records, never synced, cleared at sign-out. Its events, repeating ones, exceptions, moved occurrences,
  all-day ones and time zones included, show on the calendar read-only, in their calendar's color and named as a
  subscribed event of it; opening one shows its title, times, place, description as plain text and calendar, and
  nothing edits, deletes or moves it. Each device refreshes the feeds when the app starts, every 30 minutes while it is
  open (not in the background on Android) and on Refresh; a refresh that fails keeps the events fetched before, marked,
  and the calendar says they may be out of date since the last refresh. The installed apps fetch feeds directly; the
  web version fetches them through the server (mosaic-api's `POST /api/calendar-feed`), and says first that the server
  sees the calendar on its way. The CLI gains
  `mosaic calendar subscribe --name <name> --address <url> [--color <color>]`,
  `mosaic calendar subscriptions [--show-address]` (the address is printed only when asked) and
  `mosaic calendar refresh [<subscription>]`, fetching directly; `mosaic calendar` refreshes the feeds older than 30
  minutes first and lists the events (`kind` `subscribed-event`, with `subscription` `{"id","name"}`). An agent device
  is refused (exit 8).
- Removing a subscription (UC-44): Subscribed calendars has a Remove for each calendar, which asks first, naming it;
  cancelling changes nothing. A removed subscription is deleted at once, never kept in the Trash nor restorable, and
  its events leave the calendar at once, with this device's copy of its feed. Every other device drops it and its
  copy of the feed once sync brings the removal, which wins over a rename or color change it had not synced yet; a
  refresh in flight for it caches nothing. The CLI gains `mosaic calendar unsubscribe <subscription> [--yes]`
  (`--json`: `{"subscription","synced"}`; exit 2 without `--yes` when nobody can be asked, or for an unknown
  subscription; exit 8 on an agent device), and `mosaic sync` deletes the copies of the feeds of subscriptions it
  removed.
- Starting a Pomodoro session (UC-45): Focus beside the dashboard's heading starts a 25-minute focus session in one
  press, and ▶ on each task it lists, due or planned for today or suggested, starts one for it; the dashboard links to
  the Pomodoro view, which does the same for the tasks due or planned. The session is a synced, encrypted item, so every device shows it, counting down from its end time on
  its own clock. With a session on, starting another asks first, and only a yes stops it. When two devices started one
  offline, the later start is kept everywhere and the device whose session was stopped says so, naming the other
  device. The end is notified as reminders are: scheduled with the system on Android, while Mosaic is open on the
  desktop and web, where the permission is asked within the press and the countdown shows without it. The CLI gains
  `mosaic focus` and `mosaic focus start [<task>] [--yes]` (`--json`: `{"session"}` and
  `{"session","stopped","synced"}`; exit 2 without `--yes` when nobody can be asked; exit 8 on an agent device), and
  `mosaic today` reports the session on (`focus`). The CLI never notifies.
- Pausing, resuming and stopping a Pomodoro session (UC-46): the session on has Pause, or Resume once paused, and Stop,
  on the dashboard and the Pomodoro view. A pause keeps the time left, a resume counts down again from it to a new end,
  and a stop ends the session without counting it as done. Every device shows the change after its next sync, live or
  once back online, and cancels or plans its notification of the end to match; when two devices change the session at
  once, the later change wins everywhere. The CLI gains `mosaic focus pause`, `mosaic focus resume` and
  `mosaic focus stop` (`--json`: `{"session","synced"}`; exit 2 with no session on, a pause of a paused session or a
  resume of a running one; exit 8 on an agent device).
- Finishing a Pomodoro session (UC-47): at a session's end, the first device to see it marks it completed, and one
  opened later completes a session whose end passed while none ran; two devices completing it at once agree. A
  completed focus session for a task counts toward its estimate: the task's card and detail show "1 of 2 sessions",
  above the estimate once past it. Then the dashboard and the Pomodoro view offer a short break, or a long one after 4
  focus sessions completed the same day since the last long break, and after a break the next focus session, to start
  or skip on that device; a break's end rings as a session's does. The CLI marks completed a session whose end has
  passed when it syncs, `mosaic focus` reports it, what comes next and the task's count (`--json`:
  `{"session","completed","offer"}`), `mosaic focus break [--short|--long] [--yes]` starts a break (`--json`:
  `{"session","stopped","synced"}`; exit 2 with a session on and nobody to ask, or both flags; exit 8 on an agent
  device), and `mosaic task show` gives the count beside the estimate (`focusSessions`).
- Reviewing the focus history (UC-48): the Pomodoro view links to the focus history, which sums the completed focus
  sessions of this week, today, this month (each stepping back and forward) or a range of days, per day, per project
  and per work item, with the total, in tables. Each session counts the length it started with, never its pauses; a
  period without any says so, a work item in the Trash is marked, and one deleted for good shows as "Deleted work
  item". The CLI gains `mosaic focus history [--today|--week|--month|--from <date> --to <date>]` (`--json`:
  `{"period","totalSeconds","sessions","days","projects","workItems"}`; exit 2 for periods that do not go together or
  a range ending before it starts; exit 8 on an agent device).
- Adjusting the Pomodoro settings (UC-49): the Pomodoro view links to the Pomodoro settings, where the focus length,
  the short and long breaks and the sessions before a long break, 25, 5, 15 and 4 until changed, are changed for the
  vault. Each is a whole number from 1 to 240 minutes of focus, 120 for each break and 12 sessions; another is refused,
  saying why, and nothing is saved. They sync to every device and apply from the next session started there; a
  session on keeps its end. The CLI gains `mosaic focus settings`, which shows them, and with `--focus`,
  `--short-break`, `--long-break` or `--sessions` changes those values (`--json`: `{"settings","changed","synced"}`;
  exit 2 for a value out of its range; exit 8 on an agent device).
- Creating an issue (UC-61): New issue on an issue project's board, or an issue project picked in any task form,
  opens the issue form, a task's details with labels and a due time. The issue is saved as a draft and
  numbered on its first sync, through its project's issue counter on the server, which is uploaded on condition that
  no other device took the number first; then it is uploaded with its number. Numbers only grow and are never given
  twice, even for issues made offline on two devices. Cards and the detail show `#12`, or "Draft — no number yet", the
  dashboard `app#12`. A checklist line turned into a work item in an issue project makes an issue. The CLI gains
  `mosaic issue create <project-key> --title <title>` with a task's options (`--label`, `--note`, `--due-time`,
  `--draft`), which syncs and reports `app#12` (`--json`: `{"created","workItem","draft","synced"}`); unreachable, it
  fails with exit 6 and creates nothing, unless `--draft` keeps the draft; in a normal project it creates a task and
  says so. Every task's JSON gains `kind`, `number` and `reference`. Milestones come with UC-65.
- Editing an issue (UC-62): its detail changes every detail an issue has, a task's, its due time included, and moves
  it to another issue project, at the end of that board's first column, where it is a draft until its next sync
  numbers it; the old project never gives its old number again. Offline, the other devices show it in its old project,
  numbered, until then, and their changes meanwhile merge with the move; each change is an entry of its history. The
  CLI gains `mosaic issue show <issue>`,
  `mosaic issue edit <issue>`, with `task edit`'s options, `--add-label`, `--remove-label` and `--project <key>`
  (`--json`: `{"issue","movedFrom","synced"}`, `movedFrom.reference` the old `app#12`), and `mosaic issue subtask`
  with `add`, `check`, `uncheck`, `rename`, `move` and `remove`, an issue named `app#12` or by its id
  (`issue-not-found`, `issue-project-not-issue`: exit 2). An agent device moving an issue to a project it was not
  given is refused, naming the rule (exit 8). Setting a milestone comes with UC-65.
- Closing and reopening an issue (UC-63): its card says whether it is open or closed, as completed or as not planned,
  with Close or Reopen, instead of a Done box, and its detail closes it either way, reopens it or changes the reason.
  Closing moves it to the end of the last column, reopening to the end of the first, its number kept; any move into
  the last column closes it as completed and any move out reopens it. A sync settles what two devices did at once so
  that an issue is closed, with a reason, exactly while in the last column. The CLI gains `mosaic issue close <issue>
[--not-planned]` and `mosaic issue reopen <issue>` (`--json`: `{"issue","action","changed","from","synced"}`);
  `issue show` and `task list` show its state, `task done` closes an issue as completed, and every task's JSON gains
  `closeReason`. The calendar, in the app and in `mosaic calendar` (whose JSON gains `closeReason`), shows a closed
  issue as closed with its reason, never done, and adding a closed issue to today says it is closed. A milestone's
  progress comes with UC-65.
- Commenting on an issue (UC-64): an issue's detail shows its thread, in order, each comment with its device, an agent
  device's said so, its time, whether it was edited and its Markdown rendered, and writes, edits and deletes comments,
  a deletion once confirmed; an empty or too long comment is refused under the box. A comment is a record of its own,
  encrypted with its issue's project key; each change is an entry of the history, which now names the issue of an entry
  about a comment. A deleted comment is emptied and marked deleted, never deleted on the server: it leaves every
  device's thread, cannot be edited or restored, and wins over an edit made meanwhile; its text stays in the history.
  An agent device edits and deletes only its own comments, and other devices reject one that changes another device's.
  The CLI gains `mosaic issue comment <issue> <body>` (or `--body-file`, `--stdin`; `--json`:
  `{"issue","comment","synced"}`), `mosaic issue comments <issue>` (`{"issue","comments"}`), and
  `mosaic issue comment edit <comment>` (`{"comment","changed","synced"}`) and `delete <comment>`
  (`{"comment","synced"}`), which asks at a terminal and needs `--yes` otherwise; an agent device's change to another
  device's comment exits 8.
- Managing milestones (UC-65): an issue project's board leads to its milestones, each with its state, due date,
  Markdown description and progress, closed issues of all its issues, or "No issues"; they are created, edited,
  closed and reopened whatever their issues, a title another milestone of the project has, ignoring case, refused under
  the field, and deleted to the Trash once confirmed, cleared from their issues, and restored on none of them. A
  milestone is a record of its own in the issue project, encrypted with its key, with its history; two devices that made
  one title offline keep both, the newer numbered. The issue form and an issue's detail pick its milestone among its
  project's open ones, its card shows it, and an issue moved to another project leaves it behind. A project's deletion
  moves or trashes its milestones with its issues. The dashboard lists the open milestones due today or overdue with
  their open issues. An agent device manages its projects' milestones but cannot delete one, and other devices reject
  an agent device's deletion. The CLI gains `mosaic milestone list|create|edit|close|reopen|delete <project>`, with
  `--json`, `--milestone` and `--no-milestone` on `mosaic issue create` and `edit`, milestones in `mosaic trash` and a
  `milestones` key in `mosaic today --json`. Restoring a task or an issue from the Trash now records a history entry.
- Managing a project's views (UC-66): a project has 1 to 20 views, each a list, a table, a board or a roadmap with its
  own filters (state, column, tags or labels, milestone, start and due date ranges, text), sorting and grouping, all
  showing the same work items. The project screen picks them from a group of buttons and adds (not at 20), renames,
  retypes, keeping the settings, and deletes them once confirmed (not the last one); View settings sets the filters,
  sorting and grouping. A board view keeps its columns and sorts the cards in each, moves landing beside the card shown
  next to them; a table shows a row of its fields per work item, and a roadmap draws them on a timeline (UC-68). Each
  device opens a project on the view it showed last, never synced. Views are the project's records, with their history;
  offline changes are settled as board columns are, the newer of two names numbered. An agent device manages its
  projects' views but cannot delete one, and other devices reject an agent device's deletion. The CLI gains
  `mosaic view list|add|rename|type|edit|show|delete <project>`, with `--json` and a `--filter` syntax.
- Working in a table (UC-67): a table view's Table columns picks its fields and their order, kept on the view and
  synced. The table is a grid worked by keyboard alone (arrow keys, Home, End, Enter or F2 to edit, Enter or Tab to
  save, Escape to give up), its column and row headers named to screen readers. The title, dates and due time, column,
  tags or labels, an issue's milestone and the estimate are edited in their cells, each save the same edit as the work
  item's detail, or the board's move for the column, so a task moved to the last column is done and an issue closed; a
  refused value keeps the old one and says why, linked to the cell. A task's State cell is its Done box, ticked or
  unticked with Space to complete it or reopen it, and an issue's closes it as completed or not planned, changes its
  reason or reopens it, each change said as the board says a move. A column's header sorts or filters the view by it,
  the view keeping it. A row being edited stays put and keeps what is typed when a sync arrives; once saved, the focus
  follows the row, or goes to the next one when it leaves the view.
- Planning on a roadmap (UC-68): a roadmap view is a timeline of days with a line at today, a work item with a start and
  a due date a bar, one due only a point (one with a start only a point at its start), and an issue project's
  milestones markers with their issues under them, then those of no milestone; the undated ones are listed beside it.
  A bar is dragged to move it, its ends to change one date, a point's start handle to give it a start, a marker to
  change its milestone's due date, and an undated item onto a day to start there, due one zoom unit later less a day;
  an end stops at the other. Each change keeps the due time and is the work item's, or milestone's, own edit, with its
  history, a repeating task's rule following; a refusal puts the shape back and says why. The timeline zooms in weeks,
  months or quarters by buttons, keys and Ctrl with the wheel, each device keeping a roadmap's zoom and place, and all
  of it works by keyboard alone, as a grid whose shapes a screen reader names.
- Restoring an issue from the Trash (UC-51 AF-04, AF-05): it goes back to its issue project, never to the Inbox. Its
  issue project in the Trash comes back with it, and the issue keeps its number; its project gone for good, the Trash
  asks for the issue project it goes into, where the next sync numbers it, and with no issue project left it says so
  and restores nothing. `mosaic trash restore` takes `--project <issue-project-key>` for such an issue and fails naming
  it without (exit 2, `issue-project-needed`); `trash list` and the restore report say which case applies.
- The Today dashboard's New task, which opens the task form for the Inbox, any other project pickable (UC-32).
- The history of tasks, issues, projects and views (FR-HI-01): every change made on a device is an entry of its own,
  naming the device, the time and each changed field's old and new values, signed by the device and encrypted with
  the item's content key, synced and never changed. A device rejects, and counts among the rejected changes, an entry
  not signed by the device it names, or by a device not of the vault, and an agent device's entry about a project.
- Reviewing and undoing an item's history (UC-69): a task's or an issue's detail, a milestone, a project's board and a
  view open a History panel listing their changes newest first, 50 at a time, each with its device (an agent device
  marked, a removed one named so), its time and each changed field's old and new values in words, an issue's with its
  comments' changes; a device of the device list opens its changes across the vault, each naming its item. On a full
  device each change has an Undo, which makes the opposite change through the item's own checks, history and sync,
  recorded as an entry naming the one it undoes, itself undoable: undoing a creation deletes the item, once confirmed,
  undoing a deletion restores it as the Trash does, and a comment's deletion, edit and writing are undone too. A field
  changed since is named with its value now and the one restored, and restored only when asked (AF-01); a value the
  item no longer allows is refused with its reason. In the CLI, `mosaic history task|issue|milestone|project|view`
  and `mosaic history device` list the same, each entry with its id, and `mosaic history undo <entry-id>` undoes one,
  exiting 8 naming the fields changed since unless `--anyway`, and refusing an agent device (exit 8). Deleting a task,
  an issue or a project to the Trash is now an entry of its history.
- History entries older than a year are listed nowhere, and the full devices remove them from the server as they sync;
  an item deleted permanently, or purged from the Trash, takes its history with it, an issue its comments and theirs.
- Choosing where to keep the data (UC-54): a device that opens with no vault asks where to keep it: on this device
  only, a folder on this computer, Dropbox, OneDrive (those three come later) or a Mosaic server, whose address is
  checked to answer as Mosaic before the app goes on to sign in (AF-03). On this device only there is no account and no
  passphrase: the vault opens on the Today dashboard with its Inbox and every feature, issues numbered on the device,
  and the header says it does not sync; the web version warns first that clearing the site's data deletes it (AF-01).
  The Windows and Linux apps let you pick the vault folder, `Documents/Mosaic` or another one they can read and write
  (AF-02), and Android a folder through the system's picker. The settings show where the data is kept; changing it
  comes later (AF-04). Devices signed in before keep their server and are not asked. The CLI's `mosaic init` asks the
  same, or takes `--keep device|server` and `--server <url>`.
- Picking up outside changes (UC-17): the Windows, Linux and Android apps compare their vault folder with the index
  when they start, when the vault is unlocked and when they come back to the foreground, and the CLI before every
  command that reads or writes notes or files and `mosaic sync`. Files another app added, changed, moved or deleted
  become new items, new revisions, renames with their links followed, or Trash entries, indexed and synced (never on a
  vault kept on the device); dot-prefixed paths are left out. A note open in the editor takes a change in as another
  device's. Files that cannot be read are listed in the sync region and in `mosaic sync status`; a vault folder gone,
  unreadable or no longer permitted deletes nothing and is asked for again. Settings rebuilds the index with its
  progress announced, and the CLI with `mosaic index rebuild`.
- Moving the vault to another remote (UC-55): Settings › Where the data is kept › Change where the data is kept, and
  `mosaic move --keep device|server [--server <url>]`, move a vault kept on the device to a Mosaic server, or a vault on
  a server to another server or to this device alone; Dropbox, OneDrive and a folder come later. The server is checked
  and signed in to (or registered on with an invitation); an account holding a vault, a quota or an item limit too
  small, stop the move before anything is sent. A vault kept on the device gets a passphrase and a recovery key around
  the keys it has; a server's keys and device list are copied as they are. Every item goes up with its progress as
  "n of m", the remote left records the move, and the app or the CLI keeps the new answer. An interrupted move goes on
  at the next start; cancelling says what stays on the new remote. A move never deletes the vault on the remote it
  left. The other devices stop syncing at once and say where the vault went: they sign in there and join it (with the
  keys they hold when those open it there), or, moved to one device, keep a copy of their own or remove it. The CLI
  follows with `mosaic move follow`, and shows or cancels a move with `mosaic move status` and `mosaic move cancel`.
- The CLI's exit status 10 (`vault-moved`): the vault was moved to another remote, and the message says where, so a
  script tells a moved vault apart from a refusal.
- Former devices (UC-55): a vault moved to a server keeps the history entries and comments its old devices signed,
  named "<name> (before the move)".
- Syncing through a folder on this computer (UC-56): the Windows and Linux apps' first-open question and
  `mosaic init --keep folder --folder <path>` keep the vault, encrypted, in a folder apart from the vault folder,
  creating it in an empty folder or joining the one there, with no account. The app watches the folder and the CLI
  syncs at each command. Writes take a short lock in the folder (stale after 30 seconds, waited for up to about a
  minute, then the sync fails naming the program holding it); revision files are named `<number>-<128 random bits>`,
  so an older file put back is refused as a rollback; a folder that is gone, unreadable or no longer holding the vault
  fails the sync with the reason and deletes nothing here. Devices join with the passphrase or by pairing through the
  folder, the app and the CLI each adding the other, every device checking the folder's signed device list; the
  `mosaic device list` and `remove` commands and the app's devices screen work through it. A folder is a move's source and target
  (`mosaic move --keep folder --folder <path>`, Settings › Where the data is kept), and a device follows a move into
  a folder. The CLI's exit statuses: 3 (`kept-in-folder`) for a command that needs an account, 2
  (`remote-folder-overlaps-vault`), 8 (`remote-folder-not-empty`, `remote-device-list-untrusted`) and 6
  (`remote-folder-locked`).
- Syncing through Dropbox (UC-57): the web version, the Windows, Linux and Android apps and the CLI keep the vault,
  encrypted, in Mosaic's own folder in your Dropbox, with no Mosaic account: chosen at first open
  (`mosaic init --keep dropbox`) or moved there (Settings › Where the data is kept, `mosaic move --keep dropbox`).
  Dropbox is connected with OAuth and PKCE in the browser (the web version through `/dropbox/callback`, the installed
  apps through the system browser and `http://127.0.0.1:53917/`), and in the CLI by pasting the code Dropbox shows;
  the tokens stay in secure storage. The vault is laid out as in a folder, every write under a lock created with
  Dropbox's `add` mode and every revision a new file, so concurrent writers never lose a change. Changes reach the
  other devices in under 5 seconds through Dropbox's change feed; the CLI syncs at each command. Devices join with the
  passphrase or by pairing; Dropbox is a move's source and target. A rate limit shows "Sync delayed" and waits as long
  as Dropbox asks; an expired access is refreshed silently, a revoked one asks to connect Dropbox again; Settings ›
  Disconnect Dropbox and `mosaic dropbox disconnect` revoke the access and keep the vault on the device; a full
  Dropbox says so. Changes wait on the device in each case. The CLI's exit statuses: 6 (`drive-rate-limited`), 7
  (`drive-signed-out`, `drive-not-connected`), 8 (`drive-full`, `dropbox-sign-in-failed`), 3
  (`dropbox-not-configured`, `kept-in-dropbox`) and 2 (`dropbox-code-needed`). Builds name Mosaic's Dropbox app with
  `VITE_DROPBOX_APP_KEY`; without it, Dropbox says it is not configured in this build.
- Replacing the keys after removing a device (UC-59), on a server, a folder and Dropbox, in the app and the CLI: an
  agent device's projects' keys are replaced at once; a full device's vault key and every content key after the vault
  passphrase, with a new recovery key shown once, nothing sent until it is saved. The items are re-encrypted ("n of
  m"), keeping their change times and history, and the old keys retired once unused; a revision the devices rejected
  under an old key gives way to the version they kept, or goes when none was ever accepted. One device replaces them at
  a time; one interrupted or offline goes on where it stopped; the other devices take the new keys at their next sync.
  The app offers it after a removal and in a notice while keys are due (Replace the keys), then offers the passphrase
  change and reminds of the account password. The CLI's `mosaic device remove` replaces them (`--passphrase-stdin`,
  the recovery key in the result with `--yes`), `mosaic keys replace` replaces keys still due, and `mosaic sync`
  replaces an agent device's. Exit statuses: 8 (`key-replacement-held`, `content-keys-changed`,
  `vault-key-version-changed`), 6 (`key-replacement-paused`).
- Changing an agent device's projects (UC-60), on a server, a folder and Dropbox, from an unlocked full device: in
  the app, Account › Devices › Change projects, the agent device's projects shown by name; in the CLI,
  `mosaic device projects <id> --add <project> --remove <project>`. A project given is sealed to the agent alone and
  read whole at its next sync, older items too; a project taken away is no longer sent to it, and its key is replaced
  at once for the devices that keep it ("n of m"). The agent drops the project at its next sync, says once that its
  unsent changes there are lost, and refuses to work in it. Taking its last project offers to remove the device
  instead. Exit statuses: 8 (`agent-last-project`, `project-key-replaced`, `full-device-has-no-projects`), 1
  (`agent-projects-cancelled`). `mosaic device list --json` gains `projectNames`.
- Every CLI command's help gives the shape of its `--json` result and of its errors, and examples, the commands that
  hold others and the CLI itself included; `mosaic help <command> <subcommand>` gives a subcommand's help, where it
  gave its command's (UC-70).
- A CLI read's `--json` result says whether it answered from this device's data because the remote could not be
  reached: `"outOfDate":true`, with the warning on stderr as before, `false` when the sync finished (UC-70 AF-05).
- `mosaic init` joins the vault once it keeps where the data is (UC-70 step 2): with a pairing code (`--pair-code`,
  `--name`) as a full or agent device, or with the vault passphrase as a full device (`--passphrase-stdin`, and
  through a server `--email`, `--password-stdin`, `--code`, `--recovery-code`, the password and the passphrase on two
  lines of standard input); at a terminal it asks how. Its `--json` result says `joined`, with the pairing, sign-in
  and unlock reports when it joined.
- The CLI does what the app does (FR-CL-02, UC-70): `mosaic register` registers with an invitation, its code or
  link, a name, an email and a password from standard input, the privacy notice accepted with
  `--accept-privacy-notice` (UC-01); `mosaic issue list` lists a project's issues, open, closed or all, and
  `mosaic issue delete` moves one to the Trash; `mosaic note list` lists the notes by path and `mosaic note show`
  prints one's text; `mosaic drawing rename|move` and `mosaic attachment rename|move` rename and move drawings and
  files, their embeds and links following.
- `mosaic diagram list <note>` lists a note's Mermaid diagrams, and `mosaic diagram export <note> --format
png|svg|mmd` writes one on this computer: its source, or its image as the app exports it, drawn inside the
  executable by the same renderer as the app's, which moved to the core (`@mosaic/core/diagrams`) for it (UC-27,
  FR-DG-07, UC-70).
- The README says how to install the CLI from a release's files, what it leaves to the app, and its known gap.
- A CLI sign-in challenged for a second factor without a terminal, and without `--code` or `--recovery-code`, waits on
  the device for its code (UC-02 AF-01, UC-70): its challenge is kept in the keychain or the key file and it exits 2
  (`two-factor-code-needed`); `mosaic sign-in --code` or `--recovery-code` alone answers it, an emailed code included,
  and `mosaic sign-in --resend-code` emails a new one. An expired or replaced one exits 8 (`sign-in-ended`). Each
  sign-in emails a new code and retires the one before, so the emailed code could be used at a terminal only.
- Reading the plans and policies (UC-71, FR-BL-13): Account › Plans shows the server's plans, Sync, Sync Plus and
  Sync Pro, with their storage, largest item and monthly and yearly prices in every currency the server sells them in
  (US dollars and Brazilian reais), read without a session from `GET /api/server`; a server without payments shows its limits instead (AF-01), and one that cannot be
  reached says the plans cannot be shown now (AF-02). `mosaic plans [--json]` does the same at a terminal, exiting 6
  when the server cannot be reached. The public pages, features, prices, terms, refund policy and privacy, have their
  content, written at build time from the app's components as static HTML that needs no JavaScript, linked to one
  another and from the sign-in and account screens; the terms, refund policy and privacy notice carry a note that the
  owner's full text replaces them. The plans' figures have one source in the core, tested against the requirements.
  The web host also serves the three pages the checkout and the customer area send a buyer back to, `/subscribed`,
  `/checkout-closed` and `/billing-done`, each saying to go back to Mosaic.
- Subscribing to a plan (UC-72): on a server that takes payments, the sync status and Account › Plans say plainly
  that syncing needs a plan, while the vault keeps working on the device, and Account › Plans offers Subscribe per plan
  and period. It opens Moneta's hosted checkout, in a new tab on the web and in the system's browser in the installed
  apps, which open only an https address on a host name; the card is entered there only. The app shows the payment as
  waiting until the server announces the subscription or a read of it finds it active, then shows the plan and
  resumes sync at once, so the changes refused for want of a plan go up. Closing the checkout or a failed payment
  changes nothing, and a live plan or a grant shows instead of Subscribe.
  `mosaic subscribe <plan> --period monthly|yearly [--json]` prints the checkout's address and opens it at a
  terminal, refusing with exit 8 when a plan is live (`subscription-exists`); `mosaic subscription [--json]` shows
  the subscription.
- Moving the vault to a server that takes payments, from an account there without a plan, is refused before
  anything is sent (`move-subscription-required`, exit 8 in the CLI).
- Changing the plan (UC-73): with an active paid plan, Account › Plans offers Change to every other plan and period,
  shows the server's preview to confirm (whether it applies now, charging the difference or the year less a credit,
  or at the renewal, and the new price in each currency) and, for a bigger plan monthly from yearly, how to get the
  space now. A change at once waits for the payment's confirmation; a scheduled one
  shows its date with Keep my plan. A smaller plan the data does not fit is refused, saying how much to delete, and a
  scheduled one the data outgrew says so before the renewal, in Account › Plans and the sync status.
  `mosaic subscription change <plan> --period monthly|yearly [--yes] [--json]` and `mosaic subscription keep [--json]`
  do the same in the CLI.
- Managing billing in Moneta's customer area (UC-74): with a paid plan, Account › Plans offers Manage billing, which
  opens the customer area from a session link asked for at the click, in a new tab or the system's browser, never
  keeping it: the card, bills, receipts, refunds and cancelling are there. Coming back reads the subscription again,
  so a cancellation shows the plan cancelled until the end of the period paid, and the app says a refund of a payment
  can be asked for there within 7 days of it. `mosaic subscription portal [--no-browser] [--json]` does the same in
  the CLI.
- A payment late or overdue (FR-BL-15): a renewal being retried shows as late while syncing goes on. Once the
  subscription is suspended for the bill overdue, sync pauses instead of failing, the changes waiting on the device and
  nothing deleted, and the sync status and Account › Plans point to paying the bill in the customer area; paid, sync
  resumes by itself. In the CLI, `mosaic sync` exits 8 with `payment-overdue`, and subscribing again is refused with
  `subscription-unpaid`.
- Ending a subscription (UC-76): once it ended, the sync status and Account › Plans say syncing stopped, that the data
  stays on the device, and the day the server deletes its copy, with Subscribe again and Move the vault. Once the server
  deleted it, the device stops syncing for good, across restarts, and Upload the vault again puts it back from a full
  device under a new passphrase and recovery key, after saying the old key stops working, the new one shows once and
  the other devices catch up by themselves; they do, each sending what the server lacks. A device signing in afterwards
  is told to upload it from a device that holds it, or to close the account to start over, and an agent device is told
  to be given its projects again. In the CLI, `mosaic sync` exits 8 with `subscription-ended` or `vault-deleted`,
  `mosaic subscription` says the same and its `--json` gains `vaultDeletesAt` and `vaultDeletedAt`, and
  `mosaic vault upload-again [--yes] [--passphrase-stdin] [--json]` uploads the vault again.
- Granting a plan (UC-77): the server's owner signs in with "Sign in as the server's owner" in the app, or
  `mosaic sign-in --owner`, and asks for a password reset with "I am the server's owner" or
  `mosaic forgot-password --owner`, which Heimdall answers with a link to its own page. `mosaic admin grant <email>
--plan <plan> [--until <day>]` grants an account a plan for free, until that day or with no end, and `--remove` ends
  its grant; each asks for the owner's password again, and its code when there is one. A grant shows as granted by the
  server's owner, with its end or none, on Account › Plans, on Account, and in `mosaic account` and
  `mosaic subscription`, never as a renewal, and the account's devices are told of it live.

### Changed

- A fenced code block in a note with Windows line breaks is taken as code, as with Unix ones: the links, headings,
  tags and checklist lines inside it are no longer read as the note's.
- The sync status's See bigger plans, after a full quota or an item past the item limit, opens Account › Plans, and a
  full quota with more stored than the plan holds says how much to delete to sync again.
- A CLI command that signs in and is challenged for a second factor it was given no code for fails as
  `two-factor-code-needed` (exit 2, as before), where it was `usage`; `mosaic move` names `mosaic sign-in`, which waits
  for an emailed code, to sign in first.
- `mosaic pair` and `mosaic vault unlock` through a server end by naming `mosaic sync`, where they said syncing
  the vault's items was not available in this version yet.
- An agent device naming a project it was not given, in any CLI command, by its key or in an issue's reference, is
  refused naming the rule, exit 8 (`agent-device-refused`), without saying whether that project exists: it said the
  project, or the issue, was not found, exit 2 (UC-70 AF-04).
- The CLI takes an id by at least its first 8 characters (FR-CL-05): a shorter start is refused naming the rule, exit 2
  (`id-prefix-too-short`), where any start no other item shared was taken. Every kind of item is given this way,
  notes, drawings, attachments, folders, Trash entries and devices included, besides their path or name; a text that
  names more than one item, by a path, a name or the start of an id, is refused listing each (`matches` in the
  `--json` error, one line each in text), as is a path naming one item and the start of an id naming another.
- Removing a device no longer says replacing its keys comes with a later version: the keys are replaced, or due for
  a full device to replace (UC-59). Moving the vault waits until no key is due ("Replace the keys first").
- An agent device's Change projects is no longer "not available in this version yet" (UC-60).
- The first-open question, the move and `mosaic init` and `mosaic move` offer Dropbox, where they said it came later
  (UC-57).

- Settings › Where the data is kept offers changing it, which moves the vault (UC-55), where it said it came later;
  the CLI's messages for a vault kept on the computer name `mosaic move`.
- The web version's Content Security Policy allows any `https:` origin, so a move reaches the server it goes to, or
  the one it went to (UC-55); the app reaches another server only during a move, and that server must allow the web
  version's origin in its `MOSAIC_CORS_ORIGINS`, which the web version says when the server does not answer it.
- A CLI command that needs the vault, run before `mosaic init` with no session or vault on the computer, now says to
  run `mosaic init` and exits 9 (`no-vault`), where it said to sign in, exit 7; a CLI signed in before keeps its server
  and is not affected.
- A roadmap view ignores its grouping, as it does its sorting, in the app and in `mosaic view show`, keeping it for the
  view given another type: an issue project's roadmap groups its issues by milestone (UC-68).
- The task form and `mosaic task from-line` offer issue projects, where they make issues.
- An agent device moving a task to a project it was not given is now refused naming the rule, exit 8
  (`agent-device-refused`), as moving an issue is: it said only that the project was not found (FR-CL-12).
- Reminders on Android are now exact: the app declares the exact-alarm permission (`USE_EXACT_ALARM`, and
  `SCHEDULE_EXACT_ALARM` up to Android 12L) so a Pomodoro session's end rings on time (UC-45), and the system then
  rings an event's reminders on time too, even while the device dozes, where they could come a few minutes late.

- A done task stays done when it lands in the Inbox because its project was deleted, or was in the Trash or gone
  when the task was restored: it goes to the end of the Inbox's last column instead of reopening in its first.
- The other devices now reject every change an agent device makes to a board's columns, as they do for a project's
  record: only a full device adds, renames, moves or removes a column (UC-30).
- A note both devices changed on the same lines no longer gets conflict markers (`<<<<<<<`, `=======`, `>>>>>>>`):
  the device whose upload was stale keeps its own version in the note and writes the other device's beside it as a
  conflict copy, and every device ends with the same note and the same copy, whichever order the changes arrive in
  (FR-SY-05). Changes on different lines still merge. A drawing's or file's conflict copy likewise now holds the other
  device's version and is named after it, as the editor's and the canvas's copies already were. Every conflict copy,
  from sync, the editor, the canvas or a note brought back from the Trash, is named and numbered the same way, in the
  same folder as its file. Notes that already hold conflict markers are left as they are.
- The other devices now reject every change an agent device makes to a project's record, not only a project it
  creates: only a full device renames a project or gives it another key (UC-29). An agent device no longer saves the
  numbered names and keys of projects two devices gave one name offline; it lists them numbered and leaves saving
  them to a full device.

### Fixed

- _Add a device_ in the app now offers the vault's projects for an agent device: it offered none, so it always asked
  for at least one project and no agent device could be added from the app.
- `mosaic device add --kind agent --project <id>` now finds the vault's projects: it said "No project is on this
  device." for every project, so no agent device could be added from the CLI.
- Moving or ticking a task while a sync comes in now says where it went: it could say "0 of 0", from the board as it
  was before the move.
- A task deleted from the Inbox now stays in the Trash: the next sync brought it back to the Inbox.
- Exporting a drawing while what was just drawn is being saved now exports it as drawn, not as it was last saved.
- A board's column changes made in quick succession, such as dragging a column right after renaming another, now each
  take effect in turn: one asked for while another was still being saved was dropped without a word. Leaving a board
  while its columns are being changed no longer shows that board again in place of the one opened.
- On the web, adding an attachment, or anything else that lists the vault's files, no longer fails with "The vault
  folder cannot be used right now." while a note is being saved or synced: Chromium lists a file's swap file
  (`<name>.crswap`) while it is written and removes it when the write ends, and the vault now leaves swap files out
  and passes over a file or folder removed while it lists them.
- Deleting permanently, or emptying the Trash, right after an item was created no longer brings the item back: when
  its first upload was still on its way, the device removed it at once and the upload then put it back here and on the
  server, so it reappeared in the Trash once read again (UC-52). Its deletion now waits for that upload and is sent.
- Emptying the Trash, or deleting permanently, just as a sync was about to upload an item that had never been
  uploaded no longer brings the item back: the sync had read the item before the deletion removed it, then uploaded it
  anyway and put it back on the device. An item is now marked as being uploaded only once the sync finds it still
  there, so the deletion either comes first, and nothing is sent, or waits for the upload and is sent after it.
- A task or an issue moved to another project now takes its history, and an issue its comments, with it: they stayed
  encrypted with the old project's key, so the old project's agent devices could still read them and the new
  project's could not. The first full device to sync after the move, the moving one when it is a full device, encrypts
  them again with the new project's key, their content unchanged and no history entry added; an agent device never
  does, so after an agent device's move they follow once a full device syncs. A device now rejects, and reports among
  the rejected changes, an agent device's upload of a history entry another device made.
- A board opened just as a sync came in now shows what that sync brought: when the sync ended while the board was
  still being read, the board kept what it had read before, such as an issue another device had closed still shown
  open, until the next sync or until it was opened again.
