import { Button, Group, Text, Textarea } from '@mantine/core';
import { IconCheck, IconCopy } from '@tabler/icons-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

/** Text to put somewhere else, with a button that copies it. */
export function CopyField({ label, value }: { label: string; value: string }) {
  const { t } = useTranslation();
  const field = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState(false);
  return (
    <Group align="flex-end" gap="xs" wrap="nowrap">
      <Textarea
        ref={field}
        label={label}
        value={value}
        readOnly
        autosize
        minRows={1}
        maxRows={10}
        flex={1}
        spellCheck={false}
        styles={{ input: { fontFamily: 'monospace', overflowWrap: 'anywhere' } }}
        onFocus={(event) => {
          event.currentTarget.select();
        }}
      />
      <Button
        variant="default"
        aria-label={`${t('aiApps.copy')}: ${label}`}
        leftSection={copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
        onClick={() => {
          field.current?.select();
          // The clipboard permission is refused like every other (security.ts); this needs none.
          // eslint-disable-next-line @typescript-eslint/no-deprecated
          setCopied(document.execCommand('copy'));
        }}
      >
        {copied ? t('aiApps.copied') : t('aiApps.copy')}
      </Button>
      <Text role="status" className="mantine-visually-hidden" style={{ position: 'absolute' }}>
        {copied ? t('aiApps.copied') : ''}
      </Text>
    </Group>
  );
}
