import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { SignInStart } from '@postloom/contracts';

/**
 * "Open Postloom when I sign in to this computer" (ADR 0009 §8).
 *
 * Off unless the person switches it on; nothing here runs by itself except
 * `reapply`, which only repairs what the person already chose. What each
 * system needs:
 *
 * - Windows installer: a per-user "Run" entry, through Electron.
 * - Microsoft Store: nothing can be switched from here; the person does it
 *   in Windows Settings, which `openSystemSettings` opens.
 * - macOS: a login item, through Electron; macOS may want its approval.
 * - Linux: an XDG autostart file, written here.
 *
 * Started this way Postloom gets `--background`, opens no window, and quits
 * at once when nothing is scheduled.
 */

/** The argument that says "started by the computer at sign-in". */
export const BACKGROUND_ARG = '--background';

/** The name of the autostart file on Linux. */
export const AUTOSTART_FILE = 'postloom.desktop';

/** The parts of Electron's login item answer that are used. */
export interface LoginItemState {
  openAtLogin: boolean;
  /** macOS 13 and later. */
  status?: 'not-registered' | 'enabled' | 'requires-approval' | 'not-found' | undefined;
  /** Windows: false when the entry is switched off in Task Manager. */
  executableWillLaunchAtLogin?: boolean | undefined;
}

export interface SignInStartPorts {
  platform: 'win32' | 'darwin' | 'linux';
  /** An installed build. From source the switch is not offered (tests may allow it). */
  packaged: boolean;
  allowFromSource?: boolean | undefined;
  /** Installed from the Microsoft Store. */
  store: boolean;
  /** The program that is running. */
  execPath: string;
  /** From source only: the app's folder, which Electron needs as its first argument. */
  appPath: string;
  env: { APPIMAGE?: string | undefined; XDG_CONFIG_HOME?: string | undefined };
  home: string;
  version: string;
  login: {
    get(options: { path?: string; args?: string[] }): LoginItemState;
    set(settings: { openAtLogin: boolean; path?: string; args?: string[] }): void;
  };
  /** The version in which the person switched it on (null: they did not, or switched it off). */
  chosen: {
    get(): Promise<string | null>;
    set(version: string | null): Promise<void>;
  };
  /** Opens a page of the system's own settings. */
  openExternal(url: string): Promise<void>;
}

/** Windows Settings → Apps → Startup. */
export const WINDOWS_STARTUP_SETTINGS = 'ms-settings:startupapps';
/** macOS System Settings → General → Login Items. */
export const MAC_LOGIN_ITEMS_SETTINGS =
  'x-apple.systempreferences:com.apple.LoginItems-Settings.extension';

