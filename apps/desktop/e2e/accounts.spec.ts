import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expectAccessible } from './a11y';
import { expect, firstPage, launchApp, test } from './fixtures';
import { startTestMailServer, type TestMailServer } from './mail-server';

const ADDRESS = 'asha@example.com';
const PASSWORD = 'abcd efgh ijkl mnop';

let mail: TestMailServer;

test.beforeEach(async () => {
  mail = await startTestMailServer({ username: ADDRESS, password: PASSWORD });
});
test.afterEach(async () => {
  await mail.close();
});

test('first-run setup connects an account and sends a real test email', async ({ userDataDir }) => {
  const caFile = join(userDataDir, 'test-ca.pem');
  writeFileSync(caFile, mail.caPem);
  const app = await launchApp(userDataDir, { POSTLOOM_TEST_EXTRA_CA_FILE: caFile });
  const page = await firstPage(app);

  await page.getByRole('button', { name: 'Connect your email' }).click();
  await page.getByRole('button', { name: "Let's start" }).click();
  await page.getByRole('radio', { name: /Something else/ }).check();
  await page.getByRole('button', { name: 'Continue with Something else' }).click();

  await page.getByLabel('Your email address').fill(ADDRESS);
  await page.getByLabel(/^Password/).fill('wrong password');
  await page.getByLabel('Outgoing mail server (SMTP)').fill('localhost');
  await page.getByLabel('Port').fill(String(mail.port));
  await page.getByLabel('A name for this account (optional)').fill('Office mail');

  // A wrong password is explained, and nothing is saved.
  await page.getByRole('button', { name: 'Check and save' }).click();
  await expect(page.getByRole('alert')).toContainText("didn't accept the password");

  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByRole('button', { name: 'Check and save' }).click();

  await page.getByLabel('Name people see').fill('Asha Kapoor');
  await page.getByRole('button', { name: 'Continue' }).click();

  await page.getByRole('button', { name: 'Send the test email' }).click();
  await expect(page.getByText('Sent! Check your inbox')).toBeVisible();
  expect(mail.received).toHaveLength(1);
  expect(mail.received[0]?.to).toEqual([ADDRESS]);
  expect(mail.received[0]?.raw).toContain('Subject: Postloom test email');

  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: "You're all set" })).toBeVisible();
  await page.getByRole('button', { name: 'Go to Home' }).click();
  await expect(page.getByText('Office mail is ready.')).toBeVisible();

  // The account and sender show on Senders & accounts.
  await page.getByRole('link', { name: 'Senders & accounts' }).click();
  await expect(page.getByRole('button', { name: /Asha Kapoor/ })).toBeVisible();
  await expectAccessible(page, 'Senders & accounts, with an account');
  await expect(page.getByRole('region', { name: 'Office mail' })).toContainText('Working');

  await app.close();

  // The password is encrypted at rest: it appears in no database file.
  for (const file of readdirSync(userDataDir).filter((name) =>
    name.startsWith('postloom.sqlite'),
  )) {
    expect(readFileSync(join(userDataDir, file)).includes(PASSWORD)).toBe(false);
  }
});

test('the saved account keeps working after a restart', async ({ userDataDir }) => {
  const caFile = join(userDataDir, 'test-ca.pem');
  writeFileSync(caFile, mail.caPem);
  const env = { POSTLOOM_TEST_EXTRA_CA_FILE: caFile };

  let app = await launchApp(userDataDir, env);
  let page = await firstPage(app);
  await page.getByRole('link', { name: 'Senders & accounts' }).click();
  await page.getByRole('button', { name: 'Connect your email' }).click();
  await page.getByRole('button', { name: "Let's start" }).click();
  await page.getByRole('radio', { name: /Something else/ }).check();
  await page.getByRole('button', { name: 'Continue with Something else' }).click();
  await page.getByLabel('Your email address').fill(ADDRESS);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByLabel('Outgoing mail server (SMTP)').fill('localhost');
  await page.getByLabel('Port').fill(String(mail.port));
  await page.getByRole('button', { name: 'Check and save' }).click();
  await expect(page.getByRole('heading', { name: 'Who are your emails from?' })).toBeVisible();
  await app.close();

  app = await launchApp(userDataDir, env);
  page = await firstPage(app);
  await page.getByRole('link', { name: 'Senders & accounts' }).click();
  const card = page.getByRole('region', { name: ADDRESS });
  await card.getByRole('button', { name: 'Send me a test email' }).click();
  await expect(page.getByText(`Test email sent to ${ADDRESS}`)).toBeVisible();
  expect(mail.received).toHaveLength(1);
  await app.close();
});

