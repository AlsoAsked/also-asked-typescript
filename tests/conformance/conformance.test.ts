import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { version as nodeVersion, release } from 'node:process';
import * as zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VERSION } from '../../src/version.ts';
import {
  CONFORMANCE,
  type Json,
  LANGUAGE,
  loadVector,
  manifest,
  ROOT,
  readJson,
} from './corpus.ts';
import { MockServer } from './mock-server.ts';
import { match, missing, normaliseError, normaliseValue } from './normalise.ts';
import { type RunResult, runScenario, runVector } from './runner.ts';

const passes = (process.env['ALSOASKED_PASSES'] ?? 'in-process,socket').split(',');
const results: Record<string, RunResult | { status: string; reason?: string; pass: string[] }> = {};
const server = new MockServer();
const skips = new Map<string, string>(
  (readJson(`${ROOT}conformance-skips.json`) as { id: string; reason: string }[]).map((item) => [
    item.id,
    item.reason,
  ]),
);

function runtimeMeets(requirement: string): boolean {
  if (requirement.includes('zstd')) {
    return typeof (zlib as unknown as Record<string, unknown>)['zstdDecompressSync'] === 'function';
  }
  return true;
}

function git(...args: string[]): string {
  return execFileSync('git', ['-C', `${ROOT}conformance`, ...args], { encoding: 'utf8' }).trim();
}

/** The tag at the submodule's commit; a shallow CI checkout may not have it, so the remote is asked. */
function contractTag(): string {
  try {
    return git('describe', '--tags', '--exact-match');
  } catch (describeError) {
    const head = git('rev-parse', 'HEAD');
    const tags = git('ls-remote', '--tags', 'origin').split('\n');
    const peeled = tags.find((line) => line.startsWith(head) && line.endsWith('^{}'));
    const plain = tags.find((line) => line.startsWith(head));
    const line = peeled ?? plain;
    if (line === undefined) {
      throw new Error(`no contract tag points at ${head}`, { cause: describeError });
    }
    return (line.split('\t')[1] ?? '').replace('refs/tags/', '').replace('^{}', '');
  }
}

beforeAll(async () => {
  if (passes.includes('socket') || passes.includes('wire')) {
    await server.start();
  }
});

afterAll(() => {
  server.stop();
  const output = process.env['ALSOASKED_RESULTS'] ?? `${ROOT}.cache/results.json`;
  mkdirSync(`${ROOT}.cache`, { recursive: true });
  const contract = contractTag();
  writeFileSync(
    output,
    `${JSON.stringify(
      {
        sdk: LANGUAGE,
        sdkVersion: VERSION,
        contract,
        contractCommit: git('rev-parse', 'HEAD'),
        runtime: `${release.name} ${nodeVersion.slice(1)}`,
        results,
      },
      null,
      2,
    )}\n`,
  );
});

function merge(key: string, outcome: RunResult): void {
  const earlier = results[key];
  if (earlier === undefined) {
    results[key] = outcome;
    return;
  }
  results[key] = {
    status: earlier.status === 'failed' || outcome.status === 'failed' ? 'failed' : 'passed',
    pass: [...earlier.pass, ...outcome.pass],
    ...(earlier.status === 'failed'
      ? { reason: earlier.reason as string }
      : outcome.reason === undefined
        ? {}
        : { reason: outcome.reason }),
    ...(earlier.trace === undefined ? {} : { trace: earlier.trace }),
  };
}

describe('the conformance corpus is present', () => {
  it('has every scenario of the manifest', () => {
    const files = readdirSync(`${CONFORMANCE}/scenarios/expanded`, { recursive: true }).filter(
      (name) => String(name).endsWith('.json'),
    );
    expect(manifest.scenarios.length).toBeGreaterThan(0);
    expect(files.length).toBeGreaterThanOrEqual(manifest.scenarios.length);
  });
});

const NEGATIVE = new Set([
  'controls/wrong-outcome-expectation',
  'controls/wrong-request-expectation',
]);

describe('scenarios', () => {
  for (const entry of manifest.scenarios) {
    if (entry.onlyFor !== undefined && !entry.onlyFor.includes(LANGUAGE)) {
      continue;
    }
    const cases = entry.cases.length === 0 ? [undefined] : entry.cases;
    for (const caseEntry of cases) {
      if (caseEntry?.onlyFor !== undefined && !caseEntry.onlyFor.includes(LANGUAGE)) {
        continue;
      }
      const key = caseEntry === undefined ? entry.id : `${entry.id}#${caseEntry.name}`;
      const tags = entry.tags;
      for (const pass of ['in-process', 'socket'] as const) {
        const wanted = passes.includes(pass) || (pass === 'socket' && passes.includes('wire'));
        if (!wanted) {
          continue;
        }
        if (pass === 'socket' && (tags.includes('in-process') || tags.includes('local'))) {
          continue;
        }
        if (pass === 'socket' && !passes.includes('socket') && !tags.includes('wire-only')) {
          continue;
        }
        if (pass === 'in-process' && tags.includes('wire-only')) {
          continue;
        }
        it(`${key} (${pass})`, { timeout: 180_000 }, async () => {
          const skipped = skips.get(key);
          if (skipped !== undefined) {
            results[key] = { status: 'skipped', reason: skipped, pass: [] };
            return;
          }
          if (caseEntry?.requires !== undefined && !runtimeMeets(caseEntry.requires)) {
            results[key] = {
              status: 'not-applicable',
              reason: `${caseEntry.requires} is not available on this runtime`,
              pass: [],
            };
            return;
          }
          const outcome = await runScenario(entry.id, caseEntry?.name, {
            pass,
            server: pass === 'socket' ? server : undefined,
          });
          merge(key, outcome);
          if (!NEGATIVE.has(entry.id)) {
            expect(outcome.reason ?? '').toBe('');
          }
        });
      }
    }
  }
});

describe('webhook vectors', () => {
  const names = readdirSync(`${CONFORMANCE}/webhooks/vectors`)
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -5));
  for (const name of names) {
    const vector: Json = loadVector(name);
    if (vector.onlyFor !== undefined && !(vector.onlyFor as string[]).includes(LANGUAGE)) {
      continue;
    }
    for (const form of ['raw', 'request'] as const) {
      if (!(vector.forms as string[]).includes(form)) {
        continue;
      }
      it(`${name} (${form})`, async () => {
        const outcome = await runVector(vector, form);
        const expected: Json = vector.expect;
        if ('event' in expected) {
          expect(outcome.value).not.toBeInstanceOf(Error);
          expect(missing(normaliseValue(outcome.value), expected.event, 'event')).toEqual([]);
          return;
        }
        expect(outcome.value).toBeInstanceOf(Error);
        const dump = normaliseError(outcome.value);
        expect(dump.class).toBe(expected.error.class);
        if (expected.error.reason !== undefined) {
          expect(dump.reason).toBe(expected.error.reason);
        }
        if (expected.error.retryable !== undefined) {
          expect(match(dump.retryable, expected.error.retryable)).toBe(true);
        }
        if (vector.reads?.cancelled === true) {
          expect(outcome.reads?.cancelled).toBe(true);
        }
        if (vector.reads?.maxChunksRead !== undefined) {
          expect(outcome.reads?.chunksRead).toBeLessThanOrEqual(Number(vector.reads.maxChunksRead));
        }
        const key = typeof vector.signingKey === 'string' ? vector.signingKey : '';
        if (key !== '') {
          expect(JSON.stringify(dump)).not.toContain(key);
        }
      });
    }
  }
});
