import { Alert, Button, Group, Loader, Modal, Stack, Text } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import type { LocalDateTimeInfo, SendSummary } from '@postloom/contracts';
import {
  IconAlertTriangle,
  IconCalendarClock,
  IconClockPause,
  IconPlayerPlay,
} from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { errorKey } from '../api/ipc';
import {
  useCancelSchedule,
  useChangeTime,
  useHeldBecause,
  useScheduleOptions,
  useSendAction,
  useSetCarryOn,
} from '../api/queries';
import { formatMoment, useTimeIsUsable, WhenPicker } from './WhenPicker';

/** Rows spelt out when files are missing; more are counted. */
const ROWS_NAMED = 8;

/**
 * A send that starts by itself: when, what it is waiting for, and what the
 * person can do about it. Shown on Home and on the send's own page.
 */
export function ScheduledSend({ send }: { send: SendSummary }) {
  const { t, i18n } = useTranslation();
  const resume = useSendAction('resume');
  const stop = useSendAction('stop');
  const cancel = useCancelSchedule();
  const carryOn = useSetCarryOn();
  const [changing, { open: openChange, close: closeChange }] = useDisclosure(false);
  const state = send.schedule;
  if (!state) return null;

  const when = send.scheduledFor
    ? formatMoment(send.scheduledFor, send.scheduledZone, i18n.language, (values) =>
        t('schedule.here', values),
      )
    : '';
  const left = send.counts.pending + send.counts.sending;
  const error = resume.error ?? stop.error ?? cancel.error ?? carryOn.error;
  const waiting = state === 'scheduled' || state === 'carryingOn';
  // A send that never started is cancelled; one part-way through stops carrying on by itself.
  const partWay = send.status === 'paused';

  return (
    <Stack gap="sm" data-testid="scheduled-send" data-schedule={state}>
      <Alert
        color={state === 'missed' || state === 'onHold' ? 'yellow' : 'loom'}
        icon={
          state === 'missed' ? (
            <IconAlertTriangle />
          ) : state === 'onHold' ? (
            <IconClockPause />
          ) : (
            <IconCalendarClock />
          )
        }
        role={state === 'missed' || state === 'onHold' ? 'alert' : 'note'}
      >
        <Stack gap={6}>
          <Text fw={650}>
            {t(`schedule.state.${state}`, { when, sent: send.counts.sent, left })}
          </Text>
          {waiting && <Text size="sm">{t('schedule.needs')}</Text>}
          {state === 'scheduled' && (
            <Text size="sm">
              {t(send.carryOn ? 'schedule.carriesOn' : 'schedule.carriesOnNot')}
            </Text>
          )}
          {state === 'onHold' && <HeldReasons id={send.id} />}
        </Stack>
      </Alert>
      {error && (
        <Alert color="red" icon={<IconAlertTriangle />} role="alert">
          {t(errorKey(error))}
        </Alert>
      )}
      <Group>
        {state !== 'onHold' && (
          <>
            <Button
              variant={state === 'missed' ? 'filled' : 'default'}
              leftSection={<IconPlayerPlay size={16} />}
              loading={resume.isPending}
              onClick={() => {
                resume.mutate(send.id);
              }}
            >
              {t('schedule.sendNow')}
            </Button>
            <Button variant="default" onClick={openChange}>
              {t(state === 'missed' ? 'schedule.newTime' : 'schedule.changeTime')}
            </Button>
          </>
        )}
        {state === 'scheduled' && (
          <Button
            variant="default"
            loading={carryOn.isPending}
            onClick={() => {
              carryOn.mutate({ id: send.id, carryOn: !send.carryOn });
            }}
          >
            {t(send.carryOn ? 'schedule.dontCarryOn' : 'schedule.doCarryOn')}
          </Button>
        )}
        {state !== 'onHold' && partWay ? (
          <Button
            variant="subtle"
            color="red"
            loading={carryOn.isPending || cancel.isPending}
            onClick={() => {
              // The choice goes too, so it doesn't schedule itself again at the next limit.
              carryOn.mutate({ id: send.id, carryOn: false });
            }}
          >
            {t('schedule.dontCarryOn')}
          </Button>
        ) : (
          <Button
            variant="subtle"
            color="red"
            loading={cancel.isPending || stop.isPending}
            onClick={() => {
              if (state === 'onHold') stop.mutate(send.id);
              else cancel.mutate(send.id);
            }}
          >
            {t(state === 'scheduled' ? 'schedule.cancel' : 'schedule.dontSend')}
          </Button>
        )}
      </Group>
      {changing && <ChangeTime send={send} onClose={closeChange} />}
    </Stack>
  );
}

