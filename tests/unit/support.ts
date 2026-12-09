import { AlsoAskedClient } from '../../src/client.ts';
import { realSeams, type Seams, seamsKey } from '../../src/internal/seams.ts';
import type { ClientOptions } from '../../src/options.ts';
import { VirtualClock } from '../conformance/inprocess.ts';

/** One scripted reply, or a fault. */
export interface Step {
  readonly status?: number;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  /** Virtual milliseconds before the headers arrive. */
  readonly delay?: number;
  readonly fault?: 'reset';
  /** Virtual milliseconds the body takes to arrive after the headers. */
  readonly bodyDelay?: number;
  /** Runs when the request arrives, before the reply. */
  readonly before?: () => void;
}

const SANDBOX_KEY = 'aa-sandbox-unit0000000000000000000000000000000000';

export const SEARCH = {
  id: '9J1VrsN0ku2E6xW8M5Xh3zylpfZgIcba',
  language: 'en',
  region: 'gb',
  status: 'success',
  deleted: false,
  depth: 2,
  cached: false,
  created_at: '2026-12-01T12:00:00+00:00',
  updated_at: '2026-12-01T12:00:10+00:00',
  cached_at: null,
  queries: [],
};

export const RUNNING = { ...SEARCH, status: 'running', queries: null };

/** A client whose `fetch` answers from a script, on a virtual clock. */
export function scripted(
  steps: readonly Step[],
  options: ClientOptions = {},
): {
  readonly client: AlsoAskedClient;
  readonly clock: VirtualClock;
  readonly requests: { readonly url: string; readonly init: RequestInit | undefined }[];
  readonly keys: string[];
} {
  const clock = new VirtualClock(1_796_126_400, 0);
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  const keys: string[] = [];
  let next = 0;
  const fetchStep = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    await Promise.resolve();
    requests.push({ url: String(input), init });
    const step = steps[Math.min(next, steps.length - 1)];
    next += 1;
    if (step === undefined) {
      throw new Error('no step');
    }
    step.before?.();
    clock.advance(step.delay ?? 0, init?.signal ?? undefined);
    if (init?.signal?.aborted === true) {
      throw init.signal.reason as Error;
    }
    if (step.fault === 'reset') {
      throw new TypeError('fetch failed', { cause: new Error('reset') });
    }
    const text =
      typeof step.body === 'string'
        ? step.body
        : step.body === undefined
          ? ''
          : JSON.stringify(step.body);
    const headers = new Headers({
      ...(typeof step.body === 'object' ? { 'content-type': 'application/json' } : {}),
      ...step.headers,
    });
    const bytes = new TextEncoder().encode(text);
    if (step.bodyDelay !== undefined) {
      const delay = step.bodyDelay;
      const signal = init?.signal ?? undefined;
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller): void {
            clock.advance(delay, signal);
            if (signal?.aborted === true) {
              controller.error(signal.reason);
              return;
            }
            controller.enqueue(bytes);
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );
      return new Response(stream, { status: step.status ?? 200, headers });
    }
    return new Response(bytes.length === 0 ? null : bytes, { status: step.status ?? 200, headers });
  };
  const seams: Seams = {
    ...realSeams(),
    now: () => clock.wall,
    monotonic: () => clock.mono,
    sleep: async (ms, signal) => {
      await clock.sleep(ms, signal);
    },
    setTimer: (ms, callback) => clock.setTimer(ms, callback),
    random: () => 0,
    newKey: () => {
      const key = `key-${keys.length + 1}`;
      keys.push(key);
      return key;
    },
  };
  const client = new AlsoAskedClient(SANDBOX_KEY, {
    httpClient: fetchStep,
    ...options,
    [seamsKey]: seams,
  } as ClientOptions);
  return { client, clock, requests, keys };
}
