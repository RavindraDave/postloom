import {
  DEFAULT_PREFERENCES,
  type ScheduleChoice,
  type ScheduleTimePreview,
} from '@postloom/contracts';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, renderWithProviders, sampleSender } from '../../test/render';
import { LAST_CHANCE_SECONDS } from '../../components/LastChance';
import { ConfirmStep } from './ConfirmStep';

const check = {
  token: 'list-1',
  sheet: 'Sheet1',
  templateId: 't1',
  senderId: 's1',
  mapping: { to: 'Email', cc: null, bcc: null, enabled: null, attachments: null },
  fieldMap: {},
  skipRows: [],
  sendDuplicatesOnce: false,
};

/** Moves the clock on a second at a time, as each second is its own timer. */
function tick(seconds: number) {
  for (let second = 0; second < seconds; second += 1) {
    act(() => {
      vi.advanceTimersByTime(1000);
    });
  }
}

function renderConfirm() {
  return renderWithProviders(<ConfirmStep check={check} senderId="s1" senders={[sampleSender]} />);
}

describe('ConfirmStep', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits 10 seconds after Send, and can be called off', async () => {
    const api = mockApi();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    renderConfirm();

    await user.click(await screen.findByRole('button', { name: 'Send now' }));
    expect(screen.getByText(`Sending in ${String(LAST_CHANCE_SECONDS)} seconds…`)).toBeVisible();
    // Screen readers hear it once, and the keyboard is on the way out.
    expect(screen.getByRole('status')).toHaveTextContent(
      "Sending starts in 10 seconds. Press Don't send yet to stop it.",
    );
    expect(screen.getByRole('button', { name: "Don't send yet" })).toHaveFocus();
    tick(3);
    expect(screen.getByText('Sending in 7 seconds…')).toBeVisible();
    await user.click(screen.getByRole('button', { name: "Don't send yet" }));
    tick(LAST_CHANCE_SECONDS);
    expect(api.sends.start).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Send now' }));
    tick(LAST_CHANCE_SECONDS);
    await waitFor(() => {
      expect(api.sends.start).toHaveBeenCalledWith(check);
    });
  });

  it('sends straight away when asking first is turned off', async () => {
    const api = mockApi({
      settings: { get: vi.fn(() => ok({ ...DEFAULT_PREFERENCES, confirmBeforeSend: false })) },
    });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    renderConfirm();

    await user.click(await screen.findByRole('button', { name: 'Send now' }));
    await waitFor(() => {
      expect(api.sends.start).toHaveBeenCalledWith(check);
    });
  });

  const overLimit = (remainingToday: number, people = 5, dailyLimit = 2) => ({
    recipients: {
      check: vi.fn(() =>
        ok({
          problems: [],
          toSendRows: Array.from({ length: people }, (_, index) => index + 2),
          leftOut: { skipped: 0, disabled: 0, doNotEmail: 0, duplicate: 0 },
          dailyLimit,
          remainingToday,
          attachments: { files: 0, bytes: 0, outsideFolders: [] },
        }),
      ),
    },
    settings: { get: vi.fn(() => ok({ ...DEFAULT_PREFERENCES, confirmBeforeSend: false })) },
  });

  it('offers Send later beside Send now, with the zone and what the computer must be doing', async () => {
    const api = mockApi();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    renderConfirm();

    // Opening at sign-in is only a matter for a send that starts by itself.
    expect(screen.queryByRole('switch', { name: /when I sign in/ })).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Send later' }));
    expect(await screen.findByRole('switch', { name: /when I sign in/ })).not.toBeChecked();
    // Tomorrow at 9:00 is offered, in the computer's own zone, and nothing is scheduled yet.
    expect(await screen.findByLabelText(/^Date/)).toHaveValue('2026-09-26');
    expect(screen.getByLabelText(/^Time/)).toHaveValue('09:00');
    expect(screen.getByText("Times are as on this computer's clock (Asia/Kolkata).")).toBeVisible();
    expect(await screen.findByTestId('when-result')).toHaveTextContent(
      'It will start on Saturday, September 26, 2026 at 09:00.',
    );
    expect(
      screen.getByText(/Your computer must be on and awake, and Postloom running, at that time/),
    ).toBeVisible();
    // Carrying on is a choice, and it starts switched off.
    expect(
      screen.getByRole('checkbox', { name: 'Carry on by itself the next day' }),
    ).not.toBeChecked();
    expect(api.sends.schedule).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Send now' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Schedule this send' }));
    await waitFor(() => {
      expect(api.sends.schedule).toHaveBeenCalledWith({
        ...check,
        when: { local: { year: 2026, month: 9, day: 26, hour: 9, minute: 0 } },
        carryOn: false,
      });
    });
    expect(api.sends.start).not.toHaveBeenCalled();
  });

  it('schedules the time picked, with carrying on only when ticked', async () => {
    const api = mockApi();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    renderConfirm();

    await user.click(await screen.findByRole('button', { name: 'Send later' }));
    fireEvent.change(await screen.findByLabelText(/^Date/), { target: { value: '2026-10-01' } });
    fireEvent.change(screen.getByLabelText(/^Time/), { target: { value: '14:30' } });
    await user.click(screen.getByRole('checkbox', { name: 'Carry on by itself the next day' }));
    await waitFor(() => {
      expect(api.sends.previewTime).toHaveBeenLastCalledWith({
        local: { year: 2026, month: 10, day: 1, hour: 14, minute: 30 },
      });
    });
    await user.click(screen.getByRole('button', { name: 'Schedule this send' }));
    await waitFor(() => {
      expect(api.sends.schedule).toHaveBeenCalledWith({
        ...check,
        when: { local: { year: 2026, month: 10, day: 1, hour: 14, minute: 30 } },
        carryOn: true,
      });
    });
  });

  it('won’t schedule a time that has passed, and says when the clocks move a time', async () => {
    const preview = vi.fn((choice: ScheduleChoice) =>
      ok<ScheduleTimePreview>({
        problem: choice.local.hour === 7 ? 'past' : null,
        scheduledFor: '2026-10-25T01:00:00.000Z',
        local: choice.local.hour === 2 ? { ...choice.local, hour: 3 } : choice.local,
        zone: 'Asia/Kolkata',
        adjusted:
          choice.local.hour === 2 ? 'skipped' : choice.local.hour === 1 ? 'repeated' : 'none',
      }),
    );
    const api = mockApi({ sends: { previewTime: preview } });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    renderConfirm();
    await user.click(await screen.findByRole('button', { name: 'Send later' }));

    fireEvent.change(await screen.findByLabelText(/^Time/), { target: { value: '07:00' } });
    expect(await screen.findByTestId('when-problem')).toHaveTextContent(
      'That time has already passed. Pick a time that is still to come.',
    );
    expect(screen.getByRole('button', { name: 'Schedule this send' })).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/^Time/), { target: { value: '02:00' } });
    expect(await screen.findByTestId('when-adjusted')).toHaveTextContent(
      "The clocks go forward then, so that time doesn't happen. It will start at the next minute that does: Saturday, September 26, 2026 at 03:00.",
    );
    fireEvent.change(screen.getByLabelText(/^Time/), { target: { value: '01:00' } });
    await waitFor(() => {
      expect(screen.getByTestId('when-adjusted')).toHaveTextContent(
        'The clocks go back then, so that time happens twice. It will start the first time: Saturday, September 26, 2026 at 01:00.',
      );
    });
    expect(screen.getByRole('button', { name: 'Schedule this send' })).toBeEnabled();

    // Back to sending now: nothing was scheduled.
    await user.click(screen.getByRole('button', { name: "Don't schedule" }));
    expect(screen.getByRole('button', { name: 'Send now' })).toBeVisible();
    expect(api.sends.schedule).not.toHaveBeenCalled();
  });

  it('says beforehand that a long list pauses at the limit, unless carrying on is chosen', async () => {
    const api = mockApi(overLimit(2));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    renderConfirm();

    const note = await screen.findByTestId('over-today');
    expect(note).toHaveTextContent(
      'This account can send 2 more today, so 2 of the 5 go out today and the send then pauses at the daily limit.',
    );
    expect(note).toHaveTextContent(
      'Without this, the send pauses at the limit and waits for you to carry on.',
    );
    expect(note).toHaveTextContent('about 3 days');
    const choice = screen.getByRole('checkbox', { name: 'Carry on by itself the next day' });
    expect(choice).not.toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Send now' }));
    await waitFor(() => {
      expect(api.sends.start).toHaveBeenCalledWith({ ...check, carryOn: false });
    });
  });

  it('carries on the next day when that is ticked for Send now', async () => {
    const api = mockApi(overLimit(0));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    renderConfirm();

    expect(await screen.findByTestId('over-today')).toHaveTextContent(
      'This account has reached its daily limit for today, so nothing goes out until tomorrow.',
    );
    await user.click(screen.getByRole('checkbox', { name: 'Carry on by itself the next day' }));
    await user.click(screen.getByRole('button', { name: 'Send now' }));
    await waitFor(() => {
      expect(api.sends.start).toHaveBeenCalledWith({ ...check, carryOn: true });
    });
  });

  it('doesn’t offer carrying on for Send now when everyone fits today', async () => {
    mockApi();
    renderConfirm();
    expect(await screen.findByRole('button', { name: 'Send now' })).toBeVisible();
    expect(screen.queryByTestId('over-today')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('judges a scheduled send by a whole day’s limit, not by what is left today', async () => {
    // Nothing left today, but 5 people fit in a day of 10: no warning about days.
    mockApi(overLimit(0, 5, 10));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const first = renderConfirm();
    await user.click(await screen.findByRole('button', { name: 'Send later' }));
    expect(await screen.findByTestId('send-later')).toBeVisible();
    expect(screen.queryByTestId('over-today')).not.toBeInTheDocument();
    expect(screen.queryByTestId('over-a-day')).not.toBeInTheDocument();
    first.unmount();

    // 5 people at 2 a day take 3 days, whatever is left today.
    mockApi(overLimit(2));
    renderConfirm();
    await user.click(await screen.findByRole('button', { name: 'Send later' }));
    expect(await screen.findByTestId('over-a-day')).toHaveTextContent(
      'This account can send 2 a day, so the 5 emails take about 3 days.',
    );
    // A tick made for Send now doesn't follow into Send later: off again.
    expect(
      screen.getByRole('checkbox', { name: 'Carry on by itself the next day' }),
    ).not.toBeChecked();
  });
});
