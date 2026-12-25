import type {
  CreateAccountInput,
  CreateSenderInput,
  CreateTemplateInput,
  TestConnectionInput,
  UpdateAccountInput,
  UpdateSenderInput,
  BrandInput,
  ColumnMappingInfo,
  FieldMapInfo,
  Preferences,
  SaveTemplateInput,
  ScheduleChoice,
  SendSummary,
  SendTemplateTestInput,
  SignInProvider,
  TemplateDetail,
} from '@postloom/contracts';
import {
  DEFAULT_BRAND,
  writeDocumentToMjml,
  type BrandLook,
  type WriteDocument,
} from '@postloom/editor';
import { APP_ASSET_URL_PREFIX } from '@postloom/editor/tiptap';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { unwrap } from './ipc';

export const queryKeys = {
  preferences: ['preferences'] as const,
  appInfo: ['appInfo'] as const,
  updateStatus: ['updateStatus'] as const,
  templates: ['templates'] as const,
  template: (id: string) => ['templates', id] as const,
  versions: (id: string) => ['templates', id, 'versions'] as const,
  preview: (
    document: WriteDocument | undefined,
    look: BrandLook,
    values: Record<string, string> | null,
  ) => ['preview', document, look, values] as const,
  security: ['security'] as const,
  signInProviders: ['signInProviders'] as const,
  accounts: ['accounts'] as const,
  senders: ['senders'] as const,
  signInStart: ['signInStart'] as const,
};

export function usePreferences() {
  return useQuery({
    queryKey: queryKeys.preferences,
    queryFn: () => unwrap(window.postloom.settings.get()),
    staleTime: Infinity,
  });
}

/** Postloom's name and version. */
export function useAppInfo() {
  return useQuery({
    queryKey: queryKeys.appInfo,
    queryFn: () => unwrap(window.postloom.app.getInfo()),
    staleTime: Infinity,
  });
}

/** Whether a newer version is on the download page (as of the last daily look). */
export function useUpdateStatus() {
  return useQuery({
    queryKey: queryKeys.updateStatus,
    queryFn: () => unwrap(window.postloom.app.updateStatus({ check: false })),
    // The main process looks once a day; this only picks up its answer.
    refetchInterval: 60 * 60 * 1000,
  });
}

/** "Check now": looks for a newer version straight away. */
export function useCheckForUpdate() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => unwrap(window.postloom.app.updateStatus({ check: true })),
    onSuccess: (status) => client.setQueryData(queryKeys.updateStatus, status),
  });
}

/** Opens the newer version's download page in the browser. */
export function useOpenDownloadPage() {
  return useMutation({ mutationFn: () => unwrap(window.postloom.app.openDownloadPage()) });
}

/** Whether Postloom opens at sign-in, as the computer has it now (it can be changed outside Postloom). */
export function useSignInStart() {
  return useQuery({
    queryKey: queryKeys.signInStart,
    queryFn: () => unwrap(window.postloom.app.signInStart()),
    // Asked again whenever the person comes back from the system's own settings.
    refetchOnWindowFocus: true,
    staleTime: 0,
  });
}

export function useSetSignInStart() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (on: boolean) => unwrap(window.postloom.app.setSignInStart({ on })),
    // The answer is what the computer says afterwards, which may differ from what was asked.
    onSuccess: (state) => client.setQueryData(queryKeys.signInStart, state),
  });
}

export function useOpenStartupSettings() {
  return useMutation({ mutationFn: () => unwrap(window.postloom.app.openStartupSettings()) });
}

export function useUpdatePreferences() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (changes: Partial<Preferences>) => unwrap(window.postloom.settings.update(changes)),
    onSuccess: (preferences, changes) => {
      client.setQueryData(queryKeys.preferences, preferences);
      // Senders show the pace and limit they get from Settings.
      if (changes.delayMs !== undefined || changes.dailyLimit !== undefined) {
        void client.invalidateQueries({ queryKey: queryKeys.senders });
      }
      if (changes.checkForUpdates !== undefined) {
        void client.invalidateQueries({ queryKey: queryKeys.updateStatus });
      }
    },
  });
}

