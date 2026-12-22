import { Anchor, Radio, Stack, Text } from '@mantine/core';
import { PROVIDER_IDS, PROVIDER_PRESETS, type ProviderId } from '@postloom/core';
import { IconCheck, IconChevronDown, IconChevronRight } from '@tabler/icons-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import classes from './ProviderPicker.module.css';

interface ProviderPickerProps {
  value: ProviderId | null;
  onChange: (provider: ProviderId) => void;
}

/** The providers most people use, shown straight away. */
const FIRST: readonly ProviderId[] = ['gmail', 'outlook', 'yahoo', 'zoho', 'icloud', 'other'];
const MORE = PROVIDER_IDS.filter((id) => !FIRST.includes(id));
const MORE_MAILBOXES = MORE.filter((id) => PROVIDER_PRESETS[id].kind === 'mailbox');
const MORE_SERVICES = MORE.filter((id) => PROVIDER_PRESETS[id].kind === 'service');

/**
 * Big, keyboard-friendly provider tiles (a radio group underneath). The
 * common providers come first; the rest wait behind one "More" line so the
 * first look stays simple.
 */
export function ProviderPicker({ value, onChange }: ProviderPickerProps) {
  const { t } = useTranslation();
  const moreId = useId();
  const [moreOpened, setMoreOpened] = useState(false);
  // A choice from the longer list is never hidden behind the closed line.
  const showMore = moreOpened || (value !== null && MORE.includes(value));

  const tile = (id: ProviderId) => {
    const selected = value === id;
    // Sending services need no second line: their group says who they are for.
    const hint = t(`accounts.providers.${id}.hint`, { defaultValue: '' });
    return (
      <Radio.Card
        key={id}
        value={id}
        className={classes.tile}
        data-selected={selected || undefined}
        radius="lg"
      >
        <span className={classes.badge} data-provider={id} aria-hidden>
          {id === 'other' ? '@' : PROVIDER_PRESETS[id].label.charAt(0)}
        </span>
        <span className={classes.text}>
          <Text fw={650}>{t(`accounts.providers.${id}.label`)}</Text>
          {hint && (
            <Text size="sm" c="var(--pl-muted)">
              {hint}
            </Text>
          )}
        </span>
        {selected && <IconCheck className={classes.check} size={20} aria-hidden />}
      </Radio.Card>
    );
  };

  const group = (ids: ProviderId[], heading: string, hint?: string) => {
    if (ids.length === 0) return null;
    return (
      <div role="group" aria-label={heading}>
        <Text fw={650} aria-hidden>
          {heading}
        </Text>
        {hint && (
          <Text size="sm" c="var(--pl-muted)">
            {hint}
          </Text>
        )}
        <div className={classes.grid} data-more>
          {ids.map(tile)}
        </div>
      </div>
    );
  };

  return (
    <Radio.Group
      value={value}
      onChange={(next) => {
        onChange(next);
      }}
      label={t('accounts.providerLabel')}
      labelProps={{ className: classes.label }}
    >
      <div className={classes.grid}>{FIRST.map(tile)}</div>
      {MORE.length > 0 && (
        <>
          <Anchor
            component="button"
            type="button"
            className={classes.more}
            onClick={() => {
              setMoreOpened(!showMore);
            }}
            aria-expanded={showMore}
            aria-controls={moreId}
          >
            {showMore ? (
              <IconChevronDown size={16} aria-hidden />
            ) : (
              <IconChevronRight size={16} aria-hidden />
            )}
            {t('accounts.moreProviders')}
          </Anchor>
          <div id={moreId} hidden={!showMore}>
            <Stack gap="md" pt="sm">
              {group(MORE_MAILBOXES, t('accounts.groupMailboxes'))}
              {group(MORE_SERVICES, t('accounts.groupServices'), t('accounts.groupServicesHint'))}
            </Stack>
          </div>
        </>
      )}
    </Radio.Group>
  );
}
