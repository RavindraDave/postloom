import type { Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expectAccessible } from './a11y';
import { expect, firstPage, launchApp, sendWithoutWaiting, test } from './fixtures';
import { startTestMailServer, type TestMailServer } from './mail-server';

/**
 * Refusals from an email provider, said in plain words: when connecting an
 * account, and during a send (where the provider's own limit pauses the send
 * instead of failing everyone left on the list).
 */

const ADDRESS = 'asha@example.com';
const PASSWORD = 'abcd efgh ijkl mnop';

const LIST = [
  'Email,First Name,Invoice No,Amount,Due Date',
  'p1@example.com,Pia,INV-1,£1,1 Oct',
  'gone@example.com,Gus,INV-2,£2,2 Oct',
  'p3@example.com,Sam,INV-3,£3,3 Oct',
  'p4@example.com,Tia,INV-4,£4,4 Oct',
  'p5@example.com,Uma,INV-5,£5,5 Oct',
].join('\n');

async function fillInAccount(page: Page, mail: TestMailServer) {
  await page.getByRole('button', { name: 'Connect your email' }).click();
  await page.getByRole('button', { name: "Let's start" }).click();
  await page.getByRole('radio', { name: /Something else/ }).check();
  await page.getByRole('button', { name: 'Continue with Something else' }).click();
  await page.getByLabel('Your email address').fill(ADDRESS);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Outgoing mail server (SMTP)').fill('localhost');
  await page.getByLabel('Port').fill(String(mail.port));
  await page.getByRole('button', { name: 'Check and save' }).click();
}

async function finishSetupAndMakeTemplate(page: Page) {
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

async function startSend(page: Page) {
  await page.getByRole('link', { name: 'Send emails' }).click();
  await page.getByRole('button', { name: 'Choose a file…' }).click();
  await expect(page.getByText('5 people on this list')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('combobox', { name: 'Template' }).click();
  await page.getByRole('option', { name: 'Payment reminder' }).click();
  await expect(page.getByRole('combobox', { name: 'Invoice No' })).toHaveValue('Invoice No');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('5 emails will be sent from Asha Kapoor.')).toBeVisible();
  await page.getByRole('button', { name: 'Continue without a test' }).click();
  await page.getByRole('button', { name: 'Continue' }).first().click();
  await page.getByRole('button', { name: 'Send now' }).click();
}

test('says in plain words that sending from apps is switched off, when connecting', async ({
  userDataDir,
}) => {
  // What Microsoft answers when SMTP sending is off for the mailbox: the password is right.
  const mail = await startTestMailServer(
    { username: ADDRESS, password: PASSWORD },
    {
      refuseSignIn: {
        status: 535,
        text: '5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Mailbox.',
      },
    },
  );
  const caFile = join(userDataDir, 'test-ca.pem');
  writeFileSync(caFile, mail.caPem);
  const app = await launchApp(userDataDir, { POSTLOOM_TEST_EXTRA_CA_FILE: caFile });
  const page = await firstPage(app);

  await fillInAccount(page, mail);
  await expect(
    page.getByText(/Your email provider has switched off sending from apps like Postloom/),
  ).toBeVisible();
  // Not the password message, and never the server's own words.
  await expect(page.getByText(/didn't accept the password/)).toBeHidden();
  await expect(page.getByText(/SmtpClientAuthentication|5\.7\.139/)).toBeHidden();
  await expectAccessible(page, 'a refused connection');

  await app.close();
  await mail.close();
});

test("pauses at the provider's own daily limit, fails nobody, and carries on without sending twice", async ({
  userDataDir,
}) => {
  const mail = await startTestMailServer(
    { username: ADDRESS, password: PASSWORD },
    {
      // Gmail's answer once its daily limit is used up; here after two emails.
      limit: { after: 2, status: 550, text: '5.4.5 Daily user sending limit exceeded.' },
      refuseRecipients: {
        'gone@example.com': {
          status: 550,
          text: '5.1.1 The email account that you tried to reach does not exist.',
        },
      },
    },
  );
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
  await fillInAccount(page, mail);
  await finishSetupAndMakeTemplate(page);
  await startSend(page);

  // Two emails go, one address doesn't exist, then the provider says "limit reached".
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: /Paused: your email provider says you've reached its own sending limit/ }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('count-sent')).toHaveText('2');
  // Only the address that doesn't exist failed; the two after the limit are still waiting.
  await expect(page.getByTestId('count-failed')).toHaveText('1');
  await expect(page.getByTestId('count-left')).toHaveText('2');
  await expect(page.getByRole('table', { name: 'People not emailed' })).toContainText(
    "The address doesn't exist or can't receive email.",
  );
  await expect(page.getByRole('table', { name: 'People not emailed' })).not.toContainText(
    'p4@example.com',
  );
  await expectAccessible(page, "a send paused at the provider's limit");

  // Still over the limit: carrying on pauses again, and still nobody new is failed.
  const refusedBefore = mail.limitRefusals();
  await page.getByRole('button', { name: 'Carry on sending' }).click();
  // The button stays for a moment after the click, so wait for the provider to
  // refuse again first: lifting the limit any sooner would let this try through.
  await expect.poll(() => mail.limitRefusals(), { timeout: 20_000 }).toBeGreaterThan(refusedBefore);
  await expect(page.getByRole('button', { name: 'Carry on sending' })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByTestId('count-failed')).toHaveText('1');
  await expect(page.getByTestId('count-left')).toHaveText('2');
  expect(mail.received).toHaveLength(2);

  // The next day the limit has reset.
  mail.liftLimit();
  await page.getByRole('button', { name: 'Carry on sending' }).click();
  await expect(page.getByRole('status').filter({ hasText: /^Done! 4 emails sent\.$/ })).toBeVisible(
    { timeout: 30_000 },
  );
  await expect(page.getByTestId('count-failed')).toHaveText('1');

  // Everyone who exists got exactly one email.
  expect(mail.received.map((email) => email.to[0]).sort()).toEqual([
    'p1@example.com',
    'p3@example.com',
    'p4@example.com',
    'p5@example.com',
  ]);

  await app.close();
  await mail.close();
});
