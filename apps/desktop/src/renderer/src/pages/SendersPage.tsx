import {
  Alert,
  Badge,
  Button,
  Divider,
  Group,
  Modal,
  NumberInput,
  Paper,
  Select,
  Skeleton,
  Stack,
  Tabs,
  Text,
  TextInput,
  Title,
  UnstyledButton,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { MAX_COPIES, type EmailAccountInfo, type SenderInfo } from '@postloom/contracts';
import { isPlausibleEmail, PROVIDER_PRESETS } from '@postloom/core';
import { IconAlertTriangle, IconPlus } from '@tabler/icons-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { accountNeedsYou } from '../api/account-status';
import { errorKey } from '../api/ipc';
import {
  useAccounts,
  useCreateSender,
  useDeleteAccount,
  useDeleteSender,
  useSenders,
  useSendTestEmail,
  useTestAccount,
  useUpdateSender,
} from '../api/queries';
import { ConnectAccount } from '../components/ConnectAccount';
import { BrandLookCard } from '../components/BrandLookCard';
import { DomainCheckCard } from '../components/DomainCheckCard';
import { EditAccountForm } from '../components/EditAccountForm';
import { EmptyState } from '../components/EmptyState';
import { FixPasswordForm } from '../components/FixPasswordForm';
import { SignInPanel } from '../components/SignInPanel';
import { InheritedField } from '../components/InheritedField';
import { PageHeader } from '../components/PageHeader';
import { SignatureEditor } from '../components/SignatureEditor';
import { PasswordProtectionNotice } from '../components/PasswordProtectionNotice';
import { ProviderPicker } from '../components/ProviderPicker';
import { StatusPill, type StatusTone } from '../components/StatusPill';
import classes from './SendersPage.module.css';

function accountStatus(account: EmailAccountInfo): { tone: StatusTone; key: string } {
  if (accountNeedsYou(account)) return { tone: 'danger', key: 'accounts.statusNeedsYou' };
  if (account.lastTestOk) return { tone: 'success', key: 'accounts.statusWorking' };
  return { tone: 'neutral', key: 'accounts.statusNotChecked' };
}

export function SendersPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const accounts = useAccounts();
  const senders = useSenders();
  const [tab, setTab] = useState<string | null>('senders');
  const [creating, { open: openCreate, close: closeCreate }] = useDisclosure(false);
  const [chosenId, setChosenId] = useState<string | null>(null);

  const needingYou = accounts.data?.filter(accountNeedsYou).length ?? 0;
  const noAccounts = accounts.data?.length === 0;
  // Accounts and senders only need telling apart once there is more than one.
  const simple = accounts.data?.length === 1 && (senders.data?.length ?? 0) <= 1;

  const newButton = (
    <Button leftSection={<IconPlus size={18} />} onClick={openCreate} disabled={noAccounts}>
      {t('senders.new')}
    </Button>
  );

  const error = accounts.error ?? senders.error;

  return (
    <Stack gap="lg">
      <PageHeader
        helpTopic="connect-other"
        title={t('senders.title')}
        description={t('senders.intro')}
        action={newButton}
      />

      {error && (
        <Alert color="red" icon={<IconAlertTriangle />} role="alert">
          {t(errorKey(error))}
        </Alert>
      )}

      {(accounts.isPending || senders.isPending) && (
        <Stack gap="sm" aria-busy="true" aria-label={t('common.loading')}>
          <Skeleton height={72} radius="lg" />
          <Skeleton height={72} radius="lg" />
        </Stack>
      )}

      {noAccounts && (
        <EmptyState
          title={t('senders.noAccountsTitle')}
          description={t('senders.noAccountsBody')}
          action={<Button onClick={() => void navigate('/setup')}>{t('senders.connect')}</Button>}
        />
      )}

      {/* One account and one sender: no tabs, just the sender and its account. */}
      {simple && accounts.data && senders.data && (
        <Stack gap="xl">
          <SendersTab
            senders={senders.data}
            accounts={accounts.data}
            chosenId={chosenId}
            onChoose={setChosenId}
            newButton={newButton}
          />
          <Stack gap="md" component="section" aria-labelledby="email-account-heading">
            <Title order={2} size="h4" id="email-account-heading">
              {t('senders.accountHeading')}
            </Title>
            <AccountsTab accounts={accounts.data} />
          </Stack>
        </Stack>
      )}

      {accounts.data && accounts.data.length > 0 && senders.data && !simple && (
        <Tabs value={tab} onChange={setTab} keepMounted={false}>
          <Tabs.List>
            <Tabs.Tab
              value="senders"
              rightSection={<Badge variant="light">{senders.data.length}</Badge>}
            >
              {t('senders.tabSenders')}
            </Tabs.Tab>
            <Tabs.Tab
              value="accounts"
              rightSection={
                needingYou > 0 ? (
                  <StatusPill tone="danger">
                    {t('senders.needsYou', { count: needingYou })}
                  </StatusPill>
                ) : (
                  <Badge variant="light">{accounts.data.length}</Badge>
                )
              }
            >
              {t('senders.tabAccounts')}
            </Tabs.Tab>
          </Tabs.List>

          <Tabs.Panel value="senders" pt="lg">
            <SendersTab
              senders={senders.data}
              accounts={accounts.data}
              chosenId={chosenId}
              onChoose={setChosenId}
              newButton={newButton}
            />
          </Tabs.Panel>
          <Tabs.Panel value="accounts" pt="lg">
            <AccountsTab accounts={accounts.data} />
          </Tabs.Panel>
        </Tabs>
      )}

      <Modal opened={creating} onClose={closeCreate} title={t('senders.newTitle')} size="lg">
        {accounts.data && (
          <SenderForm
            accounts={accounts.data}
            onDone={(sender) => {
              setChosenId(sender.id);
              setTab('senders');
              closeCreate();
            }}
          />
        )}
      </Modal>
    </Stack>
  );
}

