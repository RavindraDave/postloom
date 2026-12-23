import type { Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expectAccessible } from './a11y';
import { startTestDnsServer } from './dns-server';
import { expect, firstPage, launchApp, test } from './fixtures';
import { startTestMailServer, type TestMailServer } from './mail-server';

const ADDRESS = 'asha@brightlane.example';
const PASSWORD = 'abcd efgh ijkl mnop';

async function connect(page: Page, mail: TestMailServer) {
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
}

test('checks a sender’s domain when asked, and says what to change', async ({ userDataDir }) => {
  const mail = await startTestMailServer({ username: ADDRESS, password: PASSWORD });
  const dns = await startTestDnsServer({
    'brightlane.example': ['v=spf1 include:_spf.mail.example -all'],
    '_spf.mail.example': ['v=spf1 ip4:192.0.2.0/24 -all'],
  });
  const caFile = join(userDataDir, 'test-ca.pem');
  writeFileSync(caFile, mail.caPem);
  const app = await launchApp(userDataDir, {
    POSTLOOM_TEST_EXTRA_CA_FILE: caFile,
    POSTLOOM_TEST_DNS: dns.address,
  });
  try {
    const page = await firstPage(app);
    await connect(page, mail);
    await page.getByRole('link', { name: 'Senders & accounts' }).click();
    const card = page.getByRole('region', { name: 'Domain check' });
    await expect(card).toBeVisible();
    expect(dns.asked).toEqual([]);

    await card.getByRole('button', { name: 'Check brightlane.example' }).click();
    await expect(card.getByText(/Postloom can't tell whether your email provider/)).toBeVisible();
    await expect(card.getByText(/_dmarc\.brightlane\.example with/)).toBeVisible();
    // Only names of domains are asked for, never the address.
    expect([...dns.asked].sort()).toEqual([
      '_dmarc.brightlane.example',
      '_spf.mail.example',
      'brightlane.example',
    ]);
    await expectAccessible(page, 'a checked domain');
  } finally {
    await app.close();
    await dns.close();
    await mail.close();
  }
});
