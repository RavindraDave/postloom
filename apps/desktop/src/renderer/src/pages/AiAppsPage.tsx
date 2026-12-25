import {
  ActionIcon,
  Alert,
  Anchor,
  Button,
  Group,
  List,
  Loader,
  Modal,
  Paper,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { MAX_AI_APP_NAME, MAX_AI_APPS, type AiAppsStatus } from '@postloom/contracts';
import { IconAlertTriangle, IconArrowLeft, IconInfoCircle, IconX } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { errorKey } from '../api/ipc';
import { useAiAppKey, useAiApps, useChangeAiApps } from '../api/queries';
import { CopyField } from '../components/CopyField';
import { PageHeader } from '../components/PageHeader';

type AiAppInfo = AiAppsStatus['apps'][number];

/**
 * Settings → AI apps (ADR 0010): the switch, which AI apps may connect, what
 * each may use, and what they did. Not linked from Settings until AI apps can
 * do something.
 */
export function AiAppsPage() {
  const { t } = useTranslation();
  const status = useAiApps();
  const change = useChangeAiApps();
  const makeKey = useAiAppKey();
  const [asking, setAsking] = useState(false);
  /** The app whose new key is on screen. */
  const [shown, setShown] = useState<{ name: string; key: string } | null>(null);
  const [name, setName] = useState('');
  const error = status.error ?? change.error ?? makeKey.error;
  const data = status.data;

  const connect = (event: { preventDefault: () => void }) => {
    event.preventDefault();
    const wanted = name.trim();
    if (!wanted) return;
    makeKey.mutate(
      { name: wanted },
      {
        onSuccess: ({ key }) => {
          setName('');
          setShown({ name: wanted, key });
        },
      },
    );
  };

  return (
    <Stack gap="lg" maw={860}>
      <Anchor component={Link} to="/settings" size="sm" c="var(--pl-ink-soft)">
        <Group gap={4} component="span">
          <IconArrowLeft size={14} aria-hidden />
          {t('nav.settings')}
        </Group>
      </Anchor>
      <PageHeader title={t('aiApps.title')} description={t('aiApps.intro')} />
      {error && (
        <Alert color="red" icon={<IconAlertTriangle />} role="alert">
          {t(errorKey(error))}
        </Alert>
      )}
      {!data && status.isPending && <Loader size="sm" aria-label={t('common.loading')} />}
      {data && (
        <>
          <Paper withBorder radius="lg" p="lg">
            <Stack gap="sm">
              <Switch
                size="md"
                label={t('aiApps.switch')}
                description={t('aiApps.switchHint')}
                checked={data.on}
                onChange={(event) => {
                  // Turning it on explains first; turning it off happens at once.
                  if (event.currentTarget.checked) setAsking(true);
                  else change.mutate({ do: 'setOn', on: false });
                }}
              />
              {/* Not a secret, unlike a key: needed again when an app is set up afresh. */}
              {data.address && <CopyField label={t('aiApps.pageAddress')} value={data.address} />}
              {data.blocked && (
                <Alert color="yellow" icon={<IconInfoCircle />} role="alert">
                  {t('aiApps.blocked')}
                </Alert>
              )}
            </Stack>
          </Paper>

          {data.on && (
            <Paper withBorder radius="lg" p="lg">
              <form onSubmit={connect}>
                <Stack gap="sm">
                  <Title order={2} size="h3">
                    {t('aiApps.connectTitle')}
                  </Title>
                  {data.apps.length >= MAX_AI_APPS ? (
                    <Text>{t('aiApps.full', { count: MAX_AI_APPS })}</Text>
                  ) : (
                    <Group align="flex-end">
                      <TextInput
                        flex={1}
                        maw={420}
                        label={t('aiApps.name')}
                        description={t('aiApps.nameHint')}
                        maxLength={MAX_AI_APP_NAME}
                        value={name}
                        onChange={(event) => {
                          setName(event.currentTarget.value);
                        }}
                      />
                      <Button type="submit" loading={makeKey.isPending} disabled={!name.trim()}>
                        {t('aiApps.connect')}
                      </Button>
                    </Group>
                  )}
                </Stack>
              </form>
            </Paper>
          )}

          {data.apps.map((app) => (
            <AppCard
              key={app.id}
              app={app}
              change={change}
              onNewKey={() => {
                makeKey.mutate(
                  { id: app.id },
                  {
                    onSuccess: ({ key }) => {
                      setShown({ name: app.name, key });
                    },
                  },
                );
              }}
            />
          ))}
          <Activity activity={data.activity} />
        </>
      )}

      <Modal
        opened={asking}
        onClose={() => {
          setAsking(false);
        }}
        title={t('aiApps.askTitle')}
        closeButtonProps={{ 'aria-label': t('common.close') }}
        centered
        size="lg"
      >
        <Stack>
          <Text>{t('aiApps.askSees')}</Text>
          <Text>{t('aiApps.askNever')}</Text>
          <Text fw={600}>{t('aiApps.askLeaves')}</Text>
          <Group justify="flex-end">
            <Button
              variant="default"
              onClick={() => {
                setAsking(false);
              }}
            >
              {t('aiApps.askNo')}
            </Button>
            <Button
              loading={change.isPending}
              onClick={() => {
                change.mutate(
                  { do: 'setOn', on: true },
                  {
                    onSettled: () => {
                      setAsking(false);
                    },
                  },
                );
              }}
            >
              {t('aiApps.askYes')}
            </Button>
          </Group>
        </Stack>
      </Modal>

      <Modal
        opened={shown !== null}
        onClose={() => {
          setShown(null);
          // Gone from the screen for good, not just hidden.
          makeKey.reset();
        }}
        title={t('aiApps.keyTitle', { app: shown?.name ?? '' })}
        closeButtonProps={{ 'aria-label': t('common.close') }}
        closeOnClickOutside={false}
        centered
        size="xl"
      >
        {shown && <KeyDetails address={data?.address ?? null} appKey={shown.key} />}
      </Modal>
    </Stack>
  );
}

/** What to put into the AI app. The key can't be shown again. */
function KeyDetails({ address, appKey }: { address: string | null; appKey: string }) {
  const { t } = useTranslation();
  return (
    <Stack>
      <Text>{t('aiApps.keyOnce')}</Text>
      {address ? (
        <>
          <CopyField label={t('aiApps.address')} value={address} />
          <CopyField label={t('aiApps.key')} value={appKey} />
          <CopyField
            label={t('aiApps.readyMade')}
            value={JSON.stringify(
              {
                mcpServers: {
                  postloom: {
                    type: 'http',
                    url: address,
                    headers: { Authorization: `Bearer ${appKey}` },
                  },
                },
              },
              null,
              2,
            )}
          />
        </>
      ) : (
        <>
          <CopyField label={t('aiApps.key')} value={appKey} />
          <Text c="var(--pl-ink-soft)">{t('aiApps.noAddress')}</Text>
        </>
      )}
    </Stack>
  );
}

function AppCard({
  app,
  change,
  onNewKey,
}: {
  app: AiAppInfo;
  change: ReturnType<typeof useChangeAiApps>;
  onNewKey: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [removing, setRemoving] = useState(false);
  const when = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(iso),
    );
  return (
    <Paper withBorder radius="lg" p="lg" component="section" aria-labelledby={`ai-app-${app.id}`}>
      <Stack gap="md">
        <Group justify="space-between" align="flex-start">
          <Stack gap={2}>
            <Title order={2} size="h3" id={`ai-app-${app.id}`} style={{ overflowWrap: 'anywhere' }}>
              {app.name}
            </Title>
            <Text size="sm" c="var(--pl-ink-soft)">
              {app.lastUsedAt
                ? t('aiApps.lastUsed', { when: when(app.lastUsedAt) })
                : t('aiApps.neverUsed')}
            </Text>
          </Stack>
          <Group gap="xs">
            <Button
              variant="default"
              size="xs"
              aria-label={`${t('aiApps.newKey')}: ${app.name}`}
              onClick={onNewKey}
            >
              {t('aiApps.newKey')}
            </Button>
            <Button
              variant="default"
              size="xs"
              aria-label={`${t('aiApps.remove')}: ${app.name}`}
              onClick={() => {
                setRemoving(true);
              }}
            >
              {t('aiApps.remove')}
            </Button>
          </Group>
        </Group>
        {!app.hasKey && (
          <Alert color="yellow" icon={<IconInfoCircle />} role="note">
            {t('aiApps.needsKey')}
          </Alert>
        )}
        <Switch
          size="md"
          label={t('aiApps.seesPeople')}
          description={t('aiApps.seesPeopleHint')}
          checked={app.seesPeople}
          onChange={(event) => {
            change.mutate({ do: 'setSeesPeople', id: app.id, on: event.currentTarget.checked });
          }}
        />
        <Stack gap={6} align="flex-start">
          <Title order={3} size="h5">
            {t('aiApps.files')}
          </Title>
          {app.files.length === 0 ? (
            <Text size="sm" c="var(--pl-ink-soft)">
              {t('aiApps.noFiles')}
            </Text>
          ) : (
            <List size="sm" spacing={4}>
              {app.files.map((file) => (
                <List.Item key={file.id} style={{ overflowWrap: 'anywhere' }}>
                  <Group gap={6}>
                    {file.name}
                    <ActionIcon
                      variant="subtle"
                      color="gray"
                      size="sm"
                      aria-label={t('aiApps.removeFile', {
                        file: file.name,
                        folder: file.folder,
                      })}
                      onClick={() => {
                        change.mutate({ do: 'removeFile', id: app.id, fileId: file.id });
                      }}
                    >
                      <IconX size={14} />
                    </ActionIcon>
                  </Group>
                  <Text size="sm" c="var(--pl-ink-soft)">
                    {t('send.check.fileFrom', { folder: file.folder })}
                  </Text>
                </List.Item>
              ))}
            </List>
          )}
          <Button
            variant="default"
            size="xs"
            aria-label={`${t('aiApps.addFile')}: ${app.name}`}
            onClick={() => {
              change.mutate({ do: 'addFile', id: app.id });
            }}
          >
            {t('aiApps.addFile')}
          </Button>
        </Stack>
      </Stack>
      <Modal
        opened={removing}
        onClose={() => {
          setRemoving(false);
        }}
        title={t('aiApps.removeTitle', { app: app.name })}
        closeButtonProps={{ 'aria-label': t('common.close') }}
        centered
      >
        <Stack>
          <Text>{t('aiApps.removeBody')}</Text>
          <Group justify="flex-end">
            <Button
              variant="default"
              onClick={() => {
                setRemoving(false);
              }}
            >
              {t('aiApps.keep')}
            </Button>
            {/* red.9: white text on the theme's usual red is too faint to read (WCAG AA). */}
            <Button
              color="red.9"
              loading={change.isPending}
              onClick={() => {
                change.mutate(
                  { do: 'remove', id: app.id },
                  {
                    onSettled: () => {
                      setRemoving(false);
                    },
                  },
                );
              }}
            >
              {t('aiApps.removeConfirm')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Paper>
  );
}

function Activity({ activity }: { activity: AiAppsStatus['activity'] }) {
  const { t, i18n } = useTranslation();
  if (activity.length === 0) return null;
  const when = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <Stack gap="sm">
      <Title order={2} size="h3">
        {t('aiApps.activity')}
      </Title>
      <Table withTableBorder striped aria-label={t('aiApps.activity')}>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>{t('aiApps.when')}</Table.Th>
            <Table.Th>{t('aiApps.app')}</Table.Th>
            <Table.Th>{t('aiApps.what')}</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {activity.map((line, index) => (
            <Table.Tr key={`${line.at}-${String(index)}`}>
              <Table.Td style={{ whiteSpace: 'nowrap' }}>{when.format(new Date(line.at))}</Table.Td>
              <Table.Td style={{ overflowWrap: 'anywhere' }}>
                {line.appName ?? t('aiApps.unknownApp')}
              </Table.Td>
              <Table.Td>
                {line.what === 'refused'
                  ? t(`aiApps.refused.${line.detail ?? 'key'}`)
                  : t(`aiApps.did.${line.what}`)}
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Stack>
  );
}
