/**
 * Checks the packed tarball's contents against an allow-list, and its version against the version constant and,
 * with `--tag`, the release tag (plan section 4.3, the package-contents check).
 *
 * Usage: node scripts/check-package.ts <tarball> [--tag vX.Y.Z[-beta.N]]
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { argv, stdout } from 'node:process';
import { fileURLToPath } from 'node:url';

const allowed = [
  /^package\/(CHANGELOG\.md|LICENSE|README\.md|package\.json|testing\/package\.json)$/u,
  /^package\/dist\/[\w.-]+\.(?:js|cjs|d\.ts|d\.cts)$/u,
];

const args = argv.slice(2);
const tarball = args.find(
  (arg) => !arg.startsWith('--') && arg !== args[args.indexOf('--tag') + 1],
);
if (tarball === undefined) {
  throw new Error('usage: node scripts/check-package.ts <tarball> [--tag vX.Y.Z]');
}
const tagIndex = args.indexOf('--tag');
const tag = tagIndex === -1 ? undefined : args[tagIndex + 1];

const entries = execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8' })
  .split('\n')
  .filter((entry) => entry !== '');
const unlisted = entries.filter((entry) => !allowed.some((pattern) => pattern.test(entry)));
if (unlisted.length > 0) {
  throw new Error(`the tarball holds files outside the allow-list: ${unlisted.join(', ')}`);
}
for (const required of [
  'package/package.json',
  'package/dist/index.js',
  'package/dist/index.cjs',
]) {
  if (!entries.includes(required)) {
    throw new Error(`the tarball lacks ${required}`);
  }
}

interface Manifest {
  readonly name: string;
  readonly version: string;
  readonly private?: boolean;
}

function isManifest(value: unknown): value is Manifest {
  return (
    typeof value === 'object' &&
    value !== null &&
    'name' in value &&
    typeof value.name === 'string' &&
    'version' in value &&
    typeof value.version === 'string'
  );
}

const parsed: unknown = JSON.parse(
  execFileSync('tar', ['-xzOf', tarball, 'package/package.json'], { encoding: 'utf8' }),
);
if (!isManifest(parsed)) {
  throw new Error("the tarball's package.json has no name and version");
}
const manifest = parsed;
const source = readFileSync(fileURLToPath(new URL('../src/version.ts', import.meta.url)), 'utf8');
const constant = /export const VERSION = '([^']+)';/u.exec(source)?.[1];
if (manifest.name !== 'alsoasked') {
  throw new Error(`the package name is ${manifest.name}`);
}
if (manifest.version !== constant) {
  throw new Error(`package.json says ${manifest.version}, src/version.ts says ${String(constant)}`);
}
if (tag !== undefined && manifest.private === true) {
  throw new Error('package.json is still "private": true, which npm refuses to publish');
}
if (tag !== undefined && `v${manifest.version}` !== tag) {
  throw new Error(`the tarball's version is ${manifest.version}, the tag is ${tag}`);
}
stdout.write(
  `${String(entries.length)} files, all on the allow-list; ${manifest.name}@${manifest.version}\n`,
);
