import { AppError } from '@postloom/core';
import { createRepositories, listBackups, type OpenedDatabase } from '@postloom/db';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  net,
  Notification,
  powerMonitor,
  safeStorage,
  session,
  shell,
  Tray,
  utilityProcess,
} from 'electron';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { join } from 'node:path';
import { serveAppProtocol, registerAppScheme, type AssetReader } from './app-protocol';
import type { PickedFile } from './assets';
import { MAX_IMAGE_FILE_BYTES } from './images';
import { preloadMjml } from '@postloom/email';
import { readSavedSpreadsheet, readSpreadsheet, type SpreadsheetFile } from './spreadsheet-file';
import { databaseLocation, openAppDatabase, restorePendingBackup } from './database';
import { applyHistoryRetention } from './data';
import { createBackground, type Background, type TrayModel } from './background';
import { createFileReader } from './file-reader';
import { createMainServices } from './handlers';
import { registerIpcHandlers } from './ipc-router';
import { loadPreferences } from './preferences';
import { createSecretVault } from './secrets';
import { oauthClients, type OAuthSettings } from './oauth';
import { checkSavedPasswords } from './saved-password-check';
import { createProcessRunner } from './send-runner';
import { BACKGROUND_ARG, createSignInStart } from './sign-in-start';
import { trayIconBitmap, trayIconSizes } from './tray-icon';
import { testClock } from './test-clock';
import type { AiApps } from './ai-apps';
import type { SendService } from './sends';
import { createUpdateChecker, RELEASES_API } from './updates';
import {
  APP_ORIGIN,
  hardenAllWebContents,
  hardenSession,
  isAppUrl,
  isSafeExternalUrl,
  secureWebPreferences,
} from './security';

const devServerUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'];

registerAppScheme();
hardenAllWebContents(devServerUrl);

// Tests and development can point Postloom at a throwaway data folder.
// Never honoured in the installed app, so real data can't be redirected.
const userDataOverride = app.isPackaged ? undefined : process.env['POSTLOOM_USER_DATA_DIR'];
if (userDataOverride) app.setPath('userData', userDataOverride);

let database: OpenedDatabase | null = null;
let background: Background | null = null;
let aiApps: AiApps | null = null;
let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
/** What the tray item says now (tests read it; a tray can't be looked at from outside). */
let trayShown: TrayModel | null = null;
/** Quit is under way: windows may close without being asked about schedules. */
let quitting = false;
/** Windows the person may close for real (nothing is scheduled). */
const closingForReal = new WeakSet<BrowserWindow>();

// Only one Postloom may run at a time: two instances sending from the same
// database could send the same email twice.
const onlyCopy = app.requestSingleInstanceLock();
if (!onlyCopy) {
  app.quit();
}

function platform(): 'win32' | 'darwin' | 'linux' {
  const current = process.platform;
  return current === 'win32' || current === 'darwin' ? current : 'linux';
}

function createMainWindow(show: boolean): BrowserWindow {
  const window = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: 'Postloom',
    autoHideMenuBar: true,
    webPreferences: secureWebPreferences(join(import.meta.dirname, '../preload/index.cjs')),
  });
  mainWindow = window;

  if (show) window.once('ready-to-show', () => window.show());
  // Once the first screen is up, get the email layout library ready for the first preview.
  window.webContents.once('did-finish-load', () => {
    setTimeout(preloadMjml, 2000);
  });

  // Closing the window: with something scheduled Postloom keeps running out of
  // sight (ADR 0009 §7). Otherwise it closes exactly as it always did.
  window.on('close', (event) => {
    const lifecycle = background;
    if (quitting || closingForReal.has(window) || !lifecycle) return;
    event.preventDefault();
    void lifecycle
      .windowClosing()
      // If the schedules can't be read, closing must still work.
      .catch(() => 'close' as const)
      .then((answer) => {
        if (answer !== 'close' || window.isDestroyed()) return;
        closingForReal.add(window);
        window.close();
      });
  });
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
  });
  // Windows tells windows, not apps, that the session is ending: shutdown,
  // sign-out, or the Store closing Postloom to update it (ADR 0009 §9).
  window.on('query-session-end', () => background?.sessionMayEnd());
  window.on('session-end', () => background?.sessionEnds());

  if (devServerUrl) {
    void window.loadURL(devServerUrl);
  } else {
    void window.loadURL(`${APP_ORIGIN}/index.html`);
  }
  return window;
}

