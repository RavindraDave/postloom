# ADR 0009: Scheduled sends without a system service

- **Status:** Accepted (owner's decisions recorded below; slices 1-5 built)
- **Date:** 2026-12-22
- **Deciders:** Ravindra Dave

## Context
"Scheduled sends" is on the 1.x list (PLAN.md §3). People want to prepare a send in the evening and have it go out at 9:00, and to have a send that hit the daily limit carry on the next day by itself.

Decided by the owner, and not reopened here:
- **No system service.** Nothing is installed that runs without Postloom.
- Postloom may **open when you sign in** (opt-in, offered when something is scheduled) and stay in the tray / menu bar with its window closed.
- **Nothing sends while the computer is off or asleep.** Postloom never wakes the computer.
- A **missed send asks** before going out late.
- A send that reached the daily limit **carries on the next day, only when the person chose that for the send**. Never by default.

What the code gives us today (checked in `apps/desktop/src/main` and `packages/db`, `packages/sending`):
- Sending runs only while the app runs; a single-instance lock guarantees one app per database (`index.ts`).
- A send freezes its template version, its people (`send_recipients`) and its wait and daily limit (`resolved_settings_json`) when it is created (`sends:start`). The sender's name, address, signature and brand are read again each time the send starts (`prepareJob`).
- "Do not email" is applied when the send is created (`lists.check`) and **read again by the sending engine before every email and every retry** (`withoutDoNotEmail` in `packages/sending`). Scheduling adds nothing to that and must not duplicate it. Attachments are checked at creation and again just before each email (`readAttachments`).
- The daily limit is counted per **UTC day** (`daily_usage`, `utcDay`). Reaching it pauses the send (`dailyLimit`) and a person must press Resume. Since [ADR 0011](0011-account-daily-limit.md) the limit is worked out afresh each time a send starts or carries on (`accountDailyLimit`), not frozen with the send. Before this ADR the Check step refused a list longer than today's remaining limit (`overDailyLimit` was "must fix"); slice 4 made it "worth a look".
- Sleep pauses running sends and waking resumes them (`watchSleep`). After a crash, anyone mid-send becomes `uncertain` and the send pauses as `interrupted` ([ADR 0008](0008-sending-engine.md)).
- `sends.status` has a CHECK constraint (`draft`, `ready`, `sending`, `paused`, `stopped`, `finished`). `ready` exists and means "created, not started". `pause_reason` has no constraint.
- A sender or account used by any send can't be deleted (`guardInUse`).
- Closing the last window quits on Windows and Linux; quitting during a send asks first.

## Options considered
1. **A system service or scheduled OS task** (Windows Task Scheduler, `launchd`, `systemd --user`) that starts Postloom at the time. Sends even when the app was closed, but: ruled out by the owner; a Store package can't register tasks freely; and a launch nobody sees is the opposite of "always show state".
2. **Only while the app is open, no sign-in start.** Simplest, but one forgotten restart means every schedule is missed.
3. **App-level scheduler + optional start at sign-in + tray** (chosen).
4. **Wake the computer for a send** (wake timers / `powerSaveBlocker` all night). Rejected: surprising, drains batteries, and "asleep means nothing sends" is the owner's rule.

## Decision

### 1. One scheduler, in the main process
A small scheduler in the main process decides what is due. It never trusts a long timer: it re-reads the database and compares against the clock
- at start-up, after `recoverInterrupted`;
- every 30 seconds;
- on `powerMonitor` `resume` and `unlock-screen`;
- after a schedule is changed, and whenever a send ends (its account is free again).

Looks never overlap: one asked for during another runs straight after it.

The same scheduler handles both cases: a send's **first start** and, where the person chose it, its **carry-on** after the daily limit. Both are "this send has a `scheduled_for` time".

### 2. Data model (migration `0008-scheduled-sends`)
New nullable columns on `sends`; no table rebuild, no new status values:

| Column | Meaning |
|---|---|
| `scheduled_for` | The instant (UTC, ISO) of the next automatic start. Null = nothing automatic. |
| `scheduled_zone` | The time zone (IANA name) the person chose the time in, for display and for carrying on. Kept when the send starts. |
| `missed_at` | Set when a start was found too late; cleared by the person's answer. |

Plus an index on `scheduled_for`. States are read from what already exists:
- **Scheduled:** `status = 'ready'` and `scheduled_for` set.
- **Carrying on tomorrow:** `status = 'paused'`, `pause_reason = 'dailyLimit'`, `scheduled_for` set.
- **Missed:** either of the above with `missed_at` set.
- **Needs a look:** `status = 'paused'` with the new `pause_reason` value `changed` (see §5).

`resolved_settings_json` gains optional fields (JSON, no migration): `carryOn` (the person's choice, for this send, to carry on by itself after the daily limit; absent means no), `fromAddress` (the sender's address when scheduled) and `startLocalTime` (the time of day used for carry-on). Old rows have none of them and behave as before: in particular an existing send paused at the daily limit never starts by itself.

Any other change of a send's state (started, paused, stopped or finished, by a person or by sending) clears `scheduled_for` and `missed_at`, so a stale time can never fire.

History retention and "clear History" already touch only `finished` and `stopped` sends, so a scheduled send is never deleted by them. Cancelling a schedule sets `stopped`.

### 3. Starting exactly once
- A start is **claimed** with one conditional update: `status → 'sending'`, `scheduled_for → NULL`, only where the row is still scheduled, due and not missed. One row changed means "start it"; zero means someone else already did. Together with the single-instance lock, a schedule can fire once at most.
- Who gets an email is still governed by ADR 0008: only `pending` people are sent to, each claimed before the server is contacted. A send that started twice still could not email anyone twice.
- If Postloom dies between the claim and the first email, the next start finds the send `sending`, and `recoverInterrupted` pauses it as `interrupted`. **An interrupted send never restarts by itself**; a notification asks the person. This costs one click after a rare crash and keeps ADR 0008's rule intact.
- **After restoring a backup** (from Settings, or the newest backup after a damaged file), every schedule in it is marked missed and asks. A backup may hold a schedule that has since gone out.
- A database **copied from another computer** is not detected as such. Its saved passwords and sign-ins can't be read there (they are encrypted by that computer's keychain), so a scheduled start pauses as `auth` before anything is sent.
- Only one send per account runs at a time, and the account is taken before anything is awaited, so a start by hand and a scheduled start in the same instant can't both get it.

