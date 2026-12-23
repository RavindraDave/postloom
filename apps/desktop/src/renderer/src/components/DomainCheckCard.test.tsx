import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DKIM_STATES, DMARC_STATES, SPF_STATES, type DomainCheck } from '@postloom/core';
import { describe, expect, it, vi } from 'vitest';
import en from '../i18n/en.json';
import { mockApi, ok, renderWithProviders, sampleSender } from '../test/render';
import { DomainCheckCard } from './DomainCheckCard';

const own = {
  domain: 'brightlane.example',
  kind: 'own',
  spf: 'ok',
  dkim: 'ok',
  dmarc: 'ok',
  include: '_spf.google.com',
} as const;

async function show(result: DomainCheck) {
  const api = mockApi({ senders: { checkDomain: vi.fn(() => ok(result)) } });
  renderWithProviders(
    <DomainCheckCard sender={{ ...sampleSender, fromAddress: 'a@brightlane.example' }} />,
  );
  expect(api.senders.checkDomain).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Check brightlane.example' }));
  await screen.findByRole('button', { name: 'Check again' });
  expect(api.senders.checkDomain).toHaveBeenCalledWith({ id: 's1' });
}

describe('DomainCheckCard', () => {
  it('looks only when asked, and says when all is well', async () => {
    await show(own);
    expect(screen.getAllByText('Good')).toHaveLength(3);
    expect(screen.queryByText(/send this to your IT team/)).not.toBeInTheDocument();
  });

  it('gives the text to add, and who can add it', async () => {
    await show({ ...own, spf: 'missing', dkim: 'unsure', dmarc: 'missing' });
    expect(screen.getByText(/v=spf1 include:_spf\.google\.com ~all/)).toBeInTheDocument();
    expect(screen.getByText(/_dmarc\.brightlane\.example with: v=DMARC1; p=none/)).toBeVisible();
    expect(screen.getAllByText('Needs a change')).toHaveLength(2);
    expect(screen.getByText("Can't tell from here")).toBeInTheDocument();
    expect(screen.getByText(/send this to your IT team/)).toBeInTheDocument();
  });

  it('names no record when the provider’s own is not known', async () => {
    await show({ ...own, spf: 'missing', include: null });
    expect(screen.getByText(/Ask your email provider which SPF record/)).toBeInTheDocument();
  });

  it('warns about an address at another provider', async () => {
    await show({ kind: 'mismatch', domain: 'gmail.com' });
    expect(screen.getByText(/through a different email provider/)).toBeInTheDocument();
  });

  it('has words for everything a check can find', () => {
    expect(Object.keys(en.domainCheck.spf)).toEqual(expect.arrayContaining([...SPF_STATES]));
    expect(Object.keys(en.domainCheck.dkim)).toEqual(expect.arrayContaining([...DKIM_STATES]));
    expect(Object.keys(en.domainCheck.dmarc)).toEqual(expect.arrayContaining([...DMARC_STATES]));
  });
});
