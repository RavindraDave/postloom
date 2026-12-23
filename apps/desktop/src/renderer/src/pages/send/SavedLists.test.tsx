import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { mockApi, ok, renderWithProviders, SAMPLE_LIST } from '../../test/render';
import { SendPage } from './SendPage';

const ID = '22222222-2222-4222-8222-222222222222';
const saved = () =>
  ok([{ id: ID, name: 'Customers', fileName: 'customers.xlsx', sheet: 'Sheet1' }]);
const mapping = { to: 'Email', cc: null, bcc: null, enabled: null, attachments: null };

describe('saved lists', () => {
  it('saves the chosen list under a name', async () => {
    const api = mockApi();
    renderWithProviders(<SendPage />);
    await userEvent.click(screen.getByRole('button', { name: 'Choose a file…' }));
    await userEvent.click(await screen.findByRole('button', { name: /Save this list/ }));
    const name = screen.getByLabelText('Name for this list');
    expect(name).toHaveFocus();
    expect(name).toHaveValue('customers');
    await userEvent.clear(name);
    await userEvent.type(name, ' Office {Enter}');
    expect(api.recipients.save).toHaveBeenCalledWith({
      token: SAMPLE_LIST.token,
      sheet: 'Sheet1',
      name: 'Office',
      mapping,
    });
    expect(await screen.findByText('List saved')).toBeInTheDocument();
  });

  it('opens a saved list with its own columns, and says if they changed', async () => {
    const api = mockApi({
      recipients: {
        saved: vi.fn(saved),
        openSaved: vi.fn(() =>
          ok({
            list: SAMPLE_LIST,
            name: 'Customers',
            sheet: 'Sheet1',
            mapping: { ...mapping, cc: 'First Name' },
            columnsChanged: true,
          }),
        ),
      },
    });
    renderWithProviders(<SendPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Use the list Customers' }));
    expect(api.recipients.openSaved).toHaveBeenCalledWith({ id: ID });
    expect(await screen.findByText(/columns in this file have changed/)).toBeInTheDocument();
    expect(await screen.findByRole('combobox', { name: 'Copy to (Cc)' })).toHaveValue('First Name');
    // Saving again offers the same name, and says what that does.
    await userEvent.click(screen.getByRole('button', { name: /Save this list/ }));
    expect(screen.getByText(/replaces the saved list called “Customers”/)).toBeInTheDocument();
  });

  it('goes back to the saved columns after a look at another sheet', async () => {
    const two = { ...SAMPLE_LIST, sheets: [...SAMPLE_LIST.sheets, { name: 'Old', rowCount: 1 }] };
    mockApi({
      recipients: {
        saved: vi.fn(saved),
        openSaved: vi.fn(() =>
          ok({
            list: two,
            name: 'Customers',
            sheet: 'Sheet1',
            mapping: { ...mapping, to: 'Invoice No' },
            columnsChanged: false,
          }),
        ),
      },
    });
    renderWithProviders(<SendPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Use the list Customers' }));
    const to = () => screen.findByRole('combobox', { name: /^Send to/ });
    const pick = async (sheet: RegExp) => {
      await userEvent.click(screen.getByRole('combobox', { name: 'Sheet' }));
      await userEvent.click(await screen.findByRole('option', { name: sheet }));
    };
    expect(await to()).toHaveValue('Invoice No');
    await pick(/^Old/);
    expect(await to()).toHaveValue('Email');
    await pick(/^Sheet1/);
    expect(await to()).toHaveValue('Invoice No');
  });

  it('removes one without touching the file', async () => {
    const api = mockApi({ recipients: { saved: vi.fn(saved) } });
    renderWithProviders(<SendPage />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Remove the saved list Customers' }),
    );
    expect(api.recipients.forgetSaved).toHaveBeenCalledWith({ id: ID });
    expect(
      await screen.findByText(/customers\.xlsx itself hasn't been changed/),
    ).toBeInTheDocument();
  });
});