export function useTemplates() {
  return useQuery({
    queryKey: queryKeys.templates,
    queryFn: () => unwrap(window.postloom.templates.list()),
  });
}

export function useTemplate(id: string | null) {
  return useQuery({
    queryKey: queryKeys.template(id ?? ''),
    queryFn: () => unwrap(window.postloom.templates.get({ id: id ?? '' })),
    enabled: id !== null,
  });
}

export function useCreateTemplate() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateTemplateInput) => unwrap(window.postloom.templates.create(input)),
    onSuccess: (template: TemplateDetail) => {
      client.setQueryData(queryKeys.template(template.id), template);
      void client.invalidateQueries({ queryKey: queryKeys.templates, exact: true });
    },
  });
}

export function useSaveTemplate() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: SaveTemplateInput) => unwrap(window.postloom.templates.save(input)),
    onSuccess: (template: TemplateDetail, input) => {
      client.setQueryData(queryKeys.template(template.id), template);
      void client.invalidateQueries({ queryKey: queryKeys.templates, exact: true });
      if (input.snapshot)
        void client.invalidateQueries({ queryKey: queryKeys.versions(template.id) });
    },
  });
}

export function useDeleteTemplate() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => unwrap(window.postloom.templates.delete({ id })),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.templates, exact: true }),
  });
}

export function useRestoreTemplate() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => unwrap(window.postloom.templates.restore({ id })),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.templates, exact: true }),
  });
}

export function useTemplateVersions(id: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.versions(id),
    queryFn: () => unwrap(window.postloom.templates.versions({ id })),
    enabled,
  });
}

export function useRestoreVersion() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; versionNo: number }) =>
      unwrap(window.postloom.templates.restoreVersion(input)),
    onSuccess: (template: TemplateDetail) => {
      client.setQueryData(queryKeys.template(template.id), template);
      void client.invalidateQueries({ queryKey: queryKeys.versions(template.id) });
      void client.invalidateQueries({ queryKey: queryKeys.templates, exact: true });
    },
  });
}

export function useSendTemplateTest() {
  return useMutation({
    mutationFn: (input: SendTemplateTestInput) => unwrap(window.postloom.templates.sendTest(input)),
  });
}

/** Where the preview loads stored pictures from (the app serves them). */
const appImageSource = (assetId: string) => `${APP_ASSET_URL_PREFIX}${assetId}`;

/**
 * Compiles a Write-mode document to email HTML (in the main process) for the
 * preview, in the sender's brand look when there is one.
 */
export function useEmailPreview(
  document: WriteDocument | undefined,
  look: BrandLook = DEFAULT_BRAND,
  /** Example values; without them details show as "[First Name]". */
  values: Record<string, string> | null = null,
) {
  return useQuery({
    queryKey: queryKeys.preview(document, look, values),
    queryFn: () => {
      if (!document) throw new Error('No document to preview');
      // Previews never contain personalisation code.
      const mjml = writeDocumentToMjml(
        document,
        look,
        values ? { values } : 'placeholder',
        appImageSource,
      );
      return unwrap(window.postloom.templates.renderPreview({ mjml }));
    },
    enabled: document !== undefined,
    staleTime: Infinity,
  });
}

// ------------------------------------------------------ Accounts and senders

/** How well this computer protects saved passwords (keychain / weak / unavailable). */
export function useSecurity() {
  return useQuery({
    queryKey: queryKeys.security,
    queryFn: () => unwrap(window.postloom.app.getSecurity()),
    staleTime: Infinity,
  });
}

export function useAccounts() {
  return useQuery({
    queryKey: queryKeys.accounts,
    queryFn: () => unwrap(window.postloom.accounts.list()),
  });
}

export function useSenders() {
  return useQuery({
    queryKey: queryKeys.senders,
    queryFn: () => unwrap(window.postloom.senders.list()),
  });
}