/** Shows the window, making it first if Postloom was running without one. */
function openMainWindow() {
  if (process.platform === 'darwin') void app.dock?.show();
  const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  if (!window) {
    // A new window shows itself once its first screen is ready, as it always did.
    createMainWindow(true);
    return;
  }
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

// A second launch never starts a second Postloom (one scheduler, one sender):
// it shows the one that is running, unless it was the computer starting it at sign-in.
app.on('second-instance', (_event, argv) => {
  if (argv.includes(BACKGROUND_ARG)) return;
  if (background) background.open();
  else if (mainWindow) openMainWindow();
});

/** The tray (Windows, Linux) or menu-bar (macOS) picture, drawn at the sizes the system uses. */
function trayImage() {
  const system = platform();
  const image = nativeImage.createEmpty();
  for (const [size, scaleFactor] of trayIconSizes(system)) {
    const bitmap = trayIconBitmap(size, system === 'darwin' ? 'template' : 'colour');
    image.addRepresentation({
      scaleFactor,
      width: size,
      height: size,
      dataURL: nativeImage
        .createFromBitmap(Buffer.from(bitmap), { width: size, height: size })
        .toDataURL(),
    });
  }
  // macOS colours a template picture itself, for light and dark menu bars.
  if (system === 'darwin') image.setTemplateImage(true);
  return image;
}

/** Shows or updates the tray item: what is next, Open, Quit. No sending controls here. */
function showTray(model: TrayModel) {
  try {
    tray ??= new Tray(trayImage());
  } catch (error) {
    // Some Linux desktops have nowhere to show one; the window is minimised there instead.
    console.error('[tray] not available', error);
    return;
  }
  trayShown = model;
  setTrayMenu(tray, model.tooltip, model.lines);
}

function setTrayMenu(item: Tray, tooltip: string, lines: string[]) {
  item.setToolTip(tooltip);
  item.setContextMenu(
    Menu.buildFromTemplate([
      ...lines.map((label) => ({ label, enabled: false })),
      { type: 'separator' as const },
      { label: 'Open Postloom', click: () => background?.open() },
      { type: 'separator' as const },
      { label: 'Quit Postloom', click: () => app.quit() },
    ]),
  );
  item.removeAllListeners('click');
  // On macOS a click opens the menu; elsewhere it opens Postloom.
  if (process.platform !== 'darwin') item.on('click', () => background?.open());
}

/**
 * Takes the tray item away when nothing is scheduled any more.
 *
 * Not on Linux: taking a tray item away there crashed Electron now and then
 * in the end-to-end tests (a segmentation fault, on a display without a
 * session bus). So once made, the item stays until Postloom ends, and says
 * that nothing is scheduled. The process ending removes it.
 */
function removeTray() {
  trayShown = null;
  if (!tray) return;
  if (process.platform === 'linux') {
    setTrayMenu(tray, 'Postloom', ['Nothing is scheduled']);
    return;
  }
  tray.destroy();
  tray = null;
}

/** A moment as the person reads it on this computer, e.g. "Tue 23 Dec, 09:00". */
const formatWhen = (iso: string) =>
  new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));

/**
 * End-to-end tests can't click the computer's own message boxes. With this
 * set (never honoured when installed), no box is shown: the answer comes from
 * the named JSON file and each question is written to `<file>.log`.
 */
function testDialogAnswer(question: string, text: string): string | undefined {
  const file = app.isPackaged ? undefined : process.env['POSTLOOM_TEST_DIALOGS'];
  if (!file) return undefined;
  appendFileSync(`${file}.log`, `${JSON.stringify({ question, text })}\n`);
  try {
    const answers = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
    return answers[question] ?? '';
  } catch {
    return '';
  }
}

