import { MAX_DO_NOT_EMAIL_TEXT, type DoNotEmailEntry } from '@postloom/contracts';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { mockApi, ok, renderWithProviders } from '../test/render';
import { DoNotEmailPage } from './DoNotEmailPage';

const entry = (email: string, reason = '', day = 20): DoNotEmailEntry => ({
  email,
  reason,
  addedAt: `2026-09-${String(day)}T09:00:00.000Z`,
});

const BEN = entry('ben@example.com', 'Asked to stop', 24);
const CARA = entry('cara@example.com', '', 22);

/** A fake list held in memory, answering like the real one. */
function fakeList(start: DoNotEmailEntry[]) {
  let entries = [...start];
  return {
    list: vi.fn((input: { search: string; offset: number; limit: number }) => {
      const matching = entries.filter(
        (item) => item.email.includes(input.search) || item.reason.includes(input.search),
      );
      return ok({
        entries: matching.slice(input.offset, input.offset + input.limit),
        matching: matching.length,
        total: entries.length,
      });
    }),
    remove: vi.fn((input: { email: string }) => {
      entries = entries.filter((item) => item.email !== input.email);
      return ok({ ok: true as const });
    }),
  };
}

function renderPage(overrides: Parameters<typeof mockApi>[0] = {}) {
  const api = mockApi(overrides);
  renderWithProviders(
    <Routes>
      <Route path="/settings/do-not-email" element={<DoNotEmailPage />} />
      <Route path="/settings" element={<p>Settings page</p>} />
      <Route path="/help/:topic" element={<p>Help article</p>} />
    </Routes>,
    { route: '/settings/do-not-email' },
  );
  return api;
}

