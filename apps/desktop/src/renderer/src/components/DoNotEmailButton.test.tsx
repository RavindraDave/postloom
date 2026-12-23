import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { mockApi, renderWithProviders } from '../test/render';
import { DoNotEmailButton } from './DoNotEmailButton';

describe('DoNotEmailButton', () => {
  it('asks first, then adds the person with the note', async () => {
    const api = mockApi();
    renderWithProviders(<DoNotEmailButton addresses={['ben@example.com']} onList={false} />);
    await userEvent.click(
      screen.getByRole('button', { name: "Don't email again: ben@example.com" }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Stop emailing this person?' });
    expect(dialog).toHaveTextContent(
      'Postloom will add ben@example.com to your “Do not email” list and never send to them again',
    );
    expect(api.doNotEmail.add).not.toHaveBeenCalled();

    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Why (optional)' }), 'Asked');
    await userEvent.click(within(dialog).getByRole('button', { name: "Don't email again" }));
    await waitFor(() => {
      expect(api.doNotEmail.add).toHaveBeenCalledWith({ text: 'ben@example.com', reason: 'Asked' });
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('does nothing when the person changes their mind', async () => {
    const api = mockApi();
    renderWithProviders(<DoNotEmailButton addresses={['ben@example.com']} onList={false} />);
    await userEvent.click(screen.getByRole('button', { name: /Don't email/ }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(api.doNotEmail.add).not.toHaveBeenCalled();
  });

  it('lists every address of a row that has several', async () => {
    const api = mockApi();
    renderWithProviders(
      <DoNotEmailButton addresses={['ben@example.com', 'ben@work.example']} onList={false} />,
    );
    await userEvent.click(screen.getByRole('button', { name: /Don't email/ }));
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['ben@example.com', 'ben@work.example']);
    await userEvent.click(within(dialog).getByRole('button', { name: "Don't email again" }));
    await waitFor(() => {
      expect(api.doNotEmail.add).toHaveBeenCalledWith({
        text: 'ben@example.com\nben@work.example',
      });
    });
  });

  it('keeps the question open and explains when adding fails', async () => {
    mockApi({
      doNotEmail: {
        add: vi.fn(() =>
          Promise.resolve({
            ok: false as const,
            error: { code: 'UNEXPECTED' as const, messageKey: 'errors.unexpected' },
          }),
        ),
      },
    });
    renderWithProviders(<DoNotEmailButton addresses={['ben@example.com']} onList={false} />);
    await userEvent.click(screen.getByRole('button', { name: /Don't email/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: "Don't email again" }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Something went wrong. Please try again.',
    );
  });

  it('says so, with no button, when they are on the list already', () => {
    mockApi();
    renderWithProviders(<DoNotEmailButton addresses={['ben@example.com']} onList />);
    expect(screen.getByText('On your “Do not email” list')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows nothing for a row with no real address', () => {
    mockApi();
    const { container } = renderWithProviders(<DoNotEmailButton addresses={[]} onList={false} />);
    expect(container.querySelector('button')).toBeNull();
    expect(screen.queryByText(/Do not email/)).not.toBeInTheDocument();
  });
});
