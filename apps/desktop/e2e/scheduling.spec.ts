import type { ElectronApplication, Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expectAccessible } from './a11y';
import { expect, firstPage, launchApp, test } from './fixtures';
import { startTestMailServer, type TestMailServer } from './mail-server';

const ADDRESS = 'asha@example.com';
const PASSWORD = 'abcd efgh ijkl mnop';

const LIST = [
  'Email,First Name,Invoice No,Amount,Due Date',
  'p1@example.com,Pia,INV-1,£1,1 Oct',
  'p2@example.com,Raj,INV-2,£2,2 Oct',
  'p3@example.com,Sam,INV-3,£3,3 Oct',
].join('\n');

/** The time it "is" when each test starts; tests move the clock by rewriting the file. */
const START = '2027-03-01T08:00:00.000Z';
const MINUTE = 60_000;

/** Pictures of the screens in light and dark, only when a folder is given for them. */
const shotsDir = process.env['SCHEDULING_SHOTS'];
async function shots(page: Page, name: string) {
  if (!shotsDir) return;
  mkdirSync(shotsDir, { recursive: true });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(shotsDir, `${name}-${colorScheme}.png`), fullPage: true });
  }
  await page.emulateMedia({ colorScheme: null, reducedMotion: null });
}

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

/** Through the steps to "Send later", with the time Postloom offers (tomorrow at 9:00). */
async function openSendLater(page: Page) {
  await page.getByRole('link', { name: 'Send emails' }).click();
  await page.getByRole('button', { name: 'Choose a file…' }).click();
  await expect(page.getByText('3 people on this list')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('combobox', { name: 'Template' }).click();
  await page.getByRole('option', { name: 'Payment reminder' }).click();
  await expect(page.getByRole('combobox', { name: 'Invoice No' })).toHaveValue('Invoice No');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('3 emails will be sent from Asha Kapoor.')).toBeVisible();
  await page.getByRole('button', { name: 'Continue without a test' }).click();
  await page.getByRole('button', { name: 'Continue' }).first().click();
  await page.getByRole('button', { name: 'Send later' }).click();
  await expect(page.getByTestId('when-result')).toContainText('It will start on');
}

/** When the one scheduled send is due, as the app stored it. */
async function dueAt(page: Page): Promise<number> {
  const scheduledFor = await page.evaluate(async () => {
    const sends = await window.postloom.sends.list();
    return sends.ok ? (sends.data[0]?.scheduledFor ?? null) : null;
  });
  if (!scheduledFor) throw new Error('Nothing is scheduled');
  return Date.parse(scheduledFor);
}

async function crashApp(app: ElectronApplication) {
  if (process.platform === 'win32') {
    await app
      .evaluate(() => {
        process.exit(1);
      })
      .catch(() => undefined);
    return;
  }
  const pid = app.process().pid;
  if (pid === undefined) throw new Error('The app has no process id');
  process.kill(pid, 'SIGKILL');
}

async function relaunch(userDataDir: string, env: Record<string, string>) {
  let last: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await launchApp(userDataDir, env);
    } catch (error) {
      last = error;
      await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
  }
  throw last instanceof Error ? last : new Error("The app wouldn't start again");
}

async function prepare(userDataDir: string) {
  const mail = await startTestMailServer({ username: ADDRESS, password: PASSWORD });
  const caFile = join(userDataDir, 'test-ca.pem');
  writeFileSync(caFile, mail.caPem);
  const listFile = join(userDataDir, 'invoices.csv');
  writeFileSync(listFile, LIST);
  const clockFile = join(userDataDir, 'test-clock.txt');
  writeFileSync(clockFile, START);
  return {
    mail,
    env: {
      POSTLOOM_TEST_EXTRA_CA_FILE: caFile,
      POSTLOOM_TEST_PICK_SPREADSHEET: listFile,
      POSTLOOM_TEST_CLOCK_FILE: clockFile,
    },
    setClock: (ms: number) => {
      writeFileSync(clockFile, new Date(ms).toISOString());
    },
  };
}

const receivedBy = (mail: TestMailServer) => mail.received.map((email) => email.to[0]).sort();

