import type { ElectronApplication } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, firstPage, launchApp, launchArgs, launchEnv, test } from './fixtures';

/**
 * Staying open for scheduled sends (ADR 0009 §7): closing the window keeps
 * Postloom running only while something is scheduled, and Quit ends it.
 *
 * These run on Windows, macOS and Linux in CI; what each system does
 * differently is spelled out per test. The screens for scheduling come in
 * another slice, so a send is scheduled here straight through the app's own
 * database code (a test-only door, never open in an installed build).
 */
const HOOKS = { POSTLOOM_TEST_HOOKS: '1' };
const MAC = process.platform === 'darwin';
const LINUX = process.platform === 'linux';

interface TestDoor {
  repos: {
    accounts: { create(input: unknown): Promise<{ id: string }> };
    senders: { create(input: unknown): Promise<{ id: string }> };
    templates: {
      create(input: unknown): Promise<{ id: string }>;
      snapshot(id: string, label: string): Promise<{ id: string }>;
    };
    sends: {
      create(input: unknown): Promise<{ id: string }>;
      schedule(id: string, schedule: unknown, choices: unknown): Promise<boolean>;
      cancel(id: string): Promise<boolean>;
    };
  };
  background: { refresh(): Promise<void> };
  tray(): { tooltip: string; lines: string[] } | null;
}

/** Schedules a send for tomorrow, the way the scheduling screen will; returns its id. */
async function scheduleSend(app: ElectronApplication): Promise<string> {
  const scheduledFor = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  return app.evaluate(async (_electron, when) => {
    const { repos, background } = (globalThis as unknown as { postloomTest: TestDoor })
      .postloomTest;
    const account = await repos.accounts.create({
      name: 'Office',
      provider: 'other',
      host: 'smtp.example.com',
      port: 587,
      security: 'starttls',
      username: 'office@example.com',
      address: 'office@example.com',
      dailyLimit: null,
      delayMs: null,
    });
    const sender = await repos.senders.create({
      name: 'Accounts',
      emailAccountId: account.id,
      fromName: 'Asha',
      fromAddress: 'office@example.com',
      replyTo: null,
      defaultCc: null,
      defaultBcc: null,
      brandKitId: null,
      delayMs: null,
      signature: null,
    });
    const template = await repos.templates.create({
      name: 'Letter',
      subject: 'Hello',
      category: null,
      editorMode: 'write',
      document: { type: 'doc', content: [{ type: 'paragraph' }] },
      documentVersion: 1,
      defaultSenderProfileId: null,
    });
    const version = await repos.templates.snapshot(template.id, 'Sent');
    const send = await repos.sends.create({
      templateId: template.id,
      templateVersionId: version.id,
      senderProfileId: sender.id,
      emailAccountId: account.id,
      settings: { delayMs: 0, dailyLimit: 450 },
      sourceFileName: 'people.csv',
      sourceFileSha256: 'abc',
      mapping: { to: 'Email' },
      recipients: [{ rowNo: 2, to: ['asha@example.com'], cc: [], bcc: [], values: {} }],
    });
    await repos.sends.schedule(
      send.id,
      { scheduledFor: when, zone: 'UTC' },
      { carryOn: false, fromAddress: 'office@example.com', startLocalTime: { hour: 9, minute: 0 } },
    );
    await background.refresh();
    return send.id;
  }, scheduledFor);
}

const cancelSend = (app: ElectronApplication, id: string) =>
  app.evaluate(async (_electron, sendId) => {
    const { repos, background } = (globalThis as unknown as { postloomTest: TestDoor })
      .postloomTest;
    await repos.sends.cancel(sendId);
    await background.refresh();
  }, id);

/** What the tray item says; null with no tray item, or while Postloom is still starting. */
const trayOf = (app: ElectronApplication) =>
  app.evaluate(
    () => (globalThis as unknown as { postloomTest?: TestDoor }).postloomTest?.tray() ?? null,
  );

/**
 * The window as the person has it: gone, out of sight, minimised or showing.
 *
 * A test display often has no window manager (the Linux CI runs under Xvfb),
 * and then nothing can really be minimised. So "minimised" also counts when
 * Postloom asked for it and has not shown the window again since.
 */
const windowOf = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => {
    const [window] = BrowserWindow.getAllWindows();
    if (!window) return 'none';
    const watched = window as typeof window & { minimiseAsked?: boolean };
    if (window.isMinimized() || watched.minimiseAsked) return 'minimised';
    return window.isVisible() ? 'shown' : 'hidden';
  });

