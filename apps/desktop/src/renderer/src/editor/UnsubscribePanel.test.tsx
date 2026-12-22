import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { TemplateLook } from '@postloom/editor';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { mockApi, renderWithProviders } from '../test/render';
import { UnsubscribePanel } from './UnsubscribePanel';

const USUAL =
  "If you'd rather not get these emails, reply to this email to tell me and I won't email you again.";

function Harness({
  initial,
  noSender = false,
  onChange,
}: {
  initial?: TemplateLook['unsubscribe'];
  noSender?: boolean;
  onChange: (next: TemplateLook['unsubscribe']) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <UnsubscribePanel
      value={value}
      replyAddress={noSender ? undefined : 'accounts@example.com'}
      onChange={(next) => {
        setValue(next);
        onChange(next);
      }}
    />
  );
}

describe('UnsubscribePanel', () => {
  it('is off to begin with, and says little', () => {
    mockApi();
    renderWithProviders(<Harness onChange={vi.fn()} />);
    expect(
      screen.getByRole('switch', { name: /Tell people how to stop these emails/ }),
    ).not.toBeChecked();
    expect(screen.queryByRole('textbox', { name: 'The line' })).not.toBeInTheDocument();
  });

  it('turns on with the usual wording, and explains that people reply to ask', async () => {
    mockApi();
    const onChange = vi.fn();
    renderWithProviders(<Harness onChange={onChange} />);

    await userEvent.click(
      screen.getByRole('switch', { name: /Tell people how to stop these emails/ }),
    );

    expect(onChange).toHaveBeenLastCalledWith({ text: USUAL });
    expect(screen.getByRole('textbox', { name: 'The line' })).toHaveValue(USUAL);
    expect(screen.getByText(/Postloom doesn't read your mailbox/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '“Do not email” list' })).toHaveAttribute(
      'href',
      expect.stringMatching(/\/settings\/do-not-email$/),
    );
    expect(
      screen.getByText(/writes an email with the subject “Unsubscribe” to accounts@example.com/),
    ).toBeInTheDocument();
  });

  it('saves the wording as typed, on one line', async () => {
    mockApi();
    const onChange = vi.fn();
    renderWithProviders(<Harness initial={{ text: 'Old words' }} onChange={onChange} />);

    const line = screen.getByRole('textbox', { name: 'The line' });
    expect(line).toHaveValue('Old words');
    await userEvent.clear(line);
    await userEvent.type(line, 'Reply STOP{Enter}and I will stop.');

    expect(onChange).toHaveBeenLastCalledWith({ text: 'Reply STOP and I will stop.' });
    expect(line).toHaveValue('Reply STOP and I will stop.');
    expect(line).toHaveAttribute('maxlength', '300');
  });

  it('uses the usual wording when the box is emptied', async () => {
    mockApi();
    const onChange = vi.fn();
    renderWithProviders(<Harness initial={{ text: 'Old words' }} onChange={onChange} />);

    await userEvent.clear(screen.getByRole('textbox', { name: 'The line' }));

    expect(onChange).toHaveBeenLastCalledWith({ text: USUAL });
    expect(screen.getByRole('textbox', { name: 'The line' })).toHaveValue('');
  });

  it('turns off again, keeping what was typed in case it is wanted back', async () => {
    mockApi();
    const onChange = vi.fn();
    renderWithProviders(<Harness initial={{ text: 'My words' }} onChange={onChange} />);
    const toggle = screen.getByRole('switch', { name: /Tell people how to stop these emails/ });

    await userEvent.click(toggle);
    expect(onChange).toHaveBeenLastCalledWith(undefined);
    await userEvent.click(toggle);
    expect(onChange).toHaveBeenLastCalledWith({ text: 'My words' });
  });

  it('speaks of the sender’s reply address when no sender is chosen yet', () => {
    mockApi();
    renderWithProviders(<Harness initial={{ text: 'x' }} noSender onChange={vi.fn()} />);
    expect(screen.getByText(/to the sender's reply address/)).toBeInTheDocument();
  });
});