// ------------------------------------------------------------------ Senders

function SendersTab({
  senders,
  accounts,
  chosenId,
  onChoose,
  newButton,
}: {
  senders: SenderInfo[];
  accounts: EmailAccountInfo[];
  chosenId: string | null;
  onChoose: (id: string) => void;
  newButton: ReactNode;
}) {
  const { t } = useTranslation();
  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  const selected = senders.find((sender) => sender.id === chosenId) ?? senders[0];

  if (!selected) {
    return (
      <EmptyState
        title={t('senders.emptyTitle')}
        description={t('senders.emptyBody')}
        action={newButton}
      />
    );
  }

  return (
    <div className={classes.layout}>
      <nav aria-label={t('senders.listLabel')} className={classes.list}>
        {senders.map((sender) => {
          const account = accountsById.get(sender.emailAccountId);
          const broken = account ? accountNeedsYou(account) : true;
          return (
            <UnstyledButton
              key={sender.id}
              className={classes.item}
              data-selected={sender.id === selected.id || undefined}
              aria-current={sender.id === selected.id ? 'true' : undefined}
              onClick={() => {
                onChoose(sender.id);
              }}
            >
              <Text fw={650}>{sender.name}</Text>
              <Text size="sm" c="var(--pl-muted)">
                {t('senders.via', { account: account?.name ?? '' })} ·{' '}
                {broken
                  ? t('accounts.statusNeedsYou')
                  : t('senders.templates', { count: sender.templateCount })}
              </Text>
            </UnstyledButton>
          );
        })}
      </nav>
      <SenderDetails key={selected.id} sender={selected} accounts={accounts} />
    </div>
  );
}

