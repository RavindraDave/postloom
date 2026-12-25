# ADR 0010: Letting AI apps help prepare a send (MCP), never send one

- **Status:** Accepted; being built. Slice 1 is done (the approval check and its screen; scheduling a prepared send from there is left for later). Slice 2 is done (settings, keys, listener; the page isn't linked from Settings until slice 6)
- **Date:** 2026-12-22
- **Deciders:** Ravindra Dave

## Context
People increasingly work with an AI assistant on their computer. The Model Context Protocol (MCP) is the common way for such an assistant ("AI app" below) to use another program's features. The owner wants Postloom to offer this, within fixed limits.

Decided by the owner, and not reopened here:
- An AI app **may**: list templates and senders, create and edit **draft** templates, check a spreadsheet, preview, and **prepare** a send.
- An AI app **may not**: see secrets, change accounts or limits, remove people from "Do not email", or **send**.
- **A person approves each send inside Postloom.**
- **Off by default, local only.**

Constraints from the code and packaging:
- The packaged app can't be run as plain Node: the `runAsNode` fuse is off and `NODE_OPTIONS` is ignored (`electron-builder.yml`). Code loads only from the asar, with integrity checking.
- One Postloom per database: a second start hands over to the first and quits (`requestSingleInstanceLock` in `index.ts`). Only the main process holds the database, the secrets and the files.
- File rule (PLAN.md §10.2): the screen never names a path. The main process reads only files the person picked in the computer's own file picker, and hands out opaque tokens (`recipients.ts`).
- A send freezes its template version and its people when created; the sender's details are read when it starts (`sends.ts`). `sends.status` already allows `draft`, unused today.
- Pictures never load from the web ([ADR 0006](0006-images-inside-emails.md)), so an email can't carry a tracking picture.
- Postloom already listens briefly on `127.0.0.1` during Google/Microsoft sign-in (`oauth.ts`), in every build.
- privacy.md promises "everything stays on your computer". An AI app usually sends what it reads to its maker's servers. That promise needs honest new wording.

From the MCP specification (version 2025-11-25, read from the official repository): two standard transports, **stdio** and **Streamable HTTP**. For HTTP the server MUST validate the `Origin` header against DNS rebinding, SHOULD bind to 127.0.0.1 when local, and SHOULD authenticate every connection. The spec's OAuth scheme is optional.

## Options considered
**Transport and process**
1. **stdio, started by the AI app.** The most widely supported. But the AI app would start Postloom's own executable, which is a second full Electron start that the single-instance lock turns away; it can't run as light Node because of the fuses; the Store executable has no stable path without an execution alias; and whether a windowed Windows program gets usable stdin/stdout is unproven. A separate helper program would need its own runtime or native build and its own signing.
2. **Streamable HTTP on 127.0.0.1, served by the running app** (chosen). No second process, nothing outside the asar, identical in every package. Costs: a local port, which browsers and other users of the computer can reach, so it needs the checks in §2.
3. **A local socket / named pipe plus a relay.** Not reachable from browsers, but no AI app speaks it directly, so it needs the same relay as option 1.
4. **A hosted connector.** Rejected: not local.

**Who approves**
- *The AI app's own "allow this tool" prompt.* Rejected as the safeguard: it sits outside Postloom, and can be set to "always allow".
- *A switch "let this app send".* Rejected by the owner's rule.
- *Approval in Postloom, tied to the exact send* (chosen).

**Protocol code**
- *The official TypeScript SDK as a runtime dependency* versus *a small handler of our own*. Postloom needs only tools, with plain JSON answers. Chosen: our own handler on `node:http` with the zod schemas already used for IPC, and the official SDK's client as a test-only dependency to prove conformance. This keeps to PLAN.md §10.5 (minimal dependencies). Revisit if we ever need streaming or more of the protocol.

## Decision

### 1. Where it runs and how an AI app connects
- The MCP server is part of the **main process of the running app**. It listens only while Postloom runs, the switch is on, and at least one connected AI app has a key. If Postloom is closed the AI app gets "connection refused"; an AI app can never start Postloom.
- Address: `http://127.0.0.1:<port>/mcp`. The port is picked at random (49152-65535) when the feature is first switched on and then kept, so an AI app's settings stay valid. If the port is taken at start, the feature stays off and Settings says so.
- Tools only: no resources, prompts, sampling or server-to-client requests. Answers are plain JSON (no event stream); `GET` is answered 405. Protocol versions 2025-06-18 and 2025-11-25 are accepted. No sessions are kept.
- **Settings → AI apps** (under Advanced): a master switch, off by default, with the privacy explanation (§10) shown before it turns on. **Connect an AI app** asks for a name and shows the address and a key **once**, with copy buttons and ready-made settings for common AI apps.
- AI apps that speak only stdio are not supported in the first version (slice 7 is the optional relay).

### 2. Who may connect
Each AI app has its own **key** (32 random bytes). Postloom stores only its SHA-256 and compares in constant time. The key travels as `Authorization: Bearer …` on every request.

Every request must pass, in this order, or is refused without touching any data:
1. The listener is bound to `127.0.0.1` only.
2. `Host` is exactly `127.0.0.1:<port>` or `localhost:<port>` (stops DNS rebinding).
3. **No `Origin` header at all.** A browser always sends one for these requests; an AI app does not. Any `Origin` → 403. No CORS headers are ever sent; `OPTIONS` → 403.
4. `POST` with JSON, at most 1 MB.
5. A key that matches an AI app that hasn't been removed → otherwise 401. After ten wrong keys in a minute, further wrong keys get 429. A right key still gets in: a 32-byte key can't be guessed, and otherwise one AI app with an old key, or another user of the computer, could shut out every other app. Refusals are logged, at most once a minute for each reason.
6. That AI app's limits (§7).

Per AI app, the person can: see its activity, give it a **new key**, switch **"Let this app see people's details"** (off by default), choose its files (§4), and **remove** it. Removal takes effect on the next request; its waiting sends are withdrawn; its drafts stay.

The key protects against other users of the computer, web pages and sandboxed programs. It is **not** a wall against a program running as the same person: such a program can already read Postloom's data folder (privacy.md, Security). What matters is that MCP adds nothing to that: no secrets come out, and nothing is sent.

### 3. What an AI app can do
| Tool | Takes | Gives back |
|---|---|---|
| `list_templates` | - | For each: id, name, subject, the details it uses, last changed, whether it is this app's draft |
| `get_draft` | template id | Name, subject and blocks of a draft **this app made** |
| `create_draft` | name, subject, blocks | Template id, and checklist findings (e.g. a detail that no list has) |
| `update_draft` | template id, any of name / subject / blocks | As above. Only this app's drafts |
| `list_senders` | - | For each: id, name, From name and address, account name, emails left today |
| `list_files` | - | Files the person chose for this app: file id and file name (no folder) |
| `check_spreadsheet` | file id, sheet?, template id?, column choices? | Sheets, column names, number of rows, how many would be sent to and left out (by reason), problems by kind with row numbers. **No cell contents** |
| `preview_email` | template id, sender id, file id?, row? | Subject and text of the email. Details show as `[First Name]` unless the app may see people's details |
| `prepare_send` | template id, sender id, file id, sheet, column choices?, note? | Prepared-send id, number of people, what needs fixing or checking, "waiting for approval in Postloom" |
| `get_prepared_send` | prepared-send id | Waiting / approved / declined / expired / withdrawn / sending / finished, and counts. Only this app's |
| `withdraw_prepared_send` | prepared-send id | Done. Only while waiting |

Notes:
- **Blocks, not HTML.** A draft is a short list of blocks (heading, paragraph, list, button, divider, signature) with bold, italic, links (`https:` and `mailto:` only) and details (`{ field: "First Name" }`). The main process validates it with zod and builds the same document the editor saves. An AI app never supplies HTML or MJML, and can't add pictures. Details are not allowed inside a link's address.
- **Drafts** are marked "Draft from <app>" in Templates (new nullable `templates.agent_client_id`). The app can change its draft until the person edits or keeps it; then it is the person's and the app can only list it. Apps can't delete anything.
- The person's own templates: an app sees name, subject and details used, **not the content** (question 1 below).
- `prepare_send` runs the same checks as the Send wizard and refuses while anything is "must fix".
- Every tool's input schema is strict: unknown fields are refused. Ids are opaque. Nothing takes a path.

**There is no tool** for: sending, approving, resuming, retrying or test emails; accounts, passwords, sign-ins or servers; limits or any setting; the "Do not email" list (apps learn only how many rows it left out); History and reports; deleting; backups, diagnostics or the data folder; granting files or folders. A test asserts the exact tool list.

### 4. Files
The existing rule holds: nobody but the person names a file.
- In Settings → AI apps → the app → **Files this app may use**, the person picks spreadsheets with the computer's file picker. Postloom keeps the path; the app sees an opaque id and the file name.
- The file is read fresh on each use, with the existing limits (25 MB, 20,000 rows). Its content hash is recorded on the prepared send, as today.
- Only single files in the first version, no folders.
- Attachments named in a list follow today's rules: private files are blocked, and files from folders not used before are flagged. Only the person can "trust these folders", on the approval screen.

### 5. People's details stay hidden unless the person says so
- By default no tool output contains a cell's content, an address, or a name from a list. Column names are returned (at most 100, 60 characters each).
- With **"Let this app see people's details"** on for that app, `preview_email` fills in the chosen row and `check_spreadsheet` adds the first 5 rows. The switch carries a warning that these details go to the AI app's maker.
- Never returned, whatever the switches: passwords and tokens, server names and usernames, the "Do not email" list, History.

### 6. Approval: tied to the exact send, impossible through MCP
- `prepare_send` creates a send with status **`draft`**: template version frozen, people frozen, "prepared by <app>". Nothing can start a `draft` send except approval.
- A prepared send **can't be changed**. No tool edits one; to change anything the app withdraws it and prepares a new one, which needs its own approval.
- Postloom shows "<App> prepared a send for you to check". The **review screen** shows what the Send wizard's Check step shows, plus: who prepared it and their note; the email as real people will get it, with stepping through people; **every link with its real address**; any Cc/Bcc; attachments; and "Send a test to me".
- The main process computes a **fingerprint** (SHA-256) of everything that decides what goes out: the frozen template version, the sender's name, address, reply-to, signature and brand, the account, the limits, and every person's addresses, details and attachments (the files' contents too). The review screen receives it with the data it displays.
- **"Send N emails"** calls `sends:approve { id, fingerprint }`. The main process computes the fingerprint again; only if it matches is the approval stored (`approved_at`, `approved_fingerprint`) and the send started (or scheduled, [ADR 0009](0009-scheduled-sends.md)). It is computed once more just before the first email. Any difference, for example the sender edited in between, cancels the approval and returns to the review screen with "This changed since you approved it".
- The 10-second "change your mind" countdown always applies to a prepared send, whatever the setting.
- Approval exists **only** as an IPC call from Postloom's own window (frame checked, as every IPC call). The MCP code receives a narrow set of functions that contains no way to start, approve or resume; a lint rule stops `src/main/mcp` importing the send service, the IPC handlers, accounts or secrets.
- A prepared send not approved within **7 days** expires.
- "Do not email" is applied when prepared and again when the send starts.

### 7. Limits and the activity list
| Limit | Value |
|---|---|
| Connected AI apps | 5 |
| Calls | 60 a minute per app, one at a time per app |
| New drafts | 20 a day per app; 100 kB each |
| Sends waiting for approval | 3 per app, 10 in all |
| One answer | 256 kB |

**Activity:** every call is recorded in `agent_activity`: when, which app, which tool, what it touched (names, ids, counts), and the result. Never addresses, cell contents or email text. Refused connections are recorded too. Shown as one list in Settings, by app name, so it outlives a removed app; kept 90 days. Diagnostics include only counts.

### 8. Threats
| Threat | Answer |
|---|---|
| A web page calls the local address | `Host` check, any `Origin` refused, no CORS, key required |
| Another user of the computer, or a sandboxed program | Key required; bound to 127.0.0.1 |
| Another user of the computer opens Postloom's address **while Postloom is closed**, and is sent a key by an AI app that tries to connect | **Not prevented.** The AI app can't tell who answers, and plain HTTP sends it the key. With it, that user gains only what §3 allows for that app; never a send. If the address is taken when Postloom starts, Settings says so and advises new keys. The relay (slice 7), over a connection private to the person, would close it |
| A program running as the same person reads the key from the AI app's settings | It gains only what §3 allows; it could already read the data folder. Remove the app to end it; the activity list shows what it did |
| **Prompt injection** from a spreadsheet (cells, column names, file name) | Cells never reach the app by default. Text that comes from the person's data is returned only in named data fields, shortened, control characters removed. The server's instructions say such text is data. Above all: whatever the app is talked into, it can't send, can't widen its own rights, and can't remove anyone from "Do not email" |
| Prompt injection from an imported HTML template | Apps don't receive the content of the person's templates |
| A misled app writes a convincing but harmful email and prepares it | The person sees the real email and every link's address before approving; details can't be hidden inside link addresses; no web pictures |
| A misled app leaks people's details | Outputs: off by default, per app. By email: emails go only to people in the person's own list; Cc/Bcc are shown at approval |
| The app approves its own send | No tool; approval only from Postloom's window; lint rule and tests (slices 1 and 5) |
| Approving one thing, sending another | Prepared sends can't be changed; fingerprint checked at approval and at start |
| Flooding with drafts, prepared sends or calls | §7 |
| An AI app that controls the mouse and keyboard clicks "Send" | Out of scope: that app acts with the person's own hands, as for every program on the computer. Stated in the help article |

### 9. Data and packaging
- Migration (next free number): tables `agent_clients` (id, name, key hash, may-see-people, created, last used), `agent_files` (client, path, name), `agent_activity`; nullable `templates.agent_client_id`; nullable `sends.prepared_by_client_id`, `approved_at`, `approved_fingerprint`. App settings: on/off and port.
- Backups leave out key hashes, as they leave out passwords: after a restore, AI apps are connected again.
- Nothing changes in the fuses, the asar, the CSP or the preload API. No new program is shipped. The Store package needs no new capability beyond the full trust it already has.
- New glossary term: **AI app** ("a program with an AI assistant that you connect to Postloom"); avoid "agent", "MCP server", "client", "token" in the UI. The key is called a **key**.

### 10. Privacy wording
To be added to privacy.md when the feature ships (not before), and shown before the switch turns on:

> **AI apps (off unless you turn it on).** You can let an AI app on your computer help prepare your emails. This is off unless you switch it on in Settings → AI apps, and each AI app needs a key that you give it.
>
> A connected AI app can read the names and subjects of your templates, the drafts it wrote, your senders' names and addresses, and the column names and number of rows of the spreadsheets you chose for it. It can read the people in those spreadsheets only if you turn on "Let this app see people's details" for it. It can never read your passwords or sign-ins, your "Do not email" list or your History, and it can never send an email: you approve every send in Postloom.
>
> **What an AI app reads may leave your computer**, because most AI apps send what they read to their maker's servers. That is covered by the AI app's own privacy policy, not this one. Postloom itself still sends nothing to R2DSolutions. If your lists hold other people's personal details, make sure you are allowed to share them before you turn on "see people's details".
>
> Postloom accepts connections only from programs on this computer, keeps a list of what each AI app did, and lets you remove an AI app at any time; its key stops working at once.

The "In short" line becomes: "everything stays on your computer, unless you connect an AI app (off by default; see below)".

## Consequences
- Postloom becomes useful to people who work through an AI assistant, without giving up its two promises that matter most: nothing is sent without the person, and secrets never leave the main process.
- "Everything stays on your computer" becomes conditional on a switch the person controls. The Store listing's privacy answers must be reviewed when this ships.
- Prepared sends give a review-then-approve path that other features can reuse (for example a future "duplicate as new send").
- A local port is new attack surface. It is closed unless switched on, and every request is checked before any data is touched.
- AI apps that only speak stdio are left out at first.
- We own a small piece of protocol code; conformance is tested against the official client, and new spec versions need a look.
- No runtime dependency is added.
- Revisit if: MCP gains a standard local, non-HTTP transport; the owner wants AI apps to read template content or History; the spec's sign-in scheme becomes the norm for local servers.

### Not verified
- Which AI apps accept a local HTTP address with a custom `Authorization` header. This decides how useful option 2 is without the relay. Checked in slice 2: Claude Code connects. The others wait for the owner's list.
- Whether a spec version newer than 2025-11-25 exists; modelcontextprotocol.io and electronjs.org could not be reached from this session. The spec text was read from the official GitHub repository; Electron facts come from the bundled type definitions (44.12.2).
- That listening on 127.0.0.1 raises no Windows Firewall prompt and works in the Store package. Expected, because sign-in already does it and the package runs with full trust, but not tested in a Store install.
- The official SDK's dependency footprint (the reason given for not shipping it) was not measured.
- stdio from a windowed Electron program on Windows (matters only for slice 7).

## Implementation slices
The switch stays hidden until slice 6; slices 1-5 ship dark.

1. **Prepared sends and approval (no MCP yet).** `draft` sends, the fingerprint, the review screen, `sends:approve`, expiry, the countdown. *Accepted when:* a property test changes each input in turn and the fingerprint always changes; approving with an old fingerprint is refused; editing the sender between approval and start cancels it; a `draft` send can't be started by `sends:start`, `sends:resume` or `sends:retryFailed`; axe clean.
2. **AI apps settings and the listener.** Migration, keys, master switch, per-app page, files, activity list; the listener answering only `initialize`, `ping` and an empty tool list. *Accepted when:* integration tests on a real local port show: closed when off; bound to 127.0.0.1 only; wrong `Host` 403; any `Origin` 403; `OPTIONS` 403; `GET` 405; no key or removed key 401; oversized body 413; lock-out after wrong keys; the official SDK client completes a handshake. Backups contain no key hash.
3. **Read tools.** `list_templates`, `list_senders`, `list_files`, `check_spreadsheet`, `preview_email`. *Accepted when:* canary tests plant marker text in every cell, in a password, a sign-in token, a server name, a "Do not email" entry and a History row, and no tool output contains any marker with the switch off; with it on, only the spreadsheet markers of the asked rows appear; unknown input fields are refused.
4. **Draft tools.** `create_draft`, `update_draft`, `get_draft`, "Draft from <app>" in Templates. *Accepted when:* blocks round-trip to the editor's document and compile; `javascript:` links, HTML, pictures and details inside link addresses are refused; an app can't touch a template it didn't make or one the person has kept.
5. **Prepare.** `prepare_send`, `get_prepared_send`, `withdraw_prepared_send`, notification, limits. *Accepted when:* a randomised test calls every tool in every order with valid and invalid input and the test mail server receives nothing and nobody leaves `pending`; the tool list equals the list in §3 exactly; the lint rule fails a deliberate import of the send service from `src/main/mcp`.
6. **Words and release.** privacy.md, user guide, help article, glossary, threat model and security review entries, settings for the AI apps tested in slice 2; the switch appears. *Accepted when:* E2E switches it on, connects with the SDK client, makes a draft, prepares a send, approves it in the window and the test mail server gets the emails; removing the app makes the next call fail.
7. **Optional: a stdio relay.** `postloom --mcp-stdio` handled before the single-instance lock: opens no window and no database, and only passes messages to the running app's local address. Only if slice 2 shows the owner's AI apps need it.

## Questions for the owner
1. May an AI app read the **content** of your own templates (to write one like it), or only names and subjects as proposed?
2. Which AI apps matter first? If any of them speaks only stdio, slice 7 moves up.
3. Ship "Let this app see people's details" in the first version, or leave it out entirely at first?
4. Should an AI app be able to ask for a **test email to you**? Proposed: no, since it is still sending.
5. Are the limits and the 7-day expiry right?
6. Is the privacy wording acceptable, including the changed "In short" line and a review of the Store listing?
7. Is "AI app" the right word in the UI?
