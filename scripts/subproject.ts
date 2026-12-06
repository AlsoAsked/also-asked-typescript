/**
 * Installs a nested project (examples/, tests/consumer/, tests/package/) from its own lockfile, then unpacks the
 * packed SDK tarball into its node_modules, so it uses the package exactly as npm would install it.
 *
 * Usage: node scripts/subproject.ts <dir> [<script>] [--update-lockfile]
 *
 * With a script name it then runs `yarn run <script>` there. `--update-lockfile` installs without
 * `--immutable`, to change a nested lockfile on purpose.
 *
 * The SDK isn't a dependency in the nested manifests, because a tarball dependency's checksum changes on every
 * build and would break `--immutable`. Run `node scripts/pack.ts` first.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { argv, execPath } from 'node:process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const [dir, script] = argv.slice(2).filter((arg) => !arg.startsWith('--'));
if (dir === undefined) {
  throw new Error('usage: node scripts/subproject.ts <dir>');
}
const project = `${root}${dir}`;
const tarball = `${root}.cache/package/alsoasked.tgz`;
if (!existsSync(tarball)) {
  throw new Error(`${tarball} doesn't exist; run \`node scripts/pack.ts\` first`);
}

const install = ['install'];
if (!argv.includes('--update-lockfile')) {
  install.push('--immutable');
}
execFileSync(execPath, [`${root}.yarn/releases/yarn-4.19.0.cjs`, ...install], {
  cwd: project,
  stdio: 'inherit',
});

const target = `${project}/node_modules/alsoasked`;
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
execFileSync('tar', ['-xzf', tarball, '-C', target, '--strip-components=1'], { stdio: 'inherit' });

if (script !== undefined) {
  execFileSync(execPath, [`${root}.yarn/releases/yarn-4.19.0.cjs`, 'run', script], {
    cwd: project,
    stdio: 'inherit',
  });
}
