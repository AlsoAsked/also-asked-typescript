import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { version as nodeVersion, release } from 'node:process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VERSION } from '../../src/version.ts';
import { CONFORMANCE, LANGUAGE, manifest, ROOT, readJson, webhookVectorCases } from './corpus.ts';
import { MockServer } from './mock-server.ts';
import { checkVector, type RunResult, runScenario } from './runner.ts';

const passes = (process.env['ALSOASKED_PASSES'] ?? 'in-process,socket').split(',');
interface Reported {
  status: string;
  reason?: string;
  pass: string[];
  notApplicable?: Record<string, string>;
  note?: string;
}

const results: Record<string, RunResult | Reported> = {};
const server = new MockServer();
const skips = new Map<string, string>(
  (readJson(`${ROOT}conformance-skips.json`) as { id: string; reason: string }[]).map((item) => [
    item.id,
    item.reason,
  ]),
);

/** A runtime condition of the manifest: the passes it may leave out, and the languages that may claim it. */
interface Condition {
  readonly requires: string;
  readonly passes: readonly string[];
  readonly languages?: readonly string[];
}

const conditions: readonly Condition[] = (manifest as unknown as { conditions: Condition[] })
  .conditions;

/**
 * Why Node's `fetch` can't meet a condition, for the conditions this runner claims: a 407 never reaches the caller,
 * because the Fetch spec turns it into a network error. Every other condition holds (a reset isn't resent, the raw
 * `Retry-After` text arrives, a redirect isn't followed), and a condition the runner doesn't know is taken to hold.
 */
const UNMET: ReadonlyMap<string, string> = new Map([
  [
    'the HTTP stack delivers a 407 response',
    "the Fetch spec turns a 407 response into a network error, so Node's fetch never delivers one",
  ],
]);

/**
 * The reason a pass is left out: a `requires` of the scenario or the case that this runner's stack doesn't meet and
 * that may leave out this pass (the manifest's `conditions`). The in-process transport meets every condition.
 */
function unmetRequirement(
  pass: string,
  ...requirements: (string | undefined)[]
): string | undefined {
  for (const requirement of requirements) {
    const condition = conditions.find((item) => item.requires === requirement);
    const reason = requirement === undefined ? undefined : UNMET.get(requirement);
    if (
      reason &&
      condition?.passes.includes(pass) &&
      (condition.languages === undefined || condition.languages.includes(LANGUAGE))
    ) {
      return `${requirement}: ${reason}`;
    }
  }
  return undefined;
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
  // A result whose every pass was left out is wholly not-applicable, with the reason of the pass it needed.
  for (const [key, result] of Object.entries(results)) {
    if (
      result.pass.length === 0 &&
      'notApplicable' in result &&
      result.notApplicable !== undefined
    ) {
      results[key] = {
        status: 'not-applicable',
        reason: Object.values(result.notApplicable).join('; '),
        pass: [],
        ...(result.note === undefined ? {} : { note: result.note }),
      };
    }
  }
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

function merge(key: string, outcome: RunResult | Reported): void {
  const earlier = results[key];
  if (earlier === undefined) {
    results[key] = outcome;
    return;
  }
  const notApplicable = { ...earlier.notApplicable, ...outcome.notApplicable };
  const trace = 'trace' in earlier ? earlier.trace : undefined;
  const note = outcome.note ?? earlier.note;
  results[key] = {
    status: earlier.status === 'failed' || outcome.status === 'failed' ? 'failed' : 'passed',
    pass: [...new Set([...earlier.pass, ...outcome.pass])],
    ...(earlier.status === 'failed'
      ? { reason: earlier.reason as string }
      : outcome.reason === undefined
        ? {}
        : { reason: outcome.reason }),
    ...(note === undefined ? {} : { note }),
    ...(Object.keys(notApplicable).length === 0 ? {} : { notApplicable }),
    ...(trace === undefined ? {} : { trace }),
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
          const unmet = unmetRequirement(pass, entry.requires, caseEntry?.requires);
          if (unmet !== undefined) {
            // Only the passes a condition affects are left out; the result records the others as usual.
            merge(key, { status: 'passed', pass: [], notApplicable: { [pass]: unmet } });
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
