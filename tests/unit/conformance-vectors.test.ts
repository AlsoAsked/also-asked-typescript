import { describe, expect, it } from 'vitest';
import { vectorFailure } from '../conformance/checks.ts';
import { CONFORMANCE, type Json, readJson, webhookVectorCases } from '../conformance/corpus.ts';
import { match, missing } from '../conformance/normalise.ts';
import { checkVector } from '../conformance/runner.ts';

const checkerVectors: readonly Json[] = readJson(
  `${CONFORMANCE}/scenarios/checker-vectors.json`,
).vectors;

describe('the conformance checker vectors', () => {
  for (const vector of checkerVectors) {
    it(`${vector.id} ${vector.mustFail ? 'fails' : 'passes'}`, () => {
      expect(vectorFailure(vector) !== null).toBe(vector.mustFail);
    });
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
  for (const { name, vector, form } of webhookVectorCases()) {
    it(`${name} (${form})`, async () => {
      expect(await checkVector(vector, form)).toEqual([]);
    });
  }
});
