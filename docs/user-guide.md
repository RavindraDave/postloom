# Postloom user guide

Postloom sends a personal email to each person on a list, from your own email
account. You write the email once, leaving gaps for details like a first name
or an invoice number. Postloom fills them in for each person from your
spreadsheet, checks everything with you, and then sends.

Everything stays on your computer. Your lists, templates and History are kept
on this computer only. Your email password is kept in your computer's own
password store, never in Postloom's files.

**Contents**

1. [Install Postloom](#1-install-postloom)
2. [Connect your email](#2-connect-your-email)
3. [Senders and brand looks](#3-senders-and-brand-looks)
4. [Make a template](#4-make-a-template)
5. [Set out your list](#5-set-out-your-list)
6. [Send emails](#6-send-emails)
7. [History and reports](#7-history-and-reports)
8. [Settings, backups and new versions](#8-settings-backups-and-new-versions)
9. [Keeping your data safe](#9-keeping-your-data-safe)
10. [When something goes wrong](#10-when-something-goes-wrong)

The same help is inside Postloom: choose **Help** at the bottom left, or the
**?** next to any page title.

## 1. Install Postloom

See [Installing Postloom](install.md). It covers which file to download and
what to do when your computer asks before opening it the first time.

When you open Postloom, **Home** shows three steps to get started. Each one
is ticked off as you finish it.

![Home, with the three steps to get started](images/home-checklist-light.png)

## 2. Connect your email

Postloom sends from your own email address, so replies come straight back to
you. Choose **Connect your email** on Home, then pick your email provider.

![Choosing your email provider](images/setup-provider-light.png)

**Gmail and Outlook: sign in.** Choose **Sign in with Google** or **Sign in
with Microsoft**. Your web browser opens the provider's own sign-in page; sign
in there and allow Postloom to send email for you. Postloom never sees your
password. It asks only for permission to *send* email, not to read it. If you remove Postloom's access later (or change your password), the
account shows **Sign in again** in Senders & accounts.

**Everything else: an app password.** This is a separate password just for
Postloom, not your normal one, and you can remove it at any time.

- **Gmail and Google Workspace** (if you'd rather not sign in, choose **Use an
  app password instead**):
  1. Go to [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords).
     If the page won't let you create one, turn on 2-Step Verification first.
  2. Name the password "Postloom", then copy the 16 letters into Postloom.

  Work or school accounts may have app passwords switched off by the
  administrator. Accounts in Google's Advanced Protection Program can't use
  them at all.
- **Outlook.com and Hotmail:** sign in with Microsoft. Microsoft no longer
  lets personal accounts send with an app password.
- **Microsoft 365 at work:** sign in with Microsoft. This works even if your IT
  team has switched off sending from apps, except for emails with files over
  about 2 MB: for those they need to turn on "Authenticated SMTP" for your
  mailbox. If your IT team still allows passwords, **Use a password instead**
  works too, and always needs it.
- **Yahoo, Zoho, iCloud:** Postloom fills in the server details for you. You
  add your address and an app password.
- **AOL, Fastmail, GMX:** choose **More providers and sending services**.
  Postloom fills in the server details. AOL and Fastmail need an app password.
  GMX needs "POP3 and IMAP" access switched on in its email settings first.
- **Sending services** (Brevo, Amazon SES, SendGrid, Mailgun, Postmark,
  Mailjet, Resend): a sending service is a company that sends email for your
  own domain. They are under **More providers and sending services**. You need
  an account with the service and your domain set up there; it can't send from
  a Gmail, Outlook or Yahoo address. Instead of a password you paste the
  **key** the service gives you (Postloom says what each service calls it),
  and the address your emails should come from.
- **Something else** (your company's or your own mail server): you need your
  outgoing mail server (SMTP) name, port and security setting from your
  provider, plus the username and password.

**Changing an account later.** In **Senders & accounts**, choose **Edit** on
the account to change its name, the address it sends from, its daily limit,
the wait between emails, or its server details. Postloom signs in again before
saving anything that affects signing in. If you change the server, enter the
password or key again: a saved one is never sent to a different server.
Accounts signed in with Google or Microsoft keep their address and server.

Postloom checks that the account can send before saving it. On a Mac, the first time
it saves or uses a password your Mac asks to let Postloom use "Postloom Safe
Storage": enter your Mac password and choose **Always Allow**. It asks once
more after each update. It only connects
over an encrypted connection.

Then Postloom asks for the name people see, and offers to send you a test email.
Test emails count towards the account's daily limit.
You can manage everything later in **Senders & accounts**.

## 3. Senders and brand looks

**Senders & accounts** shows who your emails come from and the email account
that sends them. With one of each, they share one page. Once you add a second
account or sender, they get a tab each:

- **Email accounts** do the sending. Each one holds the login and the daily
  limit.
- **Senders** are who your emails appear to come from. A sender has a name,
  an address, and where replies go. One email account can have several
  senders, for example "Asha Kapoor" and "Brightlane Accounts".

![Senders & accounts](images/senders-light.png)

Under **Always copy in**, a sender can have up to five addresses in Cc and five
in Bcc, such as your manager or your own records. They get a copy of every
email sent from that sender, on top of anyone in your list's own Cc and Bcc
columns: one copy for each person on the list, so a list of 200 people means
200 copies. The Check step shows them with each email before you send. Test
emails go only to you.

Each sender can have a **brand look**: a logo, a colour and a font. Templates
sent from that sender use it.

![A brand look with a logo](images/brand-look-light.png)

**Domain check** is for senders at your own domain, such as
`accounts@brightlane.example`. Press **Check** and Postloom looks up whether
the domain is set up for your email account to send for it, which helps keep
your emails out of spam. It checks three public settings (SPF, DKIM and DMARC),
says which need a change, and gives the text to add where it knows it. The
settings themselves are changed where your domain is looked after, not in
Postloom. A good result can't promise that every email reaches the inbox.

A sender can also have a **signature**: a few lines like your name, job title,
phone number and website. Format it like the letter: bold, italic, underline,
text colour and highlight; web addresses become links as you type them. Add it
to a template with **Insert → Signature**, wherever you want it. Each email
gets the signature of the sender it's sent from, so one template works for
every sender.

## 4. Make a template

A template is a reusable email with a subject line. In **Templates**, choose
**New template** and pick a starting point. Pick **Plain letter** if you're
not sure.

![Choosing a starting point for a new template](images/new-template-light.png)

Change the words to your own. Postloom saves as you type.

![Writing a template](images/editor-light.png)

- **Insert detail** adds a gap, like *First Name*. Postloom fills it in from
  the column with the same name in your list. You can give each detail an
  "if empty" text, which is used when someone's cell is blank.
- **Dates and amounts.** Spreadsheets give Postloom a date as 2026-10-01 and an
  amount as 12400. Click the detail, choose **Edit detail**, and pick how it
  should look under **Show as**: for example *1 October 2026*, *01/10/2026*,
  *₹12,400.00* or *1,24,000*. It applies everywhere that detail appears,
  including the subject. Values that aren't a date or a number (like "on
  receipt") are left as they are.
- **Insert** adds the things that aren't words:
  - **Picture**. Pictures travel inside each email, so they show
    even when people have internet pictures switched off. Give each one a
    short description for people who can't see pictures.
  - **Button**, with a link.
  - **Signature**: the sender's signature, where you are.
  - **Divider line**.
- **Text colour** and **Highlight** colour the words you've selected, for
  example an amount that's overdue. Use them sparingly: a little colour stands
  out, a lot is hard to read.
- **Preview text** is the short line inboxes show after the subject. Choose
  **+ Add the line inboxes show after the subject** under the subject to add
  it. It can have personal details too. Leave it empty and inboxes
  show the start of the email instead.
- The **Checklist** on the right lists what still needs attention. For
  example, it warns you when a button still points to the example address.
- **From** is who this template usually comes from. You can change it when
  you send.

**Look** (on the right) uses the sender's brand look unless you choose
**Change the look for this template**. Then you can set:

- **Layout:** **Full width** fills the reader's window, like an email you type
  yourself. It's best for letters, reminders and business email. **Centred**
  puts the email in a column on a coloured background, like a newsletter.
- **Font**, **Text size** and **Button and link colour**.
- **Colour around the email** (Centred only), and whether to **show the
  sender's logo**.

Anything left on "Same as sender" follows the sender's brand look, so one
sender can use different looks in different templates.

**Design** mode is for when you need more than words. It adds columns, tables,
spacers, a footer, and parts shown only to some people. For example, a line
can appear only to people who have a Discount in your list.

![Design mode, with columns and a part shown only to some people](images/design-mode-light.png)

### Tables

Add a table with **Add block → Table**, or copy cells in Excel or Google Sheets
and paste them into the letter. If you paste a table in Write mode, Postloom
switches to Design mode for you.

Click in the table for its tools: add or remove rows and columns, a **Header
row**, **Stripes**, and **Format table**, where you choose:

- **Lines:** none, between rows, or a full grid, and their colour;
- **Header row colour** (the header text turns white on dark colours);
- **Room in each cell**, and whether the table fills the width or fits its
  contents;
- for the selected cells, a **cell colour** and whether the words sit at the
  top, middle or bottom.

To change a column's width, drag its edge. **Make all columns the same width**
undoes that. To line up words, for example amounts on the right, select the
cells (click one, then Shift-click another) and use the alignment buttons in
the toolbar.

![Formatting a pasted table](images/table-format-light.png)

### Starting from an email or Word document you already have

In **Templates**, open the **⋯** menu next to New template and choose **Import
an HTML email or Word document**. Postloom brings in the words, headings,
links, lists and tables, and:

- **Pictures** inside a Word document, written into an HTML email, or kept
  next to it in the same folder come along. Pictures on the web don't; add
  them again with **Insert → Picture**.
- **Gaps** written as `{{First Name}}`, `«First Name»` (Word mail merge) or
  `[First Name]` become personal details.
- Scripts, forms and other things that aren't safe in email are left out.

Old Word files (`.doc`) need saving as `.docx` in Word first. Check the
imported template and send yourself a test before using it.

**Preview** shows the email as people will see it, on a computer or a phone.
**Send me a test** sends a copy to you, filled in with example details.
Always send yourself a test before a real send.

![Preview with example details](images/preview-examples-light.png)

## 5. Set out your list

Your list is an Excel (`.xlsx`) or CSV file:

- one row per person;
- one column per detail;
- the column names in the first row.

Older `.xls` files need saving as `.xlsx` first (in Excel: File → Save As →
"Excel Workbook"); Postloom tells you so if you pick one.

Dates in an Excel file come in as `2026-12-23`, and times as `14:30`, however
Excel shows them.

| Email | First Name | Invoice No | Amount | Due Date | Send? |
|---|---|---|---|---|---|
| rahul.mehta@example.com | Rahul | INV-1001 | ₹12,400 | 1 October | yes |
| priya@example.com | Priya | INV-1002 | ₹8,150 | 2 October | yes |

- **Email** (or **To**) holds the addresses. To send to several addresses in
  one cell, separate them with `;` or `,`.
- **Cc** and **Bcc** (optional): addresses to copy in.
- **Send?** (optional): rows that say no, false, 0 or x are left out.
- **Attachment** (optional): files to attach, separated by `;`. Paths can
  start from the list's own folder, like `invoices/INV-1001.pdf`.
  On Windows, a path to another computer (`\\server\share\…`) works only if
  your list is on that same share. Otherwise, copy the files next to your list.
  Files in other folders are pointed out when Postloom checks your list, and you
  can choose to trust those folders. **Settings → Your data** lists the ones you
  trust, and lets you take that back.

### Use the same list again

Once you've chosen a file, choose **Save this list for next time** and give it
a name. It then appears under **Saved lists** whenever you start a send.

Postloom remembers where the file is, which sheet and which columns to use. It
doesn't keep a copy of the people on it: the file is read again each time, so
your changes are always picked up. If you move or rename the file, choose it
again and save it under the same name. If its columns have changed, Postloom
asks you to check them.

## 6. Send emails

**Send emails** walks you through four steps. Nothing is sent until the last
one.

**1. Who to send to.** Choose your spreadsheet. Postloom shows the first rows
and asks which columns hold the addresses.

![Choosing the list and its columns](images/send-list-light.png)

**2. Template and sender.** Choose the template and who it comes from. Then
match each detail in the template to a column in your list.

![Choosing the template and matching details to columns](images/send-template-light.png)

**3. Check.** Postloom checks every row before anything is sent. It looks for:

- addresses that aren't valid;
- empty details;
- repeated addresses;
- people on your "Do not email" list;
- your daily limit;
- attachments.

**Must fix** problems stop the send until you fix them or leave those rows
out. Problems under **Worth a look** are only warnings. A list longer than
your daily limit is one of these: the check says how many can go today and
about how many days the whole list takes. On the right, you can
page through each person's own email.

![The check, with each person's email on the right](images/send-check-light.png)

**4. Send.** Postloom says how many emails will go out, from whom, and roughly
how long it will take. Choose **Send now**. By default, Postloom then gives
you 10 seconds to change your mind.

![Ready to send](images/send-confirm-light.png)

If the list is longer than this account can still send today, this step says
so before you send: how many go out today, and that the send then pauses at
the daily limit. Tick **Carry on by itself the next day** if you want Postloom
to start again at the same time each day until everyone has their email.
Without the tick, the send pauses and waits for you.

### Sending later

Choose **Send later** instead of **Send now** to pick a date and time, up to
30 days ahead. The time is as your computer's clock shows it, and the time
zone is named under the picker. If the clocks change at the time you pick,
Postloom says what that does: a time that doesn't happen moves to the next
minute that does, and a time that happens twice starts the first time.

The checks and the test email on step 3 are the same as for a send you start
now.

**Your computer must be on and awake, and Postloom running, at that time.**
Postloom has no service that works while it is closed, and it doesn't wake
your computer.

Until it starts, the send is on **Home** under **Scheduled sends**, where you
can:

- **Send now**;
- **Change the time**;
- **Cancel this send**;
- switch **Carry on by itself** on or off for that send.

What happens when its time comes:

- **It starts**, if Postloom is running, up to 10 minutes late.
- **It is missed**, if more than 10 minutes have passed (the computer was
  off or asleep, or Postloom wasn't running). Nothing is sent. Postloom asks
  what to do when you next open it: **Send now**, **Pick a new time** or
  **Don't send**.
- **It is put on hold**, if something it uses changed since you scheduled it.
  Postloom says which: the sender's From address or email account, or files
  to attach that are missing, private or too big, with the rows. Put it
  right and choose **I've fixed it, check again**, or send anyway. People
  whose file is still missing get no email and are listed as not sent.

People added to your "Do not email" list after you scheduled the send are
left out when it starts. The email itself is the template as it was when you
scheduled the send; later changes to the template don't change it.

After restoring a backup, nothing scheduled in it starts by itself: each
scheduled send asks first, because it may already have gone out.

In **History**, these sends are labelled **Scheduled**, **Carrying on
tomorrow**, **Missed** or **On hold**.

### While it sends

Postloom sends one email at a time, with a short wait between emails, so your
provider doesn't see a burst. You can keep using your computer. **Pause** and
**Stop** take effect once the email going out at that moment has gone.

![Sending in progress](images/send-progress-light.png)

Sending pauses on its own when:

- you reach your daily limit;
- your provider stops accepting the password;
- your provider says you've reached its own sending limit, or refuses to
  send for your account (nobody is marked as failed; everyone not yet
  emailed is still waiting);
- the internet connection drops;
- the computer goes to sleep.

The page says why it paused, and **Carry on sending** continues where it
stopped.

If you chose **Carry on by itself the next day** for the send, it starts
again by itself at the same time the next day (the page and Home say when),
as long as the computer is on and awake with Postloom running. **Don't carry
on by itself** switches that off. Postloom only ever carries on by itself
after your own daily limit, never after your provider refused or anything
else went wrong.

If it paused at the daily limit and your account allows more, open **Senders &
accounts**, choose **Edit** on the account and change **Most emails a day from
this account**, then carry on. Going above your provider's usual figure asks
you to confirm first: sending more than your account allows can get it locked.

If the connection drops while an email is going out, Postloom can't tell
whether your provider received it. Rather than risk sending it twice, it asks
you whether to **Send them again** or **Skip them**. Check your Sent folder if
you're unsure. Nobody on the list gets the same email twice, even if the
computer crashes mid-send.

When it's done, you see who got an email and who didn't, and why.
**Try the failed ones again** resends only to the people whose email couldn't
be sent.

![A finished send](images/send-done-light.png)

### The "Do not email" list

When someone asks you not to email them, or an address doesn't work, put it
on your **"Do not email" list**. Postloom never sends to an address on the
list, whichever list of people, template or sender you use. Capital letters
don't matter.

Open it from **Settings → "Do not email" list → Open the list**.

![The "Do not email" list](images/do-not-email-light.png)

- **Add people.** Type one address, or paste several at once: one per line,
  or with commas, semicolons or spaces between them. Addresses copied from an
  email program, like `Asha Kapoor <asha@example.com>`, work too. You can add
  a note for yourself, such as "Asked to stop". Postloom says how many were
  added, how many were already on the list, and which pieces weren't email
  addresses, so you can fix those.
- **From a send.** Open a send (from History, or while it's going). Next to
  each person who wasn't emailed is **Don't email again**. For someone whose
  email did go out, type part of their address under **Has someone asked not
  to be emailed?** and choose **Don't email again** next to them.
- **Take someone off.** Find them with **Search the list** and choose **Take
  off the list**. Postloom asks first, because from then on it can email them
  again.

![After pasting several addresses](images/do-not-email-added-light.png)

What happens when you send:

- The Check step tells you how many people are on the list and leaves them
  out.
- Postloom looks at the list again just before each email goes. Someone you
  add while a send is paused, or part-way through, gets nothing more.
  **Carry on sending**, **Try the failed ones again** and **Send them again**
  leave them out too.
- If one row has several addresses (To, Cc or Bcc) and only some are on the
  list, the email still goes to the others. The Check step shows these rows
  under **Worth a look** and names the address each one goes without. If
  nobody in such a row should get the email, choose **Leave these rows out**.

  ![Rows with an address on the "Do not email" list](images/check-do-not-email-some-light.png)
- A test email to an address on the list is refused.

The list is kept on this computer. It's included in backups and stays when
you clear History. Reports and diagnostics never include it.

### Letting people ask to stop

A template can end every email with a short line telling people how to stop
getting them. It's off until you turn it on.

1. Open the template.
2. Under **A way to stop these emails**, switch on **Tell people how to stop
   these emails**.
3. Change the wording if you like. **Preview** and **Send me a test** show
   the line exactly as people will get it.

![The "stop these emails" setting in a template](images/unsubscribe-light.png)

It works by reply:

- People answer your email to ask. The reply comes to you like any other.
- Postloom doesn't read your mailbox, so it can't take anyone off by itself.
  When someone asks, add them to your "Do not email" list.
- Some mail programs show their own "Unsubscribe" button. Pressing it writes
  you an email with the subject "Unsubscribe", to the sender's reply address
  (or the address the emails come from). Add those people to the list too.

Postloom has no unsubscribe link and no one-click unsubscribe. Those need a
website that takes the click, and Postloom keeps everything on your computer.
If you send through a sending service with its own unsubscribe feature, you
can use that as well.

## 7. History and reports

**History** lists every send. Open one to see who got an email, who didn't,
and why. **Save a report** makes a spreadsheet (CSV) of everyone in the send,
for your records.

### Send a follow-up

To write again to people who haven't answered, open the send in **History** and
choose **Send a follow-up**. Everyone who got that email is listed and ticked.
**Untick anyone who has replied:** Postloom only sends email and can't see your
replies, so check your inbox first. Then pick a template, check it and send it,
now or later, like any other send. Nothing goes out by itself.

- Anyone the first email couldn't be sent to isn't listed.
- Each address is shown once. Unticking it takes that person off every email in
  the follow-up, also where they shared a row with someone or would get a copy.
- People on your "Do not email" list are left out as always.
- Details such as names and amounts are as they were in the first send. If they
  have changed, choose your spreadsheet again instead.
- Files attached to the first email aren't sent again.

![History](images/history-light.png)

## 8. Settings, backups and new versions

In **Settings** you can:

- choose light or dark colours and a larger text size;
- set the default wait between emails and the daily limit;
- open your "Do not email" list (see [Send emails](#the-do-not-email-list));
- turn off the 10-second chance to change your mind before sending;
- have Postloom open when you sign in to the computer, so scheduled sends
  can go out without you opening it first. It is off unless you switch it on;
  [Installing Postloom](install.md#scheduled-sends-keeping-postloom-running)
  says what it does on your kind of computer, and what closing the window
  does while something is scheduled.

![Settings](images/settings-light.png)

**Your data.** Postloom takes a backup every day it opens. You can also take
one at any time with **Back up now**.

- **Restore** puts everything back as it was on that day. Postloom restarts to
  do it, and keeps today's data aside, just in case. Emails already sent stay
  sent: anyone who may have had one since the backup is marked "may or may not
  have been sent", and Postloom asks before sending again. People added to "Do
  not email" since then stay on it.
- Passwords are never kept in backups. After restoring, or on a new
  computer, type them again in Senders & accounts.
- You can choose how long finished sends stay in History, or clear it. They
  are then deleted from your backups too. Sends that aren't finished are
  always kept.

**New versions.** Postloom looks at its download page once a day. When a new
version is out, a note appears at the bottom left, and **Get it** opens the
download page in your browser. Postloom never downloads or installs anything
by itself. You can turn this off in Settings → About Postloom. The Microsoft
Store version is updated by the Store instead.

![Your data and About Postloom](images/settings-about-light.png)

## 9. Keeping your data safe

Postloom's database holds your lists and History. It isn't encrypted, so
anyone who can open your computer while you're signed in could read it. To
protect it:

- Use a password on your computer, and lock the screen when you step away.
- Turn on disk encryption. On a **Mac** that's **FileVault** (System Settings
  → Privacy & Security). On **Windows** it's **Device encryption** or
  **BitLocker** (Settings → Privacy & security). On **Linux**, choose disk
  encryption when installing.
- Keep History only as long as you need it (Settings → Your data).
- Download Postloom only from its
  [Releases page](https://github.com/RavindraDave/postloom/releases) or the
  Microsoft Store.

## 10. When something goes wrong

**"Your email provider didn't accept the password."**
Most providers need an app password (see [Connect your email](#2-connect-your-email)).
If you recently changed your password, update it in Senders & accounts.

**"Postloom couldn't reach your email provider."**
Check your internet connection, then the server name and port in
Senders & accounts. Some workplace networks block outgoing mail. Try from
another network.

**Sending from apps is switched off.**
Microsoft switches this off for many work and school mailboxes, and for some
new Outlook.com accounts. Your password isn't the problem. If you
connected the account with a password, sign in with Microsoft instead. If you
did sign in with Microsoft, only emails with files over about 2 MB are affected:
attach smaller files, or ask your IT team to turn on "Authenticated SMTP".

**Your provider's own sending limit.**
Every email provider limits how many emails you can send in a day, separately
from the daily limit in Postloom. When the provider says it's reached,
Postloom pauses the send. Carry on the next day: nobody gets an email twice.

**A From address your provider won't send from.**
Most providers only send from the address you signed in with. A sending
service only sends from addresses or domains you've confirmed with it, and a
new account there often starts in test mode (a "sandbox"), which only sends
to addresses you've confirmed.

**Emails arrive in spam.**
Send yourself a test first. Avoid all-capital subjects and very large
pictures. Sending from your usual address, to people who know you, helps
most.

**Still stuck?**
In **Help**, choose **Export diagnostics** and send the file to support. It
says which version you have and how things are set up. It contains no
passwords, addresses or email content.
