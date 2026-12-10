/**
 * Type-checks the packed tarball as consumers see it: tests/consumer/fixtures/usage.ts on
 * TypeScript 5.0, 5.4, 5.9, 6.0 and 7.0, under `nodenext` from an ESM file (.mts) and a CommonJS file (.cts) and
 * under `bundler`, with only the DOM lib, `@types/node`, `bun-types` or `@cloudflare/workers-types`. Every case
 * has strict, exactOptionalPropertyTypes and noUncheckedIndexedAccess on and skipLibCheck off, so the SDK's own
 * declarations are checked too.
 *
 * When a case fails only inside a runtime's own type package (`@types/node` and `bun-types` support only recent
 * TypeScript versions), it is run again with skipLibCheck on, and passes as `pass*`: the fixture's use of the
 * SDK is still checked, and the SDK's declarations are checked by the `dom` and workers-types cases.
 *
 * Usage: node scripts/consumer.ts [--json <file>]   (after `node scripts/subproject.ts tests/consumer`)
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { argv, execPath, exit, stdout } from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

type Result = 'pass' | 'pass*' | 'FAIL';

interface Outcome {
  readonly typescript: string;
  readonly mode: string;
  readonly types: string;
  readonly result: Result;
}

interface Run {
  readonly ok: boolean;
  readonly output: string;
}

const project = fileURLToPath(new URL('../tests/consumer/', import.meta.url));
const work = `${project}.cache/`;
/** The width of the result column. */
const resultWidth = 'pass*'.length;
const typescripts = ['5.0', '5.4', '5.9', '6.0', '7.0'];
const modes = [
  { name: 'nodenext-esm', extension: 'mts', module: 'nodenext', moduleResolution: 'nodenext' },
  { name: 'nodenext-cjs', extension: 'cts', module: 'nodenext', moduleResolution: 'nodenext' },
  { name: 'bundler', extension: 'ts', module: 'esnext', moduleResolution: 'bundler' },
];
const environments: readonly {
  readonly name: string;
  readonly lib: readonly string[];
  readonly types: readonly string[];
}[] = [
  { name: 'dom', lib: ['es2022', 'dom'], types: [] },
  { name: '@types/node', lib: ['es2022'], types: ['node'] },
  { name: 'bun-types', lib: ['es2022'], types: ['bun-types'] },
  { name: '@cloudflare/workers-types', lib: ['es2022'], types: ['@cloudflare/workers-types'] },
];

/** Runs tsc on a project directory and returns whether it passed, with its output. */
function typeCheck(tsc: string, dir: string): Run {
  try {
    return {
      ok: true,
      output: execFileSync(execPath, [tsc, '--project', dir], { encoding: 'utf8' }),
    };
  } catch (error: unknown) {
    if (error instanceof Error && 'stdout' in error) {
      return { ok: false, output: String(error.stdout) };
    }
    return { ok: false, output: String(error) };
  }
}

/** Whether every error is inside a runtime's type package, never in the SDK or the fixture. */
function onlyThirdParty(output: string): boolean {
  const errors = output.split('\n').filter((line) => line.includes('error TS'));
  return (
    errors.length > 0 &&
    errors.every(
      (line) => line.includes('node_modules/') && !line.includes('node_modules/alsoasked/'),
    )
  );
}

function writeConfig(dir: string, compilerOptions: object, file: string): void {
  const tsconfig = { compilerOptions, files: [file] };
  writeFileSync(`${dir}tsconfig.json`, `${JSON.stringify(tsconfig, null, 2)}\n`);
}

/** Type-checks one case; on a failure inside third-party types only, again with skipLibCheck. */
function runCase(
  tsc: string,
  dir: string,
  compilerOptions: object,
  file: string,
): Outcome['result'] {
  writeConfig(dir, { ...compilerOptions, skipLibCheck: false }, file);
  const strict = typeCheck(tsc, dir);
  if (strict.ok) {
    return 'pass';
  }
  let last = strict;
  if (onlyThirdParty(strict.output)) {
    writeConfig(dir, { ...compilerOptions, skipLibCheck: true }, file);
    last = typeCheck(tsc, dir);
    if (last.ok) {
      return 'pass*';
    }
  }
  stdout.write(`${last.output}\n`);
  return 'FAIL';
}

rmSync(work, { recursive: true, force: true });
const outcomes: Outcome[] = [];
for (const typescript of typescripts) {
  for (const mode of modes) {
    for (const environment of environments) {
      const dir = `${work}${typescript}-${mode.name}-${environment.name.replaceAll(/[@/]/gu, '')}/`;
      const file = `usage.${mode.extension}`;
      mkdirSync(dir, { recursive: true });
      copyFileSync(`${project}fixtures/usage.ts`, `${dir}${file}`);
      const compilerOptions = {
        target: 'es2022',
        lib: environment.lib,
        types: environment.types,
        module: mode.module,
        moduleResolution: mode.moduleResolution,
        strict: true,
        exactOptionalPropertyTypes: true,
        noUncheckedIndexedAccess: true,
        noEmit: true,
      };
      const tsc = `${project}node_modules/typescript-${typescript}/bin/tsc`;
      const result = runCase(tsc, dir, compilerOptions, file);
      outcomes.push({ typescript, mode: mode.name, types: environment.name, result });
      stdout.write(
        `${result.padEnd(resultWidth)} TypeScript ${typescript}  ${mode.name}  ${environment.name}\n`,
      );
    }
  }
}

const {
  values: { json: jsonFile },
} = parseArgs({ args: argv.slice(2), options: { json: { type: 'string' } } });
if (jsonFile !== undefined) {
  writeFileSync(jsonFile, `${JSON.stringify(outcomes, null, 2)}\n`);
}
const failed = outcomes.filter((outcome) => outcome.result === 'FAIL').length;
const relaxed = outcomes.filter((outcome) => outcome.result === 'pass*').length;
const passed = String(outcomes.length - failed);
stdout.write(
  `${passed} of ${String(outcomes.length)} consumer type-checks passed (${String(relaxed)} with skipLibCheck, marked pass*)\n`,
);
if (failed > 0) {
  exit(1);
}
