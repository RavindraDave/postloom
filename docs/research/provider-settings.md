# Provider settings: sources and how sure we are

Checked 22 December 2026. This file backs the presets in
`packages/core/src/domain/providers.ts` and the wording in
`apps/desktop/src/renderer/src/i18n/en.json` (`accounts.providers.*`).

**Check before release.** The session that added these presets could not open
any vendor documentation site, so almost nothing here was read on the
provider's own page. Each row needs a person to open the link and compare.

Labels:

- **CONFIRMED**: the provider's own page was read.
- **OFFICIAL-SNIPPET**: search-result text from the provider's own domain; the
  page itself was not opened, so wording may be paraphrased.
- **SECONDARY**: forums or third parties only.
- **UNCONFIRMED**: no source found.

Postloom only connects over TLS (port 465) or STARTTLS (port 587) and always
checks the certificate, so where a provider offers both, one was picked.

## New presets

| Preset | Server, port | Sign-in name | Secret (provider's word) | Label | Sources |
|---|---|---|---|---|---|
| AOL Mail | `smtp.aol.com`, 465 TLS. Port 587 is not on AOL's own pages, so it is not used | Full address | "app password" | OFFICIAL-SNIPPET | https://help.aol.com/articles/how-do-i-use-other-email-applications-to-send-and-receive-my-aol-mail ; https://help.aol.com/articles/create-and-manage-app-password |
| Fastmail | `smtp.fastmail.com`, 465 TLS | Full address | "app password". Not available on the Basic plan | OFFICIAL-SNIPPET | https://www.fastmail.help/hc/en-us/articles/1500000278342-Server-names-and-ports ; https://www.fastmail.help/hc/en-us/articles/360058752854-App-passwords |
| GMX | `mail.gmx.com` (gmx.com addresses) or `mail.gmx.net` (gmx.net, gmx.de), 587 STARTTLS | Full address: **UNCONFIRMED** (not in any snippet; assumed) | Normal password, or an app-specific password when two-factor is on. POP3/IMAP access must be switched on first | OFFICIAL-SNIPPET, except the sign-in name. The gmx.net page is reported as several years old | https://support.gmx.com/pop-imap/imap/server.html ; https://hilfe.gmx.net/pop-imap/imap/imap-serverdaten.html ; https://support.gmx.com/security/2fa/setup-twofactor.html ; https://support.gmx.com/pop-imap/toggle.html |
| Brevo | `smtp-relay.brevo.com`, 587 STARTTLS. Brevo's pages word port 587 inconsistently (one calls it "non-encrypted"); if STARTTLS is refused there, switch the preset to 465 TLS | Separate "Login" from Brevo's SMTP page. Brevo's pages disagree on whether it is the account email, so it is always asked for | "SMTP key" | OFFICIAL-SNIPPET (with conflicts noted) | https://help.brevo.com/hc/en-us/articles/7959631848850-Create-and-manage-your-SMTP-keys ; https://www.brevo.com/ai/smtp-relay/ ; https://developers.brevo.com/docs/supabase-smtp-integration |
| Amazon SES | `email-smtp.<region>.amazonaws.com`, 587 STARTTLS. The region is typed, not picked: the list of regions could not be obtained | Separate "SMTP user name" | "SMTP password", per region, different from AWS keys | OFFICIAL-SNIPPET; same wording read in AWS's archived copy of the guide | https://docs.aws.amazon.com/ses/latest/dg/smtp-connect.html ; https://docs.aws.amazon.com/ses/latest/dg/smtp-credentials.html ; https://docs.aws.amazon.com/general/latest/gr/ses.html (not opened) |
| SendGrid | `smtp.sendgrid.net`, 587 STARTTLS | The fixed word `apikey` | "API Key" with Mail Send permission | OFFICIAL-SNIPPET | https://www.twilio.com/docs/sendgrid/for-developers/sending-email/integrating-with-the-smtp-api ; https://www.twilio.com/docs/sendgrid/ui/account-and-settings/api-keys |
| Mailgun | `smtp.mailgun.org` (US) or `smtp.eu.mailgun.org` (EU), 587 STARTTLS | Separate, per sending domain, address-shaped | "SMTP password" | OFFICIAL-SNIPPET | https://documentation.mailgun.com/docs/mailgun/user-manual/sending-messages/send-smtp ; https://documentation.mailgun.com/docs/mailgun/api-reference/api-overview ; https://help.mailgun.com/hc/en-us/articles/203380100-Where-can-I-find-my-API-keys-and-SMTP-credentials |
| Postmark | `smtp.postmarkapp.com`, 587 STARTTLS. No port 465. Default (transactional) stream only | The Server API Token is both name and password, so it is asked for once. It is stored only as the encrypted secret: the saved sign-in name is the fixed word `key`, and the app signs in with the token read from the keychain | "Server API Token". SMTP must be switched on for the server | OFFICIAL-SNIPPET | https://postmarkapp.com/developer/user-guide/send-email-with-smtp ; https://postmarkapp.com/support/article/common-smtp-connection-errors |
| Mailjet | `in-v3.mailjet.com`, 465 TLS | Separate "API Key" | "Secret Key" | OFFICIAL-SNIPPET | https://dev.mailjet.com/docs/smtp-relay/configuration ; https://documentation.mailjet.com/hc/en-us/articles/360043229733 |
| Resend | `smtp.resend.com`, 465 TLS | The fixed word `resend` | "API Key" | OFFICIAL-SNIPPET | https://resend.com/docs/send-with-smtp ; https://resend.com/changelog/smtp-service |

None of these presets sets a daily limit: no limit could be confirmed, and for
sending services it depends on the plan. The app's own default applies.

## Changes to existing presets

| Preset | Change | Label | Sources |
|---|---|---|---|
| Zoho Mail | A choice between `smtp.zoho.com` (personal and free) and `smtppro.zoho.com` (paid, own domain). Regional servers (`.eu`, `.in` and others) are forum-level only and are not offered; a different server can be typed under "Show server details" | OFFICIAL-SNIPPET for the two servers; SECONDARY for regions | https://www.zoho.com/mail/help/zoho-smtp.html |
| Yahoo Mail | No longer suggested for `@aol.com` addresses. Its 500 a day is Postloom's own caution: Yahoo says it does not disclose a number | OFFICIAL-SNIPPET | https://help.yahoo.com/kb/SLN3353.html |
| Outlook | Its 300 a day is Postloom's own caution: Microsoft publishes no number for free accounts | OFFICIAL-SNIPPET | https://support.microsoft.com/en-us/office/sending-limits-in-outlook-com-279ee200-594c-40f0-9ec8-bb6af7735c2e |
| Gmail, iCloud | Unchanged. 500 and 1,000 a day have snippet-level backing | OFFICIAL-SNIPPET | https://support.google.com/mail/answer/22839 ; https://support.apple.com/en-us/102198 |

The Microsoft 365 server is deliberately unchanged here. Microsoft documents
`smtp.office365.com` for work mailboxes (CONFIRMED), while the app uses
`smtp-mail.outlook.com` for every Microsoft sign-in. Changing it needs a test
with a real work account and is tracked separately.

## Where to find the key: not yet in the app

No menu path was confirmed, so the app's hints name the thing in the
provider's own words and stop there. Paths to check on the provider's current
screens before adding them to the hints:

| Provider | Path as found | Label |
|---|---|---|
| Brevo | Settings > SMTP & API > SMTP tab > Generate a new SMTP key | OFFICIAL-SNIPPET |
| SendGrid | Settings > API Keys > Create API Key > Mail Send: Full Access | OFFICIAL-SNIPPET; option names have changed over time |
| Mailgun | Sending > Domain Settings > SMTP Credentials | OFFICIAL-SNIPPET; dashboard redesigned more than once |
| Postmark | Servers > your server > API Tokens (older pages say Credentials) | OFFICIAL-SNIPPET, conflicting |
| Mailjet | Account settings > API Key Management (also worded API > API Key Management) | OFFICIAL-SNIPPET, two wordings |
| Resend | Not found | UNCONFIRMED |
| Amazon SES | SES console > SMTP settings > Create SMTP Credentials | Archived copy of the guide only |
| AOL | Account Security > Generate app password | OFFICIAL-SNIPPET; page is 2 to 3 years old |
| Fastmail | Settings > Privacy & Security > Manage app passwords and access > New app password | OFFICIAL-SNIPPET |
| GMX | Email > Settings > POP3 & IMAP > enable access. App-specific password path not found | OFFICIAL-SNIPPET / UNCONFIRMED |
| Zoho | accounts.zoho.com > Security > App Passwords > Generate New Password | OFFICIAL-SNIPPET |

## Left out

- Postmark's broadcast stream (`smtp-broadcasts.postmarkapp.com`): needs a
  per-stream token and a second preset.
- Zoho regional servers, Amazon SES region list, Mailgun's contract-only AU server.
- SparkPost, Proton Mail, web hosts (GoDaddy, Namecheap, Hostinger, IONOS, Titan): not checked.

## Domain records (SPF and DKIM)

Used by the domain check (`packages/core/src/domain/domain-check.ts`). Checked
23 December 2026.

| Provider | SPF include | DKIM key name | Label | Sources |
|---|---|---|---|---|
| Google | `_spf.google.com` | `google` is only the default, so no key there proves nothing | OFFICIAL-SNIPPET (SPF); UNCONFIRMED (key name) | https://knowledge.workspace.google.com/admin/security/set-up-spf |
| Microsoft 365 | `spf.protection.outlook.com` | Always `selector1` and `selector2` | CONFIRMED | https://learn.microsoft.com/defender-office-365/email-authentication-spf-configure ; https://learn.microsoft.com/defender-office-365/email-authentication-dkim-configure |
| Zoho Mail | `zohomail.com`; other Zoho names are accepted too | Chosen by the person, so not looked up | OFFICIAL-SNIPPET | https://www.zoho.com/mail/help/adminconsole/spf-configuration.html |
| Fastmail | `spf.messagingengine.com` | Always `fm1`, `fm2` and `fm3` | OFFICIAL-SNIPPET | https://www.fastmail.help/hc/en-us/articles/360060591153-Manual-DNS-configuration |
| SendGrid, Mailjet, Resend | Not checked | `s1`/`s2`, `mailjet`, `resend`. Only a key that is found counts; none found is shown as "can't tell" | UNCONFIRMED | |

Gmail asks senders of about 5,000 or more emails a day for SPF, DKIM and DMARC
(OFFICIAL-SNIPPET, https://support.google.com/mail/answer/81126).
