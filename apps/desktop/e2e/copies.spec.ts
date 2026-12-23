import type { Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expectAccessible } from './a11y';
import { expect, firstPage, launchApp, test, sendWithoutWaiting } from './fixtures';
import { startTestMailServer, type TestMailServer } from './mail-server';

const ADDRESS = 'asha@example.com';
const PASSWORD = 'abcd efgh ijkl mnop';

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

test('people a sender always copies in are in the check and get every email', async ({
  userDataDir,
}) => {
  const mail = await startTestMailServer({ username: ADDRESS, password: PASSWORD });
  const caFile = join(userDataDir, 'test-ca.pem');
  writeFileSync(caFile, mail.caPem);
  const listFile = join(userDataDir, 'invoices.csv');
  writeFileSync(
    listFile,
    'Email,First Name,Invoice No,Amount,Due Date\np1@example.com,Pia,INV-1,£1,1 Oct\n',
  );
  const app = await launchApp(userDataDir, {
    POSTLOOM_TEST_EXTRA_CA_FILE: caFile,
    POSTLOOM_TEST_PICK_SPREADSHEET: listFile,
  });
  try {
    const page = await firstPage(app);
    await sendWithoutWaiting(page);
    await connectAndMakeTemplate(page, mail);

    await page.getByRole('link', { name: 'Senders & accounts' }).click();
    await page.getByLabel(/^Always copy in \(Cc/).fill('boss@example.com');
    await page.getByLabel(/^Always copy in secretly/).fill('records@example.com');
    await page.getByRole('button', { name: 'Save changes' }).first().click();
    await expect(page.getByText('Saved', { exact: false }).first()).toBeVisible();
    await expectAccessible(page, 'a sender with copies');

    await page.getByRole('link', { name: 'Send emails' }).click();
    await page.getByRole('button', { name: 'Choose a file…' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('combobox', { name: 'Template' }).click();
    await page.getByRole('option', { name: 'Payment reminder' }).click();
    await expect(page.getByRole('combobox', { name: 'Invoice No' })).toHaveValue('Invoice No');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText('boss@example.com')).toBeVisible();
    await expect(page.getByText('records@example.com')).toBeVisible();
    await page.getByRole('button', { name: 'Continue without a test' }).click();
    await page.getByRole('button', { name: 'Continue' }).first().click();
    await page.getByRole('button', { name: 'Send now' }).click();

    // Finished, not just received: closing part-way asks whether to stop.
    await expect(page.getByRole('status').filter({ hasText: 'Done! 1 email sent.' })).toBeVisible({
      timeout: 20_000,
    });
    expect(mail.received).toHaveLength(1);
    expect(mail.received[0]?.to).toEqual([
      'p1@example.com',
      'boss@example.com',
      'records@example.com',
    ]);
    // The person emailed can see the Cc, never the Bcc.
    expect(mail.received[0]?.raw).toMatch(/^Cc: boss@example\.com/m);
    expect(mail.received[0]?.raw).not.toContain('records@example.com');
  } finally {
    await app.close();
    await mail.close();
  }
});
