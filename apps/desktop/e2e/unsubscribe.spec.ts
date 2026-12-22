import type { Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expectAccessible } from './a11y';
import { expect, firstPage, launchApp, test, sendWithoutWaiting } from './fixtures';
import { startTestMailServer, type TestMailServer } from './mail-server';

const ADDRESS = 'asha@example.com';
const PASSWORD = 'abcd efgh ijkl mnop';

const LIST = [
  'Email,First Name,Invoice No,Amount,Due Date',
  'p1@example.com,Pia,INV-1,£1,1 Oct',
  // A person's details never reach the header, whatever they look like.
  'p2@example.com,"x@evil.example>,<https://evil.example",INV-2,£2,2 Oct',
].join('\n');

const USUAL =
  "If you'd rather not get these emails, reply to this email to tell me and I won't email you again.";
const TYPED = "Don't want these? Reply & say <b>stop</b> {{First Name}}.";
const HEADER = `<mailto:${ADDRESS}?subject=Unsubscribe>`;

async function connect(page: Page, mail: TestMailServer) {
  await page.getByRole('button', { name: 'Connect your email' }).click();
  await page.getByRole('button', { name: "Let's start" }).click();
  await page.getByRole('radio', { name: /Something else/ }).check();
  await page.getByRole('button', { name: 'Continue with Something else' }).click();
  await page.getByLabel('Your email address').fill(ADDRESS);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Outgoing mail server (SMTP)').fill('localhost');
  await page.getByLabel('Port').fill(String(mail.port));
  await page.getByRole('button', { name: 'Check and save' }).click();
  await page.getByLabel('Name people see').fill('Asha Kapoor');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await page.getByRole('button', { name: 'Go to Home' }).click();
}

/** With SCREENSHOTS_OUT set, saves the screen in light and dark (for review and the guide). */
async function snap(page: Page, name: string) {
  const out = process.env['SCREENSHOTS_OUT'];
  if (!out) return;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(out, `${name}-${colorScheme}.png`), fullPage: true });
  }
  await page.emulateMedia({ colorScheme: null });
}

