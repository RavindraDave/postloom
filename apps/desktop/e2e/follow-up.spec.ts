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

test('a follow-up goes to everyone who got the first email, less who replied', async ({
  userDataDir,
}) => {
  const mail = await startTestMailServer({ username: ADDRESS, password: PASSWORD });
  const caFile = join(userDataDir, 'test-ca.pem');
  writeFileSync(caFile, mail.caPem);
  const listFile = join(userDataDir, 'invoices.csv');
  writeFileSync(
    listFile,
    [
      'Email,First Name,Invoice No,Amount,Due Date,Send?',
      'p1@example.com,Pia,INV-1,£1,1 Oct,yes',
      'p2@example.com,Raj,INV-2,£2,2 Oct,yes',
      'p3@example.com,Sam,INV-3,£3,3 Oct,no',
      'p1@example.com; p2@example.com,Both,INV-4,£4,4 Oct,yes',
      '',
    ].join('\n'),
  );
  const app = await launchApp(userDataDir, {
    POSTLOOM_TEST_EXTRA_CA_FILE: caFile,
    POSTLOOM_TEST_PICK_SPREADSHEET: listFile,
  });
  try {
    const page = await firstPage(app);
    await sendWithoutWaiting(page);
    await connectAndMakeTemplate(page, mail);
    /** From picking the template to the end of the send. */
    const sendIt = async (done: string) => {
      await page.getByRole('button', { name: 'Continue' }).click();
      await page.getByRole('combobox', { name: 'Template' }).click();
      await page.getByRole('option', { name: 'Payment reminder' }).click();
      await expect(page.getByRole('combobox', { name: 'Invoice No' })).toHaveValue('Invoice No');
      await page.getByRole('button', { name: 'Continue' }).click();
      await page.getByRole('button', { name: 'Continue without a test' }).click();
      await page.getByRole('button', { name: 'Continue' }).first().click();
      await page.getByRole('button', { name: 'Send now' }).click();
      await expect(page.getByRole('status').filter({ hasText: done })).toBeVisible({
        timeout: 20_000,
      });
    };

    await page.getByRole('link', { name: 'Send emails' }).click();
    await page.getByRole('button', { name: 'Choose a file…' }).click();
    await sendIt('Done! 3 emails sent.');

    await page.getByRole('link', { name: 'Send a follow-up' }).click();
    await expect(page.getByText('2 of 2 will get the follow-up')).toBeVisible();
    await expectAccessible(page, 'a follow-up');
    // Pia replied; they also shared a row with Raj, who still gets that one.
    await page.getByRole('checkbox', { name: 'p1@example.com' }).uncheck();
    await expect(page.getByText('1 of 2 will get the follow-up')).toBeVisible();
    await sendIt('Done! 2 emails sent.');
    expect(mail.received.map((email) => email.to)).toEqual([
      ['p1@example.com'],
      ['p2@example.com'],
      ['p1@example.com', 'p2@example.com'],
      ['p2@example.com'],
      ['p2@example.com'],
    ]);
    expect(mail.received[3]?.raw).toContain('INV-2');
    expect(mail.received[4]?.raw).not.toContain('p1@example.com');
  } finally {
    await app.close();
    await mail.close();
  }
});
