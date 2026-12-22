import type { SendRecipient } from '@postloom/db';
import { describe, expect, it } from 'vitest';
import { createMessageBuilder } from './message';

const person = (values: Record<string, string>): SendRecipient =>
  ({
    id: 'r1',
    rowNo: 2,
    to: ['rahul@example.com'],
    cc: [],
    bcc: [],
    values,
    attachments: [],
  }) as unknown as SendRecipient;

const parts = {
  template: {
    html: '<p>Dear {{ row["First Name"] }}</p>',
    subject: 'Hi {{First Name}}',
    fallbackSubject: 'Hello',
  },
  from: { name: 'Asha', address: 'asha@example.com' },
  inlineImages: [],
};

describe('building each person’s email', () => {
  it('adds no unsubscribe address unless the send has one', async () => {
    const build = createMessageBuilder(parts);
    const email = await build(person({ 'First Name': 'Rahul' }));
    expect(email.unsubscribeTo).toBeUndefined();
    expect(email.subject).toBe('Hi Rahul');
  });

  it('gives everyone the sender’s unsubscribe address, whatever their details say', async () => {
    const build = createMessageBuilder({ ...parts, unsubscribeTo: 'accounts@example.com' });
    const sneaky = await build(
      person({
        'First Name': 'x@evil.example>\r\nBcc: all@evil.example',
        unsubscribeTo: 'evil@evil.example',
        replyTo: 'evil@evil.example',
      }),
    );
    expect(sneaky.unsubscribeTo).toBe('accounts@example.com');
    expect((await build(person({}))).unsubscribeTo).toBe('accounts@example.com');
  });
});
