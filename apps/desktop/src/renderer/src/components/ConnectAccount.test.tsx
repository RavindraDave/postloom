import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { mockApi, ok, renderWithProviders, sampleAccount } from '../test/render';
import { ConnectAccount } from './ConnectAccount';

const withSignIn = () =>
  mockApi({
    accounts: {
      signInProviders: vi.fn(() => ok(['google', 'microsoft'] as ('google' | 'microsoft')[])),
    },
  });

describe('ConnectAccount', () => {
  it('signs Gmail in with Google, with an app password still on offer', async () => {
    const api = withSignIn();
    const onConnected = vi.fn();
    renderWithProviders(<ConnectAccount provider="gmail" onConnected={onConnected} />);

    await userEvent.click(await screen.findByRole('button', { name: 'Sign in with Google' }));
    await waitFor(() => {
      expect(onConnected).toHaveBeenCalled();
    });
    expect(api.accounts.signIn).toHaveBeenCalledWith({ provider: 'google' });

    await userEvent.click(screen.getByRole('button', { name: 'Use an app password instead' }));
    expect(screen.queryByRole('button', { name: 'Sign in with Google' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '← Sign in with Google instead' }));
    expect(screen.getByRole('button', { name: 'Sign in with Google' })).toBeInTheDocument();
  });

  it('says so when signing in doesn’t finish', async () => {
    mockApi({
      accounts: {
        signInProviders: vi.fn(() => ok(['microsoft'] as ('google' | 'microsoft')[])),
        signIn: vi.fn(() =>
          Promise.resolve({
            ok: false as const,
            error: { code: 'EMAIL_AUTH_FAILED' as const, messageKey: 'errors.signInCancelled' },
          }),
        ),
      },
    });
    renderWithProviders(<ConnectAccount provider="outlook" onConnected={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in with Microsoft' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Signing in was cancelled');
  });

  it('asks for a password where the build or provider has no sign-in', async () => {
    mockApi();
    renderWithProviders(<ConnectAccount provider="gmail" onConnected={vi.fn()} />);
    expect(await screen.findByLabelText(/app password/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Sign in with/ })).not.toBeInTheDocument();
    expect(sampleAccount.auth).toBe('password');
  });

  it('asks a service for its own sign-in name, never assuming the address', async () => {
    const api = mockApi();
    renderWithProviders(<ConnectAccount provider="brevo" onConnected={vi.fn()} />);

    await userEvent.type(
      await screen.findByLabelText(/The address your emails come from/),
      'hello@brightlane.example',
    );
    await userEvent.type(screen.getByLabelText(/Key from Brevo/), 'a-key');
    await userEvent.click(screen.getByRole('button', { name: 'Check and save' }));
    expect(await screen.findByText('Enter the sign-in name from Brevo.')).toBeInTheDocument();
    expect(api.accounts.create).not.toHaveBeenCalled();

    await userEvent.type(screen.getByLabelText(/Sign-in name from Brevo/), '9f2c@smtp-brevo.com');
    await userEvent.click(screen.getByRole('button', { name: 'Check and save' }));
    await waitFor(() => {
      expect(api.accounts.create).toHaveBeenCalledWith(
        expect.objectContaining({
          host: 'smtp-relay.brevo.com',
          username: '9f2c@smtp-brevo.com',
          address: 'hello@brightlane.example',
          password: 'a-key',
          provider: 'brevo',
        }),
      );
    });
  });

  it('asks once for a token that is both sign-in name and key, and sends it only as the key', async () => {
    const api = mockApi();
    renderWithProviders(<ConnectAccount provider="postmark" onConnected={vi.fn()} />);

    await userEvent.type(
      await screen.findByLabelText(/The address your emails come from/),
      'hello@brightlane.example',
    );
    expect(screen.queryByLabelText(/Sign-in name/)).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Key from Postmark/), 'server-token');
    await userEvent.click(screen.getByRole('button', { name: 'Check and save' }));
    await waitFor(() => {
      expect(api.accounts.create).toHaveBeenCalledWith(
        expect.objectContaining({
          host: 'smtp.postmarkapp.com',
          port: 587,
          security: 'starttls',
          username: 'key',
          password: 'server-token',
        }),
      );
    });
    // The token is the secret: it never travels or is kept as a sign-in name.
    const sent = vi.mocked(api.accounts.create).mock.calls[0]?.[0];
    expect(JSON.stringify({ ...sent, password: undefined })).not.toContain('server-token');
  });

  it('builds the server from a region code, and takes nothing else for one', async () => {
    const api = mockApi();
    renderWithProviders(<ConnectAccount provider="ses" onConnected={vi.fn()} />);

    await userEvent.type(
      await screen.findByLabelText(/The address your emails come from/),
      'hello@brightlane.example',
    );
    await userEvent.type(screen.getByLabelText(/Sign-in name from Amazon SES/), 'AKIAEXAMPLE');
    await userEvent.type(screen.getByLabelText(/Key from Amazon SES/), 'a-key');
    const region = screen.getByLabelText(/Your Amazon SES region/);
    await userEvent.type(region, 'eu-west-1.evil.example');
    await userEvent.click(screen.getByRole('button', { name: 'Check and save' }));
    expect(await screen.findByText(/Enter the region code, for example eu-west-1/)).toBeVisible();
    expect(api.accounts.create).not.toHaveBeenCalled();

    await userEvent.clear(region);
    await userEvent.type(region, 'eu-west-1');
    await userEvent.click(screen.getByRole('button', { name: 'Check and save' }));
    await waitFor(() => {
      expect(api.accounts.create).toHaveBeenCalledWith(
        expect.objectContaining({
          host: 'email-smtp.eu-west-1.amazonaws.com',
          username: 'AKIAEXAMPLE',
          provider: 'ses',
        }),
      );
    });
  });

  it('lets the person pick between a provider’s servers', async () => {
    const api = mockApi();
    renderWithProviders(<ConnectAccount provider="mailgun" onConnected={vi.fn()} />);

    await userEvent.selectOptions(
      await screen.findByLabelText(/Where your Mailgun account is/),
      'Europe',
    );
    await userEvent.type(
      screen.getByLabelText(/The address your emails come from/),
      'hello@brightlane.example',
    );
    await userEvent.type(
      screen.getByLabelText(/Sign-in name from Mailgun/),
      'postmaster@mg.brightlane.example',
    );
    await userEvent.type(screen.getByLabelText(/Key from Mailgun/), 'a-key');
    await userEvent.click(screen.getByRole('button', { name: 'Check and save' }));
    await waitFor(() => {
      expect(api.accounts.create).toHaveBeenCalledWith(
        expect.objectContaining({ host: 'smtp.eu.mailgun.org' }),
      );
    });
  });

  it('explains a refused key in its own words', async () => {
    mockApi({
      accounts: {
        create: vi.fn(() =>
          Promise.resolve({
            ok: false as const,
            error: { code: 'EMAIL_AUTH_FAILED' as const, messageKey: 'errors.emailAuthFailed' },
          }),
        ),
      },
    });
    renderWithProviders(<ConnectAccount provider="resend" onConnected={vi.fn()} />);
    await userEvent.type(
      await screen.findByLabelText(/The address your emails come from/),
      'hello@brightlane.example',
    );
    await userEvent.type(screen.getByLabelText(/Key from Resend/), 'wrong');
    await userEvent.click(screen.getByRole('button', { name: 'Check and save' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Resend didn't accept the key.");
    expect(alert).not.toHaveTextContent(/app password/);
  });

  it('tells GMX users what to switch on, without promising their normal password works', async () => {
    mockApi();
    renderWithProviders(<ConnectAccount provider="gmx" onConnected={vi.fn()} />);
    expect(await screen.findByText(/switch on POP3 and IMAP access/)).toBeInTheDocument();
    expect(screen.getByText(/app-specific password instead/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Your GMX address ends in/)).toHaveValue('mail.gmx.com');
  });
});
