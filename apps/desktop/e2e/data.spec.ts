import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appVersion, expect, firstPage, launchApp, launchArgs, launchEnv, test } from './fixtures';

test('a second copy closes without touching the data of the first', async ({ userDataDir }) => {
  const app = await launchApp(userDataDir);
  await firstPage(app);
  const electronPath = await app.evaluate(() => process.execPath);
  // The first thing starting up does with the data is look for a backup to restore.
  const pending = join(userDataDir, 'restore-pending.json');
  writeFileSync(pending, JSON.stringify({ fileName: 'none.sqlite' }));

  const second = spawn(electronPath, launchArgs(), {
    env: launchEnv(userDataDir),
    stdio: 'ignore',
  });
  await new Promise((resolve, reject) => {
    second.once('exit', resolve);
    second.once('error', reject);
  });
  expect(existsSync(pending)).toBe(true);
  await app.close();
});

test('backs up on request and keeps History and sending settings after a restart', async ({
  userDataDir,
}) => {
  let app = await launchApp(userDataDir);
  let page = await firstPage(app);
  await page.getByRole('link', { name: 'Settings' }).click();

  const backups = page.getByRole('table', { name: 'Backups' });
  // The daily backup is taken when Postloom opens.
  await expect(backups.getByText('Daily')).toBeVisible();
  await page.getByRole('button', { name: 'Back up now' }).click();
  await expect(page.getByText('Backup saved.')).toBeVisible();
  await expect(backups.getByText('You made it')).toBeVisible();

  const keepFor = page.getByRole('combobox', { name: /Keep sends in History for/ });
  await keepFor.click();
  // Says whether the list never opened, or opened without its choices.
  await expect(keepFor).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('option', { name: '1 year' }).click();
  await expect(page.getByRole('combobox', { name: /Keep sends in History for/ })).toHaveValue(
    '1 year',
  );

  const limit = page.getByRole('textbox', { name: /Most emails a day/ });
  await limit.fill('200');
  await limit.blur();
  await expect(page.getByText(`Version ${appVersion}`)).toBeVisible();

  await app.close();
  app = await launchApp(userDataDir);
  page = await firstPage(app);
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByRole('combobox', { name: /Keep sends in History for/ })).toHaveValue(
    '1 year',
  );
  await expect(page.getByRole('table', { name: 'Backups' }).getByText('You made it')).toBeVisible();
  await expect(page.getByRole('textbox', { name: /Most emails a day/ })).toHaveValue('200');
  await app.close();
});