### 4. Late, asleep, clock and time zones
- **On time or a little late:** if the scheduler first notices a due send within **10 minutes** of its time (the computer woke at 9:04), it starts. Without a network connection (as far as the computer can tell) it does not start; it waits, and is missed like any other send if the connection isn't back within the 10 minutes. This replaces the proposed "wait up to 60 seconds, then start anyway", which would leave a half-started send paused with nobody there.
- **Missed:** noticed more than 10 minutes late (computer off, asleep, Postloom closed). `missed_at` is set, nothing is sent, and Postloom asks: *"This was due yesterday at 9:00. Send it now · Pick a new time · Don't send."* With the window closed, a notification and the tray icon say so.
- **Waiting for the account:** only one send per account runs at a time. A send that is due (on time) while its account is busy starts when the other finishes; that is not "missed", however long the other takes, as long as Postloom kept looking. If the looking itself stopped for more than 10 minutes meanwhile (sleep, a clock jump), it is missed and asks. The wait is kept in memory only: after a restart the usual 10-minute rule applies.
- **What time means:** the person picks a date and a time on their computer's clock. It is converted once, with that day's summer-time rule, to an instant, and the instant is what fires. So a change to summer time between scheduling and sending keeps "9:00 on the clock", and travelling to another time zone keeps the original moment. When the computer's zone differs from `scheduled_zone`, both are shown ("9:00 Kolkata time, 4:30 here").
- A time skipped by the clocks going forward moves to the next real minute; a time that happens twice uses the first. The picker shows the result before saving.
- **Clock changes:** the computer's clock is trusted. Moved forward, a send may become due (and "missed" if far past). Moved back, it waits. Daily counts follow the same clock; the provider's own limit remains the real ceiling.
- Schedules can be made up to **30 days** ahead.

