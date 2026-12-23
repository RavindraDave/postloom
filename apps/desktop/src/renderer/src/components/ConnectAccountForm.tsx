import {
  Alert,
  Anchor,
  Button,
  Collapse,
  Group,
  NativeSelect,
  NumberInput,
  PasswordInput,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import type { EmailAccountInfo } from '@postloom/contracts';
import {
  guessProvider,
  isPlausibleEmail,
  KEY_SIGN_IN_NAME,
  PROVIDER_PRESETS,
  regionHost,
  type ProviderId,
  type ProviderPreset,
} from '@postloom/core';
import { IconAlertTriangle, IconInfoCircle } from '@tabler/icons-react';
import type { TFunction } from 'i18next';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { errorKey, IpcError } from '../api/ipc';
import { useCreateAccount, useSecurity } from '../api/queries';

interface ConnectAccountFormProps {
  provider: ProviderId;
  onConnected: (account: EmailAccountInfo) => void;
  /** Shown to the left of the main button, e.g. "Back" or "Cancel". */
  secondaryAction?: ReactNode;
  /** An address typed before switching to this provider. */
  initialAddress?: string | undefined;
  /**
   * Lets the form offer a provider's own settings when the address typed
   * under "Something else" belongs to one we know.
   */
  onProviderChange?: ((provider: ProviderId, address: string) => void) | undefined;
}

/** Where to find the password or key, in the provider's own words where we have them. */
export function secretHelp(t: TFunction, preset: ProviderPreset): string {
  if (preset.secret === 'appPassword') return t(`accounts.providers.${preset.id}.appPasswordHelp`);
  return t(
    [
      `accounts.providers.${preset.id}.secretHelp`,
      preset.secret === 'key' ? 'accounts.keyHint' : 'accounts.passwordHint',
    ],
    { provider: t(`accounts.providers.${preset.id}.label`) },
  );
}

/**
 * What to say when signing in fails: a refused key gets its own words, since
 * "app password" advice makes no sense for a sending service.
 */
export function connectErrorText(t: TFunction, error: unknown, preset: ProviderPreset): string {
  const refused =
    error instanceof IpcError &&
    error.shape.code === 'EMAIL_AUTH_FAILED' &&
    error.shape.messageKey === 'errors.emailAuthFailed';
  if (refused && preset.secret === 'key') {
    return t('accounts.keyRefused', { provider: t(`accounts.providers.${preset.id}.label`) });
  }
  return t(errorKey(error));
}

/**
 * Email address + password, app password or key. Saving signs in to the
 * provider first (in the main process), so nothing is stored unless it works.
 * Server details are pre-filled from the provider and hidden unless the
 * person picked "Something else" or asks to see them.
 */
export function ConnectAccountForm({
  provider,
  onConnected,
  secondaryAction,
  initialAddress = '',
  onProviderChange,
}: ConnectAccountFormProps) {
  const { t } = useTranslation();
  const preset = PROVIDER_PRESETS[provider];
  const label = t(`accounts.providers.${provider}.label`);
  const security = useSecurity();
  const createAccount = useCreateAccount();
  const isService = preset.kind === 'service';
  const asksSignInName = preset.signInName === 'separate';
  const asksRegion = preset.regionHostPattern !== undefined;

  const [address, setAddress] = useState(initialAddress);
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [showServer, setShowServer] = useState(provider === 'other');
  const [host, setHost] = useState(preset.host);
  const [region, setRegion] = useState('');
  const [port, setPort] = useState<number>(preset.port);
  const [connectionSecurity, setConnectionSecurity] = useState(preset.security);
  const [username, setUsername] = useState('');
  const [submitted, setSubmitted] = useState(false);

  const cantSavePasswords = security.data?.secretProtection === 'unavailable';
  const signInName =
    typeof preset.signInName === 'object'
      ? preset.signInName.fixed
      : preset.signInName === 'secret'
        ? // The key signs in by itself; it is only ever sent and kept as the key.
          KEY_SIGN_IN_NAME
        : username.trim() || (asksSignInName ? '' : address.trim());
  // "My Gmail"; for other providers the address says more than "Something else".
  const defaultName =
    provider === 'other'
      ? address.trim() || t('accounts.defaultNameOther')
      : t('accounts.defaultName', { provider: preset.label });
  const hostMissing = host.trim() === '';
  const problems = {
    address: isPlausibleEmail(address) ? null : t('accounts.addressInvalid'),
    region: asksRegion && hostMissing ? t('accounts.regionInvalid') : null,
    signInName:
      asksSignInName && !signInName ? t('accounts.signInNameMissing', { provider: label }) : null,
    password: password
      ? null
      : preset.secret === 'key'
        ? t('accounts.keyMissing')
        : t('accounts.passwordMissing'),
    host: hostMissing ? t('accounts.hostMissing') : null,
  };
  const valid = Object.values(problems).every((problem) => problem === null);
  const busy = createAccount.isPending;
  const failure = createAccount.error;

  // Under "Something else": an address whose provider's settings we know.
  const suggested =
    provider === 'other' && isPlausibleEmail(address) ? guessProvider(address) : 'other';
  const suggestedLabel = t(`accounts.providers.${suggested}.label`);

  const submit = async (event: { preventDefault: () => void }) => {
    event.preventDefault();
    setSubmitted(true);
    if (!valid || busy || cantSavePasswords) return;
    createAccount.reset();
    try {
      // The main process signs in first and only saves the account if that works.
      const account = await createAccount.mutateAsync({
        host: host.trim(),
        port,
        security: connectionSecurity,
        username: signInName,
        address: address.trim(),
        password,
        provider,
        name: name.trim() || defaultName,
      });
      onConnected(account);
    } catch {
      // Shown below from the mutation state.
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} noValidate>
      <Stack gap="md">
        {isService && (
          <Alert color="loom" variant="light" icon={<IconInfoCircle />} role="note">
            {t('accounts.serviceNote', { provider: label })}
          </Alert>
        )}
        <TextInput
          label={isService ? t('accounts.serviceAddressLabel') : t('accounts.addressLabel')}
          description={
            isService
              ? t('accounts.serviceAddressHint', { provider: label })
              : t('accounts.addressHint')
          }
          type="email"
          autoComplete="email"
          value={address}
          onChange={(event) => {
            setAddress(event.currentTarget.value);
          }}
          error={submitted ? problems.address : undefined}
          required
          data-autofocus
        />
        {suggested !== 'other' && onProviderChange && (
          <Alert color="loom" variant="light" icon={<IconInfoCircle />} role="status">
            <Group justify="space-between" gap="sm">
              <Text size="sm">{t('accounts.looksLike', { provider: suggestedLabel })}</Text>
              <Button
                type="button"
                variant="default"
                size="xs"
                onClick={() => {
                  onProviderChange(suggested, address.trim());
                }}
              >
                {t('accounts.useProvider', { provider: suggestedLabel })}
              </Button>
            </Group>
          </Alert>
        )}
        {preset.hosts && (
          <NativeSelect
            label={t([`accounts.providers.${provider}.hostsLabel`, 'accounts.serverChoiceLabel'], {
              provider: label,
            })}
            description={t(
              [`accounts.providers.${provider}.hostsHelp`, 'accounts.serverChoiceHint'],
              { provider: label },
            )}
            data={[
              ...preset.hosts.map((choice) => ({
                value: choice.host,
                label: t(`accounts.providers.${provider}.hosts.${choice.id}`),
              })),
              // A server typed by hand under "Show server details".
              ...(preset.hosts.some((choice) => choice.host === host)
                ? []
                : [{ value: host, label: host || t('accounts.serverChoiceOwn') }]),
            ]}
            value={host}
            onChange={(event) => {
              setHost(event.currentTarget.value);
            }}
          />
        )}
        {asksRegion && (
          <TextInput
            label={t('accounts.regionLabel', { provider: label })}
            description={t('accounts.regionHint', { provider: label })}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={region}
            onChange={(event) => {
              const next = event.currentTarget.value;
              setRegion(next);
              // Only a plain region code ever becomes part of the server name.
              setHost(regionHost(preset, next) ?? '');
            }}
            error={submitted ? problems.region : undefined}
            required
          />
        )}
        {asksSignInName && (
          <TextInput
            label={t('accounts.signInNameFrom', { provider: label })}
            description={t(
              [`accounts.providers.${provider}.signInNameHelp`, 'accounts.signInNameHint'],
              { provider: label },
            )}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={username}
            onChange={(event) => {
              setUsername(event.currentTarget.value);
            }}
            error={submitted ? problems.signInName : undefined}
            required
          />
        )}
        <PasswordInput
          label={
            preset.secret === 'key'
              ? t('accounts.keyLabel', { provider: label })
              : preset.secret === 'appPassword'
                ? t('accounts.appPasswordLabel')
                : t('accounts.passwordLabel')
          }
          description={secretHelp(t, preset)}
          autoComplete="off"
          value={password}
          onChange={(event) => {
            setPassword(event.currentTarget.value);
          }}
          error={submitted ? problems.password : undefined}
          required
        />
        <TextInput
          label={t('accounts.nameLabel')}
          description={t('accounts.nameHint')}
          placeholder={defaultName}
          value={name}
          onChange={(event) => {
            setName(event.currentTarget.value);
          }}
        />

        {provider !== 'other' && (
          <Anchor
            component="button"
            type="button"
            size="sm"
            ta="left"
            onClick={() => {
              setShowServer((shown) => !shown);
            }}
            aria-expanded={showServer}
          >
            {showServer ? t('accounts.hideServer') : t('accounts.showServer')}
          </Anchor>
        )}
        <Collapse expanded={showServer}>
          <Stack gap="md">
            <TextInput
              label={t('accounts.hostLabel')}
              description={t('accounts.hostHint')}
              value={host}
              onChange={(event) => {
                setHost(event.currentTarget.value);
              }}
              error={submitted && !asksRegion ? problems.host : undefined}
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
                  value={connectionSecurity}
                  onChange={(value) => {
                    setConnectionSecurity(value);
                  }}
                  data={[
                    { value: 'starttls', label: 'STARTTLS' },
                    { value: 'tls', label: 'SSL/TLS' },
                  ]}
                />
              </Stack>
            </Group>
            {preset.signInName === 'address' && (
              <TextInput
                label={t('accounts.usernameLabel')}
                description={t('accounts.usernameHint')}
                placeholder={address}
                value={username}
                onChange={(event) => {
                  setUsername(event.currentTarget.value);
                }}
              />
            )}
          </Stack>
        </Collapse>

        {failure && (
          <Alert color="red" icon={<IconAlertTriangle />} role="alert">
            {connectErrorText(t, failure, preset)}
          </Alert>
        )}

        <Group justify="space-between">
          {secondaryAction ?? <span />}
          <Stack gap={4} align="flex-end">
            <Button type="submit" loading={busy} disabled={cantSavePasswords}>
              {t('accounts.checkAndSave')}
            </Button>
            {busy && (
              <Text size="sm" c="var(--pl-muted)" role="status">
                {t('accounts.checking', { provider: preset.label })}
              </Text>
            )}
          </Stack>
        </Group>
      </Stack>
    </form>
  );
}
