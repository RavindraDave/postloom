// Fails if a built Microsoft Store package would start Postloom at sign-in
// without being asked, or still carries electron-builder's template task
// (ADR 0009, section 8). Run after packaging on Windows:
//   node scripts/check-appx-manifest.mjs apps/desktop/release
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { startupTaskProblems } from '../apps/desktop/scripts/appx-manifest.mjs';

const dir = process.argv[2] ?? 'apps/desktop/release';
const packages = readdirSync(dir).filter((name) => /\.(appx|msix)$/.test(name));
if (packages.length === 0) {
  console.error(`No Store package found in ${dir}`);
  process.exit(1);
}
let wrong = false;
for (const name of packages) {
  // A Store package is a zip file; the tar that comes with Windows 10 and later reads it.
  const manifest = execFileSync('tar', ['-xOf', join(dir, name), 'AppxManifest.xml'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  const problems = startupTaskProblems(manifest);
  wrong ||= problems.length > 0;
  process.stdout.write(
    problems.length === 0
      ? `OK   ${name}: one startup task, Postloom's own, switched off until the person turns it on\n`
      : `FAIL ${name}:\n${problems.map((problem) => `  - ${problem}`).join('\n')}\n`,
  );
}
process.exit(wrong ? 1 : 0);