/** An email as it arrived, with its long lines joined and its encoding undone. */
function readable(raw: string): string {
  return raw
    .replace(/=\r?\n/g, '')
    .replace(/=([0-9A-F]{2})/g, (_all, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/** The value of a header, however the mail program folded it. */
function header(raw: string, name: string): string | undefined {
  const head = raw.split(/\r?\n\r?\n/)[0] ?? '';
  return new RegExp(`^${name}:\\s*(.*)$`, 'im').exec(head.replace(/\r?\n[ \t]+/g, ' '))?.[1];
}

test('a template can tell people how to stop its emails: preview, test and send agree', async ({
  userDataDir,
}) => {
  const mail = await startTestMailServer({ username: ADDRESS, password: PASSWORD });
  const caFile = join(userDataDir, 'test-ca.pem');
  writeFileSync(caFile, mail.caPem);
  const listFile = join(userDataDir, 'invoices.csv');
  writeFileSync(listFile, LIST);
  const app = await launchApp(userDataDir, {
    POSTLOOM_TEST_EXTRA_CA_FILE: caFile,
    POSTLOOM_TEST_PICK_SPREADSHEET: listFile,
  });
  const page = await firstPage(app);
  await sendWithoutWaiting(page);
  await connect(page, mail);

  await page.getByRole('link', { name: 'Templates' }).click();
  await page.getByRole('button', { name: 'New template' }).first().click();
  await page.getByRole('radio', { name: /Payment reminder/ }).check();
  await page.getByRole('button', { name: 'Make template' }).click();
  await page.getByRole('combobox', { name: 'From' }).click();
  await page.getByRole('option', { name: /Asha Kapoor/ }).click();
  await expect(page.getByTestId('save-status')).toHaveText('Saved');

  // Off to begin with: a test email carries no line and no header.
  const panel = page.getByRole('region', { name: 'A way to stop these emails' });
  const toggle = panel.getByRole('switch', { name: /Tell people how to stop these emails/ });
  await expect(toggle).not.toBeChecked();
  await page.getByRole('button', { name: 'Send me a test' }).click();
  await expect(page.getByText(`Test sent to ${ADDRESS}`)).toBeVisible();
  expect(mail.received[0]?.raw).not.toMatch(/List-Unsubscribe/i);
  expect(readable(mail.received[0]?.raw ?? '')).not.toContain('rather not');

  // Turn it on with the keyboard; the usual wording is filled in, and the
  // panel says plainly how it works.
  await toggle.focus();
  await page.keyboard.press('Space');
  await expect(toggle).toBeChecked();
  const line = panel.getByRole('textbox', { name: 'The line' });
  await expect(line).toHaveValue(USUAL);
  await expect(panel).toContainText("Postloom doesn't read your mailbox");
  await expect(panel).toContainText(`subject “Unsubscribe” to ${ADDRESS}`);
  await expect(panel.getByRole('link', { name: '“Do not email” list' })).toBeVisible();
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
  await expectAccessible(page, 'the template editor with the "stop these emails" line on');
  await panel.scrollIntoViewIfNeeded();
  await snap(page, 'unsubscribe-editor');
  const out = process.env['SCREENSHOTS_OUT'];
  if (out) await panel.screenshot({ path: join(out, 'unsubscribe-light.png') });

  // Own wording: typed words only. Tags and {{details}} stay as typed.
  await line.fill(TYPED);
  await expect(page.getByTestId('save-status')).toHaveText('Saved');

  // Preview: the last thing in the email.
  await page.getByRole('button', { name: 'Preview' }).click();
  const preview = page.frameLocator('iframe[title="Email preview"]');
  await expect(preview.locator('p').last()).toHaveText(TYPED);
  await expect(preview.locator('b', { hasText: 'stop' })).toHaveCount(0);
  await snap(page, 'unsubscribe-preview');
  await page.keyboard.press('Escape');

  // Test email: the same line in both parts, and the header.
  await page.getByRole('button', { name: 'Send me a test' }).click();
  await expect.poll(() => mail.received.length).toBe(2);
  const testEmail = mail.received[1]?.raw ?? '';
  const ESCAPED =
    "Don't want these? Reply &amp; say &lt;b&gt;stop&lt;/b&gt; &#123;&#123;First Name&#125;&#125;.";
  const footer = (raw: string) =>
    /<p style="[^"]*">Don't want these\?[^<]*<\/p>/.exec(readable(raw))?.[0];
  expect(header(testEmail, 'List-Unsubscribe')).toBe(HEADER);
  expect(testEmail).not.toMatch(/List-Unsubscribe-Post/i);
  expect(footer(testEmail)).toContain(ESCAPED);
  expect(readable(testEmail)).toContain(TYPED);

  // A real send: every email carries exactly what the test did.
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Send emails' })
    .click();
  await page.getByRole('button', { name: 'Choose a file…' }).click();
  await expect(page.getByText('2 people on this list')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('combobox', { name: 'Template' }).click();
  await page.getByRole('option', { name: 'Payment reminder' }).click();
  await expect(page.getByRole('combobox', { name: 'Invoice No' })).toHaveValue('Invoice No');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('2 emails will be sent from Asha Kapoor.')).toBeVisible();
  // The wizard's preview of one person's email ends with the line too.
  await expect(page.frameLocator('iframe[title="Email preview"]').locator('p').last()).toHaveText(
    TYPED,
  );
  await page.getByRole('button', { name: 'Continue without a test' }).click();
  await page.getByRole('button', { name: 'Continue' }).first().click();
  await page.getByRole('button', { name: 'Send now' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Done! 2 emails sent.' })).toBeVisible({
    timeout: 30_000,
  });

  expect(mail.received).toHaveLength(4);
  for (const sent of mail.received.slice(2)) {
    expect(header(sent.raw, 'List-Unsubscribe')).toBe(HEADER);
    expect(sent.raw).not.toMatch(/List-Unsubscribe-Post/i);
    expect(sent.raw.split(/\r?\n\r?\n/)[0]).not.toContain('evil.example');
    expect(footer(sent.raw)).toBe(footer(testEmail));
    expect(readable(sent.raw)).toContain(TYPED);
  }

  // From the template, the link goes to the list where the people who ask are added.
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Templates' })
    .click();
  await page.getByRole('button', { name: 'Edit' }).click();
  await expect(
    page
      .getByRole('region', { name: 'A way to stop these emails' })
      .getByRole('textbox', { name: 'The line' }),
  ).toHaveValue(TYPED);
  await page.getByRole('link', { name: '“Do not email” list' }).click();
  await expect(page.getByRole('heading', { level: 1, name: '“Do not email” list' })).toBeVisible();

  await app.close();
  await mail.close();
});
