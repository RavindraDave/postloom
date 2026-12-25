import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expectAccessible } from './a11y';
import { expect, test } from './fixtures';

/** Pictures of the screen in light and dark, only when a folder is given for them. */
const shotsDir = process.env['AI_APPS_SHOTS'];

test('an AI app connects with its key, and is shut out once removed', async ({ page }) => {
  // Not linked from Settings yet (ADR 0010, slice 6).
  await page.evaluate(() => {
    window.location.hash = '#/settings/ai-apps';
  });
  await page.getByRole('switch', { name: /^Let AI apps connect/ }).click({ force: true });
  await expectAccessible(page, 'AI apps: before turning on');
  await page.getByRole('button', { name: 'Turn on' }).click();
  await page.getByLabel('Name').fill('Test helper');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Connect Test helper' });
  await expect(dialog).toBeVisible();
  await expectAccessible(page, 'AI apps: the key');
  const address = await dialog.getByLabel('Address', { exact: true }).inputValue();
  const key = await dialog.getByLabel('Key', { exact: true }).inputValue();
  await dialog.getByRole('button', { name: 'Copy: Key' }).click();
  await expect(dialog.getByRole('button', { name: 'Copy: Key' })).toHaveText('Copied');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();

  const connect = async () => {
    const client = new Client({ name: 'e2e', version: '1' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(address), {
        requestInit: { headers: { Authorization: `Bearer ${key}` } },
      }),
    );
    return client;
  };
  const client = await connect();
  expect(await client.listTools()).toEqual({ tools: [] });
  await client.close();
  // A web page is turned away, even Postloom's own window with the right key.
  const fromPage = await page.evaluate(
    ([url, bearer]) =>
      fetch(url ?? '', { method: 'POST', headers: { Authorization: `Bearer ${bearer ?? ''}` } })
        .then((response) => response.status)
        .catch(() => 'blocked'),
    [address, key],
  );
  expect(fromPage).toBe('blocked');

  await page.reload();
  await expect(page.getByRole('cell', { name: 'Connected' })).toBeVisible();
  await expectAccessible(page, 'AI apps: one connected');
  if (shotsDir) {
    mkdirSync(shotsDir, { recursive: true });
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.waitForTimeout(250);
      await page.screenshot({ path: join(shotsDir, `ai-apps-${colorScheme}.png`), fullPage: true });
    }
  }

  await page.getByRole('button', { name: 'Remove: Test helper' }).click();
  await page.getByRole('button', { name: 'Remove this app' }).click();
  await expect(page.getByRole('heading', { name: 'Test helper' })).toBeHidden();
  await expect(connect()).rejects.toThrow();
});