/** Accounts and senders depend on each other (counts, inherited values), so refresh both. */
function useRefreshPeople() {
  const client = useQueryClient();
  return () =>
    Promise.all([
      client.invalidateQueries({ queryKey: queryKeys.accounts }),
      client.invalidateQueries({ queryKey: queryKeys.senders }),
      // Previews show who a sender always copies in.
      client.invalidateQueries({ queryKey: ['lists', 'row'] }),
    ]);
}

export function useTestConnection() {
  return useMutation({
    mutationFn: (input: TestConnectionInput) =>
      unwrap(window.postloom.accounts.testConnection(input)),
  });
}

export function useCreateAccount() {
  const refresh = useRefreshPeople();
  return useMutation({
    mutationFn: (input: CreateAccountInput) => unwrap(window.postloom.accounts.create(input)),
    onSuccess: refresh,
  });
}

export function useUpdateAccount() {
  const refresh = useRefreshPeople();
  return useMutation({
    mutationFn: (input: UpdateAccountInput) => unwrap(window.postloom.accounts.update(input)),
    onSuccess: refresh,
  });
}

export function useDeleteAccount() {
  const refresh = useRefreshPeople();
  return useMutation({
    mutationFn: (id: string) => unwrap(window.postloom.accounts.delete({ id })),
    onSuccess: refresh,
  });
}

/** Which sign-ins (Google, Microsoft) this build offers. */
export function useSignInProviders() {
  return useQuery({
    queryKey: queryKeys.signInProviders,
    queryFn: () => unwrap(window.postloom.accounts.signInProviders()),
    staleTime: Infinity,
  });
}

/** Signs in with Google or Microsoft in the browser (and saves, or signs an account in again). */
export function useSignIn() {
  const refresh = useRefreshPeople();
  return useMutation({
    mutationFn: (input: { provider: SignInProvider; accountId?: string }) =>
      unwrap(window.postloom.accounts.signIn(input)),
    onSettled: refresh,
  });
}

export function cancelSignIn() {
  void window.postloom.accounts.signInCancel();
}

export function useTestAccount() {
  const refresh = useRefreshPeople();
  return useMutation({
    mutationFn: (id: string) => unwrap(window.postloom.accounts.test({ id })),
    // A failed test is recorded too, so refresh either way.
    onSettled: refresh,
  });
}

export function useSendTestEmail() {
  const refresh = useRefreshPeople();
  return useMutation({
    mutationFn: (input: { id: string; to?: string }) =>
      unwrap(window.postloom.accounts.sendTestEmail(input)),
    onSuccess: refresh,
  });
}

export function useCreateSender() {
  const refresh = useRefreshPeople();
  return useMutation({
    mutationFn: (input: CreateSenderInput) => unwrap(window.postloom.senders.create(input)),
    onSuccess: refresh,
  });
}

export function useUpdateSender() {
  const refresh = useRefreshPeople();
  return useMutation({
    mutationFn: (input: UpdateSenderInput) => unwrap(window.postloom.senders.update(input)),
    onSuccess: refresh,
  });
}

export function useDeleteSender() {
  const refresh = useRefreshPeople();
  return useMutation({
    mutationFn: (id: string) => unwrap(window.postloom.senders.delete({ id })),
    onSuccess: refresh,
  });
}

// --------------------------------------------------------- Pictures and brand

/** Opens the computer's file picker; resolves to null when cancelled. */
export function usePickImage() {
  return useMutation({ mutationFn: () => unwrap(window.postloom.assets.pickImage()) });
}

export function useImagesSize(ids: string[]) {
  return useQuery({
    queryKey: ['assets', 'size', ids] as const,
    queryFn: () => unwrap(window.postloom.assets.totalSize({ ids })),
    enabled: ids.length > 0,
    staleTime: Infinity,
  });
}

export function useSetBrand() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; brand: BrandInput | null }) =>
      unwrap(window.postloom.senders.setBrand(input)),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.senders }),
  });
}

/** Checks a sender's domain; only ever when someone asks. */
export function useCheckDomain() {
  return useMutation({
    mutationFn: (input: { id: string }) => unwrap(window.postloom.senders.checkDomain(input)),
  });
}

