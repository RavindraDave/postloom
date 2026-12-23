import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { SendSummary } from '@postloom/contracts';
import { mockApi, ok, renderWithProviders, sampleSend } from '../../test/render';
import { SendProgressPage } from './SendProgressPage';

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

describe('SendProgressPage', () => {
  it('shows live progress with who is being emailed now', async () => {
    const api = renderProgress(sampleSend);
    expect(await screen.findByRole('status')).toHaveTextContent('Sending… 7 of 10');
    expect(screen.getByText('Now: row 9, ben@example.com')).toBeInTheDocument();
    expect(screen.getByText('About 3 minutes left')).toBeInTheDocument();
    expect(screen.getByTestId('count-sent')).toHaveTextContent('7');
    expect(screen.getByTestId('count-left')).toHaveTextContent('3');

    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => {
      expect(api.sends.pause).toHaveBeenCalledWith({ id: 'send1' });
    });
  });

  it('asks before stopping', async () => {
    const api = renderProgress(sampleSend);
    await userEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    const dialog = await screen.findByRole('dialog', { name: 'Stop sending?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stop sending' }));
    await waitFor(() => {
      expect(api.sends.stop).toHaveBeenCalledWith({ id: 'send1' });
    });
  });

  it.each([
    ['dailyLimit', 'reached its daily limit'],
    ['auth', 'stopped accepting the password or key'],
    ['connection', "couldn't reach your email provider"],
    ['user', 'Nothing more is sent until you carry on'],
  ] as const)('explains a pause for %s, with a way to carry on', async (reason, text) => {
    const api = renderProgress(paused(reason));
    expect(await screen.findByRole('status')).toHaveTextContent(new RegExp(text));
    // What is put right on the account leads there; the rest has nowhere to send the person.
    const toAccounts = screen.queryByRole('link', { name: 'Open Senders & accounts' });
    if (reason === 'dailyLimit' || reason === 'auth') {
      expect(toAccounts).toHaveAttribute('href', '/senders');
    } else {
      expect(toAccounts).not.toBeInTheDocument();
    }
    await userEvent.click(screen.getByRole('button', { name: 'Carry on sending' }));
    await waitFor(() => {
      expect(api.sends.resume).toHaveBeenCalledWith({ id: 'send1' });
    });
  });

  it('after a crash, asks about emails that may have gone out', async () => {
    const api = renderProgress(
      paused('interrupted', {
        counts: { pending: 5, sending: 0, sent: 4, failed: 0, skipped: 0, uncertain: 1 },
      }),
      {
        sends: {
          problems: vi.fn(() =>
            ok([
              {
                rowNo: 6,
                to: 'dan@example.com',
                status: 'uncertain' as const,
                errorCode: 'interrupted',
              },
            ]),
          ),
        },
      },
    );
    expect(await screen.findByText('1 email may or may not have been sent')).toBeInTheDocument();
    expect(await screen.findByText('dan@example.com')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Skip them' }));
    await waitFor(() => {
      expect(api.sends.resolveUncertain).toHaveBeenCalledWith({ id: 'send1', action: 'skip' });
    });
  });

  it('shows the result, why some couldn’t be sent, and retries them', async () => {
    const api = renderProgress(
      {
        ...sampleSend,
        status: 'finished',
        running: false,
        current: null,
        etaMs: 0,
        counts: { pending: 0, sending: 0, sent: 8, failed: 1, skipped: 1, uncertain: 0 },
      },
      {
        sends: {
          problems: vi.fn(() =>
            ok([
              {
                rowNo: 3,
                to: 'x@nowhere.example',
                status: 'failed' as const,
                errorCode: 'rejected:550',
              },
              {
                rowNo: 5,
                to: 'ben@example.com',
                status: 'skipped' as const,
                errorCode: 'doNotEmail',
              },
            ]),
          ),
        },
      },
    );
    expect(await screen.findByRole('status')).toHaveTextContent('Done! 8 emails sent.');
    expect(screen.getByText("1 couldn't be sent. See why below.")).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: 'People not emailed' });
    expect(within(table).getByText(/the address may not exist/)).toBeInTheDocument();
    expect(within(table).getByText('On your “Do not email” list.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Try the failed ones again (1)' }));
    await waitFor(() => {
      expect(api.sends.retryFailed).toHaveBeenCalledWith({ id: 'send1' });
    });
  });

  it('saves a report once the send is over', async () => {
    const api = renderProgress({ ...paused('user'), status: 'finished' });
    await userEvent.click(await screen.findByRole('button', { name: 'Save a report' }));
    expect(
      await screen.findByText('Report saved as Payment reminder 2026-09-25.csv.'),
    ).toBeInTheDocument();
    expect(api.sends.exportReport).toHaveBeenCalledWith({ id: 'send1' });
  });

  it('says how many are left after a stop', async () => {
    renderProgress({ ...paused(null), status: 'stopped' });
    expect(await screen.findByRole('status')).toHaveTextContent(
      "Stopped. 3 people haven't been emailed yet.",
    );
  });

  it('reads progress out every tenth of the way, not for every email', async () => {
    const running = (sent: number) => ({
      ...sampleSend,
      status: 'sending' as const,
      running: true,
      counts: {
        ...sampleSend.counts,
        pending: 100 - sent,
        sending: 0,
        sent,
        failed: 0,
        uncertain: 0,
      },
    });
    let current = running(10);
    renderProgress(current, { sends: { get: vi.fn(() => ok(current)) } });
    expect(await screen.findByRole('status')).toHaveTextContent('Sending… 10 of 100');

    // The screen updates as it checks again; what is read out waits for 20.
    current = running(15);
    await screen.findByText('Sending… 15 of 100', {}, { timeout: 3000 });
    expect(screen.getByRole('status')).toHaveTextContent('Sending… 10 of 100');
    current = running(20);
    await waitFor(
      () => {
        expect(screen.getByRole('status')).toHaveTextContent('Sending… 20 of 100');
      },
      { timeout: 3000 },
    );
  });

  it('adds someone who was not emailed to the "Do not email" list, after asking', async () => {
    const finished = {
      ...sampleSend,
      status: 'finished' as const,
      running: false,
      current: null,
      etaMs: 0,
      counts: { pending: 0, sending: 0, sent: 7, failed: 2, skipped: 1, uncertain: 0 },
    };
    const api = renderProgress(finished, {
      sends: {
        problems: vi.fn(() =>
          ok([
            {
              rowNo: 3,
              to: 'gone@nowhere.example',
              status: 'failed' as const,
              errorCode: 'rejected:550',
              addresses: ['gone@nowhere.example'],
              onDoNotEmailList: false,
            },
            {
              rowNo: 4,
              to: 'dan@example.com',
              status: 'failed' as const,
              errorCode: 'rejected:550',
              addresses: ['dan@example.com'],
              onDoNotEmailList: true,
            },
            {
              rowNo: 5,
              to: 'ben@example.com',
              status: 'skipped' as const,
              errorCode: 'doNotEmail',
              addresses: ['ben@example.com'],
              onDoNotEmailList: true,
            },
          ]),
        ),
      },
    });
    const table = await screen.findByRole('table', { name: 'People not emailed' });
    const rows = within(table).getAllByRole('row');
    // Already on the list: said once, with nothing to press.
    expect(within(rows[2]!).getByText('On your “Do not email” list')).toBeInTheDocument();
    expect(within(rows[2]!).queryByRole('button')).not.toBeInTheDocument();
    expect(within(rows[3]!).getAllByText(/Do not email/)).toHaveLength(1);

    await userEvent.click(
      within(rows[1]!).getByRole('button', { name: "Don't email again: gone@nowhere.example" }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Stop emailing this person?' });
    await userEvent.click(within(dialog).getByRole('button', { name: "Don't email again" }));
    await waitFor(() => {
      expect(api.doNotEmail.add).toHaveBeenCalledWith({ text: 'gone@nowhere.example' });
    });
    // The table is read again, to show who is on the list now.
    await waitFor(() => {
      expect(api.sends.problems).toHaveBeenCalledTimes(2);
    });
  });

  it('finds someone whose email did go out, to stop emailing them', async () => {
    const findPeople = vi.fn((input: { id: string; search: string }) =>
      ok(
        input.search === 'cara'
          ? [
              {
                rowNo: 4,
                to: 'cara@example.com',
                status: 'sent' as const,
                addresses: ['cara@example.com'],
                onDoNotEmailList: false,
              },
            ]
          : [],
      ),
    );
    const api = renderProgress(sampleSend, { sends: { findPeople } });
    expect(
      await screen.findByRole('heading', { name: 'Has someone asked not to be emailed?' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the “Do not email” list' })).toHaveAttribute(
      'href',
      '/settings/do-not-email',
    );
    // Nothing is looked up until something is typed.
    expect(findPeople).not.toHaveBeenCalled();

    const box = screen.getByRole('searchbox', { name: 'Part of their email address' });
    await userEvent.type(box, 'zzz');
    expect(
      await screen.findByText('Nobody in this send has “zzz” in their address.'),
    ).toBeInTheDocument();

    await userEvent.clear(box);
    await userEvent.type(box, 'cara');
    const table = await screen.findByRole('table', { name: 'People found in this send' });
    expect(findPeople).toHaveBeenLastCalledWith({ id: 'send1', search: 'cara' });
    expect(within(table).getByText('cara@example.com')).toBeInTheDocument();
    expect(within(table).getByText('Sent')).toBeInTheDocument();
    expect(screen.getByText('1 person found.')).toBeInTheDocument();

    await userEvent.click(
      within(table).getByRole('button', { name: "Don't email again: cara@example.com" }),
    );
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: "Don't email again" }),
    );
    await waitFor(() => {
      expect(api.doNotEmail.add).toHaveBeenCalledWith({ text: 'cara@example.com' });
    });
  });
});
