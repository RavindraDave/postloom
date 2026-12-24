import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { mockApi, ok, renderWithProviders, SAMPLE_LIST } from '../../test/render';
import { SendPage } from './SendPage';

const FOLLOW_UP = {
  list: SAMPLE_LIST,
  sheet: 'Sheet1',
  mapping: { to: 'Email', cc: null, bcc: null, enabled: null, attachments: null },
  templateName: 'Payment reminder',
  senderId: 's1',
  sentAt: '2026-09-25T09:00:00.000Z',
};

it('starts with everyone, and takes out who replied, in the check and the preview', async () => {
  const api = mockApi();
  renderWithProviders(<SendPage />, { route: '/send?followUp=send1&template=t1' });
  const asha = await screen.findByRole('checkbox', { name: 'asha@example.com' });
  expect(api.recipients.openFollowUp).toHaveBeenCalledWith({ id: 'send1' });
  expect(asha).toBeChecked();
  expect(screen.getByRole('status')).toHaveTextContent('2 of 2 will get the follow-up');

  await userEvent.click(asha);
  expect(screen.getByRole('status')).toHaveTextContent('1 of 2 will get the follow-up');
  await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
  await userEvent.click(await screen.findByRole('combobox', { name: 'Template' }));
  await userEvent.click((await screen.findAllByRole('option'))[0] as HTMLElement);
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
  });
  await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
  await waitFor(() => {
    expect(api.recipients.check).toHaveBeenCalledWith(
      expect.objectContaining({ leaveOut: ['asha@example.com'], skipRows: [], senderId: 's1' }),
    );
  });
  // "Put them back" is for rows left out in the check, never for people who replied.
  await screen.findByRole('button', { name: "Send this person's email to me" });
  await waitFor(() => {
    expect(api.recipients.row).toHaveBeenCalledWith(
      expect.objectContaining({ leaveOut: ['asha@example.com'] }),
    );
  });
  expect(screen.queryByRole('button', { name: /^Put back/ })).not.toBeInTheDocument();
});

it('needs at least one person', async () => {
  mockApi();
  renderWithProviders(<SendPage />, { route: '/send?followUp=send1' });
  await userEvent.click(await screen.findByRole('button', { name: 'Untick everyone' }));
  expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
  await userEvent.click(screen.getByRole('button', { name: 'Tick everyone' }));
  expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
});

it('finds someone in a long list, showing part of it at a time', async () => {
  mockApi({
    recipients: {
      openFollowUp: vi.fn(() =>
        ok({
          ...FOLLOW_UP,
          people: Array.from({ length: 150 }, (_, index) => ({
            to: `p${String(index)}@example.com`,
            details: '',
          })),
        }),
      ),
    },
  });
  renderWithProviders(<SendPage />, { route: '/send?followUp=send1' });
  await screen.findByRole('button', { name: 'Show more (50 left)' });
  expect(screen.getAllByRole('checkbox')).toHaveLength(100);
  await userEvent.type(screen.getByLabelText('Find someone'), 'P149@');
  expect(screen.getByRole('checkbox')).toHaveAccessibleName('p149@example.com');
});