test('a sending service connects with a sign-in name that is not an address', async ({
  userDataDir,
}) => {
  // The service's fixed sign-in name; emails come from the person's own address.
  const KEY = 'SG.test-key-0123456789';
  const FROM = 'hello@brightlane.example';
  const service = await startTestMailServer({ username: 'apikey', password: KEY });
  try {
    const caFile = join(userDataDir, 'test-ca.pem');
    writeFileSync(caFile, service.caPem);
    const app = await launchApp(userDataDir, { POSTLOOM_TEST_EXTRA_CA_FILE: caFile });
    const page = await firstPage(app);

    await page.getByRole('button', { name: 'Connect your email' }).click();
    await page.getByRole('button', { name: "Let's start" }).click();

    // The first look is the usual six; the rest wait behind one line.
    await expect(page.getByRole('radio')).toHaveCount(6);
    await page.getByRole('button', { name: 'More providers and sending services' }).click();
    await expect(page.getByRole('group', { name: 'Sending services' })).toBeVisible();
    await expectAccessible(page, 'Choosing a provider, with the longer list open');
    await page.getByRole('radio', { name: /SendGrid/ }).check();
    await expect(page.getByRole('note')).toContainText('sends emails for your own domain');
    await page.getByRole('button', { name: 'Continue with SendGrid' }).click();

    await expect(page.getByText("can't send from a Gmail, Outlook or Yahoo address")).toBeVisible();
    await expect(page.getByLabel(/Sign-in name/)).toHaveCount(0);
    await page.getByLabel('The address your emails come from').fill(FROM);
    await page.getByLabel('Key from SendGrid').fill('not-the-key');
    // Point SendGrid's settings at the local test server.
    await page.getByRole('button', { name: 'Show server details' }).click();
    await page.getByLabel('Outgoing mail server (SMTP)').fill('localhost');
    await page.getByLabel('Port').fill(String(service.port));
    await expectAccessible(page, 'Connecting a sending service');

    // A wrong key is explained in the service's terms, and nothing is saved.
    await page.getByRole('button', { name: 'Check and save' }).click();
    await expect(page.getByRole('alert')).toContainText("SendGrid didn't accept the key");

    await page.getByLabel('Key from SendGrid').fill(KEY);
    await page.getByRole('button', { name: 'Check and save' }).click();

    // The first sender uses the address, not the sign-in name.
    await expect(page.getByLabel('Email address people see')).toHaveValue(FROM);
    await page.getByLabel('Name people see').fill('Brightlane');
    await page.getByRole('button', { name: 'Continue' }).click();

    await expect(page.getByText(`We'll send a short email to ${FROM}`)).toBeVisible();
    await page.getByRole('button', { name: 'Send the test email' }).click();
    await expect(page.getByText('Sent! Check your inbox')).toBeVisible();
    expect(service.received).toHaveLength(1);
    expect(service.received[0]?.from).toBe(FROM);
    expect(service.received[0]?.to).toEqual([FROM]);

    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('heading', { name: "You're all set" })).toBeVisible();
    await page.getByRole('button', { name: 'Go to Home' }).click();

    // The account shows its address, never the sign-in name.
    await page.getByRole('link', { name: 'Senders & accounts' }).click();
    const card = page.getByRole('region', { name: 'My SendGrid' });
    await expect(card).toContainText(FROM);
    await expect(card).not.toContainText('apikey');
    await card.getByRole('button', { name: 'Send me a test email' }).click();
    await expect(page.getByText(`Test email sent to ${FROM}`)).toBeVisible();
    expect(service.received).toHaveLength(2);
    await app.close();

    // The key is encrypted at rest, exactly like a password.
    for (const file of readdirSync(userDataDir).filter((name) =>
      name.startsWith('postloom.sqlite'),
    )) {
      expect(readFileSync(join(userDataDir, file)).includes(KEY)).toBe(false);
    }
  } finally {
    await service.close();
  }
});

