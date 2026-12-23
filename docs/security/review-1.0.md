# Security review before beta (Phase 6)

An internal review of Postloom against its [threat model](threat-model.md) and
[PLAN.md §10](../PLAN.md#10-security), done before the first beta. It checks
that each control the threat model relies on exists in the code and has a test.
An external review before the public 1.0 release is still planned.

**Result:** every control checked is in place and tested. There are no open
high or critical findings. The accepted risks are listed at the end, and they
come from decision D10 (unsigned downloads outside the Microsoft Store).

## Controls checked

| Area | What was checked | Where | Tested by |
|---|---|---|---|
| Renderer isolation | `contextIsolation`, `sandbox`, no Node, no `<webview>`, every permission request denied | `main/security.ts` | `e2e/security.spec.ts` |
| Navigation | Leaving the app is blocked; new windows are denied, and only `https:`, `http:` and `mailto:` links go to the computer | `hardenWebContents` | `security.test.ts`, `security.spec.ts` |
| Content Security Policy | No `unsafe-eval`, no inline scripts, `object-src 'none'`, no forms, images only from the app (so a template's remote images can't track the preview) | `main/csp.ts` | `security.spec.ts` |
| IPC | Every channel checks that the sender is the app's own top frame, validates input and output with zod, and returns errors without internals | `main/ipc-router.ts`, `packages/contracts` | `ipc-router.test.ts`, `security.spec.ts` (the full API list and invalid input) |
| App files | The `app://` protocol serves only the bundle; `..` and other hosts are refused | `main/app-protocol.ts` | `security.spec.ts` |
| Email preview | Sandboxed iframe with no scripts and no same-origin access; a hostile template can't reach the app or change the window title | `EmailPreview.tsx` | `security.spec.ts` |
| Passwords | Kept only in the OS keychain (`safeStorage`) and sent to the main process once; never returned to the screen, never in backups, never in diagnostics | `main/secrets.ts`, `db/backups.ts`, `main/diagnostics.ts` | `migration-backup.test.ts`, `diagnostics.test.ts` |
| Email connection | TLS always required (`requireTLS`), including after STARTTLS; certificates verified; TLS 1.2 or newer | `email/smtp.ts` | `smtp.test.ts`, E2E against a STARTTLS test server |
| Header injection | Line breaks refused in the subject, names and addresses, on both one-off and bulk sends | `assertNoHeaderInjection` (`smtp.ts`, `mailer.ts`) | `smtp.test.ts` |
| Personal details in emails | Every value HTML-escaped; a row can read only its own details | `sending/personalise.ts` | `personalise.test.ts` |
| Attachments | Real path followed; private files (keys, `.ssh`, `.env`, keychains, browser stores) blocked; other folders flagged; checked again at send; 18 MB limit | `core/domain/attachments.ts`, `sending/attachments.ts` | unit tests, `attachments.spec.ts` |
| Pictures | Only through the file picker; PNG/JPEG recognised by content; re-encoded without metadata; served with `nosniff` | `main/assets.ts`, `main/images.ts` | unit tests |
| Imported HTML | Sanitised (scripts, event handlers, `javascript:` links, forms, frames removed) | `editor/import-html.ts` | unit tests |
| Imported Word / HTML pictures | Word read with mammoth (no macros run); pictures re-encoded like any picture; HTML may only read `.png`/`.jpg` files inside its own folder (real path checked); size caps | `main/document-import.ts` | unit tests |
| Reports | CSV cells that start a formula are made safe | `main/report.ts` | `report.test.ts` |
| Sending twice | Claim before sending; only "nothing was sent" failures retried; a lost connection marks the email uncertain, never resent without asking | `sending/engine.ts` (ADR 0008) | `engine.test.ts`, `sending.spec.ts` (killed mid-email) |
| Test-only switches | Every `POSTLOOM_TEST_*` setting and the dev server address are ignored in installed builds | `main/index.ts` | code review (each read is behind `app.isPackaged`) |
| Packaged app | Fuses: no `RunAsNode`, no `NODE_OPTIONS`, no inspector flags, ASAR integrity, load only from ASAR, cookie encryption | `electron-builder.yml` | packaging in CI |
| Dependencies | `pnpm audit` found nothing (production and development) on the reviewed commit; licences allow-listed; Dependabot, CodeQL and dependency review on PRs | `.github/workflows/security.yml` | CI |
| Releases | Checksums for every download; SBOM (SPDX) attached to each release; the tag must match the app version; write access only in the release jobs | `.github/workflows/release.yml` | first tagged release |

## Findings

No high or critical findings. The review changed these things:

- **Threat model updated for decision D10.** It used to assume code signing
  everywhere and automatic updates (electron-updater). Now: the Windows build is
  signed by the Microsoft Store; the macOS and GitHub builds are unsigned, with
  checksums and an SBOM; and outside the Store the app never downloads or runs
  updates itself.
- **SBOM added to releases.** Each release now has an SPDX list of every
  package, from GitHub's dependency graph.
- **Log and crash-report rows corrected.** There are no log files; errors go
  only to the console. Crash reporting isn't built (D7 is open). If it is added,
  it must be opt-in and scrub personal data, with a test.
- **Large-spreadsheet row corrected.** Spreadsheets are read in the main
  process, within the 25 MB and 20,000-row limits, not streamed. The screen
  stays responsive, and this is measured in CI.

## Second review, December 2026

Everything added since the first review, and the riskiest older parts, were
read again in three areas: accounts and sending, files and content, and the app
itself with its releases. No high or critical findings. Five problems were
found and fixed, each with a test:

| Severity | Problem | Fix |
|---|---|---|
| Medium (Windows) | A spreadsheet could name a file to attach on someone else's server. Looking for it made Windows offer that server the user's sign-in, at the check step, before anything was sent | Refused from the text of the path (`main/network-paths.ts`, `main/attachment-files.ts`) |
| Medium (Windows) | The same through a picture in an imported HTML email, when its address was written in an encoded form | Decoded first, then checked (`main/document-import.ts`) |
| Low | The "folder you haven't used before" warning named one folder while its button trusted several | Every folder is listed, and shown beside the file in the preview |
| Low | The diagnostics file held the sender's address after a scheduled send | Settings are exported by name (`main/diagnostics.ts`) |
| Low | If the keychain refused a new password, the old one stayed saved for the new server | Encrypted first, then saved in one step (`main/accounts.ts`) |

The Windows fixes were tested with Windows path rules, not against a real
file server.

### Second pass, with a different method

The app's core (everything except its screens) was then read again with
Cloudflare's open-source security audit method: one reviewer per group of files,
a separate check that tried to disprove each finding, and a pass for problems
that span several files. Again no high or critical findings. What was fixed,
each with a test unless noted:

| Severity | Problem | Fix |
|---|---|---|
| Medium | A connection lost after the server had a whole email, but before it answered, was read as "never connected", so the email could be sent twice | An email whose content had started to go out is always "uncertain" (`email/mailer.ts`) |
| Medium | Some password and sign-in files weren't on the private-file list, and Windows' other ways to write a file name got past it | Longer list; names checked as Windows would open them (`core/domain/attachments.ts`) |
| Medium | A file replaced by a shortcut after the check was followed when sending | The path must still lead to the file that was checked (`sending/attachments.ts`) |
| Low | A second copy of Postloom ran its start-up steps on the first one's database before closing | It stops before touching any data (`main/index.ts`) |
| Low | Cleared History stayed in backups, in databases kept after a restore, and in the database's free space | Removed from all of them (`db/backups.ts`, `db/open.ts`) |
| Low | A backup interrupted part-way could still hold the encrypted passwords | It gets a backup's name only once they are removed |
| Low | Editing an account while it was being signed in to could pair it with the wrong server | Saved only if the account hasn't changed meanwhile |
| Low | A send stopped as the computer went to sleep started again on waking | Forgotten when stopped |
| Low | No wait between emails while every one was refused | The wait applies after every try |
| Low | Test emails ignored the daily limit | They count, and stop at it |
| Low | Words in a person's address could be read as the provider's own limit and pause the send | Addresses are left out before a reply is read |
| Low | Small harmful files (Word, Excel, CSV, pictures, HTML, pasted text) could freeze the app or use up its memory | Unpacked size, rows, columns, pixels and tries are limited before the work starts |
| Low | A shortcut next to an imported HTML email was followed before it was checked | Never followed |
| Low | The new-version link could leave the project's pages through `..` | Worked out as a browser would, then checked |
| Low | A version tag could build code that was never reviewed, and package code ran with permission to change the release | The tag must be on `main`; a separate job, which runs no project code, attaches the files. Checked by reading; first used at the next release |

### Third pass, deeper

With those fixed, the same method went on to the screens, the fixes themselves,
every way into the app, what happens over the whole life of sends, passwords
and backups, and the libraries that read Word and CSV files. No high or critical
findings. Fixed, each with a test unless noted:

| Severity | Problem | Fix |
|---|---|---|
| Medium | A trusted attachment folder that was later replaced by a shortcut passed its trust on to wherever that led | Only the real folder that was approved is trusted (`main/attachment-files.ts`) |
| Low | After restoring a backup, people a send had emailed since then counted as not emailed yet | They are marked "may or may not have been sent", so sending again is the person's choice; today's count and newer "Do not email" entries are kept too (`db/backups.ts`) |
| Low | The database kept aside by a restore still held the encrypted passwords | Removed from it |
| Low | History cleared after a send finished stayed in backups made while it was going out | Cleared by which sends they are, not by how the backup had them; the person is told about any backup that couldn't be changed |
| Low | On Windows, a shortcut in a folder could lead to another computer and hand it the user's sign-in | Shortcuts are read, never followed, until it's known where they lead. Tested with Windows path rules, not against a real file server |
| Low | A file swapped between Check and Send, or for a moment while being read, could be sent from a folder nobody was shown | Sending needs the folders the person saw; the open file must be the one at that place |
| Low | "Trust these folders" could trust a folder no longer on the screen | Only folders that are named by the screen and were shown |
| Low | A send paused or stopped around the computer's sleep could start again on waking | Only a send still paused for sleep carries on |
| Low | A send started by hand could carry on the next day from an address its sender had been changed to since | Held and asked about, like a scheduled send |
| Low | Editing an account just as a send read its password could pair the new password with the old server | Checked again after reading |
| Low | A trusted attachment folder couldn't be seen or taken back | Listed in Settings → Your data, with "Stop trusting" |
| Not security | An email refused for some of a row's addresses, but taken for others, was reported as sent to all | Those addresses are listed as not emailed, and named in the saved report |
| Low | Several test emails asked for at once could all pass the daily limit | One at a time per account |
| Low | The limits on Word and Excel files could be avoided by renaming a part or hiding it behind a comment, and a Word file could bring its own conversion rules | Limits go by content, not name; such rules are ignored |
| Low | A harmful file could still find some way to keep the app busy | Word files and spreadsheets are read in a process of their own, ended after a minute (`main/file-reader.ts`) |
| Not certain | Other people with an account on the computer reading the database relied on the folder above it alone | The database and backups are the user's only |

One reported way to freeze the app, a slow text pattern in the Word library, is
real in Node.js but not in the version of the engine Postloom ships.

The small weaknesses that were left were also read together, and no way to join
them into an attack was found.

**Not covered:** the public vulnerability database OSV couldn't be reached, so
known problems in packages were checked with npm's database only (none found).
Twelve of the eighteen suggested "whole life" reviews were not run.

## Accepted risks

| Risk | Why accepted | What lowers it |
|---|---|---|
| macOS and GitHub Windows builds aren't signed by a known publisher, so a look-alike download can't be told apart by its signature | D10: no paid certificates for 1.0 | Downloads only from the project's GitHub Releases, with published checksums; the Microsoft Store version for Windows; revisit Apple signing if Mac users grow |
| No automatic updates on macOS, so people may stay on an old version | Updating an unsigned app automatically would mean running unsigned code | A new-version notice (Phase 6) that links to the download page |
| On macOS, another program the person already runs could load itself into Postloom | The hardened runtime needs testing on real Macs with a build that isn't signed by a known publisher | The fuses above; to be tried on a real Mac |
| On Linux without a keyring, saved passwords are only lightly protected | The person is told when connecting an account | A keyring; a "don't remember password" choice is planned |
| Deleting History can't reach copies of the data made outside Postloom (Time Machine, a synced folder), or remains of old files on the disk itself | Outside the app's control | Disk encryption |
| A passwordless, unlocked computer exposes the recipient lists and history in the database | The database isn't encrypted in 1.0 | History retention and "Clear history"; disk encryption guidance in the user guide; optional database encryption is planned for 1.x |

## Still to do

- ~~The new-version notice must only open the Releases page in the browser, and
  must not download or run anything.~~ Done (Phase 6): it reads GitHub's
  release list over HTTPS, accepts only release pages under
  `github.com/RavindraDave/postloom/releases/`, and opens that page in the
  browser when asked. It can be turned off in Settings and is skipped in Store
  installs. Tested in `updates.test.ts` and `e2e/updates.spec.ts`.
- Build provenance (signed attestations of where each download was built),
  once the attestation action is pinned and reviewed.
- External security review before the public 1.0 release (owner).
