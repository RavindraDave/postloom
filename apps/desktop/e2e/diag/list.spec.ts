/* eslint-disable */
// TEMPORARY: records what happens to the History list on macOS. Removed before merge.
import { expect, firstPage, launchApp, test } from '../fixtures';
for (const mode of [
  'like the test',
  'no backup first',
  'after 5 seconds',
  'like the test again',
] as const)
  test(`list: ${mode}`, async ({ userDataDir }) => {
    const app = await launchApp(userDataDir);
    const page = await firstPage(app);
    await app.evaluate(({ app: a, BrowserWindow, screen }) => {
      const g = globalThis as any;
      g.win = [
        `screen ${JSON.stringify(screen.getPrimaryDisplay().workAreaSize)} window ${JSON.stringify(BrowserWindow.getAllWindows()[0]?.getContentSize())}`,
      ];
      for (const e of [
        'browser-window-focus',
        'browser-window-blur',
        'did-resign-active',
        'did-become-active',
      ])
        a.on(e as any, () => g.win.push(`${Date.now()} ${e}`));
    });
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.evaluate(() => {
      const w = window as any;
      w.log = [];
      const say = (t: string) => w.log.push(`${Date.now()} ${t}`);
      const name = (n: any) =>
        n?.tagName
          ? `${n.tagName}.${(n.className?.toString?.() ?? '').slice(0, 40)}`
          : n === window
            ? 'window'
            : String(n);
      for (const e of [
        'focusin',
        'focusout',
        'blur',
        'mousedown',
        'mouseup',
        'click',
        'scroll',
        'resize',
        'keydown',
      ])
        window.addEventListener(
          e,
          (x: any) =>
            say(
              `${e} ${name(x.target)} related=${name(x.relatedTarget)} trusted=${x.isTrusted} at=${x.clientX},${x.clientY} hasFocus=${document.hasFocus()}`,
            ),
          true,
        );
      new MutationObserver((ms) => {
        for (const m of ms) {
          const t = m.target as HTMLElement;
          if (m.attributeName === 'aria-expanded')
            say(`aria-expanded=${t.getAttribute('aria-expanded')}`);
          if (
            m.attributeName === 'style' &&
            /Popover|Combobox/.test(t.className?.toString?.() ?? '')
          )
            say(`dropdown style ${t.getAttribute('style')}`);
        }
      }).observe(document.body, { subtree: true, attributes: true });
    });
    if (mode !== 'no backup first') {
      await page.getByRole('button', { name: 'Back up now' }).click();
      await expect(
        page.getByRole('table', { name: 'Backups' }).getByText('You made it'),
      ).toBeVisible();
    }
    if (mode === 'after 5 seconds') await page.waitForTimeout(5000);
    const box = page.getByRole('combobox', { name: /Keep sends in History for/ });
    await box.click();
    const option = page.getByRole('option', { name: '1 year' });
    const opened = await option.waitFor({ timeout: 4000 }).then(
      () => true,
      () => false,
    );
    console.log(`DIAG [${mode}] choices shown: ${opened}`);
    console.log(
      'DIAG ' +
        (await page.evaluate(() => {
          const i = [...document.querySelectorAll('input')].find(
            (x) => x.getAttribute('aria-haspopup') === 'listbox' && x.closest('div'),
          );
          return JSON.stringify({
            inner: [innerWidth, innerHeight],
            expanded: [...document.querySelectorAll('[aria-expanded]')].map((x) =>
              x.getAttribute('aria-expanded'),
            ),
            box: i?.getBoundingClientRect(),
            options: document.querySelectorAll('[data-combobox-option]').length,
            active: document.activeElement?.outerHTML.slice(0, 150),
          });
        })),
    );
    for (const l of await page.evaluate(() => (window as any).log)) console.log('DIAG page ' + l);
    for (const l of await app.evaluate(() => (globalThis as any).win))
      console.log('DIAG win  ' + l);
    if (!opened) {
      await box.click();
      console.log(
        `DIAG second click shows them: ${await option.waitFor({ timeout: 3000 }).then(
          () => true,
          () => false,
        )}`,
      );
    }
    await app.close();
  });
