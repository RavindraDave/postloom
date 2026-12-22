import type { SendSummary } from '@postloom/contracts';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { HistoryPage } from '../pages/HistoryPage';
import { HomePage } from '../pages/HomePage';
import { mockApi, ok, renderWithProviders, sampleSend, scheduledSend } from '../test/render';
import { ScheduledSend } from './ScheduledSend';
import { formatMoment } from './WhenPicker';

const carryingOn: SendSummary = {
  ...scheduledSend,
  id: 'send3',
  status: 'paused',
  pauseReason: 'dailyLimit',
  counts: { pending: 6, sending: 0, sent: 4, failed: 0, skipped: 0, uncertain: 0 },
  schedule: 'carryingOn',
  carryOn: true,
};
const missed: SendSummary = { ...scheduledSend, id: 'send4', schedule: 'missed' };
const onHold: SendSummary = {
  ...scheduledSend,
  id: 'send5',
  status: 'paused',
  pauseReason: 'changed',
  schedule: 'onHold',
  scheduledFor: null,
  scheduledZone: null,
};

describe('a scheduled send', () => {
  it('says when it starts, in the zone it was scheduled in, and what it needs', () => {
    mockApi();
    renderWithProviders(<ScheduledSend send={scheduledSend} />);
    const card = screen.getByTestId('scheduled-send');
    expect(card).toHaveTextContent(/Scheduled for Saturday, September 26 at 09:00/);
    expect(card).toHaveTextContent('09:00');
    expect(card).toHaveTextContent(
      'Your computer must be on and awake, and Postloom running, at that time.',
    );
    expect(card).toHaveTextContent('If it reaches the daily limit, it pauses and waits for you.');
    expect(screen.getByRole('button', { name: 'Send now' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Change the time' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Cancel this send' })).toBeVisible();
  });

  it('sends now, cancels, and switches carrying on', async () => {
    const api = mockApi();
    renderWithProviders(<ScheduledSend send={scheduledSend} />);
    await userEvent.click(screen.getByRole('button', { name: 'Send now' }));
    await waitFor(() => {
      expect(api.sends.resume).toHaveBeenCalledWith({ id: 'send2' });
    });
    await userEvent.click(screen.getByRole('button', { name: 'Carry on by itself' }));
    await waitFor(() => {
      expect(api.sends.setCarryOn).toHaveBeenCalledWith({ id: 'send2', carryOn: true });
    });
    await userEvent.click(screen.getByRole('button', { name: 'Cancel this send' }));
    await waitFor(() => {
      expect(api.sends.cancelSchedule).toHaveBeenCalledWith({ id: 'send2' });
    });
    expect(api.sends.stop).not.toHaveBeenCalled();
  });

  it('changes the time, starting from the time it has, in its own zone', async () => {
    const api = mockApi();
    renderWithProviders(<ScheduledSend send={scheduledSend} />);
    await userEvent.click(screen.getByRole('button', { name: 'Change the time' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change the time' });
    expect(await within(dialog).findByLabelText(/^Date/)).toHaveValue('2026-09-26');
    expect(within(dialog).getByLabelText(/^Time/)).toHaveValue('09:00');

    fireEvent.change(within(dialog).getByLabelText(/^Time/), { target: { value: '16:45' } });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save the new time' }));
    await waitFor(() => {
      expect(api.sends.changeTime).toHaveBeenCalledWith({
        id: 'send2',
        when: {
          local: { year: 2026, month: 9, day: 26, hour: 16, minute: 45 },
          zone: 'Asia/Kolkata',
        },
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('keeps the time when the change is called off, and shows why a time is refused', async () => {
    const api = mockApi({
      sends: {
        changeTime: vi.fn(() =>
          Promise.resolve({
            ok: false as const,
            error: { code: 'VALIDATION_FAILED' as const, messageKey: 'errors.scheduleTimePast' },
          }),
        ),
      },
    });
    renderWithProviders(<ScheduledSend send={scheduledSend} />);
    await userEvent.click(screen.getByRole('button', { name: 'Change the time' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Save the new time' }));
    expect(await within(dialog).findByRole('alert')).toBeVisible();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep the time' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(api.sends.changeTime).toHaveBeenCalledTimes(1);
  });

  it('carrying on: says how many went and when the rest go, and can be told not to', async () => {
    const api = mockApi();
    renderWithProviders(<ScheduledSend send={carryingOn} />);
    expect(screen.getByTestId('scheduled-send')).toHaveTextContent(
      /4 sent so far\. The other 6 go out on Saturday, September 26 at 09:00/,
    );
    expect(screen.queryByRole('button', { name: 'Cancel this send' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: "Don't carry on by itself" }));
    await waitFor(() => {
      expect(api.sends.setCarryOn).toHaveBeenCalledWith({ id: 'send3', carryOn: false });
    });
    expect(api.sends.cancelSchedule).not.toHaveBeenCalled();
  });

  it('missed: asks, and sends nothing until answered', async () => {
    const api = mockApi();
    renderWithProviders(<ScheduledSend send={missed} />);
    expect(screen.getByRole('alert')).toHaveTextContent(
      /This was due on .*09:00.*but it didn't start: the computer was off or asleep, or Postloom wasn't running\. Nothing was sent\./,
    );
    expect(screen.getByRole('button', { name: 'Send now' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Pick a new time' }));
    // The time it had has passed, so the picker starts from the suggestion.
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByLabelText(/^Time/)).toHaveValue('09:00');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep the time' }));
    await userEvent.click(screen.getByRole('button', { name: "Don't send" }));
    await waitFor(() => {
      expect(api.sends.cancelSchedule).toHaveBeenCalledWith({ id: 'send4' });
    });
    expect(api.sends.resume).not.toHaveBeenCalled();
  });

  it('on hold for the sender: says so and points at Senders & accounts', async () => {
    const api = mockApi({
      sends: { heldBecause: vi.fn(() => ok({ senderChanged: true, attachments: [] })) },
    });
    renderWithProviders(<ScheduledSend send={onHold} />);
    expect(await screen.findByTestId('held-sender')).toHaveTextContent(
      "The sender's From address or email account has changed since you scheduled this send.",
    );
    expect(screen.queryByTestId('held-files')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Senders & accounts' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: "Don't send" }));
    await waitFor(() => {
      expect(api.sends.stop).toHaveBeenCalledWith({ id: 'send5' });
    });
  });

  it('on hold for files: names the rows, and checks again once they are back', async () => {
    const rows = (numbers: number[]) =>
      ok({
        senderChanged: false,
        attachments: numbers.map((rowNo) => ({ rowNo, problem: 'attachmentMissing' as const })),
      });
    const heldBecause = vi
      .fn()
      .mockImplementationOnce(() => rows([3, 7]))
      .mockImplementation(() => rows([]));
    const api = mockApi({ sends: { heldBecause } });
    renderWithProviders(<ScheduledSend send={onHold} />);
    expect(await screen.findByTestId('held-files')).toHaveTextContent(
      'Files to attach are missing, private or too big for rows 3, 7.',
    );
    expect(screen.queryByTestId('held-sender')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send to the others' })).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: "I've fixed it, check again" }));
    expect(await screen.findByTestId('held-nothing')).toHaveTextContent(
      'Everything this send uses looks right now. You can send it.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Send now' }));
    await waitFor(() => {
      expect(api.sends.resume).toHaveBeenCalledWith({ id: 'send5' });
    });
  });

  it('counts the rows beyond the first few, and says one row in the singular', async () => {
    mockApi({
      sends: {
        heldBecause: vi.fn(() =>
          ok({
            senderChanged: true,
            attachments: Array.from({ length: 11 }, (_, index) => ({
              rowNo: index + 2,
              problem: 'attachmentTooBig' as const,
            })),
          }),
        ),
      },
    });
    const many = renderWithProviders(<ScheduledSend send={onHold} />);
    expect(await screen.findByTestId('held-files')).toHaveTextContent(
      'rows 2, 3, 4, 5, 6, 7, 8, 9 and 3 more.',
    );
    // Both reasons at once are both shown.
    expect(screen.getByTestId('held-sender')).toBeVisible();
    many.unmount();

    mockApi({
      sends: {
        heldBecause: vi.fn(() =>
          ok({
            senderChanged: false,
            attachments: [{ rowNo: 4, problem: 'attachmentBlocked' as const }],
          }),
        ),
      },
    });
    renderWithProviders(<ScheduledSend send={onHold} />);
    expect(await screen.findByTestId('held-files')).toHaveTextContent(
      'A file to attach is missing, private or too big for row 4.',
    );
  });

  it('is nothing at all for a send that isn’t scheduled', () => {
    mockApi();
    renderWithProviders(<ScheduledSend send={sampleSend} />);
    expect(screen.queryByTestId('scheduled-send')).not.toBeInTheDocument();
  });
});

describe('telling the time of a scheduled send', () => {
  const here = (values: { when: string; here: string }) => `${values.when} / ${values.here}`;

  it('shows the zone’s time, and this computer’s when they differ', () => {
    const iso = '2026-09-26T03:30:00.000Z';
    // Whichever of the two isn't this computer's own time.
    const inKolkata = new Date(iso).getTimezoneOffset() === -330;
    const text = formatMoment(iso, inKolkata ? 'America/New_York' : 'Asia/Kolkata', 'en', here);
    expect(text).toContain(inKolkata ? '23:30 (America/New_York) / ' : '09:00 (Asia/Kolkata) / ');
    // The computer's own zone: one time, no brackets.
    const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(formatMoment(iso, own, 'en', here)).not.toContain('/ ');
    expect(formatMoment(iso, null, 'en', here)).not.toContain('(');
    // A zone this computer doesn't know: its own time, rather than nothing.
    expect(formatMoment(iso, 'Mars/Olympus', 'en', here)).not.toContain('Mars');
  });
});

describe('Home', () => {
  it('shows a card for each send that starts by itself or waits for an answer', async () => {
    mockApi({ sends: { list: vi.fn(() => ok([sampleSend, scheduledSend, missed])) } });
    renderWithProviders(<HomePage />);
    expect(await screen.findByRole('heading', { name: 'Scheduled sends' })).toBeVisible();
    const cards = screen.getAllByTestId('scheduled-send');
    expect(cards.map((card) => card.dataset['schedule'])).toEqual(['scheduled', 'missed']);
    expect(
      screen.getAllByRole('heading', { name: 'Payment reminder to customers.xlsx' }),
    ).toHaveLength(2);
    expect(screen.getAllByText('3 emails from Asha (Accounts)')).toHaveLength(2);
    expect(screen.getAllByRole('link', { name: 'Open: Payment reminder' })[0]).toHaveAttribute(
      'href',
      '/send/send2',
    );
  });

  it('has no such heading when nothing is scheduled', async () => {
    mockApi({ sends: { list: vi.fn(() => ok([sampleSend])) } });
    renderWithProviders(<HomePage />);
    expect(await screen.findByText('3 of 3 done')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Scheduled sends' })).not.toBeInTheDocument();
  });
});

describe('History', () => {
  it('labels sends Scheduled, Carrying on tomorrow, Missed and On hold', async () => {
    mockApi({
      sends: { list: vi.fn(() => ok([scheduledSend, carryingOn, missed, onHold, sampleSend])) },
    });
    renderWithProviders(<HistoryPage />);
    const table = await screen.findByRole('table', { name: 'Sends' });
    const labels = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell').at(-1)?.textContent);
    expect(labels).toEqual(['Scheduled', 'Carrying on tomorrow', 'Missed', 'On hold', 'Sending']);
  });
});
