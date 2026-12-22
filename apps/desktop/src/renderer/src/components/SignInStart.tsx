import { Alert, Button, Stack, Switch, Text } from '@mantine/core';
import { IconAlertTriangle } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorKey } from '../api/ipc';
import { useOpenStartupSettings, useSetSignInStart, useSignInStart } from '../api/queries';

interface SignInStartProps {
  /** The sentence under the switch: why someone would want it, for where it is shown. */
  hintKey: 'signInStart.hint' | 'signInStart.offerHint';
  /** Leave it out when it is already on (an offer has nothing to offer then). */
  hideWhenOn?: boolean;
}

/**
 * "Open Postloom when I sign in to this computer". Off unless the person
 * switches it on. It shows what the computer says now, which can differ from
 * what was last chosen here (it can be switched off in the system's settings).
 */
function SignInStart({ hintKey, hideWhenOn = false }: SignInStartProps) {
  const { t } = useTranslation();
  const state = useSignInStart();
  const set = useSetSignInStart();
  const openSettings = useOpenStartupSettings();
  // What it was when first shown: an offer that was just accepted stays on screen.
  const [wasOn, setWasOn] = useState<boolean | null>(null);

  const now = state.data;
  if (!now || now.how === 'unavailable') return null;
  if (now.how === 'switch' && wasOn === null) setWasOn(now.on);
  if (hideWhenOn && now.how === 'switch' && (wasOn ?? now.on)) return null;

  const failure = set.error ?? openSettings.error;
  const problem = failure && (
    <Alert color="red" icon={<IconAlertTriangle />} role="alert">
      {errorKey(failure) === 'errors.unexpected' ? t('signInStart.failed') : t(errorKey(failure))}
    </Alert>
  );

  if (now.how === 'windowsSettings') {
    return (
      <Stack gap="xs" align="flex-start">
        <Text fw={500}>{t('signInStart.label')}</Text>
        <Text size="sm" c="var(--pl-ink-soft)">
          {t('signInStart.storeBody')} {t('signInStart.storeWindow')}
        </Text>
        <Button
          variant="default"
          size="xs"
          loading={openSettings.isPending}
          onClick={() => {
            openSettings.mutate();
          }}
        >
          {t('signInStart.openWindowsStartup')}
        </Button>
        {problem}
      </Stack>
    );
  }

  return (
    <Stack gap="xs" align="flex-start">
      <Switch
        size="md"
        checked={now.on}
        disabled={set.isPending}
        onChange={(event) => {
          set.mutate(event.currentTarget.checked);
        }}
        label={t('signInStart.label')}
        description={t(hintKey)}
      />
      {now.needsApproval && (
        <Alert color="yellow" icon={<IconAlertTriangle />} role="status">
          <Stack gap="xs" align="flex-start">
            <Text size="sm">{t('signInStart.needsApproval')}</Text>
            <Button
              variant="default"
              size="xs"
              loading={openSettings.isPending}
              onClick={() => {
                openSettings.mutate();
              }}
            >
              {t('signInStart.openLoginItems')}
            </Button>
          </Stack>
        </Alert>
      )}
      {problem}
    </Stack>
  );
}

/** The switch in Settings → Sending. */
export function SignInStartSetting() {
  return <SignInStart hintKey="signInStart.hint" />;
}

/**
 * The same choice, offered where a send is being scheduled. Shows nothing
 * when it is already on, or when this copy of Postloom can't offer it.
 */
export function SignInStartOffer() {
  return <SignInStart hintKey="signInStart.offerHint" hideWhenOn />;
}
