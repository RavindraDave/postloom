import { Alert, Button, Group, List, Modal, Stack, Text, TextInput } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { MAX_DO_NOT_EMAIL_REASON } from '@postloom/contracts';
import { IconAlertTriangle, IconMailOff } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorKey } from '../api/ipc';
import { useAddDoNotEmail } from '../api/queries';

interface DoNotEmailButtonProps {
  /** The person's addresses (one row of a send can have several). */
  addresses: string[];
  /** True when they're all on the list already. */
  onList: boolean;
}

/**
 * "Don't email again", next to a person in a send's results: asks first (with
 * room for a note), then adds them to the "Do not email" list.
 */
export function DoNotEmailButton({ addresses, onList }: DoNotEmailButtonProps) {
  const { t } = useTranslation();
  const add = useAddDoNotEmail();
  const [opened, { open, close }] = useDisclosure(false);
  const [reason, setReason] = useState('');

  if (onList) {
    return (
      <Group gap={6} wrap="nowrap" c="var(--pl-ink-soft)">
        <IconMailOff size={16} aria-hidden />
        <Text size="sm">{t('doNotEmail.onList')}</Text>
      </Group>
    );
  }
  if (addresses.length === 0) return null;

  const who = addresses.join(', ');
  const submit = (event: { preventDefault: () => void }) => {
    event.preventDefault();
    add.mutate(
      { text: addresses.join('\n'), ...(reason.trim() && { reason: reason.trim() }) },
      {
        onSuccess: () => {
          setReason('');
          close();
        },
      },
    );
  };

  return (
    <>
      <Button
        size="xs"
        variant="default"
        leftSection={<IconMailOff size={14} aria-hidden />}
        aria-label={t('doNotEmail.stopLabel', { who })}
        onClick={() => {
          add.reset();
          open();
        }}
      >
        {t('doNotEmail.stop')}
      </Button>
      <Modal
        opened={opened}
        onClose={close}
        title={t('doNotEmail.stopTitle')}
        closeButtonProps={{ 'aria-label': t('common.close') }}
        centered
      >
        <form onSubmit={submit}>
          <Stack>
            {addresses.length === 1 ? (
              <Text>{t('doNotEmail.stopBody', { who })}</Text>
            ) : (
              <>
                <Text>{t('doNotEmail.stopBodyMany')}</Text>
                <List>
                  {addresses.map((address) => (
                    <List.Item key={address}>{address}</List.Item>
                  ))}
                </List>
              </>
            )}
            <TextInput
              label={t('doNotEmail.reason')}
              description={t('doNotEmail.reasonHint')}
              maxLength={MAX_DO_NOT_EMAIL_REASON}
              value={reason}
              onChange={(event) => {
                setReason(event.currentTarget.value);
              }}
            />
            {add.error && (
              <Alert color="red" icon={<IconAlertTriangle />} role="alert">
                {t(errorKey(add.error))}
              </Alert>
            )}
            <Group justify="flex-end">
              <Button variant="default" onClick={close}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" loading={add.isPending}>
                {t('doNotEmail.stop')}
              </Button>
            </Group>
          </Stack>
        </form>
      </Modal>
    </>
  );
}