const STAYS_OPEN_WHERE = {
  tray: 'Its icon is in the notification area, near the clock. Use it to open Postloom or to quit.',
  menuBar:
    'Its icon is in the menu bar at the top of the screen. Use it to open Postloom or to quit.',
  minimised:
    'Its window is minimised. To stop Postloom, open the window and press Ctrl+Q; it asks first.',
};

function tellStaysOpen(next: string, where: keyof typeof STAYS_OPEN_WHERE) {
  const message = `Postloom is still running so it can send on ${next}.`;
  const detail = `${STAYS_OPEN_WHERE[where]}\n\nScheduled sends only go out while the computer is on and awake, and Postloom is running.`;
  if (testDialogAnswer('staysOpen', `${message} ${detail}`) !== undefined) return;
  void dialog.showMessageBox({ type: 'info', title: 'Postloom', message, detail, buttons: ['OK'] });
}

function askQuitWithSchedules(count: number, next: string): 'keep' | 'quit' {
  const message = count === 1 ? '1 send is scheduled.' : `${String(count)} sends are scheduled.`;
  const detail = `The next is due ${next}. Scheduled sends won't go out while Postloom is closed.`;
  const test = testDialogAnswer('quitWithSchedules', `${message} ${detail}`);
  if (test !== undefined) return test === 'quit' ? 'quit' : 'keep';
  const choice = dialog.showMessageBoxSync({
    type: 'question',
    title: 'Postloom',
    message,
    detail,
    buttons: ['Keep running', 'Quit anyway'],
    defaultId: 0,
    cancelId: 0,
  });
  return choice === 1 ? 'quit' : 'keep';
}

// Quitting while emails are going out: ask, then stop after the current email.
function askQuitWhileSending(scheduled: number): 'stop' | 'keep' {
  const message = 'Emails are still being sent.';
  const detail =
    'Stop after the current email and quit? You can carry on sending the rest later.' +
    (scheduled > 0 ? " Scheduled sends won't go out while Postloom is closed." : '');
  const test = testDialogAnswer('quitWhileSending', `${message} ${detail}`);
  if (test !== undefined) return test === 'stop' ? 'stop' : 'keep';
  const choice = dialog.showMessageBoxSync({
    type: 'question',
    title: 'Postloom',
    message,
    detail,
    buttons: ['Stop and quit', 'Keep sending'],
    defaultId: 1,
    cancelId: 1,
  });
  return choice === 0 ? 'stop' : 'keep';
}

function askAboutDamagedDatabase(
  latest: { fileName: string; createdAt: Date } | null,
): 'restore-latest' | 'quit' {
  const detail = latest
    ? `The newest backup is from ${latest.createdAt.toLocaleString()}. Restoring it keeps a copy of the damaged file, just in case.`
    : 'There is no backup to restore. Please contact support. Your file has not been changed.';
  const buttons = latest ? ['Restore the backup', 'Quit'] : ['Quit'];
  const choice = dialog.showMessageBoxSync({
    type: 'warning',
    title: 'Postloom',
    message: "Postloom couldn't read its saved information.",
    detail,
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
  });
  return latest && choice === 0 ? 'restore-latest' : 'quit';
}

