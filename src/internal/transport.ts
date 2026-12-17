import { concatBytes } from './bytes.ts';
import type { Exchange } from './call.ts';
import type { ClientConfig } from './config.ts';
import { REQUEST_TIMEOUT_OTHER } from './defaults.ts';
import { isRecord } from './guards.ts';
import { isDecodedEncoding, Reply } from './reply.ts';
import { raceAbort, type Seams } from './seams.ts';

/** The largest delay `AbortSignal.timeout` takes on Node; a longer timeout waits this long. */
const MAX_ABORT_TIMEOUT = 2 ** 31 - 1;

function isResponse(value: unknown): value is Response {
  if (!isRecord(value)) {
    return false;
  }
  const headers = value['headers'];
  return (
    typeof value['status'] === 'number' &&
    isRecord(headers) &&
    typeof headers['forEach'] === 'function'
  );
}

/** An injected `httpClient` returned a value that isn't a `Response`. */
export class InvalidResponseError extends TypeError {
  constructor() {
    super('The httpClient did not return a Response.');
  }
}

/**
 * Whether a decoded body starts like a JSON object or array and ends before that document closes. Node, Bun and
 * Deno decode gzip and deflate inside `fetch` with a lenient final flush, so a compressed stream cut inside its
 * JSON reaches the SDK as a shorter valid-looking body; this detects that cut body.
 */
function endsBeforeJsonDoes(body: Uint8Array): boolean {
  let start = 0;
  while (
    start < body.length &&
    (body[start] === 0x20 || body[start] === 0x0a || body[start] === 0x0d || body[start] === 0x09)
  ) {
    start += 1;
  }
  if (body[start] !== 0x7b && body[start] !== 0x5b) {
    return false;
  }
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < body.length; index += 1) {
    const byte = body[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (byte === 0x5c) {
        escaped = true;
      } else if (byte === 0x22) {
        inString = false;
      }
    } else if (byte === 0x22) {
      inString = true;
    } else if (byte === 0x7b || byte === 0x5b) {
      depth += 1;
    } else if (byte === 0x7d || byte === 0x5d) {
      depth -= 1;
      if (depth === 0) {
        return false;
      }
    }
  }
  return true;
}

function isTimeoutError(error: unknown): boolean {
  return isRecord(error) && error['name'] === 'TimeoutError';
}

/** The reason an attempt's own timer aborted it: the time to headers or the body inactivity limit passed. */
class AttemptTimeout extends Error {
  constructor() {
    super('The attempt timed out.');
    this.name = 'AttemptTimeout';
  }
}

/** What every attempt records: when it was sent and the time to headers it was given. */
interface AttemptFacts {
  readonly sentAt: number;
  /** The attempt's time to headers, in milliseconds. */
  readonly timeout: number;
}

/** An attempt that got no whole response, and why. */
interface Failure {
  readonly error: unknown;
  /** Whether the attempt's own timer ended it. */
  readonly timedOut: boolean;
}

/**
 * What one attempt produced: a whole response, the headers of one whose body failed to arrive, or nothing.
 */
export type Sent = AttemptFacts &
  (
    | { readonly kind: 'whole'; readonly reply: Reply }
    | ({ readonly kind: 'partial'; readonly reply: Reply } & Failure)
    | ({ readonly kind: 'none' } & Failure)
  );

/** An attempt that got no whole response. */
export type FailedSent = Exclude<Sent, { readonly kind: 'whole' }>;

/** Sends one attempt of a request over a `fetch` and reads its whole body under the stack's and read timers. */
export class Transport {
  readonly #config: ClientConfig;
  readonly #seams: Seams;

  constructor(config: ClientConfig, seams: Seams) {
    this.#config = config;
    this.#seams = seams;
  }

