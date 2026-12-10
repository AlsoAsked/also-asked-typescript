/**
 * Compares the API report of the build (`etc/*.api.md`) with the one at the previous release tag and lists the
 * lines that were removed or changed (the API-break check of the built artefact).
 *
 * Usage: node scripts/api-break.ts [--tag vX.Y.Z]
 *
 * The previous tag is the highest release below `--tag` by SemVer (a pre-release sorts below its release; with no
 * `--tag`, the highest tag). The check is report-only until that baseline is a stable release (`v1.0.0` or later),
 * and a major release never fails it, because a major version may break the API. Otherwise a removed or changed
 * line fails it. With no previous tag there is nothing to compare, and it says so.
 */
import { execFileSync } from 'node:child_process';
import { argv, exit, stdout } from 'node:process';
import { parseArgs } from 'node:util';

const REPORTS = ['etc/alsoasked.api.md', 'etc/alsoasked-testing.api.md'];
const VERSION = /^v(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/u;

interface Version {
  readonly tag: string;
  readonly parts: readonly [number, number, number];
  readonly pre: string | undefined;
}

function parse(tag: string): Version | undefined {
  const match = VERSION.exec(tag);
  if (match === null) {
    return undefined;
  }
  return {
    tag,
    parts: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4],
  };
}

/** Negative when `left` is the lower version; a pre-release is lower than its release. */
function compare(left: Version, right: Version): number {
  for (let index = 0; index < 3; index += 1) {
    const difference = (left.parts[index] ?? 0) - (right.parts[index] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  if (left.pre === right.pre) {
    return 0;
  }
  if (left.pre === undefined) {
    return 1;
  }
  if (right.pre === undefined) {
    return -1;
  }
  return left.pre.localeCompare(right.pre, 'en', { numeric: true });
}

function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

const { values: flags } = parseArgs({ args: argv.slice(2), options: { tag: { type: 'string' } } });
const currentTag = flags.tag;
const current = currentTag === undefined ? undefined : parse(currentTag);
const below = git('tag', '--list', 'v*')
  .split('\n')
  .map(parse)
  .filter((version): version is Version => version !== undefined)
  .filter((version) => current === undefined || compare(version, current) < 0)
  .sort(compare);
const previous = below.at(-1);
if (previous === undefined) {
  stdout.write('no previous release tag; nothing to compare\n');
  exit(0);
}

const removed: string[] = [];
for (const report of REPORTS) {
  let before: string;
  try {
    before = git('show', `${previous.tag}:${report}`);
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

const stableBaseline = previous.pre === undefined && previous.parts[0] >= 1;
const majorBump = current !== undefined && current.parts[0] > previous.parts[0];
const gating = stableBaseline && !majorBump;
const mode = gating ? 'gating' : majorBump ? 'major release, report only' : 'report only';
stdout.write(
  `${String(removed.length)} API report lines changed or removed since ${previous.tag} (${mode})\n`,
);
for (const line of removed) {
  stdout.write(`  ${line}\n`);
}
exit(gating && removed.length > 0 ? 1 : 0);