### 5. Frozen when scheduled, checked again when sending
| | When scheduled | At each automatic start |
|---|---|---|
| Template (words, layout, subject) | **Frozen** as a template version, as today | Not re-read. The Scheduled card says "uses the template as it was on <date>". |
| The people and their details | **Frozen** in `send_recipients`, as today | Not re-read from the spreadsheet |
| "Do not email" list | Applied | **Nothing extra.** The sending engine already reads the list again before every email and retry, for every send, so anyone added since is skipped (`doNotEmail`). The scheduler does not repeat that check. |
| Daily limit | Recorded (for the report) | **Read live** through `accountDailyLimit` ([ADR 0011](0011-account-daily-limit.md)), as for every start and resume. The proposed "lower of the recorded and the current limit" was dropped when ADR 0011 made the limit live for all sends. |
| Wait between emails | **Frozen** | - |
| Sender's name, signature, brand | Not frozen | Read at start, as today, so a fixed typo is used |
| Sender still valid | `fromAddress` recorded | If the address changed or the sender moved to another account: **hold** (`changed`) and ask |
| Account can sign in | Not tested (the test email before scheduling covers it) | Failing sign-in pauses as `auth`, as today, and a notification says so |
| Attachments | Checked, as today | **All checked once before the first email.** If any is missing or now private: hold (`changed`) and ask "Send to the others · I've fixed it, check again · Don't send". Each file is still checked again just before its email. |

A hold never sends anything. Every pause of an unattended send, other than a daily limit it will carry on from, raises a notification.

These checks run only when a send starts **by itself**. When a person presses "Carry on" or "Send now" they are looking at it, and that is their decision; the per-email checks (attachments, "Do not email") still apply. If a scheduled send can't be got ready at all, it pauses as `auth` (the saved sign-in can't be used) or `changed`, with a notification.

The start is claimed first (§3) and checked second, so a held send has already left the "scheduled" state and can't fire again.

### 6. Carrying on after the daily limit
- **Only when chosen for that send.** The person chooses it when scheduling (and, in slice 4, at the Check step for a list longer than the day allows). The choice is stored with the send (`carryOn`). Without it a send that reaches the daily limit pauses and waits for the person, exactly as before, with the usual notification.
- With it, when the send pauses at the daily limit, `scheduled_for` is set to **the same time on the clock the next day**: the time of day the send was scheduled for (or first started), in the zone it was chosen in, on the next day by the calendar that is also a **later UTC day**. The daily count starts again with each UTC day, so an earlier moment would only stop at the limit again. "9:00" stays 9:00 across a summer-time change. That is about 24 hours after the first email, which suits providers that count a rolling 24 hours, and avoids starting at midnight UTC (05:30 in India).
- The progress screen says: *"450 sent today. The other 120 go out tomorrow at 9:00. Change the time · Don't carry on."* "Don't carry on" clears the choice and the time; the send stays paused.
- The Check step's `overDailyLimit` becomes "worth checking" with the number of days it will take, instead of "must fix" (slice 4). This delivers PLAN.md §8.4's "send the first N today, the rest tomorrow".
- A missed carry-on asks, like any missed send.

**Which pauses carry on by themselves: `dailyLimit` only.** The database call that sets the time (`carryOnAt`) refuses any other pause reason.

