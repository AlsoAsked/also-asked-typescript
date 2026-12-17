import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AlsoAskedClient, withSeams } from '../../src/client.ts';
import { realSeams, type Seams } from '../../src/internal/seams.ts';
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
  /** Resolves with `undefined` as the response, for injected-client tests. */
  readonly badResponse?: boolean;
  /** Virtual milliseconds the body takes to arrive after the headers. */
  readonly bodyDelay?: number;
  /** Runs when the request arrives, before the reply. */
  readonly before?: () => void;
}

/** The wall-clock second the virtual clock and the webhook tests start at. */
export const NOW = 1_796_126_400;

/** A webhook signing key: 96 hexadecimal characters. */
export const WEBHOOK_KEY =
  'a4eada62142bd9a915beed71244e83bb7651c34e0d1d29f30c40ed07480134d41b3844904db156b903ec130d1cb0a5cf';

export const ACCOUNT = {
  id: '6G8QgoK9ar0E1pB7Rl0LN5mxljdAvBWb',
  name: 'Example',
  email: 'example@example.com',
  plan_type: 'pro',
  credits: 110,
  web_credits: 100,
  api_credits: 10,
  credits_reset_at: '2023-02-01T00:00:00+00:00',
  registered_at: '2023-01-01T00:00:00+00:00',
};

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
  seamOverrides?: (clock: VirtualClock) => Partial<Seams>,
): {
  readonly client: AlsoAskedClient;
  readonly clock: VirtualClock;
  readonly requests: { readonly url: string; readonly init: RequestInit | undefined }[];
  readonly keys: string[];
} {
  const clock = new VirtualClock(NOW, 0);
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  const keys: string[] = [];
  let next = 0;
  let attemptTimeout = Number.POSITIVE_INFINITY;
  const fetchStep = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    await Promise.resolve();
    requests.push({ url: String(input), init });
    const step = steps[Math.min(next, steps.length - 1)];
    next += 1;
    if (step === undefined) {
      throw new Error('no step');
    }
    step.before?.();
    if ((step.delay ?? 0) >= attemptTimeout) {
      clock.advance(attemptTimeout);
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    }
    clock.advance(step.delay ?? 0, init?.signal ?? undefined);
    if (init?.signal?.aborted === true) {
      throw init.signal.reason as Error;
    }
    if (step.fault === 'reset') {
      throw new TypeError('fetch failed', { cause: new Error('reset') });
    }
    if (step.badResponse === true) {
      return undefined as unknown as Response;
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
    onAttempt: (ms) => {
      attemptTimeout = ms;
    },
  };
  const overrides = seamOverrides?.(clock) ?? {};
  const client = withSeams(
    {
      ...seams,
      ...overrides,
      onAttempt: (ms) => {
        attemptTimeout = ms;
        overrides.onAttempt?.(ms);
      },
    },
    () => new AlsoAskedClient(SANDBOX_KEY, { httpClient: fetchStep, ...options }),
  );
  return { client, clock, requests, keys };
}

/** A local HTTP server on a free port, as the base URL a client under test sends to. */
export interface LocalServer {
  /** The port the server listens on. */
  readonly port: number;
  /** The base URL, including the API version path. */
  readonly base: string;
  /** Closes the server and drops every open connection. */
  close(): Promise<void>;
}

/**
 * Starts a local HTTP server.
 *
 * @param handler - Answers each request.
 * @returns The server's base URL and a function that closes it.
 */
export async function listen(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<LocalServer> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    port,
    base: `http://127.0.0.1:${String(port)}/v1.1`,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => {
        server.close(resolve);
      });
    },
  };
}