void app.whenReady().then(async () => {
  // `app.quit()` before this point doesn't stop it running: a second copy must
  // not touch the database, where the first may be in the middle of a send.
  if (!onlyCopy) return;
  hardenSession(session.defaultSession);
  let readAsset: AssetReader | null = null;
  serveAppProtocol(join(import.meta.dirname, '../renderer'), () => readAsset);

  const location = databaseLocation(app.getPath('userData'));
  // A restored backup may hold schedules that have gone out since it was made.
  let restoredBackup = restorePendingBackup(location, pendingRestoreFile()) !== null;
  database = await openAppDatabase(location, askAboutDamagedDatabase, () => {
    restoredBackup = true;
  });
  if (!database) {
    app.quit();
    return;
  }

  const repos = createRepositories(database.db);
  readAsset = (id) => repos.assets.read(id);
  // Anyone left mid-send by a crash or forced quit becomes "uncertain" (never resent without asking).
  await repos.sends.recoverInterrupted();
  const opened = database;

  const updates = createUpdateChecker({
    currentVersion: app.getVersion(),
    // The Microsoft Store keeps its installs up to date itself (decision D10).
    managedByStore: process.windowsStore,
    isEnabled: async () => (await loadPreferences(repos)).checkForUpdates,
    fetchJson: async (url) => {
      const response = await net.fetch(url, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (!response.ok) throw new Error(`Release list: HTTP ${String(response.status)}`);
      return response.json();
    },
    openExternal: async (url) => {
      if (isSafeExternalUrl(url)) await shell.openExternal(url);
    },
    releasesApi: testReleasesUrl() ?? RELEASES_API,
  });

  // "Open Postloom when I sign in to this computer" (ADR 0009 §8): only ever on the person's choice.
  const signInStart = createSignInStart({
    platform: platform(),
    packaged: app.isPackaged,
    // Tests may try it from source, against a throwaway settings folder.
    allowFromSource: !app.isPackaged && process.env['POSTLOOM_TEST_SIGN_IN_START'] === '1',
    store: process.windowsStore,
    execPath: process.execPath,
    appPath: app.getAppPath(),
    env: { APPIMAGE: process.env['APPIMAGE'], XDG_CONFIG_HOME: process.env['XDG_CONFIG_HOME'] },
    home: homedir(),
    version: app.getVersion(),
    login: {
      get: (options) => app.getLoginItemSettings(options),
      set: (settings) => {
        app.setLoginItemSettings(settings);
      },
    },
    chosen: {
      get: () => repos.settings.get<string | null>(SIGN_IN_START_CHOSEN_KEY, null),
      set: (version) => repos.settings.set(SIGN_IN_START_CHOSEN_KEY, version),
    },
    // Only the two fixed settings addresses in sign-in-start.ts ever reach here.
    openExternal: (url) => shell.openExternal(url),
  });
  const vault = createSecretVault(safeStorage, process.platform);
  const notify = (title: string, body: string) => {
    if (Notification.isSupported()) new Notification({ title, body }).show();
  };

  const services = createMainServices({
    appInfo: { name: app.getName(), version: app.getVersion(), platform: platform() },
    repos,
    vault,
    extraCa: testExtraCa(),
    dnsServer: app.isPackaged ? undefined : process.env['POSTLOOM_TEST_DNS'],
    codec: {
      decode: (bytes) => {
        const image = nativeImage.createFromBuffer(Buffer.from(bytes));
        return image.isEmpty() ? null : image;
      },
    },
    pickImageFile,
    pickDocumentPath,
    pickSpreadsheetFile,
    readSpreadsheetFile: readSavedSpreadsheet,
    reader: createFileReader(
      () =>
        utilityProcess.fork(join(import.meta.dirname, 'reader.js'), [], {
          serviceName: 'Postloom reading a file',
        }),
      // End-to-end tests don't wait a minute; never honoured when installed.
      app.isPackaged ? undefined : Number(process.env['POSTLOOM_TEST_READ_TIMEOUT']) || undefined,
    ),
    createSendRunner: (events, renewAccessToken) =>
      createProcessRunner(
        {
          fork: () =>
            utilityProcess.fork(join(import.meta.dirname, 'sender.js'), [], {
              serviceName: 'Postloom sending',
            }),
          dbFile: location.file,
          renewAccessToken,
        },
        events,
      ),
    oauthClients: oauthClients(oauthSettings()),
    oauth: {
      openBrowser: testOAuth()
        ? followRedirects
        : async (url) => {
            // Only Google's and Microsoft's own sign-in pages are ever opened.
            if (url.startsWith('https://')) await shell.openExternal(url);
          },
      gmailApiBase: testOAuth()?.gmailApi,
      graphApiBase: testOAuth()?.graphApi,
      microsoftSmtp: testOAuth()?.microsoftSmtp,
    },
    saveFile,
    updates,
    dataStore: {
      list: () => listBackups(location.backupDir),
      backupNow: () => basename(opened.backupNow('manual')),
      restoreOnRestart: (fileName) => {
        writeFileSync(pendingRestoreFile(), JSON.stringify({ fileName }));
        // Let the answer reach the screen, then restart to restore.
        setTimeout(() => {
          app.relaunch();
          app.exit(0);
        }, 300);
      },
      openFolder: async () => {
        await shell.openPath(app.getPath('userData'));
      },
      finishClearingHistory: opened.finishClearingHistory,
    },
    notify,
    // Tests may set the time scheduled sends go by; never in a packaged build.
    clock: { online: () => net.isOnline(), ...testClock(process.env, app.isPackaged) },
    signInStart,
  });
  // History older than the person's setting is removed at start-up.
  const preferences = await services.handlers['settings:get'](undefined);
  await applyHistoryRetention(repos, preferences.historyDays, opened);
  watchSleep(services.sends);
  // Scheduled sends (ADR 0009): after a restore they all ask first; then look for what is due.
  if (restoredBackup) await services.sends.schedules.afterRestore();
  // A new version may have lost the saved passwords (macOS Keychain): find out now, not at 9:00.
  await checkSavedPasswords({
    repos,
    vault,
    version: app.getVersion(),
    now: () => new Date(),
    notify,
  }).catch((error: unknown) => {
    console.error('[start] saved-password check failed', error);
  });
  void services.sends.scheduler.start();
  // AI apps (ADR 0010): nothing listens unless the person switched it on.
  aiApps = services.aiApps;
  void services.aiApps.start().catch((error: unknown) => {
    console.error('[start] AI apps not started', error);
  });
  void signInStart.reapply().catch((error: unknown) => {
    console.error('[start] sign-in start not repaired', error);
  });

  const system = platform();
  // The computer started Postloom at sign-in: no window, and no lingering if nothing is scheduled.
  const startedInBackground =
    process.argv.includes(BACKGROUND_ARG) ||
    (system === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin);
  const lifecycle = createBackground({
    platform: system,
    startedInBackground,
    glance: async () => {
      const scheduled = await repos.sends.scheduled();
      return {
        waiting: scheduled.flatMap((send) =>
          send.missedAt === null && send.scheduledFor !== null ? [send.scheduledFor] : [],
        ),
        missed: scheduled.filter((send) => send.missedAt !== null).length,
      };
    },
    isSending: () => services.sends.isSending(),
    stopAll: (why) => {
      services.sends.stopAll(why);
    },
    window: {
      state: () => {
        const window = mainWindow;
        if (!window || window.isDestroyed()) return 'none';
        if (window.isMinimized()) return 'minimised';
        return window.isVisible() ? 'shown' : 'hidden';
      },
      open: openMainWindow,
      prepareHidden: () => {
        createMainWindow(false);
      },
      hide: () => mainWindow?.hide(),
      minimise: () => mainWindow?.minimize(),
      close: () => {
        const window = mainWindow;
        if (!window || window.isDestroyed()) return;
        closingForReal.add(window);
        window.close();
      },
    },
    tray: { show: showTray, remove: removeTray },
    explained: {
      get: () => repos.settings.get<boolean>(STAYS_OPEN_EXPLAINED_KEY, false),
      set: () => repos.settings.set(STAYS_OPEN_EXPLAINED_KEY, true),
    },
    tellStaysOpen,
    ask: { quitWithSchedules: askQuitWithSchedules, quitWhileSending: askQuitWhileSending },
    quit: () => {
      app.quit();
    },
    formatWhen,
    every: (ms, run) => {
      const timer = setInterval(run, ms);
      return () => {
        clearInterval(timer);
      };
    },
    now: () => Date.now(),
  });
  background = lifecycle;
  // Tests reach the send service here to schedule something before its screens exist.
  if (!app.isPackaged && process.env['POSTLOOM_TEST_HOOKS'] === '1') {
    (globalThis as { postloomTest?: unknown }).postloomTest = {
      sends: services.sends,
      repos,
      background: lifecycle,
      // What the tray says now; null when there is no tray item.
      tray: () => trayShown,
    };
  }

  // Schedules change through the screens: look again shortly after anything is asked of the app.
  let refreshSoon: NodeJS.Timeout | null = null;
  const refreshBackground = () => {
    refreshSoon ??= setTimeout(() => {
      refreshSoon = null;
      void lifecycle.refresh().catch(() => undefined);
    }, 250);
  };
  registerIpcHandlers(ipcMain, services.handlers, {
    isTrustedUrl: (url) => isAppUrl(url, devServerUrl),
    onError: (channel, error) => console.error(`[ipc] ${channel} failed`, error),
    onHandled: refreshBackground,
  });
  // And on the scheduler's own beat, for sends that start, finish or are missed by themselves.
  setInterval(refreshBackground, 30_000).unref();

  if (startedInBackground && system === 'darwin') app.dock?.hide();
  if (!(await lifecycle.start())) return;

  // Look for a newer version shortly after start-up, then once a day.
  setTimeout(() => void updates.checkIfDue(), 10_000);
  setInterval(() => void updates.checkIfDue(), 24 * 60 * 60 * 1000).unref();

  // macOS: a click on the Dock icon shows the window again, hidden or closed.
  app.on('activate', () => {
    lifecycle.open();
  });
});

const pendingRestoreFile = () => join(app.getPath('userData'), 'restore-pending.json');
/** Settings keys: whether "still running" was explained, and the version sign-in start was chosen in. */
const STAYS_OPEN_EXPLAINED_KEY = 'staysOpenExplained';
const SIGN_IN_START_CHOSEN_KEY = 'signInStartChosenIn';

/** The computer's own file picker, for PNG and JPEG pictures. */
async function pickImageFile(): Promise<PickedFile | null> {
  // End-to-end tests can't click a native dialog; never honoured when installed.
  const testFile = app.isPackaged ? undefined : process.env['POSTLOOM_TEST_PICK_IMAGE'];
  let path = testFile;
  if (!path) {
    const window = BrowserWindow.getFocusedWindow();
    const options = {
      title: 'Choose a picture',
      properties: ['openFile' as const],
      filters: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg'] }],
    };
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options);
    path = result.canceled ? undefined : result.filePaths[0];
  }
  if (!path) return null;
  // Check the size before reading, so a huge file is never loaded into memory.
  if ((await stat(path)).size > MAX_IMAGE_FILE_BYTES) {
    throw new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.imageTooBig' });
  }
  return { name: basename(path), bytes: new Uint8Array(await readFile(path)) };
}

