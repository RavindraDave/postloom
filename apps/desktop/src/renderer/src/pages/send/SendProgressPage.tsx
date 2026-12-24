import {
  Alert,
  Anchor,
  Button,
  Group,
  Loader,
  Modal,
  Paper,
  Progress,
  SimpleGrid,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
  VisuallyHidden,
} from '@mantine/core';
import { useDebouncedValue, useDisclosure, useReducedMotion } from '@mantine/hooks';
import { MAX_PEOPLE_FOUND, type SendProblem, type SendSummary } from '@postloom/contracts';
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconCircleCheck,
  IconDownload,
  IconMailForward,
  IconPlayerPause,
  IconPlayerPlay,
  IconPlayerStop,
  IconQuestionMark,
  IconSearch,
} from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useParams } from 'react-router';
import { errorKey } from '../../api/ipc';
import {
  useExportReport,
  useResolveUncertain,
  useSend,
  useSendAction,
  useSendPeople,
  useSendProblems,
} from '../../api/queries';
import { DoNotEmailButton } from '../../components/DoNotEmailButton';
import { ScheduledSend } from '../../components/ScheduledSend';

/** The reason codes the engine records, in plain words. */
function reasonKey(errorCode: string | null): string {
  const code = (errorCode ?? '').split(':')[0] ?? '';
  const known = [
    'rejected',
    'policy',
    'mailboxFull',
    'noSuchPerson',
    'partly',
    'sandbox',
    'temporary',
    'invalid',
    'template',
    'uncertainSkipped',
    'doNotEmail',
    'skipped',
    'disabled',
    'duplicate',
    'attachmentMissing',
    'attachmentBlocked',
    'attachmentTooBig',
    'attachmentMoved',
    'attachmentChanged',
  ];
  if (known.includes(code)) return `progress.reasons.${code}`;
  return code ? 'progress.reasons.uncertain' : 'progress.reasons.other';
}

/** A send going out: live progress, Pause / Stop, and the result when it's done. */
export function SendProgressPage() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const send = useSend(id);

  if (send.error) {
    return (
      <Alert color="red" icon={<IconAlertTriangle />} role="alert">
        {t(errorKey(send.error))}
      </Alert>
    );
  }
  if (!send.data) return <Loader size="sm" />;
  // Prepared by an AI app and not approved yet: that comes first.
  if (send.data.status === 'draft') return <Navigate to={`/review/${id}`} replace />;
  return <SendProgress send={send.data} />;
}

function SendProgress({ send }: { send: SendSummary }) {
  const { t } = useTranslation();
  const { counts } = send;
  const total = counts.pending + counts.sending + counts.sent + counts.failed + counts.uncertain;
  const reduceMotion = useReducedMotion();
  const settled = counts.sent + counts.failed + counts.uncertain;
  const showProblems = !send.running && counts.failed + counts.uncertain + counts.skipped > 0;
  const problems = useSendProblems(send.id, showProblems);

  return (
    <Stack gap="lg" maw={900}>
      <Anchor component={Link} to="/send" size="sm" c="var(--pl-ink-soft)">
        <Group gap={4} component="span">
          <IconArrowLeft size={14} aria-hidden />
          {t('progress.back')}
        </Group>
      </Anchor>
      <Stack gap={4}>
        <Title order={1}>{send.templateName}</Title>
        <Text c="var(--pl-ink-soft)">
          {t('progress.subtitle', {
            sender: send.senderName,
            account: send.accountName,
            file: send.fileName,
          })}
        </Text>
      </Stack>

      <Paper withBorder radius="lg" p="lg">
        <Stack gap="md">
          <Announcer send={send} total={total} />
          {send.schedule ? <ScheduledSend send={send} /> : <Status send={send} total={total} />}
          <Progress
            value={total ? (settled / total) * 100 : 100}
            size="lg"
            radius="xl"
            aria-label={t('progress.sending', { sent: counts.sent, total })}
            animated={send.running && !reduceMotion}
          />
          <SimpleGrid cols={{ base: 2, sm: 4 }}>
            <Count label={t('progress.counts.sent')} value={counts.sent} testId="count-sent" />
            <Count
              label={t('progress.counts.failed')}
              value={counts.failed}
              testId="count-failed"
            />
            <Count
              label={t('progress.counts.left')}
              value={counts.pending + counts.sending}
              testId="count-left"
            />
            <Count
              label={t('progress.counts.leftOut')}
              value={counts.skipped}
              testId="count-left-out"
            />
          </SimpleGrid>
          <Controls send={send} />
        </Stack>
      </Paper>

      {!send.running && counts.uncertain > 0 && <Uncertain send={send} />}

      {showProblems && problems.data && problems.data.length > 0 && (
        <ProblemTable problems={problems.data} />
      )}

      <FindSomeone sendId={send.id} />
    </Stack>
  );
}

