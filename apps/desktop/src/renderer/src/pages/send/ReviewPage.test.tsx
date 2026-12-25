import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { LAST_CHANCE_SECONDS } from '../../components/LastChance';
import { mockApi, ok, renderWithProviders, sampleReview, sampleSend } from '../../test/render';
import { HomePage } from '../HomePage';
import { ReviewPage } from './ReviewPage';
import { SendProgressPage } from './SendProgressPage';

afterEach(() => {
  vi.useRealTimers();
});

const show = (route = '/review/send5') =>
  renderWithProviders(
    <Routes>
      <Route index element={<p>Home</p>} />
      <Route path="review/:id" element={<ReviewPage />} />
      <Route path="send/:id" element={<SendProgressPage />} />
    </Routes>,
    { route },
  );

it('shows who prepared it, what goes out, and every link and copy', async () => {
  mockApi();
  show();
  expect(await screen.findByText(/^Helper prepared this send\./)).toBeVisible();
  expect(screen.getByText('October reminders')).toBeVisible();
  expect(screen.getByText('2 emails will be sent from Asha (Accounts).')).toBeVisible();
  expect(screen.getByText('Asha Kapoor <asha@example.com>')).toBeVisible();
  expect(await screen.findByText('hidden@example.com')).toBeVisible();
  expect(screen.getByText('one.pdf')).toBeVisible();
  // Shown as text: looking never opens anything.
  expect(screen.getByText('https://pay.example.com/').closest('a')).toBeNull();
});

it('approves exactly what was shown, after a last chance to stop', async () => {
  const api = mockApi();
  show();
  const send = await screen.findByRole('button', { name: 'Send 2 emails' });
  vi.useFakeTimers();
  const tick = (seconds: number) => {
    for (let second = 0; second < seconds; second += 1) {
      act(() => {
        vi.advanceTimersByTime(1000);
      });
    }
  };
  fireEvent.click(send);
  tick(3);
  fireEvent.click(screen.getByRole('button', { name: "Don't send yet" }));
  tick(LAST_CHANCE_SECONDS);
  expect(api.sends.approve).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Send 2 emails' }));
  tick(LAST_CHANCE_SECONDS);
  vi.useRealTimers();
  await waitFor(() => {
    expect(api.sends.approve).toHaveBeenCalledExactlyOnceWith({
      id: 'send5',
      fingerprint: sampleReview.fingerprint,
    });
  });
});

it('sends nothing when declined', async () => {
  const api = mockApi();
  show();
  await userEvent.click(await screen.findByRole('button', { name: "Don't send" }));
  expect(await screen.findByText('Home')).toBeVisible();
  expect(api.sends.stop).toHaveBeenCalledWith({ id: 'send5' });
  expect(api.sends.approve).not.toHaveBeenCalled();
});

it('is where a prepared send opens, from Home and from History', async () => {
  const draft = { ...sampleSend, id: 'send5', status: 'draft' as const, running: false };
  mockApi({
    sends: {
      get: vi.fn(() => ok(draft)),
      list: vi.fn(() => ok([{ ...draft, preparedBy: 'Helper' }])),
    },
  });
  const { unmount } = show('/send/send5');
  expect(await screen.findByRole('heading', { name: 'Check this send' })).toBeVisible();
  unmount();
  renderWithProviders(<HomePage />);
  expect(await screen.findByText('Helper prepared a send')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Check it: Payment reminder' })).toHaveAttribute(
    'href',
    '/review/send5',
  );
});

it('says a declined send won’t go out, and offers no way to carry on', async () => {
  mockApi({
    sends: {
      get: vi.fn(() =>
        ok({
          ...sampleSend,
          status: 'stopped' as const,
          running: false,
          preparedBy: 'Helper',
          closedBecause: 'declined' as const,
        }),
      ),
    },
  });
  show('/send/send5');
  expect((await screen.findAllByText('Not sent. You chose not to send it.'))[0]).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Carry on sending' })).not.toBeInTheDocument();
});