describe('DoNotEmailPage', () => {
  it('explains the list when nobody is on it, with the way back to Settings', async () => {
    renderPage();
    expect(
      screen.getByRole('heading', { level: 1, name: '“Do not email” list' }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Nobody is on the list yet')).toBeInTheDocument();
    expect(screen.getByTestId('do-not-email-count')).toHaveTextContent('Nobody is on the list.');
    // Nothing to search or page through yet.
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Help: The “Do not email” list' })).toHaveAttribute(
      'href',
      '/help/do-not-email',
    );

    await userEvent.click(screen.getByRole('link', { name: 'Settings' }));
    expect(await screen.findByText('Settings page')).toBeInTheDocument();
  });

  it('shows each address with its note and the day it was added', async () => {
    renderPage({ doNotEmail: fakeList([BEN, CARA]) });
    const table = await screen.findByRole('table', { name: '“Do not email” list' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(rows[1]).toHaveTextContent('ben@example.com');
    expect(rows[1]).toHaveTextContent('Asked to stop');
    expect(rows[1]).toHaveTextContent('Sep 24, 2026');
    expect(rows[2]).toHaveTextContent('cara@example.com');
    expect(rows[2]).toHaveTextContent('No note');
    expect(screen.getByTestId('do-not-email-count')).toHaveTextContent(
      '2 addresses are on the list.',
    );
    expect(screen.getByText('Showing 1 to 2 of 2')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Pages of the list' })).not.toBeInTheDocument();
  });

  it('adds one address with a note, and says so', async () => {
    const api = renderPage();
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Email addresses' }),
      'ben@example.com',
    );
    await userEvent.type(screen.getByRole('textbox', { name: 'Why (optional)' }), 'Asked to stop');
    await userEvent.click(screen.getByRole('button', { name: 'Add to the list' }));

    expect(await screen.findByText('1 address added to the list.')).toBeInTheDocument();
    expect(api.doNotEmail.add).toHaveBeenCalledWith({
      text: 'ben@example.com',
      reason: 'Asked to stop',
    });
    // Ready for the next one, and the list is read again.
    expect(screen.getByRole('textbox', { name: 'Email addresses' })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'Why (optional)' })).toHaveValue('');
    await waitFor(() => {
      expect(api.doNotEmail.list).toHaveBeenCalledTimes(2);
    });
  });

  it('adds several pasted at once and reports each kind, keeping what needs fixing', async () => {
    const api = renderPage({
      doNotEmail: {
        add: vi.fn(() =>
          ok({ added: 3, alreadyThere: 2, notValid: 2, notValidShown: ['Ben', 'cara@'] }),
        ),
      },
    });
    const box = screen.getByRole('textbox', { name: 'Email addresses' });
    await userEvent.click(box);
    await userEvent.paste('a@example.com, b@example.com\nBen cara@');
    await userEvent.click(screen.getByRole('button', { name: 'Add to the list' }));

    const result = await screen.findByText('3 addresses added to the list.');
    const status = result.closest('[role="status"]');
    expect(status).toHaveTextContent('2 were already on the list.');
    expect(status).toHaveTextContent(
      "2 weren't email addresses, so they weren't added: Ben, cara@",
    );
    expect(api.doNotEmail.add).toHaveBeenCalledWith({
      text: 'a@example.com, b@example.com\nBen cara@',
    });
    expect(box).toHaveValue('Ben\ncara@');
  });

  it('says how many more pieces were not addresses than it can show', async () => {
    renderPage({
      doNotEmail: {
        add: vi.fn(() =>
          ok({ added: 0, alreadyThere: 1, notValid: 25, notValidShown: ['x', 'y'] }),
        ),
      },
    });
    const box = screen.getByRole('textbox', { name: 'Email addresses' });
    await userEvent.type(box, 'lots of words');
    await userEvent.click(screen.getByRole('button', { name: 'Add to the list' }));
    const already = await screen.findByText('1 was already on the list.');
    expect(already.closest('[role="status"]')).toHaveTextContent(
      "25 weren't email addresses, so they weren't added: x, y and 23 more.",
    );
    // Not everything came back, so what was typed is left alone.
    expect(box).toHaveValue('lots of words');
  });

  it('says when there was no address in what was typed, and does nothing for an empty box', async () => {
    const api = renderPage({
      doNotEmail: {
        add: vi.fn(() => ok({ added: 0, alreadyThere: 0, notValid: 0, notValidShown: [] })),
      },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Add to the list' }));
    expect(api.doNotEmail.add).not.toHaveBeenCalled();

    await userEvent.type(screen.getByRole('textbox', { name: 'Email addresses' }), ',;');
    await userEvent.click(screen.getByRole('button', { name: 'Add to the list' }));
    expect(
      await screen.findByText(
        "Postloom couldn't find an email address in that. Check it and try again.",
      ),
    ).toBeInTheDocument();
  });

  it('refuses more than can be added in one go, before sending it', async () => {
    const api = renderPage();
    const box = screen.getByRole('textbox', { name: 'Email addresses' });
    fireEvent.change(box, { target: { value: 'a'.repeat(MAX_DO_NOT_EMAIL_TEXT + 1) } });
    expect(screen.getByText(/That's too much to add in one go/)).toBeInTheDocument();
    expect(box).toBeInvalid();
    await userEvent.click(screen.getByRole('button', { name: 'Add to the list' }));
    expect(api.doNotEmail.add).not.toHaveBeenCalled();
  });

  it('shows an error when adding fails, in plain words', async () => {
    renderPage({
      doNotEmail: {
        add: vi.fn(() =>
          Promise.resolve({
            ok: false as const,
            error: { code: 'UNEXPECTED' as const, messageKey: 'errors.unexpected' },
          }),
        ),
      },
    });
    await userEvent.type(screen.getByRole('textbox', { name: 'Email addresses' }), 'a@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Add to the list' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Something went wrong. Please try again.',
    );
    expect(screen.getByRole('textbox', { name: 'Email addresses' })).toHaveValue('a@example.com');
  });

  it('shows an error when the list cannot be read', async () => {
    renderPage({
      doNotEmail: {
        list: vi.fn(() =>
          Promise.resolve({
            ok: false as const,
            error: { code: 'UNEXPECTED' as const, messageKey: 'errors.databaseDamaged' },
          }),
        ),
      },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Postloom couldn't read its saved information.",
    );
  });

  it('searches the list, and says when nothing matches', async () => {
    const list = fakeList([BEN, CARA]);
    renderPage({ doNotEmail: list });
    const search = await screen.findByRole('searchbox', { name: 'Search the list' });
    await userEvent.type(search, 'cara');
    await waitFor(() => {
      expect(list.list).toHaveBeenLastCalledWith({ search: 'cara', offset: 0, limit: 50 });
    });
    await waitFor(() => {
      expect(screen.queryByText('ben@example.com')).not.toBeInTheDocument();
    });
    expect(screen.getByText('cara@example.com')).toBeInTheDocument();
    expect(screen.getByText('Showing 1 to 1 of 1')).toBeInTheDocument();
    // The count is of the whole list, not of the matches.
    expect(screen.getByTestId('do-not-email-count')).toHaveTextContent(
      '2 addresses are on the list.',
    );

    await userEvent.clear(search);
    await userEvent.type(search, 'zzz');
    expect(await screen.findByText('Nothing on the list matches “zzz”.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('shows a long list a page at a time, and a new search starts at its first page', async () => {
    const many = Array.from({ length: 1_204 }, (_, i) => entry(`person${String(i)}@example.com`));
    const list = fakeList(many);
    renderPage({ doNotEmail: list });
    expect(await screen.findByText('Showing 1 to 50 of 1,204')).toBeInTheDocument();
    expect(screen.getByTestId('do-not-email-count')).toHaveTextContent(
      '1,204 addresses are on the list.',
    );
    // Only one page of rows is on screen (plus the header).
    expect(screen.getAllByRole('row')).toHaveLength(51);

    await userEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(await screen.findByText('Showing 51 to 100 of 1,204')).toBeInTheDocument();
    expect(list.list).toHaveBeenLastCalledWith({ search: '', offset: 50, limit: 50 });
    expect(screen.getByRole('button', { name: 'Page 2' })).toHaveAttribute('aria-current', 'page');

    // person12, person120 to person129 and person1200 to person1203.
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search the list' }), 'person12');
    expect(await screen.findByText('Showing 1 to 15 of 15')).toBeInTheDocument();
    expect(list.list).toHaveBeenLastCalledWith({ search: 'person12', offset: 0, limit: 50 });
  });

  it('asks before taking someone off, saying they can be emailed again', async () => {
    const list = fakeList([BEN, CARA]);
    renderPage({ doNotEmail: list });
    await userEvent.click(
      await screen.findByRole('button', { name: 'Take off the list: ben@example.com' }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Take this person off the list?' });
    expect(dialog).toHaveTextContent(
      'Postloom will be able to email ben@example.com again, starting with your next send.',
    );

    // Changing your mind leaves them on.
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep on the list' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(list.remove).not.toHaveBeenCalled();

    await userEvent.click(
      screen.getByRole('button', { name: 'Take off the list: ben@example.com' }),
    );
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Take off the list' }),
    );
    expect(
      await screen.findByText(
        'ben@example.com was taken off the list. Postloom can email them again.',
      ),
    ).toBeInTheDocument();
    expect(list.remove).toHaveBeenCalledWith({ email: 'ben@example.com' });
    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: 'Take off the list: ben@example.com' }),
      ).toBeNull();
    });
    expect(screen.getByTestId('do-not-email-count')).toHaveTextContent('1 address is on the list.');
  });

  it('steps back a page when the last row of the last page is taken off', async () => {
    const many = Array.from({ length: 51 }, (_, i) =>
      entry(`person${String(i).padStart(2, '0')}@example.com`),
    );
    const list = fakeList(many);
    renderPage({ doNotEmail: list });
    await userEvent.click(await screen.findByRole('button', { name: 'Next page' }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Take off the list: person50@example.com' }),
    );
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Take off the list' }),
    );
    expect(await screen.findByText('Showing 1 to 50 of 50')).toBeInTheDocument();
  });

  it('can be used with the keyboard alone', async () => {
    const list = fakeList([BEN]);
    const api = renderPage({ doNotEmail: list });
    await screen.findByRole('table');
    const box = screen.getByRole('textbox', { name: 'Email addresses' });
    box.focus();
    await userEvent.keyboard('dan@example.com');
    await userEvent.tab();
    expect(screen.getByRole('textbox', { name: 'Why (optional)' })).toHaveFocus();
    // Enter in the note sends the form.
    await userEvent.keyboard('Bounced{Enter}');
    await waitFor(() => {
      expect(api.doNotEmail.add).toHaveBeenCalledWith({
        text: 'dan@example.com',
        reason: 'Bounced',
      });
    });

    screen.getByRole('button', { name: 'Take off the list: ben@example.com' }).focus();
    await userEvent.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog');
    // Escape closes the question without taking anyone off.
    await userEvent.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(list.remove).not.toHaveBeenCalled();
    expect(dialog).not.toBeInTheDocument();
  });
});