| Pause | Carries on by itself? | Why |
|---|---|---|
| `dailyLimit` (Postloom's own count) | Yes, if chosen for the send | Expected and harmless: Postloom stopped before the provider had to. |
| `providerLimit` (the provider says its own limit is used up) | **No** | It means Postloom's limit for this account is higher than the provider's real one, or the provider counts differently (a rolling day, other email sent from the mailbox). Trying again unattended, day after day, against a provider that is refusing is how accounts get blocked, and the same refusal text is used by some providers for accounts they have flagged. The person should see it once and lower the limit in Senders & accounts; from then on Postloom's own limit stops the send first and that does carry on. |
| `senderRefused`, `accountBlocked`, `sandbox`, `refused`, `smtpOff`, `signInBlocked`, `ownMailboxFull` | **No** | The provider refused; waiting does not fix it. |
| `auth`, `connection` | **No** | A person has to fix the sign-in or the connection. |
| `interrupted` | **No** | Someone may or may not have been emailed; ADR 0008 says a person decides. |
| `changed` (a hold) | **No** | A person has to look. |
| `user` | **No** | The person paused it. |
| `sleep` | Carries on when the computer wakes, as before (not through a schedule). | |

### 7. Staying open: close, quit, tray
- **Background mode is on only while something is scheduled or carrying on.** With nothing scheduled, Postloom behaves exactly as today.
- **Closing the window** in background mode hides it and keeps Postloom in the tray (Windows) or menu bar (macOS). The first time, a message explains: *"Postloom is still running so it can send at 9:00. To stop it, choose Quit from its icon."*
- **Quit** (tray menu, Ctrl+Q, Cmd+Q) with something scheduled asks: *"2 sends are scheduled. They won't go out while Postloom is closed. Keep running · Quit anyway."* Quitting during a send keeps today's question. Shutting down or signing out is never blocked.
- When the last schedule finishes and no window is open, Postloom quits, so updates can install and nothing lingers.
- Tray menu: the next send and its time, "Open Postloom", "Quit". No sending controls in the tray.
- **Linux:** a tray icon is not shown on every desktop (GNOME needs an extension), and Electron can't tell. So on Linux closing the window in background mode **minimises** it instead of hiding it; a tray icon is added as well where the desktop shows one.

### 8. Opening at sign-in
Opt-in, off by default, offered the first time something is scheduled and changeable in Settings → Sending. Started this way, Postloom opens no window; if nothing is scheduled it quits within seconds.

| Build | How | Notes |
|---|---|---|
| Windows installer (NSIS) | `app.setLoginItemSettings({ openAtLogin, args: ['--background'] })` (a per-user Run entry). State is read back with `getLoginItemSettings`, so a switch-off in Task Manager shows in Settings. | Works per user, no admin rights. |
| Microsoft Store (appx) | A `windows.startupTask` in the package manifest with Postloom's own `TaskId` and **`Enabled="false"`**, added through `customExtensionsPath`. The person turns it on in Windows Settings → Apps → Startup, which Postloom opens for them (`ms-settings:startupapps`). | See below. |
| macOS (ad-hoc signed) | `app.setLoginItemSettings({ openAtLogin: true })`; `getLoginItemSettings().status` tells whether macOS accepted it. | If the status is not `enabled`, Postloom shows how to add itself under System Settings → General → Login Items. Re-checked at every start, because the ad-hoc signature changes with each version (D10). |
| Linux (AppImage, deb) | Electron has no API. Postloom writes `~/.config/autostart/postloom.desktop` (XDG autostart) with `Exec=<path> --background`, and removes it when switched off. | The AppImage path comes from `$APPIMAGE`; it is rewritten at start-up if the file moved. |

Store details, from Microsoft's documentation:
- A Store package's registry writes are private to it, so the Run-entry route is not seen by Windows.
- Turning a startup task on from code needs the WinRT `StartupTask` API. Electron has none, and a native module is against [ADR 0005](0005-node-sqlite.md). Hence the Settings page, which lists the task once the app has run once. Postloom can't read the switch's state in this build and says "check in Windows Settings".
- electron-builder's own `addAutoLaunchExtension` must **not** be used: it writes `TaskId="SlackStartup"` with `Enabled="true"`, which would start Postloom at sign-in for everyone without asking.
- Passing `--background` to a startup task needs `uap10:Parameters`, which needs a custom manifest. If that can't be made to work, the Store build opens its window at sign-in. Harmless, and to be settled in slice 5.
  **Settled in slice 5:** not used. It needs the `uap10` namespace, a higher minimum Windows version (2004) and a manifest of our own, and none of it could be tried on a real package. The Store build opens its window at sign-in; the install guide says so.

### 9. Updates while something is scheduled
- **Store:** Windows closes a running app to update it (windows get an end-session message, then about 30 seconds). Postloom treats `query-session-end` like Stop: finish the current email, then exit. Schedules stay in the database and start at the next launch, or ask if late. Postloom is not restarted by Windows after the update (that also needs a native call).
- **macOS, Linux, Windows installer:** the person installs by hand, which means quitting; the quit question mentions the schedules. The new-version note adds "2 sends are scheduled" when true.
- **macOS Keychain:** after each update macOS asks once for "Postloom Safe Storage" access (D10). A scheduled send would meet that prompt at 9:00 with nobody there. So on the first start of a new version with something scheduled, Postloom reads one saved password while the person is present; if that fails, the schedules are held and it says why.
- Migrations are forward-only and keep scheduled rows.

### 10. The screen
- Send step 4 gets a second button: **Send now** · **Send later**. "Send later" opens a date and time picker and one sentence: *"Your computer must be on and awake, and Postloom running, at that time."* The first time, it offers "Open Postloom when I sign in to this computer".
- A test email is required before scheduling, as before sending. The 10-second "change your mind" countdown does not apply to a scheduled start.
- Home shows a **Scheduled** card per send: when, to how many, from whom, with "Send now", "Change the time", "Cancel". History lists them as "Scheduled", "Carrying on tomorrow", "Missed".
- Glossary: **Scheduled send** ("a send set to start later"); avoid "job", "queue", "cron", "background task".

## Consequences
- Scheduling is honest about its limit: it works when the computer is on, awake and Postloom is running. The sign-in option and the "missed" question cover the rest.
- "Do not email" is now applied at every start, a safety gain for ordinary paused sends too.
- Lists longer than the daily limit become usable: they spread over days without anyone pressing Resume.
- A second lifecycle (hidden window, tray) must be tested on three systems; Linux gets the plainer behaviour.
- The Store build's sign-in option is one extra click in Windows Settings until a WinRT helper is accepted.
- No new dependency and no new process.
- Revisit if: the owner accepts a small native helper (Store toggle and restart-after-update), macOS gets a Developer ID (stable login item and Keychain), or people ask for repeating schedules (out of scope here).

### Not verified
Slice 5 was built where only Linux could be run. What is proven, and how:

- **Proven on Linux by end-to-end tests** (`e2e/background.spec.ts`, `e2e/sign-in-start.spec.ts`): closing keeps Postloom running only while something is scheduled; quit asks and ends the process; a second launch shows the running one; `--background` quits at once with nothing scheduled and waits without a window otherwise; the Settings switch writes, reads back and removes the autostart file.
- **Proven for every system with Electron faked** (unit tests): the close, quit, tray, session-end and sign-in rules per platform; the autostart `Exec` escaping; the Windows quoting; the saved-password check.
- **Proven from electron-builder's own code:** the Store manifest has one startup task, `PostloomStartup`, `Enabled="false"`, and no `SlackStartup`. The built `.appx` is checked again on Windows in CI (`scripts/check-appx-manifest.mjs`).

Still not proven, because it needs a real Mac, a real Windows session or a Store package. The same end-to-end tests run on macOS and Windows in CI and settle the first group; the rest are known limits in `docs/install.md`:

- *Shown by CI on Windows:* hide-on-close, the tray item, quit and `--background`; the Run entry is written with the program in one pair of quotes (Electron writes the path as given, so Postloom quotes it; if Electron ever quotes it too, that test fails) and read back as enabled.
- *CI will show on macOS (tests written, never run there yet):* the same window, menu-bar, quit and `--background` rules, and what `getLoginItemSettings().status` an ad-hoc signed app gets (the test prints it and checks the screen shows the same).
- *Needs a person at a real machine:* that Postloom really starts at the next sign-in on each system; macOS: whether an ad-hoc signed app's login item survives an update (Postloom re-adds it once per version if it was chosen), whether `wasOpenedAtLogin` is reported on macOS 13+ (if not, Postloom opens its window at sign-in there), and whether the first `activate` event opens a window at a sign-in start; the Keychain question appearing at the saved-password check.
- *Needs a Store package:* that Apps → Startup lists the task before it was ever enabled; that `query-session-end` / `session-end` reach a hidden window when the Store updates the app (they are window messages, which is why the Windows sign-in start keeps an unseen window).
- *Windows session end* (shutdown, sign-out): the handlers are unit-tested, not triggered for real.
- *Linux, tray removal:* taking the tray item away while running ended Electron with a segmentation fault about once in seven runs of one end-to-end test (Xvfb, no session bus). Not traced into Electron. Postloom therefore never removes the item on Linux: it stays, saying nothing is scheduled, until the process ends; 240 runs since without a crash. Whether a real desktop with a session bus is affected is not known.
- *Linux:* tray icons per desktop (the window is minimised regardless); `$APPIMAGE` from a real AppImage run (the logic is unit-tested).
- Microsoft's pages disagree on whether a packaged app's HKCU writes are private. The decision does not depend on it.

## Implementation slices
Each is one PR and can ship alone. Slices 1-2 change nothing a person can see.

1. **Time and due rules (`packages/core`). Done.** Pure functions: local date-time + zone → instant (gap and repeat rules), `classifyDue(now, scheduledFor, grace)`, next-day carry-on time, how far ahead. (The daily-limit "lower of two" was built and then removed: see §5.) *Accepted when:* property tests cover summer-time changes in both directions for at least three zones, and no function reads the real clock.
2. **Data and claim (`packages/db`). Done.** Migration, repository calls (`schedule`, `reschedule`, `cancel`, `claimDue`, `markMissed`, `markAllMissed`, `dueSends`, `scheduled`, `carryOnAt`, `setCarryOn`), restore marks schedules missed. *Accepted when:* the migration test upgrades a fixture of the previous schema; two concurrent `claimDue` calls on one send yield exactly one winner; retention never deletes a scheduled send.
3. **Scheduler and start checks (main). Done**, without screens: the send service offers `schedules.create`, `changeTime`, `cancel`, `sendNow`, `setCarryOn`, `heldBecause` and `afterRestore` for slice 4 to put behind IPC. The scheduler with an injected clock and timer; the start checks of §5 on every start a send makes by itself; carry-on after the daily limit when chosen; notifications. *Accepted when:* with a fake clock, tests show: on-time start, start at +9 minutes, missed at +11, account-busy wait, resume from sleep, held on a changed sender, held on a missing attachment, "Do not email" additions skipped, carry-on next day, nothing started after a simulated crash between claim and first email; the ADR 0008 randomised never-twice test still passes with schedules mixed in.
4. **Screens. Done.** As built: the Check step can't know whether the send is for now or later, so `overDailyLimit` is "worth a look" there with today's count and the days it takes, and step 4 says exactly what happens for the choice made (Send now is judged by what is left today, Send later by a whole day's limit) and offers "Carry on by itself the next day", off by default. A send is stored already scheduled in the same committed change that creates it (`sends.create` with `schedule`), so no failure or crash leaves a send that was meant to be scheduled and isn't. What a picked time comes to is asked of the main process (`sends:previewTime`), because the clock lives there. The E2E clock is `POSTLOOM_TEST_CLOCK_FILE` (`test-clock.ts`), ignored in packaged builds. The offer to open Postloom at sign-in is slice 5's. Original scope: "Send later", the Scheduled card, the missed and held questions, History labels, `overDailyLimit` as "worth checking", glossary and help article. *Accepted when:* E2E (clock set by a test-only variable ignored in installed builds, like the existing `POSTLOOM_TEST_*` hooks) schedules a send, advances the clock and sees it arrive at the test mail server; kills the app, restarts past the time and gets the missed question; axe is clean in light and dark.
5. **Staying open and sign-in start. Done** (`main/background.ts`, `main/sign-in-start.ts`, `main/saved-password-check.ts`, `main/tray-icon.ts`). Tray / menu bar, close-versus-quit, quit question, `--background`, the four sign-in mechanisms, the Store manifest extension, session-end handling, the saved-password check. The "2 sends are scheduled" line on the new-version note (§9) is not built. *Accepted when:* E2E on three systems shows close keeps the process alive only while something is scheduled, and quit ends it; a packaging test asserts the appx manifest has Postloom's task with `Enabled="false"` and no `SlackStartup`; each "not verified" item above is ticked or recorded as a known limit in `docs/install.md`. *State:* the E2E passes on Linux and is written for all three; see "Not verified".
6. **Docs.** User guide, install guide (sign-in start per system), threat model row (a schedule firing unattended), release notes.

## Owner's decisions (22 December 2026)
1. **10 minutes** is the "a little late" window, and **30 days** the furthest schedule.
2. Carry-on is at **the same time the next day**.
3. Carry-on happens **only when the person chose it for that send**, never by default. The choice is stored with the send.
4. Store build: **people switch on sign-in start themselves** in Windows Settings. No native helper.
5. Linux: **minimise instead of hide**.
6. **No system service**, as before.
7. MCP for AI agents ([ADR 0010](0010-mcp-for-ai-agents.md)) is on hold and stays Proposed.
