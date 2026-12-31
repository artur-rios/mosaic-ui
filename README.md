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
- The app is React with Vite: in Tauri 2 on Windows, Linux and Android, and in the browser as a progressive web app.
- The CLI runs on Node.js and ships as a single executable for Linux x64 and Windows x64.

## The app

```bash
npm ci
npm run dev --workspace @mosaic/app                  # the web version, at http://localhost:1420
cd apps/app && npx tauri dev                         # the Windows or Linux app
cd apps/app && npx tauri android dev                 # the Android app, on a device or emulator
```

- `npm run dev` needs only Node.js. Its build-time values are `VITE_MOSAIC_API_URL` (the server's address; without
  it the app says no server is configured), `VITE_GOOGLE_CLIENT_ID`, `VITE_GOOGLE_DESKTOP_CLIENT_ID`,
  `VITE_GOOGLE_DESKTOP_CLIENT_SECRET`, `VITE_DROPBOX_APP_KEY` and `VITE_MICROSOFT_CLIENT_ID`. All are public: never
  put a real secret in a `VITE_*` value. The desktop client's "secret" is one Google issues to installed apps without
  treating it as one: anyone can read it in the app.
- Signing in with Google needs Google's OAuth clients: `VITE_GOOGLE_CLIENT_ID` is the web client, which the web
  version signs in with (Google redirects it back to `/sign-in/google`, so each web origin is one of the client's
  redirect URIs) and whose ID tokens the Android app asks Credential Manager for (with an Android client for the
  app's package and signing key in the same Google Cloud project). `VITE_GOOGLE_DESKTOP_CLIENT_ID` and
  `VITE_GOOGLE_DESKTOP_CLIENT_SECRET` are the "Desktop app" client of the Windows and Linux apps and the CLI, which
  sign in in the system browser through a loopback redirect. Where a platform's client is not set, the app does not
  offer Google. The server's Heimdall must accept both clients' ID tokens (`HEIMDALL_GOOGLE_CLIENT_IDS`).
- Syncing through Dropbox needs Mosaic's Dropbox app: `VITE_DROPBOX_APP_KEY` is its app key (an "App folder" app, so
  Dropbox gives Mosaic `Apps/Mosaic` and nothing else; PKCE, so there is no app secret). A build without it shows
  Dropbox as "not configured in this build" everywhere and builds as before. Register every redirect URI the clients
  use in the app's settings on Dropbox's App Console: each web origin's `/dropbox/callback` (for example
  `https://mosaic.example.org/dropbox/callback`, and `http://localhost:1420/dropbox/callback` for `npm run dev`), and
  `http://127.0.0.1:53917/`, the fixed loopback port the Windows, Linux and Android apps listen on while Dropbox's page
  is open in the system browser. The CLI uses no redirect: it prints the address and takes the code Dropbox shows.
  `VITE_DROPBOX_TEST_API_URL` is for test builds only: Dropbox's API hosts are then reached at that address (`/api`,
  `/content`, `/notify`), the end-to-end suite's fake of Dropbox. It is honoured only when it is an `http://` address
  on `127.0.0.1` or `localhost`, with no path; anything else is ignored, so a misconfigured build never sends tokens
  elsewhere.
- `npx tauri dev` also needs Rust (the release `apps/app/src-tauri/rust-toolchain.toml` pins; rustup installs it) and,
  on Linux, WebKitGTK and its development files
  ([Tauri's prerequisites](https://v2.tauri.app/start/prerequisites/): `libwebkit2gtk-4.1-dev`,
  `libayatana-appindicator3-dev`, `librsvg2-dev`, `libxdo-dev`, `libssl-dev`, `patchelf`).
- `npx tauri android dev` also needs the Android SDK (`ANDROID_HOME`), its NDK (`NDK_HOME`) and Rust's Android
  targets; `ci/lib/android.sh` installs the pinned ones.
- The installed apps open Heimdall's password-reset and invitation links (`mosaic://reset-password?token=…`,
  `mosaic://invitation?code=…`), and the Windows and Linux apps update themselves from the signed update manifest of
  each release. The web version serves the same pages at `/reset-password` and `/invitation`.
- A new device joins a vault by scanning the QR code "Add a device" shows on another, or by typing its code (UC-11).
  The web version and the Windows and Linux apps open the camera themselves (`getUserMedia`, which a browser offers
  on a secure page only: HTTPS, or localhost) and read the picture with jsQR, part of the build; nothing is fetched
  and the picture leaves the device nowhere. WebView2 asks the User for the camera on Windows; WebKitGTK has no prompt
  and keeps capture off, so the Linux shell turns it on and allows the camera to the app's own page alone
  (`apps/app/src-tauri/src/camera.rs`), and it needs GStreamer's camera plugins on the system. The Android app scans
  with Tauri's barcode scanner plugin (`capabilities/android.json`), which reads the code with Google Play services
  (ML Kit); its manifest says the camera is not required. Where no camera can be used the screen says why, and the
  code is typed.
- Signed in with the vault unlocked, the app syncs with the configured server (UC-15) and shows the sync state above
  the screen. It stays connected to the server's hub (`/hubs/sync`) for live announcements: the browser through
  SignalR's own connection, the installed apps by long polling through Tauri's HTTP plugin, which their content
  security policy admits. Changes wait in the device's database while it is offline. A hosted server with
  payments on refuses every upload until billing exists (M-09), so nothing syncs through it yet: the sync state says a
  subscription is needed and the changes wait on the device. A server with payments off syncs.
- Notes (UC-18) are Markdown files of the device's vault folder: on Windows and Linux, `Mosaic` in the user's Documents
  folder (created when missing) or another folder picked at first open (UC-54), which the shell admits to the apps' file
  system access, and only it; on Android, the app's own storage or a folder picked through the system's folder picker
  (the Storage Access Framework); the browser's private storage (OPFS) in the web version; and `vault` under the data
  folder for the CLI, which keeps its own. The local database keeps only their index and sync state. Signed in, the
  navigation links Notes (`/notes`): the vault folder's file tree, from which a note is created at the top or in a
  folder, blank or from a template of the templates folder (a setting of the device, chosen from the new-note form), and
  written in a Markdown editor (UC-19) that saves as you type, changing only the bytes of what was typed. Read (or
  Ctrl+E) shows the note rendered, without running HTML or loading images from anywhere but the vault. The tree also
  makes empty folders, and renames and moves notes, files and folders (UC-20), by their Rename and Move actions or by
  dragging them onto a folder; the links and embeds to what moved, in every note, are rewritten to follow it.
  Links between notes (UC-21): typing `[[` suggests the vault's notes by name (`![[` every file) and writes the
  shortest link that leads to the one picked, as Obsidian does; `[[Note#` suggests its headings, and `|` starts an
  alias. A link is followed by Ctrl+click (Cmd+click on a Mac), Alt+Enter at the cursor, a click in live preview off
  the line being written, or a click or Enter in read mode: its note opens at the heading named, or at its start when
  that heading is gone. A link to a note that does not exist yet is dashed and says so; following it opens the
  new-note form with its name and folder filled in. Under the open note, Backlinks lists the notes linking to it, each
  link's line as context, opening at that line, and follows the notes as they are saved or arrive from other devices.
  The links are indexed in the local database and the index is rebuilt from the files when missing.