test('a scheduled send goes out by itself when its time comes, and not before', async ({
  userDataDir,
}) => {
  const { mail, env, setClock } = await prepare(userDataDir);
  const app = await launchApp(userDataDir, env);
  try {
    const page = await firstPage(app);
    await connectAndMakeTemplate(page, mail);
    await openSendLater(page);

    // The picker: tomorrow at 9:00, the zone named, and what the computer must be doing.
    await expect(page.getByLabel(/^Date/)).toHaveValue('2027-03-02');
    await expect(page.getByLabel(/^Time/)).toHaveValue('09:00');
    await expect(page.getByText(/Times are as on this computer's clock \(.+\)\./)).toBeVisible();
    await expect(
      page.getByText(/Your computer must be on and awake, and Postloom running, at that time/),
    ).toBeVisible();
    await expect(
      page.getByRole('checkbox', { name: 'Carry on by itself the next day' }),
    ).not.toBeChecked();
    await expectAccessible(page, 'Send later');
    await shots(page, 'send-later');

    // A time that has passed can't be scheduled.
    await page.getByLabel(/^Date/).fill('2027-03-01');
    await page.getByLabel(/^Time/).fill('07:00');
    await expect(page.getByTestId('when-problem')).toContainText('That time has already passed');
    await expect(page.getByRole('button', { name: 'Schedule this send' })).toBeDisabled();
    await page.getByLabel(/^Date/).fill('2027-03-02');
    await page.getByLabel(/^Time/).fill('09:00');
    await page.getByRole('button', { name: 'Schedule this send' }).click();

    // Its own page says when, and nothing has gone out.
    await expect(page.getByTestId('scheduled-send')).toContainText('Scheduled for');
    await expect(page.getByTestId('count-left')).toHaveText('3');
    await expectAccessible(page, 'a scheduled send');
    await shots(page, 'scheduled-send');

    // Home has a card for it: Send now, Change the time, Cancel.
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Home' })
      .click();
    await expect(page.getByRole('heading', { name: 'Scheduled sends' })).toBeVisible();
    const card = page.getByTestId('scheduled-send');
    await expect(card.getByRole('button', { name: 'Send now' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Cancel this send' })).toBeVisible();
    await expectAccessible(page, 'Home with a scheduled send');
    await shots(page, 'home-scheduled');

    // Change the time: an hour later, in a dialog.
    await card.getByRole('button', { name: 'Change the time' }).click();
    const dialog = page.getByRole('dialog', { name: 'Change the time' });
    await expect(dialog.getByLabel(/^Time/)).toHaveValue('09:00');
    await dialog.getByLabel(/^Time/).fill('10:00');
    await expect(dialog.getByTestId('when-result')).toContainText('10:00');
    await expectAccessible(page, 'Change the time');
    await shots(page, 'change-time');
    await dialog.getByRole('button', { name: 'Save the new time' }).click();
    await expect(dialog).toBeHidden();
    await expect(card).toContainText('10:00');

    await page.getByRole('link', { name: 'History' }).click();
    await expect(page.getByRole('table', { name: 'Sends' })).toContainText('Scheduled');

    // A minute before the time: still nothing, however often Postloom looks.
    const due = await dueAt(page);
    setClock(due - MINUTE);
    await page.waitForTimeout(2_500);
    expect(mail.received).toHaveLength(0);

    // The time comes: all three arrive, once each.
    setClock(due);
    await expect
      .poll(() => receivedBy(mail), { timeout: 30_000 })
      .toEqual(['p1@example.com', 'p2@example.com', 'p3@example.com']);
    await page.reload();
    await expect(page.getByRole('table', { name: 'Sends' })).toContainText('Finished');
    await page.waitForTimeout(2_000);
    expect(mail.received).toHaveLength(3);
  } finally {
    await app.close().catch(() => undefined);
    await mail.close();
  }
});

test('a send whose time passed while Postloom was closed asks, and sends nothing by itself', async ({
  userDataDir,
}) => {
  const { mail, env, setClock } = await prepare(userDataDir);
  let app = await launchApp(userDataDir, env);
  try {
    let page = await firstPage(app);
    await connectAndMakeTemplate(page, mail);
    await openSendLater(page);
    await page.getByRole('button', { name: 'Schedule this send' }).click();
    await expect(page.getByTestId('scheduled-send')).toContainText('Scheduled for');
    const due = await dueAt(page);

    // Killed outright, and opened again an hour after the time.
    await crashApp(app);
    setClock(due + 60 * MINUTE);
    app = await relaunch(userDataDir, env);
    page = await firstPage(app);

    const card = page.getByTestId('scheduled-send');
    await expect(card.getByRole('alert')).toContainText("it didn't start");
    await expect(card.getByRole('alert')).toContainText('Nothing was sent.');
    await expect(card.getByRole('button', { name: 'Send now' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Pick a new time' })).toBeVisible();
    await expect(card.getByRole('button', { name: "Don't send" })).toBeVisible();
    // Postloom looks twice a second here; it must leave the send alone.
    await page.waitForTimeout(3_000);
    expect(mail.received).toHaveLength(0);
    await expectAccessible(page, 'Home with a missed send');
    await shots(page, 'home-missed');

    await page.getByRole('link', { name: 'History' }).click();
    await expect(page.getByRole('table', { name: 'Sends' })).toContainText('Missed');
    expect(mail.received).toHaveLength(0);

    // The answer is the person's: Send now sends it, once.
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Home' })
      .click();
    await page.getByTestId('scheduled-send').getByRole('button', { name: 'Send now' }).click();
    await expect
      .poll(() => receivedBy(mail), { timeout: 30_000 })
      .toEqual(['p1@example.com', 'p2@example.com', 'p3@example.com']);
  } finally {
    await app.close().catch(() => undefined);
    await mail.close();
  }
});
