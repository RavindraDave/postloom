import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { mockApi, ok, renderWithProviders, sampleAccount, sampleSender } from '../test/render';
import { SendersPage } from './SendersPage';

describe('SendersPage', () => {
  it('points to setup when no email account is connected', async () => {
    mockApi({ accounts: { list: vi.fn(() => ok([])) }, senders: { list: vi.fn(() => ok([])) } });
    renderWithProviders(<SendersPage />);

    expect(await screen.findByText('Connect your email first')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New sender' })).toBeDisabled();
  });

  it('shows where each sending setting comes from', async () => {
    mockApi({
      senders: {
        list: vi.fn(() =>
          ok([
            {
              ...sampleSender,
              effective: {
                delayMs: { value: 5000, source: 'account' as const },
                dailyLimit: { value: 500, source: 'provider' as const },
              },
            },
          ]),
        ),
      },
    });
    renderWithProviders(<SendersPage />);

    expect(await screen.findByText('Same as the Office Gmail account')).toBeInTheDocument();
    expect(screen.getByText('5 seconds')).toBeInTheDocument();
    expect(screen.getByText('Gmail allows about 500 a day')).toBeInTheDocument();
  });

  it('lets a sender set its own pace, and go back to the inherited one', async () => {
    const api = mockApi();
    renderWithProviders(<SendersPage />);

    await userEvent.click(await screen.findByRole('button', { name: 'Change for this sender' }));
    const seconds = screen.getByLabelText('Seconds between emails');
    await userEvent.clear(seconds);
    await userEvent.type(seconds, '8');
    await userEvent.click(screen.getAllByRole('button', { name: 'Save changes' }).at(-1)!);

    await waitFor(() => {
      expect(api.senders.update).toHaveBeenCalledWith({ id: 's1', delayMs: 8000 });
    });
  });

  it('adds a sender through the chosen account', async () => {
    const api = mockApi();
    renderWithProviders(<SendersPage />);

    await userEvent.click(await screen.findByRole('button', { name: 'New sender' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a sender' });
    await userEvent.type(within(dialog).getByLabelText(/Name people see/), 'Club News');
    await userEvent.type(within(dialog).getByLabelText(/Replies go to/), 'not-an-email');
    await userEvent.type(within(dialog).getByLabelText(/\(Cc, optional\)/), 'boss');
    await userEvent.type(
      within(dialog).getByLabelText(/\(Bcc, optional\)/),
      'a@example.com; b@example.com',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add sender' }));
    expect(within(dialog).getAllByText(/doesn't look like an email address/)).toHaveLength(2);

    expect(within(dialog).getByText(/“boss” doesn't look like/)).toBeInTheDocument();
    expect(api.senders.create).not.toHaveBeenCalled();

    await userEvent.clear(within(dialog).getByLabelText(/Replies go to/));
    await userEvent.type(within(dialog).getByLabelText(/\(Cc, optional\)/), '@example.com');
    // The signature has its own editor (checked end to end); none is needed to add a sender.
    expect(within(dialog).getByRole('textbox', { name: 'Signature' })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add sender' }));
    await waitFor(() => {
      expect(api.senders.create).toHaveBeenCalledWith({
        name: 'Club News',
        emailAccountId: 'a1',
        fromName: 'Club News',
        fromAddress: 'asha@example.com',
        replyTo: null,
        defaultCc: ['boss@example.com'],
        defaultBcc: ['a@example.com', 'b@example.com'],
        signature: null,
      });
    });
  });

  it('shows account status and explains why an account in use cannot be removed', async () => {
    const api = mockApi();
    renderWithProviders(<SendersPage />);

    // One account and one sender: one page, no tabs to tell them apart.
    const card = await screen.findByRole('region', { name: 'Office Gmail' });
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Email account' })).toBeInTheDocument();
    expect(within(card).getByText('Working')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Remove' })).toBeDisabled();
    expect(
      within(card).getByText(/Used by 1 sender\. Move or remove it first/),
    ).toBeInTheDocument();

    await userEvent.click(within(card).getByRole('button', { name: 'Send me a test email' }));
    expect(api.accounts.sendTestEmail).toHaveBeenCalledWith({ id: 'a1' });
    expect(await screen.findByText(/Test email sent to asha@example.com/)).toBeInTheDocument();
  });

  it('guides fixing an account whose password stopped working', async () => {
    const broken = { ...sampleAccount, lastTestOk: false };
    const other = {
      ...sampleAccount,
      id: 'a2',
      name: 'Home mail',
      username: 'asha@home.example',
      address: 'asha@home.example',
    };
    // With a second account, accounts get their own tab, flagged when one needs you.
    const api = mockApi({ accounts: { list: vi.fn(() => ok([broken, other])) } });
    renderWithProviders(<SendersPage />);

    const tab = await screen.findByRole('tab', { name: /Email accounts/ });
    expect(tab).toHaveTextContent('1 needs you');
    await userEvent.click(tab);

    const card = await screen.findByRole('region', { name: 'Office Gmail' });
    expect(within(card).getByText('Needs you')).toBeInTheDocument();
    expect(
      within(card).getByText('Office Gmail stopped accepting the saved password'),
    ).toBeInTheDocument();

    await userEvent.type(within(card).getByLabelText(/New app password/), 'new pass');
    await userEvent.click(within(card).getByRole('button', { name: 'Check and save' }));

    await waitFor(() => {
      expect(api.accounts.update).toHaveBeenCalledWith({ id: 'a1', password: 'new pass' });
    });
    expect(await screen.findByText('Office Gmail is working again')).toBeInTheDocument();
  });

  it('does not pass off its own cautious limit as the provider’s', async () => {
    mockApi({
      accounts: { list: vi.fn(() => ok([{ ...sampleAccount, provider: 'yahoo' as const }])) },
      senders: {
        list: vi.fn(() =>
          ok([
            {
              ...sampleSender,
              effective: {
                delayMs: { value: 2000, source: 'app' as const },
                dailyLimit: { value: 500, source: 'provider' as const },
              },
            },
          ]),
        ),
      },
    });
    renderWithProviders(<SendersPage />);

    expect(
      await screen.findByText('Postloom keeps Yahoo Mail to 500 a day to be safe'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/allows about/)).not.toBeInTheDocument();
  });

  it('asks for a new key, and sends it only as the key', async () => {
    const broken = {
      ...sampleAccount,
      name: 'Postmark',
      provider: 'postmark' as const,
      username: 'key',
      address: 'hello@brightlane.example',
      lastTestOk: false,
    };
    const api = mockApi({ accounts: { list: vi.fn(() => ok([broken])) } });
    renderWithProviders(<SendersPage />);

    const card = await screen.findByRole('region', { name: 'Postmark' });
    // The card shows the address.
    expect(within(card).getByText(/hello@brightlane\.example/)).toBeInTheDocument();
    await userEvent.type(within(card).getByLabelText(/New key from Postmark/), 'new-token');
    await userEvent.click(within(card).getByRole('button', { name: 'Check and save' }));
    await waitFor(() => {
      expect(api.accounts.update).toHaveBeenCalledWith({ id: 'a1', password: 'new-token' });
    });
  });

  describe('editing an account', () => {
    const openEdit = async (account = sampleAccount, senders = [sampleSender]) => {
      const api = mockApi({
        accounts: {
          list: vi.fn(() => ok([account])),
          update: vi.fn(() => ok(account)),
        },
        senders: { list: vi.fn(() => ok(senders)) },
      });
      renderWithProviders(<SendersPage />);
      const card = await screen.findByRole('region', { name: account.name });
      await userEvent.click(within(card).getByRole('button', { name: 'Edit' }));
      const dialog = await screen.findByRole('dialog', { name: `Edit ${account.name}` });
      return { api, dialog: within(dialog) };
    };

    it('sends only what changed', async () => {
      const { api, dialog } = await openEdit();
      const name = dialog.getByLabelText(/Name of this account/);
      await userEvent.clear(name);
      await userEvent.type(name, 'Front desk');
      await userEvent.type(dialog.getByLabelText(/Wait between emails/), '5');
      await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => {
        expect(api.accounts.update).toHaveBeenCalledWith({
          id: 'a1',
          name: 'Front desk',
          delayMs: 5000,
        });
      });
    });

    it('asks before a limit above the provider’s published figure, naming it', async () => {
      const { api, dialog } = await openEdit();
      expect(dialog.getByText(/Gmail allows about 500 a day\./)).toBeInTheDocument();
      await userEvent.type(dialog.getByLabelText(/Most emails a day from this account/), '2000');
      await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));

      // Nothing is saved on the first click.
      const warning = await dialog.findByRole('alert');
      expect(warning).toHaveTextContent('Send up to 2000 emails a day?');
      expect(warning).toHaveTextContent(
        "Gmail's published limit is about 500 emails a day for ordinary accounts.",
      );
      expect(api.accounts.update).not.toHaveBeenCalled();

      await userEvent.click(dialog.getByRole('button', { name: 'Yes, allow 2000 a day' }));
      await waitFor(() => {
        expect(api.accounts.update).toHaveBeenCalledWith({
          id: 'a1',
          dailyLimit: 2000,
          confirmLimitAboveProvider: true,
        });
      });
    });

    it('says the figure is Postloom’s own where the provider publishes none, and can keep it', async () => {
      const { api, dialog } = await openEdit({ ...sampleAccount, provider: 'yahoo' });
      const limit = dialog.getByLabelText(/Most emails a day from this account/);
      await userEvent.type(limit, '800');
      await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
      expect(await dialog.findByRole('alert')).toHaveTextContent(
        "Yahoo Mail doesn't publish a daily limit. 500 a day is Postloom's own cautious figure.",
      );
      await userEvent.click(dialog.getByRole('button', { name: 'Keep it at 500' }));
      expect(dialog.getByLabelText(/Most emails a day from this account/)).toHaveValue('500');
      expect(api.accounts.update).not.toHaveBeenCalled();
      // At the figure itself there is nothing to confirm.
      await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => {
        expect(api.accounts.update).toHaveBeenCalledWith({ id: 'a1', dailyLimit: 500 });
      });
    });

    it('does not ask again below a limit that was already confirmed', async () => {
      const { api, dialog } = await openEdit({
        ...sampleAccount,
        dailyLimit: 2000,
        limitAboveProviderConfirmed: true,
      });
      const limit = dialog.getByLabelText(/Most emails a day from this account/);
      await userEvent.clear(limit);
      await userEvent.type(limit, '1500');
      await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => {
        expect(api.accounts.update).toHaveBeenCalledWith({ id: 'a1', dailyLimit: 1500 });
      });
    });

    it('wants the password typed again for a different server', async () => {
      const { api, dialog } = await openEdit();
      await userEvent.click(dialog.getByRole('button', { name: 'Show server details' }));
      const host = dialog.getByLabelText(/Outgoing mail server/);
      await userEvent.clear(host);
      await userEvent.type(host, 'smtp.elsewhere.example');
      await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
      expect(
        dialog.getByText(/A saved password is never sent to a different server/),
      ).toBeInTheDocument();
      expect(api.accounts.update).not.toHaveBeenCalled();

      await userEvent.type(dialog.getByLabelText(/New app password/), 'typed again');
      await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => {
        expect(api.accounts.update).toHaveBeenCalledWith({
          id: 'a1',
          host: 'smtp.elsewhere.example',
          password: 'typed again',
        });
      });
    });

    it('offers to move the senders that send from the old address', async () => {
      const { api, dialog } = await openEdit();
      const address = dialog.getByLabelText(/Your email address/);
      await userEvent.clear(address);
      await userEvent.type(address, 'hello@example.com');
      const move = dialog.getByRole('checkbox', {
        name: 'Also change the 1 sender that sends from asha@example.com',
      });
      expect(move).toBeChecked();
      await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => {
        expect(api.accounts.update).toHaveBeenCalledWith({
          id: 'a1',
          address: 'hello@example.com',
          updateSenderAddresses: true,
        });
      });
    });

    it('keeps the address and server of a signed-in account out of reach', async () => {
      const { api, dialog } = await openEdit({ ...sampleAccount, auth: 'google' });
      expect(dialog.getByText(/Signed in with Google as asha@example\.com/)).toBeInTheDocument();
      expect(dialog.queryByLabelText(/Your email address/)).not.toBeInTheDocument();
      expect(dialog.queryByRole('button', { name: 'Show server details' })).not.toBeInTheDocument();
      await userEvent.type(dialog.getByLabelText(/Most emails a day from this account/), '100');
      await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => {
        expect(api.accounts.update).toHaveBeenCalledWith({ id: 'a1', dailyLimit: 100 });
      });
    });

    it('speaks of a key, not a password, for a sending service that needs fixing', async () => {
      const broken = {
        ...sampleAccount,
        name: 'Newsletters',
        provider: 'sendgrid' as const,
        username: 'apikey',
        lastTestOk: false,
      };
      mockApi({ accounts: { list: vi.fn(() => ok([broken])) } });
      renderWithProviders(<SendersPage />);
      const card = await screen.findByRole('region', { name: 'Newsletters' });
      expect(
        within(card).getByText('Newsletters stopped accepting the saved key'),
      ).toBeInTheDocument();
      expect(within(card).getByText(/the key was removed or replaced/)).toBeInTheDocument();
      expect(within(card).queryByText(/password/)).not.toBeInTheDocument();
    });
  });
});
