import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { mockApi, ok, renderWithProviders, sampleAiApps } from '../test/render';
import { AiAppsPage } from './AiAppsPage';
import { SettingsPage } from './SettingsPage';

it('explains what an AI app sees before it is switched on', async () => {
  const api = mockApi();
  renderWithProviders(<AiAppsPage />);
  await userEvent.click(await screen.findByRole('switch', { name: /^Let AI apps connect/ }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText(/may leave your computer/)).toBeVisible();
  expect(api.aiApps.setOn).not.toHaveBeenCalled();
  await userEvent.click(within(dialog).getByRole('button', { name: 'Turn on' }));
  expect(api.aiApps.setOn).toHaveBeenCalledWith({ on: true });
});

it('shows a new key once, with ready-made settings', async () => {
  const api = mockApi({ aiApps: { status: vi.fn(() => ok({ ...sampleAiApps, on: true })) } });
  renderWithProviders(<AiAppsPage />);
  await userEvent.type(await screen.findByLabelText('Name'), 'My helper');
  await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
  // The address stays on the page; only the key is shown once.
  expect(screen.getByLabelText('Address for your AI apps')).toHaveValue(
    'http://127.0.0.1:50000/mcp',
  );
  const dialog = await screen.findByRole('dialog', { name: 'Connect My helper' });
  expect(api.aiApps.connect).toHaveBeenCalledWith({ name: 'My helper' });
  expect(within(dialog).getByLabelText('Key')).toHaveValue('postloom_sample');
  expect(within(dialog).getByLabelText('Address')).toHaveValue('http://127.0.0.1:50000/mcp');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  await vi.waitFor(() => {
    expect(screen.queryByDisplayValue(/postloom_sample/)).not.toBeInTheDocument();
  });
});

it('changes what one app may use, and removes it only after asking', async () => {
  const app = {
    id: 'app1',
    name: 'Helper',
    hasKey: false,
    seesPeople: false,
    lastUsedAt: null,
    files: [
      { id: 'file1', name: 'customers.xlsx', folder: '/home/asha/2026' },
      { id: 'file2', name: 'customers.xlsx', folder: '/home/asha/2025' },
    ],
  };
  const activity = [
    { at: '2026-09-24T09:00:00.000Z', appName: null, what: 'refused', detail: 'browser' },
  ];
  const answer = () => vi.fn(() => ok({ ...sampleAiApps, on: true, apps: [app], activity }));
  const api = mockApi({
    aiApps: { status: answer(), setSeesPeople: answer(), addFile: answer(), removeFile: answer() },
  });
  renderWithProviders(<AiAppsPage />);
  expect(await screen.findByText(/needs a new key/)).toBeVisible();
  expect(screen.getByText('Turned away: it came from a web page')).toBeVisible();

  await userEvent.click(screen.getByRole('switch', { name: /^Let this app see people's details/ }));
  expect(api.aiApps.setSeesPeople).toHaveBeenCalledWith({ id: 'app1', on: true });
  await userEvent.click(screen.getByRole('button', { name: 'Add a spreadsheet: Helper' }));
  expect(api.aiApps.addFile).toHaveBeenCalledWith({ id: 'app1' });
  await userEvent.click(
    screen.getByRole('button', { name: "Don't let it use customers.xlsx from /home/asha/2026" }),
  );
  expect(api.aiApps.removeFile).toHaveBeenCalledWith({ id: 'app1', fileId: 'file1' });

  await userEvent.click(screen.getByRole('button', { name: 'Remove: Helper' }));
  expect(api.aiApps.remove).not.toHaveBeenCalled();
  await userEvent.click(await screen.findByRole('button', { name: 'Remove this app' }));
  expect(api.aiApps.remove).toHaveBeenCalledWith({ id: 'app1' });
});

it('is not offered in Settings yet', async () => {
  mockApi();
  renderWithProviders(<SettingsPage />);
  expect(await screen.findByRole('link', { name: 'Open the list' })).toBeVisible();
  expect(screen.queryByText(/AI app/)).not.toBeInTheDocument();
});
