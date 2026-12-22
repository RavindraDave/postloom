import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { mockApi, ok, renderWithProviders } from '../test/render';
import { SignInStartOffer, SignInStartSetting } from './SignInStart';

const LABEL = 'Open Postloom when I sign in to this computer';
const off = { how: 'switch' as const, on: false, needsApproval: false };
const on = { how: 'switch' as const, on: true, needsApproval: false };

describe('opening Postloom at sign-in', () => {
  it('is off until the person switches it on, and shows what the computer answered', async () => {
    const api = mockApi({ app: { signInStart: vi.fn(() => ok(off)) } });
    renderWithProviders(<SignInStartSetting />);
    const toggle = await screen.findByRole('switch', { name: new RegExp(LABEL) });
    expect(toggle).not.toBeChecked();
    expect(api.app.setSignInStart).not.toHaveBeenCalled();

    await userEvent.click(toggle);
    expect(api.app.setSignInStart).toHaveBeenCalledWith({ on: true });
    await waitFor(() => {
      expect(toggle).toBeChecked();
    });
    await userEvent.click(toggle);
    expect(api.app.setSignInStart).toHaveBeenLastCalledWith({ on: false });
    await waitFor(() => {
      expect(toggle).not.toBeChecked();
    });
  });

  it('stays off when the computer did not take it, and says what to do on a Mac', async () => {
    const api = mockApi({
      app: {
        signInStart: vi.fn(() => ok(off)),
        setSignInStart: vi.fn(() => ok({ how: 'switch' as const, on: false, needsApproval: true })),
      },
    });
    renderWithProviders(<SignInStartSetting />);
    const toggle = await screen.findByRole('switch', { name: new RegExp(LABEL) });
    await userEvent.click(toggle);
    expect(await screen.findByRole('status')).toHaveTextContent(
      'macOS wants you to allow this first.',
    );
    expect(toggle).not.toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: 'Open Login Items' }));
    expect(api.app.openStartupSettings).toHaveBeenCalled();
  });

  it('sends Store installs to Windows Settings, with no switch of its own', async () => {
    const api = mockApi({
      app: { signInStart: vi.fn(() => ok({ how: 'windowsSettings' as const })) },
    });
    renderWithProviders(<SignInStartSetting />);
    expect(await screen.findByText(/came from the Microsoft Store/)).toBeInTheDocument();
    expect(screen.getByText(/can't see whether it is on/)).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open Windows startup settings' }));
    expect(api.app.openStartupSettings).toHaveBeenCalled();
    expect(api.app.setSignInStart).not.toHaveBeenCalled();
  });

  it('shows nothing where it can not be offered', async () => {
    const api = mockApi({
      app: { signInStart: vi.fn(() => ok({ how: 'unavailable' as const })) },
    });
    const { container } = renderWithProviders(<SignInStartSetting />);
    await waitFor(() => {
      expect(api.app.signInStart).toHaveBeenCalled();
    });
    expect(container.querySelector('input, button')).toBeNull();
  });

  it('says so when the change failed, and changes nothing', async () => {
    mockApi({
      app: {
        signInStart: vi.fn(() => ok(off)),
        setSignInStart: vi.fn(() =>
          Promise.resolve({
            ok: false as const,
            error: { code: 'UNEXPECTED' as const, messageKey: 'errors.unexpected' },
          }),
        ),
      },
    });
    renderWithProviders(<SignInStartSetting />);
    const toggle = await screen.findByRole('switch', { name: new RegExp(LABEL) });
    await userEvent.click(toggle);
    expect(await screen.findByRole('alert')).toHaveTextContent("Postloom couldn't change this.");
    expect(toggle).not.toBeChecked();
  });
});

describe('the offer made when a send is scheduled', () => {
  it('offers the switch with its own reason, and stays once accepted', async () => {
    const api = mockApi({ app: { signInStart: vi.fn(() => ok(off)) } });
    renderWithProviders(<SignInStartOffer />);
    const toggle = await screen.findByRole('switch', { name: new RegExp(LABEL) });
    expect(screen.getByText(/you don't have to remember to open it/)).toBeInTheDocument();
    await userEvent.click(toggle);
    expect(api.app.setSignInStart).toHaveBeenCalledWith({ on: true });
    await waitFor(() => {
      expect(toggle).toBeChecked();
    });
    expect(screen.getByRole('switch', { name: new RegExp(LABEL) })).toBeInTheDocument();
  });

  it('has nothing to offer when it is already on', async () => {
    const api = mockApi({ app: { signInStart: vi.fn(() => ok(on)) } });
    const { container } = renderWithProviders(<SignInStartOffer />);
    await waitFor(() => {
      expect(api.app.signInStart).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(container.querySelector('input')).toBeNull();
    });
  });
});
