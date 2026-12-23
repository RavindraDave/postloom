import type { Page } from '@playwright/test';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expectAccessible } from './a11y';
import { expect, firstPage, launchApp, test, sendWithoutWaiting } from './fixtures';
import { startTestMailServer, type TestMailServer } from './mail-server';

const ADDRESS = 'asha@example.com';
const PASSWORD = 'abcd efgh ijkl mnop';

const LIST = [
  'Email,First Name,Invoice No,Amount,Due Date',
  'p1@example.com,Pia,INV-1,£1,1 Oct',
  'p2@example.com,Raj,INV-2,£2,2 Oct',
  'p3@example.com,Sam,INV-3,£3,3 Oct',
  'nobody@example.com,Nobody,INV-4,£4,4 Oct',
  'p5@example.com,Tia,INV-5,£5,5 Oct',
].join('\n');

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

const mainNav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const listTable = (page: Page) => page.getByRole('table', { name: '“Do not email” list' });
const count = (page: Page) => page.getByTestId('do-not-email-count');

async function openList(page: Page) {
  await mainNav(page).getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('link', { name: 'Open the list' }).click();
  await expect(page.getByRole('heading', { level: 1, name: '“Do not email” list' })).toBeVisible();
}

test('someone on the "Do not email" list is left out of a send, also when added part-way', async ({
  userDataDir,
}) => {
  const mail = await startTestMailServer(
    { username: ADDRESS, password: PASSWORD },
    { acceptDelayMs: 1_500, rejectRecipients: ['nobody@example.com'] },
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
  await connectAndMakeTemplate(page, mail);

  // The list starts empty, and is reached from Settings (which stays lit in the sidebar).
  await openList(page);
  await expect(page.getByText('Nobody is on the list yet')).toBeVisible();
  await expect(mainNav(page).getByRole('link', { name: 'Settings' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expectAccessible(page, 'the empty "Do not email" list');

  // Add someone with the keyboard alone: pasted the way an email program copies
  // people, in capitals, next to something that isn't an address.
  const box = page.getByRole('textbox', { name: 'Email addresses' });
  await box.focus();
  await page.keyboard.insertText('Raj Shah <P2@Example.com>; not-an-address');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('textbox', { name: 'Why (optional)' })).toBeFocused();
  await page.keyboard.type('Asked to stop');
  await page.keyboard.press('Enter');
  await expect(page.getByText('1 address added to the list.')).toBeVisible();
  await expect(
    page.getByText("1 wasn't an email address, so it wasn't added: not-an-address"),
  ).toBeVisible();
  await expect(listTable(page)).toContainText('p2@example.com');
  await expect(listTable(page)).toContainText('Asked to stop');
  await expect(count(page)).toHaveText('1 address is on the list.');
  // What still needs fixing stays in the box.
  await expect(box).toHaveValue('not-an-address');
  await expectAccessible(page, 'the "Do not email" list with someone on it');

  // Sending: the Check step says who is left out, and nothing goes to them.
  await mainNav(page).getByRole('link', { name: 'Send emails' }).click();
  await page.getByRole('button', { name: 'Choose a file…' }).click();
  await expect(page.getByText('5 people on this list')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('combobox', { name: 'Template' }).click();
  await page.getByRole('option', { name: 'Payment reminder' }).click();
  await expect(page.getByRole('combobox', { name: 'Invoice No' })).toHaveValue('Invoice No');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(
    page.getByText('1 person is on your “Do not email” list and will be left out.'),
  ).toBeVisible();
  await expect(page.getByText('4 emails will be sent from Asha Kapoor.')).toBeVisible();
  await page.getByRole('button', { name: 'Continue without a test' }).click();
  await page.getByRole('button', { name: 'Continue' }).first().click();
  await page.getByRole('button', { name: 'Send now' }).click();

  // Pause after the first email, and add someone who hasn't had theirs yet.
  await expect(page.getByTestId('count-sent')).toHaveText('1', { timeout: 20_000 });
  await page.getByRole('button', { name: 'Pause' }).click();
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: 'Paused. Nothing more is sent until you carry on.' }),
  ).toBeVisible({ timeout: 20_000 });
  await page.getByRole('searchbox', { name: 'Part of their email address' }).fill('P5@');
  const found = page.getByRole('table', { name: 'People found in this send' });
  await expect(found).toContainText('p5@example.com');
  await expect(found).toContainText('Not sent yet');
  await found.getByRole('button', { name: "Don't email again: p5@example.com" }).click();
  const ask = page.getByRole('dialog', { name: 'Stop emailing this person?' });
  await expect(ask).toContainText('never send to them again');
  await expectAccessible(page, 'the "Don\'t email again" question');
  await snap(page, 'send-dont-email-again');
  await ask.getByRole('button', { name: "Don't email again" }).click();
  await expect(ask).toBeHidden();
  await expect(found).toContainText('On your “Do not email” list');
  await expectAccessible(page, 'a paused send with someone found in it');
  await snap(page, 'send-find-someone');

  // Carry on: p5 gets nothing, and the refused address fails.
  await page.getByRole('button', { name: 'Carry on sending' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: /^Done! \d emails? sent\.$/ }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('count-sent')).toHaveText('2');
  await expect(page.getByTestId('count-failed')).toHaveText('1');
  await expect(page.getByTestId('count-left-out')).toHaveText('2');
  const notEmailed = page.getByRole('table', { name: 'People not emailed' });
  await expect(notEmailed.getByRole('row').filter({ hasText: 'p2@example.com' })).toContainText(
    'On your “Do not email” list.',
  );
  await expect(notEmailed.getByRole('row').filter({ hasText: 'p5@example.com' })).toContainText(
    'On your “Do not email” list.',
  );
  expect(mail.received.map((email) => email.to[0]).sort()).toEqual([
    'p1@example.com',
    'p3@example.com',
  ]);

  // The address that doesn't work goes on the list from the results; trying
  // the failed ones again then leaves it out instead of trying it.
  await notEmailed.getByRole('button', { name: "Don't email again: nobody@example.com" }).click();
  await ask.getByRole('textbox', { name: 'Why (optional)' }).fill("Address doesn't work");
  await ask.getByRole('button', { name: "Don't email again" }).click();
  await expect(ask).toBeHidden();
  await expect(notEmailed.getByRole('row').filter({ hasText: 'nobody@example.com' })).toContainText(
    'On your “Do not email” list',
  );
  await expectAccessible(page, 'a finished send with people added to the list');
  await snap(page, 'send-results-do-not-email');
  await page.getByRole('button', { name: 'Try the failed ones again (1)' }).click();
  await expect(page.getByTestId('count-left-out')).toHaveText('3', { timeout: 20_000 });
  await expect(page.getByTestId('count-failed')).toHaveText('0');
  await expect(page.getByRole('status').filter({ hasText: /^Done! 2 emails sent\.$/ })).toBeVisible(
    { timeout: 20_000 },
  );
  expect(mail.received).toHaveLength(2);

  // Back on the list: all three, searchable; taking someone off asks first.
  await openList(page);
  await expect(count(page)).toHaveText('3 addresses are on the list.');
  await page.getByRole('searchbox', { name: 'Search the list' }).fill('doesn');
  await expect(listTable(page).getByRole('row')).toHaveCount(2);
  await expect(listTable(page)).toContainText('nobody@example.com');
  await page.getByRole('searchbox', { name: 'Search the list' }).fill('');
  await expect(listTable(page).getByRole('row')).toHaveCount(4);

  await page.getByRole('button', { name: 'Take off the list: p2@example.com' }).click();
  const confirm = page.getByRole('dialog', { name: 'Take this person off the list?' });
  await expect(confirm).toContainText('Postloom will be able to email p2@example.com again');
  await expectAccessible(page, 'the "Take off the list" question');
  await confirm.getByRole('button', { name: 'Take off the list' }).click();
  await expect(
    page.getByText('p2@example.com was taken off the list. Postloom can email them again.'),
  ).toBeVisible();
  await expect(count(page)).toHaveText('2 addresses are on the list.');
  await expect(listTable(page)).not.toContainText('p2@example.com');

  // A test email to someone on the list is refused, in plain words.
  const refused = await page.evaluate(async () => {
    const accounts = await window.postloom.accounts.list();
    if (!accounts.ok) throw new Error('No accounts');
    return window.postloom.accounts.sendTestEmail({
      id: accounts.data[0]?.id ?? '',
      to: 'P5@example.com',
    });
  });
  expect(refused).toMatchObject({ ok: false, error: { messageKey: 'errors.onDoNotEmailList' } });
  expect(mail.received).toHaveLength(2);

  await app.close();
  await mail.close();
});

test("the Check step names addresses on the list that a row's email goes without", async ({
  userDataDir,
}) => {
  const mail = await startTestMailServer({ username: ADDRESS, password: PASSWORD });
  const caFile = join(userDataDir, 'test-ca.pem');
  writeFileSync(caFile, mail.caPem);
  const listFile = join(userDataDir, 'invoices.csv');
  writeFileSync(
    listFile,
    [
      'Email,Cc,Bcc,First Name,Invoice No,Amount,Due Date',
      'p1@example.com; old@example.com,boss@example.com,,Pia,INV-1,£1,1 Oct',
      'p2@example.com,,Audit@Example.com,Raj,INV-2,£2,2 Oct',
      'old@example.com,p9@example.com,,Old,INV-3,£3,3 Oct',
      'p4@example.com,keep@example.com,,Sam,INV-4,£4,4 Oct',
    ].join('\n'),
  );
  const app = await launchApp(userDataDir, {
    POSTLOOM_TEST_EXTRA_CA_FILE: caFile,
    POSTLOOM_TEST_PICK_SPREADSHEET: listFile,
  });
  const page = await firstPage(app);
  await sendWithoutWaiting(page);
  await connectAndMakeTemplate(page, mail);

  await openList(page);
  await page
    .getByRole('textbox', { name: 'Email addresses' })
    .fill('old@example.com, boss@example.com, audit@example.com');
  await page.getByRole('button', { name: 'Add to the list' }).click();
  await expect(page.getByText('3 addresses added to the list.')).toBeVisible();

  await mainNav(page).getByRole('link', { name: 'Send emails' }).click();
  await page.getByRole('button', { name: 'Choose a file…' }).click();
  await expect(page.getByText('4 people on this list')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('combobox', { name: 'Template' }).click();
  await page.getByRole('option', { name: 'Payment reminder' }).click();
  await expect(page.getByRole('combobox', { name: 'Invoice No' })).toHaveValue('Invoice No');
  await page.getByRole('button', { name: 'Continue' }).click();

  // Worth a look, with the address each row goes without; nothing must be fixed.
  const worth = page.getByRole('region', { name: 'Worth a look' });
  const note = worth.locator('[data-problem="doNotEmailSome"]');
  await expect(note).toContainText(
    '2 rows have an address on your “Do not email” list. Their emails go without those addresses.',
  );
  await expect(note.getByRole('listitem')).toHaveText([
    'Row 2: not sent to old@example.com, boss@example.com',
    'Row 3: not sent to audit@example.com',
  ]);
  await expect(page.getByRole('region', { name: 'Must fix before sending' })).toHaveCount(0);
  // The row whose only "To" address is listed is left out whole, as before.
  await expect(
    page.getByText('1 person is on your “Do not email” list and will be left out.'),
  ).toBeVisible();
  await expect(page.getByText('3 emails will be sent from Asha Kapoor.')).toBeVisible();
  // The preview of the first person's email shows who it will really go to.
  await expect(page.getByText('p1@example.com', { exact: true })).toBeVisible();
  await expect(page.getByText('p1@example.com, old@example.com')).toHaveCount(0);
  await expect(page.getByText('boss@example.com', { exact: true })).toHaveCount(0);
  await expectAccessible(page, 'the Check step with addresses left off');
  await note.scrollIntoViewIfNeeded();
  await snap(page, 'check-do-not-email-some');
  const out = process.env['SCREENSHOTS_OUT'];
  if (out) await worth.screenshot({ path: join(out, 'check-do-not-email-some-panel.png') });

  // It doesn't stop the send, and the emails go exactly as the Check said.
  await page.getByRole('button', { name: 'Continue without a test' }).click();
  await page.getByRole('button', { name: 'Continue' }).first().click();
  await page.getByRole('button', { name: 'Send now' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Done! 3 emails sent.' })).toBeVisible({
    timeout: 30_000,
  });
  const got = mail.received.map((email) => [...email.to].sort().join(' ')).sort();
  expect(got).toEqual(['keep@example.com p4@example.com', 'p1@example.com', 'p2@example.com']);

  await app.close();
  await mail.close();
});

test('the list survives a restart, and nothing of it is written to the diagnostics file', async ({
  userDataDir,
}) => {
  const savedTo = join(userDataDir, 'diagnostics.json');
  const env = { POSTLOOM_TEST_SAVE_FILE: savedTo };
  let app = await launchApp(userDataDir, env);
  let page = await firstPage(app);
  await openList(page);
  await page
    .getByRole('textbox', { name: 'Email addresses' })
    .fill('private.person@example.com\nsecond@example.org, third@example.net');
  await page.getByRole('button', { name: 'Add to the list' }).click();
  await expect(page.getByText('3 addresses added to the list.')).toBeVisible();
  await app.close();

  app = await launchApp(userDataDir, env);
  page = await firstPage(app);
  await mainNav(page).getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByText('3 addresses are on the list.')).toBeVisible();

  await mainNav(page).getByRole('link', { name: 'Help', exact: true }).click();
  await page.getByRole('button', { name: 'Export diagnostics' }).click();
  await expect(page.getByText(/Saved as/)).toBeVisible();
  const diagnostics = readFileSync(savedTo, 'utf8');
  expect((JSON.parse(diagnostics) as { doNotEmail: unknown }).doNotEmail).toEqual({ count: 3 });
  await app.close();

  // The addresses are in Postloom's own data (and its backups) and nowhere else:
  // not in the diagnostics file, a log, or any other file the app wrote.
  const leaked = readdirSync(userDataDir, { recursive: true, encoding: 'utf8' })
    .map((name) => join(userDataDir, name))
    .filter((file) => statSync(file).isFile() && !/\.sqlite(-wal|-shm)?$/.test(file))
    .filter((file) =>
      /private\.person|second@example|third@example/.test(readFileSync(file, 'latin1')),
    );
  expect(leaked).toEqual([]);
});
