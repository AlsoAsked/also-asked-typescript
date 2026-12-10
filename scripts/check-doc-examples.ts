/**
 * Type-checks the `@example` blocks of the doc comments in `src/`: each block becomes the body of an async function
 * in a generated file, with the imports and the few names the examples take for granted (`client`, `signingKey`,
 * an Express-like `app`), and `tsc` checks it against the source under the repo's strict options.
 *
 * Usage: node scripts/check-doc-examples.ts
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execPath, exit, stderr, stdout } from 'node:process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const output = `${root}.cache/doc-examples`;
const EXAMPLE = /@example\s*\n(?:\s*\*\s*)```ts\n((?:\s*\*[^\n]*\n)*?)\s*\*\s*```/gu;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return sourceFiles(path);
    }
    return entry.name.endsWith('.ts') && entry.name !== 'locales.ts' ? [path] : [];
  });
}

function blocks(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  return [...text.matchAll(EXAMPLE)].map((match) =>
    (match[1] ?? '')
      .split('\n')
      .map((line) => line.replace(/^\s*\*\s?/u, ''))
      .join('\n')
      .replace(/^export /gmu, ''),
  );
}

/** One row of `contract/names.json`, as far as this check reads it. */
interface NameRow {
  readonly id: string;
  readonly cells: { readonly typescript?: { readonly symbol?: string } };
}

/**
 * The TypeScript symbols of the names table's operations, constructors and helpers (plan section 2.17 wants an
 * example on each), read from the contract so the list can't drift from it.
 */
function documentedNames(): readonly string[] {
  const parsed: unknown = JSON.parse(
    readFileSync(`${root}conformance/contract/names.json`, 'utf8'),
  );
  const rows: readonly NameRow[] =
    typeof parsed === 'object' && parsed !== null && 'rows' in parsed && Array.isArray(parsed.rows)
      ? (parsed.rows as readonly NameRow[])
      : [];
  const wanted = (id: string): boolean =>
    id === 'ctor.new' || id === 'ctor.fromEnv' || id.startsWith('op.') || id.startsWith('helper.');
  const names = rows
    .filter((row) => wanted(row.id))
    .map((row) => row.cells.typescript?.symbol)
    .filter((symbol): symbol is string => symbol !== undefined);
  return [...new Set(names)];
}

function missingExamples(files: readonly string[]): string[] {
  const texts = files.map((file) => [file, readFileSync(file, 'utf8')] as const);
  const missing: string[] = [];
  for (const name of documentedNames()) {
    const declaration = new RegExp(
      `/\\*\\*((?:(?!\\*/)[\\s\\S])*)\\*/\\s*\\n\\s*(?:export )?(?:static |readonly |async \\*?|function \\*?)*${name}\\b\\s*[(:<]`,
      'gu',
    );
    let matches = 0;
    for (const [file, text] of texts) {
      for (const match of text.matchAll(declaration)) {
        // Error classes' constructors are internal; only the client's is in the names table.
        if (name === 'constructor' && !file.endsWith('client.ts')) {
          continue;
        }
        matches += 1;
        if (!(match[1] ?? '').includes('@example')) {
          missing.push(`${name} in ${file.slice(root.length)}`);
        }
      }
    }
    if (matches === 0) {
      missing.push(`${name} (no documented declaration found)`);
    }
  }
  return missing;
}

const undocumented = missingExamples(sourceFiles(`${root}src`));
if (undocumented.length > 0) {
  stderr.write(`no @example on: ${undocumented.join(', ')}\n`);
  exit(1);
}

const examples = sourceFiles(`${root}src`).flatMap(blocks);
if (examples.length === 0) {
  throw new Error('found no @example blocks in src/');
}
const body = examples
  .map(
    (code, index) =>
      `async function example${String(index)}(): Promise<void> {\n${code}\n}\nvoid example${String(index)};\n`,
  )
  .join('\n');
const generated = `import * as sdk from '../../src/index.ts';
import * as testing from '../../src/testing.ts';

const {
  AlsoAskedClient,
  isAlsoAskedError,
  verifyWebhook,
  WebhookMalformedBodyError,
  WebhookVerificationError,
} = sdk;
const { sampleWebhookBody, signWebhookForTesting } = testing;
declare const client: sdk.AlsoAskedClient;
declare const search: sdk.Search;
declare const query: sdk.Query;
declare const result: sdk.Result;
declare const signingKey: string;
declare const express: { raw(options: { readonly type: string }): unknown };
declare const app: {
  post(
    path: string,
    middleware: unknown,
    handler: (
      req: { readonly body: Uint8Array; readonly headers: Record<string, string | undefined> },
      res: { sendStatus(status: number): void },
    ) => Promise<void>,
  ): void;
};
void AlsoAskedClient;
void isAlsoAskedError;
void sampleWebhookBody;
void signWebhookForTesting;

${body}`;
mkdirSync(output, { recursive: true });
writeFileSync(`${output}/examples.ts`, generated);
writeFileSync(
  `${output}/tsconfig.json`,
  JSON.stringify({
    extends: '../../tsconfig.json',
    compilerOptions: {
      types: ['node'],
      noUnusedLocals: false,
      noUnusedParameters: false,
      isolatedDeclarations: false,
      declaration: false,
    },
    include: ['examples.ts'],
  }),
);
try {
  execFileSync(
    execPath,
    [`${root}.yarn/releases/yarn-4.19.0.cjs`, 'tsc', '--project', `${output}/tsconfig.json`],
    {
      cwd: root,
      stdio: 'inherit',
    },
  );
} catch {
  stderr.write("an @example block in src/ doesn't type-check\n");
  exit(1);
}
stdout.write(`${String(examples.length)} @example blocks type-check\n`);
