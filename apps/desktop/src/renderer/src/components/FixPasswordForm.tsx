import { Alert, Button, Group, PasswordInput, Stack } from '@mantine/core';
import type { EmailAccountInfo } from '@postloom/contracts';
import { PROVIDER_PRESETS } from '@postloom/core';
import { IconAlertTriangle } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useUpdateAccount } from '../api/queries';
import { connectErrorText, secretHelp } from './ConnectAccountForm';

interface FixPasswordFormProps {
  account: EmailAccountInfo;
  onFixed: (account: EmailAccountInfo) => void;
}

/** "Paste it here → Check and save": the new password is only stored once it works. */
export function FixPasswordForm({ account, onFixed }: FixPasswordFormProps) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const updateAccount = useUpdateAccount();
  const busy = updateAccount.isPending;
  const failure = updateAccount.error;
  const preset = PROVIDER_PRESETS[account.provider];

  const submit = async (event: { preventDefault: () => void }) => {
    event.preventDefault();
    if (!password || busy) return;
    try {
      // Signs in with the new password first; it's only saved if that works.
      onFixed(
        await updateAccount.mutateAsync({
          id: account.id,
          password,
          // Where one key is both sign-in name and password, both change together.
          ...(preset.signInName === 'secret' && { username: password }),
        }),
      );
    } catch {
      // Shown below from the mutation state.
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} noValidate>
      <Stack gap="sm">
        <PasswordInput
          label={
            preset.secret === 'key'
              ? t('accounts.newKeyLabel', { provider: t(`accounts.providers.${preset.id}.label`) })
              : preset.secret === 'appPassword'
                ? t('accounts.newAppPasswordLabel')
                : t('accounts.newPasswordLabel')
          }
          description={preset.id === 'other' ? undefined : secretHelp(t, preset)}
          autoComplete="off"
          value={password}
          onChange={(event) => {
            setPassword(event.currentTarget.value);
          }}
        />
        {failure && (
          <Alert color="red" icon={<IconAlertTriangle />} role="alert">
            {connectErrorText(t, failure, preset)}
          </Alert>
        )}
        <Group>
          <Button type="submit" loading={busy} disabled={!password}>
            {t('accounts.checkAndSave')}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