/** Opens the computer's file picker for an HTML email; resolves to null when cancelled. */
export function usePickHtml() {
  return useMutation({ mutationFn: () => unwrap(window.postloom.templates.pickHtml()) });
}

// ------------------------------------------------------------- Sending lists

export interface ListRef {
  token: string;
  sheet: string;
  templateId?: string;
}

export interface ListChoices extends ListRef {
  mapping: ColumnMappingInfo;
  fieldMap: FieldMapInfo;
  /** Addresses that get none of these emails (people who replied). */
  leaveOut?: string[];
}

/** Opens the computer's file picker for a spreadsheet; resolves to null when cancelled. */
export function usePickList() {
  return useMutation({ mutationFn: () => unwrap(window.postloom.recipients.pick()) });
}

const SAVED_LISTS = ['savedLists'] as const;

export function useSavedLists() {
  return useQuery({
    queryKey: SAVED_LISTS,
    queryFn: () => unwrap(window.postloom.recipients.saved()),
  });
}

export function useSaveList() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      token: string;
      sheet: string;
      name: string;
      mapping: ColumnMappingInfo;
    }) => unwrap(window.postloom.recipients.save(input)),
    onSuccess: () => client.invalidateQueries({ queryKey: SAVED_LISTS }),
  });
}

export function useOpenSavedList() {
  return useMutation({
    mutationFn: (input: { id: string }) => unwrap(window.postloom.recipients.openSaved(input)),
  });
}

/** Everyone who got a send's email, read once: the choices made about them belong to this list. */
export function useFollowUp(sendId: string) {
  return useQuery({
    queryKey: ['followUp', sendId],
    queryFn: () => unwrap(window.postloom.recipients.openFollowUp({ id: sendId })),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
}

export function useForgetSavedList() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string }) => unwrap(window.postloom.recipients.forgetSaved(input)),
    onSuccess: () => client.invalidateQueries({ queryKey: SAVED_LISTS }),
  });
}

/** A sheet's columns, first rows and the best guess at matching them. */
export function useInspectList(ref: ListRef | null) {
  return useQuery({
    queryKey: ['lists', 'inspect', ref] as const,
    queryFn: () => unwrap(window.postloom.recipients.inspect(ref as ListRef)),
    enabled: ref !== null,
    staleTime: Infinity,
  });
}

export type CheckListInput = ListChoices & {
  templateId: string;
  senderId: string;
  skipRows: number[];
  sendDuplicatesOnce: boolean;
};

/** "Send now", with the person's choice about carrying on after the daily limit. */
export type StartSendInput = CheckListInput & { carryOn?: boolean };
/** "Send later". */
export type ScheduleSendInput = CheckListInput & { when: ScheduleChoice; carryOn: boolean };

/** Checks everyone on the list with the current choices. */
export function useCheckList(input: CheckListInput | null) {
  return useQuery({
    queryKey: ['lists', 'check', input] as const,
    queryFn: () => unwrap(window.postloom.recipients.check(input as CheckListInput)),
    enabled: input !== null,
    placeholderData: keepPreviousData,
  });
}

/** One person's addresses and details, for the preview. */
export function useListRow(
  input: (ListChoices & { rowNo: number; senderId?: string | undefined }) | null,
) {
  return useQuery({
    queryKey: ['lists', 'row', input] as const,
    queryFn: () =>
      unwrap(
        window.postloom.recipients.row(
          input as ListChoices & { rowNo: number; senderId?: string | undefined },
        ),
      ),
    enabled: input !== null,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
}

// -------------------------------------------------------------------- Sends

const sendKey = (id: string) => ['sends', id] as const;

/** Starts sending; the check runs again in the main process first. */
export function useStartSend() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: StartSendInput) => unwrap(window.postloom.sends.start(input)),
    onSuccess: (send: SendSummary) => {
      client.setQueryData(sendKey(send.id), send);
      void client.invalidateQueries({ queryKey: ['sends'], exact: true });
    },
  });
}

/** How often a send that will start by itself is looked at again, to show it once it has. */
const SCHEDULED_REFRESH_MS = 3000;

