import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { STARTUP_TASK_ID, startupTaskProblems } from '../../scripts/appx-manifest.mjs';

/**
 * The Microsoft Store package can't be built on every machine (it needs
 * Windows), so this writes the manifest with electron-builder's own code,
 * from Postloom's real packaging settings, and checks what it says about
 * starting at sign-in. The built package itself is checked on Windows by
 * scripts/check-appx-manifest.mjs.
 */
const appDir = join(import.meta.dirname, '../..');
// electron-builder's parts are its own dependencies, not ours: reach them through it.
const fromBuilder = createRequire(createRequire(import.meta.url).resolve('electron-builder'));
const fromBuilderLib = createRequire(fromBuilder.resolve('app-builder-lib'));
const { default: AppXTarget } = fromBuilder('app-builder-lib/out/targets/AppxTarget') as {
  default: { prototype: { writeManifest: WriteManifest } };
};
const yaml = fromBuilderLib('js-yaml') as { load: (text: string) => unknown };

type WriteManifest = (
  outFile: string,
  arch: number,
  publisher: string,
  userAssets: string[],
) => Promise<void>;

interface BuilderConfig {
  productName: string;
  executableName: string;
  appx: Record<string, unknown> & { publisher: string };
}

const config = yaml.load(
  readFileSync(join(appDir, 'electron-builder.yml'), 'utf8'),
) as BuilderConfig;
const out = mkdtempSync(join(tmpdir(), 'postloom-appx-'));
afterAll(() => {
  rmSync(out, { recursive: true, force: true });
});

/** The manifest electron-builder writes for these Store settings. */
async function manifestFor(appx: Record<string, unknown>, dependencies = {}): Promise<string> {
  const target = Object.create(AppXTarget.prototype) as {
    writeManifest: WriteManifest;
    options: unknown;
    packager: unknown;
  };
  target.options = appx;
  target.packager = {
    appInfo: {
      // The program is named by `executableName`, as in electron-builder's AppInfo.
      productFilename: config.executableName,
      productName: config.productName,
      companyName: 'R2DSolutions',
      description: 'Send beautiful, personalized emails from a spreadsheet.',
      name: 'postloom',
      getVersionInWeirdWindowsForm: () => '1.0.0.0',
    },
    config: {},
    platformSpecificBuildOptions: {},
    info: { appDir, metadata: { dependencies } },
    getResource: () => Promise.resolve(null),
  };
  const file = join(out, `AppxManifest-${String(Math.random()).slice(2)}.xml`);
  // 1 is x64 in electron-builder's list of processor kinds.
  await target.writeManifest(file, 1, config.appx.publisher, []);
  return readFileSync(file, 'utf8');
}

describe('the Microsoft Store package and starting at sign-in', () => {
  it('has Postloom’s own startup task, switched off until the person turns it on', async () => {
    const manifest = await manifestFor(config.appx);
    expect(startupTaskProblems(manifest)).toEqual([]);
    expect(manifest).toContain(`TaskId="${STARTUP_TASK_ID}" Enabled="false"`);
    expect(manifest).not.toContain('SlackStartup');
    expect(manifest).not.toContain('Enabled="true"');
    // It starts the same program as the app itself, inside the <Extensions> of the app.
    expect(manifest).toMatch(
      /<Application Id="Postloom" Executable="app\\postloom\.exe"[\s\S]*<Extensions>[\s\S]*Category="windows\.startupTask" Executable="app\\postloom\.exe"[\s\S]*<\/Extensions>\s*<\/Application>/,
    );
  });

  it('keeps electron-builder’s own extension switched off in the settings', () => {
    expect(config.appx['addAutoLaunchExtension']).toBe(false);
    expect(config.appx['customExtensionsPath']).toBe('resources/store-startup-task.xml');
  });

  it('would be caught if the template task came back', async () => {
    // What electron-builder adds by itself when asked to, or when a helper package is installed.
    const asked = await manifestFor({ ...config.appx, addAutoLaunchExtension: true });
    expect(startupTaskProblems(asked)).toEqual([
      'The manifest has electron-builder\'s template task "SlackStartup".',
      'Expected exactly one startup task, found 2 (in 2 startup extensions).',
    ]);
    const bare = {
      ...config.appx,
      addAutoLaunchExtension: undefined,
      customExtensionsPath: undefined,
    };
    const helper = await manifestFor(bare, { 'electron-winstore-auto-launch': '5.0.0' });
    expect(startupTaskProblems(helper)).toEqual([
      'The manifest has electron-builder\'s template task "SlackStartup".',
      'The startup task is "SlackStartup", not "PostloomStartup".',
      'The startup task has Enabled="true": Postloom would start at sign-in without being asked.',
    ]);
  });

  it('would be caught with no task, a wrong program, or a task switched on', async () => {
    const none = { ...config.appx, customExtensionsPath: undefined };
    expect(startupTaskProblems(await manifestFor(none))).toEqual([
      'Expected exactly one startup task, found 0 (in 0 startup extensions).',
    ]);
    const good = await manifestFor(config.appx);
    expect(startupTaskProblems(good.replace('" Enabled="false"', '" Enabled="true"'))).toEqual([
      'The startup task has Enabled="true": Postloom would start at sign-in without being asked.',
    ]);
    expect(
      startupTaskProblems(
        good.replace(
          'Category="windows.startupTask" Executable="app\\postloom.exe"',
          'Category="windows.startupTask" Executable="app\\other.exe"',
        ),
      ),
    ).toEqual(['The startup task starts "app\\other.exe", but the app is "app\\postloom.exe".']);
    expect(
      startupTaskProblems(good.replace('DisplayName="Postloom" />', 'DisplayName="Slack" />')),
    ).toEqual(['The startup task is shown as "Slack", not "Postloom".']);
    expect(
      startupTaskProblems(
        good.replace(
          /(windows\.startupTask" Executable="app\\postloom\.exe") EntryPoint="Windows\.FullTrustApplication"/,
          '$1 EntryPoint="Other"',
        ),
      ),
    ).toEqual(['The startup task does not start as a full-trust desktop app.']);
  });

  it('refuses a manifest with a comment that is never closed', () => {
    expect(startupTaskProblems('<Package><!-- a --><!-- b </Package>')).toEqual([
      'The manifest has a comment that is never closed.',
    ]);
  });

  it('is not fooled by a task that only appears in a comment', () => {
    expect(
      startupTaskProblems(
        '<Package><!-- <desktop:StartupTask TaskId="PostloomStartup" Enabled="false" /> --></Package>',
      ),
    ).toEqual(['Expected exactly one startup task, found 0 (in 0 startup extensions).']);
  });
});
