import { MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import {
  DEFAULT_PREFERENCES,
  type DoNotEmailEntry,
  type EmailAccountInfo,
  type HoldReasonsInfo,
  type IpcResult,
  type ScheduleChoice,
  type ScheduleTimePreview,
  type SendPerson,
  type AiAppsStatus,
  type ReviewEmail,
  type SendReview,
  type SendSummary,
  type SenderInfo,
  type PostloomApi,
  type TemplateDetail,
} from '@postloom/contracts';
import { STARTER_LETTER } from '@postloom/editor';
import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { vi } from 'vitest';
import { createQueryClient } from '../App';
import { cssVariablesResolver, theme } from '../theme/theme';

export const ok = <T,>(data: T): Promise<IpcResult<T>> => Promise.resolve({ ok: true, data });

export const sampleTemplate: TemplateDetail = {
  id: 't1',
  name: 'Payment reminder',
  category: null,
  subject: 'Your invoice is due',
  editorMode: 'write',
  fields: ['First Name'],
  updatedAt: '2026-09-24T09:00:00.000Z',
  document: STARTER_LETTER,
  defaultSenderProfileId: null,
};

export const sampleAccount: EmailAccountInfo = {
  id: 'a1',
  name: 'Office Gmail',
  provider: 'gmail',
  host: 'smtp.gmail.com',
  port: 587,
  security: 'starttls',
  username: 'asha@example.com',
  address: 'asha@example.com',
  auth: 'password',
  hasPassword: true,
  dailyLimit: null,
  delayMs: null,
  lastTestedAt: '2026-09-24T09:41:00.000Z',
  lastTestOk: true,
  senderCount: 1,
  limitAboveProviderConfirmed: false,
};

export const sampleSender: SenderInfo = {
  id: 's1',
  name: 'Asha (Accounts)',
  emailAccountId: 'a1',
  fromName: 'Asha Kapoor',
  fromAddress: 'asha@example.com',
  replyTo: null,
  defaultCc: [],
  defaultBcc: [],
  delayMs: null,
  signature: null,
  templateCount: 0,
  brand: null,
  effective: {
    delayMs: { value: 2000, source: 'app' },
    dailyLimit: { value: 450, source: 'app' },
  },
};

export const SAMPLE_LIST = {
  token: '11111111-1111-4111-8111-111111111111',
  fileName: 'customers.xlsx',
  sheets: [{ name: 'Sheet1', rowCount: 3 }],
};

const sampleRows = [
  { rowNo: 2, cells: ['asha@example.com', 'Asha', 'INV-1'] },
  { rowNo: 3, cells: ['ben@example.com', 'Ben', 'INV-2'] },
  { rowNo: 4, cells: ['cara@example.com', 'Cara', 'INV-3'] },
];

export const sampleSend: SendSummary = {
  id: 'send1',
  status: 'sending',
  pauseReason: null,
  running: true,
  templateName: 'Payment reminder',
  senderName: 'Asha (Accounts)',
  accountName: 'Office Gmail',
  fileName: 'customers.xlsx',
  counts: { pending: 2, sending: 1, sent: 7, failed: 0, skipped: 0, uncertain: 0 },
  current: { rowNo: 9, to: 'ben@example.com' },
  etaMs: 150_000,
  createdAt: '2026-09-25T09:00:00.000Z',
  startedAt: '2026-09-25T09:00:01.000Z',
  finishedAt: null,
  schedule: null,
  scheduledFor: null,
  scheduledZone: null,
  carryOn: false,
  preparedBy: null,
  closedBecause: null,
};

/** A send scheduled for 9:00 the next morning in Kolkata, not yet started. */
export const scheduledSend: SendSummary = {
  ...sampleSend,
  id: 'send2',
  status: 'ready',
  running: false,
  counts: { pending: 3, sending: 0, sent: 0, failed: 0, skipped: 0, uncertain: 0 },
  current: null,
  etaMs: 0,
  startedAt: null,
  schedule: 'scheduled',
  scheduledFor: '2026-09-26T03:30:00.000Z',
  scheduledZone: 'Asia/Kolkata',
};

/** A send an AI app prepared, waiting for approval. */
export const sampleReview: SendReview = {
  id: 'send5',
  preparedBy: 'Helper',
  note: 'October reminders',
  expiresAt: '2026-10-02T09:00:00.000Z',
  fingerprint: 'a'.repeat(64),
  templateName: 'Payment reminder',
  senderName: 'Asha (Accounts)',
  from: { name: 'Asha Kapoor', address: 'asha@example.com' },
  replyTo: null,
  accountName: 'Office Gmail',
  accountAddress: 'asha@example.com',
  fileName: 'customers.xlsx',
  toSendRows: [2, 3],
  leftOut: { skipped: 0, disabled: 0, doNotEmail: 1, duplicate: 0 },
  remainingToday: 450,
  delayMs: 2000,
};

/** AI apps: switched off, nothing connected. */
export const sampleAiApps: AiAppsStatus = {
  on: false,
  address: 'http://127.0.0.1:50000/mcp',
  blocked: false,
  apps: [],
  activity: [],
};

export const sampleReviewEmail: ReviewEmail = {
  rowNo: 2,
  to: ['ben@example.com'],
  cc: [],
  bcc: ['hidden@example.com'],
  subject: 'Invoice INV-2',
  html: '<p>Hello</p>',
  links: ['https://pay.example.com/'],
  attachments: [{ name: 'one.pdf', folder: '/home/asha/Invoices', usable: true }],
};

type DeepPartial<T> = { [K in keyof T]?: Partial<T[K]> };

/** Installs a fake `window.postloom`; every call resolves with sensible data. */
export function mockApi(overrides: DeepPartial<PostloomApi> = {}): PostloomApi {
  const api: PostloomApi = {
    app: {
      getInfo: vi.fn(() => ok({ name: 'Postloom', version: '0.1.0', platform: 'linux' as const })),
      getSecurity: vi.fn(() => ok({ secretProtection: 'keychain' as const })),
      exportDiagnostics: vi.fn(() =>
        ok({ saved: true, fileName: 'Postloom diagnostics 2026-09-25.json' }),
      ),
      updateStatus: vi.fn(() =>
        ok({
          state: 'upToDate' as const,
          latestVersion: null,
          checkedAt: '2026-09-25T09:00:00.000Z',
        }),
      ),
      openDownloadPage: vi.fn(() => ok({ ok: true as const })),
      signInStart: vi.fn(() => ok({ how: 'switch' as const, on: false, needsApproval: false })),
      setSignInStart: vi.fn((input: { on: boolean }) =>
        ok({ how: 'switch' as const, on: input.on, needsApproval: false }),
      ),
      openStartupSettings: vi.fn(() => ok({ ok: true as const })),
      ...overrides.app,
    },
    accounts: {
      list: vi.fn(() => ok([sampleAccount])),
      create: vi.fn((input: { name: string }) => ok({ ...sampleAccount, name: input.name })),
      update: vi.fn(() => ok(sampleAccount)),
      delete: vi.fn(() => ok({ ok: true as const })),
      testConnection: vi.fn(() => ok({ ok: true as const })),
      // Passwords only by default, like a build without sign-in app ids.
      signInProviders: vi.fn(() => ok([] as ('google' | 'microsoft')[])),
      signIn: vi.fn((input: { provider: 'google' | 'microsoft' }) =>
        ok({
          ...sampleAccount,
          auth: input.provider,
          provider: input.provider === 'google' ? ('gmail' as const) : ('outlook' as const),
        }),
      ),
      signInCancel: vi.fn(() => ok({ ok: true as const })),
      test: vi.fn(() => ok(sampleAccount)),
      sendTestEmail: vi.fn(() => ok({ sentTo: sampleAccount.address })),
      ...overrides.accounts,
    },
    senders: {
      list: vi.fn(() => ok([sampleSender])),
      create: vi.fn((input: { name: string }) => ok({ ...sampleSender, name: input.name })),
      update: vi.fn(() => ok(sampleSender)),
      delete: vi.fn(() => ok({ ok: true as const })),
      setBrand: vi.fn(() => ok(sampleSender)),
      checkDomain: vi.fn(() => ok({ kind: 'provider' as const, domain: 'gmail.com' })),
      ...overrides.senders,
    },
    assets: {
      pickImage: vi.fn(() =>
        ok({
          id: 'img1',
          mime: 'image/png',
          size: 2048,
          width: 800,
          height: 400,
          name: 'shop.png',
        }),
      ),
      totalSize: vi.fn(() => ok({ bytes: 0 })),
      ...overrides.assets,
    },
    recipients: {
      pick: vi.fn(() => ok(SAMPLE_LIST)),
      saved: vi.fn(() => ok([])),
      save: vi.fn(() => ok({ ok: true as const })),
      openSaved: vi.fn(() =>
        ok({
          list: SAMPLE_LIST,
          name: 'Customers',
          sheet: 'Sheet1',
          mapping: { to: 'Email', cc: null, bcc: null, enabled: null, attachments: null },
          columnsChanged: false,
        }),
      ),
      openFollowUp: vi.fn(() =>
        ok({
          list: SAMPLE_LIST,
          sheet: 'Sheet1',
          mapping: { to: 'Email', cc: null, bcc: null, enabled: null, attachments: null },
          templateName: 'Payment reminder',
          senderId: 's1',
          sentAt: '2026-09-25T09:00:00.000Z',
          people: [
            { to: 'asha@example.com', details: 'Asha · INV-1' },
            { to: 'ben@example.com', details: 'Ben · INV-2' },
          ],
        }),
      ),
      forgetSaved: vi.fn(() => ok({ ok: true as const })),
      inspect: vi.fn(() =>
        ok({
          headers: ['Email', 'First Name', 'Invoice No'],
          sample: sampleRows,
          rowCount: 3,
          mapping: { to: 'Email', cc: null, bcc: null, enabled: null, attachments: null },
          fields: [{ name: 'First Name', hasFallback: false }],
          fieldMap: { 'First Name': 'First Name' },
        }),
      ),
      check: vi.fn(() =>
        ok({
          problems: [],
          toSendRows: [2, 3, 4],
          leftOut: { skipped: 0, disabled: 0, doNotEmail: 0, duplicate: 0 },
          dailyLimit: 450,
          remainingToday: 450,
          attachments: { files: 0, bytes: 0, outsideFolders: [] },
        }),
      ),
      row: vi.fn((input: { rowNo: number }) => {
        const row = sampleRows.find((r) => r.rowNo === input.rowNo) ?? sampleRows[0];
        return ok({
          rowNo: input.rowNo,
          to: [row?.cells[0] ?? ''],
          cc: [],
          bcc: [],
          values: { 'First Name': row?.cells[1] ?? '', 'Invoice No': row?.cells[2] ?? '' },
          attachments: [],
        });
      }),
      approveFolders: vi.fn(() => ok({ ok: true as const })),
      trustedFolders: vi.fn(() => ok({ folders: [] })),
      forgetFolder: vi.fn(() => ok({ ok: true as const })),
      ...overrides.recipients,
    },
    sends: {
      start: vi.fn(() => ok(sampleSend)),
      review: vi.fn(() => ok(sampleReview)),
      reviewEmail: vi.fn(({ rowNo }: { rowNo: number }) => ok({ ...sampleReviewEmail, rowNo })),
      reviewTest: vi.fn(() => ok({ sentTo: 'asha@example.com' })),
      approve: vi.fn(() => ok(sampleSend)),
      get: vi.fn(() => ok(sampleSend)),
      list: vi.fn(() => ok([])),
      pause: vi.fn(() => ok(sampleSend)),
      resume: vi.fn(() => ok(sampleSend)),
      stop: vi.fn(() => ok(sampleSend)),
      retryFailed: vi.fn(() => ok(sampleSend)),
      resolveUncertain: vi.fn(() => ok(sampleSend)),
      problems: vi.fn(() => ok([])),
      exportReport: vi.fn(() => ok({ saved: true, fileName: 'Payment reminder 2026-09-25.csv' })),
      findPeople: vi.fn(() => ok([] as SendPerson[])),
      schedule: vi.fn(() => ok(scheduledSend)),
      scheduleOptions: vi.fn(() =>
        ok({
          zone: 'Asia/Kolkata',
          suggested: { year: 2026, month: 9, day: 26, hour: 9, minute: 0 },
          firstDay: '2026-09-25',
          lastDay: '2026-10-25',
        }),
      ),
      previewTime: vi.fn((choice: ScheduleChoice) =>
        ok<ScheduleTimePreview>({
          problem: null,
          scheduledFor: '2026-09-26T03:30:00.000Z',
          local: choice.local,
          zone: choice.zone ?? 'Asia/Kolkata',
          adjusted: 'none',
        }),
      ),
      changeTime: vi.fn(() => ok(scheduledSend)),
      cancelSchedule: vi.fn(() =>
        ok<SendSummary>({ ...scheduledSend, status: 'stopped', schedule: null }),
      ),
      setCarryOn: vi.fn(() => ok(scheduledSend)),
      heldBecause: vi.fn(() => ok<HoldReasonsInfo>({ senderChanged: false, attachments: [] })),
      ...overrides.sends,
    },
    doNotEmail: {
      list: vi.fn(() => ok({ entries: [] as DoNotEmailEntry[], matching: 0, total: 0 })),
      add: vi.fn(() =>
        ok({ added: 1, alreadyThere: 0, notValid: 0, notValidShown: [] as string[] }),
      ),
      remove: vi.fn(() => ok({ ok: true as const })),
      ...overrides.doNotEmail,
    },
    aiApps: {
      status: vi.fn(() => ok(sampleAiApps)),
      setOn: vi.fn(({ on }: { on: boolean }) => ok({ ...sampleAiApps, on })),
      connect: vi.fn(() => ok({ id: 'app1', key: 'postloom_sample', status: sampleAiApps })),
      newKey: vi.fn(() => ok({ id: 'app1', key: 'postloom_sample', status: sampleAiApps })),
      setSeesPeople: vi.fn(() => ok(sampleAiApps)),
      addFile: vi.fn(() => ok(sampleAiApps)),
      removeFile: vi.fn(() => ok(sampleAiApps)),
      remove: vi.fn(() => ok(sampleAiApps)),
      ...overrides.aiApps,
    },
    data: {
      backups: vi.fn(() =>
        ok([
          {
            fileName: 'postloom-daily-2026-09-25.sqlite',
            kind: 'daily',
            createdAt: '2026-09-25T08:00:00.000Z',
            sizeBytes: 1_258_291,
          },
        ]),
      ),
      backupNow: vi.fn(() =>
        ok({
          fileName: 'postloom-manual-2026-09-25.sqlite',
          kind: 'manual',
          createdAt: '2026-09-25T11:00:00.000Z',
          sizeBytes: 1_258_291,
        }),
      ),
      restore: vi.fn(() => ok({ ok: true as const })),
      openFolder: vi.fn(() => ok({ ok: true as const })),
      clearHistory: vi.fn(() => ok({ deleted: 3, copiesLeft: 0 })),
      ...overrides.data,
    },
    settings: {
      get: vi.fn(() => ok(DEFAULT_PREFERENCES)),
      update: vi.fn((changes) => ok({ ...DEFAULT_PREFERENCES, ...changes })),
      ...overrides.settings,
    },
    templates: {
      renderPreview: vi.fn(() => ok({ html: '<p>Hello</p>', text: 'Hello', warnings: [] })),
      list: vi.fn(() => ok([sampleTemplate])),
      get: vi.fn(() => ok(sampleTemplate)),
      create: vi.fn((input: { name: string }) =>
        ok({ ...sampleTemplate, id: 't2', name: input.name }),
      ),
      save: vi.fn(() => ok(sampleTemplate)),
      delete: vi.fn(() => ok({ ok: true as const })),
      restore: vi.fn(() => ok({ ok: true as const })),
      versions: vi.fn(() => ok([])),
      restoreVersion: vi.fn(() => ok(sampleTemplate)),
      sendTest: vi.fn(() => ok({ sentTo: 'asha@example.com' })),
      pickHtml: vi.fn(() => ok(null)),
      ...overrides.templates,
    },
  };
  window.postloom = api;
  return api;
}

export function renderWithProviders(ui: ReactElement, { route = '/' } = {}) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MantineProvider theme={theme} cssVariablesResolver={cssVariablesResolver} env="test">
        <Notifications />
        <MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>
      </MantineProvider>
    </QueryClientProvider>,
  );
}