/** A send, refreshed a few times a second while it's going out. */
export function useSend(id: string) {
  return useQuery({
    queryKey: sendKey(id),
    queryFn: () => unwrap(window.postloom.sends.get({ id })),
    refetchInterval: (query) => {
      const send = query.state.data;
      if (send?.running || send?.status === 'sending') return 500;
      return send?.schedule === 'scheduled' || send?.schedule === 'carryingOn'
        ? SCHEDULED_REFRESH_MS
        : false;
    },
  });
}

/** How often the list of sends is looked at again while one of them is going out. */
const SENDS_REFRESH_MS = 1000;

/** Recent sends, newest first. Kept up to date while one is going out or will start by itself. */
export function useSends() {
  return useQuery({
    queryKey: ['sends'] as const,
    queryFn: () => unwrap(window.postloom.sends.list()),
    refetchInterval: (query) => {
      const sends = query.state.data ?? [];
      if (sends.some((send) => send.running || send.status === 'sending')) return SENDS_REFRESH_MS;
      return sends.some((send) => send.schedule === 'scheduled' || send.schedule === 'carryingOn')
        ? SCHEDULED_REFRESH_MS
        : false;
    },
  });
}

// ---------------------------------------------------------- Scheduled sends

/** The computer's time zone and a first time to offer in the picker. */
export function useScheduleOptions() {
  return useQuery({
    queryKey: ['schedule', 'options'] as const,
    queryFn: () => unwrap(window.postloom.sends.scheduleOptions()),
    staleTime: 60_000,
  });
}

/** What a picked time comes to (and whether it can be used), before anything is saved. */
export function useSchedulePreview(choice: ScheduleChoice | null) {
  return useQuery({
    queryKey: ['schedule', 'preview', choice] as const,
    queryFn: () => unwrap(window.postloom.sends.previewTime(choice as ScheduleChoice)),
    enabled: choice !== null,
    // "Still to come" depends on the clock: never trust an old answer for long.
    staleTime: 10_000,
  });
}

/** Whenever a send's schedule changes: the send itself and every list of sends show it. */
function useScheduleChange<Input>(call: (input: Input) => Promise<SendSummary>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: call,
    onSuccess: (send: SendSummary) => {
      client.setQueryData(sendKey(send.id), send);
      void client.invalidateQueries({ queryKey: ['sends'], exact: true });
      void client.invalidateQueries({ queryKey: ['sends', send.id, 'held'] });
    },
  });
}

/** "Send later": makes a send that starts by itself at the time picked. */
export function useScheduleSend() {
  return useScheduleChange((input: ScheduleSendInput) =>
    unwrap(window.postloom.sends.schedule(input)),
  );
}

export function useChangeTime() {
  return useScheduleChange((input: { id: string; when: ScheduleChoice }) =>
    unwrap(window.postloom.sends.changeTime(input)),
  );
}

export function useCancelSchedule() {
  return useScheduleChange((id: string) => unwrap(window.postloom.sends.cancelSchedule({ id })));
}

export function useSetCarryOn() {
  return useScheduleChange((input: { id: string; carryOn: boolean }) =>
    unwrap(window.postloom.sends.setCarryOn(input)),
  );
}

/** Why a send on hold was held, worked out afresh each time it is asked. */
export function useHeldBecause(id: string, enabled: boolean) {
  return useQuery({
    queryKey: ['sends', id, 'held'] as const,
    queryFn: () => unwrap(window.postloom.sends.heldBecause({ id })),
    enabled,
    staleTime: 0,
  });
}

export function useSendProblems(id: string, enabled: boolean) {
  return useQuery({
    queryKey: ['sends', id, 'problems'] as const,
    queryFn: () => unwrap(window.postloom.sends.problems({ id })),
    enabled,
  });
}

type SendAction = 'pause' | 'resume' | 'stop' | 'retryFailed';

