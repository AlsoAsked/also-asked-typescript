import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { version as nodeVersion, release } from 'node:process';
import * as zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VERSION } from '../../src/version.ts';
import { CONFORMANCE, LANGUAGE, manifest, ROOT, readJson, webhookVectorCases } from './corpus.ts';
import { MockServer } from './mock-server.ts';
import { checkVector, type RunResult, runScenario } from './runner.ts';

const passes = (process.env['ALSOASKED_PASSES'] ?? 'in-process,socket').split(',');
const results: Record<string, RunResult | { status: string; reason?: string; pass: string[] }> = {};
const server = new MockServer();
const skips = new Map<string, string>(
  (readJson(`${ROOT}conformance-skips.json`) as { id: string; reason: string }[]).map((item) => [
    item.id,
    item.reason,
  ]),
);

/**
 * Decides a scenario's `requires` for Node's `fetch`: a 407 never reaches the caller (the Fetch spec turns it into a
 * network error), a connection reset is never resent, and a zstd body needs zlib's decoder. A condition the runner
 * doesn't know is taken to hold.
 */
function unmetRequirement(...requirements: (string | undefined)[]): string | undefined {
  const known = requirements.filter((text): text is string => text !== undefined);
  return known.find((text) => {
    if (text.includes('delivers a 407')) {
      return true;
    }
    if (text.includes('zstd')) {
      return (
        typeof (zlib as unknown as Record<string, unknown>)['zstdDecompressSync'] !== 'function'
      );
    }
    return false;
  });
}

const REASONS: readonly [string, string][] = [
  [
    'delivers a 407',
    "the Fetch spec turns a 407 response into a network error, so Node's fetch never delivers one",
  ],
];

function notApplicableReason(requirement: string): string {
  const reason = REASONS.find(([text]) => requirement.includes(text))?.[1];
  return `${requirement}: ${reason ?? 'not available on this runtime'}`;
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

/** A pattern for a failure reason that opens with the expectation key, as `tools/check_results.py` requires. */
function controlKey(key: string): RegExp {
  return new RegExp(
    `^(?:[scp][0-9]+: )?(?:expected )?(?:(?:meta|error)\\.)?${key}(?![A-Za-z0-9])`,
    'u',
  );
}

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
          const unmet = unmetRequirement(entry.requires, caseEntry?.requires);
          if (unmet !== undefined) {
            results[key] = {
              status: 'not-applicable',
              reason: notApplicableReason(unmet),
              pass: [],
            };
            return;
          }
          const outcome = await runScenario(entry.id, caseEntry?.name, {
            pass,
            server: pass === 'socket' ? server : undefined,
          });
          merge(key, outcome);
          if (tags.includes('negative-control')) {
            expect(outcome.status).toBe('failed');
            expect(outcome.reason).toMatch(controlKey(entry.negativeControlKey ?? ''));
          } else {
            expect(outcome.reason ?? '').toBe('');
          }
        });
      }
    }
  }
});

describe('webhook vectors', () => {
  for (const { name, vector, form } of webhookVectorCases()) {
    it(`${name} (${form})`, async () => {
      const failures = await checkVector(vector, form);
      merge(`webhook-vector/${name}`, {
        status: failures.length === 0 ? 'passed' : 'failed',
        pass: ['in-process'],
        ...(failures.length === 0 ? {} : { reason: failures.slice(0, 8).join('; ') }),
      });
      expect(failures).toEqual([]);
    });
  }
});
