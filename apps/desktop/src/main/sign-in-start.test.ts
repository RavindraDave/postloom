import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  autostartFile,
  createSignInStart,
  desktopExecArgument,
  MAC_LOGIN_ITEMS_SETTINGS,
  noSignInStart,
  WINDOWS_STARTUP_SETTINGS,
  windowsArgument,
  type LoginItemState,
  type SignInStartPorts,
} from './sign-in-start';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'postloom-home-'));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

/** Electron's login items, faked: remembers what was set, like the system would. */
function setUp(overrides: Partial<SignInStartPorts> = {}) {
  const system = {
    login: { openAtLogin: false } as LoginItemState,
    sets: [] as { openAtLogin: boolean; path?: string; args?: string[] }[],
    gets: [] as { path?: string; args?: string[] }[],
    chosen: null as string | null,
    opened: [] as string[],
  };
  const ports: SignInStartPorts = {
    platform: 'linux',
    packaged: true,
    store: false,
    execPath: '/opt/Postloom/postloom',
    appPath: '/src/postloom/apps/desktop',
    env: {},
    home,
    version: '1.2.0',
    login: {
      get: (options) => {
        system.gets.push(options);
        return system.login;
      },
      set: (settings) => {
        system.sets.push(settings);
        system.login = { ...system.login, openAtLogin: settings.openAtLogin };
      },
    },
    chosen: {
      get: () => Promise.resolve(system.chosen),
      set: (version) => {
        system.chosen = version;
        return Promise.resolve();
      },
    },
    openExternal: (url) => {
      system.opened.push(url);
      return Promise.resolve();
    },
    ...overrides,
  };
  return { system, control: createSignInStart(ports) };
}

const autostart = () => join(home, '.config', 'autostart', 'postloom.desktop');
const on = { how: 'switch', on: true, needsApproval: false };
const off = { how: 'switch', on: false, needsApproval: false };

describe('writing a program into an autostart file', () => {
  it('quotes every argument, so a space never splits a path', () => {
    expect(desktopExecArgument('/opt/Postloom/postloom')).toBe('"/opt/Postloom/postloom"');
    expect(desktopExecArgument('/home/asha/My Apps/Postloom.AppImage')).toBe(
      '"/home/asha/My Apps/Postloom.AppImage"',
    );
  });

  it('escapes what a shell-like reader would act on', () => {
    // A path can't smuggle in a second command, a variable or a field code.
    expect(desktopExecArgument('/tmp/a"; rm -rf ~; "b')).toBe('"/tmp/a\\\\"; rm -rf ~; \\\\"b"');
    expect(desktopExecArgument('/tmp/$(id)')).toBe('"/tmp/\\\\$(id)"');
    expect(desktopExecArgument('/tmp/`id`')).toBe('"/tmp/\\\\`id\\\\`"');
    expect(desktopExecArgument('/tmp/50%u')).toBe('"/tmp/50%%u"');
    // One real backslash becomes four: once for the quotes, once for the file's string rule.
    expect(desktopExecArgument('/tmp/a\\b')).toBe('"/tmp/a\\\\\\\\b"');
  });

  it('refuses a value that could start a new line in the file', () => {
    expect(desktopExecArgument('/tmp/a\nExec=evil')).toBeNull();
    expect(desktopExecArgument('/tmp/a\rb')).toBeNull();
    expect(desktopExecArgument('/tmp/a\u0000b')).toBeNull();
    expect(desktopExecArgument('')).toBeNull();
    expect(autostartFile(['/opt/postloom', 'x\ny'])).toBeNull();
  });

  it('writes one Exec line and nothing a path could add to', () => {
    const text = autostartFile(['/opt/Postloom/postloom', '--background']);
    expect(text?.split('\n')).toEqual([
      '[Desktop Entry]',
      'Type=Application',
      'Name=Postloom',
      'Comment=Opens Postloom at sign-in so scheduled sends can go out',
      'Exec="/opt/Postloom/postloom" "--background"',
      'Terminal=false',
      'X-GNOME-Autostart-enabled=true',
      '',
    ]);
  });
});

