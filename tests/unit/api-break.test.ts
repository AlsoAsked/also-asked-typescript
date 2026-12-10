import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execPath } from 'node:process';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/api-break.ts', import.meta.url));
const directory = mkdtempSync(join(tmpdir(), 'alsoasked-apibreak-'));
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

function git(...args: string[]): void {
  const done = spawnSync('git', args, { cwd: directory, encoding: 'utf8' });
  if (done.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${done.stderr}`);
  }
}

/** Commits an API report holding these lines and tags it. */
function release(tag: string, lines: readonly string[]): void {
  mkdirSync(join(directory, 'etc'), { recursive: true });
  writeFileSync(join(directory, 'etc/alsoasked.api.md'), `${lines.join('\n')}\n`);
  git('add', '-A');
  git(
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.com',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    tag,
  );
  git('tag', tag);
}

function check(tag: string): { readonly status: number | null; readonly out: string } {
  const done = spawnSync(execPath, [script, '--tag', tag], { cwd: directory, encoding: 'utf8' });
  return { status: done.status, out: done.stdout };
}

describe('the API-break check', () => {
  it('compares a patch with the stable release, not with its release candidate', () => {
    git('init', '-q');
    release('v1.0.0-rc.1', ['export a', 'export b']);
    release('v1.0.0', ['export a', 'export b']);
    release('v1.0.1', ['export a']);
    const result = check('v1.0.1');
    expect(result.out).toContain('since v1.0.0 (gating)');
    expect(result.status).toBe(1);
  });

  it('ignores tags newer than the release, and reports only for a pre-release baseline', () => {
    release('v1.1.0', ['export a', 'export b', 'export c']);
    const patch = check('v1.0.2');
    expect(patch.out).toContain('since v1.0.1');
    expect(patch.status).toBe(0);
  });

  it('never fails a major release', () => {
    release('v2.0.0', ['export a']);
    const result = check('v2.0.0');
    expect(result.out).toContain('major release, report only');
    expect(result.status).toBe(0);
  });
});
