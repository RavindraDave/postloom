import {
  _electron as electron,
  test as base,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The app's version, as the About and Home screens show it. */
export const appVersion = (
  JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8')) as { version: string }
).version;

/**
 * Launches the built app (run `electron-vite build` first; `pnpm e2e` does)
 * with its data in `userDataDir`, so tests never touch real data and can
 * relaunch on the same data to check that it was saved.
 */
export async function launchApp(
  userDataDir: string,
  extraEnv: Record<string, string> = {},
  extraArgs: string[] = [],
): Promise<ElectronApplication> {
  return electron.launch({
    args: launchArgs(extraArgs),
    env: launchEnv(userDataDir, extraEnv),
  });
}

/** The arguments Electron needs to start the built app here, then any of the test's own. */
export function launchArgs(extraArgs: string[] = []): string[] {
  // Playwright starts every app without Chromium's OS sandbox on Linux. An app
  // a test starts by itself needs the same: CI's Linux runners don't let an
  // unpacked Electron set the sandbox up, and it dies at once.
  const noSandbox = process.platform === 'linux' ? ['--no-sandbox'] : [];
  // Linux CI has no unlocked keyring; use Electron's basic store instead of
  // waiting on one. The app reports this as "weak" protection.
  const linuxPasswordStore = process.platform === 'linux' ? ['--password-store=basic'] : [];
  return [...noSandbox, ...linuxPasswordStore, appDir, ...extraArgs];
}

/** The environment a test's Postloom runs in. */
export function launchEnv(
  userDataDir: string,
  extraEnv: Record<string, string> = {},
): Record<string, string> {
  // Tests can't click the computer's own message boxes. Unless a test says
  // otherwise, "something is scheduled, quit anyway?" is answered with yes,
  // so closing the app at the end of a test never waits for a person.
  const answers = join(userDataDir, 'test-dialog-answers.json');
  try {
    // `wx`: only when the test hasn't written its own answers.
    writeFileSync(answers, JSON.stringify({ quitWithSchedules: 'quit' }), { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  return {
    ...(process.env as Record<string, string>),
    NODE_ENV: 'production',
    POSTLOOM_USER_DATA_DIR: userDataDir,
    POSTLOOM_TEST_DIALOGS: answers,
    ...extraEnv,
  };
}

export async function firstPage(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return page;
}

/** Turns off the 10-second wait after "Send now", for tests about what happens next. */
export async function sendWithoutWaiting(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await window.postloom.settings.update({ confirmBeforeSend: false });
  });
  // The screen read the settings when it opened; start it again with the new one.
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
}

interface Fixtures {
  userDataDir: string;
  electronApp: ElectronApplication;
  page: Page;
}

export const test = base.extend<Fixtures>({
  // Playwright requires an object pattern here even when no fixtures are used.
  // eslint-disable-next-line no-empty-pattern
  userDataDir: async ({}, use) => {
    const dir = mkdtempSync(join(tmpdir(), 'postloom-e2e-'));
    await use(dir);
    rmSync(dir, { recursive: true, force: true });
  },
  electronApp: async ({ userDataDir }, use) => {
    const app = await launchApp(userDataDir);
    await use(app);
    await app.close();
  },
  page: async ({ electronApp }, use) => {
    await use(await firstPage(electronApp));
  },
});

export { expect } from '@playwright/test';
