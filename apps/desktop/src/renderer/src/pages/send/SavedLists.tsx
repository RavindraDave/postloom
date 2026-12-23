import { Button, Group, Paper, Stack, Text, TextInput, Title } from '@mantine/core';
import type { ColumnMappingInfo, IpcOutput } from '@postloom/contracts';
import { notifications } from '@mantine/notifications';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorKey } from '../../api/ipc';
import { useForgetSavedList, useSavedLists, useSaveList } from '../../api/queries';

export type OpenedList = IpcOutput<'recipients:openSaved'>;

/** The lists saved so far, to use again without looking for the file. */
export function SavedLists({
  opening,
  onOpen,
}: {
  /** The list being read just now. */
  opening: string | null;
  onOpen: (id: string) => void;
}) {
  const { t } = useTranslation();
  const saved = useSavedLists();
  const forget = useForgetSavedList();
  if (!saved.data?.length) return null;
  return (
    <Paper withBorder radius="lg" p="lg" component="section" aria-label={t('send.list.savedTitle')}>
      <Title order={2} size="h4" mb="sm">
        {t('send.list.savedTitle')}
      </Title>
      <Stack gap="sm" component="ul" m={0} p={0} style={{ listStyle: 'none' }}>
        {saved.data.map((list) => (
          <Group key={list.id} component="li" justify="space-between" wrap="nowrap">
            <div style={{ minWidth: 0 }}>
              <Text fw={600} truncate>
                {list.name}
              </Text>
              <Text size="sm" c="var(--pl-muted)" truncate>
                {t('send.list.savedFrom', { file: list.fileName, sheet: list.sheet })}
              </Text>
            </div>
            <Group gap="xs" wrap="nowrap">
              <Button
                size="sm"
                variant="default"
                loading={opening === list.id}
                disabled={opening !== null}
                aria-label={t('send.list.savedUseLabel', { name: list.name })}
                onClick={() => {
                  onOpen(list.id);
                }}
              >
                {t('send.list.savedUse')}
              </Button>
              <Button
                size="sm"
                variant="subtle"
                color="gray"
                aria-label={t('send.list.savedForgetLabel', { name: list.name })}
                onClick={() => {
                  forget.mutate(
                    { id: list.id },
                    {
                      onSuccess: () => {
                        notifications.show({
                          message: t('send.list.savedForgotten', { file: list.fileName }),
                        });
                      },
                      onError: (error) => {
                        notifications.show({ color: 'red', message: t(errorKey(error)) });
                      },
                    },
                  );
                }}
              >
                {t('send.list.savedForget')}
              </Button>
            </Group>
          </Group>
        ))}
      </Stack>
    </Paper>
  );
}

/** The person just asked for this box, so they start in it. */
const focusOnce = (input: HTMLInputElement | null) => {
  input?.focus();
};

/** Gives the chosen list a name, to use it again next time. */
export function SaveList({
  list,
  sheet,
  mapping,
  savedAs,
}: {
  list: { token: string; fileName: string };
  sheet: string;
  mapping: ColumnMappingInfo;
  /** Its name, when it was opened from the saved lists. */
  savedAs: string | null;
}) {
  const { t } = useTranslation();
  const saved = useSavedLists();
  const save = useSaveList();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(savedAs ?? list.fileName.replace(/\.[^.]+$/, '').slice(0, 80));
  const typed = name.trim();
  const replaces = saved.data?.some((one) => one.name.toLowerCase() === typed.toLowerCase());

  if (!open) {
    return (
      <Button
        variant="subtle"
        size="sm"
        onClick={() => {
          setOpen(true);
        }}
      >
        {t('send.list.save')}
      </Button>
    );
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!typed) return;
        save.mutate(
          { token: list.token, sheet, name: typed, mapping },
          {
            onSuccess: () => {
              setOpen(false);
              notifications.show({ color: 'green', message: t('send.list.saved') });
            },
          },
        );
      }}
    >
      <Stack gap="xs" maw={480}>
        <TextInput
          label={t('send.list.saveName')}
          description={t('send.list.saveHint')}
          value={name}
          maxLength={80}
          ref={focusOnce}
          error={save.error ? t(errorKey(save.error)) : undefined}
          onChange={(event) => {
            setName(event.currentTarget.value);
          }}
        />
        {replaces && <Text size="sm">{t('send.list.saveReplaces', { name: typed })}</Text>}
        <Group gap="xs">
          <Button type="submit" size="sm" loading={save.isPending} disabled={!typed}>
            {t('send.list.saveButton')}
          </Button>
          <Button
            size="sm"
            variant="subtle"
            color="gray"
            onClick={() => {
              setOpen(false);
            }}
          >
            {t('send.list.saveCancel')}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