function SenderDetails({ sender, accounts }: { sender: SenderInfo; accounts: EmailAccountInfo[] }) {
  const { t } = useTranslation();
  const updateSender = useUpdateSender();
  const deleteSender = useDeleteSender();
  const account = accounts.find((candidate) => candidate.id === sender.emailAccountId);
  const [editingDelay, setEditingDelay] = useState(sender.delayMs !== null);
  const [delaySeconds, setDelaySeconds] = useState(
    Math.round((sender.delayMs ?? sender.effective.delayMs.value) / 1000),
  );

  const { delayMs, dailyLimit } = sender.effective;
  const accountName = account?.name ?? '';
  const delaySource =
    delayMs.source === 'sender'
      ? t('senders.fromSender')
      : delayMs.source === 'account'
        ? t('senders.fromAccount', { account: accountName })
        : t('senders.fromApp');
  const limitSource =
    dailyLimit.source === 'account'
      ? t('senders.limitFromAccount', { account: accountName })
      : dailyLimit.source === 'provider' && account
        ? t(
            PROVIDER_PRESETS[account.provider].dailyLimitIsOurs
              ? 'senders.limitFromPostloom'
              : 'senders.limitFromProvider',
            { provider: PROVIDER_PRESETS[account.provider].label, limit: dailyLimit.value },
          )
        : t('senders.limitFromApp');

  const saveDelay = (value: number | null) => {
    updateSender.mutate(
      { id: sender.id, delayMs: value },
      {
        onSuccess: () => {
          notifications.show({ message: t('senders.saved'), color: 'green' });
        },
      },
    );
  };

  const inUse = sender.templateCount > 0;

  return (
    <Stack gap="md" className={classes.details}>
      <Paper withBorder p="lg" radius="lg">
        <Group justify="space-between" mb="md">
          <Title order={2} size="h3">
            {sender.name}
          </Title>
          <Text size="sm" c="var(--pl-muted)">
            {t('senders.templates', { count: sender.templateCount })}
          </Text>
        </Group>
        <SenderForm accounts={accounts} sender={sender} />
      </Paper>

      <Paper withBorder p="lg" radius="lg">
        <Text size="sm" fw={700} c="var(--pl-muted)" tt="uppercase" mb="xs">
          {t('senders.pace')}
        </Text>
        <InheritedField
          label={t('senders.delayLabel')}
          source={delaySource}
          value={t('senders.seconds', { count: Math.round(delayMs.value / 1000) })}
          action={
            sender.delayMs === null ? (
              <Button
                variant="default"
                size="sm"
                onClick={() => {
                  setEditingDelay(true);
                }}
              >
                {t('senders.changeDelay')}
              </Button>
            ) : (
              <Button
                variant="subtle"
                size="sm"
                onClick={() => {
                  setEditingDelay(false);
                  saveDelay(null);
                }}
              >
                {t('senders.useInherited')}
              </Button>
            )
          }
        />
        {editingDelay && (
          <Group align="flex-end" mb="sm">
            <NumberInput
              label={t('senders.delayInputLabel')}
              min={0}
              max={60}
              allowDecimal={false}
              value={delaySeconds}
              onChange={(value) => {
                if (typeof value === 'number') setDelaySeconds(value);
              }}
              w={200}
            />
            <Button
              variant="default"
              loading={updateSender.isPending}
              onClick={() => {
                saveDelay(delaySeconds * 1000);
              }}
            >
              {t('senders.save')}
            </Button>
          </Group>
        )}
        <Divider my="xs" />
        <InheritedField
          label={t('senders.dailyLabel')}
          source={limitSource}
          value={String(dailyLimit.value)}
        />
      </Paper>

      <BrandLookCard key={JSON.stringify(sender.brand)} sender={sender} />

      <DomainCheckCard key={`${sender.emailAccountId} ${sender.fromAddress}`} sender={sender} />

      <Group gap="sm">
        <Button
          variant="subtle"
          color="red"
          disabled={inUse}
          loading={deleteSender.isPending}
          onClick={() => {
            deleteSender.mutate(sender.id, {
              onSuccess: () => {
                notifications.show({ message: t('senders.deleted', { name: sender.name }) });
              },
            });
          }}
        >
          {t('senders.delete')}
        </Button>
        {inUse && (
          <Text size="sm" c="var(--pl-muted)">
            {t('senders.deleteBlocked', { count: sender.templateCount })}
          </Text>
        )}
      </Group>
      {deleteSender.error && (
        <Alert color="red" icon={<IconAlertTriangle />} role="alert">
          {t(errorKey(deleteSender.error))}
        </Alert>
      )}
    </Stack>
  );
}