/** Notes when Postloom asks for its window to be minimised, and when it shows it again. */
const watchWindow = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => {
    const [window] = BrowserWindow.getAllWindows();
    if (!window) return;
    const watched = window as typeof window & { minimiseAsked?: boolean };
    const minimise = window.minimize.bind(window);
    const show = window.show.bind(window);
    window.minimize = () => {
      watched.minimiseAsked = true;
      minimise();
    };
    window.show = () => {
      watched.minimiseAsked = false;
      show();
    };
  });

/** Closes the window the way its close button does. */
const closeWindow = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.close();
  });

/** Asks to quit the way the tray's Quit, Ctrl+Q and Cmd+Q do. Does not wait for it. */
const askToQuit = (app: ElectronApplication) =>
  app
    .evaluate(({ app: electronApp }) => {
      setTimeout(() => {
        electronApp.quit();
      }, 50);
    })
    .catch(() => undefined);

/** Each app's process, kept from the start: Playwright forgets it once the app has gone. */
const processes = new WeakMap<ElectronApplication, ChildProcess>();

async function launch(...args: Parameters<typeof launchApp>): Promise<ElectronApplication> {
  const app = await launchApp(...args);
  processes.set(app, app.process());
  return app;
}

const processOf = (app: ElectronApplication) => processes.get(app) ?? app.process();
const running = (app: ElectronApplication) => processOf(app).exitCode === null;

function exited(app: ElectronApplication): Promise<void> {
  if (!running(app)) return Promise.resolve();
  return new Promise((resolve) => {
    processOf(app).once('exit', () => {
      resolve();
    });
  });
}

const electronPath = createRequire(import.meta.url)('electron') as unknown as string;

/**
 * Starts Postloom as the person or the computer would, on data another
 * Postloom may already have open, and waits for that process to end. Not
 * through Playwright: a second Postloom hands over and is gone at once.
 */
function startAgain(userDataDir: string, args: string[] = []): Promise<number | null> {
  const child = spawn(electronPath, launchArgs(args), {
    env: launchEnv(userDataDir, HOOKS),
    stdio: 'ignore',
  });
  return new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      if (signal) console.warn(`[start again] ended by ${signal}`);
      resolve(code);
    });
  });
}

const answers = (userDataDir: string) => join(userDataDir, 'test-dialog-answers.json');
/** The questions and messages the app would have shown in the computer's own boxes. */
function shown(userDataDir: string): { question: string; text: string }[] {
  const log = `${answers(userDataDir)}.log`;
  if (!existsSync(log)) return [];
  return readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { question: string; text: string });
}

test('with nothing scheduled, closing the window ends Postloom as it always did', async ({
  userDataDir,
}) => {
  const app = await launch(userDataDir, HOOKS);
  await firstPage(app);
  await watchWindow(app);
  // Wait until the window is really up: closing one that isn't yet says nothing.
  await expect.poll(() => windowOf(app)).toBe('shown');
  expect(await trayOf(app)).toBeNull();

  await closeWindow(app);
  if (MAC) {
    // A Mac app stays in the Dock with its window closed, as before: no tray, no message.
    await expect.poll(() => windowOf(app)).toBe('none');
    expect(running(app)).toBe(true);
    expect(await trayOf(app)).toBeNull();
    await askToQuit(app);
  }
  await exited(app);
  expect(running(app)).toBe(false);
  expect(shown(userDataDir)).toEqual([]);
});

test('with something scheduled, closing keeps Postloom running, and says so once', async ({
  userDataDir,
}) => {
  const app = await launch(userDataDir, HOOKS);
  await firstPage(app);
  await watchWindow(app);
  // Wait until the window is really up: closing one that isn't yet says nothing.
  await expect.poll(() => windowOf(app)).toBe('shown');
  await scheduleSend(app);
  expect((await trayOf(app))?.lines[0]).toMatch(/^Next send: /);

  await closeWindow(app);
  // Linux minimises, because a tray icon can't be relied on there; the others hide.
  await expect.poll(() => windowOf(app)).toBe(LINUX ? 'minimised' : 'hidden');
  expect(running(app)).toBe(true);
  await expect.poll(() => shown(userDataDir).length).toBe(1);
  const [message] = shown(userDataDir);
  expect(message?.question).toBe('staysOpen');
  expect(message?.text).toContain('Postloom is still running so it can send on');
  expect(message?.text).toContain(
    LINUX ? 'Its window is minimised' : MAC ? 'in the menu bar' : 'in the notification area',
  );

  // Starting Postloom again shows the one that is running: never a second one.
  expect(await startAgain(userDataDir)).toBe(0);
  await expect.poll(() => windowOf(app)).toBe('shown');
  expect(running(app)).toBe(true);

  // Closed a second time: still running, and not told again.
  await closeWindow(app);
  await expect.poll(() => windowOf(app)).toBe(LINUX ? 'minimised' : 'hidden');
  await app.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));
  expect(shown(userDataDir)).toHaveLength(1);

  await askToQuit(app);
  await exited(app);
});