/** Pause, Resume, Stop and Retry failed. */
export function useSendAction(action: SendAction) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => unwrap(window.postloom.sends[action]({ id })),
    onSuccess: (send: SendSummary) => {
      client.setQueryData(sendKey(send.id), send);
      void client.invalidateQueries({ queryKey: ['sends'], exact: true });
      void client.invalidateQueries({ queryKey: ['sends', send.id, 'problems'] });
    },
  });
}

/** A send an AI app prepared, as it would go out now. Worked out afresh each time it is opened. */
export function useSendReview(id: string) {
  return useQuery({
    queryKey: ['sends', id, 'review'] as const,
    queryFn: () => unwrap(window.postloom.sends.review({ id })),
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  });
}

export function useReviewEmail(row: { id: string; fingerprint: string; rowNo: number }) {
  return useQuery({
    queryKey: ['sends', row.id, 'reviewEmail', row.fingerprint, row.rowNo] as const,
    queryFn: () => unwrap(window.postloom.sends.reviewEmail(row)),
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  });
}

export function useReviewTest() {
  return useMutation({
    mutationFn: (row: { id: string; fingerprint: string; rowNo: number }) =>
      unwrap(window.postloom.sends.reviewTest(row)),
  });
}

/** Approves exactly what was shown. If it changed meanwhile, the review is worked out again. */
export function useApproveSend() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (shown: { id: string; fingerprint: string }) =>
      unwrap(window.postloom.sends.approve(shown)),
    onSuccess: (send: SendSummary) => {
      client.setQueryData(sendKey(send.id), send);
      void client.invalidateQueries({ queryKey: ['sends'], exact: true });
    },
    onError: (_error, { id }) =>
      client.invalidateQueries({ queryKey: ['sends', id, 'review'], exact: true }),
  });
}

export function useResolveUncertain() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; action: 'resend' | 'skip' }) =>
      unwrap(window.postloom.sends.resolveUncertain(input)),
    onSuccess: (send: SendSummary) => {
      client.setQueryData(sendKey(send.id), send);
      void client.invalidateQueries({ queryKey: ['sends', send.id, 'problems'] });
    },
  });
}

/** Trusts the folders the latest check flagged for attachments, then checks again. */
export function useTrustFolders() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (shown: { token: string; folders: string[] }) =>
      unwrap(window.postloom.recipients.approveFolders(shown)),
    onSuccess: () => client.invalidateQueries({ queryKey: ['lists', 'check'] }),
  });
}

/** The folders trusted for attachments (Settings). */
export function useTrustedFolders() {
  return useQuery({
    queryKey: ['lists', 'trustedFolders'] as const,
    queryFn: () => unwrap(window.postloom.recipients.trustedFolders()),
  });
}

export function useForgetFolder() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (folder: string) => unwrap(window.postloom.recipients.forgetFolder({ folder })),
    onSuccess: () => client.invalidateQueries({ queryKey: ['lists'] }),
  });
}

/** Saves a send's report where the person chooses. */
export function useExportReport() {
  return useMutation({
    mutationFn: (id: string) => unwrap(window.postloom.sends.exportReport({ id })),
  });
}

// ----------------------------------------------------------------- Your data

export function useBackups() {
  return useQuery({
    queryKey: ['backups'] as const,
    queryFn: () => unwrap(window.postloom.data.backups()),
  });
}

export function useBackupNow() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => unwrap(window.postloom.data.backupNow()),
    onSuccess: () => client.invalidateQueries({ queryKey: ['backups'] }),
  });
}

/** Restores a backup; Postloom restarts straight after. */
export function useRestoreBackup() {
  return useMutation({
    mutationFn: (fileName: string) => unwrap(window.postloom.data.restore({ fileName })),
  });
}

export function useOpenDataFolder() {
  return useMutation({ mutationFn: () => unwrap(window.postloom.data.openFolder()) });
}

export function useClearHistory() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => unwrap(window.postloom.data.clearHistory()),
    onSuccess: () => client.invalidateQueries({ queryKey: ['sends'] }),
  });
}

// -------------------------------------------------------- "Do not email" list

/** Entries of the "Do not email" list shown on one page. */
export const DO_NOT_EMAIL_PAGE_SIZE = 50;

