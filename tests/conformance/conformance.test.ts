import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { version as nodeVersion, release } from 'node:process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VERSION } from '../../src/version.ts';
import {
  CONFORMANCE,
  CORPUS_PRESENT,
  CORPUS_SKIP_MESSAGE,
  IS_CI,
  LANGUAGE,
  manifest,
  parsePasses,
  ROOT,
  readJson,
  webhookVectorCases,
} from './corpus.ts';
import { MockServer } from './mock-server.ts';
import { checkVector, type RunResult, runScenario } from './runner.ts';

const passes = parsePasses(process.env['ALSOASKED_PASSES']);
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
  } catch {
    const head = git('rev-parse', 'HEAD');
    try {
      const tags = git('ls-remote', '--tags', 'origin').split('\n');
      const peeled = tags.find((line) => line.startsWith(head) && line.endsWith('^{}'));
      const plain = tags.find((line) => line.startsWith(head));
      const line = peeled ?? plain;
      if (line !== undefined) {
        return (line.split('\t')[1] ?? '').replace('refs/tags/', '').replace('^{}', '');
      }
    } catch {
      // No network or no origin: record the commit below instead of losing the results file.
    }
    return head;
  }
}

beforeAll(async () => {
  if (CORPUS_PRESENT && (passes.includes('socket') || passes.includes('wire'))) {
    await server.start();
  }
});

afterAll(() => {
  server.stop();
  if (!CORPUS_PRESENT) {
    return;
  }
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

const presenceName = CORPUS_PRESENT
  ? 'has every scenario of the manifest'
  : `has every scenario of the manifest: ${CORPUS_SKIP_MESSAGE}`;
// biome-ignore lint/style/noDoneCallback: Vitest passes the test context, not a done callback.
it(presenceName, (context) => {
  if (!CORPUS_PRESENT) {
    if (IS_CI) {
      throw new Error(`the conformance submodule is empty; ${CORPUS_SKIP_MESSAGE}`);
    }
    context.skip(CORPUS_SKIP_MESSAGE);
    return;
  }
  expect(manifest.scenarios.length).toBeGreaterThan(0);
  expect(manifest.scenarios.length).toBe(manifest.count);
  const expected = manifest.scenarios.map((entry) => entry.file);
  expect(new Set(expected).size).toBe(expected.length);
  for (const file of expected) {
    expect(existsSync(`${CONFORMANCE}/${file}`), `${file} is missing`).toBe(true);
  }
  const files = readdirSync(`${CONFORMANCE}/scenarios/expanded`, { recursive: true })
    .map(String)
    .filter((name) => name.endsWith('.json'))
    .map((name) => `scenarios/expanded/${name.replaceAll('\\', '/')}`);
  expect([...new Set(files)].sort()).toEqual([...new Set(expected)].sort());
});

/** A pattern for a failure reason that opens with the expectation key, as `tools/check_results.py` requires. */
function controlKey(key: string): RegExp {
  return new RegExp(
    `^(?:[scp][0-9]+: )?(?:expected )?(?:(?:meta|error)\\.)?${key}(?![A-Za-z0-9])`,
    'u',
  );
}

describe('scenarios', () => {
  it(
    CORPUS_PRESENT
      ? 'runs the conformance scenarios'
      : `runs the conformance scenarios: ${CORPUS_SKIP_MESSAGE}`,
    // biome-ignore lint/style/noDoneCallback: Vitest passes the test context, not a done callback.
    (context) => {
      if (!CORPUS_PRESENT) {
        context.skip(CORPUS_SKIP_MESSAGE);
        return;
      }
      expect(CORPUS_PRESENT).toBe(true);
    },
  );
  if (CORPUS_PRESENT) {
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
  }
});

describe('webhook vectors', () => {
  it(
    CORPUS_PRESENT
      ? 'runs the webhook vectors'
      : `runs the webhook vectors: ${CORPUS_SKIP_MESSAGE}`,
    // biome-ignore lint/style/noDoneCallback: Vitest passes the test context, not a done callback.
    (context) => {
      if (!CORPUS_PRESENT) {
        context.skip(CORPUS_SKIP_MESSAGE);
        return;
      }
      expect(CORPUS_PRESENT).toBe(true);
    },
  );
  if (CORPUS_PRESENT) {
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
  }
});
