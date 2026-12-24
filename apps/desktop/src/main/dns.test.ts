import { afterEach, describe, expect, it } from 'vitest';
import { startTestDnsServer } from '../../e2e/dns-server';
import { withTextLookup } from './dns';

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
});

describe('looking up a domain’s text records', () => {
  it('joins long records, and tells no records from no such name', async () => {
    const long = `v=DKIM1; p=${'A'.repeat(400)}`;
    const server = await startTestDnsServer({ 'a.example': ['one', long], 'empty.example': [] });
    stop = server.close;
    const found = await withTextLookup(
      (lookup) =>
        Promise.all([lookup('a.example'), lookup('empty.example'), lookup('gone.example')]),
      server.address,
    );
    expect(found).toEqual([['one', long], [], null]);
  });

  it('says so when nobody answers, and never waits past its limit', async () => {
    const { createSocket } = await import('node:dgram');
    const silent = createSocket('udp4');
    await new Promise<void>((resolve) => {
      silent.bind(0, '127.0.0.1', resolve);
    });
    stop = () =>
      new Promise((resolve) => {
        silent.close(() => {
          resolve();
        });
      });
    const started = Date.now();
    await expect(
      withTextLookup(
        (lookup) => lookup('a.example'),
        `127.0.0.1:${String(silent.address().port)}`,
        200,
      ),
    ).rejects.toMatchObject({ messageKey: 'errors.domainLookupFailed' });
    expect(Date.now() - started).toBeLessThan(2_500);
  });
});