- Settings (`/settings`) hold this device's own settings, never synced: the writing mode, live preview (the default:
  Markdown marks show only on the line being written) or edit mode (the Markdown as typed, with read mode a click
  away), whether the formatting toolbar shows (on by default), and the attachments folder, where files added to notes
  go (`attachments` at the vault's top by default; empty for the top itself).
- Attachments (UC-23): Attach a file above the editor, or a file dropped onto the text or pasted, goes into the
  attachments folder and its embed `![[name]]` in at the cursor. Images (PNG, JPEG, GIF, WebP, BMP, SVG) and PDFs
  show inside the note in live preview and read mode, from the vault's bytes only (PDFs through pdf.js, bundled); a
  link to any other file opens it with the system, or downloads it on the web. Programs and scripts are never
  started. A file larger than the account's item limit, which the app reads with the account's details once signed
  in, is refused before it is copied.
- Pinned notes (UC-24): Pin, beside Rename and Move in the file tree and beside Read on the open note, pins a note;
  on a pinned note the same action says Unpin. The pinned notes show by name in a Pinned section above the file tree
  and are marked in it, on every device: a pin syncs as an encrypted record of its own that follows the note through
  renames, moves and edits. A note deleted, on any device or by another app, loses its pin.
- Mermaid diagrams (UC-25): a ` ```mermaid ` code block shows as its diagram (drawn by [Pele](https://pele.run):
  Mermaid's syntax, Pele's own layout) in live preview, in place of the block while the cursor is elsewhere and below
  it while it is edited, and in read mode, in the theme's colors. Invalid text shows its error in the diagram's place.
  A diagram is an image of the SVG drawn on the device, so nothing in it runs or loads.
- Drawings (UC-26): New drawing in the file tree makes an Excalidraw drawing, a `.excalidraw` file of the vault that
  Excalidraw and Obsidian open as it is. It opens full screen on Excalidraw's canvas, in the app's theme, and is saved
  as it is drawn; `![[name.excalidraw]]` in a note shows its preview, which opens it. Excalidraw and its fonts come
  from the app (`apps/app/scripts/excalidraw-assets.ts` copies the fonts into the build and fails it if Excalidraw
  would load anything from a CDN), and its AI, Mermaid, embed, library, collaboration and file tools are off.
- Exporting (UC-27): Export on a diagram (live preview or read mode) or on a drawing's canvas saves it as PNG or SVG,
  in the theme it shows in: where the system's save dialog says in the installed apps, as a download on the web, or
  into the vault's attachments folder with Save to the vault, where it syncs as any attachment. A diagram's PNG is its
  SVG drawn at twice its size in the web view; a drawing's come from Excalidraw, with the app's own fonts.
- Conflict copies (UC-16): when two devices change the same lines of a note, or the same drawing or file, the device
  that merges keeps its own version and writes the other beside it in the same folder,
  `<name> (conflict copy from <device>, <YYYY-MM-DD>)`, which syncs as any file; no conflict markers are written into
  a note. A file with a copy is marked Conflict copy in the file tree, and the open note says "Conflict copy from
  <device>, <date>" for each. Open side by side shows the copy, read-only, beside the note, which stays editable: two
  panes on a wide screen, and a Note / Copy toggle on a narrow one. Open the copy edits it as the ordinary note it is,
  and Delete the copy moves it to the Trash; the mark goes with the last copy, on every device. A drawing's canvas
  lists its copies the same way. Renaming or moving a file takes its copies along; a copy renamed by hand is an
  ordinary file.
- Deleting permanently (UC-52): Delete permanently on an entry of the Trash, or Empty the Trash, asks first, then
  deletes it from every device for good, a folder with what went with it. Offline, the entry leaves the Trash at once
  and the deletion waits among the changes the sync status counts until the connection returns. If another device
  restored the item before the deletion reached the server, the restoring wins, and the Trash says the item is back.
  A device that changed the note, drawing or file and had not synced the change keeps it as a new one at the same
  path (or a numbered name if that path is taken now), still open in its editor, and says it came back.
- Projects (UC-28): signed in, the navigation links Projects (`/projects`), which lists the vault's projects, the Inbox
  first, then by name, each with its kind, key and open work items. New project picks a normal project (tasks) or an
  issue project (issues and milestones), a name, unique in the vault ignoring case, and a key, which the app suggests
  from the name until one is typed: 1 to 20 lowercase letters, digits and hyphens, unique in the vault. A refused name
  or key says why under its field. The project gets its own content key, which the server stores wrapped by the vault
  key before any of its records, the columns To do, Doing and Done (Closed for an issue project), a Board view and,
  for an issue project, its issue counter, each an encrypted record that syncs; its board opens
  (`/projects/<key>`). A project created offline waits on the device with its key. Two devices offline can give two
  projects one name or key: once both sync, every device numbers the younger one's (`Work 2`, `work-2`). Projects in
  the Trash do not count. An agent device cannot create a project.
- Renaming a project (UC-29): Rename in a project's board changes its name, its key, or both, checked as on creation,
  its own name and key free to it, each refusal said under its field. A new key moves the board to `/projects/<new key>`,
  on this device and on any other whose board of the project is open once the change syncs; the old key addresses
  nothing. Two devices offline that rename one project keep, for each of its name and key, the change made last; two
  projects given one name or key offline are settled as created ones are, the project created first keeping it. An
  agent device cannot rename a project, and the other devices reject any change it makes to one.
- A board's columns (UC-30): New column on a project's board adds a column before its last one, which keeps what is
  done, until the board has 8; each column is renamed in its own form, its name unique in the board ignoring case and
  each refusal said under it, reordered by dragging its name onto another column or with its Move left and Move right
  buttons, and removed, while the board has more than 2, after the board asks where its work items go when it holds
  some, suggesting the column to its left (right for the first). Columns are records of the project and sync. Two
  devices offline that reorder one board keep each one's move; a removed column's record names where its work items
  went, so a work item another device moved into it offline goes there too, or to the first column when that one is
  gone. A board merged to more than 8 columns keeps them, adding waiting until it has fewer than 8; one left with fewer
  than 2 gets back, empty, the column removed last; two columns given one name offline leave it to the one made first,
  the newer numbered (`Review 2`). An agent device cannot change a board's columns, and the other devices reject any
  change it makes to one.
- Tasks (UC-32): New task on a normal project's board, or the Inbox's, or on the Today dashboard, opens the task form: a
  title (1 to 200 characters), the project it goes to, the board's at first, the Inbox's from the dashboard, picked
  among the projects (the Inbox first) and,
  optionally, a Markdown description, start and due dates, a due time on the due date, tags, an
  estimate in Pomodoro sessions, notes to link, by their path in the vault, and subtasks, one on each line. The task
  shows as a card at the end of the board's first column, with its due date, tags, estimate, subtasks done and linked
  notes; one created in another project goes to that board's first column, and the board says where, offering to open
  it. The projects list counts each project's open tasks. Each refusal is said under its field, and a linked note
  that does not exist is offered for creation, then linked. An issue project's board offers New issue instead. A task
  is an encrypted record of its project: each tag, link and subtask is a field of its own, so what two devices change
  offline is all kept, and a link names the note's item, following it when it is renamed or moved.
- Issues (UC-61, FR-IS-01 to FR-IS-03): New issue on an issue project's board, or an issue project picked in any task
  form, the dashboard's included, opens the issue form: a task's details, its tags called labels and compared ignoring
  case, and a due time on its due date as a task has (the owner's decision of 2026-12-12); an issue never repeats, and
  its milestone is picked among its project's open ones, or none (UC-65). In
  a normal project the form makes a task (AF-06). The issue is saved at the end of the first column as a draft without
  a number, which is never uploaded so: its first sync reads the project's issue counter from the server, takes its
  next number and uploads the counter with the one after it, on condition that it is still the revision read; when
  another device took the number first, the upload is refused, and it reads the counter again and takes the next
  (AF-03). Then the issue goes up with its number. Numbers only grow and are never given twice, even when two devices
  made issues offline (FR-IS-06); one taken by a device that stopped before its issue went up is skipped. Offline, the
  issue stays a draft until the next sync (AF-04). Its card and detail show `#12`, or "Draft — no number yet", and the
  dashboard `app#12`; the detail offers no repeat. An issue moved with its project's deletion to another issue project
  is numbered there again. Refusals are a task's (AF-01, AF-02). A checklist line turned into a work item in an issue
  project makes an issue (UC-37). An agent device creates issues in its projects.
- Restoring an issue (UC-51 AF-04, AF-05, FR-TR-03): an issue deleted on its own goes back to its issue project, never
  to the Inbox. Its Trash entry says when its issue project is in the Trash, which Restore brings back with it, board
  and views, the issue keeping its number; or when its project is gone for good, when Restore asks for the issue project
  it goes into, open at the end of that board's first column, a draft numbered there at the next sync. With no issue
  project left, the Trash says so and restores nothing. Restoring a milestone follows the same rules (UC-65).
- Editing issues (UC-62, FR-IS-02, FR-IS-06): an issue's detail, "Edit issue", changes every detail it has, as a task's
  does (UC-33): its title, description, start and due dates, due time, labels (ignoring case), estimate, linked notes
  and subtasks, only what was changed written, so another device's change to another field is kept, the later change
  to each field winning (AF-03). Each change records an entry of its history (FR-HI-01). Its project is picked among
  the issue projects only (a task's among the normal ones): the issue goes to the end of that board's first column,
  open, as a draft, and its next sync numbers it there through that project's counter; its old project's counter only
  grows, so the old number is never given again. Until that sync, offline, it is a draft of its new project on this
  device, and the other devices still show it in its old project with its old number, as nothing of the move is
  uploaded without the new number; what they change meanwhile merges with the move. The sync writes beside a number the
  project it was given in, so two devices moving one issue to two projects at once never leave it with the other
  project's number: it is numbered again in the project that won. Refusals are UC-61's (AF-01). An agent device edits
  its projects' issues and moves them between its projects only. Its milestone is picked there too (UC-65): moved
  to another project, the issue leaves its milestone behind, which its history records.
- Closing and reopening issues (UC-63, FR-IS-04, FR-IS-05): an issue has no Done box. Its card says "Open", "Closed —
  completed" or "Closed — not planned", with Close (as completed) or Reopen; its detail's State closes it as completed
  or as not planned, reopens it, or changes a closed one's reason in place. Closing moves it to the end of its board's
  last column and sets when and why it was closed; reopening moves it to the end of the first column and clears both,
  its number unchanged. Any way into the last column closes it as completed (a drag, the keys, `task move`, a column
  moved to the end or the last one removed), and any way out of it reopens it where it lands (AF-01, AF-02). An issue is
  closed exactly while it is in the last column, and has a reason exactly while closed: what two devices did at once is
  settled so after a sync, without a history entry; each close, reopen and reason change is one. An agent device closes
  and reopens its projects' issues. A milestone's progress follows a closing or reopening at once (AF-03). The calendar names an issue an
  issue, open or closed with its reason, never done, and adding a closed issue to today is refused as closed.
- Commenting on issues (UC-64, FR-IS-12 to FR-IS-14): an issue's detail holds its thread, its comments in the order
  they were written (then by id), each with its device's name, an agent device's said so, its time, whether it was
  edited, and its Markdown rendered as a note's read mode renders it. Its box writes another, 1 to 65,536 characters,
  an empty or longer one refused under it (AF-01). Only issues have comments. Each is a record of its own in the issue's
  project, encrypted with that project's key: its issue, text, writing device and times, synced like any record, the
  later of two edits winning. Writing, editing and deleting one are each an entry of the history, about the comment and
  naming its issue. Delete asks first: a deleted comment's text is emptied and it is marked deleted, which is uploaded
  as any change (nothing is deleted on the server); it leaves the thread at once on every device, can never be edited
  or restored, and wins over an edit made meanwhile on another device; its text stays in the history. A full device
  edits and deletes any comment; an agent device comments on its projects' issues and edits and deletes only its own
  comments (AF-02). A device rejects, and reports among the rejected changes, a downloaded comment whose writer is not
  the device that signed its first revision or was changed after, and an agent device's revision or history entry
  changing another device's comment. An issue moved to another project takes its comments and their history with it,
  as a moved task or issue does its own history (see Item history). Offline, a comment's device is named "another device" until the device list can be read.
- Milestones (UC-65, FR-IS-07 to FR-IS-11, FR-PJ-13): an issue project's board leads, by Milestones, to its milestones
  (`/projects/<key>/milestones`): the open ones first, by due date, those without one after, then the closed ones,
  each with Open or Closed, its due date or "No due date", its description rendered as a note's read mode renders it,
  and its progress, its closed issues of all its issues out of the Trash ("1 of 3 issues closed", with a bar), or
  "No issues" (AF-04). New milestone creates one with a title (1 to 200 characters, none of the project's other
  milestones' ignoring case, refused under the field otherwise, AF-01), a Markdown description and a due date, open;
  Edit changes them, Close closes it whether or not its issues are open, and Reopen reopens it, its issues unchanged
  either way. A milestone is a record of its own in the issue project, encrypted with that project's key, each field
  merged on its own, the later change winning; each change is an entry of its history. Two devices that made the same
  title offline keep both, the newer numbered `Beta 2` at the next sync, as is a milestone restored or moved into a
  project where its title is taken. An issue's milestone is picked in the issue form and its detail among its project's
  open milestones, or none, a closed one it already has staying offered; another project's is refused. Its card and
  detail show it. Delete asks first, then moves the milestone to the Trash and clears it from its issues, those in the
  Trash included, each recording it in its history (AF-02); restored (UC-51 AF-04, AF-05), it goes back on none of
  them, and deleting it permanently or the daily purge follow UC-52 and UC-53. A project deleted with its issues moved
  to another issue project takes its milestones there, numbered when a title is taken; deleted with them to the Trash,
  its milestones go with it. The dashboard's "Milestones due" lists the open milestones due today or overdue, each with
  its project, overdue said, its progress and its open issues not already due by their own date, which are listed among
  the due tasks; a milestone without open issues is left out (the owner's decision of 2026-12-12). An agent device
  creates, edits, closes and reopens its projects' milestones, never deletes one, and other devices reject, and report
  among the rejected changes, an agent device's deletion.
- Views (UC-66, FR-VW-01 to FR-VW-09, FR-TK-09): a project has 1 to 20 views, its Board first, picked from the Views
  buttons above its work items, the one shown pressed. Each is a list, a table, a board or a roadmap with a name (1 to
  50 characters, none of the project's other views' ignoring case, refused under the field otherwise, AF-03), filters, a
  sorting and a grouping; every view shows the same work items. New view adds one after the others (not offered at 20,
  AF-01), Rename view and Change view type keep its settings (FR-VW-04), and Delete view deletes it once confirmed, its
  work items staying (not offered at the last one, AF-02). View settings set its filters, by state (open, done or
  closed), column, tag (an issue's labels), milestone (an issue project's, or none), start and due date ranges and text
  in the title or description, any value of a filter matching and every filter set required; its sorting, by title,
  start date, due date or creation, ascending or descending, work items without the date last; and its grouping, by
  column, state or milestone (a roadmap ignores its sorting and grouping, keeping them for another type, UC-68). A board
  keeps its columns, those its filter names only, and sorts the cards in each: a card dragged onto another or moved by
  keyboard lands next to the card it was shown beside, and a sorted board takes cards only to a column's end. A list
  shows the cards in order, under each group when grouped; a table shows a row per work item of its fields (title,
  state, column, start, due and tags, an issue project's number and milestone too; edited in place, as the next item
  says); a roadmap draws them on a timeline, as the item after it says. A project opens on the view last shown on this
  device, or its first: which one is this device's own setting, never synced (FR-VW-08). Views come in the order they
  were added: they cannot be reordered yet. A view is a record of the project, encrypted with its key, each field merged
  on its own, with its history; offline changes are settled by a full device at the next sync as board columns are
  (UC-30): two views of one name keep both, the newer numbered (`Due soon 2`), a project left with none gets back the
  one deleted last, and one with more than 20 keeps them all, New view not offered until it has fewer. An agent device
  adds, renames, retypes and edits its projects' views but deletes none, and other devices reject, and report among the
  rejected changes, an agent device's deletion of a view.
- Working in a table (UC-67, FR-VW-05, FR-VW-06): a table view's Table columns lists its fields in order, each moved
  left or right or removed (the last one stays), adds any field it does not show at its end (title, number, state,
  column, start, due, tags, milestone, estimate: those `mosaic view edit --columns` takes), and Default columns takes
  back its project kind's; each change is one of the view, with its history, synced. The table is a grid, as WAI-ARIA's
  grid practice has it, worked by keyboard alone (AF-03): Tab enters it at the cell focused last, the arrow keys move
  between the cells, Home and End along a row, Ctrl+Home and Ctrl+End to the first and last cell; Enter or F2 edits the
  cell focused, Enter saves (Tab and Shift+Tab save and go to the cell after or before), Escape gives the edit up, and
  leaving the cell saves it. Each column and row has its header, so a screen reader names them. The title, the start
  date, the due date and time, the column, the tags (an issue's labels), an issue's milestone (its project's open ones,
  or the closed one it has) and the estimate are edited in their cells; the number is read only. A task's State cell is
  its Done box, ticked or unticked with Space as a list's is: ticked, the task moves to the end of the last column,
  done; unticked, to the end of the first, open again (UC-34 AF-01, AF-02). An issue's State cell is edited to Open,
  Closed — completed or Closed — not planned, closing it to the last column with that reason, changing a closed one's
  reason in its place, or reopening it to the first column, as its detail does (UC-63); each change is said as the
  board says a move. A cell saves the very edit the work item's detail makes, only its field written, checked
  and recorded in the item's history as there; its column moves the work item to the end of that column as the board
  does, so a task moved into the last column is done (UC-34) and an issue closed as completed (UC-63), the move said.
  A value refused keeps the old one, and the reason, the detail's own words, is announced and linked to the cell
  (AF-01).
  A column's header (Title, State, Column, Start, Due, Tags, an issue project's Milestone) opens its menu: sorting by it
  ascending or descending, or not at all (title, start and due), and its filter set or cleared, both the view's own
  sorting and filters, kept on it and synced (AF-02); the header says it is sorted (`aria-sort`) or filtered. While a
  cell is edited its rows stay where they were, and a sync arriving meanwhile changes the other cells but keeps what is
  typed, as the detail does (an untouched cell shows the new value); once saved, the row takes its place in the view's
  order, the focus following it, or, when it no longer matches the view's filters, which is said, going to the row that
  took its place. Each row's Open opens the work item's detail. The CLI needs no command of its own: its
  `mosaic view edit --columns` sets a table's columns, and its `mosaic task edit`, `mosaic issue edit` and
  `mosaic task move` edit what a cell does.
- Planning on a roadmap (UC-68, FR-VW-07): a roadmap view is a horizontal timeline of days, its header in units of the
  zoom with a line at today. A work item with a start and a due date is a bar from the one to the other, both days in;
  one with a due date only is a point on it; one with a start only is a point at its start, its name saying "starts …,
  no due date". In an issue project every milestone with a due date, closed ones too, is a marker with its issues on the
  rows under it, the milestones in order of their due dates (those without one last, grouping their issues with no
  marker), then the issues of no milestone under No milestone; a milestone whose issues the filters all hide still shows
  with its marker, and one the milestone filter leaves out does not. A task project's work items are one set of rows, in
  order of their dates. A roadmap goes by the dates whatever the view's sorting and grouping, which View settings says,
  keeping both for the view given another type (FR-VW-04); its filters apply. The work items with no dates are listed
  beside the timeline, or under it in a window under 1024 px.
  Dragging, with the pointer (mouse, pen or touch, through pointer events, never the board's drag
  and drop; the timeline still scrolls by touch outside the shapes): a bar moves both its dates by whole days, its start
  end or due end changes that date alone, a point moves its due date, and a point's start handle dragged left makes it a
  bar; a milestone's marker changes the milestone's due date. A drag shows the shape's new place as it goes, snapping to
  days; Escape or a cancelled pointer gives it up, nothing saved, and a press that moves under 4 pixels is a click. An
  end dragged past the other stops at it, a one-day bar (AF-01). An undated work item dragged onto the timeline starts
  on the day it is dropped on and is due one zoom unit later less a day: 7 days in weeks (2030-03-06 to 2030-03-12), the
  matching day of the next month in months (2030-03-06 to 2030-04-05, a shorter month's last day when it has none),
  three months in quarters. Each change keeps the due time, is the work item's own edit, as its detail's (with its
  history and sync, a repeating task's rule following its new due date), or the milestone's own, and is said once saved;
  a refusal puts the shape back and says why. The timeline zooms in weeks, months (the default) or quarters by the Zoom
  buttons, the + (or =) and - keys and Ctrl with the wheel, its header following; each device keeps a roadmap's zoom and
  first day shown, per view, never synced (AF-02), and Today goes back to today. By keyboard, the timeline is a grid
  with one tab stop: the arrow keys up and down go between the rows, Home and End to the first and last; Left and Right
  move the shape focused by a day, with Shift by a week; with Alt they move its start only (giving a point one), with
  Alt and Shift its due end only, a day at a time; Enter opens the work item. Enter on an undated work item places it
  from today, as a drop would, the focus following it. Every shape is named with its title and dates and every change is
  said, for screen readers. The CLI has no command of its own: `mosaic view show` prints a roadmap's work items by their
  dates, and `mosaic task edit`, `mosaic issue edit` and `mosaic milestone edit` change what a drag does.
- Item history (FR-HI-01, the owner's decision of 2026-12-12): every change made on a device to a task, an issue, a
  project or a view, its creation included, is a history entry of its own: the item, the device, the time and each
  changed field's old and new values (a tag, link or subtask line being a field of its own), signed by the device with
  its Ed25519 key, encrypted with the item's content key and synced like any record, never changed. A device rejects,
  and reports among the rejected changes, a downloaded entry signed by a device the vault does not list, or not by the
  device it names, or changed after it was signed, an agent device's entry about a project or a board column, and an
  agent device's upload of an entry another device made. A task or an issue moved to another project takes its history
  with it: the first full device to sync after the move, the moving one when it is a full device, encrypts its entries
  again with the new project's key, their content unchanged and no entry added; an agent device never does. A
  board's columns and an issue counter keep none, and neither does a done state settled after a sync or the number the
  sync gives an issue. Deleting a task, an issue or a project to the Trash, and restoring it, is an entry of its own (a
  project's for its whole group). An entry about a comment also names its issue (UC-64).
- Reviewing and undoing the history (UC-69, FR-HI-02 to FR-HI-05): a task's or an issue's detail, a milestone, a
  project's board (History) and a view (View history) open the history panel, its entries newest first, 50 at a time
  with Show more: each names its device, an agent device marked, a removed one "a removed device" and one the device
  list cannot name, offline, "another device", its time, and each changed field's old and new values in words, a
  Markdown text shortened; an issue's lists its comments' entries too, saying which comment. The device list's Changes
  by this device, and an entry's device, open a device's changes across the vault, each naming its item, a link when it
  is here; only the items this device holds keys for are listed. On a full device each entry's Undo, a button named for
  the entry, makes the opposite change of every field it changed through the item's own path (its checks, history and
  sync, completion by column, re-encryption for a move), recorded as an entry naming the one it undoes (a line of its
  signature), shown as undone by it, and itself undoable. Undoing a creation deletes the item as its own deletion does,
  once confirmed (a project's asking where its work items go); undoing a deletion restores it as the Trash does,
  asking for an issue project when its own is gone for good; undoing a move between projects moves it back, unless
  that project is gone. A comment's deletion undone writes it back from the history, its edit gets the old text back,
  its writing is deleted (AF-02). A value the item no longer allows (a deleted milestone, a removed column, a title
  taken, a limit) is refused with the item's own reason, nothing saved; a change of an item in the Trash is undone once
  it is restored. When a field to restore was changed since, the panel lists those fields with their values now and
  restored, and asks Restore anyway or Cancel; Restore anyway restores every field (AF-01). Entries older than a year
  are listed nowhere; each full device removes them from the server as it syncs, as it removes an item's whole history,
  an issue's comments and theirs included, once the item is deleted permanently or purged from the Trash (AF-03,
  FR-HI-05); an agent device deletes none. In the CLI, `mosaic history task <task>`, `issue <issue>`,
  `milestone <project-key> <milestone>`, `project <project-key>`, `view <project-key> <view>` and `device <device>` list
  the same, `--limit` entries at a time, each with its id, and `mosaic history undo <entry-id>` undoes one, `--anyway`
  restoring the fields changed since (without it, exit 8, `history-changed-since`, naming them), `--yes` confirming a
  deletion; an agent device reads its projects' history and is refused undoing (exit 8, AF-04).
- Choosing where to keep the data (UC-54, FR-VK-06, FR-VK-23): a device that opens with no vault asks first, as a radio
  group, where to keep the data: on this device only, a folder on this computer (Windows and Linux), Dropbox, OneDrive,
  or a Mosaic server. OneDrive is listed, saying it comes later (UC-58); the folder is UC-56's and Dropbox UC-57's
  (below), Dropbox saying "not configured in this build" in a build without its app key. A
  server's address, the configured one by default, is checked first: one that does not answer, or not as Mosaic
  (`/api/about` with its version), is said and the question stays open (AF-03); one that does goes on to sign in or
  register (UC-01 to UC-03), and an invitation's or a reset link opened first opens once answered. The web version shows
  its server's address read-only, since its content security policy reaches no other; the installed apps and the CLI
  take any. On this device only, the vault has key pairs, a vault key and a personal content key in secure storage but
  no passphrase, envelope or account, an identifier of the device's own, which signs its history, and the Inbox with
  To do, Doing and Done and a Board view; it opens on the Today dashboard, every feature works on it (issues numbered
  from their project's counter on the device), the app says "Kept on this device: it does not sync" above
  the screen, and nothing is ever uploaded. The web version keeps it in the browser's storage, after warning that
  clearing the site's data deletes it (AF-01). The Windows and Linux apps then ask for the vault folder,
  `Documents/Mosaic` by default or one picked in the system's dialog, which the shell checks it can read and write
  (AF-02 asks for another), admits to the file system access and keeps (`vault-folder.json` in the app's data folder);
  Android offers its own storage or a
  folder picked through the Storage Access Framework. A device signed in, or holding a vault's keys, from before keeps
  them through the build's server and is never asked. The settings show where the data is kept and the vault folder,
  and changing it moves the vault (UC-55, below). In the CLI, `mosaic init` asks the same (the CLI keeps its own data
  folder, so there is no folder to pick), or takes `--keep device|folder|dropbox|server` with `--folder <path>` or
  `--server <url>` and `--no-input`, and
  keeps the answer in `keeping.json` in the data folder; a server answer names `mosaic sign-in` and `mosaic pair`, a
  device answer makes the vault there. Another command run with no vault and no answer says to run `mosaic init`, exit
  9 (`no-vault`); with the vault kept on the computer, `mosaic sync`, `sign-in`, `pair` and the commands that need an
  account say why not, exit 3 (`kept-on-device`), and with the vault synced through a folder or Dropbox the commands
  that need an account or a server do (exit 3, `kept-in-folder`, `kept-in-dropbox`). Signing in or pairing with nothing answered keeps that server as the
  answer.
- Moving the vault to another remote (UC-55): Settings › Where the data is kept › Change where the data is kept, on an
  unlocked full device that is online (an agent device never moves the vault), and `mosaic move` in the CLI. A vault
  kept on the device moves to a Mosaic server, a folder on this computer (Windows and Linux, UC-56) or Dropbox (UC-57),
  a vault on a server, in a folder or in Dropbox moves to a server, a folder, Dropbox or this device alone; OneDrive is
  listed and comes later (UC-58). The server is checked first (`/api/about`),
  then signed in to, or registered on with an invitation, and an account that already holds a vault is refused before
  anything is sent (AF-01); so is a vault larger than the account's quota or holding an item past its item limit, with
  the shortfall in MB or GB (AF-03). The keys go there as they are, nothing encrypted again: from a server, its
  envelopes, wrapped content keys and device list are copied; from the device, a passphrase chosen twice and a new
  recovery key, shown once, wrap the vault key it has (UC-09 around existing keys). Every item and record then goes
  up through sync's upload path, the progress announced politely as "n of m"; what changed meanwhile follows with no
  sync beside it; the remote left records the move (where, when, by which device; recording again answers the same),
  the old session ends, and the app opens again with the new answer to where the data is kept. The vault stays where
  it was, and syncs there, until the move ends: an interrupted move is kept in the device's records and goes on at the
  next start, sending nothing twice (AF-02); cancelling says what stays on the new remote, which a move from a server
  goes on from, and which a move from the device leaves until that account is closed. The other devices' sync is
  answered with the move (410, and the hub's `VaultMoved`): they stop syncing at once, keep their data, and say where
  the vault went. Moved to a server, they sign in there and join it: with the keys they hold, when they were devices of
  the server left and those keys open the vault there, else with the passphrase, the recovery key or a pairing (UC-10,
  UC-13, UC-11); a device removed earlier, whose key was replaced (UC-59), never gets in that way. Moved to one device
  (AF-05), they say "The vault was moved to <device name> and no longer syncs." and offer to keep a copy of their own,
  kept on the device, or to remove it, once asked; their data stays readable until they choose. The web version reaches
  another server only during a move (starting it, going on with it, or following one): its Content Security Policy
  allows any `https:` origin for that, and the server must allow the web version's origin in its
  `MOSAIC_CORS_ORIGINS`. The browser cannot tell a refusal from no answer, so a server that does not answer the web
  version is named with what it must allow ("… must allow <this origin> (MOSAIC_CORS_ORIGINS), or use the desktop app
  or the CLI."), and a device following a move there offers to keep a copy or remove it. The first-open question
  (UC-54) still keeps the web version's own server, read-only. An agent device is told to pair again from a
  full device there. **A move never deletes the vault on the remote it left**: delete it there by closing that account
  (UC-08). So moving back to a server account that still holds the old vault is refused (AF-01) until that vault, or
  its account, is closed there.
- Former devices (UC-55, the owner's decision): the history entries and comments a vault holds are signed by the
  devices that wrote them, which the new remote does not know. The move carries them as former devices: the old
  server's devices (or the device itself, from a device-only vault) are listed on the new server as removed signers
  from revision 0, so their signatures still check the history entries and comments they made, named "<name> (before
  the move)", or "a device from before the move" without a name, never "a removed device". Every item's revision is
  signed again by the moving device on the new server; and, as the one change to the signature rules, a comment's first
  revision there may be uploaded by a full device for a former device that wrote it, the agent rules unchanged. Why:
  re-signing the history would rewrite who did what, and checking it against devices the vault no longer lists would
  reject it all. A comment written before the move under a device's old identifier is no longer that device's own to
  edit, since the device has a new one there.
- Syncing through a folder on this computer (UC-56, FR-RM-02, FR-RM-04): the Windows and Linux apps and the CLI, never
  the web version or Android. In the app, the first-open question's "A folder on this computer" asks for the vault
  folder, then for the folder to sync through, picked in the system's dialog: the shell refuses the vault folder, a
  folder inside it or holding it (links resolved, case ignored on Windows), checks it can be read and written, keeps it
  (`remote-folder.json` beside `vault-folder.json`) and admits it to the file system access, again at every start; the
  page then reads what it holds. An empty folder gets a new vault (UC-09: a passphrase twice and a recovery key, shown
  once), one holding a Mosaic vault is joined (the passphrase, or pairing), and one holding anything else is refused,
  as is mixing two vaults in one folder. `mosaic init --keep folder --folder <path>` does the same in the CLI. The vault
  opens with no account: the sync state shows above the screen, and nothing reaches a server. In the folder, only what
  FR-RM-04 lists, encrypted (layout 1, every JSON file with `"format": 1`): `items/` (one file per item revision),
  `keys/<key id>` (each content key, wrapped by the vault key), `vault/envelopes` (the passphrase and recovery
  envelopes), `vault/devices` (the signed device list), `vault/purged` (the day of the last Trash purge),
  `vault/moved` (where the vault went, after a move) and `vault/lock`, and `pairing/<id>/` while a pairing runs; no
  name, title or path of the vault. **Revision files are named `<number>-<128 random bits>`**: the number is one above
  the revision it was based on (1 for a new item), so the name says nothing readable about the content, and the file's
  header carries the item's id and its base revision in clear, as a server sees them. A device refuses a revision whose
  number is not above the one it holds, as it refuses a rollback from a server (FR-SY-24): an older file copied or
  renamed in is set aside, never applied. So the number of edits of each item is visible in the folder, as it is to a
  server. Every write takes `vault/lock`, created exclusively and naming the program ("the Mosaic app", "the Mosaic
  CLI"); a lock older than 30 seconds is stale and taken over, one that is not is never broken: a writer waits for it up
  to about 60 seconds, then fails "the remote folder is locked by <program>", and its changes stay queued for the next
  sync (AF-02). Files are written whole (a temporary file, then a rename), an upload checks that the item's current
  revision is the one the change was based on, and issue numbers are taken under the lock. The desktop app watches the
  folder (debounced, one second) and syncs when another program changed it, besides at start and after every change
  made here; **the CLI syncs at each command**, as it has no process left running to watch. Joining: with the
  passphrase, or by pairing through files in the folder, the app adding the CLI or the CLI adding the app; adding an
  agent device warns that it will reach every file of the folder (FR-RM-06). Each device makes its own identifier,
  the vault's keys are sealed only to devices the list names, and every device checks the list's signature (a full
  device also its MAC, keyed from the vault key) before it believes it. Devices are listed and removed (UC-14) through
  the folder; renaming does not exist; the keys a removed device held are replaced as on a server (UC-59). A folder
  that is gone, cannot be read, is no longer permitted, or no longer holds the vault (a drive's empty mount point)
  fails the sync with that reason (AF-03): the changes wait, and nothing is read as deleted. A folder keeps no
  tombstones, so a synced item missing from its listing is removed here only when that listing was complete: the vault
  held before and after it, nothing failing midway. Deleting an item removes all its files, the Trash's items past 30
  days are purged once a day by the first full device to sync, and the history's pruning (UC-69) works there too. A
  folder works as a move's source and target (UC-55), and the move is recorded in it.
- Syncing through Dropbox (UC-57, FR-RM-03, FR-RM-04): the web version, the Windows, Linux and Android apps and the
  CLI. The first-open question's Dropbox, Settings › Where the data is kept › Change where the data is kept, `mosaic init
--keep dropbox` and `mosaic move --keep dropbox` connect Dropbox first, with OAuth 2.0 and PKCE, offline access (a
  refresh token) and the app-folder scope only: the web version goes to Dropbox's page and comes back to
  `/dropbox/callback`; the installed apps open it in the system browser and take the code on `127.0.0.1:53917` (a port
  already in use fails the connection, naming it); the CLI prints the address and takes the code Dropbox shows, at a
  terminal or with `--code`/`--dropbox-code`. The tokens are kept in secure storage only, never in the database or the
  vault. In Mosaic's app folder, the vault has the folder remote's layout (layout 1: `items/<n>-<128 random bits>`,
  `keys/`, `vault/`, `pairing/`), encrypted, so the same code runs over it: an empty app folder gets a new vault, one
  holding a vault is joined with the passphrase or by pairing through it (an agent device warned it reaches every file
  there, FR-RM-06), and devices, removal, the Trash's purge and moves work as through a folder.
  How FR-SY-24 holds on Dropbox: every write first takes the folder remote's lock, `vault/lock`, created with Dropbox's
  `add` mode, which fails when the file exists, so exactly one writer holds it (stale after 30 seconds); under the lock
  the writer lists the item's revisions and checks its base is still the latest, and only then uploads the new
  revision, a new file, again with `add`. A file is never overwritten: Mosaic never uses `mode: update` (Dropbox's
  compare-and-swap on a file's revision), because layout 1 never changes a file in place, so there is no file revision
  to compare, and the conflict a stale base means is the item's, which the listing under the lock decides for every
  client and remote alike. The app listens to the app folder's change feed (`list_folder/longpoll`), so a change
  reaches the other devices in under 5 seconds; the CLI syncs at each command. When Dropbox limits the requests or asks
  to back off, Mosaic waits at least as long as it asked, every request of the device paused, and the sync state says
  "Sync delayed" with when it goes on (AF-02; `mosaic sync` exits 6, `drive-rate-limited`). An expired access token is
  refreshed silently; a refresh Dropbox refuses (the access revoked) asks to connect Dropbox again in the settings or
  with `mosaic dropbox connect`, the changes queued (AF-03; exit 7, `drive-signed-out`). Settings › Disconnect Dropbox
  and `mosaic dropbox disconnect` revoke the token when Dropbox answers and forget it in any case; the vault stays on
  the device, unsynced, until Dropbox is connected again (AF-04; exit 7, `drive-not-connected`). A full Dropbox says so,
  the changes queued (AF-05; exit 8, `drive-full`). Dropbox is a move's source and target (UC-55), and a device follows a
  move into Dropbox after connecting it. The tests never reach Dropbox: the core's fake (`FakeDropbox`) answers its
  HTTP API, and the end-to-end suite serves it on `127.0.0.1:4182` to a build made with `VITE_DROPBOX_TEST_API_URL`.
- Replacing the keys after removing a device (UC-59, FR-DV-09, FR-VK-19 to FR-VK-22), on a server, a folder and
  Dropbox, from the app and the CLI. Removing a device makes the keys it held due: an agent device's projects' keys, or,
  for a full device, the vault key and every content key, with any still due from an earlier removal. A full device
  replaces them: an agent device's at once, without asking; the vault key after the vault passphrase, which opens the
  vault's envelope before a new vault key is made, wrapped by the passphrase (a fresh salt) and by a new recovery key,
  shown once. Nothing is kept or sent until the User says they saved it (AF-03: the next start asks again). Then the
  new content keys, wrapped by the new vault key, and the new vault key are sealed to the remaining devices that hold
  them, the items under the old keys are re-encrypted, uploaded and signed by this device ("Re-encrypting: n of m"), a
  revision keeping its change time and its history its author and time, and each old key is retired once nothing the
  vault keeps uses it (history stays readable); the remote refuses to retire one in use. A revision the devices
  rejected under an old key (UC-15 AF-08) is never re-signed: the version this device kept is re-encrypted over it,
  and an item of which no version was ever accepted goes from the remote, through the Trash. One replacement at a time: the
  device claims it for 2 minutes, renewed every 30 seconds while it runs, and another full device says who is at it.
  What it does is kept in secure storage from the confirmation on, so a replacement interrupted, or paused offline,
  goes on at the next start or when the connection returns, sending nothing twice (AF-01, AF-04); a change another
  device made meanwhile under an old key is merged and re-encrypted before that key goes (AF-02). The other devices
  take the new keys at their next sync (the server's `KeysChanged`, or the folder's `sealed/<device>` files, whose new
  vault key also checks the device list's MAC: a MAC that fails without a newer vault key sealed to the device is a
  tampered list), and re-encrypt what they had not sent yet. In the app, the device list offers it after a removal and
  a notice in the shell leads to Replace the keys (`/keys/replace`) while keys are due; once done it offers to change
  the vault passphrase and reminds to change the account password (FR-VK-22). A move of the vault waits until no key
  is due ("Replace the keys first"). Through a folder or Dropbox, the replacement removes the removed device's
  `sealed/<device>` and seals the new keys only to the devices still listed, so its old keys open nothing written after.
- Changing an agent device's projects (UC-60, FR-DV-10, FR-CL-12), on a server, a folder and Dropbox, from the app and
  the CLI. An unlocked full device lists an agent device's projects by name and changes them: Account › Devices ›
  Change projects, or `mosaic device projects <id> --add <project> --remove <project>`. A project given is sealed to
  the agent device's key alone (on a server, `PUT /api/devices/{id}/keys` with no claim; through a folder or Dropbox,
  its entry on the signed device list), and the agent reads all of its items at its next sync, older ones too: it
  reads from the start again, page by page, and an interrupted catch-up starts over. A project taken away goes at once
  (`DELETE /api/devices/{id}/keys/{keyId}`): the remote no longer sends its items to the agent nor takes its changes,
  and its key is replaced right away for the devices that keep it ("Taking X away (n of m): replacing its key.",
  resumed as UC-59 resumes); several projects in one change go one after another. At its next sync the agent drops the
  key and its items, says once that a full device took the project away and that unsent changes in it are lost, and
  refuses to work in it, naming the rule. Items under a key whose successor it holds are re-keyed, never dropped.
  Taking the last project offers to remove the device instead (AF-01, UC-14); declining changes nothing. Offline, it
  says the change needs the connection and changes nothing; an agent device that was offline catches up at its next
  sync (AF-02). An agent device cannot change projects.
- Picking up outside changes (UC-17, FR-SY-17, BR-13): other apps (Obsidian, a text editor, a file manager, a sync
  client) may change the vault folder of the Windows, Linux and Android apps. The app compares the folder with its
  index when it starts on an open vault, when the vault is unlocked, when it comes back to the foreground (the window's
  focus, the page made visible again, Android's resume), and after a device's first sync; requests close together run
  once, never two comparisons at a time, and there is no file watcher. A file whose size and change time are as indexed
  is not read; another is hashed in pieces (BLAKE2b), and one with the same bytes only has its new time kept. Mosaic's
  own writes record their size, time and hash, so they are never taken for another app's. Files and folders whose name
  or a folder's name starts with a dot (`.obsidian`, `.git`, `.draft.md`) are left out, as the tree leaves them out.
  What is new becomes an item of its kind (a `.md` file a note, an `.excalidraw` file a drawing, any other file an
  attachment, an empty folder a folder item), indexed and synced; a changed file is a new revision of its item at the
  file's change time; a file gone and one come with the same bytes, the only ones with them, are a move or a rename of
  the same item, the links to it following as a rename in Mosaic does (UC-20), and any other pair a deletion and a new
  file. A note or drawing open in the editor takes a change in as another device's (UC-19 AF-01): merged with what was
  typed, or the typed text kept and the other version a conflict copy "by another app". A file gone goes to the Trash
  (UC-50), restorable (UC-51), a folder gone with what was in it as one entry, and its pin goes: a note with the text the
  note index last read from it, else the text last synced; a synced drawing or attachment with the bytes the server
  holds for the revision this device has, downloaded and checked, nothing uploaded over them, and when another device
  changed it meanwhile its change wins over the deletion and the next sync brings it back (FR-SY-27, UC-50 AF-06);
  offline, it waits for a later comparison. A file Mosaic never held the bytes of (never synced, never indexed) leaves
  the tree, the search and the pins, the links to it unresolved, with no Trash entry: it stays only in the other app's
  own trash. The tree, the dashboard, the Trash and the drawings show what changed without a restart. A vault kept on
  the device indexes the same and never syncs. A device that never synced leaves new files for the comparison after its
  first sync, which places the server's items first, so no file becomes an item twice (AF-01). A file that cannot be
  read is skipped, listed in the sync region with its path and why (permission denied, or could not be read), read
  again at the next comparison and listed until it is (AF-02). A vault folder gone, unreadable, or whose Android
  permission was taken back is never read as every file deleted: nothing is compared, the sync region says so and offers
  to choose the folder again with UC-54's chooser, and the app starts again on it (AF-03). A folder that lists nothing
  while the index holds files counts as gone, so emptying the folder in another app deletes nothing: delete the notes
  in Mosaic instead, or the folder is asked for again. The Windows and Linux apps never make a vanished vault folder
  again: a write fails until it is put back or chosen again. Settings rebuilds the index on request ("Rebuild the
  index"), its progress announced ("Rebuilding the index… 3 of 12 files", then "Index rebuilt from 12 files"): every
  file read again, each matched to its item by path, then by bytes, nothing made twice and nothing unchanged uploaded
  again; a missing index is rebuilt the same way at start (AF-01, FR-NO-19). The web version's vault is in the browser's
  storage, which no other app reaches: it does not compare, and its rebuild rebuilds the note index from the files it
  holds. An agent device holds no notes and does not compare.
- Moving tasks (UC-34): a task's card is dragged onto another column, to its end, or onto another card, before or after
  it; from its focused title, Alt and the arrow keys move it up or down its column or to the same place in the column on
  either side, the focus staying on it; each move is said on the board. A task in the board's last column is done, its
  card ticked and struck through, and one moved out of it is open again; ticking a card moves it to the end of the last
  column, and unticking it to the end of the first. A card takes a position between its new neighbours, so two devices
  moving cards offline keep both moves. A column moved or removed so that another is last makes that column's tasks
  done and reopens the old last column's; when two devices' changes leave a task done out of the last column, or open
  in it, a full device puts its done state back in line with its column after the next sync.
- Repeating tasks (UC-35): the task dialog's Repeat setting makes a task repeat on a schedule, every week on chosen
  days, every month on a day (a month without that day takes its last day), or every N days, weeks or months counted
  from its due date, or N days after it is completed; Stop repeating ends it, the task and its due date staying. A task
  without a due date gets the first day the rule allows from today on the device's calendar, today included, or from
  its start date when that is later; one with a due date keeps it. A rule with no day of the week, or a number below 1
  or above 999, is refused under the setting. A repeating task's card shows a ↻ sign whose name says the rule. The
  rule is one field of the task's encrypted record, so of two rules set offline on two devices the later one is kept
  whole. Issues never repeat.
- Completing tasks (UC-36): a repeating task made done, by its Done box, a drag or a keyboard move into the last column,
  or its column made last, gets its next occurrence at the end of the first column, the board saying when it is next
  due. It carries the task's title, description, tags, estimate, links, subtasks (unticked), due time and rule; its due
  date is the next the schedule allows after the due date, or after the completion date when it has none, stepped on to
  today or later when the task was overdue, or the completion date on the device's calendar plus the days after
  completion; its start date moves as many days. Every N months keeps the day of the month the rule started on, set
  when the rule is saved and when the due date is changed, so the 31st falls on a shorter month's last day and comes
  back after it. The next occurrence's identifier is derived from the completed one's under the project's content key,
  which the server never holds: two devices completing one occurrence offline make the same occurrence, which merges as
  one, and its fields are written as if before any change, so an edit made to it meanwhile wins. A task keeps one open
  occurrence at a time: a done occurrence reopened and done again makes none, nor does one whose next occurrence is in
  the Trash. Reopening a completed occurrence leaves its next one as it is. Settling a done state after a sync makes
  none. An agent device makes it in its project, without links.
- Turning a checklist line into a task (UC-37): an unticked checklist line of a note with text, `- [ ] Buy paint` (the
  marker `-`, `*`, `+`, `1.` or `1)`), offers Make a task beside it in live preview and in read mode, and
  Ctrl+Shift+Enter (Cmd+Shift+Enter on a Mac) makes one of the line at the cursor in either writing mode. Lines in
  fenced or indented code, `%%` comments, inline code and front matter are not checklist lines. The task form opens
  with the line's text, trimmed, as the title, the note linked and the Inbox picked; another project can be picked, an
  issue project making it an issue (UC-61). A text over 200 characters puts its first 200 in the title and the rest in
  the description, both editable, which the form says (AF-01). The task is created at the end of the project's first
  column, linked to the note, and the line becomes `- [Buy paint](mosaic://task/<id>)`: its indentation and marker
  kept, its checkbox dropped, `[` and `]` in its text escaped. The note is saved then; when it changed meanwhile, the
  same unticked line is found by its text, and when it is gone or several lines have it, the note is left as it is and
  the app says so. A checklist line is never a task of its own: it shows in no project's view, and ticking it changes
  only the note (FR-TK-18). A link to a task, clicked with Ctrl in edit mode or plainly in live preview and read mode,
  or Alt+Enter at the cursor, opens the task's board with the task open (`/tasks/<id>`); a task in the Trash or not on
  the device says so. The installed apps open `mosaic://task/<id>` links the same way; other `mosaic://` links open
  nothing.
- The Today dashboard (UC-38, FR-TD-01): signed in with the vault unlocked, the app opens on it at `/`; signed out or
  locked, the home screen shows as before. It lists the open tasks due today or overdue from every project, the Inbox
  included, by this device's calendar: the overdue first, the oldest first, marked "Overdue" in words; then today's by
  due time, those without one last, then by title. Each shows its title, project and due date and time, and opens its
  board with the task open (`/projects/<key>?task=<id>`). With nothing due or planned it says the day is clear (AF-01).
  Then the pinned notes, by title, and the 8 notes changed most recently on any device, newest first, the pinned ones
  left out, each opening in the notes area, with New note; links to the calendar (UC-40), the boards and the drawings
  (`/drawings`, the vault's drawings, each opening in the canvas); and the version, server and data status of this
  device. The lists are
  read again after each sync and at the local midnight, or when the app shows again or takes the focus on a new day
  (AF-03). Every revision carries, encrypted in its header, the time its content or name last changed (`changedAt`),
  which orders the recent notes alike on every device; a revision without one is ordered by when this device received
  it. Each section is a headed region of its own, so the sections of later use cases sit beside them: today's events
  (UC-41, UC-43) above the due tasks, the milestones due (UC-65) after the suggestions, and the Pomodoro (UC-45)
  among the links. Pomodoro (UC-45) adds Focus beside the heading, ▶ on the tasks due and planned, the session on, and
  the Pomodoro view among the links.
- Planning a work item for today (UC-39, FR-TD-03 to FR-TD-05): an open task is added to today in one action from its
  dialog (its Today part), from its card (a compact "+ Today" button after its Done box and title, reached by
  keyboard) and from the dashboard's suggestions; a planned one says so ("Planned for today", or "Planned Dec 7" for an
  earlier day) and is removed the same ways. Nothing is offered for a done task (AF-02), one due today or overdue,
  which is listed already (AF-01), or one in the Trash. The plan is the field `plannedFor` of the work item's record,
  today's date on the device's calendar, so it syncs to every device and two devices planning and unplanning it offline
  keep the later change; removing it clears the field. The dashboard lists, under "Planned for today" after the due
  tasks, every open task planned for today or an earlier day until it is done, the oldest plan first, then by title,
  an earlier day's plan said; a task both due and planned shows once, among the due. Under "Suggestions" it offers up
  to 8 open tasks neither planned nor due: those whose start date has come, the latest start first, then those due
  within the next 7 days, the soonest first, each saying why ("started Dec 7", "due Dec 11") with Add to today; on a
  clear day they follow the clear-day message. A plan made on another device shows as sync brings it, and on a new day
  today's plans read as an earlier day's. A repeating task's next occurrence is not planned: the plan stays with the
  occurrence completed. An agent device plans its projects' tasks, as it edits them.
- The calendar (UC-40, FR-CA-01, FR-CA-06), at `/calendar` and linked from the dashboard: the month (its weeks from
  Monday, a day with more than 3 entries showing 2 and "+N more", which opens the day), the week and the day (an hour
  grid under an all-day row) and the agenda (the days with entries from the first day shown through the next 30, the
  empty ones left out), today marked in each. Previous, next and Today move between periods (Today follows the day as it
  changes); the view and the day are in the address, `/calendar?view=week&date=2026-12-09`, so a reload and the history
  keep them. On it are the tasks with a due date, from every project, the Inbox included, on that date, as this device
  holds them: at their due time in the week and day views, in the all-day row without one; done ones stay, muted, struck
  through and ticked, so the calendar shows what happened. Following one opens its dialog on its board. Each entry is
  in its kind's color, one per kind and the same in every vault: the work items a fixed color, Mosaic's events (UC-41)
  the accent, a subscribed calendar (UC-43) the color chosen for it; and each says its kind, title, project, time and
  done state in its accessible name, never by color alone. The days are a grid (the agenda a list): the arrow keys move
  a day or a week, Home and End to the week's ends, Page Up and Page Down a period, and Enter opens the day. The entries
  are read again after each sync and the day moves at the local midnight, as on the dashboard. Mosaic's events are on it
  too (UC-41), and the subscribed calendars' events (UC-43), as a kind of entry beside them.
- Events (UC-41, FR-CA-02 to FR-CA-05): New event on the calendar, a day's empty space in the month or a time slot in
  the week and day views opens the event's dialog: a title, a start and an end (or All day and its date), a place,
  notes, reminders before the start and a repeat (every N days, weeks on chosen days, months on the start's day of the
  month, or years, ending never, on a day or after up to 999 times). A title is needed and the end must be after the
  start, each refusal said under its field. An event is a synced, encrypted item merged field by field; its repeat is an
  iCalendar rule (RRULE) kept with the time zone of the device that set it, so a meeting at 09:00 stays at 09:00 across
  daylight saving changes and shows at the matching time in another zone, and a rule the form cannot show is kept as it
  is and shown as "Custom repeat". Each occurrence of a repeating event is on its day, computed for the days shown only,
  in the event color, its kind, title, place, times and whether it repeats in its accessible name. Opening one opens its
  dialog; saving or deleting an occurrence asks "this occurrence or the whole series": this occurrence alone keeps its
  own title, times, place, notes and reminders from then on, or is skipped; the whole series changes every occurrence,
  moved as the one open was, or goes to the Trash. Two devices changing different occurrences keep both changes; the
  same occurrence keeps the later one. Moving the whole series moves its changed and skipped occurrences with it;
  making it all day or timed, or changing its repeat, forgets those of the occurrences it no longer has. A deleted event is its own entry of the Trash, restored or deleted permanently as a task is. Reminders
  appear on Android, scheduled with the system so they show while the app is closed, on time, as exact alarms (the
  app declares the exact-alarm permission for UC-45; the next 30 days, at most 200), and on the desktop and web while
  Mosaic is
  open, those missed in the last 15 minutes when it starts; each device notifies each reminder once, keeps what it did
  on the device and forgets it at sign-out, and the notification says the title and time only. The browser's
  permission is asked when a first reminder is set.
- Rescheduling on the calendar (UC-42, FR-CA-07): a work item is dragged onto another day (a day of the month, a column
  of the week or the day, its time slots and all-day row included, or a day of the agenda), or moved by Alt and the
  arrow keys while focused, a day left and right and a week up and down; its due date becomes that day, its due time
  stays and its start date moves by as many days, and the calendar says "Moved “Pay rent” to Thursday, December 10,
  2026." Done ones move too. It saves and syncs as any edit, merged field by field. A repeating task's occurrence moves
  alone: its rule and the day every N months keeps stay, and it remembers the day its rule gave it (`scheduledFor` in
  its record), so its next occurrence is the rule's first day after both that day and the day it moved to; a due date
  changed in the task's form moves the whole series instead, as before. Events are not dragged: they change in their
  dialog, and a subscribed event (UC-43) never moves.
- Subscribed calendars (UC-43, FR-CA-08 to FR-CA-12): Subscribed calendars, on the calendar, lists them, each with its
  color, named in words too, and when this device last refreshed it; Refresh fetches them all again, and the form
  subscribes to another by its name (1 to 100 characters), its private iCalendar address (`https://` or `http://`; a
  `webcal://` address is refused, pointing to its `https://` one) and a color of a palette of 8 (blue, green, gold,
  orange, red, pink, brown, indigo, each with a light and a dark value), the first unused preselected. The feed is
  fetched and read before anything is saved: at most 10 MB, within 20 seconds and 3 redirects, and up to 20,000 events;
  each failure is said under the address. The subscription is a synced, encrypted item, merged field by field, so every
  device of the account has it; the feed is cached on each device alone (in its SQLite records, on the Origin Private
  File System on the web), never synced, and cleared at sign-out. Its events (read with ical.js: repeats, exceptions,
  moved and cancelled occurrences, all-day events of several days, time zones by VTIMEZONE or IANA name, floating
  times on the device's clock) are on the calendar in every view, read-only, in their calendar's color, each named
  "Subscribed event" with its calendar's name; opening one shows its title, times, place, description as plain text,
  never as markup, and calendar, and nothing edits, deletes or moves it. Each device refreshes the feeds when the app
  starts, every 30 minutes while it is open, once a sync brings a subscription it never fetched, and on Refresh;
  nothing runs in the background, on Android either. A refresh that fails keeps the events fetched before, marked
  (dashed, and "possibly out of date" in their names), and the calendar says the calendar may be out of date and when it
  was last refreshed. The installed apps fetch feeds directly, through Tauri's HTTP plugin; the web version cannot
  reach other sites, so it fetches them through the server's pass-through (mosaic-api's `POST /api/calendar-feed`,
  which fetches public addresses only, 60 times an hour per account), and its form says first that the server sees the
  calendar on its way and keeps neither. Without a server, the web version cannot fetch any (AF-06).
- Removing a subscription (UC-44, FR-CA-13): each subscribed calendar in Subscribed calendars has a Remove, which asks
  first, naming it and saying it is not kept in the Trash; Cancel or Escape changes nothing (AF-01). Removing it
  deletes it at once (the owner's decision of 2026-12-10): it goes through the Trash straight to its permanent deletion
  (UC-52), so it is never listed there and cannot be restored, and its events leave the calendar in every view at once,
  this device's copy of its feed deleted with them. Sync deletes it on the other devices, which drop it and delete
  their copy of its feed; its removal wins over a rename or color change another device had not synced yet, which is
  dropped (FR-SY-27 and FR-SY-28 do not keep it), and a device that finds it in the Trash, removed elsewhere while the
  deletion was on its way, takes it as removed. A refresh in flight for it caches nothing of it.
- Starting a Pomodoro session (UC-45, FR-PO-01 to FR-PO-04, FR-TD-08, FR-TD-09): Focus, beside the dashboard's heading,
  starts a focus session on its own in one press, and ▶ on each task the dashboard lists, due today, planned for today
  or suggested, starts one for it; the dashboard's links lead to the Pomodoro view (`/pomodoro`),
  which has Focus and today's due and planned tasks, each with ▶. The session runs for the focus length of the Pomodoro
  settings, 25 minutes until changed (UC-49; short and long breaks of 5 and 15 minutes, a long break every 4).
  It is a synced, encrypted item, merged field by field (§4.14: its kind, work item, start, end, state, and the device
  that started it), so every device shows it after its next sync; each shows the time left, counted down each second
  from the stored end time on its own clock, the end time and the work item, or that it ended. A vault has at most one
  session on: with one running or paused, Focus and ▶ ask first, naming it and its time left, Keep it (focused first)
  or Escape changing nothing, Stop it and start stopping it (state Stopped, not done) and starting the new one (AF-01).
  A session started offline syncs later (AF-02); when two devices each started one meanwhile, every device keeps the
  later start, ties broken by id, stops the earlier (the owner's decision of 2026-12-10), and the device that started
  the stopped one says "Your focus session was stopped: a session started later on <device>." until dismissed. Its end
  is notified as reminders are: Android schedules it with the system as an exact alarm, so it rings on time with the
  app closed, and each device that shows the session schedules its own, cancelled when the session stops; the desktop
  and web notify it while Mosaic is open, one missed in the last 15 minutes when it starts ("Focus session over",
  "Time for a break."). The browser's permission is asked within the press that starts the session; without it, the
  countdown shows anyway and says the end will not ring on this device (AF-03). The focus history (UC-48) and the settings
  (UC-49) are below.
- Pausing, resuming and stopping a Pomodoro session (UC-46, FR-PO-06, FR-PO-07): the session on has Pause, or Resume
  once paused (one button, which keeps the focus), and Stop, on the dashboard and the Pomodoro view; a session whose
  end has passed has neither. Pause records the pause time and shows "Paused, <time left> left.", the time left no
  longer counting down; Resume sets the end to now plus the time left at the pause; Stop marks the session Stopped,
  never counted as done, and none is on. Each acts on the session shown: one stopped meanwhile on another device is
  refused, saying why. Every change is saved as the session's fields and syncs as they do (step 4): the other devices
  show it after their next sync, live, or once back online (AF-02). Each change writes the state and the pause time
  together, a resume the end with them, and every stop clears the pause time, so when two devices change the session
  at once and the later change to each field wins (AF-01), every device ends with the same session, paused exactly
  while it has a pause time; a change is stamped after the one it replaces when this device's clock is behind. The
  notification of the end follows: a pause or a stop cancels Android's exact alarm, and a resume gives the system the
  new end; the desktop and web stop waiting for the end, or wait for the new one; each other device does the same
  when the change syncs in.
- Finishing a Pomodoro session (UC-47, FR-PO-04, FR-PO-08, FR-PO-11): a session's end rings on every full device as
  UC-45 schedules it, a break's saying "Break over", "Time for the next focus session."; it keeps ringing when another
  device marked the session completed first, even on a clock ahead of this one's. The first device to see the end marks
  the session Completed: the app at the end of the session shown, and every device at load and after each sync, so
  one opened later completes a session whose end passed while none was running (AF-01). The completion writes the
  state and the pause time together, so two devices completing it at once write the same record; a session a later
  start stopped is never completed. With none on, the dashboard and the Pomodoro view say when the session ended and
  offer what comes next (step 4): after a focus session a short break, or a long one once the focus sessions completed
  since the last long break, on the same day by the device's calendar, reach the settings' number (4 until changed,
  UC-49) (the owner's
  decision of 2026-12-10: a stopped session never counts, a skipped break does not reset the count, a new day starts it
  again); after a break, the next focus session, on its own (AF-02). Start the break, or Start focusing, starts it as
  Focus does, asking first when a session is on; Skip stops offering it on this device only: the offer is each
  device's own, never synced. A break is a session of its kind, for no work item, as long as the settings say (5 and 15
  minutes until changed), with Pause and Stop, shown as "Short break" or "Long break". A completed focus session for a
  task counts toward it (step 3): the offer says "“<title>”: 1 of 2 sessions.", and the task's card and detail show
  its completed focus sessions beside the estimate, "1 of 2 sessions", above it once past it (AF-03), counted from the
  completed sessions, never stored, so two devices completing one count it once.
- Reviewing the focus history (UC-48, FR-PO-10): the Pomodoro view links to the focus history
  (`/pomodoro/history`), which opens on this week, from Monday as the calendar's weeks. Today, This week and This month
  each step to the period before or after (‹ and ›), and From and To show a range of days (the owner's decision of
  2026-12-10); the period is in the address (`?period=day|week|month&date=`, `?period=range&from=&to=`). It sums the
  completed focus sessions of the period, never a stopped one nor a break, each on the local day it ended, in a table
  per day, per project and per work item, with the total; a session for no work item is under "No work item", of no
  project. A session counts the length it started with, which its record keeps from its start (the owner's decision of
  2026-12-12), so a pause never counts as focus; a record made before counts from its start to its end. A period
  without any says "No completed focus sessions in this period." (AF-01). A work item in the Trash keeps its title and
  project, marked "(in the Trash)"; one deleted permanently or purged shows as "Deleted work item", of no project
  (AF-02). The sums are read again after each sync, a session whose end has passed completed first.
- Adjusting the Pomodoro settings (UC-49, FR-PO-09): the Pomodoro view links to the Pomodoro settings
  (`/pomodoro/settings`), a form of four labelled fields, Focus length, Short break, Long break and Sessions before a
  long break, showing the vault's settings, 25, 5 and 15 minutes and 4 until changed (step 1), each with its range.
  Save checks and saves them (step 2): each is a whole number from 1 to its most, 240 minutes of focus, 120 for each
  break and 12 sessions (the owner's decision of 2026-12-12); one that is not says why under its field, which takes the
  focus, and nothing is saved (AF-01). They are one record of the vault, encrypted with the personal key, synced and
  merged field by field, a change writing only the values it changes, so two devices changing two values keep both;
  its identifier is derived from the personal key, so two devices making it before they sync make one. Every device
  takes them for the next session it starts and for the break it offers (the sessions before a long break counted by
  the settings when it is offered); a session running or paused keeps its end and its length (AF-02). They are read
  again after each sync.
- The Inbox (FR-PJ-03): every vault has one, a normal project named Inbox with the key `inbox`, the columns To do,
  Doing and Done and a Board view, listed first. It can be renamed and given another key, but no other project can
  take the name Inbox or the key `inbox`, even then, and the Inbox can take them back. The device that creates the
  vault makes it, and a full device that unlocks, recovers or pairs into a vault made before the Inbox existed makes it
  then. Its items' identifiers and its content key are derived from the vault key, so two devices making it at once,
  online or not, make the same Inbox, which syncs into one; a rename made since wins over them on every device.
- Reading the plans and policies (UC-71, FR-BL-13): Account › Plans (`/account/plans`) asks the server what it offers,
  without a session (`GET /api/server`). A server with payments shows its plans, Sync, Sync Plus and Sync Pro, each
  with its storage, its largest item and its monthly and yearly prices in every currency the server answers (US
  dollars and Brazilian reais, any other shown in its own format), saying that the card pays in reais or dollars as the
  billing country decides, linked to the prices, terms and refund policy, with a Subscribe per plan and period (UC-72). A
  server without payments says it has no plans and shows its limits, the storage per account and the largest item,
  "No limit" where it sets none (AF-01). A server that cannot be reached shows "The plans cannot be shown now", with
  Try again (AF-02). A vault kept on the device, in a folder or in Dropbox has no server, and no plans to show. The
  sign-in and account screens link the public pages, which the app also shows at the same paths.
- Subscribing to a plan (UC-72, FR-BL-01, BR-67): on a server that takes payments, an account without a live plan is
  told plainly that syncing needs one, in the sync status (with See plans) and in Account › Plans; the vault keeps
  working on the device, and its changes wait there. Subscribe, per plan and period, asks the server to open Moneta's
  hosted checkout (`POST /api/subscription/checkout`, which sends Moneta the account's public identifier, signed, and
  nothing else) and opens the address it answers: the web version in a new tab (the same tab when the browser blocks
  it), the installed apps in the system's browser through the shell's `open_billing_page`, which opens only an `https`
  address on a host name, with no user name and nothing unprintable (`crates/mosaic-open`); the app checks the same
  before asking. The card is entered on Moneta's checkout only, and Stripe processes it. Paid, the checkout sends the
  tab to the web host's `/subscribed`, which says to go back to Mosaic; left without paying, to `/checkout-closed`,
  which says nothing was charged. The app shows the payment as waiting until the server's `SubscriptionChanged`
  arrives, or a read of the subscription (`GET /api/subscription`, on reconnecting and every 5 seconds while waiting,
  for up to an hour) finds it active; it then shows the plan, and sync resumes at once, so the changes the server
  refused for want of a plan go up. Closing the checkout or a failed payment changes nothing (AF-01, AF-02): "I closed
  the checkout without paying" stops the waiting, and the plans stay offered. With a live plan, a grant or a
  subscription suspended for a payment overdue, Account › Plans shows it and no Subscribe (AF-04).
  Moving the vault to a server that takes payments, from an account there with no plan, is refused before anything is
  sent (`move-subscription-required`).
- Changing the plan (UC-73, FR-BL-05 to FR-BL-07): with an active paid plan, Account › Plans offers Change to every
  other plan and period. A click asks the server what the change would do (`POST /api/subscription/change/preview`)
  and shows it to confirm, as Moneta decides it and the server answers it: a longer period applies now, the year
  charged less a credit for the month unused; within the same period, a bigger plan applies now, the difference for
  the rest of the period charged; a shorter period, or a smaller plan, applies at the renewal on its date, nothing
  charged now. Each adds the new price each month or year, in every currency it is sold in. A bigger plan, monthly,
  from a yearly one waits for the renewal too, and the confirmation adds "To get the space now, change to <plan>,
  yearly." Confirmed (`POST /api/subscription/change`), a change at once waits for Moneta as a payment does,
  until `SubscriptionChanged` shows the plan; a scheduled one shows "Changes to <plan> on <date>" with Keep my plan
  (`DELETE /api/subscription/change`, AF-04). A smaller plan the data does not fit is refused, saying how much to
  delete first (AF-02); should the data outgrow a scheduled one, Account › Plans and the sync status say how much to
  delete before the renewal, from the server's warning days (AF-03), and after it the full quota says how much to
  delete to sync again. The sync status's See bigger plans opens Account › Plans. A grant, a past-due plan, an overdue
  one and a cancelled one offer no Change, saying why.
- Managing billing in Moneta's customer area (UC-74, FR-BL-08): with a paid plan, Account › Plans shows Billing, with
  Manage billing (a grant shows none). A click asks the server for a session link of the customer area
  (`POST /api/subscription/portal`, which asks Moneta with Moneta's customer alone) and opens it as the checkout opens.
  The link is never kept: it lets whoever holds it into the customer area for a while. The card, the bills, the
  receipts, refunds and cancelling are there, and Mosaic never sees them; leaving it sends the tab to the web host's
  `/billing-done`, which says to go back to Mosaic. When the app comes back into view, it reads the subscription again,
  and `SubscriptionChanged` tells it too: a cancellation shows the plan cancelled, active until the end of the period
  paid (AF-01), and once that period is over, ending shortly as the payment is settled. Billing says a refund of a
  payment can be asked for there within 7 days of it, refunded in full and ending the subscription at once, and links
  the refund policy (AF-02).
- A payment late or overdue (FR-BL-15): while Moneta retries a failed renewal, the plan shows "payment late: it is
  being retried", syncing goes on, and the sync status and Billing say to check the card in the customer area. Once
  Moneta suspends the subscription for the bill overdue, the server refuses uploads with `402`: sync pauses rather than
  failing ("Sync paused: the payment is overdue, n changes waiting"), with no retry timer, the changes waiting on the
  device and nothing deleted (no deletion date). The sync status links to paying in the customer area, and Billing's
  button reads Pay the overdue bill. Paid, `SubscriptionChanged` resumes sync, as do reconnecting, a save and Sync now.
- Ending a subscription (UC-76, FR-BL-09, FR-BL-10): once the subscription ended (its period over after a
  cancellation, a refund, or a grant's end), `GET /api/subscription` names `vaultDeletesAt`,
  and the sync status and Account › Plans say "Your subscription ended, so syncing stopped. Your data stays on this
  device. The server deletes its copy of the vault on <date>", with Subscribe again (Account › Plans, AF-01) and Move
  the vault (Settings, UC-55). `SubscriptionChanged` tells it live; the date comes from the subscription read again.
  Once the server deleted the vault, it answers `410` with the deletion's message: the device stops syncing, keeps
  that across restarts (the `mosaic.vault-deleted` setting), and offers Upload the vault again
  (`/vault/upload-again`), from an unlocked full device with a subscription live again. That screen says first that
  the vault goes up under a passphrase chosen now with a new recovery key, that the old recovery key stops working,
  that the new one is shown once, and that the other devices catch up by themselves; then the passphrase twice, the
  recovery key with "I saved the recovery key somewhere safe", and the items going up, "n of m" (`POST /api/vault`
  with `vaultKeyVersion`, the version this device holds). The first device to upload it wins; another one is told so
  and syncs with it. The vault key and the content keys stay the ones the devices hold. Every other full device, at
  its next sync, reads what the server holds again and sends what it has that the server lacks. A device signing in
  afterwards is told to upload it from a device that holds it, and that without one closing the account starts over
  (UC-08); no new vault is offered over the deleted one. An agent device stops syncing, and once the vault is up again
  says "Give this device its projects again from a full device (Account › Devices › Change projects)" (UC-60): the
  deletion took its projects' keys.
- Granting a plan (UC-77): the server's owner, Heimdall's Scope Admin of Mosaic's scope, signs in with "Sign in as the
  server's owner" ticked on the sign-in screen (`owner: true`, carried to the two-factor answer; Google is not offered
  while it is ticked), and asks for a password reset with "I am the server's owner" on the forgot-password screen,
  which answers as for a User: the link opens the app's own reset page. It is a choice, never tried after a User's
  sign-in failed. The owner grants plans with the CLI (`mosaic admin grant`). A granted plan shows on Account › Plans
  as "Your plan: Sync Plus, granted by the server's owner. Ends on <date>." (or "No end."), and on Account as "Granted
  by the server's owner: Ends <date>" or "No end", never as a renewal; `SubscriptionChanged` tells the account's
  devices of a grant or its removal live, and a removed grant ends as any subscription does (UC-76).
- The public pages, `/features`, `/prices`, `/terms`, `/refund-policy` and `/privacy`, and the three pages Moneta sends
  a buyer back to, `/subscribed`, `/checkout-closed` and `/billing-done` (out of the navigation), are written at build
  time from the app's own components (`apps/app/src/public-pages`, by the Vite plugin `apps/app/scripts/public-pages.ts`) into
  `dist/pages/`, as static HTML with no script, each linked to the others; `npm run dev` serves them too. The plans'
  figures come from one place, the core's `PLAN_CATALOG` (`packages/core/src/billing/plans.ts`), tested against the
  requirements' table: sizes in powers of 1024, shown as GB and MB as the app shows every size. The terms, refund
  policy and privacy notice say only what the requirements fix, each with a note that the owner's full text replaces
  it before the hosted service opens. The privacy notice is the one the registration screen shows (FR-AC-14).
- The web version's image (`apps/app/web/Dockerfile`, built from the repository's root) serves the app, `/healthz`,
  the public pages: `/features`, `/prices`, `/terms`, `/refund-policy`, `/privacy`, `/subscribed`, `/checkout-closed`
  and `/billing-done`, from the build's `pages/`.

## The CLI

`mosaic` is the vault at a terminal, for people and for scripts and agents: what the app does, with every value an
option and a `--json` result (FR-CL-02). Each release of the app attaches the CLI for Linux and Windows:

| File                                    | Holds                                                                |
| --------------------------------------- | -------------------------------------------------------------------- |
| `mosaic-cli-<version>-linux-x64.tar.gz` | `mosaic` and the keychain's add-on `keyring.linux-x64-gnu.node`      |
| `mosaic-cli-<version>-windows-x64.zip`  | `mosaic.exe` and the keychain's add-on `keyring.win32-x64-msvc.node` |

Extract it into a folder of its own, keep the add-on beside the executable, and put that folder on your `PATH`:

```bash
mkdir -p ~/.local/lib/mosaic-cli
tar -xzf mosaic-cli-<version>-linux-x64.tar.gz -C ~/.local/lib/mosaic-cli
chmod +x ~/.local/lib/mosaic-cli/mosaic
echo 'export PATH="$HOME/.local/lib/mosaic-cli:$PATH"' >> ~/.profile   # then open a new terminal
mosaic init
```

On Windows, extract the zip into a folder such as `%LOCALAPPDATA%\Programs\mosaic-cli` and add that folder to your
`Path`. `mosaic init` then asks where the data is kept and joins the vault (see below); `mosaic --help` lists every
command, and `mosaic help <command> <subcommand>` gives one's options, its `--json` shape, its errors and examples.

What the CLI leaves to the app, on purpose: creating a vault on a server account (the app shows the recovery key once
and asks for it to be written down), approving a pairing and signing in with Google, which need a person at a screen
(`mosaic device add` and `mosaic sign-in --google` do both at a terminal), drawing on a canvas (`mosaic drawing create`
makes an empty drawing, `mosaic drawing export` draws one), and the device's own appearance (theme, writing mode, the
roadmap's place). Renaming a device, setting up two-factor sign-in and showing the recovery key again are in neither
the app nor the CLI. Not in either yet: syncing through OneDrive (UC-58), billing in Moneta's customer area (UC-74) and the owner's grants (UC-77). A
known gap of the CLI: diagrams inside a quote or a list are drawn by the app but not found by `mosaic diagram`, which
reads the note's top-level ` ```mermaid ` blocks.

```bash
mosaic --version
mosaic --help
mosaic about --json
mosaic sign-in --email ada@example.com
mosaic sign-in --google
mosaic register --invitation "https://<web host>/invitation?code=…"
printf '%s\n' "$PASSWORD" | mosaic register --json --no-input --invitation "$CODE" --name Ada --email ada@example.com --password-stdin --accept-privacy-notice
printf %s "$PASSWORD" | mosaic sign-in --json --no-input --email ada@example.com --password-stdin --code 123456
mosaic sign-in --code 123456 --json
mosaic sign-in --resend-code
mosaic forgot-password --email ada@example.com
mosaic sign-in --owner --email grace@example.com
printf %s "$PASSWORD" | mosaic admin grant ada@example.com --plan sync-plus --until 2099-12-31 --json --no-input --password-stdin
mosaic admin grant ada@example.com --remove
mosaic reset-password --token 'https://<web host>/reset-password?token=…'
mosaic session renew --json
mosaic account --json
mosaic account close
mosaic vault unlock
printf %s "$PASSPHRASE" | mosaic vault unlock --json --no-input --passphrase-stdin
printf %s "$PASSPHRASE" | mosaic init --keep folder --folder ~/Sync/Mosaic --passphrase-stdin --yes --no-input
mosaic init --keep dropbox
printf %s "$PASSPHRASE" | mosaic init --keep dropbox --dropbox-code "$CODE" --passphrase-stdin --yes --no-input
mosaic init --keep folder --folder ~/Sync/Mosaic --pair-code ABCD-EFGH --name "Build agent" --json --no-input
printf '%s\n%s\n' "$PASSWORD" "$PASSPHRASE" | mosaic init --keep server --email ada@example.com --password-stdin --passphrase-stdin --json --no-input
mosaic dropbox connect
mosaic dropbox connect --code "$CODE" --json --no-input
mosaic dropbox disconnect
mosaic vault change-passphrase
printf '%s\n%s\n' "$CURRENT" "$NEW" | mosaic vault change-passphrase --json --no-input --passphrase-stdin
mosaic vault recover
printf '%s\n%s\n' "$RECOVERY_KEY" "$NEW" | mosaic vault recover --json --no-input --passphrase-stdin
mosaic vault upload-again
printf %s "$PASSPHRASE" | mosaic vault upload-again --yes --json --no-input --passphrase-stdin
mosaic pair --code 7KQM-4WXD --name "Build box"
mosaic device add
mosaic device list --json
mosaic device remove <id> --yes
printf %s "$PASSPHRASE" | mosaic device remove <id> --yes --json --no-input --passphrase-stdin
mosaic device projects <id> --add web --remove api --json
mosaic keys replace
mosaic sync --json
mosaic sync status
mosaic move --keep server --server https://mosaic.example.org --email ada@example.com
printf '%s\n%s\n' "$PASSWORD" "$PASSPHRASE" | mosaic move --keep server --server https://mosaic.example.org --email ada@example.com --password-stdin --passphrase-stdin --yes --json --no-input
mosaic move --keep device --yes
mosaic move --keep folder --folder ~/Sync/Mosaic --yes
mosaic move --keep dropbox --yes
mosaic move status
mosaic move cancel --yes
mosaic move follow --email ada@example.com
mosaic move follow --keep-copy
mosaic note create Idea --folder Projects --json
mosaic note templates-folder Templates
mosaic note create Standup --template Meeting
mosaic note templates --json
mosaic note edit Projects/Idea
printf '# Plan\n' | mosaic note edit Plan --stdin --json --no-input
mosaic note attach Projects/Idea ~/Downloads/sketch.png --json
mosaic note attachments-folder Media
mosaic note pin Projects/Plan --json
mosaic note unpin Projects/Plan
mosaic note pinned
mosaic note conflicts --json
mosaic note list --folder Projects
mosaic note show Projects/Idea --json
mosaic drawing create Plan --folder Sketches --json
mosaic drawing list
mosaic drawing export Sketches/Plan --format png
mosaic drawing export Sketches/Plan --format svg --output ~/plan.svg --json
mosaic diagram list Projects/Plan
mosaic diagram export Projects/Plan --format png
mosaic diagram export Projects/Plan --number 2 --format mmd --output flow.mmd --json
mosaic folder create Projects
mosaic note move Idea Projects --json
mosaic note rename Projects/Idea Plan
mosaic folder rename Projects Work --json
mosaic folder move Work Archive
mosaic drawing rename Sketches/Plan Route
mosaic drawing move Sketches/Route Archive --json
mosaic attachment rename attachments/sketch.png floor.png
mosaic attachment move attachments/floor.png Archive
mosaic note delete Projects/Idea --json
mosaic drawing delete Sketches/Plan
mosaic attachment delete attachments/sketch.png
mosaic folder delete Archive --json
mosaic project create --kind normal "Home renovation"
mosaic project create --kind issue "Mosaic app" --key app --json
mosaic project rename app --name "Mosaic" --key mosaic --json
mosaic project delete home --tasks inbox
mosaic project delete app --issues api --yes --json
mosaic project list
mosaic project column add home Review
mosaic project column rename home Doing "In progress" --json
mosaic project column move home Review --to 1
mosaic project column remove home Review --move-to "To do" --json
mosaic project column list home
mosaic task create "Call the bank"
mosaic task create "Paint the hall" --project home --due 2026-12-12 --due-time 18:00 --tag diy --json
mosaic task create "Plan the trip" --link Travel/Lisbon --subtask "Book flights" --subtask "Book a hotel"
mosaic task list --project home
mosaic task show 3f2a91c4
mosaic task edit 3f2a91c4 --title "Paint the hall twice" --due 2026-12-13 --add-tag paint --json
mosaic task edit 3f2a91c4 --project garden
mosaic task subtask check 3f2a91c4 1
mosaic task subtask add 3f2a91c4 "Sand the walls" --at 1
mosaic task move 3f2a91c4 --column Doing --to 1
mosaic task done 3f2a91c4
mosaic task reopen 3f2a91c4 --json
mosaic task repeat 3f2a91c4 --weekdays mon,wed
mosaic task repeat 3f2a91c4 --stop
mosaic task reschedule 3f2a91c4 2026-12-10
mosaic task from-line House/Plans 4 --project home
mosaic issue create app --title "Fix the login" --label bug --due 2026-12-20
mosaic issue create app --title "Sync conflicts" --draft --json
mosaic issue show app#12
mosaic issue list --project app --state all --json
mosaic issue delete app#12
mosaic issue edit app#12 --due 2026-12-20 --due-time 18:00 --add-label ui
mosaic issue edit app#12 --project web --json
mosaic issue subtask check app#12 1
mosaic issue close app#12 --not-planned
mosaic issue reopen app#12 --json
mosaic issue comment app#12 "I can take this."
mosaic issue comment app#12 --body-file review.md --json
mosaic issue comments app#12
mosaic issue comment edit 7c1e05b8 "I can take it today."
mosaic issue comment delete 7c1e05b8 --yes
mosaic milestone list app
mosaic milestone create app --title "Beta" --due 2027-01-15
mosaic milestone edit app beta --title "Beta 1" --json
mosaic milestone close app "Beta 1"
mosaic milestone reopen app "Beta 1"
mosaic milestone delete app "Beta 1"
mosaic issue edit app#12 --milestone "Beta 1"
mosaic view list home
mosaic view add home --name "Due soon" --type list
mosaic view edit home "Due soon" --filter "state:open due:..2026-12-31" --sort due
mosaic view show home "Due soon" --json
mosaic view type home "Due soon" table
mosaic view rename home "Due soon" "This week"
mosaic view delete home "This week"
mosaic trash restore "Fix the login" --project web
mosaic task delete 3f2a91c4
mosaic today
mosaic today --json
mosaic today add 3f2a91c4
mosaic today remove 3f2a91c4 --json
mosaic focus
mosaic focus start 3f2a91c4 --yes --json
mosaic focus pause
mosaic focus resume --json
mosaic focus stop
mosaic focus break --long --json
mosaic focus history
mosaic focus history --from 2026-11-01 --to 2026-11-30 --json
mosaic focus settings
mosaic focus settings --focus 50 --short-break 10 --json
mosaic calendar
mosaic calendar --from 2026-12-01 --to 2026-12-31 --json
mosaic calendar subscribe --name Team --address https://calendar.example/private-3f2a/basic.ics --color green
mosaic calendar subscriptions --show-address
mosaic calendar refresh Team --json
mosaic calendar unsubscribe Team --yes --json
mosaic event add Standup --start 2027-01-04T09:00 --end 2027-01-04T09:15 --remind 10m
mosaic event add Gym --start 2027-01-04T18:00 --repeat weekly --on mon,wed --until 2027-03-01
mosaic event edit 3f2a91c4 --occurrence 2027-01-11T09:00 --this --start 2027-01-11T10:00 --end 2027-01-11T10:15
mosaic event delete 3f2a91c4 --occurrence 2027-01-11T09:00 --this
mosaic event show 3f2a91c4 --json
mosaic trash list
mosaic trash restore Archive
mosaic trash restore Projects/Idea.md --json
mosaic trash restore "Mosaic app"
mosaic trash delete Archive
mosaic trash delete Projects/Idea.md --yes --json --no-input
mosaic trash empty --yes
mosaic note links Index
mosaic note backlinks Projects/Idea --json
mosaic note search weekly plan
mosaic note search --tag project/alpha --json
mosaic note tags
mosaic sign-out --json
```

`mosaic sign-in` signs the CLI in as a full device: it asks for the password without echo, or reads it from
standard input with `--password-stdin`, never from an argument. When the account asks for a second factor, it asks
for the code at a terminal, Enter alone emailing a new one, or takes `--code` or `--recovery-code` on the same command.
Without a terminal (or with the password on standard input) and without either, the sign-in waits on this device for
its code and exits 2 (`two-factor-code-needed`): its challenge is kept in the keychain or the key file, beside the
device session, since each sign-in emails a new code and retires the one before. `mosaic sign-in --code <code>` or
`--recovery-code <code>`, given alone, answers it, the emailed code included, and `mosaic sign-in --resend-code` emails
a new code (`--json`: `{"resent":true}`). A wrong code leaves it to try again (exit 8, `two-factor-code-wrong`); one that
expired or that a newer sign-in replaced exits 8 (`sign-in-ended`) and is removed: sign in again. It is removed too once
answered, when a new sign-in starts, and at sign-out; its token is never printed. At a terminal nothing is kept.
`--no-input`, or input that is not a terminal, makes any command fail naming the option that is missing instead of
asking.

`mosaic sign-in --google` signs in with Google instead: it prints the address of Google's sign-in page, and once
you sign in there, the browser comes back to a port of this computer and the CLI goes on. `--invitation-code`
registers with an invitation's code where Mosaic is invite-only. It needs you at a browser, so it fails under
`--no-input` or without a terminal, and in a build without the Google desktop client (`VITE_GOOGLE_DESKTOP_CLIENT_ID`
and `VITE_GOOGLE_DESKTOP_CLIENT_SECRET`).

`mosaic register` registers with an invitation as the app does (UC-01) and signs the CLI in as the new account's
first device: `--invitation` takes the invitation's code or the link of Heimdall's invitation email, which is
checked first (one that cannot be used exits 8, `invitation-unusable`, before anything else is asked), then `--name`,
`--email`, the password from standard input with `--password-stdin` and `--accept-privacy-notice` (the notice is at
`/privacy` on Mosaic's web pages). At a terminal each value missing is asked, the password twice without echo; with
`--no-input` a value missing exits 2 naming its option, before anything is sent. Fields the server refuses exit 8
saying why (`registration-refused`), and an email that has an account already exits 8 (`already-registered`): sign in
instead (`--json`: `{"accountId","deviceId","hasVault"}`). The new account has no vault: create it in the app, then
join it with `mosaic vault unlock` or `mosaic init`.

`mosaic forgot-password` asks the server to email a link to reset a forgotten password; it answers the same whether
or not the address has an account (`--json`: `{"requested":true}`). `mosaic reset-password` sets the new password
with that link, or the token it carries, given with `--token` or pasted at a terminal; the new password is asked
twice without echo, or read from standard input with `--password-stdin` (`--json`:
`{"passwordChanged":true,"vaultPassphraseChanged":false}`). Only the sign-in password changes: the vault's
passphrase stays as it was. The server's owner adds `--owner`, and their link opens the web version's reset page too,
which `mosaic reset-password` takes as a User's (`--json`: `{"requested":true,"owner":true}`).

The server's owner, Heimdall's Scope Admin of Mosaic's scope, signs in with `mosaic sign-in --owner`, then
`mosaic vault unlock` to use the vault as any account does; granting needs no vault. `--owner` is an explicit choice:
a User's sign-in that fails is never tried as the owner's, and it goes without `--google` and `--resend-code`. A kept
challenge remembers it. `mosaic admin grant <email> --plan sync|sync-plus|sync-pro [--until YYYY-MM-DD]` grants the
account that email names a plan for free, until the end of that day (UTC) or with no end, replacing a grant it had or a
paid subscription that ended (`--json`:
`{"server","email","granted":true,"plan","endsAt","replaced","subscription"}`); `--remove` ends its grant now, as any
subscription ends (UC-76) (`--json`: `{"server","email","removed":true,"vaultDeletesAt","subscription"}`). Every
request asks for the owner's password again, without echo, or reads it with `--password-stdin`, and takes `--code` or
`--recovery-code` when the identity asks for a second factor (at a terminal the code is asked, three times at most):
the server checks it with Heimdall each time, and the device session alone grants nothing. Refusals exit 8: `not-owner`
for anyone but the owner, `credentials-wrong`, `code-wrong`, `account-not-found`, `email-ambiguous`,
`paid-subscription-live` (cancel the paid subscription first), `no-grant` and `agent-device-refused`; `grant-end-past`
and a malformed `--until` exit 2, and `grant-unavailable` exits 6. `mosaic account` and
`mosaic subscription` show a grant as granted by the server's owner, with its end or "no end", never as a renewal.

The commands that reach the server renew the CLI's session as they need, with the renewal token kept with its
keys. `mosaic session renew` renews it now, for a scheduled job that keeps an idle CLI signed in (`--json`:
`{"accountId","deviceId","accessTokenExpiresAt","renewalTokenExpiresAt"}`, never a token). When the session has
ended (a renewal token used twice, or one unused past its expiry), the CLI removes it and exits 7: sign in again.

`mosaic account` shows the account's name and email (as the server last copied them from the identity service at a
sign-in), its creation date, its plan on a server with payments, and the storage used against the quota (`--json`:
`{"name","email","createdAt","plan","storage":{"storedBytes","quotaBytes","itemBytes"},"current","receivedAt"}`,
where `name` and `email` are null until a sign-in has copied them, `plan` is null on a server without payments,
`quotaBytes` null for no limit, and `itemBytes`, the largest item the account may upload, null for no limit, no plan
yet, or a server that does not say it). The details are kept in the data folder: when the server cannot be reached, it reports the last
ones received with `"current":false` and an `account-out-of-date` warning on stderr. An agent device is refused.

`mosaic plans` shows what the server the CLI keeps its vault through offers, read without a session (UC-71): with
payments, its plans with their storage, largest item and monthly and yearly prices in US dollars (before tax) and
Brazilian reais; without, that it has no plans, and its limits (AF-01). `--json`:
`{"server","paymentsEnabled","plans":[{"plan","name","storageBytes","itemBytes","prices":[{"period","amounts":[{"currency","amount"}]}]}],"limits":{"quotaBytes","itemBytes"}|null}`,
sizes in bytes, amounts in each currency's minor units, `limits` null with payments and each limit null for none. A server that
cannot be reached exits 6 (AF-02); a vault kept on this computer, in a folder or in Dropbox has no plans (exit 3).

`mosaic subscribe <plan> --period monthly|yearly` subscribes the account to a plan on the CLI's server (UC-72): `sync`,
`sync-plus` or `sync-pro`. The server opens Moneta's hosted checkout, and the CLI prints its address, opening it in
the browser at a terminal (not with `--json`, `--no-input` or `--no-browser`); the card is entered there only. An
address that is not `https` on a host name is never printed or opened. `--json`:
`{"server","plan","period","checkoutId","checkoutUrl","browserOpened"}`. An account with a live plan or a grant is
refused, naming why (`subscription-exists`, exit 8, AF-04), and one suspended for a payment overdue is sent to the
customer area (`subscription-unpaid`, exit 8); a server without payments exits 8 (`payments-disabled`); Moneta out of
reach exits 6 (`checkout-unavailable`); too many checkouts exit 8 (`too-many-attempts`), and an agent device is
refused. `mosaic subscription` shows the account's subscription: its plan, period, status and when it renews or ends,
or that syncing needs a plan; a payment late says it is being retried, and one overdue that syncing is paused until
it is paid in the customer area. `--json`:
`{"server","paymentsEnabled","subscription":{"source","plan","period","status","active","currentPeriodEndsAt","scheduledChange"}|null,"vaultDeletesAt","vaultDeletedAt"}`,
`source` `Paid` or `Grant`, `status` `Active`, `PastDue`, `Unpaid`, `Cancelled` or `Ended`, with a scheduled change
and, when the data outgrew it, how much to delete before the renewal.
`mosaic subscription change <plan> --period monthly|yearly` changes the plan (UC-73): it shows when the change applies,
as Moneta decides it, and the new price, then asks to confirm; without a terminal or with `--no-input`, `--yes` is
needed, or it exits 2 before anything is sent. A longer period, or a bigger plan for the same period, is charged at
once and applies once Moneta confirms it; a shorter period or a smaller plan is scheduled for the renewal. `--json`:
`{"server","plan","period","when","effectiveAt","price","subscription"}`, `when` `Now` or `Renewal` and `price`
`{"period","amounts":[{"currency","amount"}]}` or null. A smaller plan the data does not fit exits 8 saying how much to
delete (`data-too-large`, AF-02); the other refusals exit 8 too (`change-refused`, `change-scheduled`, `plan-current`,
`subscription-past-due`, `subscription-unpaid`, …), and Moneta out of reach exits 6 (`billing-unavailable`).
`mosaic subscription keep` keeps the plan, clearing a scheduled change (AF-04); `--json`: `{"server","subscription"}`.
`mosaic subscription portal` manages billing in Moneta's customer area (UC-74, FR-BL-15): it prints a session link of
it, opening it in the browser at a terminal (not with `--json`, `--no-input` or `--no-browser`); the card, the bills,
receipts, refunds and cancelling are there, and a bill overdue is paid there. The link works for a short while only
and is never kept. `--json`: `{"server","url","browserOpened"}`. An account without a paid subscription exits 8
(`no-paid-subscription`), as does a server without payments (`payments-disabled`); Moneta out of reach exits 6
(`portal-unavailable`). `mosaic subscription` and `mosaic subscription portal` say that a refund of a payment can be
asked for there within 7 days of it (AF-02).
Until the plan is live, `mosaic sync` exits 8 (`subscription-required`) and the changes wait on this computer; the
next sync after the payment sends them. While a payment is overdue, `mosaic sync` exits 8 (`payment-overdue`), saying
how many changes wait on this computer and to pay in the customer area.
Once the subscription ended (UC-76), `mosaic sync` exits 8 with `subscription-ended`, saying the day the server deletes
its copy of the vault, and `mosaic subscription` says the same, its `--json` with `vaultDeletesAt`; subscribe again or
`mosaic move` before then. Once deleted, `mosaic sync` exits 8 with `vault-deleted` until the vault is uploaded again,
and on an agent device, after that, with `vault-uploaded-again` until a full device gives it its projects again
(`mosaic device projects <id> --add <project>`). `mosaic vault upload-again [--yes] [--passphrase-stdin]` uploads it
from this full device once a subscription is live again: it says first that the old recovery key stops working, that
the new one is shown once and that the other devices catch up by themselves, asks for the new passphrase twice without
echo (or reads it from standard input), asks to confirm, and prints the new recovery key once. `--json`:
`{"items","recoveryKey"}`. Another device that uploaded it first exits 8 (`vault-uploaded-elsewhere`), as do no
subscription (`upload-again-subscription-required`) and a vault the server holds (`vault-not-deleted`).

`mosaic vault unlock` joins the vault of the account the CLI is signed in to as a full device, with the vault
passphrase chosen when the vault was created in the app: it asks for it without echo (again after a wrong one, up to
three times), or reads it from standard input with `--passphrase-stdin`, never from an argument. The envelopes and the
content keys come from the server and are opened here; the keys go to the keychain or the key file, so the passphrase
is asked once (`--json`: `{"unlocked":true,"alreadyUnlocked":false}`, `"alreadyUnlocked":true` when the CLI already
held them and asked nothing). A wrong passphrase exits 8 (`vault-secret-wrong`), and so does an account without a vault
(`vault-not-found`): create it in the app first, or, if you forgot the passphrase, run `mosaic vault recover`. The CLI
never creates a vault of an account. It makes or wraps a vault's keys in three cases only: UC-54's vault kept on the
computer, moving a vault it keeps on the computer to a server, a folder or Dropbox (`mosaic move`, UC-55), which wraps
its existing keys with a new passphrase and recovery key, and a new vault in an empty folder or app folder (`mosaic
init --keep folder`, UC-56, `--keep dropbox`, UC-57), since a folder or Dropbox is offered to the CLI on its own: no
app may be there to create it first.

`mosaic init --keep folder --folder <path>` syncs the vault through a folder on this computer (UC-56): the path is
resolved (links followed), and refused when it is the CLI's vault folder, inside it or holding it (exit 2,
`remote-folder-overlaps-vault`) or when it holds other files (exit 8, `remote-folder-not-empty`). In an empty folder
the CLI creates the vault there: a passphrase asked twice without echo, or read with `--passphrase-stdin`, and a
recovery key printed once, to stdout only, confirmed or `--yes`. In a folder holding a vault it names `mosaic vault
unlock` and `mosaic pair` next. The CLI syncs at each command; a folder that cannot be reached exits 6
(`remote-unavailable`, with the reason), and one locked by another program for longer than about a minute exits 6
(`remote-folder-locked`), the changes waiting either way. `mosaic pair`, `mosaic device add`, `mosaic device list` and
`mosaic device remove` work through the folder, and `mosaic device add` warns about an agent device's reach
(`agent-reach`). A device list whose signature does not hold exits 8 (`remote-device-list-untrusted`).

`mosaic init --keep dropbox` syncs the vault through Mosaic's own folder in your Dropbox (UC-57). Dropbox is connected
first: the CLI prints the address to open (the `dropbox-connect` warning, on stderr), and at a terminal asks for the
code Dropbox shows once you allow Mosaic; without one (`--no-input`), it answers the address (`--json`:
`{"keeping","next","url"}`) and keeps nothing, and `mosaic init --keep dropbox --dropbox-code <code>` finishes, the
PKCE verifier waiting in the keychain in between. Then, as for a folder, an empty app folder gets a new vault (the
passphrase twice or `--passphrase-stdin`, the recovery key printed once, `--yes`), and one holding a vault names
`mosaic vault unlock` and `mosaic pair` next. The tokens stay in the keychain or the key file. `mosaic dropbox connect`
connects Dropbox again after an expired or revoked access (`--code <code>` with the code, `--json`:
`{"connected","url","next"}`); `mosaic dropbox disconnect` revokes the access when Dropbox answers and forgets it here in
any case (`--json`: `{"revoked"}`), the vault staying on this computer, unsynced. The CLI syncs at each command:
Dropbox limiting the requests exits 6 (`drive-rate-limited`, with when to try again), an access refused or not
connected exits 7 (`drive-signed-out`, `drive-not-connected`), a full Dropbox exits 8 (`drive-full`), the changes
waiting in each case. A build without a Dropbox app key exits 3 (`dropbox-not-configured`); a code Dropbox does not
accept exits 8 (`dropbox-sign-in-failed`).

`mosaic init` then joins the vault kept there (UC-70 step 2, FR-CL-06), when this CLI is not one of its devices yet:
with `--pair-code <code>`, the code another device shows (`--name` for this device's name), as the full or agent device
that device adds; or with the vault passphrase as a full device, `--passphrase-stdin` through a folder or Dropbox, and
through a server `--email` with the password and the passphrase on two lines of standard input (`--password-stdin
--passphrase-stdin`; `--code` or `--recovery-code` when the account asks for a second factor). At a terminal with
neither given it asks how (a pairing code, the passphrase, or later); with `--no-input` it joins nothing, answers
`"joined":false`, and `next` names the commands that join (`mosaic pair`, `mosaic vault unlock`, `mosaic sign-in`). A
way of joining given without a value it needs fails naming the option before anything is sent (exit 2). `--json`:
`{"keeping","joined","next","paired"?,"signedIn"?,"unlocked"?,"recoveryKey"?,"url"?}`, each of `paired`, `signedIn`
and `unlocked` as `mosaic pair`, `mosaic sign-in` and `mosaic vault unlock` answer it. A vault kept on this computer
only has nothing to join: `--pair-code`, `--email` or `--password-stdin` with `--keep device` exits 2.

`mosaic move` moves the vault (UC-55): `--keep server --server <url>` to a Mosaic server, `--keep folder --folder
<path>` to an empty folder on this computer (UC-56), from this computer, the server or the folder it uses, or `--keep
device` from that server or folder to this computer alone, and `--keep dropbox` to Dropbox (UC-57), connected first as
for `mosaic init` (`--dropbox-code <code>`; without a terminal and a code, exit 2, `dropbox-code-needed`); `onedrive`
exits 3.
It checks the server, signs in there (`--email`, the password asked without echo or read from standard input with
`--password-stdin`, `--code` or `--recovery-code` when the account asks), and, for a vault kept on this computer, asks
for a new vault passphrase twice, or reads it with `--passphrase-stdin` (with `--password-stdin` too, the password is
the first line and the passphrase the second). It asks to confirm unless `--yes` (needed with `--no-input`), tells its
progress on stderr as "n of m", and prints the recovery key once, to stdout only (`--json`:
`{"keeping","items","recoveryKey"}`, `recoveryKey` only then); the answer in `keeping.json` becomes the new one.
`MOSAIC_CLI_SERVER_URL` overrides that answer, so unset it after a move. An account that holds a vault exits 8
(`vault-exists-there`), and so do a quota or an item limit too small (`move-over-quota`, `move-item-too-large`) and,
on a server that takes payments, an account there without a plan (`move-subscription-required`), each before anything
is sent; an agent device is refused. Stopped midway, `mosaic move` to the same server goes on from where it was; `mosaic move
status` shows a move under way and a move found, and `mosaic move cancel` says what stays on the new server. Another
CLI of the vault finds the move at its next sync, which exits 10 (`vault-moved`) naming where the vault went;
`mosaic move follow` signs in there, or connects Dropbox (`--dropbox-code <code>`), and joins it (with the keys it holds when they open it there, else unlocked with
`--passphrase-stdin` or later with `mosaic vault unlock`, `mosaic vault recover` or `mosaic pair`), and, moved to
another device, `--keep-copy` keeps a copy on this computer alone and `--remove --yes` removes it.

`mosaic vault change-passphrase` changes the vault passphrase from a CLI that holds the vault's keys: it asks for the
current passphrase and the new one twice without echo (the new one again when its entries differ or it is empty, up to
three times), or reads the current one, then the new one, one per line, from standard input with `--passphrase-stdin`,
never from an argument. The current passphrase is checked by opening the passphrase envelope the server holds now, and
only the new envelope goes to the server: every device keeps its keys, and a new device unlocks with the new
passphrase (`--json`: `{"changed":true}`). A wrong current passphrase exits 8 (`vault-secret-wrong`) and changes
nothing, and so does a change another device made meanwhile (`remote-envelope-changed`): enter the passphrase now
current. A CLI without the vault's keys is refused (`vault-locked`: run `mosaic vault unlock` first), and so is an
agent device; under `--no-input` without `--passphrase-stdin` it fails naming the option. If you lose both the vault
passphrase and the recovery key, nobody can open the vault again.

`mosaic vault recover` recovers the vault when its passphrase is forgotten, with the recovery key shown when the vault
was created in the app: it asks for the recovery key (case, spaces and hyphens do not matter) and the new passphrase
twice without echo (each again when the key cannot be one, or the new entries differ or are empty, up to three times),
or reads the recovery key, then the new passphrase, one per line, from standard input with `--passphrase-stdin`, never
from an argument. The recovery key opens the vault here, and only the new passphrase envelope goes to the server; the
keys go to the keychain or the key file, as `mosaic vault unlock` keeps them, and the recovery key stays the same
(`--json`: `{"recovered":true}`). Text that cannot be a recovery key exits 2 (`recovery-key-invalid`), a recovery key
that does not open the vault exits 8 (`vault-secret-wrong`), and so does a passphrase changed meanwhile on another
device (`remote-envelope-changed`): nothing changes in either. An agent device is refused, and under `--no-input`
without `--passphrase-stdin` it fails naming the option. If you lose both the vault passphrase and the recovery key,
nobody can open the vault again.

`mosaic pair` joins a vault without the passphrase, with the 8-character code a device that has it unlocked shows in
the app's "Add a device": given with `--code` (with or without its hyphen) or asked at a terminal, and `--name` for
the device list (`Mosaic CLI on <platform>` by default). It joins as the full or agent device the pairing was opened
for, waits while you approve it on that device, then keeps the device session and the keys sealed to it: the vault's
for a full device, its projects' for an agent device (`--json`:
`{"paired":true,"accountId","deviceId","deviceKind","contentKeyIds","fingerprint"}`). While it waits it prints its
security code, four groups of four characters: approve it on the other device only if that one shows the same. A CLI
that is already signed in is refused: sign it out first. An unknown, expired, declined or already used code exits 8;
under `--no-input` without `--code` it fails naming it.

`mosaic device add` adds a device from a CLI that holds the vault's keys: `--kind full` (the default) or `--kind agent`
with a `--project <projectId>` for each of its projects, as `mosaic project list --json` gives their ids. It prints
the code to type on the new device, waits until a device asks, prints its name, platform, kind and security code, and
asks `Approve this device? [y/N]`: approve only if the new device shows the same security code. Approving is always
asked at a terminal: under `--no-input` or without a terminal it fails, and no option approves for you (`--json`:
`{"approved","deviceKind","requester":{"name","platform","client"},"fingerprint"}`). An agent device cannot add
devices.

`mosaic device list` lists the account's devices still signed in, this one marked, with each one's id, platform,
client, kind, an agent device's projects, sign-in date and last activity, and says when keys removed devices held are
due to be replaced, or which device is replacing them (`--json`:
`{"devices":[…],"keysDue":{"vaultKey","contentKeyIds","retiringKeyIds","claim"}}`). `mosaic device remove <id>`
removes another device: its session ends and its keys are revoked, and it removes what it holds of the account when
it next reaches the server. It asks first at a terminal, or takes `--yes`; under `--no-input` without `--yes` it fails
naming it. It refuses this CLI (use `mosaic sign-out`) and an agent device. From a CLI holding the vault key, the keys
the removed device held are then replaced (UC-59): an agent device's at once; a full device's with the vault
passphrase, asked without echo (and checked before anything is removed) or read with `--passphrase-stdin`. At a
terminal the new recovery key is shown once and `Saved it? Replace the keys now [y/N]` asked: anything but yes
replaces nothing and the keys stay due (AF-03). With `--yes`, the recovery key is in the result instead, its one
showing, as `mosaic init` does. Without a passphrase (`--no-input`), the keys stay due. Progress goes to stderr
(`Re-encrypted n of m items.`). `--json`: `{"removed","deviceId","name","keyReplacement","keysDue","reEncrypted",
"recoveryKey"}`, `keyReplacement` one of `none`, `replaced`, `replaced-elsewhere`, `retiring`, `paused`,
`passphrase-needed` and `deferred` (a CLI holding no vault key). It reminds to change the account password if the
device was lost or stolen.

`mosaic device projects <id>` shows an agent device's projects by name; with `--add <project>` and
`--remove <project>` (by key, name or id, each repeatable) it changes them from a CLI holding the vault key (UC-60). A
project given is sealed to the agent device alone and read whole at its next sync; a project taken away is no longer
sent to it, and its key is replaced at once, with the progress on stderr (`project-key-replacement-progress`).
Taking its last project asks `Remove the device instead? [y/N]` at a terminal, which removes it as
`mosaic device remove` does; anything else changes nothing and exits 1 (`agent-projects-cancelled`); under
`--no-input` it fails and exits 8 (`agent-last-project`). Another device replacing the keys exits 8
(`key-replacement-held`), a project's key replaced meanwhile 8 (`project-key-replaced`), a full device named 8
(`full-device-has-no-projects`), and an agent device is refused (`agent-device-refused`, 8). `--json`:
`{"deviceId","name","projects":[{"keyId","projectId","name"}],"added":[…],"removed":[…],"keyReplacements":[{"keyId",
"state"}],"left","deviceRemoval"}`, each state one of `replaced`, `deferred`, `held` and `passphrase-needed`; `left`
(`{"keyIds","reason"}`, `reason` `offline` or `held`) only when the change stopped midway, and `deviceRemoval` (as
`mosaic device remove`'s result) only when the device was removed instead. `mosaic device list --json` gives each
device's `projectNames` too, beside its `projects`. On the agent CLI, the sync that drops a project taken away warns
once (`projects-taken-away`), and a command on that project exits 8 (`agent-device-refused`).

`mosaic keys replace` replaces the keys due from earlier removals, on a CLI holding the vault key, the same way, and
goes on with a replacement it started (AF-01, AF-04); an agent device's keys need no passphrase (`--json`:
`{"keyReplacement","vaultKey","reEncrypted","recoveryKey"}`). Another device replacing them exits 8
(`key-replacement-held`); unreachable, it reports `paused`, the recovery key with it, and goes on at the next run. An
agent device is refused. `mosaic sync` on a full device replaces an agent device's keys due without asking, and says
when the vault key waits for `mosaic keys replace`.

`mosaic sync` syncs the vault once: it downloads every other device's change since the last sync, checks each
signature against the account's devices (a device removed since only on what it uploaded before its removal),
decrypts and merges it, and uploads this device's waiting changes, encrypted and signed (`--json`:
`{"status","pulled","pushed","merged","conflictCopies","rejected","pending","items"}`). When the server cannot be
reached it exits 6 and the changes wait for the next sync; a full quota (`quota-exceeded`), an item past the item
limit (`item-too-large`), a server that needs a subscription (`subscription-required`: a hosted server with payments
on refuses every upload until billing exists) or a locked vault (`vault-locked`) exit 8, and an ended session 7.
It deletes this computer's copy of the feeds of subscribed calendars the sync removed (UC-44).
`mosaic sync status` reports, from the data folder alone, how many
items it holds, how many changes wait and which uploads were refused, and why, and the files of the vault folder the
last comparison could not read, with why (UC-17 AF-02; `--json`:
`{"items","pending","rejected","failures":[{"itemId","name","reason"}],"unreadable":[{"path","reason"}]}`, `reason`
`permission` or `unknown`). It reaches no server, so it compares nothing itself; on a vault kept on the computer it
exits 3 as `mosaic sync` does, and the warnings below and `mosaic index rebuild` list those files there.

Other apps may change the CLI's vault folder too (UC-17). Before anything else, `mosaic sync`, `mosaic today` and every
`mosaic note`, `drawing`, `attachment`, `folder` and `trash` command that reads or writes notes or files compare it with
the index and take in what changed, as the app does (see Picking up outside changes): new files become items, changed
ones new revisions, moved ones the same items at their new paths, gone ones Trash entries, dot-prefixed paths left out;
`sync status`, the templates and the settings commands do not. A file that cannot be read is named on stderr
(`unreadable-files`, the command going on); a vault folder gone or unreadable is said (`vault-folder-unavailable`) and
nothing in it is compared or deleted. The CLI makes its vault folder while nothing of it is indexed, and not again once
it held files: a write then fails with `vault-folder-gone`, exit 4, until it is put back. `mosaic index rebuild` reads
every file again, takes in what changed and rebuilds the note index (AF-01, FR-NO-19): nothing is made twice and nothing
unchanged uploaded again (`--json`: `{"files","added","changed","moved","trashed","forgotten","waiting","unreadable"}`,
`waiting` the new files left until this CLI first syncs); an agent device is refused (exit 8).

`mosaic note create <name>` creates a note in the CLI's vault folder (`vault` under the data folder), at its top or
in `--folder` (made when missing), blank or a copy of `--template`, then syncs once to upload it (`--json`:
`{"itemId","path","synced"}`). The name gets its `.md` when it has none. A name or folder the vault folder cannot hold
(empty, with `\ / : * ? " < > |` or a control character, a name Windows reserves, ending with a space or a period,
longer than 255 bytes, or already used in that folder in any case) exits 2 (`name-invalid`, `folder-name-invalid`),
saying why; so does a template without a templates folder (`templates-folder-not-set`) or not in it
(`template-not-found`). When the server cannot be reached the note stays and uploads at the next `mosaic sync`, with a
`sync-pending` warning (`"synced":false`). `mosaic note templates-folder <folder>` sets the device's templates folder
and `mosaic note templates` lists the names `--template` takes (`--json`: `{"folder","templates"}`). An agent device
cannot create notes.

`mosaic note edit <note>` writes a note: its path in the vault folder, in any case, `.md` optional (a path that is no
note exits 2, `note-not-found`). Without options it opens `$VISUAL`, else `$EDITOR` (`EDITOR="code --wait"` works), on
a private copy: a folder only the user can open and a file only the user can read (mode 0600), removed when the editor
exits; the copy is the only place the text is written outside the vault folder. That needs a terminal: with
`--no-input`, or without a terminal, it exits 2 naming `--from <file>` and `--stdin`, which take the text from a file
or standard input instead. The note is saved only when its text changed, and only what changed is written: its line
breaks, BOM and every other byte stay, even when the editor rewrote them on its own. A change the note had meanwhile
is merged, or kept beside it as a conflict copy when on the same lines; then it syncs once (`--json`:
`{"itemId","path","changed","outcome","conflictCopy","synced"}`, `outcome` being `unchanged`, `saved`, `merged` or
`conflict-copy`). An agent device cannot edit notes.

`mosaic note attach <note> <file>` adds a file of this computer to the vault: it is copied into the attachments folder
(`attachments` at the vault folder's top, or the one `mosaic note attachments-folder <folder>` sets for this device,
`/` being the top) under its own name, made valid and numbered when taken (`ticket 1.pdf`), and `![[name]]`, the
shortest link that leads to it, goes on a line of its own at the note's end, in the note's own line breaks; then it
syncs once (`--json`: `{"itemId","path","note","embed","synced"}`). It reads the account's item limit first, as
`mosaic account` does (offline, the one kept from before): a file larger than it, encrypted, is refused before anything
is copied, and the command exits 8 (`attachment-too-large`) naming the limit. Where the limit is not known (a server
that does not say it, nothing kept), a file larger than the server's item limit is copied but not uploaded: it stays on
this device and the command exits 8 (`item-too-large`) naming the limit. An unreachable server leaves both waiting
with a `sync-pending` warning. An agent device cannot add files to notes.

`mosaic note pin <note>` pins a note and `mosaic note unpin <note>` unpins it: each syncs first, so it acts on the
pin as every device left it, leaves a note already as asked as it is (`"changed":false`, exit 0), and syncs again to
upload the change (`--json`: `{"itemId","path","pinned","changed","synced"}`). The pin names the note's item, so it
follows the note when it is renamed or moved. `mosaic note pinned` lists the pinned notes by name after one sync, the
list the Today dashboard will show (`--json`: `{"notes":[{"itemId","path","title"}]}`); the pins of notes deleted since,
on any device or by another app, are removed first and that uploaded. An unreachable server leaves a change waiting
with a `sync-pending` warning, and the list as this device last synced it with a `notes-out-of-date` warning. An agent
device cannot pin notes.

`mosaic note list [--folder <folder>]` lists the vault folder's notes by path, those in a folder and its subfolders
with `--folder`, after one sync (`--json`: `{"notes":[{"path","itemId","title"}]}`, `itemId` null for a file another
app put there not synced yet); files and folders whose name starts with a period are left out. `mosaic note show
<note>` prints a note's text as its file holds it, for reading or piping (`--json`: `{"itemId","path","title","text"}`;
no such note exits 2, `note-not-found`). Unreachable, both answer from this device with a `notes-out-of-date` warning.
An agent device cannot list or read notes.

`mosaic drawing create <name>` makes an empty Excalidraw drawing, `<name>.excalidraw`, at the vault folder's top or in
`--folder`, named as a note is (exit 2, `name-invalid`, when it cannot be), and syncs once (`--json`:
`{"itemId","path","synced"}`). `mosaic drawing list` lists the vault's drawings by path after one sync (`--json`:
`{"drawings":[{"path","itemId"}]}`, `itemId` null for a file another app put there not synced yet). Drawings are drawn in
the app: the CLI does not edit them. An agent device cannot make or list drawings.

`mosaic drawing export <drawing> --format png|svg [--output <file>] [--force]` writes a drawing of the vault as an image
on this computer, after one sync (UC-27): Excalidraw's SVG on the drawing's background, light, with its fonts written
in, or a PNG of it at twice its size. `--output` is the drawing's name with the format's extension in the working
folder without it (`--json`: `{"path","format","output","bytes"}`). It is drawn inside the executable, which holds
Excalidraw, its Latin fonts and resvg: nothing is fetched. Text in Chinese, Japanese or Korean is left out of a PNG,
as the CLI holds no CJK font (an SVG keeps the text, in the fonts of whatever shows it). A file already at the output
is never replaced without `--force` (exit 2, `output-exists`); a file that is not a valid drawing exits 4
(`drawing-invalid`) and no drawing at that path exits 2 (`drawing-not-found`), writing nothing. An agent device cannot
export drawings.

`mosaic diagram list <note>` lists a note's Mermaid diagrams, its ` ```mermaid ` blocks, by number, after one sync
(`--json`: `{"path","diagrams":[{"number","line","type"}]}`, `line` being its opening fence's and `type` its first
word). `mosaic diagram export <note> [--number <n>] --format png|svg|mmd [--output <file>] [--force]` writes one on
this computer (UC-27, FR-DG-07): `mmd` its source as the note holds it, which every Mermaid tool opens; `svg` and `png`
its image drawn light, in colors of the CLI's own, on its background, the PNG at twice its size with its text in the
executable's own fonts, drawn inside the executable with nothing fetched. `--number` is needed when the note holds
more than one; `--output` is the note's name, with the diagram's number when it holds several, and the format's
extension in the working folder without it (`--json`: `{"path","number","format","output","bytes"}`). A diagram the
renderer cannot draw exits 4 (`diagram-not-drawn`) with its reason; a note without that diagram exits 2
(`diagram-not-found`), and a file already at the output without `--force` exits 2 (`output-exists`): nothing is written
in each case. An agent device cannot read diagrams.

`mosaic folder create <path>` makes an empty folder in the vault folder, its parents with it, and syncs once so every
device has it (`--json`: `{"itemId","path","synced"}`). `mosaic note rename <note> <name>` and
`mosaic note move <note> <folder>` rename a note in its folder or move it into another (`/` is the vault's top, a new
folder is made); `mosaic folder rename <folder> <name>` and `mosaic folder move <folder> <to>` do the same for a
folder and everything in it, and `mosaic drawing rename|move <drawing> …` and `mosaic attachment rename|move <file> …`
for a drawing (`.excalidraw` added to a new name without it) and a file added to notes (its new name taken whole). Each is the same item under its new name, and every link and embed to what moved, in
every note, is rewritten to follow it, only its link text changing; then it syncs once (`--json`:
`{"kind","from","to","moved":[{"from","to"}],"updated","links","synced"}`, `updated` being the notes whose links
changed). A name that cannot be used or is taken there exits 2 (`name-invalid`, `folder-name-invalid`), as do a folder
moved into itself or a folder inside it (`folder-into-itself`) and a path that is not there (`note-not-found`,
`drawing-not-found`, `entry-not-found`). An unreachable server leaves the change waiting with a `sync-pending` warning.
An agent device cannot organize notes.

`mosaic note conflicts` lists, after one sync, the notes, drawings and files that have conflict copies beside them
(UC-16): when two devices changed the same lines of a note, or the same drawing or file, the device that merged kept
its own version and wrote the other beside it, in the same folder, as `<name> (conflict copy from <device>,
<YYYY-MM-DD>)`, numbered ` 2`, ` 3`… when that name is taken the same day; no conflict markers are written into a note
(`--json`: `{"files":[{"path","kind","copies":[{"path","device","date"}]}]}`, `kind` being `note`, `drawing` or
`attachment`). A copy is an ordinary file that syncs like any other: compare it with its file, edit the file, then
delete the copy with `mosaic note delete` (`mosaic drawing delete`, `mosaic attachment delete`), after which the file
is no longer listed on any device. Which file a copy belongs to is read from its name, so the copies another device
or an Obsidian user made count, and a copy renamed by hand becomes an ordinary file; renaming or moving a file takes
its copies along. An unreachable server leaves the list as this device last synced it, with a `notes-out-of-date`
warning. An agent device cannot list them.

`mosaic note delete <note>`, `mosaic drawing delete <drawing>`, `mosaic attachment delete <file>` and
`mosaic folder delete <folder>` move what they name to the Trash (UC-50), a folder with everything in it at one time
(AF-01), with no confirmation: the Trash is the undo. The files leave the vault folder for the Trash area, `trash` in the
data folder, kept by item; then the command syncs once, and every device moves them to its own Trash. Links to them
stay as written and lead nowhere, and the pins of the notes that went are released (`--json`:
`{"kind","path","trashedAt","files","folders","unpinned","synced"}`, `trashedAt` the one deletion time of everything
that went). A change wins over a deletion: what another device edits, renames or moves before it hears of the
deletion comes back out of the Trash on every device with that change. A path that is not there, or not of the
command's kind, exits 2 (`note-not-found`, `drawing-not-found`, `entry-not-found`). An unreachable server leaves the
deletion waiting with a `sync-pending` warning. An agent device cannot delete (exit 8, `agent-device-refused`).

`mosaic project create --kind normal|issue <name> [--key <key>]` creates a project as the app does (UC-28): it syncs
once first, so the name, unique ignoring case, and the key, 1 to 20 lowercase letters, digits and hyphens and suggested
from the name when `--key` is absent, are checked against every device's projects; then it makes the project's content
key, its columns, its Board view and an issue project's counter, and syncs once more to upload them, the key first
(`--json`: `{"project":{"id","kind","name","key","inbox","openWorkItems"},"board":{"view","columns"},"synced"}`,
`kind` being `normal` or `issue`). A name or key refused exits 2 saying why (`project-name-required`,
`project-name-taken`, `project-key-required`, `project-key-too-long`, `project-key-invalid`, `project-key-taken`). An
unreachable server leaves the project waiting on this device with `projects-out-of-date` and `sync-pending` warnings.
An agent device cannot create a project (exit 8, `agent-device-refused`). `mosaic project list` lists the projects
after one sync, the Inbox first, then by name, each with its key, kind and open work items (`--json`:
`{"projects":[{"id","kind","name","key","inbox","openWorkItems"}]}`); unreachable, as this device last synced them,
with a `projects-out-of-date` warning. On a full device it also settles two projects that two devices gave one name or
key offline, numbering the younger one's (`Work 2`, `work-2`), and uploads that; an agent device lists its projects.
`mosaic vault unlock`, `mosaic vault recover` and `mosaic pair`, as a full device, make the vault's Inbox when the server
holds none; it uploads with the next sync.

`mosaic project rename <project> [--name <name>] [--key <key>]` renames the project with the key `<project>`, gives it
another key, or both, as the app does (UC-29), with at least one of `--name` and `--key` (exit 2, `usage`, without
either): it syncs once first, so the new name and key are checked against every device's projects as on creation, the
project's own being free to it, then once more to upload the change (`--json`:
`{"project":{"id","kind","name","key","inbox","openWorkItems"},"previous":{"name","key"},"synced"}`). The new key
addresses the project and its issues; the old one addresses nothing (exit 2, `project-not-found`, as for any key no
project has). A name or key refused exits 2 saying why, as for `project create`; the Inbox can be renamed too, but no
other project takes the name Inbox or the key `inbox`, even then (`project-name-reserved`, `project-key-reserved`). An
unreachable server leaves the change waiting on this device with `projects-out-of-date` and `sync-pending` warnings. An
agent device cannot rename a project (exit 8, `agent-device-refused`).

`mosaic project delete <project> [--tasks inbox|trash] [--issues <key>|trash] [--yes]` deletes the project with the
key `<project>` as the app does (UC-31): it goes to the Trash with its columns, its views and its issue counter, one
entry there, restored whole within 30 days (`mosaic trash restore <name>`); its name and key are free meanwhile, and it
comes back numbered (`Work 2`, `work-2`) when another project took them. A normal project's tasks go to the Inbox (an
open task to its first column, a done one to its last, still done) or the Trash with it (`--tasks`), an issue project's
issues and milestones to another issue project, given by its key, or
the Trash (`--issues`); the option of the other kind exits 2. When the project holds some and the option is absent, it
asks at a terminal, and exits 2 naming the option with `--no-input` or without a terminal. It asks to confirm at a
terminal (`[y/N]`; any other answer deletes nothing, `project-deletion-cancelled`), and needs `--yes` otherwise (exit
2). It syncs once first and once after to upload the deletion (`--json`:
`{"project":{"id","kind","name","key","inbox","openWorkItems"},"trashedAt","held":{"workItems","milestones"},"movedTo",
"synced"}`, `movedTo` the project the work items went to, or null). The Inbox cannot be deleted (exit 2,
`inbox-not-deletable`); a key no project has exits 2 (`project-not-found`), and so does `--issues` naming no other
issue project (`project-move-target-invalid`). A project another device changed before the deletion reached it comes
back whole, on every device. An unreachable server leaves the deletion waiting with `projects-out-of-date` and
`sync-pending` warnings, which name no project. An agent device cannot delete a project (exit 8,
`agent-device-refused`).

`mosaic project column add <project> <name>`, `rename <project> <column> <new-name>`, `move <project> <column> --to
<position>` and `remove <project> <column> [--move-to <column>]` change the board of the project with the key
`<project>` as the app does (UC-30), a column named ignoring case: each syncs once first, so the board is the one every
device left, then once more to upload the change. A column is added before the last one; `--to` is its new position, 1
for the first; a removed column's work items go first to the column `--move-to` names, or to the one to its left (right
for the first). The JSON of each holds the board after it, `{"project":{"id","key","name"},"columns":[{"id","name",
"position","workItems"}]}`, with `"column"` and `"synced"` (and `"previous":{"name"}` for a rename,
`"previous":{"position"}` for a move), or, for a removal, `"removed":{"id","name"}`, `"movedTo"`, `"movedWorkItems"`
and `"synced"`. `mosaic project column list <project>` lists the board after one sync (`--json`: the board as above);
an agent device lists its projects' boards. A board of 8 columns refuses another (`column-limit-reached`), one of 2
refuses a removal (`column-minimum-reached`), and a name empty or another column's (`column-name-required`,
`column-name-taken`), a column the board does not have (`column-not-found`), `--move-to` the column itself
(`column-move-to-itself`) and a position the board does not have (`column-position-invalid`) are refused: each exits 2
saying why. An unreachable server leaves the change waiting with `projects-out-of-date` and `sync-pending` warnings,
which name no project or column. An agent device cannot change a board (exit 8, `agent-device-refused`).

`mosaic task create <title> [--project <key>] [--description <markdown>|--description-file <path>] [--start <date>]
[--due <date>] [--due-time <HH:MM>] [--tag <tag>]... [--estimate <sessions>] [--link <note>]... [--subtask <text>]...`
creates a task as the app does (UC-32), in the normal project with the key `--project`, or the Inbox when absent: it
syncs once first, so the board is the one every device left, puts the task at the end of the board's first column, and
syncs once more to upload it (`--json`: `{"task":{"id","project":{"id","key","name"},"column":{"id","name"},"position",
"title","description","startDate","dueDate","dueTime","tags","estimate","done","links":[{"noteId","path"}],"subtasks":
[{"text","done"}]},"synced"}`). Dates are `YYYY-MM-DD`, days of the calendar in no time zone, and `--due-time` needs
`--due`; `--tag`, `--link` and `--subtask` repeat, a link naming a note by its path in the vault, with or without `.md`.
A title empty or over 200 characters (`task-title-required`, `task-title-too-long`), a date or time not written so
(`task-date-invalid`, `task-time-invalid`), a time without a date (`task-due-date-required`), a start date after the due
date (`task-start-after-due`), an estimate that is not a whole number of 1 or more (`task-estimate-invalid`), an issue
project (`task-project-not-normal`: `mosaic issue create` makes issues) and both description options are refused: each
exits 2 saying why. A linked note
that does not exist is offered for creation at a terminal (`[y/N]`; no creates nothing, `task-creation-cancelled`), and
exits 2 with `--no-input` or without a terminal (`linked-note-not-found`). `mosaic task list [--project <key>]` lists
the tasks of a project, or of every project, the Inbox first, column by column, each in its place, after one sync
(`--json`: `{"tasks":[...]}`, each as above). An unreachable server leaves the task waiting on this device with
`projects-out-of-date` and `sync-pending` warnings, which name no task. An agent device creates and lists tasks in its
projects only, and links no notes (exit 8, `agent-device-refused`). Every task's JSON has `"kind":"Task"|"Issue"`,
`"number"` and `"reference"`, an issue's number and `app#12`, both null for a task and a draft; `task list` and
`task show` show an issue's reference, or "Draft — no number yet".

`mosaic issue create <project-key> --title <title> [--description <markdown>|--description-file <path>] [--start <date>]
[--due <date>] [--due-time <HH:MM>] [--label <label>]... [--estimate <sessions>] [--note <note>]... [--subtask <text>]...
[--draft]` creates
an issue as the app does (UC-61, FR-CL-08) in the issue project `<project-key>` names: it syncs once first, puts the
draft at the end of the board's first column, and syncs once more, which numbers it and uploads it, and reports it as
`app#12` (`--json`: `{"created":"issue","workItem":{...,"kind":"Issue","number":12,"reference":"app#12"},"draft":false,
"synced":true}`, the work item as `task create` reports a task). `--label` (compared ignoring case), `--note` (a note it
links to, by its path) and `--subtask` repeat. Unreachable, it fails before creating anything (exit 6,
`remote-unavailable`), unless `--draft`, which creates the draft, with no number yet, numbered and uploaded at the next
`mosaic sync`, an `issue-draft` warning saying so (`"draft":true`, `"reference":null`). An issue the sync could not
number, its project's counter not readable, is not kept without `--draft` (exit 8, `issue-not-numbered`). In a normal
project it creates a task instead and says so (AF-06, `"created":"task"`). Refusals are `task create`'s (exit 2), and
so is a project not there (`project-not-found`). An agent device creates issues in its projects, and links no notes.

`mosaic issue show <issue>`, `mosaic issue edit <issue>` and `mosaic issue subtask ...` show and change an issue as the
app does (UC-62). `<issue>` is its reference, `app#12`, the project key in any case, or its id or at least its first 8
characters that no other issue shares, as a draft is given, which has no number yet; one no issue has exits 2 (`issue-not-found`,
`issue-ambiguous`), and so does a task's id. A reference addresses the issue numbered so in that project now: an issue
moved away is no longer `app#12`. Each syncs once first, then once more to upload the change. `mosaic issue show` prints
it as `task show` does a task, its labels as labels (`--json`: `{"issue","focusSessions"}`). `mosaic issue edit <issue>`
takes `task edit`'s options, labels added and removed with `--add-label <label>` and `--remove-label <label>` (ignoring
case), and changes only what is given (AF-03); nothing given exits 2. `--project <key>` moves it to the end of that
issue project's first column, a draft there, which the sync after the change numbers and uploads (`--json`:
`{"issue","movedFrom":{"id","key","name","reference"}|null,"synced"}`, `movedFrom.reference` the number it had in the
project it left, never given again, and `issue.reference` the new one, null while it is a draft). A normal project exits
2 (`issue-project-not-issue`); refusals are `issue create`'s. Unreachable, the change waits on this device with
`projects-out-of-date` and `sync-pending` warnings, a moved issue a draft until the next sync. `mosaic issue subtask add
<issue> <text> [--at <n>]`, `check`, `uncheck`, `rename`, `move` and `remove` change its checklist as `task subtask` does
(`--json`: `{"issue","action","subtask":{"id","number"},"synced"}`). An agent device edits its projects' issues and moves
them between its projects only: a project it was not given is refused, naming the rule, and so is linking a note (exit 8,
`agent-device-refused`). `--milestone <milestone>` on `issue create` and `issue edit` gives the issue one of its
project's open milestones, by its title, ignoring case, or its id; a closed one it already has stays, and
`--no-milestone` clears it. Another project's milestone exits 2 (`milestone-other-project`), and so do a closed one
(`milestone-closed`), one not there (`milestone-not-found`) and a task (`task-milestone-not-issue`). Moved with
`--project`, the issue leaves its milestone behind, unless `--milestone` gives one of the new project's. `mosaic issue
show` prints `Milestone Beta`, `(closed)` after a closed one, and every task's JSON gains `"milestone":{"id","title",
"closed"}|null`.

`mosaic issue list [--project <key>] [--state open|closed|all]` lists the issues of every issue project, or of one,
open ones by default, after one sync: each with its reference (a draft with the start of its id), its column, its due
date and its title (`--json`: `{"issues":[...]}`, each as `issue show` gives it). A normal project exits 2
(`issue-project-not-issue`) and one not there `project-not-found`; unreachable, it lists them as this device last
synced them with a `projects-out-of-date` warning. `mosaic issue delete <issue>` moves an issue to the Trash, where
`mosaic trash restore` brings it back, and syncs once (`--json`: `{"issue","trashedAt","synced"}`); unreachable, it
uploads at the next sync. An agent device lists its projects' issues only, and cannot delete them (exit 8,
`agent-device-refused`).

`mosaic issue close <issue> [--not-planned]` closes an issue, as completed or as not planned, at the end of its board's
last column; on a closed issue it changes the reason, where it is (UC-63). `mosaic issue reopen <issue>` reopens it, at
the end of the first column, its number unchanged; an issue closed with that reason, or open, already is left as it is.
Each syncs once first and once after (`--json`: `{"issue","action":"closed"|"reopened","changed","from":{"column":
{"id","name"},"closeReason"},"synced"}`, `issue.closeReason` `Completed`, `NotPlanned` or null while open). `mosaic
issue show` prints `Open`, `Closed — completed` or `Closed — not planned`, and `mosaic task list` marks a closed issue
`(closed — completed)` or `(closed — not planned)`. `mosaic task done` on an issue closes it as completed (a closed one keeps its reason), `task reopen`
reopens it, and `task move` into or out of the last column closes or reopens it, each saying so of the issue. Every
task's JSON gains `closeReason`, null for a task, and so does each work item of `mosaic calendar --json`, whose rows
mark a closed issue `closed — completed` or `closed — not planned` instead of `done`. `mosaic today add` on a closed
issue says it is closed (`task-done`, exit 2). An agent device closes and reopens its projects' issues.

`mosaic issue comment <issue> [<body>]` writes a comment on an issue as the app does (UC-64), its Markdown given as the
argument, or read from `--body-file <path>` or, with `--stdin`, from standard input: exactly one of them, or it exits 2
(`usage`); nothing is waited for. `mosaic issue comments <issue>` lists the thread in order, each comment's first 8
characters of id, device, `(agent device)` for an agent's, time, when it was edited, and its text indented under it
(`--json`: `{"issue","comments":[{"id","issueId","body","device":{"id","name","agent","current"},"createdAt",
"editedAt","mayChange"}]}`). `mosaic issue comment edit <comment> [<body>]` gives a comment new text, taken as `issue
comment` takes it, the same text leaving it as it is (`--json`: `{"comment","changed","synced"}`), and `mosaic issue
comment delete <comment>` deletes it for good, asking at a terminal first, and needing `--yes` with `--no-input` or
without a terminal (exit 2 naming it); its text stays in the issue's history (`--json`: `{"comment","synced"}`, the
comment as it was). `<comment>` is its id or at least its first 8 characters no other comment shares (`comment-not-found`,
`comment-ambiguous`: exit 2). Writing reports `{"issue","comment","synced"}`. Each syncs once first and once after; an
empty comment exits 2 (`comment-body-required`), and so does one over 65,536 characters (`comment-body-too-long`).
Unreachable, the change waits on this device with a `sync-pending` warning. An agent device comments on its projects'
issues and edits and deletes its own comments; another device's is refused, naming the rule, before anything is asked
(exit 8, `agent-device-refused`).

`mosaic milestone list <project>` lists an issue project's milestones after one sync, as the app does (UC-65): each
with the first 8 characters of its id, open or closed, its due date or `no due date`, its progress (`1 of 3 issues
closed`, or `No issues`) and its title (`--json`: `{"project":{"id","key","name"},"milestones":[{"id","project",
"title","description","dueDate","closed","closedAt","progress":{"closed","total"}}]}`, `closedAt` ISO 8601, null while
open). `mosaic milestone create <project> --title <title> [--description <markdown> | --description-file <path>] [--due
<date>]` creates one, open. `mosaic milestone edit <project> <milestone>` changes its `--title`, `--description` (`""`
for none) or `--description-file`, and `--due` or `--no-due`; nothing given exits 2. `mosaic milestone close` and
`mosaic milestone reopen` close and reopen it, whatever its issues, which stay as they are. Each syncs once first and
once after (`--json`: `{"milestone","action":"created"|"edited"|"closed"|"reopened","changed","synced"}`).
`<milestone>` is its title, in any case, or its id or at least its first 8 characters (`milestone-not-found`, `milestone-ambiguous`:
exit 2); `<project>` is an issue project's key (`project-not-found`, `milestone-project-not-issue`: exit 2). A title
empty, over 200 characters or another milestone's in the project ignoring case exits 2 (`milestone-title-required`,
`milestone-title-too-long`, `milestone-title-taken`), and so does a date that is not `YYYY-MM-DD`
(`milestone-date-invalid`). `mosaic milestone delete <project> <milestone>` moves it to the Trash and clears it from its
issues, the Trash's included (`--json`: `{"milestone","trashedAt","issues","synced"}`, `issues` how many it was
cleared from); restored, it is on none of them. Unreachable, a change waits on this device with a `sync-pending`
warning. An agent device lists, creates, edits, closes and reopens its projects' milestones, and its `delete` is refused
naming the rule (exit 8, `agent-device-refused`).

`mosaic view list <project>` lists a project's views after one sync, as the app does (UC-66): each with the first 8
characters of its id, its type, its name, its filter, sorting and grouping, and `(opens here)` on the one the project
opens on on this device, the one last shown here with `mosaic view show`, or the first (`--json`: `{"project","views":
[{"id","project","name","type","position","filter","filters","sorting","grouping","columns"}],"opening"}`). `mosaic view
add <project> --name <name> --type list|table|board|roadmap` adds one after the others, with no filter, sorting or
grouping. `mosaic view rename <project> <view> <new-name>` and `mosaic view type <project> <view> <type>` keep its
settings. `mosaic view edit <project> <view>` sets its `--filter <expression>` (replacing its filters) or `--no-filter`,
`--sort <field>[:asc|desc]` (`title`, `start`, `due` or `created`; `none` for the board's order), `--group column|state|
milestone|none`, and a table's `--columns <fields>` (of `title`, `number`, `state`, `column`, `start`, `due`, `tags`,
`milestone` and `estimate`, in order; `default` for its kind's); nothing given exits 2. Each syncs once first and once
after (`--json`: `{"view","action":"added"|"renamed"|"retyped"|"edited","changed","previous","synced"}`). The filter is
terms separated by spaces, each `key:value`, values separated by commas and quoted when they hold a space or a comma,
words without a key being text: `state:open` or `state:done` (`closed` too), `column:<name>,...` (names ignoring case),
`tag:<tag>,...` (`label:` too, ignoring case), `milestone:<title or id>,...` or `milestone:none` (issue projects),
`start:FROM..TO` and `due:FROM..TO` (`YYYY-MM-DD`, either end left out, or one day), and `text:<words>` (in the title or
description, ignoring case): any value of a key matches, and every key given must (`--filter 'state:open column:"In
progress",Review tag:urgent due:..2026-12-31 login'`). `mosaic view show <project> [<view>]` prints the project's work
items as the view shows them, the one it opens on here when none is named, which it opens on next: a list's in order,
a board's under each of its columns, a table's as a table of its fields, a roadmap's dated ones by their dates and the
others apart (the app draws its timeline; a roadmap ignores its grouping, as it does its sorting), each under its group
when grouped (`--json`: `{"view","groups":[{"name","workItems"}],"undated","fields",
"count"}`, each work item as `mosaic task list --json` gives it). `mosaic view delete <project> <view>` deletes it, its
work items staying (`--json`: `{"view","deletedAt","synced"}`). `<view>` is its name, in any case, or its id or at least its
start of it (`view-not-found`, `view-ambiguous`: exit 2). A name empty, over 50 characters or another view's of the
project ignoring case exits 2 (`view-name-required`, `view-name-too-long`, `view-name-taken`), and so do a type there is
not (`view-type-invalid`), a 21st view (`view-limit-reached`), deleting the last one (`view-minimum-reached`), a filter
the syntax does not take, a column the board has not (`column-not-found`), a milestone the project has not
(`milestone-not-found`), and a date that is no day (`view-setting-invalid`). Unreachable, a change waits on this device
with a `sync-pending` warning. An agent device lists, shows, adds, renames, retypes and edits its projects' views, and
its `delete` is refused naming the rule (exit 8, `agent-device-refused`).

`mosaic task show <task>`, `mosaic task edit <task>`, `mosaic task subtask ...` and `mosaic task delete <task>` change a
task as the app does (UC-33). `<task>` is its id, or at least its first 8 characters that no other task shares, in any case: `mosaic
task list` shows the first 8 characters of each first on its line, and `--json` the whole id. A start no task has
exits 2 (`task-not-found`), and so does one several share (`task-ambiguous`). Each syncs once first, so the task is
the one every device left, then once more to upload the change. `mosaic task show <task>` prints the task with every
detail, its subtasks numbered (`--json`: `{"task":{...}}`, as `task create` reports it, each subtask with its `id`).
`mosaic task edit <task> [--title <title>] [--description <markdown>|--description-file <path>] [--start <date>|
--no-start] [--due <date>|--no-due] [--due-time <HH:MM>|--no-due-time] [--add-tag <tag>]... [--remove-tag <tag>]...
[--estimate <sessions>|--no-estimate] [--link <note>]... [--unlink <note>]... [--project <key>]` changes only the fields
given, so what another device changed meanwhile in the others stays (AF-02); nothing given exits 2. Each refusal is the
one `task create` gives (AF-01), and clearing the due date of a task with a due time needs `--no-due-time` too.
`--unlink` takes a linked note's path or id (`task-link-not-found` when the task does not link it); a missing note to
link is offered for creation as `task create` does. `--project` moves the task to the end of that normal project's
first column, open again if it was done (`--json`: `{"task","movedFrom":{"id","key","name"}|null,"synced"}`). `mosaic
task subtask add <task> <text> [--at <n>]`, `check <task> <subtask>`, `uncheck <task> <subtask>`, `rename <task>
<subtask> <text>`, `move <task> <subtask> --to <n>` and `remove <task> <subtask>` change its checklist, a subtask given
by its number, 1 for the first, or its id (`subtask-not-found`; `--json`: `{"task","action","subtask":{"id","number"},
"synced"}`). `mosaic task delete <task>` moves the task to the Trash on its own (`--json`: `{"task","trashedAt",
"synced"}`). An unreachable server leaves the change waiting on this device with `projects-out-of-date` and
`sync-pending` warnings, which name no task. An agent device edits and moves tasks between its projects only, a move
to a project it was not given refused naming the rule (FR-CL-12), and neither links or unlinks notes nor deletes tasks
(exit 8, `agent-device-refused`).

`mosaic task move <task> [--column <name>] [--to <n>]` moves a task on its board as the app does (UC-34): to the column
`--column` names, ignoring case, its own when absent (`column-not-found` when its board has none), at the place `--to`
gives in it, 1 for the first, the end when absent; a place the column does not have, or neither option, exits 2. In the
board's last column the task is done; moved out of it, it is open again. `mosaic task done <task>` moves it to the end
of the last column, done, and `mosaic task reopen <task>` a done task to the end of the first column, open; a task done,
or open, already stays where it is. Each syncs once first and once after (`--json`: `{"task","action":"moved"|"done"|
"reopened","changed","from":{"column":{"id","name"},"place","done"},"place","of","synced"}`). An agent device moves its
projects' tasks. A repeating task made done by `mosaic task done` or `mosaic task move` gets its next occurrence as in
the app (UC-36), and the command says when it is due (`--json`: `"next":{"task","dueDate"}`, or null when no repeating
task was made done; a done occurrence reopened and done again names the next occurrence it has already).

`mosaic task repeat <task>` makes a task repeat as the app does (UC-35), with exactly one of `--weekdays <days>` (`mon`
to `sun`, or the days' names, separated by commas), `--day-of-month <1-31>`, `--every <n> --unit days|weeks|months` and
`--after-completion <days>`, or stops it with `--stop`, the task and its due date staying; other combinations, and a
day of the week it does not know, exit 2 (`usage`), and so does a rule refused (`recurrence-weekday-required`,
`recurrence-day-of-month-invalid`, `recurrence-interval-invalid`, `recurrence-days-invalid`). A task without a due date
gets the first day the rule allows from today, by this computer's calendar. It syncs once first and once after
(`--json`: `{"task","action":"repeating"|"stopped","changed","dueDateSet","synced"}`, the task's `recurrence` being
`{"kind":"Schedule","weekdays"}`, `{"kind":"Schedule","dayOfMonth"}`, `{"kind":"Schedule","interval","intervalUnit"}`,
every N months with `"anchorDay"`, the day of the month it keeps (UC-36), `{"kind":"AfterCompletion",
"daysAfterCompletion"}` or null, in every task's JSON). `mosaic task show` says the rule. An
agent device makes its projects' tasks repeat.

`mosaic task reschedule <task> <date>` moves a task to another day as a drag on the calendar does (UC-42): its due date
becomes `<date>`, YYYY-MM-DD, its due time stays and its start date moves by as many days; a repeating task's
occurrence moves alone, its rule unchanged, and its next occurrence keeps to the schedule, while
`mosaic task edit --due` moves the whole series. A task without a due date (`task-not-due`) and a day that is not one
(`task-date-invalid`) exit 2. It syncs once first and once after (`--json`: `{"task","from","changed","synced"}`,
`from` the due date it had). An agent device moves its projects' tasks.

`mosaic task from-line <note> <line> [--project <key>]` turns a checklist line of a note into a task as the app does
(UC-37): `<note>` is the note's path in the vault, with or without `.md`, and `<line>` its line number, 1 for the first.
A line that is not an unticked checklist line with text, as the note is on this computer, exits 2
(`checklist-line-not-found`), and so does a line number that is not a whole number of 1 or more (`usage`). It syncs once,
creates the task titled with the line's text at the end of the first column of the project `--project` names,
or the Inbox, linked to the note, then rewrites the line as a link to it, `- [Buy paint](mosaic://task/<id>)`, and syncs
once more; in an issue project, `--project` makes it an issue, numbered by that sync (UC-61), a draft until the next sync
when the server cannot be reached. A text over 200 characters puts its first 200 in the title and the rest in the
description, which the command says (AF-01). When the sync changed the note, the line is found again by its text; when it is gone or several
lines have it, the note is left as it is and the command says so (`--json`: `{"task","note":{"path","line"},
"rewritten","split","synced"}`). An unreachable server leaves the change waiting with `projects-out-of-date` and
`sync-pending` warnings, which name no task or note. An agent device cannot read notes (exit 8,
`agent-device-refused`).

`mosaic today` prints the Today dashboard's lists as the app shows them (UC-38 AF-04), after one sync: the open tasks
due today or overdue from every project, overdue first and marked `overdue`, each with the first 8 characters of its
id, due date and time and project key; the open tasks planned for today or an earlier day (UC-39), the oldest plan
first, an earlier day's marked `planned <date>`; up to 8 suggestions to add, `started <date>` or `due <date>`; the
pinned notes; and the 8 notes changed most recently on any device, the pinned ones left out. Today is this computer's
day. With nothing due or planned it says the day is clear (`--json`: `{"date","due":[{"id","title","project":{"id",
"key","name"},"dueDate","dueTime","overdue"}],"planned":[{"id","title","project","plannedFor","earlier"}],
"suggestions":[{"id","title","project","reason":"started"|"due","date"}],"recentNotes":[{"itemId","path","title",
"changedAt"}],"pinnedNotes":[{"itemId","path","title"}],"focus","milestones":[{"id","title","project","dueDate",
"overdue","progress":{"closed","total"},"issues":[{"id","title","reference"}]}]}`, a key per section, which later
sections add to). The milestones due today or overdue (UC-65) are printed after the suggestions, open ones with open
issues only, each with its open issues not due by their own date. An
unreachable server lists them as this device last synced them, with a `projects-out-of-date` warning. An agent device
lists its projects' tasks and no notes: `recentNotes` and `pinnedNotes` are null, and the text says notes are not
available on an agent device. It exits 0.

`mosaic today add <task>` adds a task to today as the app does (UC-39), its plan recording today by this computer's
calendar, and `mosaic today remove <task>` deletes its plan; the task is given as the `task` commands take it. A done
task (`task-done`), one due today or overdue (`task-already-due`), one planned already (`task-already-planned`) and,
to remove, one not planned (`task-not-planned`) exit 2, saying why. Each syncs once first and once after (`--json`:
`{"task","action":"added"|"removed","synced"}`, the plan in the task's `plannedFor`, YYYY-MM-DD or null, which every
task's JSON now has). `mosaic task show` says the plan. An agent device plans its projects' tasks.

`mosaic focus` prints the Pomodoro session on (UC-45) after one sync, as the app shows it: its time left, computed from
its stored end time on this computer's clock, its end time and its task, or that none is on (`--json`: `{"session":
{"id","kind","workItem":{"id","title"},"state","startedAt","endsAt","pausedAt","remainingSeconds","startedHere"}}`, the
session null when none is on and `workItem` null for one on its own). `mosaic focus start [<task>]` starts a focus
session, on its own or for the task given as the `task` commands take it, for the Pomodoro settings' focus length (25
minutes), after one sync and with one more to upload it (`--json`: `{"session","stopped","synced"}`, `stopped` the
sessions it stopped). With a session on, it asks at a terminal whether to stop it first, and anything but yes changes
nothing (`focus-start-cancelled`, exit 1); without a terminal, or with `--no-input`, it needs `--yes` and otherwise
exits 2. Unreachable, it starts the session here, which uploads at the next sync (`synced` false, with a
`sync-pending` warning, AF-02); when two devices each started one, the later start is kept everywhere, and a CLI whose
own session was stopped so says it once, with a `focus-session-stopped` warning naming the device. `mosaic today` adds
the session on (`focus`, the same object, or null). An unknown task exits 2 (`task-not-found`); an agent device is
refused (`agent-device-refused`, exit 8). The CLI never notifies a session's end: the app does.

`mosaic focus pause`, `mosaic focus resume` and `mosaic focus stop` (UC-46) pause the session running, keeping its
time left; resume the session paused, until this computer's now plus that time; or stop the session on, running or
paused, never counted as done; nothing is asked. Each syncs once first and once after to upload the change (`--json`:
`{"session","synced"}`, the session as `mosaic focus` gives it); unreachable, the change is made here and uploads at
the next sync (`synced` false, AF-02). With no session on, or its end passed, each exits 2
(`pomodoro-session-not-on`), as do a pause of a paused session (`pomodoro-session-already-paused`) and a resume of a
running one (`pomodoro-session-not-paused`); an agent device is refused (`agent-device-refused`, exit 8).

Every command that reads the sessions after its sync, `mosaic focus`, its subcommands, `mosaic today` and
`mosaic task show`, marks completed a session whose end has passed (UC-47 AF-01) and uploads it; the CLI never
notifies. `mosaic focus` then answers `{"session","completed","offer"}`: `completed` the sessions it marked completed,
and, with none on, `offer` what comes next after the session completed last, `{"next","minutes","focusSessions",
"after","count"}`: `next` `short-break` or `long-break` after a focus session, `focus` after a break, `focusSessions`
the focus sessions completed today since the last long break, `after` the session completed, and `count`
`{"done","estimate"}` for a focus session's task (null otherwise); sessions now have the kinds `short-break` and
`long-break` and the state `completed`. It prints "Focus on “<title>”: completed at <time>.", the task's count, "1 of 2
sessions.", and the command for what comes next. `mosaic focus break [--short|--long] [--yes]` starts the break
offered, or the one named, a short one when none is offered, for its length in the Pomodoro settings, as `mosaic focus
start` starts a session (`--json`: `{"session","stopped","synced"}`; with a session on, exit 2 without `--yes` when
nobody can be asked; `--short` with `--long` exits 2; an agent device exits 8). `mosaic task show` gives the task's
completed focus sessions beside its estimate, "Estimate 1 of 2 sessions" (`--json`: `focusSessions`, null on an agent
device, which has no Pomodoro).

`mosaic focus settings` (UC-49) prints the vault's Pomodoro settings after one sync, 25, 5 and 15 minutes and 4 sessions
until changed; `--focus`, `--short-break`, `--long-break` and `--sessions` change the values given, the others kept, and
sync once more to upload them (`--json`: `{"settings":{"focusMinutes","shortBreakMinutes","longBreakMinutes",
"sessionsBeforeLongBreak"},"changed","synced"}`, `changed` the values it changed, `synced` null when none). Each value
is a whole number from 1 to 240 minutes of focus, 120 for each break and 12 sessions; another exits 2
(`pomodoro-settings-invalid`), saying which and why, before anything is read. Unreachable, the change is made here and
uploads at the next sync (`synced` false). The next session started on any device takes them; the session on keeps its
end. An agent device is refused (`agent-device-refused`, exit 8).

`mosaic calendar [--from <date>] [--to <date>]` prints what is on the calendar (UC-40) after one sync, from `--from` to
`--to`, both included, today through the next 7 days by default, today being this computer's day: under each day that
has any, the tasks due that day from every project, the Inbox included, each with the first 8 characters of its id, its
due time or `all day`, `done` when done, a closed issue `closed — completed` or `closed — not planned` (UC-63), and its
project key, those without a time first, then by time, then by title.
The events starting that day are listed too (UC-41), a repeating one's occurrences each on its day, with their times from
start to end, `event` for a kind and their place after their title; and the subscribed calendars' events (UC-43),
their calendar's name for a kind. A subscribed calendar this computer never fetched, or last refreshed more than 30
minutes ago, is fetched first; one that cannot be keeps the events fetched before, with a
`calendar-subscription-out-of-date` warning.
A day that is not one written YYYY-MM-DD (`calendar-date-invalid`) and a range that ends before it starts
(`calendar-range-invalid`) exit 2 (`--json`: `{"from","to","entries":[{"kind":"work-item","id","title","project":{"id",
"key","name"},"date","time","done","closeReason"}]}`, `time` HH:MM or null, `closeReason` a closed issue's `Completed`
or `NotPlanned`, else null; an event's entry is
`{"kind":"event","id","title","date","time","start","end","allDay","place","occurrence"}`, `start` and `end`
YYYY-MM-DDTHH:MM±HH:MM on this computer's clock or the day all day, `occurrence`, set for a repeating event's, its
original start; a subscribed calendar's event's is `{"kind":"subscribed-event","id","title","date","time","start","end",
"allDay","place","description","occurrence","subscription":{"id","name"}}`, its `id` the event's UID in its calendar).
An unreachable server lists them as this device last synced them, with a `projects-out-of-date` warning. It exits 0.
An agent device is refused (`agent-device-refused`, exit 8): the calendar is a full device's.

`mosaic calendar subscribe --name <name> --address <url> [--color <color>]` subscribes to a calendar (UC-43) after one
sync: the CLI fetches its feed directly, as the installed apps do (at most 10 MB, within 20 seconds and 3 redirects),
reads it, then saves the subscription, the first unused color by default, and syncs once more to upload it (`--json`:
`{"subscription":{"id","name","color","fetched","refreshedAt","outOfDate","failure"},"synced"}`). `mosaic calendar
subscriptions [--show-address]` lists them after one sync (`--json`: `{"subscriptions":[…]}`); the private address is
printed only with `--show-address`, never in a warning or an error. `mosaic calendar refresh [<subscription>]` fetches
them all again, or the one given by name, id or at least its first 8 characters (`--json`: `{"refreshed":[{"subscription","error"}]}`,
the error `{"code","message"}` or null); one that fails keeps its events, with a `calendar-subscription-out-of-date`
warning, and the one given that fails exits with its error. An empty or long name, a color not of the palette, an
address that is not http(s) and an unknown subscription exit 2; an address that cannot be reached or does not answer in
time exits 6 (`calendar-feed-unreachable`, `calendar-feed-too-slow`), one that answers an error, redirects too often,
is too large or is not a calendar exits 8 (`calendar-feed-error-status`, `calendar-feed-too-many-redirects`,
`calendar-feed-too-large`, `calendar-feed-not-calendar`); nothing is saved then. An agent device is refused
(`agent-device-refused`, exit 8).

`mosaic calendar unsubscribe <subscription>` removes a subscribed calendar (UC-44), given by name, id or the start of
it, after one sync: at a terminal it asks first, and anything but yes changes nothing (`subscription-removal-cancelled`,
exit 1); without a terminal, or with `--no-input`, it needs `--yes` and otherwise exits 2. It is deleted at once, not
kept in the Trash and not restorable, its events and this computer's copy of its feed with it, and one sync sends the
deletion (`--json`: `{"subscription":{"id","name","color","fetched","refreshedAt","outOfDate","failure"},"synced"}`,
`synced` false, with a `sync-pending` warning, when the removal waits for the next sync). Every other device removes
it at its next sync, even one that renamed it meanwhile. An unknown subscription exits 2 (`subscription-not-found`); an
agent device is refused (`agent-device-refused`, exit 8).

`mosaic event add <title>` adds an event (UC-41) with the app form's options as flags: `--start` and `--end`
(YYYY-MM-DDTHH:MM on this computer's clock; without `--end`, an hour) or `--date` for an all-day one, `--place`,
`--notes`, `--remind` (times before the start, separated by commas: `0`, `10m`, `2h`, `1d`, `1w`, or `none`) and
`--repeat daily|weekly|monthly|yearly|none` with `--every <n>`, `--on mon,wed` (weekly; its own day by default) and
`--until <date>` or `--count <n>` (up to 999). `mosaic event edit <event>` changes the flags given, and `--title`;
`mosaic event delete <event>` moves the event to the Trash, its reminders with it; `mosaic event show <event>` prints it.
An event is given by its id or at least its first 8 characters. With `--occurrence <start>`, its original start as `mosaic calendar
--json` gives it, its day or its local time, `edit` and `delete` take `--this` for that occurrence alone (changed on its
own, or skipped) or `--series` for the whole series, moved as the occurrence's times given move it; `show` prints the
occurrence. Each syncs once first and once after (`--json`: `{"event":{"id","title","allDay","start","end","place",
"notes","reminders","repeat":{"rule","timeZone","description","custom"}},"occurrence","scope","synced"}`, `delete`
`{"id","title","scope","occurrence","synced"}`). An empty title (`event-title-required`), an end not after the start
(`event-end-not-after-start`), a repeat that cannot be (`event-repeat-…-invalid`), an unknown event or occurrence and
flags that do not go together exit 2, saying why; an agent device is refused (`agent-device-refused`, exit 8). The CLI
notifies no reminder: the app does. `mosaic trash` lists, restores and deletes events as it does tasks.

`mosaic trash list` lists the Trash after one sync (UC-51), the latest deletion first: each note, drawing, file and
folder deleted, with its deletion date, the days left before it is purged, 30 days after its deletion by this computer's
calendar ("last day" on the last day, "purged soon" once the 30 days are over and until the daily purge runs), and its
id. A folder deleted with what was in it is one entry, with how many files and folders went with it, and so is a project
deleted with its board, its kind `project` and its path its name (`--json`:
`{"entries":[{"id","kind","path","trashedAt","purgeAt","daysLeft","expired","files","folders","project"}]}`, `files` and
`folders` the paths that went, `project` only for a project: `{"kind","key","workItems"}`). `mosaic trash restore
<entry>` puts one back where it was, named by its id or by the path it was deleted from, in any case: the folders it was
in are made again when they are gone, a folder comes back with everything that went with it, and a file whose name was
taken since comes back numbered, `Plan 1.md`, which the command says (AF-01). Then it syncs once, and every device moves
its copy back; a note's pin stays released (`--json`:
`{"id","kind","from","path","files","folders","renamed","synced"}`, `renamed` the `{"from","to"}` of each file
numbered). A project, named by its id or its name, comes back with its board, under a numbered name and key when another
project took them, which the command says (`--json` adds `"project":{"kind","key","fromKey"}`; `from` and `path` are its
names before and after); a work item deleted with it comes back with it, and is not restored alone
(`trash-entry-in-project`). A task deleted on its own (`mosaic task delete`) is an entry of its own, kind `work-item`, its path
its title (`--json` adds `"task":{"project":{"id","key","name"}|null,"inbox","issue","withProject","needsProject"}`):
restored, it goes back to its column, to the first column of its board when that column is gone, or to the Inbox when
its project is in the Trash or gone (its first column, or its last when the task is done, still done), which the
command says (`--json` adds `"task":{"project","column","inbox","issue","projectRestored","moved","reference"}`). An
issue never goes to the Inbox (UC-51 AF-04, AF-05): its issue project in the Trash comes back with it, board and views,
the issue keeping its number (`withProject`, then `projectRestored`); its project gone for good (`needsProject`), it
needs `--project <issue-project-key>`, the issue project it goes into, open at the end of its first column, numbered
there by the sync after it (`moved`, and `reference`, `web#1`, null for a task or while it waits to be numbered).
A milestone deleted on its own (UC-65) is an entry of kind `milestone`, its path its title (`--json` adds
`"milestone":{"project","withProject","needsProject"}`), restored as an issue is, under `Beta 2` when its title was
taken since, and on none of the issues it was cleared from (`--json` adds `"milestone":{"project","projectRestored",
"moved"}`). Without `--project` it fails naming it (FR-CL-10, exit 2, `issue-project-needed`); a normal project, one not there, no
issue project at all, or `--project` for any other entry exit 2 (`issue-project-not-issue`, `project-not-found`,
`no-issue-project`, `trash-project-not-needed`). A path or id the Trash does not hold, two entries deleted from the same path, or a file that
went with a folder (restore the folder) exit 2 (`trash-entry-not-found`, `trash-entry-ambiguous`,
`trash-entry-in-folder`). An unreachable server lists the Trash as this device last synced it, with a
`trash-out-of-date` warning, and leaves a restore waiting with a `sync-pending` warning. An agent device cannot use the
Trash (exit 8, `agent-device-refused`).

`mosaic trash delete <entry>` deletes one entry of the Trash permanently (UC-52), named as `mosaic trash restore` names
it: a folder goes with everything that went with it, a project with its board, a task alone. `mosaic trash empty` deletes
every entry.
Nothing comes back from either, on any device, so at a terminal each asks first (`[y/N]`; any answer but yes deletes
nothing and fails with `trash-deletion-cancelled`), and with `--no-input`, or without a terminal, each needs `--yes`
(exit 2 otherwise). The entry leaves this device's Trash at once; then the command syncs once to send the deletion, and
every other device deletes it at its next sync (`--json`:
`{"id","kind","path","files","folders","synced","restoredElsewhere"}` and
`{"entries":[{"id","kind","path"}],"synced","restoredElsewhere"}`). An item another device restored before the deletion
reached the server comes back instead, its path (a project's name) in `restoredElsewhere`. An unreachable server leaves
the deletion waiting, out of the Trash here, with a `sync-pending` warning; the next `mosaic sync` sends it. An agent
device is refused (exit 8, `agent-device-refused`).

`mosaic note links <note>` lists a note's links and embeds in order, each with its line and the vault file it leads
to, resolved as Obsidian resolves it, or that nothing is there (`--json`:
`{"path","links":[{"syntax","embed","path","subpath","display","target","line"}]}`, `path` as written and `target`
null when missing). `mosaic note backlinks <note>` lists the notes linking to a note, each link with its line as
context (`--json`: `{"path","backlinks":[{"source","links":[{"embed","subpath","display","context":{"line","text",
"start","end"}}]}]}`, the link being `text` from `start` to `end`). Both sync once first so the other devices' notes
count; when the server cannot be reached they answer from this device with a `notes-out-of-date` warning. They read
the note index kept in the data folder, which each command brings up to date with the files that changed. An agent
device cannot read notes.

`mosaic note search [words...]` lists the notes whose text, name or folder holds every word, best first, each with
the part of its text around a match and that match's line, the matches in `**bold**`. A word matches the words
starting with it, in any case and with or without accents; words in double quotes match as a phrase
(`'"weekly plan"'` in a shell), and `AND`, `OR`, `NOT`, `*` and the like are only words. `--tag <tag>` keeps the notes with
the tag or one nested under it (`#` optional, any case), and lists them all when no word is given; `--limit <n>`
lists at most `n` notes (50 by default). `--json`: `{"tag","total","results":[{"path","title":{"text","matches"},
"context":{"text","matches"},"line"}]}`, `matches` being `[{"start","end"}]` offsets in the text, `total` every note
that matches, and `line` null when only the name or folder matched; the search typed is not repeated. A search
nothing matches prints `No notes match.` and exits 0 (`"total":0`); neither words nor a tag exits 2 (`usage`).
`mosaic note tags` lists the tags of the vault's notes as Obsidian reads them, lowercased, each with how many notes
have it (`--json`: `{"tags":[{"tag","notes"}]}`). Both sync once first, warn `notes-out-of-date` when the server
cannot be reached, and read the note index; an agent device cannot read notes.

`mosaic sign-out` signs the CLI out: the server ends its device session, and its session and keys leave the keychain
or the key file, with the account details `mosaic account` kept; the data folder stays. When the server cannot be reached it signs out all the same, and the session
ends when its renewal token expires, or when another device removes this one (`--json`:
`{"signedOut":true,"serverSession":"ended"}`, `"not-ended"` when the server could not be reached, `"none"` when the
CLI was not signed in). With changes not uploaded yet it asks first, or takes `--yes`; under `--no-input` it fails
naming `--yes`.

`mosaic account close` closes the account: it explains what the server deletes and asks to confirm, or takes `--yes`;
then it asks for the password without echo, or reads it with `--password-stdin`, and the code when the account asks
for one (`--code` or `--recovery-code` on the same command), or confirms with Google in a browser with `--google`.
Once the server has deleted the account, the CLI's session and keys leave the keychain or the key file, with the
account details `mosaic account` kept; the data folder stays as plain files (`--json`: `{"closed":true}`). Under
`--no-input` without `--yes` it fails naming `--yes`, and nothing is deleted when the password or code is wrong (exit
8), the server cannot be reached (exit 6), or the device is an agent device (exit 8). Any other CLI or app of the
account finds its session ended at its next contact, and removes its session, its keys and its kept details.

`--json`, before or after the command, makes every answer machine-readable: the result as JSON on stdout and exit
status 0, or `{"error":{"code","message"}}` on stderr and a non-zero status. Warnings go to stderr, so stdout holds the
result alone.

Every command's help, `mosaic <command> --help` or `mosaic help <command> [<subcommand>…]`, gives examples, the shape
of its `--json` result, and the error's. A read (a list, `show`, `today`, `calendar`, `account`, the history) syncs
once first; when the server, the folder or Dropbox cannot be reached, it answers from this device's data all the same,
exit 0, with a warning on stderr (`projects-out-of-date`, `notes-out-of-date`, …) and `"outOfDate":true` in its
`--json` result, `false` when the sync finished (UC-70 AF-05). The wait for the remote is the usual one: 15 seconds a
request.

An agent device works in the projects it was given only: naming another project, by its key or in an issue's
reference, is refused naming that rule (`agent-device-refused`, exit 8), with no word of whether that project exists,
and so is any command only a full device runs (notes, drawings, the calendar, Pomodoro, the Trash, the vault's
passphrase, devices and keys).

An item is given by its id, whole or by at least its first 8 characters, in any case (FR-CL-05): a task, an issue (or
its reference, `app#12`), a comment, a milestone, a view, an event, a subscribed calendar, a change in the history, a
Trash entry, a device, and a note, drawing, attachment or folder besides its path. A shorter start is refused naming
the rule (`id-prefix-too-short`, exit 2). A text that names more than one item, by a path, a name or the start of an
id, is refused listing each one on a line of its own, with `--json`
`{"error":{"code","message","matches":[{"id","kind","title"}]}}` (exit 2, `<kind>-ambiguous`, `entry-ambiguous` for
the vault's files and folders): so is a path naming one item and the start of an id naming another, while the path
and the id of the same item name it.

| Exit status | Meaning                                                                                                         |
| ----------- | --------------------------------------------------------------------------------------------------------------- |
| 0           | Done                                                                                                            |
| 1           | An unexpected failure                                                                                           |
| 2           | The command line is wrong                                                                                       |
| 3           | Not available yet                                                                                               |
| 4           | The local data cannot be used                                                                                   |
| 5           | Secure storage cannot be used                                                                                   |
| 6           | The remote cannot be reached                                                                                    |
| 7           | Sign in again                                                                                                   |
| 8           | The remote refused the request, a file is past the item limit, or the vault passphrase or recovery key is wrong |
| 9           | There is no vault on this computer, and nothing says where to keep it: run `mosaic init`                        |
| 10          | The vault was moved to another remote (`vault-moved`): the message says where; `mosaic move follow`             |

| Variable                | What it does                                                                                                                                               |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MOSAIC_CLI_DATA_DIR`   | The data folder. By default `$XDG_DATA_HOME/mosaic-cli` (or `~/.local/share/mosaic-cli`) on Linux and `%APPDATA%\mosaic-cli` on Windows                    |
| `MOSAIC_CLI_KEY_FILE`   | `1` keeps keys in `keys.json` in the data folder, readable only by you, where there is no system keychain. Weaker than a keychain: the CLI warns each time |
| `MOSAIC_CLI_SERVER_URL` | The server's address, instead of the one the build names (`VITE_MOSAIC_API_URL`)                                                                           |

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
npx playwright test      # the app's end-to-end journeys
```

The app's end-to-end suite (`playwright.config.ts`, `apps/app/e2e/`) needs Docker, git and Playwright's Chromium
(`npx playwright install --with-deps chromium`). It builds mosaic-api's image from source and runs it with
PostgreSQL and a fake Heimdall in containers, which stop when the run ends. A third mosaic-api takes payments, with a
fake Moneta (`apps/app/e2e/support/fake-moneta.mjs`, reached through `MOSAIC_MONETA_TEST_API_URL`, which the server
honours in its E2E environment alone), for the journeys of billing (UC-72 to UC-76, FR-BL-15): the app is built for
it too and served on `127.0.0.1:4183` with the pages Moneta sends a buyer back to. The fake answers Moneta's App API,
changes a plan by Moneta's rule, and sends the server Moneta's events, one at a time and signed as Moneta signs them;
the journeys' browser reaches its hosted checkout and customer area at Moneta's public host, `moneta.e2e.test`, which
they route to it. Paying there, cancelling, paying an overdue bill and asking for a refund have it tell the server, and
its controls (`/_e2e/…`) make a renewal's payment late and then overdue. The fake Heimdall's administrators sign in
without a scope (UC-77): `owner.` addresses are the Scope Admin of Mosaic's scope, and a User of it too, and
`other-owner.` ones a Scope Admin of another scope. mosaic-api comes from, in order:

| Variable             | What it does                                                                                        |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| `MOSAIC_API_IMAGE`   | An image already built, used as it is                                                               |
| `MOSAIC_API_SOURCE`  | A checkout of mosaic-api, built as it is (`MOSAIC_API_SOURCE=../mosaic-api`)                        |
| `MOSAIC_API_GIT_URL` | Else a shallow clone of this repository (default: mosaic-api on Forgejo; CI uses its GitHub mirror) |
| `MOSAIC_API_REF`     | The branch or tag cloned (default `develop`)                                                        |

CI (Jenkins, through `yggdrasil.yml`) runs these checks, which also run on a machine of your own:

- `lint-and-test` (`ci/lint-and-test.sh`): lint and formatting, types, the migrations check, and the unit tests with
  coverage.
- `cli` (`ci/cli.sh`): the CLI's executables build and pass its end-to-end suite.
- `e2e` (`ci/e2e.sh`): the app's Playwright journeys and the CLI's end-to-end suite.
- `build-web` (`ci/build-web.sh`): the web image builds and serves the app, `/healthz` and the public pages.
- `linux` (`ci/linux.sh`): the Rust workspace's formatting, lints and tests, then the AppImage and the `.deb`.
- `windows` (`ci/windows.sh`): the NSIS installer, cross-compiled on Linux with cargo-xwin.
- `android` (`ci/android.sh`): the Kotlin plugin's tests and an unsigned APK.
- `drives` (`ci/drives.sh`): the drive suites against real test accounts, on release branches only; elsewhere it
  passes, skipped.

The checks that need what your machine may lack (WebKitGTK, the Android SDK, Chromium) run in their CI image with
`ci-check <check>` where it is installed, or with Docker as `yggdrasil.yml` describes.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [CHANGELOG.md](CHANGELOG.md).

## License

[Artur Rios Attribution License](LICENSE).
