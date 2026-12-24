import {
  Alert,
  Button,
  Checkbox,
  Group,
  Loader,
  Paper,
  ScrollArea,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import type { IpcOutput } from '@postloom/contracts';
import { IconInfoCircle, IconSearch } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

export type FollowUp = IpcOutput<'recipients:openFollowUp'>;

/** People listed at a time: a long list of boxes would be slow. */
const SHOWN = 100;

/** Step 1 of a follow-up: everyone who got the first email, to take out whoever replied. */
export function FollowUpStep({
  followUp,
  leftOut,
  onLeftOut,
}: {
  followUp: FollowUp;
  /** Rows of the people taken out. */
  leftOut: number[];
  onLeftOut: (rows: number[]) => void;
}) {
  const { t, i18n } = useTranslation();
  const [search, setSearch] = useState('');
  const [shown, setShown] = useState(SHOWN);
  const { people } = followUp;
  const out = new Set(leftOut);
  const isOut = (person: FollowUp['people'][number]) => person.rows.some((row) => out.has(row));
  const typed = search.trim().toLowerCase();
  const found = people.filter((person) =>
    `${person.to} ${person.details}`.toLowerCase().includes(typed),
  );
  const when = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }).format(
    new Date(followUp.sentAt),
  );

  return (
    <Stack gap="lg">
      <Stack gap={4}>
        <Title order={2} size="h3">
          {t('send.followUp.title')}
        </Title>
        <Text c="var(--pl-ink-soft)">
          {t('send.followUp.first', { template: followUp.templateName, when })}
        </Text>
      </Stack>
      <Alert color="yellow" icon={<IconInfoCircle />} role="note">
        {t('send.followUp.replies')}
      </Alert>
      <Paper withBorder radius="lg" p="lg">
        <Stack gap="md">
          <Group justify="space-between">
            <Text fw={700} role="status">
              {t('send.followUp.chosen', {
                count: people.filter((person) => !isOut(person)).length,
                total: people.length,
              })}
            </Text>
            <Group gap="xs">
              <Button
                size="xs"
                variant="default"
                onClick={() => {
                  onLeftOut([]);
                }}
              >
                {t('send.followUp.all')}
              </Button>
              <Button
                size="xs"
                variant="default"
                onClick={() => {
                  onLeftOut(people.flatMap((person) => person.rows));
                }}
              >
                {t('send.followUp.none')}
              </Button>
            </Group>
          </Group>
          <TextInput
            label={t('send.followUp.search')}
            leftSection={<IconSearch size={16} />}
            value={search}
            onChange={(event) => {
              setSearch(event.currentTarget.value);
              setShown(SHOWN);
            }}
          />
          <ScrollArea.Autosize
            mah={420}
            type="auto"
            viewportProps={{ role: 'group', 'aria-label': t('send.followUp.title') }}
          >
            <Stack gap="sm" p={4}>
              {found.slice(0, shown).map((person) => (
                <Checkbox
                  key={person.rows[0]}
                  label={person.to}
                  description={person.details || undefined}
                  checked={!isOut(person)}
                  onChange={(event) => {
                    const others = leftOut.filter((row) => !person.rows.includes(row));
                    onLeftOut(event.currentTarget.checked ? others : [...others, ...person.rows]);
                  }}
                />
              ))}
              {found.length === 0 && <Text>{t('send.followUp.notFound')}</Text>}
              {found.length > shown && (
                <Button
                  variant="subtle"
                  w="fit-content"
                  onClick={() => {
                    setShown(shown + SHOWN);
                  }}
                >
                  {t('send.followUp.more', { count: found.length - shown })}
                </Button>
              )}
            </Stack>
          </ScrollArea.Autosize>
          <Text size="sm" c="var(--pl-muted)">
            {t('send.followUp.notes')}
          </Text>
        </Stack>
      </Paper>
    </Stack>
  );
}

export function FollowUpLoading() {
  const { t } = useTranslation();
  return (
    <Group gap="sm">
      <Loader size="sm" />
      <Text>{t('send.followUp.reading')}</Text>
    </Group>
  );
}