/** HTML files larger than this are refused (email HTML is far smaller). */

/** The computer's own file picker, for an HTML email or Word document to import. */
async function pickDocumentPath(): Promise<string | null> {
  const testFile = app.isPackaged ? undefined : process.env['POSTLOOM_TEST_PICK_HTML'];
  if (testFile) return testFile;
  const window = BrowserWindow.getFocusedWindow();
  const options = {
    title: 'Choose an email or a Word document',
    properties: ['openFile' as const],
    filters: [{ name: 'Web pages and Word documents', extensions: ['html', 'htm', 'docx', 'doc'] }],
  };
  const result = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options);
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

/** The computer's own file picker, for a list of people (Excel or CSV). */
async function pickSpreadsheetFile(): Promise<SpreadsheetFile | null> {
  const testFile = app.isPackaged ? undefined : process.env['POSTLOOM_TEST_PICK_SPREADSHEET'];
  let path = testFile;
  if (!path) {
    const window = BrowserWindow.getFocusedWindow();
    const options = {
      title: 'Choose your list of people',
      properties: ['openFile' as const],
      // .xls is listed so it can be picked and explained, not silently hidden.
      filters: [{ name: 'Spreadsheets', extensions: ['xlsx', 'xls', 'csv', 'tsv', 'txt'] }],
    };
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options);
    path = result.canceled ? undefined : result.filePaths[0];
  }
  if (!path) return null;
  return readSpreadsheet(path);
}

