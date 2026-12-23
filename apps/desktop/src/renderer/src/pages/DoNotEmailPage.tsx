import {
  Alert,
  Anchor,
  Button,
  Group,
  Loader,
  Modal,
  Pagination,
  Paper,
  Stack,
  Table,
  Text,
  Textarea,
  TextInput,
  Title,
  VisuallyHidden,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import {
  MAX_DO_NOT_EMAIL_REASON,
  MAX_DO_NOT_EMAIL_TEXT,
  type AddDoNotEmailResult,
  type DoNotEmailEntry,
} from '@postloom/contracts';
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconCircleCheck,
  IconInfoCircle,
  IconSearch,
} from '@tabler/icons-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { errorKey } from '../api/ipc';
import {
  DO_NOT_EMAIL_PAGE_SIZE,
  useAddDoNotEmail,
  useDoNotEmailList,
  useRemoveDoNotEmail,
} from '../api/queries';
import { EmptyState } from '../components/EmptyState';
import { PageHeader } from '../components/PageHeader';

/**
 * The "Do not email" list (Settings → "Do not email" list): who Postloom never
 * sends to. Add one address or paste many, search, and take people off again.
 */
export function DoNotEmailPage() {
  const { t } = useTranslation();
  return (
    <Stack gap="lg" maw={860}>
      <Anchor component={Link} to="/settings" size="sm" c="var(--pl-ink-soft)">
        <Group gap={4} component="span">
          <IconArrowLeft size={14} aria-hidden />
          {t('nav.settings')}
        </Group>
      </Anchor>
      <PageHeader
        helpTopic="do-not-email"
        title={t('doNotEmail.title')}
        description={t('doNotEmail.intro')}
      />
      <AddPeople />
      <OnTheList />
    </Stack>
  );
}

function AddPeople() {
  const { t } = useTranslation();
  const add = useAddDoNotEmail();
  const [text, setText] = useState('');
  const [reason, setReason] = useState('');
  const tooMuch = text.length > MAX_DO_NOT_EMAIL_TEXT;

  const submit = (event: { preventDefault: () => void }) => {
    event.preventDefault();
    if (tooMuch || !text.trim()) return;
    add.mutate(
      { text, ...(reason.trim() && { reason: reason.trim() }) },
      {
        onSuccess: (result) => {
          // Leave only what still needs fixing in the box (when all of it came back).
          const fixable = result.notValid > 0 && result.notValid === result.notValidShown.length;
          if (result.notValid === 0) setText('');
          else if (fixable) setText(result.notValidShown.join('\n'));
          if (result.notValid === 0) setReason('');
        },
      },
    );
  };

  return (
    <Paper withBorder radius="lg" p="lg">
      <form onSubmit={submit}>
        <Stack gap="md">
          <Title order={2} size="h3">
            {t('doNotEmail.addTitle')}
          </Title>
          <Textarea
            label={t('doNotEmail.addresses')}
            description={t('doNotEmail.addressesHint')}
            autosize
            minRows={2}
            maxRows={8}
            spellCheck={false}
            autoCapitalize="off"
            value={text}
            error={tooMuch ? t('doNotEmail.tooMuch') : undefined}
            onChange={(event) => {
              setText(event.currentTarget.value);
            }}
          />
          <TextInput
            maw={480}
            label={t('doNotEmail.reason')}
            description={t('doNotEmail.reasonHint')}
            maxLength={MAX_DO_NOT_EMAIL_REASON}
            value={reason}
            onChange={(event) => {
              setReason(event.currentTarget.value);
            }}
          />
          <Group>
            <Button type="submit" loading={add.isPending}>
              {t('doNotEmail.add')}
            </Button>
          </Group>
          {add.error && (
            <Alert color="red" icon={<IconAlertTriangle />} role="alert">
              {t(errorKey(add.error))}
            </Alert>
          )}
          {/* Always here, so screen readers hear the result when it arrives (and taking no room until then). */}
          <div
            role="status"
            style={
              add.isSuccess ? undefined : { marginTop: 'calc(var(--mantine-spacing-md) * -1)' }
            }
          >
            {add.isSuccess && <AddResult result={add.data} />}
          </div>
        </Stack>
      </form>
    </Paper>
  );
}

