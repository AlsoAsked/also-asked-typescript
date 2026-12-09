/**
 * Checks that `examples/README.md` lists every example file: every `.ts` and `.jsonc` file under `examples/`,
 * outside `node_modules/` and `expected/`, and that every path it links exists.
 *
 * Usage: node scripts/check-examples-index.ts
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { exit, stderr, stdout } from 'node:process';
import { fileURLToPath } from 'node:url';

const examples = fileURLToPath(new URL('../examples/', import.meta.url));
const SKIPPED = new Set(['node_modules', 'expected']);
const INDEXED = /\.(?:ts|jsonc)$/u;
const LINK = /\]\(([^)#]+)\)/gu;

function walk(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (SKIPPED.has(entry.name)) {
      return [];
    }
    const path = join(directory, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

const index = readFileSync(`${examples}README.md`, 'utf8');
const linked = new Set([...index.matchAll(LINK)].map((match) => match[1] ?? ''));
const problems: string[] = [];
for (const file of walk(examples)) {
  const name = relative(examples, file);
  // A configuration file is listed through the example it belongs to; tsconfig files and the like aren't examples.
  if (INDEXED.test(name) && !name.endsWith('tsconfig.json') && !linked.has(name)) {
    problems.push(`${name} isn't linked from examples/README.md`);
  }
}
for (const path of linked) {
  if (!(path.startsWith('http') || existsSync(join(examples, path)))) {
    problems.push(`examples/README.md links ${path}, which doesn't exist`);
  }
}
if (problems.length > 0) {
  stderr.write(`${problems.join('\n')}\n`);
  exit(1);
}
stdout.write(`all ${String(linked.size)} linked example files exist and every example is linked\n`);
