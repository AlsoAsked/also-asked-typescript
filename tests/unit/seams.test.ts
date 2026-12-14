import { afterEach, describe, expect, it, vi } from 'vitest';
import { realSeams } from '../../src/internal/seams.ts';

const MAX_TIMER_MS = 2 ** 31 - 1;

describe('the real timer seams', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('splits a sleep longer than the largest setTimeout delay', async () => {
    vi.useFakeTimers();
    const seams = realSeams();
    const slept = seams.sleep(MAX_TIMER_MS + 100, undefined);
    let settled = false;
    void slept.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(MAX_TIMER_MS);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    await slept;
    expect(settled).toBe(true);
  });

  it('splits a timer callback longer than the largest setTimeout delay and can cancel it', () => {
    vi.useFakeTimers();
    const seams = realSeams();
    let calls = 0;
    const cancel = seams.setTimer(MAX_TIMER_MS + 100, () => {
      calls += 1;
    });
    vi.advanceTimersByTime(MAX_TIMER_MS);
    expect(calls).toBe(0);
    vi.advanceTimersByTime(100);
    expect(calls).toBe(1);
    cancel();

    let cancelled = false;
    const cancelLong = seams.setTimer(MAX_TIMER_MS + 100, () => {
      cancelled = true;
    });
    vi.advanceTimersByTime(MAX_TIMER_MS);
    cancelLong();
    vi.advanceTimersByTime(100);
    expect(cancelled).toBe(false);
  });
});
