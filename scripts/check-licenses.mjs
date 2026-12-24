#!/usr/bin/env node
// Fails if any dependency uses a licence outside the allowlist (PLAN.md §10.5).
// Works on private repositories, unlike GitHub's dependency review.
// All dependencies are checked, not only production ones: UI libraries are
// dev dependencies but end up bundled inside the app.
import { execFileSync } from 'node:child_process';

const ALLOWED = new Set([
  '0BSD',
  'Apache-2.0',
  'BlueOak-1.0.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'CC-BY-4.0',
  'CC0-1.0',
  'ISC',
  'MIT',
  'MIT-0',
  'MPL-2.0',
  'OFL-1.1',
  'Python-2.0',
  'Unlicense',
  'WTFPL',
  'Zlib',
]);

/**
 * Packages whose package.json names a licence loosely, checked by reading
 * their LICENSE file. Name → the licence that file actually is.
 */
const REVIEWED = new Map([
  // Used by mammoth (Word import). package.json says "BSD"; LICENSE is BSD-2-Clause.
  ['duck', 'BSD-2-Clause'],
]);

/**
 * Reads an SPDX expression: OR needs one side, AND needs both and binds
 * tighter, and brackets group. "MIT (http://…)" is read as "MIT". Anything
 * that can't be read is refused.
 */
export function isAllowed(expression) {
  const tokens = expression.replace(/\s*\(https?:[^)]*\)/g, '').match(/[()]|[^\s()]+/g) ?? [];
  let at = 0;
  const isWord = (word) => tokens[at]?.toUpperCase() === word;
  const either = () => {
    let ok = both();
    while (isWord('OR')) {
      at += 1;
      // Always read the other side, so the position stays right.
      ok = both() || ok;
    }
    return ok;
  };
  const both = () => {
    let ok = one();
    while (isWord('AND')) {
      at += 1;
      ok = one() && ok;
    }
    return ok;
  };
  const one = () => {
    if (tokens[at] !== '(') {
      at += 1;
      return ALLOWED.has(tokens[at - 1]);
    }
    at += 1;
    const ok = either();
    if (tokens[at] !== ')') return false;
    at += 1;
    return ok;
  };
  return either() && at === tokens.length;
}

for (const [expression, expected] of [
  ['MIT (http://example.com/licence)', true],
  ['(MIT OR GPL-3.0-only)', true],
  ['(MIT OR ISC) AND GPL-3.0-only', false],
  ['MIT OR ISC AND GPL-3.0-only', true],
  ['(MIT AND GPL-3.0-only) OR GPL-2.0-only', false],
  ['(MIT', false],
  ['Custom licence', false],
]) {
  if (isAllowed(expression) !== expected) {
    throw new Error(`The licence check reads "${expression}" wrongly`);
  }
}

const output = execFileSync('pnpm', ['licenses', 'list', '--json'], {
  encoding: 'utf8',
  shell: process.platform === 'win32',
  maxBuffer: 64 * 1024 * 1024,
});
const byLicense = JSON.parse(output);
const problems = Object.entries(byLicense)
  .filter(([license]) => !isAllowed(license))
  .flatMap(([license, packages]) =>
    packages
      .filter((p) => !isAllowed(REVIEWED.get(p.name) ?? ''))
      .map((p) => `${p.name}@${p.versions.join(',')}: ${license}`),
  );

if (problems.length > 0) {
  console.error('Dependencies with licences outside the allowlist:\n  ' + problems.join('\n  '));
  process.exit(1);
}
console.log(`Licences OK (${Object.keys(byLicense).length} licence types checked).`);
