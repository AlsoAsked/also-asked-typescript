import { describe, expect, it } from 'vitest';
import { vectorFailure } from '../conformance/checks.ts';
import {
  CONFORMANCE,
  CORPUS_PRESENT,
  CORPUS_SKIP_MESSAGE,
  type Json,
  loadVector,
  readJson,
  webhookVectorCases,
} from '../conformance/corpus.ts';
import { match, missing } from '../conformance/normalise.ts';
import { checkVector } from '../conformance/runner.ts';

const checkerVectors: readonly Json[] = CORPUS_PRESENT
  ? readJson(`${CONFORMANCE}/scenarios/checker-vectors.json`).vectors
  : [];

const EXPECTED_REASONS: Readonly<Record<string, string>> = {
  secretsAbsent: 'a secret appears',
  stringFormsOmit: 'a string form shows',
  messageNotContains: 'the message contains',
  exactlyOnce: 'a header is not sent exactly once',
  uuid4: 'version 4 UUID',
  replayed: 'meta.replayed differs',
  requestIds: 'requestIds differ',
  hasCause: 'dropped its cause',
  serialisedKeeps: 'lost a field',
  serialisedDrops: 'still holds a field',
  searchInputsOmit: 'holds a value it must omit',
  match: '!= "$absent"',
  unknown: 'unknown expectation key',
};

describe('the conformance checker vectors', () => {
  it(
    CORPUS_PRESENT
      ? 'checks the checker vectors'
      : `checks the checker vectors: ${CORPUS_SKIP_MESSAGE}`,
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
    it('covers each checker key and pairs every passing vector with a failing one', () => {
      const keys = new Set(checkerVectors.map((vector) => String(vector.key)));
      expect(keys).toEqual(new Set(Object.keys(EXPECTED_REASONS)));
      for (const vector of checkerVectors) {
        if (vector.mustFail === false) {
          expect(
            checkerVectors.some((other) => other.key === vector.key && other.mustFail === true),
            String(vector.key),
          ).toBe(true);
        }
      }
    });

    for (const vector of checkerVectors) {
      it(`${String(vector.id)} ${vector.mustFail ? 'fails' : 'passes'} for its key`, () => {
        const failure = vectorFailure(vector);
        expect(failure !== null).toBe(vector.mustFail);
        if (vector.mustFail) {
          expect(failure).toContain(EXPECTED_REASONS[String(vector.key)] ?? '');
        }
      });
    }
  }
});

describe('the conformance matcher', () => {
  it('treats an expected $absent as a missing key or a null at every depth', () => {
    const expected = { a: '$absent', b: { c: '$absent', d: 1 } };
    expect(match({ b: { d: 1 } }, expected)).toBe(true);
    expect(match({ a: null, b: { c: null, d: 1 } }, expected)).toBe(true);
    expect(match({ a: 0, b: { d: 1 } }, expected)).toBe(false);
    expect(match({ b: { c: 'x', d: 1 } }, expected)).toBe(false);
    expect(match({ b: { d: 1 } }, { b: { e: 2 } })).toBe(false);
    expect(missing({ b: { d: 1 } }, expected)).toEqual([]);
    expect(missing({ b: { c: 'x', d: 1 } }, expected)).toHaveLength(1);
    expect(missing({}, { x: 1 })).toEqual(['value.x missing']);
  });
});

describe('the conformance webhook vectors', () => {
  it(
    CORPUS_PRESENT
      ? 'runs the conformance webhook vectors'
      : `runs the conformance webhook vectors: ${CORPUS_SKIP_MESSAGE}`,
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
        expect(await checkVector(vector, form)).toEqual([]);
      });
    }

    it('checks a vector error message and rejects an unknown error expectation key', async () => {
      const vector = loadVector('api-key-as-signing-key');
      const missingText = structuredClone(vector);
      missingText.expect.error.messageContains = ['not in the message'];
      expect(await checkVector(missingText, 'raw')).toEqual([
        'error: message lacks "not in the message"',
      ]);

      const forbiddenText = structuredClone(vector);
      forbiddenText.expect.error.messageNotContains = ['API key'];
      expect(await checkVector(forbiddenText, 'raw')).toEqual([
        'error: message contains "API key"',
      ]);

      const unknownKey = structuredClone(vector);
      unknownKey.expect.error.retryabel = true;
      expect(await checkVector(unknownKey, 'raw')).toEqual([
        'error: unknown error expectation key retryabel',
      ]);
    });
  }
});
