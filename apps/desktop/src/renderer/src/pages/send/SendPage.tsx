import { Alert, Button, Group, Stack, Text } from '@mantine/core';
import type { ColumnMappingInfo, FieldMapInfo } from '@postloom/contracts';
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconArrowRight,
  IconPlayerPause,
} from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { errorKey } from '../../api/ipc';
import { useFollowUp, useInspectList, useSenders, useSends, useTemplate } from '../../api/queries';
import { PageHeader } from '../../components/PageHeader';
import { WizardSteps } from '../../components/WizardSteps';
import { CheckStep } from './CheckStep';
import { ConfirmStep } from './ConfirmStep';
import { FollowUpLoading, FollowUpStep, type FollowUp } from './FollowUpStep';
import { RecipientsStep, type PickedList } from './RecipientsStep';
import type { OpenedList } from './SavedLists';
import { TemplateStep } from './TemplateStep';

const STEPS = ['recipients', 'template', 'check', 'send'] as const;
type Step = (typeof STEPS)[number];

/**
 * The send wizard (PLAN.md §5.3): who to send to → template and sender →
 * check everyone → send. The list itself stays in the main process; this
 * screen holds only the choices.
 */
export function SendPage() {
  const [searchParams] = useSearchParams();
  const sendId = searchParams.get('followUp');
  return sendId ? (
    <FollowUpWizard key={sendId} sendId={sendId} />
  ) : (
    <SendWizard key="new" startTemplate={searchParams.get('template')} />
  );
}

/** The wizard for writing again to the people who got an earlier send. */
function FollowUpWizard({ sendId }: { sendId: string }) {
  const { t } = useTranslation();
  const followUp = useFollowUp(sendId);
  if (followUp.data) return <SendWizard followUp={followUp.data} />;
  if (!followUp.error) return <FollowUpLoading />;
  return (
    <Alert color="red" icon={<IconAlertTriangle />} role="alert">
      {t(errorKey(followUp.error))}
    </Alert>
  );
}