/** Line breaks and the like: anything below a space, and DEL. */
function hasControlCharacter(value: string): boolean {
  for (let at = 0; at < value.length; at += 1) {
    const code = value.charCodeAt(at);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * One argument of a `.desktop` file's `Exec` line, quoted as the Desktop
 * Entry Specification asks: inside double quotes, with `"`, `` ` ``, `$` and
 * `\` escaped; `%` doubled (it starts a field code); and backslashes doubled
 * once more for the file's own string rule. Null for a value that can't be
 * written safely (a line break would start a new key).
 */
export function desktopExecArgument(value: string): string | null {
  if (value === '' || hasControlCharacter(value)) return null;
  const quoted = `"${value.replace(/(["`$\\])/g, '\\$1')}"`;
  return quoted.replace(/%/g, '%%').replace(/\\/g, '\\\\');
}

/** The whole autostart file for these arguments; null if any can't be written safely. */
export function autostartFile(command: string[]): string | null {
  const parts = command.map(desktopExecArgument);
  if (parts.some((part) => part === null)) return null;
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Postloom',
    'Comment=Opens Postloom at sign-in so scheduled sends can go out',
    `Exec=${parts.join(' ')}`,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');
}

/**
 * One argument of a Windows command line, quoted the way programs read it
 * back (CommandLineToArgvW): in double quotes when it has a space or a quote,
 * with quotes and the backslashes before them escaped.
 */
export function windowsArgument(value: string): string {
  if (value !== '' && !/[\s"]/.test(value)) return value;
  return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

export function createSignInStart(ports: SignInStartPorts) {
  const offered = ports.packaged || ports.allowFromSource === true;
  /** The program and arguments that start Postloom out of sight. */
  const command = (program: string) =>
    ports.packaged ? [program, BACKGROUND_ARG] : [program, ports.appPath, BACKGROUND_ARG];

  // ---------------------------------------------------------------- Linux
  const autostartPath = () => {
    const base = ports.env.XDG_CONFIG_HOME;
    // XDG: a relative XDG_CONFIG_HOME is invalid and must be ignored.
    const config = base && isAbsolute(base) ? base : join(ports.home, '.config');
    return join(config, 'autostart', AUTOSTART_FILE);
  };
  /** An AppImage runs from a temporary mount; the file to start is the AppImage itself. */
  const linuxProgram = () => {
    const appImage = ports.env.APPIMAGE;
    if (ports.packaged && appImage && isAbsolute(appImage)) {
      try {
        if (statSync(appImage).isFile()) return appImage;
      } catch {
        // Gone or unreadable: fall back to the running program.
      }
    }
    return ports.execPath;
  };
  const linuxWanted = () => autostartFile(command(linuxProgram()));
  const linuxRead = (): { enabled: boolean; current: boolean } | null => {
    let text: string;
    try {
      text = readFileSync(autostartPath(), 'utf8');
    } catch {
      return null;
    }
    const lines = text.split('\n').map((line) => line.trim());
    const disabled =
      lines.includes('Hidden=true') || lines.includes('X-GNOME-Autostart-enabled=false');
    const wanted = linuxWanted();
    const exec = wanted?.split('\n').find((line) => line.startsWith('Exec='));
    return { enabled: !disabled, current: exec !== undefined && lines.includes(exec) };
  };
  const linuxWrite = (): boolean => {
    const text = linuxWanted();
    if (text === null) return false;
    const file = autostartPath();
    mkdirSync(join(file, '..'), { recursive: true });
    // Written beside and moved into place, so a half-written file is never read at sign-in.
    const draft = `${file}.${String(process.pid)}.tmp`;
    writeFileSync(draft, text, { mode: 0o644 });
    renameSync(draft, file);
    return true;
  };

  // ------------------------------------------------------- Windows, macOS
  /**
   * Windows matches the entry by its exact program and arguments; macOS takes
   * neither. The program is always put in quotes: Electron writes the value
   * as given, and an unquoted path with a space in it ("C:\Users\Asha Kapoor\…")
   * lets Windows try "C:\\Users\\Asha.exe" first.
   */
  const loginOptions = (): { path?: string; args?: string[] } => {
    if (ports.platform !== 'win32') return {};
    const [program = ports.execPath, ...args] = command(ports.execPath);
    return { path: `"${program}"`, args: args.map(windowsArgument) };
  };

  function state(): SignInStart {
    if (ports.store) return { how: 'windowsSettings' };
    if (!offered) return { how: 'unavailable' };
    if (ports.platform === 'linux') {
      const file = linuxRead();
      return { how: 'switch', on: file !== null && file.enabled, needsApproval: false };
    }
    const login = ports.login.get(loginOptions());
    if (ports.platform === 'win32') {
      // Switched off in Task Manager counts as off: that is what will happen at sign-in.
      const on = login.openAtLogin && login.executableWillLaunchAtLogin !== false;
      return { how: 'switch', on, needsApproval: false };
    }
    if (login.status === undefined) {
      return { how: 'switch', on: login.openAtLogin, needsApproval: false };
    }
    return {
      how: 'switch',
      on: login.status === 'enabled',
      needsApproval: login.status === 'requires-approval',
    };
  }

  return {
    /** What the system says now, not what Postloom remembers. */
    state: () => Promise.resolve(state()),

    /** The person's choice. Returns what the system says afterwards. */
    async set(on: boolean): Promise<SignInStart> {
      if (ports.store || !offered) return state();
      if (ports.platform === 'linux') {
        if (on) {
          if (!linuxWrite()) return state();
        } else {
          rmSync(autostartPath(), { force: true });
        }
      } else {
        ports.login.set({ openAtLogin: on, ...loginOptions() });
      }
      await ports.chosen.set(on ? ports.version : null);
      return state();
    },

    /**
     * At start-up: repairs what the person chose earlier, and nothing else.
     * - Linux: the program moved (an AppImage in another folder): the file is rewritten.
     * - macOS: a new version has a new signature, which can drop the login item: it is added again.
     * Never switches on something the person switched off, here or in the system's settings.
     */
    async reapply(): Promise<void> {
      if (ports.store || !offered) return;
      const chosenIn = await ports.chosen.get();
      if (chosenIn === null) return;
      if (ports.platform === 'linux') {
        const file = linuxRead();
        if (file?.enabled && !file.current) linuxWrite();
        return;
      }
      if (ports.platform === 'darwin' && chosenIn !== ports.version) {
        const now = state();
        if (now.how === 'switch' && !now.on) ports.login.set({ openAtLogin: true });
        await ports.chosen.set(ports.version);
      }
    },

    /** Opens the system's own page for programs that start at sign-in, where there is one. */
    async openSystemSettings(): Promise<void> {
      if (ports.platform === 'win32') await ports.openExternal(WINDOWS_STARTUP_SETTINGS);
      else if (ports.platform === 'darwin') await ports.openExternal(MAC_LOGIN_ITEMS_SETTINGS);
    },
  };
}

export type SignInStartControl = ReturnType<typeof createSignInStart>;

/** Without the real thing (tests of other parts), the switch is simply not offered. */
export const noSignInStart: SignInStartControl = {
  state: () => Promise.resolve({ how: 'unavailable' }),
  set: () => Promise.resolve({ how: 'unavailable' }),
  reapply: () => Promise.resolve(),
  openSystemSettings: () => Promise.resolve(),
};
