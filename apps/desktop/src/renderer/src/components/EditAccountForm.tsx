import {
  Alert,
  Anchor,
  Button,
  Checkbox,
  Group,
  NumberInput,
  PasswordInput,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import type { EmailAccountInfo, UpdateAccountInput } from '@postloom/contracts';
import { isPlausibleEmail, limitNeedsConfirmation, PROVIDER_PRESETS } from '@postloom/core';
import { IconAlertTriangle } from '@tabler/icons-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePreferences, useSenders, useUpdateAccount } from '../api/queries';
import { connectErrorText } from './ConnectAccountForm';

interface EditAccountFormProps {
  account: EmailAccountInfo;
  onSaved: (account: EmailAccountInfo) => void;
  onCancel: () => void;
}

const numberOrNull = (value: number | string): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/**
 * Editing a connected account. Only what changed is sent. Anything that
 * affects signing in is checked with the server (in the main process) before
 * it is saved, and a saved password or key is never sent to a different
 * server: a new server needs it typed again.
 */
export function EditAccountForm({ account, onSaved, onCancel }: EditAccountFormProps) {
  const { t } = useTranslation();
  const preset = PROVIDER_PRESETS[account.provider];
  const provider = t(`accounts.providers.${account.provider}.label`);
  const signedIn = account.auth !== 'password';
  const isKey = preset.secret === 'key';
  const updateAccount = useUpdateAccount();
  const senders = useSenders();
  const preferences = usePreferences();
  const serverId = useId();

  const [name, setName] = useState(account.name);
  const [address, setAddress] = useState(account.address);
  const [moveSenders, setMoveSenders] = useState(true);
  const [limit, setLimit] = useState<number | string>(account.dailyLimit ?? '');
  const [wait, setWait] = useState<number | string>(
    account.delayMs === null ? '' : account.delayMs / 1000,
  );
  const [showServer, setShowServer] = useState(false);
  const [host, setHost] = useState(account.host);
  const [port, setPort] = useState(account.port);
  const [security, setSecurity] = useState(account.security);
  const [username, setUsername] = useState(account.username);
  const [password, setPassword] = useState('');
  const [submitted, setSubmitted] = useState(false);
  // Shown once a limit above the provider's figure is asked for; saving needs a second, explicit click.
  const [confirmingLimit, setConfirmingLimit] = useState(false);

  const editsSignInName = preset.signInName === 'address' || preset.signInName === 'separate';
  const newLimit = numberOrNull(limit);
  const newDelayMs = numberOrNull(wait) === null ? null : Math.round(Number(wait) * 1000);
  const addressChanged = address.trim().toLowerCase() !== account.address.toLowerCase();
  const hostChanged = host.trim().toLowerCase() !== account.host.toLowerCase();
  const sendersOnOldAddress = (senders.data ?? []).filter(
    (sender) =>
      sender.emailAccountId === account.id &&
      sender.fromAddress.toLowerCase() === account.address.toLowerCase(),
  ).length;
  const limitAlreadyAgreed =
    account.limitAboveProviderConfirmed &&
    account.dailyLimit !== null &&
    newLimit !== null &&
    newLimit <= account.dailyLimit;
  const limitNeedsAgreement =
    limitNeedsConfirmation(newLimit, preset.dailyLimit) && !limitAlreadyAgreed;

  const problems = {
    name: name.trim() ? null : t('accounts.edit.nameMissing'),
    address: signedIn || isPlausibleEmail(address) ? null : t('accounts.addressInvalid'),
    host: host.trim() ? null : t('accounts.hostMissing'),
    username: username.trim() ? null : t('accounts.signInNameMissing', { provider }),
    password:
      hostChanged && !password
        ? t(isKey ? 'accounts.edit.keyForNewServer' : 'accounts.edit.passwordForNewServer')
        : null,
  };
  const valid = Object.values(problems).every((problem) => problem === null);
  const busy = updateAccount.isPending;

  const changes = (): UpdateAccountInput => ({
    id: account.id,
    ...(name.trim() !== account.name && { name: name.trim() }),
    ...(newLimit !== account.dailyLimit && { dailyLimit: newLimit }),
    ...(newDelayMs !== account.delayMs && { delayMs: newDelayMs }),
    ...(!signedIn && {
      ...(addressChanged && {
        address: address.trim(),
        updateSenderAddresses: moveSenders && sendersOnOldAddress > 0,
      }),
      ...(hostChanged && { host: host.trim() }),
      ...(port !== account.port && { port }),
      ...(security !== account.security && { security }),
      ...(editsSignInName && username.trim() !== account.username && { username: username.trim() }),
      ...(password && { password }),
    }),
  });

  const save = async (agreedToLimit: boolean) => {
    setSubmitted(true);
    // A problem with the server details is never left hidden.
    if (problems.host || problems.username || problems.password) setShowServer(true);
    if (!valid || busy) return;
    if (limitNeedsAgreement && newLimit !== account.dailyLimit && !agreedToLimit) {
      setConfirmingLimit(true);
      return;
    }
    updateAccount.reset();
    try {
      onSaved(
        await updateAccount.mutateAsync({
          ...changes(),
          ...(agreedToLimit && { confirmLimitAboveProvider: true }),
        }),
      );
    } catch {
      // Shown below from the mutation state.
      setConfirmingLimit(false);
    }
  };

  if (confirmingLimit && preset.dailyLimit !== null && newLimit !== null) {
    return (
      <Stack gap="md" pt="sm">
        <Alert
          color="yellow"
          icon={<IconAlertTriangle />}
          role="alert"
          title={t('accounts.edit.limitConfirmTitle', { limit: newLimit })}
          // On the dialog's surface the yellow title is too faint to read.
          styles={{ title: { color: 'var(--pl-ink)' } }}
        >
          <Stack gap="xs">
            <Text size="sm">
              {t(
                preset.dailyLimitIsOurs
                  ? 'accounts.edit.limitConfirmOurs'
                  : 'accounts.edit.limitConfirmPublished',
                { provider, preset: preset.dailyLimit },
              )}
            </Text>
            <Text size="sm">{t('accounts.edit.limitConfirmRisk', { provider })}</Text>
          </Stack>
        </Alert>
        <Group justify="space-between">
          <Button
            variant="default"
            onClick={() => {
              setLimit(preset.dailyLimit ?? '');
              setConfirmingLimit(false);
            }}
          >
            {t('accounts.edit.limitKeep', { preset: preset.dailyLimit })}
          </Button>
          <Button loading={busy} onClick={() => void save(true)}>
            {t('accounts.edit.limitConfirm', { limit: newLimit })}
          </Button>
        </Group>
      </Stack>
    );
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save(false);
      }}
      noValidate
    >
      <Stack gap="md" pt="sm">
        <TextInput
          label={t('accounts.edit.nameLabel')}
          description={t('accounts.nameHint')}
          value={name}
          onChange={(event) => {
            setName(event.currentTarget.value);
          }}
          error={submitted ? problems.name : undefined}
          required
          data-autofocus
        />
        {signedIn ? (
          <Text size="sm" c="var(--pl-muted)">
            {t(`accounts.edit.signedIn.${account.auth}`, { address: account.address })}
          </Text>
        ) : (
          <>
            <TextInput
              label={
                preset.kind === 'service'
                  ? t('accounts.serviceAddressLabel')
                  : t('accounts.addressLabel')
              }
              description={
                preset.kind === 'service'
                  ? t('accounts.serviceAddressHint', { provider })
                  : t('accounts.addressHint')
              }
              type="email"
              value={address}
              onChange={(event) => {
                setAddress(event.currentTarget.value);
              }}
              error={submitted ? problems.address : undefined}
              required
            />
            {addressChanged && sendersOnOldAddress > 0 && (
              <Checkbox
                label={t('accounts.edit.moveSenders', {
                  count: sendersOnOldAddress,
                  address: account.address,
                })}
                description={t('accounts.edit.moveSendersHint')}
                checked={moveSenders}
                onChange={(event) => {
                  setMoveSenders(event.currentTarget.checked);
                }}
              />
            )}
          </>
        )}
        <NumberInput
          label={t('accounts.edit.limitLabel')}
          description={[
            t('accounts.edit.limitHint', { limit: preferences.data?.dailyLimit ?? 0 }),
            preset.dailyLimit === null
              ? ''
              : t(
                  preset.dailyLimitIsOurs
                    ? 'accounts.edit.limitOurs'
                    : 'accounts.edit.limitPublished',
                  { provider, preset: preset.dailyLimit },
                ),
          ]
            .filter(Boolean)
            .join(' ')}
          placeholder={t('accounts.edit.fromSettings')}
          min={1}
          max={100_000}
          allowDecimal={false}
          allowNegative={false}
          clampBehavior="strict"
          value={limit}
          onChange={setLimit}
        />
        <NumberInput
          label={t('accounts.edit.waitLabel')}
          description={t('accounts.edit.waitHint', {
            seconds: (preferences.data?.delayMs ?? 0) / 1000,
          })}
          placeholder={t('accounts.edit.fromSettings')}
          min={0}
          max={60}
          decimalScale={1}
          allowNegative={false}
          clampBehavior="strict"
          value={wait}
          onChange={setWait}
        />

        {!signedIn && (
          <>
            <Anchor
              component="button"
              type="button"
              size="sm"
              ta="left"
              onClick={() => {
                setShowServer((shown) => !shown);
              }}
              aria-expanded={showServer}
              aria-controls={serverId}
            >
              {showServer ? t('accounts.hideServer') : t('accounts.showServer')}
            </Anchor>
            <div id={serverId} hidden={!showServer}>
              <Stack gap="md">
                <TextInput
                  label={t('accounts.hostLabel')}
                  value={host}
                  onChange={(event) => {
                    setHost(event.currentTarget.value);
                  }}
                  error={submitted ? problems.host : undefined}
                />
                <Group grow align="flex-start">
                  <NumberInput
                    label={t('accounts.portLabel')}
                    min={1}
                    max={65535}
                    allowDecimal={false}
                    value={port}
                    onChange={(value) => {
                      if (typeof value === 'number') setPort(value);
                    }}
                  />
                  <Stack gap={4}>
                    <Text size="sm" fw={500}>
                      {t('accounts.securityLabel')}
                    </Text>
                    <SegmentedControl
                      aria-label={t('accounts.securityLabel')}
                      value={security}
                      onChange={(value) => {
                        setSecurity(value);
                      }}
                      data={[
                        { value: 'starttls', label: 'STARTTLS' },
                        { value: 'tls', label: 'SSL/TLS' },
                      ]}
                    />
                  </Stack>
                </Group>
                {editsSignInName && (
                  <TextInput
                    label={
                      preset.signInName === 'separate'
                        ? t('accounts.signInNameFrom', { provider })
                        : t('accounts.usernameLabel')
                    }
                    autoComplete="off"
                    value={username}
                    onChange={(event) => {
                      setUsername(event.currentTarget.value);
                    }}
                    error={submitted ? problems.username : undefined}
                  />
                )}
                <PasswordInput
                  label={
                    isKey
                      ? t('accounts.newKeyLabel', { provider })
                      : preset.secret === 'appPassword'
                        ? t('accounts.newAppPasswordLabel')
                        : t('accounts.newPasswordLabel')
                  }
                  description={t(
                    hostChanged
                      ? isKey
                        ? 'accounts.edit.keyForNewServer'
                        : 'accounts.edit.passwordForNewServer'
                      : isKey
                        ? 'accounts.edit.keepKey'
                        : 'accounts.edit.keepPassword',
                  )}
                  autoComplete="off"
                  value={password}
                  onChange={(event) => {
                    setPassword(event.currentTarget.value);
                  }}
                  error={submitted && problems.password ? true : undefined}
                />
              </Stack>
            </div>
          </>
        )}

        {updateAccount.error && (
          <Alert color="red" icon={<IconAlertTriangle />} role="alert">
            {connectErrorText(t, updateAccount.error, preset)}
          </Alert>
        )}

        <Group justify="space-between">
          <Button variant="default" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" loading={busy}>
            {t('accounts.edit.save')}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
