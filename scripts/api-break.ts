/**
 * Compares the API report of the build (`etc/*.api.md`) with the one at the previous release tag and lists the
 * lines that were removed or changed (plan sections 4.1 and 4.3, the API-break check of the built artefact).
 *
 * Usage: node scripts/api-break.ts [--tag vX.Y.Z]
 *
 * The report of the build is the committed one: `yarn api` fails CI when the build doesn't match it. The check is
 * report-only until a stable release tag (`v1.0.0` or later, no pre-release suffix) is the baseline; from then on a
 * removed or changed line fails it. With no previous tag there is nothing to compare, and it says so.
 */
import { execFileSync } from 'node:child_process';
import { argv, exit, stdout } from 'node:process';

const REPORTS = ['etc/alsoasked.api.md', 'etc/alsoasked-testing.api.md'];
const STABLE = /^v([1-9]\d*)\.\d+\.\d+$/u;

function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

const tagIndex = argv.indexOf('--tag');
const current = tagIndex === -1 ? undefined : argv[tagIndex + 1];
const tags = git('tag', '--list', 'v*', '--sort=-version:refname')
  .split('\n')
  .filter((tag) => tag !== '' && tag !== current);
const previous = tags[0];
if (previous === undefined) {
  stdout.write('no previous release tag; nothing to compare\n');
  exit(0);
}

const removed: string[] = [];
for (const report of REPORTS) {
  let before: string;
  try {
    before = git('show', `${previous}:${report}`);
  } catch {
    continue;
  }
  const after = new Set(git('show', `HEAD:${report}`).split('\n'));
  for (const line of before.split('\n')) {
    if (line.trim() !== '' && !line.trimStart().startsWith('//') && !after.has(line)) {
      removed.push(`${report}: ${line.trim()}`);
    }
  }
}

const gating = STABLE.test(previous);
stdout.write(
  `${String(removed.length)} API report lines changed or removed since ${previous} (${gating ? 'gating' : 'report only'})\n`,
);
for (const line of removed) {
  stdout.write(`  ${line}\n`);
}
exit(gating && removed.length > 0 ? 1 : 0);