/**
 * "Someone asked not to be emailed?": finds a person in this send by part of
 * their address, to add them to the "Do not email" list (whether or not their
 * email went out).
 */
function FindSomeone({ sendId }: { sendId: string }) {
  const { t } = useTranslation();
  const [typed, setTyped] = useState('');
  const [search] = useDebouncedValue(typed.trim(), 250);
  const people = useSendPeople(sendId, search);

  return (
    <Paper withBorder radius="lg" p="lg">
      <Stack gap="sm">
        <Title order={2} size="h4">
          {t('progress.findTitle')}
        </Title>
        <Text c="var(--pl-ink-soft)">
          {t('progress.findBody')}{' '}
          <Anchor component={Link} to="/settings/do-not-email" underline="always">
            {t('progress.findOpenList')}
          </Anchor>
        </Text>
        <TextInput
          maw={360}
          type="search"
          label={t('progress.findLabel')}
          leftSection={<IconSearch size={16} aria-hidden />}
          maxLength={100}
          value={typed}
          onChange={(event) => {
            setTyped(event.currentTarget.value);
          }}
        />
        {people.error && (
          <Alert color="red" icon={<IconAlertTriangle />} role="alert">
            {t(errorKey(people.error))}
          </Alert>
        )}
        {/* A quiet live region: the send's own status above stays the page's "status". */}
        <Text size="sm" c="var(--pl-ink-soft)" aria-live="polite">
          {!search || !people.data
            ? ''
            : people.data.length === 0
              ? t('progress.findNone', { query: search })
              : people.data.length >= MAX_PEOPLE_FOUND
                ? t('progress.findMany', { count: MAX_PEOPLE_FOUND })
                : t('progress.findCount', { count: people.data.length })}
        </Text>
        {search && people.data && people.data.length > 0 && (
          <Table withTableBorder striped aria-label={t('progress.findResults')}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t('progress.row')}</Table.Th>
                <Table.Th>{t('progress.address')}</Table.Th>
                <Table.Th>{t('progress.what')}</Table.Th>
                <Table.Th>{t('doNotEmail.column')}</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {people.data.map((person) => (
                <Table.Tr key={person.rowNo}>
                  <Table.Td>{person.rowNo}</Table.Td>
                  <Table.Td style={{ overflowWrap: 'anywhere' }}>{person.to}</Table.Td>
                  <Table.Td>{t(`progress.personStatus.${person.status}`)}</Table.Td>
                  <Table.Td>
                    <DoNotEmailButton
                      addresses={person.addresses}
                      onList={person.onDoNotEmailList}
                    />
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
      </Stack>
    </Paper>
  );
}

function Count({ label, value, testId }: { label: string; value: number; testId: string }) {
  return (
    <Stack gap={0}>
      <Text size="xl" fw={750} data-testid={testId}>
        {value}
      </Text>
      <Text size="sm" c="var(--pl-muted)">
        {label}
      </Text>
    </Stack>
  );
}

/**
 * What screen readers hear: the start, every tenth of the way, and each pause,
 * stop and finish, rather than each email as it goes (PLAN.md §4.3).
 */
function Announcer({ send, total }: { send: SendSummary; total: number }) {
  const { t } = useTranslation();
  const { counts } = send;
  const settled = counts.sent + counts.failed + counts.uncertain;
  const tenth = total ? Math.floor((settled / total) * 10) : 0;
  const moment = send.running
    ? `running:${String(tenth)}`
    : `${send.status}:${send.pauseReason ?? ''}`;
  const message = send.running
    ? t('progress.sending', { sent: counts.sent, total })
    : send.status === 'finished'
      ? t('progress.done', { count: counts.sent })
      : send.status === 'stopped'
        ? send.closedBecause
          ? t(`review.closed.${send.closedBecause}`, { by: send.preparedBy })
          : t('progress.stopped', { count: counts.pending + counts.sending })
        : send.status === 'paused'
          ? t(`progress.paused.${send.pauseReason ?? 'user'}`)
          : send.schedule
            ? t(`history.schedules.${send.schedule}`)
            : '';
  // Only a new moment changes what is read out (state adjusted while rendering).
  const [spoken, setSpoken] = useState({ moment, message });
  if (spoken.moment !== moment) setSpoken({ moment, message });

  return (
    <VisuallyHidden role="status" aria-live="polite" aria-atomic>
      {spoken.message}
    </VisuallyHidden>
  );
}

function Status({ send, total }: { send: SendSummary; total: number }) {
  const { t } = useTranslation();
  const { counts } = send;
  const left = counts.pending + counts.sending;

  if (send.running) {
    return (
      <Stack gap={4}>
        <Text fw={700} size="lg">
          {t('progress.sending', { sent: counts.sent, total })}
        </Text>
        {send.current && (
          <Text c="var(--pl-ink-soft)">
            {t('progress.now', { row: send.current.rowNo, to: send.current.to })}
          </Text>
        )}
        {send.etaMs > 0 && (
          <Text size="sm" c="var(--pl-muted)">
            {t('progress.eta', { count: Math.max(1, Math.round(send.etaMs / 60_000)) })}
          </Text>
        )}
        <Text size="sm" c="var(--pl-muted)">
          {t('progress.keepOpen')}
        </Text>
      </Stack>
    );
  }
  if (send.status === 'finished') {
    return (
      <Stack gap={4}>
        <Group gap="xs">
          <IconCircleCheck size={24} color="var(--mantine-color-loom-7)" aria-hidden />
          <Text fw={700} size="lg">
            {t('progress.done', { count: counts.sent })}
          </Text>
        </Group>
        {counts.failed > 0 && (
          <Text c="var(--pl-ink-soft)">{t('progress.doneFailed', { count: counts.failed })}</Text>
        )}
      </Stack>
    );
  }
  if (send.status === 'stopped') {
    return (
      <Text fw={700} size="lg">
        {send.closedBecause
          ? t(`review.closed.${send.closedBecause}`, { by: send.preparedBy })
          : t('progress.stopped', { count: left })}
      </Text>
    );
  }
  if (send.status === 'paused') {
    return (
      <Alert
        color={send.pauseReason === 'user' || send.pauseReason === 'sleep' ? 'gray' : 'yellow'}
        icon={<IconPlayerPause />}
      >
        <Stack gap="xs" align="flex-start">
          <Text size="sm">{t(`progress.paused.${send.pauseReason ?? 'user'}`)}</Text>
          {(send.pauseReason === 'dailyLimit' || send.pauseReason === 'auth') && (
            // Both are put right on the account, so take the person there.
            <Button component={Link} to="/senders" variant="default" size="xs">
              {t('progress.openAccounts')}
            </Button>
          )}
        </Stack>
      </Alert>
    );
  }
  return <Loader size="sm" />;
}

function Controls({ send }: { send: SendSummary }) {
  const { t } = useTranslation();
  const pause = useSendAction('pause');
  const resume = useSendAction('resume');
  const stop = useSendAction('stop');
  const retry = useSendAction('retryFailed');
  const report = useExportReport();
  const [confirmStop, { open: openStop, close: closeStop }] = useDisclosure(false);
  const error = pause.error ?? resume.error ?? stop.error ?? retry.error ?? report.error;
  const left = send.counts.pending + send.counts.sending;
  const pausing = pause.isSuccess && send.running;

  return (
    <Stack gap="sm">
      {error && (
        <Alert color="red" icon={<IconAlertTriangle />} role="alert">
          {t(errorKey(error))}
        </Alert>
      )}
      <Group>
        {send.running && (
          <Button
            variant="default"
            leftSection={<IconPlayerPause size={16} />}
            loading={pausing}
            onClick={() => {
              pause.mutate(send.id);
            }}
          >
            {t('progress.pause')}
          </Button>
        )}
        {/* A send that starts by itself has its own choices (ScheduledSend), not these. */}
        {!send.running &&
          send.status !== 'finished' &&
          left > 0 &&
          !send.schedule &&
          !send.closedBecause && (
            <Button
              leftSection={<IconPlayerPlay size={16} />}
              loading={resume.isPending}
              onClick={() => {
                pause.reset();
                resume.mutate(send.id);
              }}
            >
              {t('progress.resume')}
            </Button>
          )}
        {(send.running ||
          (send.status !== 'finished' && send.status !== 'stopped' && !send.schedule)) && (
          <Button
            variant="subtle"
            color="red"
            leftSection={<IconPlayerStop size={16} />}
            onClick={openStop}
          >
            {t('progress.stop')}
          </Button>
        )}
        {send.status === 'finished' && send.counts.failed > 0 && (
          <Button
            variant="default"
            loading={retry.isPending}
            onClick={() => {
              retry.mutate(send.id);
            }}
          >
            {t('progress.retryFailed', { count: send.counts.failed })}
          </Button>
        )}
        {!send.running &&
          (send.status === 'finished' || send.status === 'stopped') &&
          send.counts.sent > 0 && (
            <Button
              component={Link}
              to={`/send?followUp=${send.id}`}
              variant="default"
              leftSection={<IconMailForward size={16} />}
            >
              {t('progress.followUp')}
            </Button>
          )}
        {!send.running && (
          <Button
            variant="subtle"
            leftSection={<IconDownload size={16} />}
            loading={report.isPending}
            onClick={() => {
              report.mutate(send.id);
            }}
          >
            {t('progress.exportReport')}
          </Button>
        )}
      </Group>
      {report.data?.fileName && (
        <Text size="sm" c="var(--pl-ink-soft)" role="status">
          {t('progress.reportSaved', { file: report.data.fileName })}
        </Text>
      )}
      {pausing && (
        <Text size="sm" c="var(--pl-muted)">
          {t('progress.pausing')}
        </Text>
      )}
      <Modal opened={confirmStop} onClose={closeStop} title={t('progress.stopTitle')} centered>
        <Stack>
          <Text>{t('progress.stopBody')}</Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={closeStop}>
              {t('progress.keepSending')}
            </Button>
            <Button
              color="red"
              onClick={() => {
                closeStop();
                stop.mutate(send.id);
              }}
            >
              {t('progress.stopConfirm')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}

function Uncertain({ send }: { send: SendSummary }) {
  const { t } = useTranslation();
  const resolve = useResolveUncertain();
  return (
    <Alert
      color="yellow"
      icon={<IconQuestionMark />}
      title={t('progress.uncertainTitle', { count: send.counts.uncertain })}
      role="alert"
    >
      <Stack gap="sm">
        <Text size="sm">{t('progress.uncertainBody')}</Text>
        <Group>
          <Button
            size="xs"
            variant="default"
            loading={resolve.isPending && resolve.variables.action === 'resend'}
            onClick={() => {
              resolve.mutate({ id: send.id, action: 'resend' });
            }}
          >
            {t('progress.resend')}
          </Button>
          <Button
            size="xs"
            variant="default"
            loading={resolve.isPending && resolve.variables.action === 'skip'}
            onClick={() => {
              resolve.mutate({ id: send.id, action: 'skip' });
            }}
          >
            {t('progress.skip')}
          </Button>
        </Group>
      </Stack>
    </Alert>
  );
}

function ProblemTable({ problems }: { problems: SendProblem[] }) {
  const { t } = useTranslation();
  return (
    <Stack gap="xs">
      <Title order={2} size="h4">
        {t('progress.problemsTitle')}
      </Title>
      <Table withTableBorder striped aria-label={t('progress.problemsTitle')}>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>{t('progress.row')}</Table.Th>
            <Table.Th>{t('progress.address')}</Table.Th>
            <Table.Th>{t('progress.why')}</Table.Th>
            <Table.Th>{t('doNotEmail.column')}</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {problems.map((problem) => (
            <Table.Tr key={problem.rowNo}>
              <Table.Td>{problem.rowNo}</Table.Td>
              <Table.Td>{problem.to}</Table.Td>
              <Table.Td>
                {problem.status === 'uncertain'
                  ? t('progress.reasons.uncertain')
                  : t(reasonKey(problem.errorCode))}
              </Table.Td>
              <Table.Td>
                {/* A row left out for being on the list says so under "Why" already. */}
                {!(problem.errorCode === 'doNotEmail' && problem.onDoNotEmailList) && (
                  <DoNotEmailButton
                    addresses={problem.addresses ?? []}
                    onList={problem.onDoNotEmailList ?? false}
                  />
                )}
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Stack>
  );
}
