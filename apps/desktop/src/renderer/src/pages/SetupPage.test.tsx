import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { mockApi, ok, renderWithProviders, sampleAccount } from '../test/render';
import { SetupPage } from './SetupPage';

describe('SetupPage', () => {
  it('walks through connecting Gmail, naming the sender and sending a test', async () => {
    const api = mockApi({
      accounts: { create: vi.fn(() => ok({ ...sampleAccount, name: 'My Gmail' })) },
    });
    renderWithProviders(<SetupPage />, { route: '/setup' });

    expect(screen.getByRole('listitem', { current: 'step' })).toHaveTextContent('Welcome');
    await userEvent.click(screen.getByRole('button', { name: "Let's start" }));

    // Step 2: provider, with a plain-language heads-up about app passwords.
    const next = screen.getByRole('button', { name: 'Continue' });
    expect(next).toBeDisabled();
    expect(screen.getByText('Choose your email provider to continue.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: /Gmail/ }));
    expect(screen.getByText(/app password” from Gmail/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Continue with Gmail' }));

    // Connect: validated before anything is sent to the provider.
    await userEvent.click(screen.getByRole('button', { name: 'Check and save' }));
    expect(await screen.findByText(/doesn't look like an email address/)).toBeInTheDocument();
    expect(api.accounts.create).not.toHaveBeenCalled();

    await userEvent.type(screen.getByLabelText(/Your email address/), 'asha@example.com');
    await userEvent.type(screen.getByLabelText(/App password/), 'abcd efgh ijkl mnop');
    await userEvent.click(screen.getByRole('button', { name: 'Check and save' }));

    await waitFor(() => {
      expect(api.accounts.create).toHaveBeenCalledWith({
        host: 'smtp.gmail.com',
        port: 587,
        security: 'starttls',
        username: 'asha@example.com',
        address: 'asha@example.com',
        password: 'abcd efgh ijkl mnop',
        provider: 'gmail',
        name: 'My Gmail',
      });
    });

    // Who you are.
    await userEvent.type(await screen.findByLabelText(/Name people see/), 'Asha Kapoor');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => {
      expect(api.senders.create).toHaveBeenCalledWith({
        name: 'Asha Kapoor',
        emailAccountId: 'a1',
        fromName: 'Asha Kapoor',
        fromAddress: 'asha@example.com',
      });
    });

    // Test email.
    await userEvent.click(await screen.findByRole('button', { name: 'Send the test email' }));
    expect(await screen.findByText('Sent! Check your inbox')).toBeInTheDocument();
    expect(api.accounts.sendTestEmail).toHaveBeenCalledWith({ id: 'a1' });
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByRole('heading', { name: "You're all set" })).toBeInTheDocument();
  });

  it('explains a rejected password and does not save the account', async () => {
    const api = mockApi({
      accounts: {
        create: vi.fn(() =>
          Promise.resolve({
            ok: false as const,
            error: { code: 'EMAIL_AUTH_FAILED' as const, messageKey: 'errors.emailAuthFailed' },
          }),
        ),
      },
    });
    renderWithProviders(<SetupPage />, { route: '/setup' });

    await userEvent.click(screen.getByRole('button', { name: "Let's start" }));
    await userEvent.click(screen.getByRole('radio', { name: /Outlook/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Continue with Outlook' }));
    await userEvent.type(screen.getByLabelText(/Your email address/), 'asha@outlook.com');
    await userEvent.type(screen.getByLabelText(/App password/), 'wrong');
    await userEvent.click(screen.getByRole('button', { name: 'Check and save' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/didn't accept the password/);
    // Still on the connect step: nothing moved on.
    expect(screen.getByRole('button', { name: 'Check and save' })).toBeInTheDocument();
    expect(api.senders.create).not.toHaveBeenCalled();
  });

  it('asks for server details for other providers and warns about a weak keyring', async () => {
    mockApi({ app: { getSecurity: vi.fn(() => ok({ secretProtection: 'weak' as const })) } });
    renderWithProviders(<SetupPage />, { route: '/setup' });

    await userEvent.click(screen.getByRole('button', { name: "Let's start" }));
    await userEvent.click(screen.getByRole('radio', { name: /Something else/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Continue with Something else' }));

    expect(await screen.findByText(/no password keyring/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Outgoing mail server/)).toBeVisible();
    await userEvent.type(screen.getByLabelText(/Your email address/), 'me@company.example');
    await userEvent.type(screen.getByLabelText(/^Password/), 'secret');
    await userEvent.click(screen.getByRole('button', { name: 'Check and save' }));
    expect(await screen.findByText('Enter the server name.')).toBeInTheDocument();
  });

  it('blocks saving when passwords cannot be stored safely', async () => {
    mockApi({
      app: { getSecurity: vi.fn(() => ok({ secretProtection: 'unavailable' as const })) },
    });
    renderWithProviders(<SetupPage />, { route: '/setup' });

    await userEvent.click(screen.getByRole('button', { name: "Let's start" }));
    await userEvent.click(screen.getByRole('radio', { name: /iCloud/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Continue with iCloud Mail' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/can't store passwords safely/);
    expect(screen.getByRole('button', { name: 'Check and save' })).toBeDisabled();
  });

  it('connects a sending service whose sign-in name is a fixed word, and sends from the address', async () => {
    const service = {
      ...sampleAccount,
      id: 'a9',
      name: 'My SendGrid',
      provider: 'sendgrid' as const,
      username: 'apikey',
      address: 'hello@brightlane.example',
    };
    const api = mockApi({ accounts: { create: vi.fn(() => ok(service)) } });
    renderWithProviders(<SetupPage />, { route: '/setup' });
    await userEvent.click(screen.getByRole('button', { name: "Let's start" }));

    // The first look is today's six, plus one line for the rest.
    expect(screen.getAllByRole('radio')).toHaveLength(6);
    const more = screen.getByRole('button', { name: 'More providers and sending services' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(more);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByRole('group', { name: 'Sending services' })).toBeVisible();
    expect(screen.getByRole('group', { name: 'Email providers' })).toBeVisible();

    await userEvent.click(screen.getByRole('radio', { name: /SendGrid/ }));
    // Said before anything is typed.
    expect(screen.getByRole('note')).toHaveTextContent(/sends emails for your own domain/);
    await userEvent.click(screen.getByRole('button', { name: 'Continue with SendGrid' }));

    expect(
      screen.getByText(/can't send from a Gmail, Outlook or Yahoo address/),
    ).toBeInTheDocument();
    // The fixed word is never asked for.
    expect(screen.queryByLabelText(/Sign-in name/)).not.toBeInTheDocument();
    await userEvent.type(
      screen.getByLabelText(/The address your emails come from/),
      'hello@brightlane.example',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Check and save' }));
    expect(await screen.findByText('Enter the key first.')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Key from SendGrid/), 'SG.a-key');
    await userEvent.click(screen.getByRole('button', { name: 'Check and save' }));

    await waitFor(() => {
      expect(api.accounts.create).toHaveBeenCalledWith({
        host: 'smtp.sendgrid.net',
        port: 587,
        security: 'starttls',
        username: 'apikey',
        address: 'hello@brightlane.example',
        password: 'SG.a-key',
        provider: 'sendgrid',
        name: 'My SendGrid',
      });
    });

    // The first sender gets the address, not the sign-in name.
    expect(await screen.findByLabelText(/Email address people see/)).toHaveValue(
      'hello@brightlane.example',
    );
    await userEvent.type(screen.getByLabelText(/Name people see/), 'Brightlane');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => {
      expect(api.senders.create).toHaveBeenCalledWith({
        name: 'Brightlane',
        emailAccountId: 'a9',
        fromName: 'Brightlane',
        fromAddress: 'hello@brightlane.example',
      });
    });
    expect(await screen.findByText(/hello@brightlane\.example/)).toBeInTheDocument();
  });

  it('offers a known provider’s settings for an address typed under Something else', async () => {
    mockApi();
    renderWithProviders(<SetupPage />, { route: '/setup' });
    await userEvent.click(screen.getByRole('button', { name: "Let's start" }));
    await userEvent.click(screen.getByRole('radio', { name: /Something else/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Continue with Something else' }));

    const address = screen.getByLabelText(/Your email address/);
    await userEvent.type(address, 'name@brightlane.example');
    expect(screen.queryByText(/This looks like/)).not.toBeInTheDocument();
    await userEvent.clear(address);
    await userEvent.type(address, 'name@aol.com');
    expect(screen.getByRole('status')).toHaveTextContent(
      'This looks like an address from AOL Mail.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Use AOL Mail settings' }));

    // AOL's form, with the address carried over and the server filled in.
    expect(await screen.findByRole('heading', { name: 'Connect AOL Mail' })).toBeInTheDocument();
    expect(screen.getByLabelText(/Your email address/)).toHaveValue('name@aol.com');
    expect(screen.getByLabelText(/App password/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Outgoing mail server/)).toHaveValue('smtp.aol.com');
  });
});
