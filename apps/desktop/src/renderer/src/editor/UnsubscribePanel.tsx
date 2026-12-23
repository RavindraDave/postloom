import { Anchor, Paper, Stack, Switch, Text, Textarea, Title } from '@mantine/core';
import { MAX_UNSUBSCRIBE_TEXT, type TemplateLook } from '@postloom/editor';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router';

/**
 * An optional last line telling people how to ask not to be emailed. It works
 * by reply: Postloom never reads a mailbox, so the person sending adds whoever
 * asks to their "Do not email" list.
 */
export function UnsubscribePanel({
  value,
  replyAddress,
  onChange,
}: {
  value: TemplateLook['unsubscribe'];
  /** Where replies to the chosen sender go; undefined until a sender is chosen. */
  replyAddress: string | undefined;
  onChange: (next: TemplateLook['unsubscribe']) => void;
}) {
  const { t } = useTranslation();
  const usual = t('unsubscribe.defaultText');
  // What's typed, kept apart from what's saved so the box can be emptied.
  const [typed, setTyped] = useState(value?.text ?? usual);
  const on = value !== undefined;

  return (
    <Paper withBorder p="md" radius="lg" component="section" aria-label={t('unsubscribe.title')}>
      <Title order={2} size="h5" mb="sm">
        {t('unsubscribe.title')}
      </Title>
      <Stack gap="sm">
        <Switch
          label={t('unsubscribe.switch')}
          description={t('unsubscribe.switchHint')}
          checked={on}
          onChange={(event) => {
            onChange(event.currentTarget.checked ? { text: typed.trim() || usual } : undefined);
          }}
        />
        {on && (
          <>
            <Textarea
              label={t('unsubscribe.textLabel')}
              description={t('unsubscribe.textHint')}
              autosize
              minRows={2}
              maxRows={5}
              maxLength={MAX_UNSUBSCRIBE_TEXT}
              value={typed}
              onChange={(event) => {
                // One line in the email: line breaks become spaces.
                const next = event.currentTarget.value.replace(/[\r\n]+/g, ' ');
                setTyped(next);
                onChange({ text: next.trim() || usual });
              }}
            />
            <Text size="sm">{t('unsubscribe.howReply')}</Text>
            <Text size="sm">
              <Trans
                i18nKey="unsubscribe.howList"
                components={{
                  list: <Anchor component={Link} to="/settings/do-not-email" underline="always" />,
                }}
              />
            </Text>
            <Text size="sm" c="var(--pl-muted)">
              {replyAddress
                ? t('unsubscribe.howButton', { address: replyAddress })
                : t('unsubscribe.howButtonNoSender')}
            </Text>
          </>
        )}
      </Stack>
    </Paper>
  );
}
