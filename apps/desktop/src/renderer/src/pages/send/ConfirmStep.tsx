import { Alert, Button, Checkbox, Group, Loader, Paper, Stack, Text, Title } from '@mantine/core';
import type { LocalDateTimeInfo, SenderInfo } from '@postloom/contracts';
import { daysToSend } from '@postloom/core';
import {
  IconAlertTriangle,
  IconCalendarClock,
  IconInfoCircle,
  IconSend,
} from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LastChance, LastChanceAnnouncer, useLastChance } from '../../components/LastChance';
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

  // "Always ask me before sending": a few seconds to change your mind.
  const lastChance = useLastChance(startSending);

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
        <LastChanceAnnouncer left={lastChance.left} />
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
        ) : lastChance.left === null ? (
          <Group>
            <Button
              size="md"
              leftSection={<IconSend size={18} />}
              loading={start.isPending}
              disabled={!preferences.data}
              onClick={() => {
                if (preferences.data?.confirmBeforeSend) lastChance.start();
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
          <LastChance left={lastChance.left} onCancel={lastChance.cancel} />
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
