import { Button, Group, Text, VisuallyHidden } from '@mantine/core';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

/** The seconds to change your mind after pressing Send. */
export const LAST_CHANCE_SECONDS = 10;

/** Counts down to `send`; `left` is null when not counting. */
export function useLastChance(send: () => void) {
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    if (left === null) return;
    const timer = setTimeout(() => {
      if (left > 1) {
        setLeft(left - 1);
        return;
      }
      setLeft(null);
      send();
    }, 1000);
    return () => {
      clearTimeout(timer);
    };
    // Only the countdown drives this; `send` is the same each time for one screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left]);
  return {
    left,
    start: () => {
      setLeft(LAST_CHANCE_SECONDS);
    },
    cancel: () => {
      setLeft(null);
    },
  };
}

/** Read out once when the wait starts, not every second. */
export function LastChanceAnnouncer({ left }: { left: number | null }) {
  const { t } = useTranslation();
  return (
    <VisuallyHidden role="status" aria-live="polite">
      {left === null ? '' : t('send.confirm.countdownAnnounce', { count: LAST_CHANCE_SECONDS })}
    </VisuallyHidden>
  );
}

/** "Sending in 9 seconds…" with the button to call it off. */
export function LastChance({ left, onCancel }: { left: number; onCancel: () => void }) {
  const { t } = useTranslation();
  return (
    <Group>
      <Text fw={600} aria-hidden>
        {t('send.confirm.countdown', { count: left })}
      </Text>
      <Button
        variant="default"
        // The Send button has gone: keep the keyboard on the way to call it off.
        ref={(button) => button?.focus()}
        onClick={onCancel}
      >
        {t('send.confirm.cancel')}
      </Button>
    </Group>
  );
}