/** Why a send is on hold: the sender, the files (rows named), or nothing any more. */
function HeldReasons({ id }: { id: string }) {
  const { t } = useTranslation();
  const reasons = useHeldBecause(id, true);
  const resume = useSendAction('resume');

  if (reasons.error) {
    return (
      <Text size="sm" role="alert">
        {t(errorKey(reasons.error))}
      </Text>
    );
  }
  if (!reasons.data) {
    return (
      <Group gap="xs">
        <Loader size="xs" />
        <Text size="sm">{t('schedule.held.checking')}</Text>
      </Group>
    );
  }
  const { senderChanged, attachments } = reasons.data;
  const rows = attachments.map((file) => file.rowNo);
  const named = rows.slice(0, ROWS_NAMED).join(', ');
  const rowsText =
    rows.length > ROWS_NAMED
      ? t('schedule.held.filesMore', { rows: named, count: rows.length - ROWS_NAMED })
      : named;
  const nothing = !senderChanged && rows.length === 0;

  return (
    <Stack gap={6} align="flex-start">
      {senderChanged && (
        <Text size="sm" data-testid="held-sender">
          {t('schedule.held.sender')}
        </Text>
      )}
      {rows.length > 0 && (
        <Text size="sm" data-testid="held-files">
          {t('schedule.held.files', { count: rows.length, rows: rowsText })}
        </Text>
      )}
      {nothing && (
        <Text size="sm" data-testid="held-nothing">
          {t('schedule.held.nothing')}
        </Text>
      )}
      {resume.error && (
        <Text size="sm" role="alert">
          {t(errorKey(resume.error))}
        </Text>
      )}
      <Group>
        <Button
          size="xs"
          variant={nothing ? 'filled' : 'default'}
          loading={resume.isPending}
          onClick={() => {
            resume.mutate(id);
          }}
        >
          {t(
            rows.length > 0 && !senderChanged
              ? 'schedule.held.sendOthers'
              : 'schedule.held.sendAnyway',
          )}
        </Button>
        <Button
          size="xs"
          variant="default"
          loading={reasons.isFetching}
          onClick={() => void reasons.refetch()}
        >
          {t('schedule.held.checkAgain')}
        </Button>
        {senderChanged && (
          <Button size="xs" variant="default" component={Link} to="/senders">
            {t('schedule.held.openSenders')}
          </Button>
        )}
      </Group>
    </Stack>
  );
}

/** What a clock in `zone` shows at this moment, as the picker's starting value. */
function localIn(iso: string, zone: string): LocalDateTimeInfo | null {
  try {
    const parts: Record<string, number> = {};
    for (const part of new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    }).formatToParts(new Date(iso))) {
      if (part.type !== 'literal') parts[part.type] = Number(part.value);
    }
    const { year, month, day, hour, minute } = parts;
    if ([year, month, day, hour, minute].some((value) => value === undefined)) return null;
    return { year, month, day, hour, minute } as LocalDateTimeInfo;
  } catch {
    return null;
  }
}

function ChangeTime({ send, onClose }: { send: SendSummary; onClose: () => void }) {
  const { t } = useTranslation();
  const options = useScheduleOptions();
  const change = useChangeTime();
  const zone = send.scheduledZone ?? undefined;
  const [picked, setPicked] = useState<LocalDateTimeInfo | null>(null);
  // A missed send starts from the suggestion (its own time has passed); others from their time.
  const starting =
    send.schedule !== 'missed' && send.scheduledFor && options.data
      ? localIn(send.scheduledFor, zone ?? options.data.zone)
      : null;
  const value = picked ?? starting ?? options.data?.suggested ?? null;
  const usable = useTimeIsUsable(value, zone);

  return (
    <Modal opened onClose={onClose} title={t('schedule.changeTitle')} centered>
      <Stack gap="md">
        {!options.data || !value ? (
          <Loader size="sm" />
        ) : (
          <WhenPicker value={value} onChange={setPicked} options={options.data} zone={zone} />
        )}
        <Text size="sm" c="var(--pl-ink-soft)">
          {t('schedule.needs')}
        </Text>
        {change.error && (
          <Alert color="red" icon={<IconAlertTriangle />} role="alert">
            {t(errorKey(change.error))}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('schedule.keepTime')}
          </Button>
          <Button
            disabled={!usable || !value}
            loading={change.isPending}
            onClick={() => {
              if (!value) return;
              change.mutate(
                { id: send.id, when: { local: value, ...(zone && { zone }) } },
                { onSuccess: onClose },
              );
            }}
          >
            {t('schedule.saveTime')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