test('a Postmark token signs in as name and password, and is stored only as the secret', async ({
  userDataDir,
}) => {
  // Postmark's Server API Token is both sign-in name and password.
  const TOKEN = 'pm-7f3c9a1e-4b2d-server-token';
  const FROM = 'hello@brightlane.example';
  const postmark = await startTestMailServer({ username: TOKEN, password: TOKEN });
  try {
    const caFile = join(userDataDir, 'test-ca.pem');
    writeFileSync(caFile, postmark.caPem);
    const app = await launchApp(userDataDir, { POSTLOOM_TEST_EXTRA_CA_FILE: caFile });
    // Everything the app writes to its log.
    let logged = '';
    app.process().stdout?.on('data', (chunk: Buffer) => (logged += chunk.toString()));
    app.process().stderr?.on('data', (chunk: Buffer) => (logged += chunk.toString()));
    const page = await firstPage(app);

    await page.getByRole('button', { name: 'Connect your email' }).click();
    await page.getByRole('button', { name: "Let's start" }).click();
    await page.getByRole('button', { name: 'More providers and sending services' }).click();
    await page.getByRole('radio', { name: /Postmark/ }).check();
    await page.getByRole('button', { name: 'Continue with Postmark' }).click();

    // The token is asked for once.
    await expect(page.getByLabel(/Sign-in name/)).toHaveCount(0);
    await page.getByLabel('The address your emails come from').fill(FROM);
    await page.getByRole('button', { name: 'Show server details' }).click();
    await page.getByLabel('Outgoing mail server (SMTP)').fill('localhost');
    await page.getByLabel('Port').fill(String(postmark.port));

    // A refusal is logged by the app; the log must not carry the token.
    await page.getByLabel('Key from Postmark').fill(`${TOKEN}-mistyped`);
    await page.getByRole('button', { name: 'Check and save' }).click();
    await expect(page.getByRole('alert')).toContainText("Postmark didn't accept the key");

    await page.getByLabel('Key from Postmark').fill(TOKEN);
    await page.getByRole('button', { name: 'Check and save' }).click();
    await page.getByLabel('Name people see').fill('Brightlane');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Send the test email' }).click();
    await expect(page.getByText('Sent! Check your inbox')).toBeVisible();
    // The local server only accepts the token as both name and password.
    expect(postmark.received).toHaveLength(1);
    expect(postmark.received[0]?.from).toBe(FROM);

    // Nothing the screen can ask for holds the token.
    const visible = await page.evaluate(async () =>
      JSON.stringify([
        await window.postloom.accounts.list(),
        await window.postloom.senders.list(),
        await window.postloom.data.backupNow(),
        await window.postloom.data.backups(),
      ]),
    );
    expect(visible).toContain(FROM);
    expect(visible).not.toContain(TOKEN);
    expect(await page.content()).not.toContain(TOKEN);

    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Go to Home' }).click();
    await app.close();

    // Nor does any file the app keeps: database, journal, backups, settings.
    const files = readdirSync(userDataDir, { recursive: true, withFileTypes: true }).filter(
      (entry) => entry.isFile(),
    );
    const names = files.map((entry) => entry.name);
    expect(names.some((name) => name.startsWith('postloom.sqlite'))).toBe(true);
    expect(names.filter((name) => /^postloom-.*\.sqlite$/.test(name)).length).toBeGreaterThan(0);
    for (const entry of files) {
      const content = readFileSync(join(entry.parentPath, entry.name));
      expect(content.includes(TOKEN), `${entry.name} holds the token`).toBe(false);
    }
    expect(logged).not.toContain(TOKEN);
  } finally {
    await postmark.close();
  }
});
