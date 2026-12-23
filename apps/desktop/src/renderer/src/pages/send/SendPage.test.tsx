import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_PREFERENCES } from '@postloom/contracts';
import { Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { mockApi, ok, renderWithProviders, SAMPLE_LIST, sampleSend } from '../../test/render';
import { SendPage } from './SendPage';

function renderSend(route = '/send') {
  return renderWithProviders(
    <Routes>
      <Route path="/send" element={<SendPage />} />
      <Route path="/send/:id" element={<p>Sending {'progress'}</p>} />
    </Routes>,
    { route },
  );
}

async function pickList() {
  await userEvent.click(await screen.findByRole('button', { name: 'Choose a file…' }));
  await screen.findByText('customers.xlsx');
}

describe('SendPage', () => {
  it('starts by asking for the list of people', async () => {
    mockApi();
    renderSend();
    expect(await screen.findByText('Choose your list of people')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    expect(screen.getByRole('list', { name: 'Send steps' })).toBeInTheDocument();
  });

  it('shows the first rows and the guessed address column', async () => {
    const api = mockApi();
    renderSend();
    await pickList();

    expect(api.recipients.inspect).toHaveBeenCalledWith({
      token: SAMPLE_LIST.token,
      sheet: 'Sheet1',
    });
    expect(screen.getByText('3 people on this list')).toBeInTheDocument();
    const table = screen.getByRole('table', { name: 'The first rows of your list' });
    expect(within(table).getByText('ben@example.com')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /Send to/ })).toHaveValue('Email');
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
  });

  it('says what went wrong when a file can’t be read', async () => {
    mockApi({
      recipients: {
        pick: vi.fn(() =>
          Promise.resolve({
            ok: false as const,
            error: { code: 'VALIDATION_FAILED' as const, messageKey: 'errors.spreadsheetType' },
          }),
        ),
      },
    });
    renderSend();
    await userEvent.click(await screen.findByRole('button', { name: 'Choose a file…' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Excel (.xlsx) and CSV');
  });

  it('checks everyone, previews each person and sends a test with their details', async () => {
    // Straight away: the 10-second wait is covered in ConfirmStep.test.
    const api = mockApi({
      settings: { get: vi.fn(() => ok({ ...DEFAULT_PREFERENCES, confirmBeforeSend: false })) },
    });
    renderSend('/send?template=t1');
    await pickList();
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));

    // Template and sender: the template from the link, the only sender, details matched.
    expect(await screen.findByRole('combobox', { name: 'First Name' })).toHaveValue('First Name');
    expect(screen.getByRole('combobox', { name: /Send as/ })).toHaveValue(
      'Asha (Accounts) <asha@example.com>',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByText('3 emails will be sent from Asha Kapoor.')).toBeInTheDocument();
    expect(api.recipients.check).toHaveBeenCalledWith(
      expect.objectContaining({ templateId: 't1', senderId: 's1', skipRows: [] }),
    );
    expect(await screen.findByText('Person 1 of 3')).toBeInTheDocument();
    expect(await screen.findByText('asha@example.com')).toBeInTheDocument();
    await waitFor(() => {
      expect(api.templates.renderPreview).toHaveBeenCalledWith({
        mjml: expect.stringContaining('Asha') as string,
      });
    });

    await userEvent.click(screen.getByRole('button', { name: 'Next person' }));
    expect(await screen.findByText('Person 2 of 3')).toBeInTheDocument();
    expect(await screen.findByText('ben@example.com')).toBeInTheDocument();

    // A test first; until then Continue waits.
    const next = screen.getAllByRole('button', { name: 'Continue' })[0]!;
    expect(next).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: "Send this person's email to me" }));
    await waitFor(() => {
      expect(api.templates.sendTest).toHaveBeenCalledWith({
        id: 't1',
        senderId: 's1',
        values: { 'First Name': 'Ben', 'Invoice No': 'INV-2' },
      });
    });
    expect(await screen.findByText(/with the details from row 3/)).toBeInTheDocument();

    await userEvent.click(screen.getAllByRole('button', { name: 'Continue' })[0]!);
    expect(
      await screen.findByText('Send 3 emails from Office Gmail as Asha (Accounts)?'),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Send now' }));
    await waitFor(() => {
      expect(api.sends.start).toHaveBeenCalledWith(
        expect.objectContaining({ templateId: 't1', senderId: 's1', skipRows: [] }),
      );
    });
    expect(await screen.findByText('Sending progress')).toBeInTheDocument();
  });

  it('points to a send that isn’t finished', async () => {
    mockApi({
      sends: {
        list: vi.fn(() =>
          ok([
            {
              ...sampleSend,
              status: 'paused' as const,
              running: false,
              pauseReason: 'user' as const,
            },
          ]),
        ),
      },
    });
    renderSend();
    expect(await screen.findByText("A send isn't finished")).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open' })).toHaveAttribute('href', '/send/send1');
  });

  it('shows attachments, and trusts a new folder when asked', async () => {
    const api = mockApi({
      recipients: {
        check: vi.fn(() =>
          ok({
            problems: [
              {
                id: 'attachmentOutside' as const,
                severity: 'worthALook' as const,
                rows: [3],
              },
            ],
            toSendRows: [2, 3, 4],
            leftOut: { skipped: 0, disabled: 0, doNotEmail: 0, duplicate: 0 },
            dailyLimit: 450,
            remainingToday: 450,
            attachments: {
              files: 2,
              bytes: 1_572_864,
              outsideFolders: ['/home/asha/Brochures', '/home/asha/Documents'],
            },
          }),
        ),
        row: vi.fn((input: { rowNo: number }) =>
          ok({
            rowNo: input.rowNo,
            to: ['asha@example.com'],
            cc: [],
            bcc: [],
            values: { 'First Name': 'Asha' },
            attachments: [
              {
                name: 'INV-1.pdf',
                size: 1_048_576,
                problem: null,
                outsideFolder: '/home/asha/Documents',
              },
              { name: 'gone.pdf', size: 0, problem: 'missing' as const, outsideFolder: null },
              { name: 'x.pdf', size: 0, problem: 'network' as const, outsideFolder: null },
            ],
          }),
        ),
      },
    });
    renderSend('/send?template=t1');
    await pickList();
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('combobox', { name: 'First Name' });
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByText('With 2 attached files (1.5 MB).')).toBeInTheDocument();
    expect(await screen.findByText('INV-1.pdf')).toBeInTheDocument();
    expect(screen.getByText('(1.0 MB)')).toBeInTheDocument();
    expect(screen.getByText('(Not found)')).toBeInTheDocument();
    expect(
      screen.getByText(
        "Some files come from 2 folders you haven't used before. Check that you meant to send files from all of them:",
      ),
    ).toBeInTheDocument();
    // One row can name several folders; everything the button would trust is shown.
    const folders = screen.getByRole('group', { name: "Folders you haven't used before" });
    expect(folders).toHaveTextContent('/home/asha/Brochures');
    expect(folders).toHaveTextContent('/home/asha/Documents');
    expect(screen.getByText('From /home/asha/Documents')).toBeInTheDocument();
    expect(screen.getByText('(On another computer, not opened)')).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', { name: 'These are fine, trust these folders' }),
    );
    await waitFor(() => {
      expect(api.recipients.approveFolders).toHaveBeenCalledWith({
        token: SAMPLE_LIST.token,
        folders: expect.arrayContaining([expect.any(String)]) as string[],
      });
    });
  });

  it('says which addresses on the "Do not email" list are left off, without blocking', async () => {
    const check = vi.fn((input: { skipRows: number[] }) =>
      ok({
        problems:
          input.skipRows.length > 0
            ? []
            : [
                {
                  id: 'doNotEmailSome' as const,
                  severity: 'worthALook' as const,
                  rows: [2, 4, 9],
                  leftOff: [
                    { rowNo: 2, addresses: ['ben@example.com', 'boss@example.com'] },
                    { rowNo: 4, addresses: ['audit@example.com'] },
                  ],
                },
              ],
        toSendRows: input.skipRows.length > 0 ? [3] : [2, 3, 4, 9],
        leftOut: { skipped: input.skipRows.length, disabled: 0, doNotEmail: 0, duplicate: 0 },
        dailyLimit: 450,
        remainingToday: 450,
        attachments: { files: 0, bytes: 0, outsideFolders: [] },
      }),
    );
    mockApi({ recipients: { check } });
    renderSend('/send?template=t1');
    await pickList();
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('combobox', { name: 'First Name' });
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));

    const problem = await screen.findByText(
      '3 rows have an address on your “Do not email” list. Their emails go without those addresses.',
    );
    const worthALook = screen.getByRole('region', { name: 'Worth a look' });
    expect(worthALook).toContainElement(problem);
    expect(screen.queryByRole('region', { name: 'Must fix before sending' })).toBeNull();
    const rows = within(worthALook).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      'Row 2: not sent to ben@example.com, boss@example.com',
      'Row 4: not sent to audit@example.com',
    ]);
    expect(within(worthALook).getByText('and 1 more row.')).toBeInTheDocument();
    expect(
      within(worthALook).getByText(/Everyone else in the row still gets the email/),
    ).toBeInTheDocument();
    // A note, not an alarm; and a test email is all that stands before Continue.
    expect(problem.closest('[data-problem="doNotEmailSome"]')).toHaveAttribute('role', 'note');
    expect(screen.getByText('4 emails will be sent from Asha Kapoor.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Continue without a test' }));
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();

    // Or leave the whole rows out.
    await userEvent.click(screen.getByRole('button', { name: 'Leave these rows out' }));
    await waitFor(() => {
      expect(check).toHaveBeenLastCalledWith(expect.objectContaining({ skipRows: [2, 4, 9] }));
    });
  });

  it('leaves out rows with problems when asked, and can put them back', async () => {
    const check = vi.fn((input: { skipRows: number[] }) =>
      ok({
        problems:
          input.skipRows.length > 0
            ? []
            : [{ id: 'invalidAddress' as const, severity: 'mustFix' as const, rows: [4] }],
        toSendRows: input.skipRows.length > 0 ? [2, 3] : [2, 3, 4],
        leftOut: { skipped: input.skipRows.length, disabled: 0, doNotEmail: 0, duplicate: 0 },
        dailyLimit: 450,
        remainingToday: 450,
        attachments: { files: 0, bytes: 0, outsideFolders: [] },
      }),
    );
    mockApi({ recipients: { check } });
    renderSend('/send?template=t1');
    await pickList();
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('combobox', { name: 'First Name' });
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));

    const problem = await screen.findByText("1 row has an email address that isn't valid.");
    expect(screen.getByRole('region', { name: 'Must fix before sending' })).toContainElement(
      problem,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Leave these rows out' }));
    expect(await screen.findByText('Left out: 1 you chose.')).toBeInTheDocument();
    expect(check).toHaveBeenLastCalledWith(expect.objectContaining({ skipRows: [4] }));

    await userEvent.click(screen.getByRole('button', { name: 'Put back the rows I left out' }));
    await waitFor(() => {
      expect(check).toHaveBeenLastCalledWith(expect.objectContaining({ skipRows: [] }));
    });
  });
});
