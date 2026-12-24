import { Alert, Button, Group, Paper, Stack, Text, Title } from '@mantine/core';
import type { SenderInfo } from '@postloom/contracts';
import type { DomainCheck } from '@postloom/core';
import { IconAlertTriangle } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { errorKey } from '../api/ipc';
import { useCheckDomain } from '../api/queries';
import { StatusPill, type StatusTone } from './StatusPill';

const TONES: Record<string, StatusTone> = {
  ok: 'success',
  present: 'neutral',
  service: 'neutral',
  unsure: 'neutral',
};

/** Checks that a sender's domain lets its email account send for it, when asked to. */
export function DomainCheckCard({ sender }: { sender: SenderInfo }) {
  const { t } = useTranslation();
  const check = useCheckDomain();
  const domain = sender.fromAddress.split('@').pop() ?? '';

  return (
    <Paper withBorder p="lg" radius="lg" component="section" aria-label={t('domainCheck.title')}>
      <Title order={3} size="h5" mb="xs">
        {t('domainCheck.title')}
      </Title>
      <Stack gap="md">
        <Text size="sm">{t('domainCheck.intro', { domain })}</Text>
        <div aria-live="polite">
          {check.error && (
            <Alert color="red" icon={<IconAlertTriangle size={20} />}>
              {t(errorKey(check.error))}
            </Alert>
          )}
          {check.data && <Result result={check.data} />}
        </div>
        <Group>
          <Button
            variant="default"
            loading={check.isPending}
            onClick={() => {
              check.mutate({ id: sender.id });
            }}
          >
            {t(check.data ? 'domainCheck.again' : 'domainCheck.check', { domain })}
          </Button>
        </Group>
      </Stack>
    </Paper>
  );
}

function Result({ result }: { result: DomainCheck }) {
  const { t } = useTranslation();
  const { domain } = result;
  if (result.kind !== 'own') {
    return (
      <Alert color={result.kind === 'provider' ? 'green' : 'yellow'}>
        {t(`domainCheck.${result.kind}`, { domain })}
      </Alert>
    );
  }
  const { include } = result;
  const parts = [
    // Without a known provider, the advice can't name what to add.
    { part: 'spf', state: result.spf, noInclude: result.spf === 'missing' && !include },
    { part: 'dkim', state: result.dkim, noInclude: false },
    { part: 'dmarc', state: result.dmarc, noInclude: false },
  ];
  return (
    <Stack gap="md">
      {parts.map(({ part, state, noInclude }) => {
        const tone = TONES[state] ?? 'warning';
        return (
          <div key={part}>
            <Group gap="xs" mb={4}>
              <Text fw={600} size="sm">
                {t(`domainCheck.${part}.name`)}
              </Text>
              <StatusPill tone={tone}>{t(`domainCheck.status.${tone}`)}</StatusPill>
            </Group>
            <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
              {t(`domainCheck.${part}.${noInclude ? 'missingUnknown' : state}`, {
                domain,
                include,
              })}
            </Text>
          </div>
        );
      })}
      {parts.some(({ state }) => !(state in TONES)) && (
        <Text size="sm" c="dimmed">
          {t('domainCheck.whoCanFix')}
        </Text>
      )}
    </Stack>
  );
}
