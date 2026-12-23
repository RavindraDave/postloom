import { describe, expect, it } from 'vitest';
import { applyDoNotEmail } from './do-not-email';

const listed = new Set(['ben@example.com', 'boss@example.com']);

describe('applyDoNotEmail', () => {
  it('changes nothing when nobody is on the list', () => {
    const email = { to: ['asha@example.com'], cc: ['cc@example.com'], bcc: ['bcc@example.com'] };
    expect(applyDoNotEmail(email, listed)).toEqual({ send: email, removed: [] });
    expect(applyDoNotEmail(email, new Set())).toEqual({ send: email, removed: [] });
    expect(applyDoNotEmail({ to: ['asha@example.com'] }, listed)).toEqual({
      send: { to: ['asha@example.com'], cc: [], bcc: [] },
      removed: [],
    });
  });

  it('leaves the whole email out when every "To" address is on the list', () => {
    expect(applyDoNotEmail({ to: ['ben@example.com'], cc: ['cc@example.com'] }, listed)).toEqual({
      send: null,
      removed: ['ben@example.com'],
    });
    expect(
      applyDoNotEmail({ to: ['ben@example.com', 'boss@example.com'] }, listed).send,
    ).toBeNull();
  });

  it('takes a listed address off To, Cc or Bcc and keeps the rest', () => {
    expect(
      applyDoNotEmail(
        {
          to: ['asha@example.com', 'ben@example.com'],
          cc: ['boss@example.com', 'cc@example.com'],
          bcc: ['ben@example.com', 'bcc@example.com'],
        },
        listed,
      ),
    ).toEqual({
      send: { to: ['asha@example.com'], cc: ['cc@example.com'], bcc: ['bcc@example.com'] },
      // Each address once, however often it appears.
      removed: ['ben@example.com', 'boss@example.com'],
    });
  });

  it('ignores capitals and spaces around an address', () => {
    expect(
      applyDoNotEmail({ to: ['asha@example.com'], cc: [' BEN@Example.com '] }, listed),
    ).toEqual({
      send: { to: ['asha@example.com'], cc: [], bcc: [] },
      removed: ['BEN@Example.com'],
    });
  });

  it('has nothing to send when there was no "To" address to begin with', () => {
    expect(applyDoNotEmail({ to: [] }, listed)).toEqual({ send: null, removed: [] });
    expect(applyDoNotEmail({ to: [] }, new Set())).toEqual({ send: null, removed: [] });
  });

  it('never lets a listed address through, and never drops one that is not listed', () => {
    const pool = ['a@x.com', 'B@x.com', 'c@x.com', 'd@x.com', 'e@x.com'];
    const list = new Set(['b@x.com', 'd@x.com']);
    let seed = 11;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
    const pick = () => Array.from({ length: next() % 4 }, () => pool[next() % pool.length] ?? '');
    for (let i = 0; i < 500; i += 1) {
      const email = { to: pick(), cc: pick(), bcc: pick() };
      const { send, removed } = applyDoNotEmail(email, list);
      const all = [...email.to, ...email.cc, ...email.bcc];
      const kept = send ? [...send.to, ...send.cc, ...send.bcc] : [];
      expect(kept.some((address) => list.has(address.toLowerCase()))).toBe(false);
      expect(removed.every((address) => list.has(address.toLowerCase()))).toBe(true);
      if (send) {
        expect(send.to.length).toBeGreaterThan(0);
        expect(kept).toEqual(all.filter((address) => !list.has(address.toLowerCase())));
      } else {
        expect(email.to.every((address) => list.has(address.toLowerCase()))).toBe(true);
      }
    }
  });
});
