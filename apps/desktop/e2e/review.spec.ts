import type { Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expectAccessible } from './a11y';
import { expect, firstPage, launchApp, test } from './fixtures';
import { startTestMailServer, type TestMailServer } from './mail-server';

const ADDRESS = 'asha@example.com';
const PASSWORD = 'abcd efgh ijkl mnop';

/** Pictures of the screen in light and dark, only when a folder is given for them. */
const shotsDir = process.env['REVIEW_SHOTS'];
async function shots(page: Page, name: string) {
  if (!shotsDir) return;
  mkdirSync(shotsDir, { recursive: true });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(shotsDir, `${name}-${colorScheme}.png`), fullPage: true });
  }
  await page.emulateMedia({ colorScheme: null, reducedMotion: null });
}

async function connectAndMakeTemplate(page: Page, mail: TestMailServer) {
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

  await page.getByRole('link', { name: 'Templates' }).click();
  await page.getByRole('button', { name: 'New template' }).first().click();
  await page.getByRole('radio', { name: /Payment reminder/ }).check();
  await page.getByRole('button', { name: 'Make template' }).click();
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
}

/** Through the steps to "Send later", with the time Postloom offers (tomorrow at 9:00). */
async function openSendLater(page: Page) {
  await page.getByRole('link', { name: 'Send emails' }).click();
  await page.getByRole('button', { name: 'Choose a file…' }).click();
  await expect(page.getByText('3 people on this list')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('combobox', { name: 'Template' }).click();
  await page.getByRole('option', { name: 'Payment reminder' }).click();
  await expect(page.getByRole('combobox', { name: 'Invoice No' })).toHaveValue('Invoice No');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('3 emails will be sent from Asha Kapoor.')).toBeVisible();
  await page.getByRole('button', { name: 'Continue without a test' }).click();
  await page.getByRole('button', { name: 'Continue' }).first().click();
  await page.getByRole('button', { name: 'Send later' }).click();
  await expect(page.getByTestId('when-result')).toContainText('It will start on');
}

test('a prepared send goes out only after a person checks and approves it', async ({
  userDataDir,
}) => {
  const mail = await startTestMailServer({ username: ADDRESS, password: PASSWORD });
  const caFile = join(userDataDir, 'test-ca.pem');
  writeFileSync(caFile, mail.caPem);
  const listFile = join(userDataDir, 'invoices.csv');
  writeFileSync(
    listFile,
    [
      'Email,First Name,Invoice No,Amount,Due Date',
      'p1@example.com,Pia,INV-1,£1,1 Oct',
      'p2@example.com,Raj,INV-2,£2,2 Oct',
      'p3@example.com,Sam,INV-3,£3,3 Oct',
    ].join('\n'),
  );
  const env = { POSTLOOM_TEST_EXTRA_CA_FILE: caFile, POSTLOOM_TEST_PICK_SPREADSHEET: listFile };
  let app = await launchApp(userDataDir, env);
  try {
    let page = await firstPage(app);
    await connectAndMakeTemplate(page, mail);
    await openSendLater(page);
    await page.getByRole('button', { name: 'Schedule this send' }).click();
    await expect(page.getByRole('button', { name: 'Cancel this send' })).toBeVisible();
    await app.close();

    // Nothing in the app prepares a send for an AI app yet: turn the scheduled one into one.
    const database = new DatabaseSync(join(userDataDir, 'postloom.sqlite'));
    database.exec(`UPDATE sends SET status = 'draft', scheduled_for = NULL,
      prepared_by_client_id = 'app-1', prepared_by_name = 'Helper',
      prepared_note = 'October reminders'`);
    database.close();

    app = await launchApp(userDataDir, env);
    page = await firstPage(app);
    await expect(page.getByText('Helper prepared a send')).toBeVisible();
    await page.getByRole('link', { name: /^Check it/ }).click();
    await expect(page.getByRole('heading', { name: 'Check this send' })).toBeVisible();
    await expect(page.getByText('p1@example.com')).toBeVisible();
    await expect(page.frameLocator('iframe').getByText('INV-1').first()).toBeVisible();
    await page.getByRole('button', { name: 'Next person' }).click();
    await expect(page.getByText('p2@example.com')).toBeVisible();
    await expectAccessible(page, 'review');
    await shots(page, 'review');

    await page.getByRole('button', { name: 'Send this email to me' }).click();
    await expect(page.getByText(/^Test sent to asha@example.com/)).toBeVisible();
    expect(mail.received.map((email) => email.to)).toEqual([[ADDRESS]]);

    await page.getByRole('button', { name: 'Send 3 emails' }).click();
    await expect(
      page.getByRole('status').filter({ hasText: /^Done! 3 emails sent\.$/ }),
    ).toBeVisible({ timeout: 40_000 });
    expect(mail.received.slice(1).map((email) => email.to[0])).toEqual([
      'p1@example.com',
      'p2@example.com',
      'p3@example.com',
    ]);
  } finally {
    await app.close();
    await mail.close();
  }
});