/** The addresses typed in one box, separated by commas, semicolons or spaces. */
const addressesIn = (typed: string) => typed.split(/[;,\s]+/).filter(Boolean);

/** Adds a sender, or edits one when `sender` is given. */
function SenderForm({
  accounts,
  sender,
  onDone,
}: {
  accounts: EmailAccountInfo[];
  sender?: SenderInfo;
  onDone?: (sender: SenderInfo) => void;
}) {
  const { t } = useTranslation();
  const createSender = useCreateSender();
  const updateSender = useUpdateSender();
  const firstAccount = accounts[0];
  const [accountId, setAccountId] = useState(sender?.emailAccountId ?? firstAccount?.id ?? '');
  const account = accounts.find((candidate) => candidate.id === accountId);
  const [name, setName] = useState(sender?.name ?? '');
  const [fromName, setFromName] = useState(sender?.fromName ?? '');
  const [fromAddress, setFromAddress] = useState(sender?.fromAddress ?? account?.address ?? '');
  const [replyTo, setReplyTo] = useState(sender?.replyTo ?? '');
  const [cc, setCc] = useState((sender?.defaultCc ?? []).join(', '));
  const [bcc, setBcc] = useState((sender?.defaultBcc ?? []).join(', '));
  const [signature, setSignature] = useState(sender?.signature ?? null);
  const [submitted, setSubmitted] = useState(false);

  const copiesProblem = (typed: string) => {
    const addresses = addressesIn(typed);
    const wrong = addresses.find((address) => !isPlausibleEmail(address));
    if (wrong) return t('senders.copyInvalid', { address: wrong });
    return addresses.length > MAX_COPIES ? t('senders.copyTooMany', { max: MAX_COPIES }) : null;
  };
  const problems = {
    fromName: fromName.trim() ? null : t('senders.fromNameMissing'),
    fromAddress: isPlausibleEmail(fromAddress) ? null : t('accounts.addressInvalid'),
    replyTo:
      replyTo.trim() === '' || isPlausibleEmail(replyTo) ? null : t('accounts.addressInvalid'),
    cc: copiesProblem(cc),
    bcc: copiesProblem(bcc),
  };
  const valid = Object.values(problems).every((problem) => !problem);
  const busy = createSender.isPending || updateSender.isPending;
  const failure = createSender.error ?? updateSender.error;

  const submit = async (event: { preventDefault: () => void }) => {
    event.preventDefault();
    setSubmitted(true);
    if (!valid || busy) return;
    const values = {
      name: name.trim() || fromName.trim(),
      emailAccountId: accountId,
      fromName: fromName.trim(),
      fromAddress: fromAddress.trim(),
      replyTo: replyTo.trim() || null,
      defaultCc: addressesIn(cc),
      defaultBcc: addressesIn(bcc),
      signature,
    };
    try {
      const saved = sender
        ? await updateSender.mutateAsync({ id: sender.id, ...values })
        : await createSender.mutateAsync(values);
      if (sender) notifications.show({ message: t('senders.saved'), color: 'green' });
      onDone?.(saved);
    } catch {
      // Shown below.
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} noValidate>
      <Stack gap="md">
        <TextInput
          label={t('senders.fromNameLabel')}
          description={t('senders.fromNameHint')}
          value={fromName}
          onChange={(event) => {
            setFromName(event.currentTarget.value);
          }}
          error={submitted ? problems.fromName : undefined}
          required
          data-autofocus
        />
        <TextInput
          label={t('senders.fromAddressLabel')}
          description={t('senders.fromAddressHint')}
          type="email"
          value={fromAddress}
          onChange={(event) => {
            setFromAddress(event.currentTarget.value);
          }}
          error={submitted ? problems.fromAddress : undefined}
          required
        />
        <TextInput
          label={t('senders.replyToLabel')}
          description={t('senders.replyToHint')}
          type="email"
          value={replyTo}
          onChange={(event) => {
            setReplyTo(event.currentTarget.value);
          }}
          error={submitted ? problems.replyTo : undefined}
        />
        <TextInput
          label={t('senders.ccLabel')}
          description={t('senders.ccHint')}
          value={cc}
          onChange={(event) => {
            setCc(event.currentTarget.value);
          }}
          error={submitted ? problems.cc : undefined}
        />
        <TextInput
          label={t('senders.bccLabel')}
          description={t('senders.bccHint')}
          value={bcc}
          onChange={(event) => {
            setBcc(event.currentTarget.value);
          }}
          error={submitted ? problems.bcc : undefined}
        />
        <SignatureEditor value={signature} onChange={setSignature} />
        <Select
          label={t('senders.accountLabel')}
          data={accounts.map((option) => ({
            value: option.id,
            label: `${option.name} (${option.address})`,
          }))}
          value={accountId}
          onChange={(value) => {
            if (value) setAccountId(value);
          }}
          allowDeselect={false}
        />
        <TextInput
          label={t('senders.nameLabel')}
          description={t('senders.nameHint')}
          placeholder={fromName}
          value={name}
          onChange={(event) => {
            setName(event.currentTarget.value);
          }}
        />
        {failure && (
          <Alert color="red" icon={<IconAlertTriangle />} role="alert">
            {t(errorKey(failure))}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button type="submit" loading={busy}>
            {sender ? t('senders.save') : t('senders.create')}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

// ----------------------------------------------------------------- Accounts

function AccountsTab({ accounts }: { accounts: EmailAccountInfo[] }) {
  const { t } = useTranslation();
  const [connecting, { open, close }] = useDisclosure(false);
  const [provider, setProvider] = useState<keyof typeof PROVIDER_PRESETS | null>(null);
  // An address typed under "Something else" before taking up a known provider's settings.
  const [carriedAddress, setCarriedAddress] = useState('');

  return (
    <Stack gap="md">
      {accounts.map((account) => (
        <AccountCard key={account.id} account={account} />
      ))}
      <Group>
        <Button
          variant="default"
          leftSection={<IconPlus size={18} />}
          onClick={() => {
            setProvider(null);
            open();
          }}
        >
          {t('accounts.connectAnother')}
        </Button>
      </Group>

      <Modal opened={connecting} onClose={close} title={t('accounts.connectTitle')} size="xl">
        <Stack gap="md">
          <ProviderPicker value={provider} onChange={setProvider} />
          {provider && (
            <>
              <PasswordProtectionNotice />
              <ConnectAccount
                key={provider}
                provider={provider}
                onConnected={close}
                initialAddress={carriedAddress}
                onProviderChange={(next, address) => {
                  setCarriedAddress(address);
                  setProvider(next);
                }}
              />
            </>
          )}
        </Stack>
      </Modal>
    </Stack>
  );
}

function AccountCard({ account }: { account: EmailAccountInfo }) {
  const { t, i18n } = useTranslation();
  const testAccount = useTestAccount();
  const sendTest = useSendTestEmail();
  const deleteAccount = useDeleteAccount();
  const status = accountStatus(account);
  const broken = accountNeedsYou(account);
  const inUse = account.senderCount > 0;
  const lastChecked = account.lastTestedAt
    ? t('accounts.lastChecked', {
        when: new Intl.DateTimeFormat(i18n.language, {
          dateStyle: 'medium',
          timeStyle: 'short',
        }).format(new Date(account.lastTestedAt)),
      })
    : t('accounts.neverChecked');
  const actionError = testAccount.error ?? sendTest.error ?? deleteAccount.error;
  const [editing, { open: openEdit, close: closeEdit }] = useDisclosure(false);
  // Sending services have a key where others have a password.
  const keyed = PROVIDER_PRESETS[account.provider].secret === 'key' ? 'Key' : '';

  return (
    <Paper
      withBorder
      p="lg"
      radius="lg"
      className={classes.account}
      data-broken={broken || undefined}
      aria-label={account.name}
      component="section"
    >
      <Group justify="space-between" wrap="nowrap" align="flex-start">
        <Group gap="md" wrap="nowrap">
          <span className={classes.badge} aria-hidden>
            {account.provider === 'other'
              ? '@'
              : PROVIDER_PRESETS[account.provider].label.charAt(0)}
          </span>
          <Stack gap={2}>
            <Text fw={700}>{account.name}</Text>
            <Text size="sm" c="var(--pl-muted)">
              {account.address} · {t('accounts.usedBy', { count: account.senderCount })}
            </Text>
            {account.auth !== 'password' && (
              <Text size="sm" c="var(--pl-muted)">
                {t(`signIn.${account.auth}.signedInWith`)}
              </Text>
            )}
            <Text size="sm" c="var(--pl-muted)">
              {lastChecked}
            </Text>
          </Stack>
        </Group>
        <StatusPill tone={status.tone}>{t(status.key)}</StatusPill>
      </Group>

      {broken && (
        <Stack gap="sm" mt="md" className={classes.fix}>
          <Title order={3} size="h4">
            {account.auth !== 'password'
              ? t('signIn.againTitle', { name: account.name })
              : t(`accounts.${account.hasPassword ? 'fixTitle' : 'fixMissingTitle'}${keyed}`, {
                  name: account.name,
                })}
          </Title>
          {account.auth === 'password' && (
            <Text size="sm" c="var(--pl-ink-soft)">
              {t(`accounts.${account.hasPassword ? 'fixBody' : 'fixMissingBody'}${keyed}`)}
            </Text>
          )}
          {account.auth === 'password' ? (
            <FixPasswordForm
              account={account}
              onFixed={() => {
                notifications.show({
                  message: t('accounts.fixed', { name: account.name }),
                  color: 'green',
                });
              }}
            />
          ) : (
            <SignInPanel
              provider={account.auth}
              accountId={account.id}
              onSignedIn={() => {
                notifications.show({
                  message: t('accounts.fixed', { name: account.name }),
                  color: 'green',
                });
              }}
            />
          )}
        </Stack>
      )}

      {actionError && (
        <Alert color="red" icon={<IconAlertTriangle />} role="alert" mt="md">
          {t(errorKey(actionError))}
        </Alert>
      )}

      <Group gap="sm" mt="md">
        <Button
          variant="default"
          loading={testAccount.isPending}
          onClick={() => {
            testAccount.mutate(account.id, {
              onSuccess: () => {
                notifications.show({
                  message: t('accounts.checkedOk', { name: account.name }),
                  color: 'green',
                });
              },
            });
          }}
        >
          {t('accounts.checkNow')}
        </Button>
        <Button
          variant="default"
          disabled={!account.hasPassword}
          loading={sendTest.isPending}
          onClick={() => {
            sendTest.mutate(
              { id: account.id },
              {
                onSuccess: ({ sentTo }) => {
                  notifications.show({
                    message: t('accounts.testSent', { address: sentTo }),
                    color: 'green',
                  });
                },
              },
            );
          }}
        >
          {t('accounts.sendTest')}
        </Button>
        <Button variant="default" onClick={openEdit}>
          {t('accounts.edit.action')}
        </Button>
        <Button
          variant="subtle"
          color="red"
          disabled={inUse}
          loading={deleteAccount.isPending}
          onClick={() => {
            deleteAccount.mutate(account.id, {
              onSuccess: () => {
                notifications.show({ message: t('accounts.removed', { name: account.name }) });
              },
            });
          }}
        >
          {t('accounts.remove')}
        </Button>
        {inUse && (
          <Text size="sm" c="var(--pl-muted)">
            {t('accounts.removeBlocked', { count: account.senderCount })}
          </Text>
        )}
      </Group>

      <Modal
        opened={editing}
        onClose={closeEdit}
        title={t('accounts.edit.title', { name: account.name })}
        size="lg"
      >
        {/* Mounted afresh each time, so it always starts from the saved details. */}
        {editing && (
          <EditAccountForm
            account={account}
            onCancel={closeEdit}
            onSaved={(saved) => {
              closeEdit();
              notifications.show({
                message: t('accounts.edit.saved', { name: saved.name }),
                color: 'green',
              });
            }}
          />
        )}
      </Modal>
    </Paper>
  );
}
