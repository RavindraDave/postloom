import {
  ActionIcon,
  Alert,
  Button,
  Group,
  List,
  Loader,
  Paper,
  SegmentedControl,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import type { SendReview } from '@postloom/contracts';
import {
  IconAlertTriangle,
  IconChevronLeft,
  IconChevronRight,
  IconCircleCheck,
  IconInfoCircle,
  IconSend,
} from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { errorKey } from '../../api/ipc';
import {
  useApproveSend,
  useReviewEmail,
  useReviewTest,
  useSendAction,
  useSendReview,
} from '../../api/queries';
import { EmailPreview, type PreviewDevice } from '../../components/EmailPreview';
import { LastChance, LastChanceAnnouncer, useLastChance } from '../../components/LastChance';
import classes from './SendPage.module.css';

/** A send an AI app prepared: a person checks it here, and only here can it be approved. */
export function ReviewPage() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const review = useSendReview(id);

  if (review.error) {
    return (
      <Alert color="red" icon={<IconAlertTriangle />} role="alert">
        {t(errorKey(review.error))}
      </Alert>
    );
  }
  if (!review.data) return <Loader size="sm" />;
  return <Review review={review.data} />;
}

function Review({ review }: { review: SendReview }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const approve = useApproveSend();
  const decline = useSendAction('stop');
  const count = review.toSendRows.length;
  // Always a last chance here, whatever the setting: the person didn't make this send.
  const lastChance = useLastChance(() => {
    approve.mutate(
      { id: review.id, fingerprint: review.fingerprint },
      { onSuccess: (send) => void navigate(`/send/${send.id}`) },
    );
  });
  const leftOut = Object.entries(review.leftOut)
    .filter(([, people]) => people > 0)
    .map(([reason, people]) =>
      t(`send.check.leftOut${reason.charAt(0).toUpperCase()}${reason.slice(1)}`, { count: people }),
    );
  const expires = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(review.expiresAt));
  const facts = [
    [t('review.template'), review.templateName],
    [t('review.from'), `${review.from.name} <${review.from.address}>`],
    ...(review.replyTo ? [[t('review.replyTo'), review.replyTo]] : []),
    [
      t('review.account'),
      review.accountName === review.accountAddress
        ? review.accountName
        : `${review.accountName} (${review.accountAddress})`,
    ],
    [t('review.list'), review.fileName],
  ];
  const error = approve.error ?? decline.error;

  return (
    <Stack gap="lg">
      <Stack gap={4}>
        <Title order={1}>{t('review.title')}</Title>
        <Text c="var(--pl-ink-soft)">{t('review.intro', { by: review.preparedBy })}</Text>
      </Stack>
      <div className={classes.checkLayout}>
        <Stack gap="md">
          {review.note && (
            <Paper withBorder radius="lg" p="lg">
              <Title order={2} size="h4" mb={4}>
                {t('review.note', { by: review.preparedBy })}
              </Title>
              <Text style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
                {review.note}
              </Text>
            </Paper>
          )}
          <Paper withBorder radius="lg" p="lg">
            <Stack gap="sm">
              <Title order={2} size="h4">
                {t('review.whatTitle')}
              </Title>
              <Text fw={700}>{t('review.summary', { count, sender: review.senderName })}</Text>
              {leftOut.length > 0 && (
                <Text c="var(--pl-ink-soft)">
                  {t('send.check.leftOut', { list: leftOut.join(', ') })}
                </Text>
              )}
              <dl className={classes.envelope}>
                {facts.map(([name, value]) => (
                  <div key={name} style={{ display: 'contents' }}>
                    <dt>{name}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
              <Text size="sm" c="var(--pl-muted)">
                {t('review.expires', { when: expires })}
              </Text>
              {count > review.remainingToday && (
                <Alert color="yellow" icon={<IconInfoCircle />} role="note">
                  {review.remainingToday > 0
                    ? t('send.confirm.overToday', { remaining: review.remainingToday, count })
                    : t('send.confirm.overTodayNone')}
                </Alert>
              )}
            </Stack>
          </Paper>
          {error && (
            <Alert color="red" icon={<IconAlertTriangle />} role="alert">
              {t(errorKey(error))}
            </Alert>
          )}
          <LastChanceAnnouncer left={lastChance.left} />
          {lastChance.left === null ? (
            <Group>
              <Button
                size="md"
                leftSection={<IconSend size={18} />}
                loading={approve.isPending}
                disabled={decline.isPending || count === 0}
                onClick={lastChance.start}
              >
                {t('review.approve', { count })}
              </Button>
              <Button
                size="md"
                variant="default"
                loading={decline.isPending}
                disabled={approve.isPending}
                onClick={() => {
                  decline.mutate(review.id, { onSuccess: () => void navigate('/') });
                }}
              >
                {t('review.decline')}
              </Button>
            </Group>
          ) : (
            <LastChance left={lastChance.left} onCancel={lastChance.cancel} />
          )}
        </Stack>
        {count > 0 && <ReviewedEmail review={review} />}
      </div>
    </Stack>
  );
}

/** Steps through the people, showing each email as it will go out and where its links lead. */
function ReviewedEmail({ review }: { review: SendReview }) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  const [device, setDevice] = useState<PreviewDevice>('desktop');
  const rows = review.toSendRows;
  const rowNo = rows[index] ?? rows[0] ?? 1;
  const row = { id: review.id, fingerprint: review.fingerprint, rowNo };
  const email = useReviewEmail(row);
  const test = useReviewTest();
  const error = email.error ?? test.error;

  return (
    <Paper withBorder radius="lg" p="lg">
      <Stack gap="sm">
        <Group justify="space-between">
          <Title order={2} size="h4">
            {t('send.check.previewTitle')}
          </Title>
          <SegmentedControl
            size="xs"
            aria-label={t('templates.previewTitle')}
            value={device}
            onChange={setDevice}
            data={[
              { value: 'desktop', label: t('templates.desktop') },
              { value: 'phone', label: t('templates.phone') },
            ]}
          />
        </Group>
        <Group gap="xs">
          <ActionIcon
            variant="default"
            size="lg"
            aria-label={t('send.check.previous')}
            disabled={index === 0}
            onClick={() => {
              setIndex(index - 1);
            }}
          >
            <IconChevronLeft size={18} />
          </ActionIcon>
          <Text fw={650} aria-live="polite">
            {t('send.check.person', { current: index + 1, total: rows.length })}
          </Text>
          <ActionIcon
            variant="default"
            size="lg"
            aria-label={t('send.check.nextPerson')}
            disabled={index >= rows.length - 1}
            onClick={() => {
              setIndex(index + 1);
            }}
          >
            <IconChevronRight size={18} />
          </ActionIcon>
          <Text size="sm" c="var(--pl-muted)">
            {t('send.check.row', { row: rowNo })}
          </Text>
        </Group>
        {error && (
          <Alert color="red" icon={<IconAlertTriangle />} role="alert">
            {t(errorKey(error))}
          </Alert>
        )}
        {email.data ? (
          <>
            <dl className={classes.envelope}>
              <dt>{t('send.check.to')}</dt>
              <dd>{email.data.to.join(', ')}</dd>
              {email.data.cc.length > 0 && (
                <>
                  <dt>{t('send.check.cc')}</dt>
                  <dd>{email.data.cc.join(', ')}</dd>
                </>
              )}
              {email.data.bcc.length > 0 && (
                <>
                  <dt>{t('send.check.bcc')}</dt>
                  <dd>{email.data.bcc.join(', ')}</dd>
                </>
              )}
              <dt>{t('send.template.subject')}</dt>
              <dd>{email.data.subject}</dd>
              {email.data.attachments.length > 0 && (
                <>
                  <dt>{t('send.check.attachmentsTitle')}</dt>
                  <dd>
                    {email.data.attachments.map((file) => (
                      <div key={`${file.folder}/${file.name}`}>
                        {file.name}
                        {!file.usable && (
                          <Text span c="red" size="sm">
                            {' '}
                            ({t('review.fileUnusable')})
                          </Text>
                        )}
                        <Text size="sm" c="var(--pl-ink-soft)">
                          {t('send.check.fileFrom', { folder: file.folder })}
                        </Text>
                      </div>
                    ))}
                  </dd>
                </>
              )}
            </dl>
            <section aria-label={t('review.links')}>
              <Title order={3} size="h5">
                {t('review.links')}
              </Title>
              {email.data.links.length === 0 ? (
                <Text size="sm">{t('review.noLinks')}</Text>
              ) : (
                <>
                  <Text size="sm" c="var(--pl-ink-soft)">
                    {t('review.linksHelp')}
                  </Text>
                  <List size="sm" spacing={2}>
                    {email.data.links.map((link) => (
                      // Text, not a link: looking must not open anything.
                      <List.Item key={link} style={{ overflowWrap: 'anywhere' }}>
                        {link}
                      </List.Item>
                    ))}
                  </List>
                </>
              )}
            </section>
            <EmailPreview
              html={email.data.html}
              device={device}
              title={t('templates.previewFrameTitle')}
            />
          </>
        ) : (
          !email.error && <Loader size="sm" />
        )}
        {test.data && (
          <Alert color="loom" icon={<IconCircleCheck />} role="status">
            {t('send.check.testSent', {
              address: test.data.sentTo,
              row: test.variables.rowNo,
            })}
          </Alert>
        )}
        <Button
          variant="default"
          w="fit-content"
          leftSection={<IconSend size={16} />}
          loading={test.isPending}
          disabled={!email.data}
          onClick={() => {
            test.mutate(row);
          }}
        >
          {t('review.test')}
        </Button>
      </Stack>
    </Paper>
  );
}
