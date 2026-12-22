import { AppError } from '@postloom/core';
import { createRepositories, listBackups, type OpenedDatabase } from '@postloom/db';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeImage,
  net,
  Notification,
  powerMonitor,
  safeStorage,
  session,
  shell,
  utilityProcess,
} from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { join } from 'node:path';
import { serveAppProtocol, registerAppScheme, type AssetReader } from './app-protocol';
import type { PickedFile } from './assets';
import { MAX_IMAGE_FILE_BYTES } from './images';
import { preloadMjml } from '@postloom/email';
import { MAX_SPREADSHEET_BYTES } from '@postloom/recipients';
import { databaseLocation, openAppDatabase, restorePendingBackup } from './database';
import { applyHistoryRetention } from './data';
import { createMainServices } from './handlers';
import { registerIpcHandlers } from './ipc-router';
import { loadPreferences } from './preferences';
import { createSecretVault } from './secrets';
import { oauthClients, type OAuthSettings } from './oauth';
import { createProcessRunner } from './send-runner';
import { testClock } from './test-clock';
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
let sendService: SendService | null = null;
let quittingAfterSend = false;

// Only one Postloom may run at a time: two instances sending from the same
// database could send the same email twice.
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

function platform(): 'win32' | 'darwin' | 'linux' {
  const current = process.platform;
  return current === 'win32' || current === 'darwin' ? current : 'linux';
}

function createMainWindow(): BrowserWindow {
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

  window.once('ready-to-show', () => window.show());
  // Once the first screen is up, get the email layout library ready for the first preview.
  window.webContents.once('did-finish-load', () => {
    setTimeout(preloadMjml, 2000);
  });

  if (devServerUrl) {
    void window.loadURL(devServerUrl);
  } else {
    void window.loadURL(`${APP_ORIGIN}/index.html`);
  }
  return window;
}

app.on('second-instance', () => {
  const [window] = BrowserWindow.getAllWindows();
  if (window) {
    if (window.isMinimized()) window.restore();
    window.focus();
  }
});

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

  const services = createMainServices({
    appInfo: { name: app.getName(), version: app.getVersion(), platform: platform() },
    repos,
    vault: createSecretVault(safeStorage, process.platform),
    extraCa: testExtraCa(),
    codec: {
      decode: (bytes) => {
        const image = nativeImage.createFromBuffer(Buffer.from(bytes));
        return image.isEmpty() ? null : image;
      },
    },
    pickImageFile,
    pickDocumentPath,
    pickSpreadsheetFile,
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
    },
    notify: (title, body) => {
      if (Notification.isSupported()) new Notification({ title, body }).show();
    },
    // Tests may set the time scheduled sends go by; never in a packaged build.
    clock: { online: () => net.isOnline(), ...testClock(process.env, app.isPackaged) },
  });
  sendService = services.sends;
  // History older than the person's setting is removed at start-up.
  const preferences = await services.handlers['settings:get'](undefined);
  await applyHistoryRetention(repos, preferences.historyDays);
  watchSleep(services.sends);
  // Scheduled sends (ADR 0009): after a restore they all ask first; then look for what is due.
  if (restoredBackup) await services.sends.schedules.afterRestore();
  void services.sends.scheduler.start();

  registerIpcHandlers(ipcMain, services.handlers, {
    isTrustedUrl: (url) => isAppUrl(url, devServerUrl),
    onError: (channel, error) => console.error(`[ipc] ${channel} failed`, error),
  });

  createMainWindow();

  // Look for a newer version shortly after start-up, then once a day.
  setTimeout(() => void updates.checkIfDue(), 10_000);
  setInterval(() => void updates.checkIfDue(), 24 * 60 * 60 * 1000).unref();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

const pendingRestoreFile = () => join(app.getPath('userData'), 'restore-pending.json');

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
async function pickSpreadsheetFile(): Promise<(PickedFile & { folder: string }) | null> {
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
  if ((await stat(path)).size > MAX_SPREADSHEET_BYTES) {
    throw new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.spreadsheetTooBig' });
  }
  return {
    name: basename(path),
    bytes: new Uint8Array(await readFile(path)),
    // Relative attachment paths in the list start from its folder.
    folder: dirname(path),
  };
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
 * service, fake Gmail API and a local SMTP server standing in for Microsoft's.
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
}

// Quitting while emails are going out: ask, then stop after the current email.
app.on('before-quit', (event) => {
  const sends = sendService;
  if (!sends?.isSending() || quittingAfterSend) return;
  event.preventDefault();
  const choice = dialog.showMessageBoxSync({
    type: 'question',
    title: 'Postloom',
    message: 'Emails are still being sent.',
    detail: 'Stop after the current email and quit? You can carry on sending the rest later.',
    buttons: ['Stop and quit', 'Keep sending'],
    defaultId: 1,
    cancelId: 1,
  });
  if (choice !== 0) return;
  quittingAfterSend = true;
  sends.stopAll();
  const started = Date.now();
  const wait = setInterval(() => {
    if (!sends.isSending() || Date.now() - started > 60_000) {
      clearInterval(wait);
      app.quit();
    }
  }, 200);
});

app.on('will-quit', () => {
  void database?.close();
  database = null;
});