test('quitting with something scheduled asks first, and Quit anyway ends Postloom', async ({
  userDataDir,
}) => {
  writeFileSync(answers(userDataDir), JSON.stringify({ quitWithSchedules: 'keep' }));
  const app = await launch(userDataDir, HOOKS);
  await firstPage(app);
  await watchWindow(app);
  // Wait until the window is really up: closing one that isn't yet says nothing.
  await expect.poll(() => windowOf(app)).toBe('shown');
  await scheduleSend(app);

  // "Keep running": nothing changes.
  await askToQuit(app);
  await expect.poll(() => shown(userDataDir).length).toBe(1);
  expect(shown(userDataDir)[0]).toEqual({
    question: 'quitWithSchedules',
    text: expect.stringMatching(
      /^1 send is scheduled\. The next is due .+\. Scheduled sends won't go out while Postloom is closed\.$/,
    ) as unknown as string,
  });
  await app.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));
  expect(running(app)).toBe(true);
  expect(await windowOf(app)).toBe('shown');

  // The same with the window out of the way, as from the tray's Quit.
  await closeWindow(app);
  await expect.poll(() => windowOf(app)).toBe(LINUX ? 'minimised' : 'hidden');
  await askToQuit(app);
  await expect
    .poll(() => shown(userDataDir).filter((box) => box.question === 'quitWithSchedules').length)
    .toBe(2);
  expect(running(app)).toBe(true);

  // "Quit anyway": the process ends, and the schedule is still there next time.
  writeFileSync(answers(userDataDir), JSON.stringify({ quitWithSchedules: 'quit' }));
  await askToQuit(app);
  await exited(app);
  expect(running(app)).toBe(false);

  const again = await launch(userDataDir, HOOKS);
  await firstPage(again);
  await expect.poll(async () => (await trayOf(again))?.lines[0]).toMatch(/^Next send: /);
  await askToQuit(again);
  await exited(again);
});

test('once nothing is scheduled any more, a hidden Postloom does not linger', async ({
  userDataDir,
}) => {
  const app = await launch(userDataDir, HOOKS);
  await firstPage(app);
  await watchWindow(app);
  // Wait until the window is really up: closing one that isn't yet says nothing.
  await expect.poll(() => windowOf(app)).toBe('shown');
  const id = await scheduleSend(app);
  await closeWindow(app);
  await expect.poll(() => windowOf(app)).toBe(LINUX ? 'minimised' : 'hidden');

  await cancelSend(app, id).catch(() => undefined);
  if (LINUX) {
    // The minimised window is still the person's to close.
    await expect.poll(() => trayOf(app)).toBeNull();
    expect(await windowOf(app)).toBe('minimised');
    await closeWindow(app);
  } else if (MAC) {
    // The hidden window is closed; the app stays in the Dock like any Mac app.
    await expect.poll(() => windowOf(app)).toBe('none');
    expect(await trayOf(app)).toBeNull();
    await askToQuit(app);
  }
  await exited(app);
  expect(running(app)).toBe(false);
});

test.describe('started by the computer at sign-in', () => {
  test('quits within seconds when nothing is scheduled, without showing a window', async ({
    userDataDir,
  }) => {
    const started = Date.now();
    const code = await startAgain(userDataDir, ['--background']);
    expect(code).toBe(0);
    expect(Date.now() - started).toBeLessThan(20_000);
  });

  test('waits out of sight when something is scheduled, and opens when asked', async ({
    userDataDir,
  }) => {
    // Schedule something first, in an ordinary run.
    const first = await launch(userDataDir, HOOKS);
    await firstPage(first);
    await scheduleSend(first);
    await askToQuit(first);
    await exited(first);

    const app = await launch(userDataDir, HOOKS, ['--background']);
    await expect.poll(async () => (await trayOf(app))?.lines[0]).toMatch(/^Next send: /);
    // Windows keeps an unseen window, to hear when the session ends; the others have none.
    expect(await windowOf(app)).toBe(process.platform === 'win32' ? 'hidden' : 'none');
    expect(running(app)).toBe(true);
    // Not told "still running": nobody closed anything.
    expect(shown(userDataDir).filter((box) => box.question === 'staysOpen')).toEqual([]);

    // Opening Postloom the ordinary way shows the window of the one already running.
    expect(await startAgain(userDataDir)).toBe(0);
    await expect.poll(() => windowOf(app)).toBe('shown');
    const page = await firstPage(app);
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();

    await askToQuit(app);
    await exited(app);
  });
});
