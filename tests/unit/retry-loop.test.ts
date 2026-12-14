import { describe, expect, it } from 'vitest';
import { requestSpec } from '../../src/internal/call.ts';
import { RequestErrors } from '../../src/internal/request-errors.ts';
import { RetryLoop } from '../../src/internal/retry-loop.ts';
import { realSeams } from '../../src/internal/seams.ts';
import type { Sent, Transport } from '../../src/internal/transport.ts';

describe('retry loop cancellation', () => {
  it('rejects with the signal reason after a failed attempt before drawing jitter', async () => {
    const controller = new AbortController();
    let jitterDraws = 0;
    let sleeps = 0;
    const seams = {
      ...realSeams(),
      random: (): number => {
        jitterDraws += 1;
        return 0;
      },
      sleep: async (): Promise<void> => {
        sleeps += 1;
      },
    };
    const sent: Sent = {
      kind: 'none',
      error: new TypeError('fetch failed'),
      timedOut: false,
      sentAt: 0,
      timeout: 1000,
    };
    const transport = {
      attempt: (): Promise<Sent> => {
        controller.abort('stop');
        return Promise.resolve(sent);
      },
    } as unknown as Transport;
    const loop = new RetryLoop(transport, new RequestErrors(), seams);
    const spec = requestSpec(
      { requestTimeout: 1000, timeoutIsDefault: true, maxRetries: 2, maxRetryWait: 1000 },
      { method: 'GET', path: '/account', signal: controller.signal },
    );
    await expect(loop.request(spec)).rejects.toBe('stop');
    expect(jitterDraws).toBe(0);
    expect(sleeps).toBe(0);
  });
});