function SendWizard({
  startTemplate = null,
  followUp = null,
}: {
  startTemplate?: string | null;
  followUp?: FollowUp | null;
}) {
  const { t } = useTranslation();
  const [step, setStep] = useState<Step>('recipients');
  const [list, setList] = useState<PickedList | null>(followUp?.list ?? null);
  const [sheet, setSheet] = useState(followUp?.sheet ?? '');
  const [opened, setOpened] = useState<OpenedList | null>(null);
  // Null until the person changes something: until then the main process's guess is used.
  const [mapping, setMapping] = useState<ColumnMappingInfo | null>(followUp?.mapping ?? null);
  const [fieldMap, setFieldMap] = useState<FieldMapInfo | null>(null);
  const [templateId, setTemplateId] = useState<string | null>(startTemplate);
  // A follow-up comes from whoever sent the first email, unless another is chosen.
  const [chosenSenderId, setChosenSenderId] = useState<string | null>(followUp?.senderId ?? null);
  // People taken out of a follow-up, apart from rows left out in the check: "Put them back" is for those.
  const [replied, setReplied] = useState<number[]>([]);
  const [skipRows, setSkipRows] = useState<number[]>([]);
  const [sendDuplicatesOnce, setSendDuplicatesOnce] = useState(false);
  const [tested, setTested] = useState(false);

  const ref = list ? { token: list.token, sheet } : null;
  const addresses = useInspectList(ref);
  const details = useInspectList(ref && templateId ? { ...ref, templateId } : null);
  const template = useTemplate(templateId);
  const senders = useSenders();

  const effectiveMapping = mapping ?? addresses.data?.mapping ?? null;
  const effectiveFieldMap = fieldMap ?? details.data?.fieldMap ?? null;
  const senderList = senders.data ?? [];
  const senderId =
    [chosenSenderId, template.data?.defaultSenderProfileId, senderList[0]?.id].find(
      (id) => id && senderList.some((sender) => sender.id === id),
    ) ?? null;

  const choices =
    list && effectiveMapping && effectiveFieldMap && templateId
      ? {
          token: list.token,
          sheet,
          templateId,
          mapping: effectiveMapping,
          fieldMap: effectiveFieldMap,
        }
      : null;

  const allSkipped = [...replied, ...skipRows];
  const everyoneOut = followUp?.people.every((person) =>
    person.rows.some((row) => replied.includes(row)),
  );

  const current = STEPS.indexOf(step);
  const canContinue =
    step === 'recipients'
      ? Boolean(effectiveMapping?.to) && !everyoneOut
      : step === 'template'
        ? Boolean(choices && senderId)
        : false;

  const resetList = (
    next: PickedList | null,
    nextSheet: string,
    from: OpenedList | null = null,
  ) => {
    setList(next);
    setSheet(nextSheet);
    setOpened(from);
    // A saved list's columns are for its own sheet only.
    setMapping(from?.sheet === nextSheet ? from.mapping : null);
    setFieldMap(null);
    setSkipRows([]);
    setTested(false);
  };

  return (
    <Stack gap="lg">
      <PageHeader
        helpTopic="lists"
        title={t(followUp ? 'send.followUp.pageTitle' : 'send.title')}
        description={t(followUp ? 'send.followUp.intro' : 'send.intro')}
      />
      <WizardSteps
        label={t('send.stepsLabel')}
        steps={STEPS.map((id) => t(`send.steps.${id}`))}
        current={current}
        orientation="horizontal"
      />

      {step === 'recipients' && <UnfinishedSend />}

      {step === 'recipients' && followUp && (
        <FollowUpStep
          followUp={followUp}
          leftOut={replied}
          onLeftOut={(rows) => {
            setReplied(rows);
            setTested(false);
          }}
        />
      )}

      {step === 'recipients' && !followUp && (
        <RecipientsStep
          list={list}
          sheet={sheet}
          inspected={addresses}
          mapping={effectiveMapping}
          opened={opened?.sheet === sheet ? opened : null}
          onOpened={(next) => {
            resetList(next.list, next.sheet, next);
          }}
          onPicked={(picked) => {
            resetList(picked, picked.sheets[0]?.name ?? '');
          }}
          onSheet={(name) => {
            if (list) resetList(list, name, opened);
          }}
          onMapping={(next) => {
            setMapping(next);
            setTested(false);
          }}
        />
      )}

      {step === 'template' && (
        <TemplateStep
          templateId={templateId}
          senderId={senderId}
          senders={senderList}
          template={template.data}
          headers={addresses.data?.headers ?? []}
          inspected={details}
          fieldMap={effectiveFieldMap}
          onTemplate={(id) => {
            setTemplateId(id);
            setFieldMap(null);
            setTested(false);
          }}
          onSender={(id) => {
            setChosenSenderId(id);
            setTested(false);
          }}
          onFieldMap={(next) => {
            setFieldMap(next);
            setTested(false);
          }}
        />
      )}

      {step === 'check' && choices && senderId && template.data && (
        <CheckStep
          choices={choices}
          senderId={senderId}
          template={template.data}
          senders={senderList}
          skipRows={skipRows}
          replied={replied}
          sendDuplicatesOnce={sendDuplicatesOnce}
          tested={tested}
          onSkipRows={setSkipRows}
          onSendDuplicatesOnce={setSendDuplicatesOnce}
          onTested={() => {
            setTested(true);
          }}
          onMatchColumns={() => {
            setStep('template');
          }}
          onContinue={() => {
            setStep('send');
          }}
        />
      )}

      {step === 'send' && choices && senderId && (
        <ConfirmStep
          check={{ ...choices, senderId, skipRows: allSkipped, sendDuplicatesOnce }}
          senderId={senderId}
          senders={senderList}
        />
      )}

      <Group justify="space-between">
        {current > 0 ? (
          <Button
            variant="default"
            leftSection={<IconArrowLeft size={16} />}
            onClick={() => {
              setStep(STEPS[current - 1] ?? 'recipients');
            }}
          >
            {t('send.back')}
          </Button>
        ) : (
          <span />
        )}
        {(step === 'recipients' || step === 'template') && (
          <Button
            size="md"
            rightSection={<IconArrowRight size={16} />}
            disabled={!canContinue}
            onClick={() => {
              setStep(STEPS[current + 1] ?? 'check');
            }}
          >
            {t('send.next')}
          </Button>
        )}
      </Group>
    </Stack>
  );
}

/** A send that's paused, stopped part-way or interrupted, to carry on with. */
function UnfinishedSend() {
  const { t } = useTranslation();
  const sends = useSends();
  const unfinished = sends.data?.find(
    (send) =>
      (send.status === 'sending' || send.status === 'paused') &&
      send.counts.pending + send.counts.sending + send.counts.uncertain > 0,
  );
  if (!unfinished) return null;
  return (
    <Alert
      color="yellow"
      icon={<IconPlayerPause />}
      title={t('progress.unfinishedTitle')}
      role="status"
    >
      <Group justify="space-between">
        <Text size="sm">
          {t('progress.unfinishedBody', {
            template: unfinished.templateName,
            file: unfinished.fileName,
            count: unfinished.counts.pending + unfinished.counts.sending,
          })}
        </Text>
        <Button size="xs" component={Link} to={`/send/${unfinished.id}`}>
          {t('progress.open')}
        </Button>
      </Group>
    </Alert>
  );
}
