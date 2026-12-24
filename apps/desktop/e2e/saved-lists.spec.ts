import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expectAccessible } from './a11y';
import { expect, firstPage, launchApp, test } from './fixtures';

test('a saved list is read again after a restart, and says when its file has gone', async ({
  userDataDir,
}) => {
  const file = join(userDataDir, 'customers.csv');
  writeFileSync(file, 'Email,First Name\np1@example.com,Pia\n');
  let app = await launchApp(userDataDir, { POSTLOOM_TEST_PICK_SPREADSHEET: file });
  try {
    let page = await firstPage(app);
    await page.getByRole('link', { name: 'Send emails' }).click();
    await page.getByRole('button', { name: 'Choose a file…' }).click();
    await page.getByRole('button', { name: 'Save this list for next time' }).click();
    await page.getByLabel('Name for this list').fill('My customers');
    await page.getByRole('button', { name: 'Save list' }).click();
    await expect(page.getByText('List saved')).toBeVisible();
    await expectAccessible(page, 'a saved list');
    await app.close();

    // Someone new is added to the spreadsheet.
    writeFileSync(file, 'Email,First Name\np1@example.com,Pia\np2@example.com,Raj\n');
    app = await launchApp(userDataDir);
    page = await firstPage(app);
    await page.getByRole('link', { name: 'Send emails' }).click();
    const use = page.getByRole('button', { name: 'Use the list My customers' });
    await use.click();
    await expect(page.getByText('2 people on this list')).toBeVisible();

    renameSync(file, join(userDataDir, 'moved.csv'));
    await use.click();
    await expect(page.getByRole('alert').getByText(/isn't where it was/)).toBeVisible();
  } finally {
    await app.close();
  }
});