/** The computer's own "Save as" dialog (reports and diagnostics). */
async function saveFile(suggestedName: string, content: string): Promise<string | null> {
  // End-to-end tests can't click a native dialog; never honoured when installed.
  const testPath = app.isPackaged ? undefined : process.env['POSTLOOM_TEST_SAVE_FILE'];
  let path = testPath;
  if (!path) {
    const window = BrowserWindow.getFocusedWindow();
    const json = suggestedName.endsWith('.json');
    const options = {
      title: json ? 'Save the diagnostics' : 'Save the report',
      defaultPath: join(app.getPath('documents'), suggestedName),
      filters: [
        json
          ? { name: 'Diagnostics (JSON)', extensions: ['json'] }
          : { name: 'Spreadsheet (CSV)', extensions: ['csv'] },
      ],
    };
    const result = window
      ? await dialog.showSaveDialog(window, options)
      : await dialog.showSaveDialog(options);
    path = result.canceled ? undefined : result.filePath;
  }
  if (!path) return null;
  await writeFile(path, content, 'utf8');
  return basename(path);
}

/** End-to-end tests serve their own release list; ignored in packaged builds. */
function testReleasesUrl(): string | undefined {
  return app.isPackaged ? undefined : process.env['POSTLOOM_TEST_RELEASES_URL'];
}

