# ADR 0012: Microsoft accounts send through Microsoft Graph

- **Status:** Accepted
- **Date:** 2026-12-24
- **Deciders:** R2DSolutions

## Context

Accounts that sign in with Microsoft sent over SMTP. Microsoft recommends that
organisations switch SMTP sending off, and its "security defaults" do so. For
those people Postloom could only say "ask your IT team".

Microsoft Graph can send with a permission that only sends (`Mail.Send`), and
works with SMTP switched off. It takes the same finished email SMTP does. Its
limit is the size: a request can be at most 4 MB, which leaves about 2 MB for
attached files, while Postloom allows 18 MB.

## Options considered

1. **SMTP only (as now).** Works for any size, but not where SMTP is off.
2. **Graph only.** Works everywhere, but emails with files over about 2 MB
   can't be sent.
3. **Graph, with uploads for big files.** Needs `Mail.ReadWrite`, which lets an
   app read the whole mailbox. Postloom doesn't read anyone's email.
4. **Graph, and SMTP for emails too big for it.** Two permissions, both only
   for sending.

## Decision

Option 4. Signing in asks for both permissions at once. Microsoft gives a
separate token for each service, so the SMTP one is only fetched when the first
big email comes up. Where SMTP is off, small emails go and a big one pauses the
send with the "sending from apps is switched off" message.

Accounts that use a password still send over SMTP.

## Consequences

- Graph says "accepted", not "delivered", as SMTP does.
- With a send-only permission there is nothing harmless to call to check an
  account. Postloom offers Graph an email that can't be read ("!" isn't valid
  base64). A refused sign-in or a missing mailbox gets its own answer.
- An account signed in before this change is asked to sign in again, because
  it never agreed to `Mail.Send`.
- **To check with a real account before release** (the tests use a stand-in):
  Bcc people get their copy and nobody else sees them; the `List-Unsubscribe`
  header survives; the check above answers as expected; a file over 2 MB goes
  over SMTP. Work accounts also need trying: only a personal one is available
  to test with.
