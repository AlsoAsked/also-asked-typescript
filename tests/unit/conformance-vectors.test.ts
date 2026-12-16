import { afterAll, describe, expect, it } from 'vitest';
import { checkEntry, checkerVectorProblems, stopChecker } from '../conformance/checker.ts';
import { CORPUS_PRESENT, CORPUS_SKIP_MESSAGE, webhookVectorCases } from '../conformance/corpus.ts';
import { observeVector, type RunResult } from '../conformance/runner.ts';

afterAll(() => {
  stopChecker();
});

describe('the conformance checker vectors', () => {
  it(
    CORPUS_PRESENT
      ? 'agrees with the central checker vectors'
      : `agrees with the central checker vectors: ${CORPUS_SKIP_MESSAGE}`,
    (context) => {
      if (!CORPUS_PRESENT) {
        context.skip(CORPUS_SKIP_MESSAGE);
        return;
      }
      expect(checkerVectorProblems()).toEqual([]);
    },
  );
});

describe('the conformance webhook vectors', () => {
  it(
    CORPUS_PRESENT
      ? 'runs the conformance webhook vectors'
      : `runs the conformance webhook vectors: ${CORPUS_SKIP_MESSAGE}`,
    (context) => {
      if (!CORPUS_PRESENT) {
        context.skip(CORPUS_SKIP_MESSAGE);
        return;
      }
      expect(CORPUS_PRESENT).toBe(true);
    },
  );
  if (CORPUS_PRESENT) {
    for (const { name, form } of webhookVectorCases()) {
      it(`${name} (${form})`, async () => {
        const observation = await observeVector(name, form);
        const result = (await checkEntry(`webhook-vector/${name}`, observation)) as RunResult;
        expect(result.status).toBe('passed');
      });
    }

    it('checks a tampered observation through the central checker', async () => {
      const observation = await observeVector('wrong-key', 'raw');
      const tampered = structuredClone(observation);
      tampered.outcome.error.reason = 'signature_mismatch_not_checked';
      tampered.outcome.error.message = 'tampered message';
      const result = (await checkEntry('webhook-vector/wrong-key', tampered)) as RunResult;
      expect(result.status).toBe('failed');
      expect(result.reason).toContain('reason');
    });
  }
});
