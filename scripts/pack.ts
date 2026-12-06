/**
 * Packs the package into .cache/package/alsoasked.tgz with the repo's Yarn, the tarball the packaging test,
 * the consumer fixtures and the examples install. Nothing is published.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { execPath } from 'node:process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const yarn = `${root}.yarn/releases/yarn-4.19.0.cjs`;
mkdirSync(`${root}.cache/package`, { recursive: true });
execFileSync(execPath, [yarn, 'pack', '--out', `${root}.cache/package/alsoasked.tgz`], {
  cwd: root,
  stdio: 'inherit',
});
