import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env, execPath } from 'node:process';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/api-break.ts', import.meta.url));
let directory = '';

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'alsoasked-apibreak-'));
  git('init', '-q');
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function git(...args: string[]): void {
  const done = spawnSync('git', args, { cwd: directory, encoding: 'utf8' });
  if (done.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${done.stderr}`);
  }
}

function writeReports(lines: readonly string[], testing: readonly string[] = lines): void {
  mkdirSync(join(directory, 'etc'), { recursive: true });
  writeFileSync(join(directory, 'etc/alsoasked.api.md'), `${lines.join('\n')}\n`);
  writeFileSync(join(directory, 'etc/alsoasked-testing.api.md'), `${testing.join('\n')}\n`);
}

function commit(message: string): void {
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
    message,
  );
}

/** Commits both API reports and tags the commit. */
function release(tag: string, lines: readonly string[], testing: readonly string[] = lines): void {
  writeReports(lines, testing);
  commit(tag);
  git('tag', tag);
}

function check(tag?: string): { readonly status: number | null; readonly out: string } {
  const args = [script, ...(tag === undefined ? [] : ['--tag', tag])];
  const done = spawnSync(execPath, args, {
    cwd: directory,
    encoding: 'utf8',
    env: {
      ...env,
      NODE_OPTIONS: [env['NODE_OPTIONS'], '--experimental-strip-types'].filter(Boolean).join(' '),
    },
  });
  return { status: done.status, out: done.stdout };
}

describe('the API-break check', () => {
  it('compares a patch with the stable release, not with its release candidate', () => {
    release('v1.0.0-rc.1', ['export a', 'export b']);
    release('v1.0.0', ['export a', 'export b']);
    release('v1.0.1', ['export a']);
    const result = check('v1.0.1');
    expect(result.out).toContain('since v1.0.0 (gating)');
    expect(result.status).toBe(1);
  });

  it('ignores tags newer than the release', () => {
    release('v1.0.0', ['export a', 'export b']);
    release('v1.0.1', ['export a']);
    release('v1.1.0', ['export a', 'export b', 'export c']);
    const patch = check('v1.0.2');
    expect(patch.out).toContain('since v1.0.1 (gating)');
    expect(patch.status).toBe(0);
  });

  it('reports only when the previous baseline is a pre-release', () => {
    release('v1.0.0', ['export a', 'export b']);
    release('v1.0.1-rc.1', ['export a', 'export b']);
    release('v1.0.1', ['export a']);
    const result = check('v1.0.1');
    expect(result.out).toContain('since v1.0.1-rc.1 (report only)');
    expect(result.out).toContain('etc/alsoasked.api.md: export b');
    expect(result.status).toBe(0);
  });

  it('gates a pre-release release against the stable baseline', () => {
    release('v1.0.0', ['export a', 'export b']);
    release('v1.0.1-rc.1', ['export a']);
    const result = check('v1.0.1-rc.1');
    expect(result.out).toContain('since v1.0.0 (gating)');
    expect(result.status).toBe(1);
  });

  it('never fails a major release', () => {
    release('v1.0.0', ['export a', 'export b']);
    release('v2.0.0', ['export a']);
    const result = check('v2.0.0');
    expect(result.out).toContain('major release, report only');
    expect(result.status).toBe(0);
  });

  it('says there is nothing to compare when no previous release tag exists', () => {
    writeReports(['export a']);
    commit('initial');
    const result = check('v1.0.0');
    expect(result.out).toContain('no previous release tag; nothing to compare');
    expect(result.status).toBe(0);
  });

  it('checks the testing API report as well as the main one', () => {
    release('v1.0.0', ['export a', 'export a2'], ['export t', 'export t2']);
    release('v1.0.1', ['export a', 'export a2'], ['export t']);
    const result = check('v1.0.1');
    expect(result.out).toContain('etc/alsoasked-testing.api.md: export t2');
    expect(result.status).toBe(1);
  });

  it('compares HEAD with the highest tag when --tag is omitted', () => {
    release('v1.0.0', ['export a', 'export b']);
    writeReports(['export a']);
    commit('work in progress');
    const result = check();
    expect(result.out).toContain('since v1.0.0 (gating)');
    expect(result.status).toBe(1);
  });
});
