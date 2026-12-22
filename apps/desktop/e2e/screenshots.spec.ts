import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { firstPage, launchApp, test, sendWithoutWaiting } from './fixtures';
import { startTestMailServer } from './mail-server';
import { makePng } from './png';

// Not part of the regular suite: run with SCREENSHOTS=1 to refresh docs/images.
test.skip(!process.env['SCREENSHOTS'], 'screenshots only on demand');

// SCREENSHOTS_OUT and SCREENSHOTS_SIZE (e.g. 1920x1080) make the Microsoft Store
// screenshots, which must be at least 1366 × 768.
const out = process.env['SCREENSHOTS_OUT'] ?? '../../docs/images';
const [width, height] = (process.env['SCREENSHOTS_SIZE'] ?? '1280x820').split('x').map(Number) as [
  number,
  number,
];

test('capture screens for review', async ({ electronApp, page }) => {
  await electronApp.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      BrowserWindow.getAllWindows()[0]?.setSize(w, h);
    },
    [width, height] as const,
  );

  await page.getByRole('link', { name: 'Templates' }).click();
  for (const name of ['Payment reminder', 'Thank you note']) {
    await page.getByRole('button', { name: 'New template' }).first().click();
    await page.getByLabel('Name').fill(name);
    await page.getByRole('button', { name: 'Make template' }).click();
    await page.getByRole('textbox', { name: 'Template name' }).waitFor();
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Templates' })
      .click();
    await page.getByRole('button', { name: new RegExp(name) }).waitFor();
  }

  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.getByRole('link', { name: 'Home' }).click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${out}/home-${scheme}.png` });
    await page.getByRole('link', { name: 'Templates' }).click();
    await page
      .frameLocator('iframe[title="Email preview"]')
      .getByText('Dear [First Name],')
      .waitFor();
    await page.screenshot({ path: `${out}/templates-${scheme}.png` });
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${out}/settings-${scheme}.png` });
  }

  await page.emulateMedia({ colorScheme: 'light' });
  await page.getByRole('heading', { name: 'About Postloom' }).scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/settings-about-light.png` });
});

test('capture setup and senders screens', async ({ userDataDir }) => {
  const mail = await startTestMailServer({ username: 'asha@brightlane.example', password: 'pw' });
  const caFile = join(userDataDir, 'test-ca.pem');
  writeFileSync(caFile, mail.caPem);
  const logoFile = join(userDataDir, 'logo.png');
  writeFileSync(logoFile, makePng(240, 72, [14, 107, 102]));
  const app = await launchApp(userDataDir, {
    POSTLOOM_TEST_EXTRA_CA_FILE: caFile,
    POSTLOOM_TEST_PICK_IMAGE: logoFile,
  });
  const page = await firstPage(app);
  await app.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      BrowserWindow.getAllWindows()[0]?.setSize(w, h);
    },
    [width, height] as const,
  );

  await page.getByRole('button', { name: 'Connect your email' }).click();
  await page.getByRole('button', { name: "Let's start" }).click();
  await page.getByRole('radio', { name: /Gmail/ }).check();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/setup-provider-light.png` });

  await page.getByRole('radio', { name: /Something else/ }).check();
  await page.getByRole('button', { name: 'Continue with Something else' }).click();
  await page.getByLabel('Your email address').fill('asha@brightlane.example');
  await page.getByLabel(/^Password/).fill('pw');
  await page.getByLabel('Outgoing mail server (SMTP)').fill('localhost');
  await page.getByLabel('Port').fill(String(mail.port));
  await page.getByLabel('A name for this account (optional)').fill('Office mail');
  await page.getByRole('button', { name: 'Check and save' }).click();
  await page.getByLabel('Name people see').fill('Asha Kapoor');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await page.getByRole('button', { name: 'Go to Home' }).click();

  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.getByRole('link', { name: 'Home' }).click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${out}/home-checklist-${scheme}.png` });
    await page.getByRole('link', { name: 'Senders & accounts' }).click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${out}/senders-${scheme}.png` });
    // One account and one sender share a page; the account is below.
    await page.getByRole('heading', { name: 'Email account' }).scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${out}/accounts-${scheme}.png` });
  }

  // A brand look with a logo.
  await page.emulateMedia({ colorScheme: 'light' });
  await page.getByRole('link', { name: 'Senders & accounts' }).click();
  const brand = page.getByRole('region', { name: 'Brand look' });
  await brand.getByRole('button', { name: 'Add a brand look' }).click();
  await brand.getByRole('button', { name: 'Choose logo' }).click();
  await brand.getByRole('button', { name: 'Save brand look' }).click();
  await page.getByText('Brand look saved').waitFor();
  await brand.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/brand-look-light.png` });
  // Let the "saved" message go, so it isn't in the next screenshots.
  await page.getByText('Brand look saved').waitFor({ state: 'hidden', timeout: 10_000 });

  // The Write-mode editor.
  await page.emulateMedia({ colorScheme: 'light' });
  await page.getByRole('link', { name: 'Templates' }).click();
  await page.getByRole('button', { name: 'New template' }).first().click();
  await page.getByRole('radio', { name: /Payment reminder/ }).check();
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${out}/new-template-light.png` });
  await page.getByRole('button', { name: 'Make template' }).click();
  await page.getByRole('combobox', { name: 'From' }).click();
  await page.getByRole('option', { name: /Asha Kapoor/ }).click();
  await page.getByRole('button', { name: 'Insert detail in the subject' }).click();
  await page.getByRole('menuitem', { name: 'First Name' }).click();
  await page.getByTestId('save-status').filter({ hasText: 'Saved' }).waitFor();
  await page.waitForTimeout(600);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${out}/editor-${scheme}.png` });
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.getByRole('button', { name: 'Preview' }).click();
  await page.frameLocator('iframe[title="Email preview"]').getByText('Pay now').waitFor();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${out}/editor-preview-light.png` });

  // Design mode with columns and a show-only-if part, then example details.
  await page.keyboard.press('Escape');
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Templates' })
    .click();
  await page.getByRole('button', { name: 'New template' }).first().click();
  await page.getByRole('radio', { name: /Newsletter/ }).check();
  await page.getByRole('button', { name: 'Make template' }).click();
  await page.getByRole('button', { name: 'Switch to Design' }).click();
  const letter = page.getByRole('textbox', { name: 'Email text' });
  await letter.locator(':scope > p').first().click();
  await page.getByRole('button', { name: 'Add block' }).click();
  await page.getByRole('menuitem', { name: 'Two columns' }).click();
  await letter.locator('.pl-column').nth(0).click();
  await page.keyboard.type('Open Monday to Saturday, 9 to 6');
  await letter.locator('.pl-column').nth(1).click();
  await page.keyboard.type('12 High Street, Pune');
  await letter.locator(':scope > p').last().click();
  await page.getByRole('button', { name: 'Add block' }).click();
  await page.getByRole('menuitem', { name: 'Show only if…' }).click();
  await page.getByRole('combobox', { name: /^Detail/ }).fill('Discount');
  await page.getByRole('button', { name: 'Add part' }).click();
  await letter.locator('[data-conditional] p').click();
  await page.keyboard.type('Your discount this month: ');
  await page.getByTestId('save-status').filter({ hasText: 'Saved' }).waitFor();
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}/design-mode-light.png` });

  await page.getByRole('button', { name: 'Preview' }).click();
  await page.getByLabel('First Name').fill('Rahul');
  await page.getByLabel('Discount').fill('10%');
  await page
    .frameLocator('iframe[title="Email preview"]')
    .getByText('Your discount this month:')
    .waitFor();
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${out}/preview-examples-light.png` });

  // A table pasted from Excel, then formatted.
  await page.keyboard.press('Escape');
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Templates' })
    .click();
  await page.getByRole('button', { name: 'New template' }).first().click();
  await page.getByLabel('Name').fill('Quarterly statement');
  await page.getByRole('button', { name: 'Make template' }).click();
  const statement = page.getByRole('textbox', { name: 'Email text' });
  await statement.locator('p').nth(1).click();
  await page.keyboard.press('End');
  await statement.evaluate((element) => {
    const clipboard = new DataTransfer();
    clipboard.setData(
      'text/html',
      '<table><tr><td>Invoice</td><td>Due</td><td>Amount</td></tr>' +
        '<tr><td>INV-1001</td><td>1 October</td><td>₹12,400</td></tr>' +
        '<tr><td>INV-1002</td><td>15 October</td><td>₹8,150</td></tr>' +
        '<tr><td>Total</td><td></td><td>₹20,550</td></tr></table>',
    );
    element.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true }),
    );
  });
  const pasted = statement.locator('table');
  await pasted.locator('td').first().click();
  await page.getByRole('button', { name: 'Header row' }).click();
  // Amounts on the right.
  await pasted.locator('tr').nth(1).locator('td').nth(2).click();
  await pasted
    .locator('tr')
    .nth(3)
    .locator('td')
    .nth(2)
    .click({ modifiers: ['Shift'] });
  await page.getByRole('button', { name: 'Align right' }).click();
  await page.getByRole('button', { name: 'Format table' }).click();
  await page.getByText('Grid', { exact: true }).click();
  await page.getByLabel('Header row colour').fill('#2F5D8C');
  await page.getByLabel('Line colour').fill('#C9D6E5');
  await page.getByText('Lines', { exact: true }).click();
  await page.getByText('Switched to Design mode, where the table tools are.').waitFor({
    state: 'hidden',
    timeout: 10_000,
  });
  await page.getByTestId('save-status').filter({ hasText: 'Saved' }).waitFor({ timeout: 10_000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}/table-format-light.png` });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Preview' }).click();
  await page.frameLocator('iframe[title="Email preview"]').getByText('₹20,550').waitFor();
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${out}/table-preview-light.png` });

  await app.close();
  await mail.close();
});

test('capture the send wizard', async ({ userDataDir }) => {
  const mail = await startTestMailServer(
    { username: 'asha@brightlane.example', password: 'pw' },
    { acceptDelayMs: 1_500, rejectRecipients: ['lena@example.com'] },
  );
  const caFile = join(userDataDir, 'test-ca.pem');
  writeFileSync(caFile, mail.caPem);
  const listFile = join(userDataDir, 'October invoices.csv');
  writeFileSync(
    listFile,
    [
      'Email,First Name,Invoice No,Amount,Due Date,Send?',
      'rahul.mehta@example.com,Rahul,INV-1001,"₹12,400",1 October,yes',
      'priya@example.com,Priya,INV-1002,"₹8,150",2 October,yes',
      'sam.okafor@example,Sam,INV-1003,"₹2,300",3 October,yes',
      'lena@example.com,Lena,INV-1004,,4 October,yes',
      'priya@example.com,Priya,INV-1005,"₹950",5 October,yes',
      'tom@example.com,Tom,INV-1006,"₹4,000",6 October,no',
      'meera.iyer@example.com,Meera,INV-1007,"₹15,750",7 October,yes',
    ].join('\n'),
  );
  const app = await launchApp(userDataDir, {
    POSTLOOM_TEST_EXTRA_CA_FILE: caFile,
    POSTLOOM_TEST_PICK_SPREADSHEET: listFile,
  });
  const page = await firstPage(app);
  await app.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      BrowserWindow.getAllWindows()[0]?.setSize(w, h);
    },
    [width, height] as const,
  );
  await sendWithoutWaiting(page);

  await page.getByRole('button', { name: 'Connect your email' }).click();
  await page.getByRole('button', { name: "Let's start" }).click();
  await page.getByRole('radio', { name: /Something else/ }).check();
  await page.getByRole('button', { name: 'Continue with Something else' }).click();
  await page.getByLabel('Your email address').fill('asha@brightlane.example');
  await page.getByLabel(/^Password/).fill('pw');
  await page.getByLabel('Outgoing mail server (SMTP)').fill('localhost');
  await page.getByLabel('Port').fill(String(mail.port));
  await page.getByLabel('A name for this account (optional)').fill('Office mail');
  await page.getByRole('button', { name: 'Check and save' }).click();
  await page.getByLabel('Name people see').fill('Asha Kapoor');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await page.getByRole('button', { name: 'Go to Home' }).click();

  await page.getByRole('link', { name: 'Templates' }).click();
  await page.getByRole('button', { name: 'New template' }).first().click();
  await page.getByRole('radio', { name: /Payment reminder/ }).check();
  await page.getByRole('button', { name: 'Make template' }).click();
  await page.getByTestId('save-status').filter({ hasText: 'Saved' }).waitFor();

  await page.getByRole('link', { name: 'Send emails' }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/send-empty-light.png` });
  await page.getByRole('button', { name: 'Choose a file…' }).click();
  await page.getByText('7 people on this list').waitFor();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/send-list-light.png` });

  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('combobox', { name: 'Template' }).click();
  await page.getByRole('option', { name: 'Payment reminder' }).click();
  await page.getByRole('combobox', { name: 'Invoice No' }).waitFor();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/send-template-light.png` });

  await page.getByRole('button', { name: 'Continue' }).click();
  await page
    .frameLocator('iframe[title="Email preview"]')
    .getByText(/INV-1001/)
    .waitFor();
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${out}/send-check-${scheme}.png` });
  }

  // Leave out the bad address, skip the test, and send.
  await page.emulateMedia({ colorScheme: 'light' });
  const mustFix = page.getByRole('region', { name: 'Must fix before sending' });
  await mustFix.getByRole('button', { name: 'Leave these rows out' }).click();
  await page.getByRole('button', { name: 'Continue without a test' }).click();
  await page.getByRole('button', { name: 'Continue' }).first().click();
  await page.getByRole('button', { name: 'Send now' }).waitFor();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/send-confirm-light.png` });
  await page.getByRole('button', { name: 'Send now' }).click();
  await page.getByTestId('count-sent').filter({ hasText: '1' }).waitFor({ timeout: 20_000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/send-progress-light.png` });
  await page
    .getByRole('status')
    .filter({ hasText: /^Done!/ })
    .waitFor({ timeout: 60_000 });
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${out}/send-done-${scheme}.png` });
  }

  // History keeps every send.
  await page.getByRole('link', { name: 'History' }).click();
  await page.getByRole('table', { name: 'Sends' }).waitFor();
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${out}/history-${scheme}.png` });
  }

  await app.close();
  await mail.close();
});

test('capture the "Do not email" list', async ({ electronApp, page }) => {
  await electronApp.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      BrowserWindow.getAllWindows()[0]?.setSize(w, h);
    },
    [width, height] as const,
  );
  await page.evaluate(async () => {
    const add = (text: string, reason?: string) =>
      window.postloom.doNotEmail.add({ text, ...(reason && { reason }) });
    await add('old.supplier@example.org, accounts@closed-shop.example', "Address doesn't work");
    await add('rahul.mehta@example.com', 'Asked to stop');
    await add('priya.nair@example.in');
    await add('Meera Joshi <meera@example.co.in>', 'Moved to another company');
  });

  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate(() => {
      window.location.hash = '#/settings/do-not-email';
    });
    await page.getByRole('table', { name: '“Do not email” list' }).waitFor();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${out}/do-not-email-${scheme}.png` });
  }

  // After pasting several at once: what was added, there already, or not an address.
  await page.emulateMedia({ colorScheme: 'light' });
  await page
    .getByRole('textbox', { name: 'Email addresses' })
    .fill('Dev Patel <dev@example.com>; rahul.mehta@example.com, sara@example.net\nnot-an-address');
  await page.getByRole('button', { name: 'Add to the list' }).click();
  await page.getByText('2 addresses added to the list.').waitFor();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/do-not-email-added-light.png` });
});