  /**
   * Sends the next attempt of an exchange.
   *
   * @param exchange - The request and its retry state.
   * @returns The response or the failure; it throws only when the caller's own signal aborted.
   */
  async attempt(exchange: Exchange): Promise<Sent> {
    const { spec } = exchange;
    const { body, timeout } = this.#prepare(exchange);
    const facts: AttemptFacts = { sentAt: this.#seams.now(), timeout };
    this.#config.logger?.(
      `request ${spec.method} ${spec.path} attempt ${String(exchange.attemptNumber)} (timeout ${String(timeout)} ms)`,
    );
    this.#seams.onAttempt?.(timeout);
    const timeoutSignal = AbortSignal.timeout(Math.min(timeout, MAX_ABORT_TIMEOUT));
    const controller = new AbortController();
    const signal = AbortSignal.any([
      timeoutSignal,
      controller.signal,
      ...(spec.signal === undefined ? [] : [spec.signal]),
    ]);
    let received: unknown;
    try {
      const send = this.#config.httpClient ?? fetch;
      received = await raceAbort(
        send(this.#config.baseUrl + spec.path + spec.query, {
          method: spec.method,
          headers: this.#headers(exchange, body !== null),
          ...(body === null ? {} : { body }),
          redirect: 'manual',
          signal,
        }),
        signal,
      );
    } catch (error) {
      return this.#failedAttempt(exchange, error, facts, null, controller, timeoutSignal);
    }
    if (!isResponse(received)) {
      return { kind: 'none', error: new InvalidResponseError(), timedOut: false, ...facts };
    }
    const response = received;
    try {
      const reply = await this.#readReply(exchange, response, signal, controller);
      return { kind: 'whole', reply, ...facts };
    } catch (error) {
      return this.#failedAttempt(exchange, error, facts, response, controller, timeoutSignal);
    }
  }

  /** Returns the body to send and the time to headers: shortened to the wait bound, and for an async POST. */
  #prepare(exchange: Exchange): { readonly body: string | null; readonly timeout: number } {
    const { spec } = exchange;
    const remaining = exchange.attemptWaitBound?.remaining();
    let timeout = Math.max(
      1,
      remaining === undefined ? spec.requestTimeout : Math.min(spec.requestTimeout, remaining),
    );
    if (!exchange.isPost || spec.search === null) {
      return { body: spec.body === null ? null : JSON.stringify(spec.body), timeout };
    }
    const asynchronous = spec.search.wantsAsync(timeout);
    if (asynchronous && spec.timeoutIsDefault) {
      timeout = Math.min(timeout, REQUEST_TIMEOUT_OTHER);
    }
    return { body: JSON.stringify({ ...spec.body, async: asynchronous }), timeout };
  }

  #headers(exchange: Exchange, hasBody: boolean): Record<string, string> {
    // biome-ignore-start lint/style/useNamingConvention: HTTP header names aren't camelCase
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': this.#config.userAgent,
      'X-Api-Key': this.#config.apiKey,
    };
    // biome-ignore-end lint/style/useNamingConvention: HTTP header names aren't camelCase
    if (hasBody) {
      headers['Content-Type'] = 'application/json';
    }
    const key = exchange.spec.idempotencyKey;
    if (exchange.isPost && key !== null) {
      headers['Idempotency-Key'] = key;
    }
    return headers;
  }

  /**
   * Describes an attempt that got no whole response, or rethrows the abort when the caller's own signal ended
   * it: that is the caller's decision, not a failure to retry.
   */
  #failedAttempt(
    exchange: Exchange,
    error: unknown,
    facts: AttemptFacts,
    response: Response | null,
    controller: AbortController,
    timeoutSignal: AbortSignal,
  ): FailedSent {
    const { signal } = exchange.spec;
    signal?.throwIfAborted();
    // The controller's reason, not the thrown error: an injected `fetch` may reject with its own abort error.
    const failure: Failure = {
      error,
      timedOut:
        controller.signal.reason instanceof AttemptTimeout ||
        timeoutSignal.aborted ||
        isTimeoutError(error),
    };
    if (response === null) {
      return { kind: 'none', ...failure, ...facts };
    }
    const reply = new Reply(
      response.status,
      this.#pairs(response),
      new Uint8Array(0),
      this.#seams.now(),
    );
    return { kind: 'partial', reply, ...failure, ...facts };
  }

  #pairs(response: Response): readonly (readonly [string, string])[] {
    const pairs: (readonly [string, string])[] = [];
    response.headers.forEach((value, name) => {
      pairs.push([name, value]);
    });
    return pairs;
  }

  /** Reads the whole body, each read under the body inactivity limit and the wait bound. */
  async #readBody(
    exchange: Exchange,
    response: Response,
    signal: AbortSignal,
    controller: AbortController,
  ): Promise<Uint8Array> {
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    if (reader === undefined) {
      return new Uint8Array(0);
    }
    let finished = false;
    while (!finished) {
      const left = exchange.attemptWaitBound?.remaining();
      const limit = Math.max(
        1,
        left === undefined
          ? this.#seams.bodyInactivityLimit
          : Math.min(this.#seams.bodyInactivityLimit, left),
      );
      const cancelTimer = this.#seams.setTimer(limit, () => {
        controller.abort(new AttemptTimeout());
      });
      try {
        const { done, value } = await raceAbort(reader.read(), signal);
        finished = done;
        if (!done) {
          chunks.push(value);
        }
      } catch (error) {
        await reader.cancel().catch(() => undefined);
        throw error;
      } finally {
        cancelTimer();
      }
    }
    return concatBytes(chunks);
  }

  async #readReply(
    exchange: Exchange,
    response: Response,
    signal: AbortSignal,
    controller: AbortController,
  ): Promise<Reply> {
    const headers = this.#pairs(response);
    const body = await this.#readBody(exchange, response, signal, controller);
    const encoding = response.headers.get('content-encoding');
    if (
      response.status >= 200 &&
      response.status < 300 &&
      body.length > 0 &&
      encoding !== null &&
      isDecodedEncoding(encoding) &&
      endsBeforeJsonDoes(body)
    ) {
      throw new Error('the compressed body ended early');
    }
    if (response.redirected) {
      // An injected `fetch` that followed a redirect: the answer came from another host, so it counts as the
      // redirect it was (a 302 with the final URL as its Location) and never as the API's own response.
      return new Reply(
        302,
        [...headers, ['location', response.url]],
        new Uint8Array(0),
        this.#seams.now(),
      );
    }
    return new Reply(response.status, headers, body, this.#seams.now());
  }
}