describe('quoting for a Windows command line', () => {
  it('leaves plain arguments alone and quotes those with spaces', () => {
    expect(windowsArgument('--background')).toBe('--background');
    expect(windowsArgument('C:\\Users\\Asha Kapoor\\postloom')).toBe(
      '"C:\\Users\\Asha Kapoor\\postloom"',
    );
  });

  it('escapes quotes, and backslashes that would swallow the closing quote', () => {
    expect(windowsArgument('a "b" c')).toBe('"a \\"b\\" c"');
    expect(windowsArgument('C:\\My Folder\\')).toBe('"C:\\My Folder\\\\"');
    expect(windowsArgument('')).toBe('""');
  });
});

describe('on Linux (AppImage and deb)', () => {
  it('is off until the person switches it on, and writes nothing before', async () => {
    const { control, system } = setUp();
    expect(await control.state()).toEqual(off);
    await control.reapply();
    expect(() => statSync(autostart())).toThrow();
    expect(system.sets).toEqual([]);
  });

  it('writes an autostart file that starts Postloom out of sight, and removes it again', async () => {
    const { control, system } = setUp();
    expect(await control.set(true)).toEqual(on);
    const text = readFileSync(autostart(), 'utf8');
    expect(text).toContain('Exec="/opt/Postloom/postloom" "--background"\n');
    // Readable by the person only as far as it must be: an ordinary file, not a program.
    expect(statSync(autostart()).mode & 0o777).toBe(0o644);
    expect(system.chosen).toBe('1.2.0');
    // Electron has no login items on Linux: it is never asked.
    expect(system.sets).toEqual([]);

    expect(await control.set(false)).toEqual(off);
    expect(() => statSync(autostart())).toThrow();
    expect(system.chosen).toBeNull();
    // Switching off twice is fine.
    expect(await control.set(false)).toEqual(off);
  });

  it('starts the AppImage itself, not its temporary mount', async () => {
    const appImage = join(home, 'My Apps', 'Postloom-1.2.0.AppImage');
    mkdirSync(join(home, 'My Apps'));
    writeFileSync(appImage, '');
    const { control } = setUp({
      execPath: '/tmp/.mount_PostloXyz/postloom',
      env: { APPIMAGE: appImage },
    });
    await control.set(true);
    expect(readFileSync(autostart(), 'utf8')).toContain(`Exec="${appImage}" "--background"\n`);
  });

  it('ignores an APPIMAGE that is not a real file, or not a full path', async () => {
    for (const APPIMAGE of [join(home, 'gone.AppImage'), 'relative.AppImage', home]) {
      const { control } = setUp({ env: { APPIMAGE } });
      await control.set(true);
      expect(readFileSync(autostart(), 'utf8')).toContain('Exec="/opt/Postloom/postloom"');
    }
  });

  it('follows XDG_CONFIG_HOME, but not a relative one', async () => {
    const config = join(home, 'cfg');
    const first = setUp({ env: { XDG_CONFIG_HOME: config } });
    await first.control.set(true);
    expect(statSync(join(config, 'autostart', 'postloom.desktop')).isFile()).toBe(true);
    await first.control.set(false);

    const second = setUp({ env: { XDG_CONFIG_HOME: 'cfg' } });
    await second.control.set(true);
    expect(statSync(autostart()).isFile()).toBe(true);
  });

  it('shows what the desktop will really do when the file was switched off there', async () => {
    const { control } = setUp();
    await control.set(true);
    for (const line of ['Hidden=true', 'X-GNOME-Autostart-enabled=false']) {
      writeFileSync(
        autostart(),
        `${autostartFile(['/opt/Postloom/postloom', '--background'])}${line}\n`,
      );
      expect(await control.state()).toEqual(off);
      // And it is not switched back on behind the person's back.
      await control.reapply();
      expect(readFileSync(autostart(), 'utf8')).toContain(line);
    }
  });

  it('rewrites the file at start-up when the AppImage moved, only if it was chosen', async () => {
    const before = join(home, 'Postloom.AppImage');
    const after = join(home, 'Apps.AppImage');
    writeFileSync(before, '');
    writeFileSync(after, '');
    const first = setUp({ env: { APPIMAGE: before } });
    await first.control.set(true);

    // Moved, and started again from the new place.
    const moved = setUp({ env: { APPIMAGE: after } });
    moved.system.chosen = '1.2.0';
    expect(await moved.control.state()).toEqual(on);
    await moved.control.reapply();
    expect(readFileSync(autostart(), 'utf8')).toContain(`Exec="${after}" "--background"`);

    // Someone else's file of the same name, never chosen here: left alone.
    writeFileSync(autostart(), '[Desktop Entry]\nExec=/usr/bin/other\n');
    const stranger = setUp({ env: { APPIMAGE: after } });
    await stranger.control.reapply();
    expect(readFileSync(autostart(), 'utf8')).toBe('[Desktop Entry]\nExec=/usr/bin/other\n');
  });

  it('writes nothing when the program path can not be written safely', async () => {
    const { control, system } = setUp({ execPath: '/opt/post\nloom' });
    expect(await control.set(true)).toEqual(off);
    expect(() => statSync(autostart())).toThrow();
    expect(system.chosen).toBeNull();
  });
});