/** "3 addresses added. 1 was already on the list. 2 weren't email addresses…" */
function AddResult({ result }: { result: AddDoNotEmailResult }) {
  const { t } = useTranslation();
  const { added, alreadyThere, notValid, notValidShown } = result;
  if (added + alreadyThere + notValid === 0) {
    return (
      <Alert color="yellow" icon={<IconInfoCircle />}>
        {t('doNotEmail.nothingFound')}
      </Alert>
    );
  }
  const more = notValid - notValidShown.length;
  return (
    <Alert
      color={notValid > 0 ? 'yellow' : added > 0 ? 'green' : 'gray'}
      icon={notValid > 0 ? <IconInfoCircle /> : <IconCircleCheck />}
    >
      <Stack gap={4}>
        {added > 0 && <Text size="sm">{t('doNotEmail.added', { count: added })}</Text>}
        {alreadyThere > 0 && (
          <Text size="sm">{t('doNotEmail.alreadyThere', { count: alreadyThere })}</Text>
        )}
        {notValid > 0 && (
          <Text size="sm">
            {t('doNotEmail.notValid', { count: notValid })}{' '}
            <Text span fw={600} style={{ overflowWrap: 'anywhere' }}>
              {notValidShown.join(', ')}
            </Text>
            {more > 0 && ` ${t('doNotEmail.andMore', { count: more })}`}
          </Text>
        )}
      </Stack>
    </Alert>
  );
}

