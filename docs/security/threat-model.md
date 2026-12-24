# Threat model

Living document; reviewed at the end of every phase. Controls are specified in [PLAN.md §10](../PLAN.md#10-security).

## System overview
Electron app with a sandboxed renderer (React UI, email designer, sandboxed preview iframe), a preload bridge exposing a minimal typed API, a main process (IPC validation, database, secrets, files, template compilation), and utility processes (the sending engine; one per Word or spreadsheet file being read). Data at rest: SQLite in the user's app data folder; secrets encrypted via the OS keychain. Network: outbound SMTP to the user's email provider, and once a day HTTPS to GitHub's release list to see whether a newer version is out (not in Store installs; can be turned off). The app only links to the download page; it never downloads or runs updates.

## Trust boundaries
1. Renderer ↔ main (IPC) - renderer content is treated as untrusted.
2. App ↔ files supplied by the user (spreadsheets, HTML, images, attachments) - untrusted input.
3. App ↔ email provider (SMTP/HTTPS) - TLS required.
4. Person ↔ downloaded installer - Windows builds are signed by the Microsoft Store; the GitHub builds are not signed (decision D10), so each has a published SHA-256 checksum.
5. Build pipeline ↔ npm registry / GitHub Actions - supply chain.

## Assets
Email account secrets · recipient personal data · the user's machine · the user's sending reputation and account standing · the update channel · signing keys.

## STRIDE summary

| Threat | Example | Controls |
|---|---|---|
| **Spoofing** | Malicious download or update pretending to be Postloom | Microsoft Store signing on Windows; GitHub Releases over HTTPS with a SHA-256 checksum per file and an SBOM; no automatic updates outside the Store (D10), so the app never downloads or runs code itself |
| | A frame other than the app calling IPC | Validate `event.senderFrame` origin on every handler |
| **Tampering** | Modifying the installed app to exfiltrate secrets | ASAR integrity + OnlyLoadAppFromAsar + RunAsNode-off fuses; Store signing (Windows); ad-hoc signature on macOS, which seals the bundle but doesn't identify the publisher |
| | Header injection from spreadsheet values | Reject CR/LF in header values; strict address parsing |
| **Repudiation** | "Was this email sent?" | Per-recipient log with status, timestamps, provider message-id; frozen resolved settings and template version per send |
| | The same email sent twice after a crash or dropped connection | Claim-before-send (committed); only "nothing was sent" failures retried; a connection lost once any of the email had gone out is marked uncertain and never resent without asking ([ADR 0008](../adr/0008-sending-engine.md)) |
| | A scheduled send goes out unattended after things changed, or goes out twice | Starts only while the app is open; one conditional database update claims a due send, so two looks can't both start it; more than 10 minutes late, or found in a restored backup, it asks instead of sending; sender and attachments checked again at the start and the send held if they changed; "Do not email" additions left out; carrying on the next day only when chosen for that send and only after the user's own daily limit ([ADR 0009](../adr/0009-scheduled-sends.md)) |
| | The screen (or a test hook) moves the clock to make a send go out | The time is read in the main process only; scheduling IPC takes a validated date, time and zone name, never a clock; the test clock variable is ignored in packaged builds (tested) |
| **Information disclosure** | Script in imported HTML reads files | Sandboxed renderer, no Node, strict CSP, sanitization, sandboxed preview iframe without scripts |
| | A "picture" that is really a script or document, or a photo leaking its GPS location | Pictures only via the OS file picker; PNG/JPEG recognised by magic bytes; re-encoded (metadata dropped); served only from the app's own store with `nosniff` ([ADR 0006](../adr/0006-images-inside-emails.md)) |
| | Spreadsheet attaches `~/.ssh/id_rsa` and sends it out | Files checked where they really are (shortcuts followed); private files (keys, `.ssh`, `.env`, keychains, browser password stores) blocked and never sent; files from unapproved folders flagged, with every folder named; checked again just before sending, when the path must still lead to the same file; 18 MB per email |
| | A spreadsheet or HTML email names a file on someone else's server (`\\server\share\file`), and Windows hands that server the user's sign-in just by looking for it | Such paths, however they are written or encoded, are recognised from their text and refused before the disk is touched; files on the same share as the list, or in an approved folder there, still work (tested) |
| | A saved report runs a formula when opened in a spreadsheet | Every CSV cell starting with `= + - @`, tab or CR is prefixed with `'` |
| | Passwords in logs or crash reports | No log files; errors go only to the console; diagnostics export has counts and settings only (tested); crash reports not built yet (D7: opt-in, scrubbed, if added) |
| | A saved password or sign-in goes to the wrong server after an account is edited | A new server needs the password typed again; the new password is encrypted first and saved in one step with the server it is for, so a refused keychain changes nothing (tested) |
| | Lost laptop exposes recipient data | Retention limits; clear-history, which also covers backups and older kept databases and overwrites the deleted rows; database and backup files readable by their user only; OS disk encryption guidance; optional DB encryption (1.x) |
| | Starting at sign-in used to start something else, or switched on without the person | Off by default; registered only when the person switches it on, shown from the system's own state, and removed when switched off. Windows: a per-user Run entry through Electron with the program path in quotes (no unquoted-path search) and a fixed `--background` argument. Linux: an XDG autostart file whose `Exec` is built from the running program's path with every argument quoted and escaped per the Desktop Entry spec (`"`, `` ` ``, `$`, `\`, `%`), refused if the path has a control character; `$APPIMAGE` is used only when it is an absolute path to an existing file. Store: a manifest startup task with Postloom's own id and `Enabled="false"`; electron-builder's template task is switched off and the built package is checked in CI. All of it is per user and writable only by that user: no new privilege boundary |
| | A window-less Postloom sending with nobody watching | No service and no second process: it is the app itself with its window hidden, only while something is scheduled, with a tray item saying what is next; the first close explains it; quitting asks first; it quits by itself when nothing is left. The unattended-start checks are in [ADR 0009](../adr/0009-scheduled-sends.md) §5 |
| | A second copy started at sign-in while one is running, sending twice | Single-instance lock as before, checked before any data is opened (tested); a second launch only shows the first one's window, and a `--background` launch does nothing |
| **Denial of service** | Account locked by sending too fast | Delay between emails (refused ones too), daily limit across all sends and test emails per account, one running send per account, circuit breaker |
| | Huge spreadsheet freezes app | 25 MB / 20,000-row / 500-column limits, and limits on what Word, Excel and picture files unpack to, checked before they are built; Word files and spreadsheets are read in a process of their own, ended after a minute, so the app and a running send go on whatever a file does (10,000 rows: 0.4 s, screen never blocked over 90 ms, checked in CI) |
| **Elevation of privilege** | XSS in renderer → OS access | contextIsolation, sandbox, nodeIntegration off, narrow preload API, zod-validated IPC, file access via opaque tokens |
| | Compromised npm dependency | Release files attached by a job that runs no package code; lockfile, frozen installs, install scripts blocked by default, audits, CodeQL, dependency review, minimal deps |

## Open items
- ~~Validate CSP against the chosen editor (Phase 0).~~ Done; no `unsafe-eval`, and remote images are blocked in the app and preview.
- ~~Decide attachment folder-allowlist UX (Phase 4).~~ The list's own folder is trusted; other folders are flagged once, with "trust these folders".
- ~~Internal review before beta~~ (Phase 6): [review-1.0.md](review-1.0.md).
- External security review before the public 1.0 release (owner).