describe('on Windows (installer)', () => {
  const windows = (overrides: Partial<SignInStartPorts> = {}) =>
    setUp({
      platform: 'win32',
      execPath: 'C:\\Users\\Asha Kapoor\\AppData\\Local\\Programs\\Postloom\\Postloom.exe',
      ...overrides,
    });

  it('adds a per-user entry that starts Postloom out of sight', async () => {
    const { control, system } = windows();
    expect(await control.state()).toEqual(off);
    expect(await control.set(true)).toEqual(on);
    expect(system.sets).toEqual([
      {
        openAtLogin: true,
        // In quotes, so the space in the path can't start some other program.
        path: '"C:\\Users\\Asha Kapoor\\AppData\\Local\\Programs\\Postloom\\Postloom.exe"',
        args: ['--background'],
      },
    ]);
    // The state is asked for the same program and arguments, or Windows would not match it.
    expect(system.gets.at(-1)).toEqual({
      path: '"C:\\Users\\Asha Kapoor\\AppData\\Local\\Programs\\Postloom\\Postloom.exe"',
      args: ['--background'],
    });
    expect(await control.set(false)).toEqual(off);
    expect(system.sets.at(-1)?.openAtLogin).toBe(false);
  });

  it('shows it as off when it was switched off in Task Manager', async () => {
    const { control, system } = windows();
    await control.set(true);
    system.login = { openAtLogin: true, executableWillLaunchAtLogin: false };
    expect(await control.state()).toEqual(off);
    // Not switched back on at start-up: the person switched it off.
    await control.reapply();
    expect(system.sets).toHaveLength(1);
  });

  it('quotes the app folder when run from source, so a space can not split it', async () => {
    const { control, system } = windows({
      packaged: false,
      allowFromSource: true,
      execPath: 'C:\\repo\\node_modules\\electron\\dist\\electron.exe',
      appPath: 'C:\\My Projects\\postloom\\apps\\desktop',
    });
    await control.set(true);
    expect(system.sets[0]?.path).toBe('"C:\\repo\\node_modules\\electron\\dist\\electron.exe"');
    expect(system.sets[0]?.args).toEqual([
      '"C:\\My Projects\\postloom\\apps\\desktop"',
      '--background',
    ]);
  });
});

describe('from the Microsoft Store', () => {
  it('registers nothing: the person switches it on in Windows Settings', async () => {
    const { control, system } = setUp({ platform: 'win32', store: true });
    expect(await control.state()).toEqual({ how: 'windowsSettings' });
    expect(await control.set(true)).toEqual({ how: 'windowsSettings' });
    await control.reapply();
    expect(system.sets).toEqual([]);
    expect(system.gets).toEqual([]);
    expect(system.chosen).toBeNull();

    await control.openSystemSettings();
    expect(system.opened).toEqual([WINDOWS_STARTUP_SETTINGS]);
  });
});