function OnTheList() {
  const { t, i18n } = useTranslation();
  const [typed, setTyped] = useState('');
  const [search] = useDebouncedValue(typed.trim(), 250);
  const [page, setPage] = useState(1);
  // A new search starts at its first page (state adjusted while rendering).
  const [searched, setSearched] = useState(search);
  if (searched !== search) {
    setSearched(search);
    setPage(1);
  }
  const list = useDoNotEmailList(search, page);
  const remove = useRemoveDoNotEmail();
  // Kept after the dialog closes, so its text doesn't change as it fades out.
  const [removing, setRemoving] = useState<DoNotEmailEntry | null>(null);
  const [asking, setAsking] = useState(false);
  const [removed, setRemoved] = useState<string | null>(null);
  const searchBox = useRef<HTMLInputElement>(null);

  const number = new Intl.NumberFormat(i18n.language);
  const when = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }).format(new Date(iso));

  const data = list.data;
  const pages = data ? Math.max(1, Math.ceil(data.matching / DO_NOT_EMAIL_PAGE_SIZE)) : 1;
  // The last row of the last page was taken off: step back a page.
  if (data && page > pages) setPage(pages);
  const first = (page - 1) * DO_NOT_EMAIL_PAGE_SIZE + 1;

  return (
    <Stack gap="md">
      <Group justify="space-between" align="flex-end">
        <Stack gap={2}>
          <Title order={2} size="h3">
            {t('doNotEmail.listTitle')}
          </Title>
          {data && (
            <Text c="var(--pl-ink-soft)" data-testid="do-not-email-count">
              {data.total === 0
                ? t('doNotEmail.countNone')
                : t('doNotEmail.count', {
                    count: data.total,
                    formatted: number.format(data.total),
                  })}
            </Text>
          )}
        </Stack>
        {data && data.total > 0 && (
          <TextInput
            ref={searchBox}
            w={300}
            type="search"
            label={t('doNotEmail.search')}
            placeholder={t('doNotEmail.searchPlaceholder')}
            leftSection={<IconSearch size={16} aria-hidden />}
            maxLength={100}
            value={typed}
            onChange={(event) => {
              setTyped(event.currentTarget.value);
            }}
          />
        )}
      </Group>

      {(list.error ?? remove.error) && (
        <Alert color="red" icon={<IconAlertTriangle />} role="alert">
          {t(errorKey(list.error ?? remove.error))}
        </Alert>
      )}
      <Text size="sm" c="var(--pl-ink-soft)" role="status">
        {removed ? t('doNotEmail.removed', { email: removed }) : ''}
      </Text>
      {list.isPending && <Loader size="sm" aria-label={t('common.loading')} />}

      {data?.total === 0 && (
        <EmptyState title={t('doNotEmail.emptyTitle')} description={t('doNotEmail.emptyBody')} />
      )}
      {data && data.total > 0 && data.matching === 0 && (
        <Text c="var(--pl-ink-soft)">{t('doNotEmail.noMatches', { query: search })}</Text>
      )}

      {data && data.entries.length > 0 && (
        <>
          <Table withTableBorder striped aria-label={t('doNotEmail.title')}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t('doNotEmail.address')}</Table.Th>
                <Table.Th>{t('doNotEmail.why')}</Table.Th>
                <Table.Th>{t('doNotEmail.addedOn')}</Table.Th>
                <Table.Th>
                  <VisuallyHidden>{t('doNotEmail.actions')}</VisuallyHidden>
                </Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {data.entries.map((entry) => (
                <Table.Tr key={entry.email}>
                  <Table.Td style={{ overflowWrap: 'anywhere' }}>{entry.email}</Table.Td>
                  <Table.Td style={{ overflowWrap: 'anywhere' }}>
                    {entry.reason || <Text c="var(--pl-muted)">{t('doNotEmail.noReason')}</Text>}
                  </Table.Td>
                  <Table.Td style={{ whiteSpace: 'nowrap' }}>{when(entry.addedAt)}</Table.Td>
                  <Table.Td>
                    <Button
                      size="xs"
                      variant="default"
                      aria-label={t('doNotEmail.removeLabel', { email: entry.email })}
                      onClick={() => {
                        remove.reset();
                        setRemoving(entry);
                        setAsking(true);
                      }}
                    >
                      {t('doNotEmail.remove')}
                    </Button>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          <Group justify="space-between">
            <Text size="sm" c="var(--pl-ink-soft)">
              {t('doNotEmail.showing', {
                first: number.format(first),
                last: number.format(first + data.entries.length - 1),
                total: number.format(data.matching),
              })}
            </Text>
            {pages > 1 && (
              <Pagination
                total={pages}
                value={page}
                onChange={setPage}
                aria-label={t('doNotEmail.pages')}
                getControlProps={(control) => ({
                  'aria-label': t(`doNotEmail.page.${control}`),
                })}
                getItemProps={(item) => ({
                  'aria-label': t('doNotEmail.page.number', { page: item }),
                  'aria-current': item === page ? ('page' as const) : undefined,
                })}
              />
            )}
          </Group>
        </>
      )}

      <Modal
        opened={asking}
        onClose={() => {
          setAsking(false);
        }}
        title={t('doNotEmail.removeTitle')}
        closeButtonProps={{ 'aria-label': t('common.close') }}
        centered
      >
        <Stack>
          <Text style={{ overflowWrap: 'anywhere' }}>
            {t('doNotEmail.removeBody', { email: removing?.email ?? '' })}
          </Text>
          <Group justify="flex-end">
            <Button
              variant="default"
              onClick={() => {
                setAsking(false);
              }}
            >
              {t('doNotEmail.keep')}
            </Button>
            {/* red.9: white text on the theme's usual red is too faint to read (WCAG AA). */}
            <Button
              color="red.9"
              loading={remove.isPending}
              onClick={() => {
                if (!removing) return;
                remove.mutate(removing.email, {
                  onSuccess: () => {
                    setRemoved(removing.email);
                  },
                  onSettled: () => {
                    setAsking(false);
                    // The row (and its button) is gone: carry on from the search box.
                    searchBox.current?.focus();
                  },
                });
              }}
            >
              {t('doNotEmail.removeConfirm')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}
