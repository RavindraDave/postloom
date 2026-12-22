import {
  Alert,
  Button,
  Checkbox,
  Group,
  Loader,
  Paper,
  Stack,
  Text,
  Title,
  VisuallyHidden,
} from '@mantine/core';
import type { LocalDateTimeInfo, SenderInfo } from '@postloom/contracts';
import { daysToSend } from '@postloom/core';
import {
  IconAlertTriangle,
  IconCalendarClock,
  IconInfoCircle,
  IconSend,
} from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SignInStartOffer } from '../../components/SignInStart';
import { useNavigate } from 'react-router';
import { errorKey } from '../../api/ipc';
import {
  useAccounts,
  useCheckList,
  usePreferences,
  useScheduleOptions,
  useScheduleSend,
  useStartSend,
  type CheckListInput,
} from '../../api/queries';
import { useTimeIsUsable, WhenPicker } from '../../components/WhenPicker';

/** "Always ask me before sending": the seconds to change your mind after pressing Send. */
export const LAST_CHANCE_SECONDS = 10;

interface ConfirmStepProps {
  check: CheckListInput;
  senderId: string;
  senders: SenderInfo[];
}

/** Step 4: "Send 245 emails from Office Gmail as Asha?" with a time estimate. */
export function ConfirmStep({ check, senderId, senders }: ConfirmStepProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const result = useCheckList(check);
  const start = useStartSend();
  const accounts = useAccounts();
  const sender = senders.find((option) => option.id === senderId);
  const account = accounts.data?.find((option) => option.id === sender?.emailAccountId);
  const preferences = usePreferences();
  // Seconds left before sending starts, or null when not counting down.
  const [countdown, setCountdown] = useState<number | null>(null);
  // "Send later": the time picker is open. Nothing is scheduled until its own button is pressed.
  const [later, setLater] = useState(false);
  const [picked, setPicked] = useState<LocalDateTimeInfo | null>(null);
  // Off unless the person switches it on, for this send only.
  const [carryOn, setCarryOn] = useState(false);
  const schedule = useScheduleSend();
  const options = useScheduleOptions();
  const when = picked ?? options.data?.suggested ?? null;
  const timeUsable = useTimeIsUsable(later ? when : null);

  const startSending = () => {
    start.mutate(
      // The choice is sent only where it was offered.
      { ...check, ...(overToday && { carryOn }) },
      { onSuccess: (send) => void navigate(`/send/${send.id}`) },
    );
  };
  const count = result.data?.toSendRows.length ?? 0;
  const remaining = result.data?.remainingToday ?? 0;
  const perDay = result.data?.dailyLimit ?? 0;
  /** Sending now, more people than this account may still email today. */
  const overToday = result.data !== undefined && count > remaining;
  /** On a day of its own, more people than this account may email in a day. */
  const overADay = result.data !== undefined && count > perDay;

  useEffect(() => {
    if (countdown === null) return;
    const timer = setTimeout(() => {
      if (countdown > 1) {
        setCountdown(countdown - 1);
        return;
      }
      setCountdown(null);
      startSending();
    }, 1000);
    return () => {
      clearTimeout(timer);
    };
    // Only the countdown drives this; startSending is the same each time for this screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [countdown]);

  if (!result.data || !sender) return <Loader size="sm" />;
  const minutes = Math.max(1, Math.ceil((count * sender.effective.delayMs.value) / 60_000));

  return (
    <Paper withBorder radius="lg" p="xl" maw={640}>
      <Stack gap="md" align="flex-start">
        <Title order={2}>{t('send.confirm.title')}</Title>
        <Text size="lg">
          {t('send.confirm.body', {
            count,
            account: account?.name ?? sender.fromAddress,
            sender: sender.name,
          })}
        </Text>
        <Text c="var(--pl-ink-soft)">{t('send.confirm.time', { count: minutes, minutes })}</Text>
        {!later && (
          <Text size="sm" c="var(--pl-muted)">
            {t('send.confirm.notSaved')}
          </Text>
        )}
        {!later && overToday && (
          <Alert color="yellow" icon={<IconInfoCircle />} role="note" data-testid="over-today">
            <Stack gap="xs">
              <Text size="sm">
                {remaining > 0
                  ? t('send.confirm.overToday', { remaining, count })
                  : t('send.confirm.overTodayNone')}
              </Text>
              <CarryOnChoice
                checked={carryOn}
                onChange={setCarryOn}
                help={t('send.confirm.carryOnHelpOver', {
                  days: daysToSend(count, remaining, perDay),
                })}
              />
            </Stack>
          </Alert>
        )}
        {later && (
          <Stack gap="sm" data-testid="send-later">
            <Title order={3} size="h4">
              {t('send.confirm.laterTitle')}
            </Title>
            {options.data && when ? (
              <WhenPicker value={when} onChange={setPicked} options={options.data} />
            ) : (
              <Loader size="sm" />
            )}
            <Text size="sm" c="var(--pl-ink-soft)">
              {t('send.confirm.laterNeeds')}
            </Text>
            <SignInStartOffer />
            {overADay && (
              <Text size="sm" data-testid="over-a-day">
                {t('send.confirm.overFirstDay', {
                  perDay,
                  count,
                  days: daysToSend(count, perDay, perDay),
                })}
              </Text>
            )}
            <CarryOnChoice
              checked={carryOn}
              onChange={setCarryOn}
              help={
                overADay
                  ? t('send.confirm.carryOnHelpOver', { days: daysToSend(count, perDay, perDay) })
                  : t('send.confirm.carryOnHelp')
              }
            />
          </Stack>
        )}
        {(start.error ?? schedule.error) && (
          <Alert color="red" icon={<IconAlertTriangle />} role="alert">
            {t(errorKey(start.error ?? schedule.error))}
          </Alert>
        )}
        {/* Read out once when the wait starts, not every second. */}
        <VisuallyHidden role="status" aria-live="polite">
          {countdown === null
            ? ''
            : t('send.confirm.countdownAnnounce', { count: LAST_CHANCE_SECONDS })}
        </VisuallyHidden>
        {later ? (
          <Group>
            <Button
              size="md"
              leftSection={<IconCalendarClock size={18} />}
              loading={schedule.isPending}
              disabled={!when || !timeUsable}
              onClick={() => {
                if (!when) return;
                schedule.mutate(
                  { ...check, when: { local: when }, carryOn },
                  { onSuccess: (send) => void navigate(`/send/${send.id}`) },
                );
              }}
            >
              {t('send.confirm.schedule')}
            </Button>
            <Button
              variant="default"
              onClick={() => {
                setLater(false);
                setCarryOn(false);
              }}
            >
              {t('send.confirm.notLater')}
            </Button>
          </Group>
        ) : countdown === null ? (
          <Group>
            <Button
              size="md"
              leftSection={<IconSend size={18} />}
              loading={start.isPending}
              disabled={!preferences.data}
              onClick={() => {
                if (preferences.data?.confirmBeforeSend) setCountdown(LAST_CHANCE_SECONDS);
                else startSending();
              }}
            >
              {t('send.confirm.send')}
            </Button>
            <Button
              size="md"
              variant="default"
              leftSection={<IconCalendarClock size={18} />}
              disabled={start.isPending}
              onClick={() => {
                setLater(true);
                setCarryOn(false);
              }}
            >
              {t('send.confirm.later')}
            </Button>
          </Group>
        ) : (
          <Group>
            <Text fw={600} aria-hidden>
              {t('send.confirm.countdown', { count: countdown })}
            </Text>
            <Button
              variant="default"
              // The Send button has gone: keep the keyboard on the way to call it off.
              ref={(button) => button?.focus()}
              onClick={() => {
                setCountdown(null);
              }}
            >
              {t('send.confirm.cancel')}
            </Button>
          </Group>
        )}
      </Stack>
    </Paper>
  );
}

/** "Carry on by itself the next day": the person's choice for this send, never on by default. */
function CarryOnChoice({
  checked,
  onChange,
  help,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  help: string;
}) {
  const { t } = useTranslation();
  return (
    <Checkbox
      checked={checked}
      onChange={(event) => {
        onChange(event.currentTarget.checked);
      }}
      label={t('send.confirm.carryOn')}
      description={checked ? help : `${help} ${t('send.confirm.carryOnOff')}`}
    />
  );
}