/** One page of the "Do not email" list (newest first), matching the search. */
export function useDoNotEmailList(search: string, page: number) {
  return useQuery({
    queryKey: ['doNotEmail', 'list', search, page] as const,
    queryFn: () =>
      unwrap(
        window.postloom.doNotEmail.list({
          search,
          offset: (page - 1) * DO_NOT_EMAIL_PAGE_SIZE,
          limit: DO_NOT_EMAIL_PAGE_SIZE,
        }),
      ),
    // Keep the rows on screen while the next page or search loads.
    placeholderData: keepPreviousData,
  });
}

/** How many addresses are on the "Do not email" list. */
export function useDoNotEmailCount() {
  return useQuery({
    queryKey: ['doNotEmail', 'count'] as const,
    queryFn: async () =>
      (await unwrap(window.postloom.doNotEmail.list({ search: '', offset: 0, limit: 1 }))).total,
  });
}

/** After the list changes: the list itself, and every send's "on the list" marks. */
function useDoNotEmailChanged() {
  const client = useQueryClient();
  return () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ['doNotEmail'] }),
      client.invalidateQueries({
        predicate: ({ queryKey }) =>
          queryKey[0] === 'sends' && (queryKey[2] === 'problems' || queryKey[2] === 'people'),
      }),
    ]);
}

/** Adds the addresses in the text (one or many) to the "Do not email" list. */
export function useAddDoNotEmail() {
  const changed = useDoNotEmailChanged();
  return useMutation({
    mutationFn: (input: { text: string; reason?: string }) =>
      unwrap(window.postloom.doNotEmail.add(input)),
    onSuccess: changed,
  });
}

const AI_APPS_KEY = ['aiApps'] as const;

/** Settings → AI apps: the switch, the connected apps and what they did. */
export function useAiApps() {
  return useQuery({
    queryKey: AI_APPS_KEY,
    queryFn: () => unwrap(window.postloom.aiApps.status()),
  });
}

type AiAppsChange =
  | { do: 'setOn'; on: boolean }
  | { do: 'setSeesPeople'; id: string; on: boolean }
  | { do: 'addFile' | 'remove'; id: string }
  | { do: 'removeFile'; id: string; fileId: string };

export function useChangeAiApps() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (change: AiAppsChange) => {
      const api = window.postloom.aiApps;
      switch (change.do) {
        case 'setOn':
          return unwrap(api.setOn({ on: change.on }));
        case 'setSeesPeople':
          return unwrap(api.setSeesPeople({ id: change.id, on: change.on }));
        case 'removeFile':
          return unwrap(api.removeFile({ id: change.id, fileId: change.fileId }));
        case 'addFile':
          return unwrap(api.addFile({ id: change.id }));
        case 'remove':
          return unwrap(api.remove({ id: change.id }));
      }
    },
    onSuccess: (status) => {
      client.setQueryData(AI_APPS_KEY, status);
    },
  });
}

/** Connects an app, or gives one a new key. The key is never cached with the rest. */
export function useAiAppKey() {
  const client = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: (app: { name: string } | { id: string }) =>
      unwrap(
        'name' in app
          ? window.postloom.aiApps.connect({ name: app.name })
          : window.postloom.aiApps.newKey({ id: app.id }),
      ),
    onSuccess: ({ status }) => {
      client.setQueryData(AI_APPS_KEY, status);
    },
  });
}

/** Takes an address off the "Do not email" list. */
export function useRemoveDoNotEmail() {
  const changed = useDoNotEmailChanged();
  return useMutation({
    mutationFn: (email: string) => unwrap(window.postloom.doNotEmail.remove({ email })),
    onSuccess: changed,
  });
}

/** People in a send whose address holds the typed text. */
export function useSendPeople(id: string, search: string) {
  return useQuery({
    queryKey: ['sends', id, 'people', search] as const,
    queryFn: () => unwrap(window.postloom.sends.findPeople({ id, search })),
    enabled: search.length > 0,
    placeholderData: keepPreviousData,
  });
}