describe('on macOS', () => {
  const mac = (login: LoginItemState = { openAtLogin: false, status: 'not-registered' }) => {
    const made = setUp({ platform: 'darwin', execPath: '/Applications/Postloom.app' });
    made.system.login = login;
    return made;
  };

  it('adds a login item, with no path or arguments of its own', async () => {
    const { control, system } = mac();
    expect(await control.state()).toEqual(off);
    await control.set(true);
    expect(system.sets).toEqual([{ openAtLogin: true }]);
    expect(system.chosen).toBe('1.2.0');
  });

  it('goes by what macOS says, and tells when its approval is needed', async () => {
    const { control, system } = mac();
    system.login = { openAtLogin: true, status: 'enabled' };
    expect(await control.state()).toEqual(on);
    system.login = { openAtLogin: true, status: 'requires-approval' };
    expect(await control.state()).toEqual({ how: 'switch', on: false, needsApproval: true });
    system.login = { openAtLogin: true, status: 'not-found' };
    expect(await control.state()).toEqual(off);
    await control.openSystemSettings();
    expect(system.opened).toEqual([MAC_LOGIN_ITEMS_SETTINGS]);
  });

  it('goes by the older answer where macOS gives no status', async () => {
    const { control, system } = mac({ openAtLogin: true });
    expect(await control.state()).toEqual(on);
    system.login = { openAtLogin: false };
    expect(await control.state()).toEqual(off);
  });

  it('adds the item again after an update dropped it, once, and only if it was chosen', async () => {
    const { control, system } = mac();
    // Never chosen: nothing is registered at start-up.
    await control.reapply();
    expect(system.sets).toEqual([]);

    // Chosen in the last version; this version's new signature lost it.
    system.chosen = '1.1.0';
    await control.reapply();
    expect(system.sets).toEqual([{ openAtLogin: true }]);
    expect(system.chosen).toBe('1.2.0');

    // Switched off in System Settings within this version: left off.
    system.login = { openAtLogin: false, status: 'not-registered' };
    await control.reapply();
    expect(system.sets).toHaveLength(1);
  });

  it('leaves a login item that survived the update alone', async () => {
    const { control, system } = mac({ openAtLogin: true, status: 'enabled' });
    system.chosen = '1.1.0';
    await control.reapply();
    expect(system.sets).toEqual([]);
    expect(system.chosen).toBe('1.2.0');
  });
});

describe('run from source', () => {
  it.each(['win32', 'darwin', 'linux'] as const)('is not offered on %s', async (platform) => {
    const { control, system } = setUp({ platform, packaged: false });
    expect(await control.state()).toEqual({ how: 'unavailable' });
    expect(await control.set(true)).toEqual({ how: 'unavailable' });
    await control.reapply();
    expect(system.sets).toEqual([]);
    expect(() => statSync(autostart())).toThrow();
  });

  it('passes the app folder when a test allows it', async () => {
    const { control } = setUp({ packaged: false, allowFromSource: true });
    await control.set(true);
    expect(readFileSync(autostart(), 'utf8')).toContain(
      'Exec="/opt/Postloom/postloom" "/src/postloom/apps/desktop" "--background"\n',
    );
  });

  it('has a stand-in that offers nothing', async () => {
    expect(await noSignInStart.state()).toEqual({ how: 'unavailable' });
    expect(await noSignInStart.set(true)).toEqual({ how: 'unavailable' });
    await noSignInStart.reapply();
    await noSignInStart.openSystemSettings();
  });
});

describe('opening the system settings', () => {
  it('has nowhere to go on Linux', async () => {
    const { control, system } = setUp();
    await control.openSystemSettings();
    expect(system.opened).toEqual([]);
    expect(vi.isMockFunction(system.opened)).toBe(false);
  });
});
