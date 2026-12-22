# Glossary & wording rules

Postloom is built for people with limited technical knowledge. These terms are used **consistently** in the UI, help articles and error messages. Code may use different internal names (noted in brackets).

| Term (UI) | Meaning | Avoid in UI |
|---|---|---|
| **Email Account** | A connection to an email service that actually sends mail (e.g. "Office Gmail"). Holds the login and sending limits. [`EmailAccount`] | SMTP server, transport, provider config |
| **Sender** | Who an email appears to come from: name, address, reply-to, signature, brand kit. Linked to one Email Account. [`SenderProfile`] | Identity, from-header, profile |
| **Brand Kit** | Logo, colors and fonts applied to templates. [`BrandKit`] | Theme, stylesheet |
| **Template** | A reusable email design with a subject line. [`Template`] | Layout, MJML, HTML body |
| **Field** | A column from the recipients' spreadsheet that can be inserted into a template, e.g. *First Name*. [`MergeField`] | Placeholder, variable, token, `{{…}}` |
| **Recipients** | The people an email goes to, usually from an Excel or CSV file. | Data source, rows, dataset |
| **Send** | One run of sending a template to a list of recipients. [`Send`] | Campaign, batch, job |
| **Test email** | A single copy sent to yourself to check how it looks. | Dry run, test send |
| **Do not email list** | Addresses Postloom will never send to. [`SuppressionList`] | Suppression list, blocklist |
| **"Stop these emails" line** | An optional last line in a template telling people how to ask not to be emailed. They ask by replying; the person sending then adds them to the Do not email list. [`unsubscribe`] | Unsubscribe link, opt-out link, one-click unsubscribe (Postloom has none) |
| **Scheduled send** | A send set to start by itself later, at a time you pick. It only starts if the computer is on and awake and Postloom is running. A scheduled send that didn't start on time is **missed** and asks what to do; one waiting for you to look at something is **on hold**. A send that reached the daily limit can **carry on** the next day, if you chose that for it. [`scheduled_for`] | Job, queue, cron, background task, timer |
| **Wait between emails** | Pause between two emails to avoid limits. | Delay (ms), throttle |
| **Daily limit** | Maximum emails an Email Account may send per day. | Daily cap, quota |
| **App password** | A special password some providers (e.g. Gmail) require for apps like Postloom. | - |
| **Sending service** | A company that sends email for your own domain, such as Brevo or Amazon SES. Its secret is called a **key**. | Relay, ESP, transactional email, API key (except when quoting the service's own name for it) |

## Wording rules

1. **Plain language**, short sentences, second person ("your email"). Reading level: plain English, no jargon on the main path.
2. **Errors:** *what happened* → *why* → *what to do*, plus an action button.
   *"Gmail didn't accept the password. Gmail needs an app password for apps like this one. [Show me how]"*
3. **Buttons are verbs:** "Send test email", "Save template", not "OK"/"Submit".
4. **Numbers with units:** "2 seconds", "450 emails per day".
5. **Never blame the user;** never show stack traces or error codes without an explanation.
6. All strings live in i18n resource files; no hard-coded UI text.
