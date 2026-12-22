import { execFileSync } from 'node:child_process';
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expectAccessible } from './a11y';
import { expect, firstPage, launchApp, test } from './fixtures';

/**
 * "Open Postloom when I sign in to this computer" (ADR 0009 §8), for real:
 * the switch in Settings changes what the computer itself will do, shows what
 * the computer says, and takes it back again.
 *
 * On Linux this writes into a throwaway settings folder. On Windows and macOS
 * it changes the signed-in person's real start-up items, so those two run
 * only in CI, where the machine is thrown away afterwards.
 */
const LABEL = /Open Postloom when I sign in to this computer/;
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';

test('Linux: the switch writes an autostart file, shows its real state, and removes it', async ({
  userDataDir,
}) => {
  test.skip(process.platform !== 'linux', 'the autostart file is how Linux does it');
  const config = join(userDataDir, 'xdg-config');
  const file = join(config, 'autostart', 'postloom.desktop');
  /** What is in the settings folder's list of programs to start (none: no such folder yet). */
  const startsAtSignIn = () => {
    try {
      return readdirSync(join(config, 'autostart'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  };
  const app = await launchApp(userDataDir, {
    POSTLOOM_TEST_SIGN_IN_START: '1',
    XDG_CONFIG_HOME: config,
  });
  const page = await firstPage(app);
  await page.getByRole('link', { name: 'Settings' }).click();

  // Off, and nothing written, until the person chooses it.
  const toggle = page.getByRole('switch', { name: LABEL });
  await expect(toggle).not.toBeChecked();
  expect(startsAtSignIn()).toEqual([]);
  await expectAccessible(page, 'Settings, with the sign-in switch');

  await toggle.click({ force: true });
  await expect(toggle).toBeChecked();
  const text = readFileSync(file, 'utf8');
  const exec = text.split('\n').find((line) => line.startsWith('Exec='));
  // Every part is quoted, and it starts out of sight.
  expect(exec).toMatch(/^Exec="[^"]+" "[^"]+" "--background"$/);
  expect(text).toContain('Type=Application\n');
  expect(text).toContain('Name=Postloom\n');

  // Switched off in the desktop's own settings: Postloom shows that, not what it remembers.
  appendFileSync(file, 'Hidden=true\n');
  await page.reload();
  await expect(page.getByRole('switch', { name: LABEL })).not.toBeChecked();

  // Switched on again here, then off: the file is gone.
  await page.getByRole('switch', { name: LABEL }).click({ force: true });
  await expect(page.getByRole('switch', { name: LABEL })).toBeChecked();
  expect(readFileSync(file, 'utf8')).not.toContain('Hidden=true');
  await page.getByRole('switch', { name: LABEL }).click({ force: true });
  await expect(page.getByRole('switch', { name: LABEL })).not.toBeChecked();
  expect(startsAtSignIn()).toEqual([]);
  await app.close();
});

test('Windows: the switch adds a quoted per-user Run entry, and removes it', async ({
  userDataDir,
}) => {
  test.skip(
    process.platform !== 'win32',
    'the Run entry is how the Windows installer build does it',
  );
  test.skip(!process.env['CI'], 'changes the real start-up items: CI machines only');
  const runEntries = () => execFileSync('reg', ['query', RUN_KEY], { encoding: 'utf8' });
  const app = await launchApp(userDataDir, { POSTLOOM_TEST_SIGN_IN_START: '1' });
  const page = await firstPage(app);
  try {
    await page.getByRole('link', { name: 'Settings' }).click();
    const toggle = page.getByRole('switch', { name: LABEL });
    await expect(toggle).not.toBeChecked();
    const before = runEntries();
    expect(before).not.toContain('--background');

    await toggle.click({ force: true });
    await expect(toggle).toBeChecked();
    const entry = runEntries()
      .split('\n')
      .find((line) => line.includes('--background'));
    // Printed for the record: this is the one place the exact value can be seen.
    console.warn(`[sign-in start] Run entry: ${entry ?? '(none)'}`);
    expect(entry).toBeDefined();
    // The program is in one pair of quotes, so a space in its path can't start something else.
    // (Between it and --background stands the app's folder, only when run from the source.)
    expect(entry).toMatch(/REG_SZ\s+"[^"]+\.exe" ("[^"]+" )?--background\s*$/);
    // And Windows reads it back as this very program, switched on.
    const readBack = await app.evaluate(({ app: electronApp }) => ({
      program: process.execPath,
      items: electronApp.getLoginItemSettings().launchItems,
    }));
    console.warn(`[sign-in start] read back: ${JSON.stringify(readBack)}`);
    expect(
      readBack.items.some(
        (item) =>
          item.enabled &&
          item.path.toLowerCase() === readBack.program.toLowerCase() &&
          item.args.includes('--background'),
      ),
    ).toBe(true);
    expect(entry?.trimEnd().endsWith('--background')).toBe(true);

    await toggle.click({ force: true });
    await expect(toggle).not.toBeChecked();
    expect(runEntries()).not.toContain('--background');
  } finally {
    await page.evaluate(() => window.postloom.app.setSignInStart({ on: false }));
    await app.close();
  }
});

test('macOS: the switch asks macOS for a login item, shows its answer, and takes it back', async ({
  userDataDir,
}) => {
  test.skip(process.platform !== 'darwin', 'login items are how macOS does it');
  test.skip(!process.env['CI'], 'changes the real login items: CI machines only');
  const app = await launchApp(userDataDir, { POSTLOOM_TEST_SIGN_IN_START: '1' });
  const page = await firstPage(app);
  try {
    await page.getByRole('link', { name: 'Settings' }).click();
    const toggle = page.getByRole('switch', { name: LABEL });
    await expect(toggle).not.toBeChecked();

    await toggle.click({ force: true });
    const answer = await page.evaluate(() => window.postloom.app.signInStart());
    const system = await app.evaluate(({ app: electronApp }) => {
      const { openAtLogin, status, wasOpenedAtLogin } = electronApp.getLoginItemSettings();
      return { openAtLogin, status, wasOpenedAtLogin };
    });
    // Printed for the record: whether macOS takes a login item from an app signed like this one.
    console.warn(
      `[sign-in start] macOS says ${JSON.stringify(system)}; Postloom shows ${JSON.stringify(answer)}`,
    );
    // Whatever macOS answered, the screen shows that and nothing rosier.
    expect(answer).toMatchObject({ ok: true, data: { how: 'switch' } });
    const shown = answer.ok && answer.data.how === 'switch' ? answer.data : null;
    expect(shown?.on).toBe(system.status === 'enabled');
    if (shown?.on) await expect(toggle).toBeChecked();
    else await expect(toggle).not.toBeChecked();
    if (shown?.needsApproval) {
      await expect(page.getByText('macOS wants you to allow this first.')).toBeVisible();
    }

    await page.evaluate(() => window.postloom.app.setSignInStart({ on: false }));
    await page.reload();
    await expect(page.getByRole('switch', { name: LABEL })).not.toBeChecked();
  } finally {
    await page.evaluate(() => window.postloom.app.setSignInStart({ on: false }));
    await app.close();
  }
});
