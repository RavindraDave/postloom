// What the Microsoft Store package's manifest must say about starting at
// sign-in (ADR 0009, section 8). Used by scripts/check-appx-manifest.mjs on
// the built package, and by the unit test on the manifest electron-builder
// would write.

/** The name of Postloom's startup task, as Windows Settings > Apps > Startup knows it. */
export const STARTUP_TASK_ID = 'PostloomStartup';

const attribute = (tag, name) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`).exec(tag)?.[1];

/** The manifest without its comments; null when one is never closed. */
function withoutComments(xml) {
  let kept = '';
  let at = 0;
  for (;;) {
    const start = xml.indexOf('<!--', at);
    if (start === -1) return kept + xml.slice(at);
    const end = xml.indexOf('-->', start + 4);
    if (end === -1) return null;
    // A space, so what stood on either side can't join into something new.
    kept += `${xml.slice(at, start)} `;
    at = end + 3;
  }
}

/**
 * Everything wrong with the manifest's startup task; an empty list means it
 * is right: exactly one task, Postloom's own, for the app's own program, and
 * switched off until the person switches it on.
 */
export function startupTaskProblems(xml) {
  const problems = [];
  // Comments are not part of the manifest.
  const manifest = withoutComments(xml);
  if (manifest === null) return ['The manifest has a comment that is never closed.'];
  if (/SlackStartup/.test(manifest)) {
    problems.push('The manifest has electron-builder\'s template task "SlackStartup".');
  }
  const tasks = manifest.match(/<desktop:StartupTask\b[^>]*>/g) ?? [];
  const extensions =
    manifest.match(/<desktop:Extension\b[^>]*Category\s*=\s*["']windows\.startupTask["'][^>]*>/g) ??
    [];
  if (tasks.length !== 1 || extensions.length !== 1) {
    problems.push(
      `Expected exactly one startup task, found ${String(tasks.length)} (in ${String(extensions.length)} startup extensions).`,
    );
    return problems;
  }
  const [task] = tasks;
  const [extension] = extensions;
  if (attribute(task, 'TaskId') !== STARTUP_TASK_ID) {
    problems.push(`The startup task is "${attribute(task, 'TaskId')}", not "${STARTUP_TASK_ID}".`);
  }
  if (attribute(task, 'Enabled') !== 'false') {
    problems.push(
      `The startup task has Enabled="${attribute(task, 'Enabled')}": Postloom would start at sign-in without being asked.`,
    );
  }
  if (attribute(task, 'DisplayName') !== 'Postloom') {
    problems.push(
      `The startup task is shown as "${attribute(task, 'DisplayName')}", not "Postloom".`,
    );
  }
  const application = /<Application\b[^>]*>/.exec(manifest)?.[0] ?? '';
  const program = attribute(application, 'Executable');
  if (!program || attribute(extension, 'Executable') !== program) {
    problems.push(
      `The startup task starts "${attribute(extension, 'Executable')}", but the app is "${program}".`,
    );
  }
  if (attribute(extension, 'EntryPoint') !== 'Windows.FullTrustApplication') {
    problems.push('The startup task does not start as a full-trust desktop app.');
  }
  return problems;
}
