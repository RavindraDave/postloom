import type { IpcChannel, PostloomApi } from '@postloom/contracts';
import { contextBridge, ipcRenderer } from 'electron';

// Only named, typed functions are exposed - never ipcRenderer itself or a
// generic invoke(channel, ...) passthrough (PLAN.md §10.2). The main process
// validates every argument again.
const invoke = (channel: IpcChannel, input?: unknown) => ipcRenderer.invoke(channel, input);

const api: PostloomApi = {
  app: {
    getInfo: () => invoke('app:getInfo'),
    getSecurity: () => invoke('app:getSecurity'),
    exportDiagnostics: () => invoke('app:exportDiagnostics'),
    updateStatus: (input) => invoke('app:updateStatus', input),
    openDownloadPage: () => invoke('app:openDownloadPage'),
    signInStart: () => invoke('app:signInStart'),
    setSignInStart: (input) => invoke('app:setSignInStart', input),
    openStartupSettings: () => invoke('app:openStartupSettings'),
  },
  settings: {
    get: () => invoke('settings:get'),
    update: (input) => invoke('settings:update', input),
  },
  accounts: {
    list: () => invoke('accounts:list'),
    create: (input) => invoke('accounts:create', input),
    update: (input) => invoke('accounts:update', input),
    delete: (input) => invoke('accounts:delete', input),
    testConnection: (input) => invoke('accounts:testConnection', input),
    signInProviders: () => invoke('accounts:signInProviders'),
    signIn: (input) => invoke('accounts:signIn', input),
    signInCancel: () => invoke('accounts:signInCancel'),
    test: (input) => invoke('accounts:test', input),
    sendTestEmail: (input) => invoke('accounts:sendTestEmail', input),
  },
  senders: {
    list: () => invoke('senders:list'),
    create: (input) => invoke('senders:create', input),
    update: (input) => invoke('senders:update', input),
    delete: (input) => invoke('senders:delete', input),
    setBrand: (input) => invoke('senders:setBrand', input),
    checkDomain: (input) => invoke('senders:checkDomain', input),
  },
  recipients: {
    pick: () => invoke('recipients:pick'),
    saved: () => invoke('recipients:saved'),
    save: (input) => invoke('recipients:save', input),
    openSaved: (input) => invoke('recipients:openSaved', input),
    openFollowUp: (input) => invoke('recipients:openFollowUp', input),
    forgetSaved: (input) => invoke('recipients:forgetSaved', input),
    inspect: (input) => invoke('recipients:inspect', input),
    check: (input) => invoke('recipients:check', input),
    row: (input) => invoke('recipients:row', input),
    approveFolders: (input) => invoke('recipients:approveFolders', input),
    trustedFolders: () => invoke('recipients:trustedFolders'),
    forgetFolder: (input) => invoke('recipients:forgetFolder', input),
  },
  sends: {
    start: (input) => invoke('sends:start', input),
    schedule: (input) => invoke('sends:schedule', input),
    scheduleOptions: () => invoke('sends:scheduleOptions'),
    previewTime: (input) => invoke('sends:previewTime', input),
    changeTime: (input) => invoke('sends:changeTime', input),
    cancelSchedule: (input) => invoke('sends:cancelSchedule', input),
    setCarryOn: (input) => invoke('sends:setCarryOn', input),
    heldBecause: (input) => invoke('sends:heldBecause', input),
    review: (input) => invoke('sends:review', input),
    reviewEmail: (input) => invoke('sends:reviewEmail', input),
    reviewTest: (input) => invoke('sends:reviewTest', input),
    approve: (input) => invoke('sends:approve', input),
    get: (input) => invoke('sends:get', input),
    list: () => invoke('sends:list'),
    pause: (input) => invoke('sends:pause', input),
    resume: (input) => invoke('sends:resume', input),
    stop: (input) => invoke('sends:stop', input),
    retryFailed: (input) => invoke('sends:retryFailed', input),
    resolveUncertain: (input) => invoke('sends:resolveUncertain', input),
    problems: (input) => invoke('sends:problems', input),
    exportReport: (input) => invoke('sends:exportReport', input),
    findPeople: (input) => invoke('sends:findPeople', input),
  },
  doNotEmail: {
    list: (input) => invoke('suppression:list', input),
    add: (input) => invoke('suppression:add', input),
    remove: (input) => invoke('suppression:remove', input),
  },
  data: {
    backups: () => invoke('data:backups'),
    backupNow: () => invoke('data:backupNow'),
    restore: (input) => invoke('data:restore', input),
    openFolder: () => invoke('data:openFolder'),
    clearHistory: () => invoke('data:clearHistory'),
  },
  assets: {
    pickImage: () => invoke('assets:pickImage'),
    totalSize: (input) => invoke('assets:totalSize', input),
  },
  templates: {
    renderPreview: (input) => invoke('templates:renderPreview', input),
    list: () => invoke('templates:list'),
    get: (input) => invoke('templates:get', input),
    create: (input) => invoke('templates:create', input),
    save: (input) => invoke('templates:save', input),
    delete: (input) => invoke('templates:delete', input),
    restore: (input) => invoke('templates:restore', input),
    versions: (input) => invoke('templates:versions', input),
    sendTest: (input) => invoke('templates:sendTest', input),
    pickHtml: () => invoke('templates:pickHtml'),
    restoreVersion: (input) => invoke('templates:restoreVersion', input),
  },
};

contextBridge.exposeInMainWorld('postloom', api);
