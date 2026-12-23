/* eslint-disable */
// TEMPORARY: compares two Mantine versions on macOS. Removed before merge.
import { expect, firstPage, launchApp, test } from '../fixtures';
for (let run = 1; run <= 14; run++)
  test(`list, run ${run}`, async ({ userDataDir }) => {
    const app = await launchApp(userDataDir);
    const page = await firstPage(app);
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.evaluate(() => {
      const w = window as any;
      w.log = [];
      const t0 = performance.now();
      const say = (t: string) => w.log.push(`${Math.round(performance.now() - t0)} ${t}`);
      const real = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (this: Element, ...a: any[]) {
        const d = this.closest('[class*=Popover],[class*=Combobox-dropdown]') as HTMLElement | null;
        const y = scrollY;
        real.apply(this, a as any);
        say(
          `scrollIntoView on ${this.getAttribute('role')} list top=${d?.style.top} display=${d?.style.display} visibility=${d?.style.visibility} page ${y}->${scrollY}`,
        );
      };
      window.addEventListener('scroll', () => say(`scroll event, page at ${scrollY}`), true);
      window.addEventListener('click', (e) => say(`click ${(e.target as any).tagName}`), true);
    });
    await page.getByRole('button', { name: 'Back up now' }).click();
    await expect(
      page.getByRole('table', { name: 'Backups' }).getByText('You made it'),
    ).toBeVisible();
    await page.getByRole('combobox', { name: /Keep sends in History for/ }).click();
    const shown = await page
      .getByRole('option', { name: '1 year' })
      .waitFor({ timeout: 2500 })
      .then(
        () => true,
        () => false,
      );
    await page.waitForTimeout(700);
    const still = await page.getByRole('option', { name: '1 year' }).isVisible();
    console.log(
      `DIAG run ${run}: ${shown && still ? 'OK' : 'BROKEN'} | ${(await page.evaluate(() => (window as any).log)).join(' | ')}`,
    );
    await app.close();
  });
