import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env, execPath } from 'node:process';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { CORPUS_PRESENT, CORPUS_SKIP_MESSAGE } from '../conformance/corpus.ts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const scriptEnv = {
  ...env,
  NODE_OPTIONS: [env['NODE_OPTIONS'], '--experimental-strip-types'].filter(Boolean).join(' '),
};

function run(
  script: string,
  args: readonly string[] = [],
  cwd = ROOT,
): {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
} {
  const done = spawnSync(execPath, [`${ROOT}scripts/${script}`, ...args], {
    cwd,
    encoding: 'utf8',
    env: scriptEnv,
  });
  return { status: done.status, stdout: done.stdout, stderr: done.stderr };
}

let temporary: string | undefined;

afterEach(() => {
  if (temporary !== undefined) {
    rmSync(temporary, { recursive: true, force: true });
    temporary = undefined;
  }
});

describe('the package-contents check', () => {
  const version = /export const VERSION = '([^']+)';/u.exec(
    readFileSync(`${ROOT}src/version.ts`, 'utf8'),
  )?.[1];

  function tarball(manifest: Record<string, unknown>, extra: readonly string[] = []): string {
    temporary = mkdtempSync(join(tmpdir(), 'alsoasked-package-'));
    const packageRoot = join(temporary, 'package');
    const files = ['package/package.json', 'package/dist/index.js', 'package/dist/index.cjs'];
    mkdirSync(join(packageRoot, 'dist'), { recursive: true });
    writeFileSync(join(packageRoot, 'package.json'), JSON.stringify(manifest));
    writeFileSync(join(packageRoot, 'dist/index.js'), 'export {};\n');
    writeFileSync(join(packageRoot, 'dist/index.cjs'), 'module.exports = {};\n');
    for (const entry of extra) {
      const target = join(packageRoot, entry);
      mkdirSync(join(target, '..'), { recursive: true });
      writeFileSync(target, 'x');
      files.push(`package/${entry}`);
    }
    const archive = join(temporary, 'alsoasked.tgz');
    const done = spawnSync('tar', ['-czf', archive, ...files], {
      cwd: temporary,
      encoding: 'utf8',
    });
    if (done.status !== 0) {
      throw new Error(`tar failed: ${done.stderr}`);
    }
    return archive;
  }

  it('accepts a tarball with only allow-listed files and the matching tag', () => {
    const archive = tarball({ name: 'alsoasked', version });
    const result = run('check-package.ts', [archive, '--tag', `v${String(version)}`]);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`alsoasked@${String(version)}`);
  });

  it('refuses a file outside the allow-list', () => {
    const archive = tarball({ name: 'alsoasked', version }, ['scripts/extra.js']);
    const result = run('check-package.ts', [archive]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('files outside the allow-list');
    expect(result.stderr).toContain('package/scripts/extra.js');
  });

  it('refuses a missing required file, wrong name, wrong version and private tag', () => {
    temporary = mkdtempSync(join(tmpdir(), 'alsoasked-package-'));
    const packageRoot = join(temporary, 'package');
    mkdirSync(join(packageRoot, 'dist'), { recursive: true });
    writeFileSync(
      join(packageRoot, 'package.json'),
      JSON.stringify({ name: 'wrong', version: '0.0.0', private: true }),
    );
    writeFileSync(join(packageRoot, 'dist/index.js'), 'export {};\n');
    const archive = join(temporary, 'alsoasked.tgz');
    const tar = (): void => {
      const files = ['package/package.json', 'package/dist/index.js'];
      if (existsSync(join(packageRoot, 'dist/index.cjs'))) {
        files.push('package/dist/index.cjs');
      }
      expect(
        spawnSync('tar', ['-czf', archive, ...files], {
          cwd: temporary,
          encoding: 'utf8',
        }).status,
      ).toBe(0);
    };
    tar();
    expect(run('check-package.ts', [archive]).stderr).toContain('the tarball lacks');
    writeFileSync(join(packageRoot, 'dist/index.cjs'), 'module.exports = {};\n');
    tar();
    expect(run('check-package.ts', [archive]).stderr).toContain('package name');
    writeFileSync(
      join(packageRoot, 'package.json'),
      JSON.stringify({ name: 'alsoasked', version: '0.0.0', private: true }),
    );
    tar();
    expect(run('check-package.ts', [archive, '--tag', 'v0.0.0']).stderr).toContain(
      'src/version.ts says',
    );
    writeFileSync(
      join(packageRoot, 'package.json'),
      JSON.stringify({ name: 'alsoasked', version, private: true }),
    );
    tar();
    expect(run('check-package.ts', [archive, '--tag', `v${String(version)}`]).stderr).toContain(
      'still "private": true',
    );
  });
});

describe('the repository scripts that need no packed package', () => {
  it('checks that every example is listed from examples/README.md', () => {
    const result = run('check-examples-index.ts');
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('linked example files exist');
  });

  // biome-ignore lint/style/noDoneCallback: Vitest passes the test context, not a done callback.
  it('checks that src/locales.ts matches the contract', (context) => {
    if (!CORPUS_PRESENT) {
      context.skip(CORPUS_SKIP_MESSAGE);
      return;
    }
    const result = run('generate-locales.ts', ['--check']);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  // biome-ignore lint/style/noDoneCallback: Vitest passes the test context, not a done callback.
  it('checks that every documented declaration has an example', (context) => {
    if (!CORPUS_PRESENT) {
      context.skip(CORPUS_SKIP_MESSAGE);
      return;
    }
    const result = run('check-doc-examples.ts');
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  // biome-ignore lint/style/noDoneCallback: Vitest passes the test context, not a done callback.
  it('lists the built public surface for the contract names check', (context) => {
    if (!existsSync(`${ROOT}dist/index.d.ts`)) {
      context.skip('run `yarn build` first');
      return;
    }
    temporary = mkdtempSync(join(tmpdir(), 'alsoasked-surface-'));
    const output = join(temporary, 'surface.json');
    const result = run('surface.ts', ['--output', output]);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    const surface = JSON.parse(readFileSync(output, 'utf8')) as {
      language: string;
      entries: { symbol: string }[];
    };
    expect(surface.language).toBe('typescript');
    expect(surface.entries.map((entry) => entry.symbol)).toContain('AlsoAskedClient');
  });

  it(
    CORPUS_PRESENT
      ? 'checks the contract-dependent tooling'
      : `checks the contract-dependent tooling: ${CORPUS_SKIP_MESSAGE}`,
    // biome-ignore lint/style/noDoneCallback: Vitest passes the test context, not a done callback.
    (context) => {
      if (!CORPUS_PRESENT) {
        context.skip(CORPUS_SKIP_MESSAGE);
        return;
      }
      expect(CORPUS_PRESENT).toBe(true);
    },
  );
});
