import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { pauseReasonSchema, type SendSummary } from '@postloom/contracts';
import { EMAIL_REFUSALS } from '@postloom/core';
import en from '../../i18n/en.json';
import { mockApi, ok, renderWithProviders, sampleSend } from '../../test/render';
import { SendProgressPage } from './SendProgressPage';

/** Refusals from email providers, in plain words (packages/email, refusals.ts). */

function renderProgress(send: SendSummary, overrides: Parameters<typeof mockApi>[0] = {}) {
  const api = mockApi({
    ...overrides,
    sends: { get: vi.fn(() => ok(send)), ...overrides.sends },
  });
  renderWithProviders(
    <Routes>
      <Route path="/send/:id" element={<SendProgressPage />} />
    </Routes>,
    { route: `/send/${send.id}` },
  );
  return api;
}

const paused = (reason: SendSummary['pauseReason'], extra: Partial<SendSummary> = {}) => ({
  ...sampleSend,
  status: 'paused' as const,
  running: false,
  pauseReason: reason,
  current: null,
  etaMs: 0,
  ...extra,
});

describe('wording for refusals', () => {
  it('has a message for every refusal Postloom recognises', () => {
    const messages: Record<string, string> = en.errors.refusal;
    expect(EMAIL_REFUSALS.filter((refusal) => !messages[refusal])).toEqual([]);
    expect(Object.keys(messages).sort()).toEqual([...EMAIL_REFUSALS].sort());
  });

  it('has a message for every reason a send can be paused', () => {
    const messages: Record<string, string> = en.progress.paused;
    expect(pauseReasonSchema.options.filter((reason) => !messages[reason])).toEqual([]);
  });

  it('never shows an error code, and always says more than what went wrong', () => {
    for (const message of Object.values(en.errors.refusal)) {
      expect(message).not.toMatch(/\b[45]\d\d\b|\b5\.\d\.\d+\b/);
      expect(message.split('. ').length).toBeGreaterThan(1);
    }
  });
});

describe('a send paused by a refusal', () => {
  it.each([
    ['providerLimit', 'reached its own sending limit.*Nobody was marked as failed'],
    ['smtpOff', 'switched off sending from apps like Postloom'],
    ['signInBlocked', 'security settings stopped Postloom signing in'],
    ['senderRefused', "won't send from this sender's From address"],
    ['sandbox', 'still in test mode'],
    ['accountBlocked', 'blocked this account from sending'],
    ['ownMailboxFull', 'your own mailbox is full'],
    ['refused', 'refused several emails in a row as spam'],
  ] as const)('explains %s, with a way to carry on', async (reason, text) => {
    const api = renderProgress(
      paused(reason, {
        counts: { pending: 6, sending: 0, sent: 4, failed: 0, skipped: 0, uncertain: 0 },
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent(new RegExp(text));
    expect(screen.getByTestId('count-failed')).toHaveTextContent('0');
    expect(screen.getByTestId('count-left')).toHaveTextContent('6');
    await userEvent.click(screen.getByRole('button', { name: 'Carry on sending' }));
    await waitFor(() => {
      expect(api.sends.resume).toHaveBeenCalledWith({ id: 'send1' });
    });
  });

  it('says why each person was refused', async () => {
    renderProgress(
      paused('refused', {
        counts: { pending: 4, sending: 0, sent: 3, failed: 3, skipped: 0, uncertain: 0 },
      }),
      {
        sends: {
          problems: vi.fn(() =>
            ok([
              { rowNo: 3, to: 'a@example.com', status: 'failed' as const, errorCode: 'policy:550' },
              {
                rowNo: 4,
                to: 'b@example.com',
                status: 'failed' as const,
                errorCode: 'mailboxFull:452',
              },
              {
                rowNo: 5,
                to: 'c@example.com',
                status: 'failed' as const,
                errorCode: 'noSuchPerson:550',
              },
            ]),
          ),
        },
      },
    );
    const table = await screen.findByRole('table', { name: /./ });
    expect(
      within(table).getByText("Refused as spam or against the email provider's rules."),
    ).toBeInTheDocument();
    expect(within(table).getByText('Their mailbox is full.')).toBeInTheDocument();
    expect(
      within(table).getByText("The address doesn't exist or can't receive email."),
    ).toBeInTheDocument();
  });
});
