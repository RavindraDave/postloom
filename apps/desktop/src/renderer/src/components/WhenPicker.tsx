import { Alert, Group, Stack, Text, TextInput } from '@mantine/core';
import type { LocalDateTimeInfo, ScheduleOptions, ScheduleTimePreview } from '@postloom/contracts';
import { IconAlertTriangle, IconClock } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { useSchedulePreview } from '../api/queries';

const two = (value: number) => String(value).padStart(2, '0');
const dayText = (local: LocalDateTimeInfo) =>
  `${String(local.year).padStart(4, '0')}-${two(local.month)}-${two(local.day)}`;
const timeText = (local: LocalDateTimeInfo) => `${two(local.hour)}:${two(local.minute)}`;

/** A date and time as the clock shows it, in words ("Monday 1 March 2027 at 09:00"). */
export function formatLocal(local: LocalDateTimeInfo, language: string): string {
  // Formatted as UTC so the numbers come out exactly as given, whatever zone the screen is in.
  return new Intl.DateTimeFormat(language, {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute)));
}

/** A moment, as a clock in `zone` shows it; says so when this computer's clock shows another time. */
export function formatMoment(
  iso: string,
  zone: string | null,
  language: string,
  here: (values: { when: string; here: string }) => string,
): string {
  const format = (timeZone?: string) => {
    try {
      return new Intl.DateTimeFormat(language, {
        ...(timeZone && { timeZone }),
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(new Date(iso));
    } catch {
      return null;
    }
  };
  const local = format() ?? iso;
  const there = zone ? format(zone) : null;
  if (!zone || there === null || there === local) return local;
  // "09:00 (Asia/Kolkata), 04:30 on this computer".
  return here({ when: `${there} (${zone})`, here: local });
}

interface WhenPickerProps {
  value: LocalDateTimeInfo;
  onChange: (next: LocalDateTimeInfo) => void;
  options: ScheduleOptions;
  /** The zone the time is in when it isn't this computer's (changing a send made elsewhere). */
  zone?: string | undefined;
}

/**
 * Picks the date and time a send starts by itself. Shows the time zone, and
 * says before anything is saved what the time comes to: whether it can be
 * used, and whether a change of the clocks moves it.
 */
export function WhenPicker({ value, onChange, options, zone }: WhenPickerProps) {
  const { t, i18n } = useTranslation();
  const preview = useSchedulePreview({ local: value, ...(zone && { zone }) });

  return (
    <Stack gap="xs">
      <Group align="flex-end">
        <TextInput
          type="date"
          label={t('schedule.date')}
          value={dayText(value)}
          min={options.firstDay}
          max={options.lastDay}
          required
          onChange={(event) => {
            const [year, month, day] = event.currentTarget.value.split('-').map(Number);
            if (year && month && day) onChange({ ...value, year, month, day });
          }}
        />
        <TextInput
          type="time"
          label={t('schedule.time')}
          value={timeText(value)}
          required
          onChange={(event) => {
            const [hour, minute] = event.currentTarget.value.split(':').map(Number);
            if (hour !== undefined && minute !== undefined && !Number.isNaN(hour + minute)) {
              onChange({ ...value, hour, minute });
            }
          }}
        />
      </Group>
      <Text size="sm" c="var(--pl-ink-soft)">
        {zone && zone !== options.zone
          ? t('schedule.zoneOther', { zone })
          : t('schedule.zone', { zone: options.zone })}
      </Text>
      {preview.data && <PreviewLine preview={preview.data} language={i18n.language} />}
    </Stack>
  );
}

function PreviewLine({ preview, language }: { preview: ScheduleTimePreview; language: string }) {
  const { t } = useTranslation();
  if (preview.problem) {
    return (
      <Alert color="red" icon={<IconAlertTriangle />} role="alert" data-testid="when-problem">
        {t(`schedule.problems.${preview.problem}`)}
      </Alert>
    );
  }
  if (!preview.local) return null;
  const when = formatLocal(preview.local, language);
  if (preview.adjusted !== 'none') {
    return (
      <Alert color="yellow" icon={<IconClock />} role="note" data-testid="when-adjusted">
        {t(`schedule.${preview.adjusted}`, { when })}
      </Alert>
    );
  }
  return (
    <Text size="sm" fw={600} role="status" data-testid="when-result">
      {t('schedule.startsAt', { when })}
    </Text>
  );
}

/** Whether the time picked can be used (the same answer the picker shows). */
export function useTimeIsUsable(value: LocalDateTimeInfo | null, zone?: string): boolean {
  const preview = useSchedulePreview(value ? { local: value, ...(zone && { zone }) } : null);
  return preview.data !== undefined && preview.data.problem === null;
}