/**
 * Lets end-to-end tests trust a local test mail server's certificate.
 * Ignored in packaged builds, so it can never weaken a user's installation.
 */
/** The sign-in app ids this build was made with (tests may use a fake provider). */
function oauthSettings(): OAuthSettings {
  const test = testOAuth();
  if (test) return test.settings;
  return {
    googleClientId: __POSTLOOM_GOOGLE_CLIENT_ID__ || undefined,
    googleClientSecret: __POSTLOOM_GOOGLE_CLIENT_SECRET__ || undefined,
    microsoftClientId: __POSTLOOM_MICROSOFT_CLIENT_ID__ || undefined,
  };
}

/**
 * Tests only (ignored in installed builds): a fake Google/Microsoft sign-in
 * service, fake Gmail API and Graph, and a local SMTP server standing in for Microsoft's.
 */
function testOAuth() {
  const base = process.env['POSTLOOM_TEST_OAUTH_BASE'];
  if (app.isPackaged || !base) return undefined;
  const smtp = process.env['POSTLOOM_TEST_MICROSOFT_SMTP'];
  const [host, port] = (smtp ?? '').split(':');
  return {
    settings: {
      testBase: base,
      googleClientId: 'test-google-client',
      googleClientSecret: 'test-google-secret',
      microsoftClientId: 'test-microsoft-client',
    } satisfies OAuthSettings,
    gmailApi: process.env['POSTLOOM_TEST_GMAIL_API'],
    graphApi: process.env['POSTLOOM_TEST_GRAPH_API'],
    microsoftSmtp: host && port ? { host, port: Number(port) } : undefined,
  };
}

/** In tests, "the browser" follows the fake provider's redirect back to the app itself. */
async function followRedirects(url: string): Promise<void> {
  const answer = await fetch(url, { redirect: 'manual' });
  const next = answer.headers.get('location');
  if (next) await fetch(next);
}

function testExtraCa(): string | undefined {
  const file = process.env['POSTLOOM_TEST_EXTRA_CA_FILE'];
  if (app.isPackaged || !file) return undefined;
  return readFileSync(file, 'utf8');
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

/** Sending pauses when the computer sleeps and carries on when it wakes (PLAN.md §9). */
function watchSleep(sends: SendService) {
  powerMonitor.on('suspend', () => {
    sends.pauseAll('sleep');
  });
  powerMonitor.on('resume', () => {
    void sends.wake();
  });
  // The computer may have been left on with the screen locked over a send's time.
  powerMonitor.on('unlock-screen', () => {
    void sends.scheduler.check();
  });
  // macOS and Linux: the computer is shutting down. Never delayed, nothing asked.
  powerMonitor.on('shutdown', () => {
    background?.sessionEnds();
  });
}

// Quit (tray, Ctrl+Q, Cmd+Q, the last window closing): asks first while emails
// are going out or something is scheduled. A session that is ending is never held up.
app.on('before-quit', (event) => {
  if (background && !background.beforeQuit()) {
    event.preventDefault();
    return;
  }
  quitting = true;
});

app.on('will-quit', () => {
  removeTray();
  void aiApps?.stop().catch(() => undefined);
  void database?.close();
  database = null;
});
