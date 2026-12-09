import type { Exchange } from './call.ts';
import type { ClientConfig } from './config.ts';
import { REQUEST_TIMEOUT_OTHER } from './defaults.ts';
import { Reply } from './reply.ts';
import type { Seams } from './seams.ts';
import { abortReason } from './seams.ts';

/** The reason an attempt's own timer aborted it: the time to headers or the body inactivity limit passed. */
class AttemptTimeout extends Error {
  constructor() {
    super('The attempt timed out.');
    this.name = 'AttemptTimeout';
  }
}

/** What one attempt produced: a response, or a failure to get a whole one. */
export interface Sent {
  /** The response, or the headers of a response whose body failed to arrive; null when nothing arrived. */
  readonly reply: Reply | null;
  /** Whether the attempt's own timer ended it. */
  readonly timedOut: boolean;
  /** Why no whole response arrived; null when `reply` is whole. */
  readonly error: unknown;
  readonly sentAt: number;
  /** The attempt's time to headers, in milliseconds. */
  readonly timeout: number;
}

async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    if (signal.aborted) {
      reject(abortReason(signal));
      return;
    }
    onAbort = () => {
      reject(abortReason(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    if (onAbort !== undefined) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

const SPACE = 0x20;
const NEWLINE = 0x0a;
const RETURN = 0x0d;
const TAB = 0x09;
const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const OPEN_BRACE = 0x7b;
const CLOSE_BRACE = 0x7d;
const OPEN_BRACKET = 0x5b;
const CLOSE_BRACKET = 0x5d;

function isWhitespace(byte: number | undefined): boolean {
  return byte === SPACE || byte === NEWLINE || byte === RETURN || byte === TAB;
}

/**
 * Whether a body starts like a JSON object or array and ends before that document closes: a scan of its
 * brackets and strings, with no allocation, so a body cut off anywhere inside the document is found.
 */
function endsBeforeJsonDoes(body: Uint8Array): boolean {
  let start = 0;
  while (start < body.length && isWhitespace(body[start])) {
    start += 1;
  }
  if (body[start] !== OPEN_BRACE && body[start] !== OPEN_BRACKET) {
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
      } else if (byte === BACKSLASH) {
        escaped = true;
      } else if (byte === QUOTE) {
        inString = false;
      }
    } else if (byte === QUOTE) {
      inString = true;
    } else if (byte === OPEN_BRACE || byte === OPEN_BRACKET) {
      depth += 1;
    } else if (byte === CLOSE_BRACE || byte === CLOSE_BRACKET) {
      depth -= 1;
      if (depth === 0) {
        return false;
      }
    }
  }
  return true;
}

/** Sends one attempt of a request over a `fetch` and reads its whole body, under the attempt's own timers. */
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
    const { body, timeout } = this.#sendEffect(exchange);
    const sentAt = this.#seams.now();
    this.#seams.onAttempt?.(timeout);
    const controller = new AbortController();
    const signal =
      spec.signal === undefined
        ? controller.signal
        : AbortSignal.any([spec.signal, controller.signal]);
    const cancelHeaderTimer = this.#seams.setTimer(timeout, () => {
      controller.abort(new AttemptTimeout());
    });
    let response: Response;
    try {
      const send = this.#config.httpClient ?? fetch;
      response = await abortable(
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
      return this.#failure(exchange, error, { sentAt, timeout, response: null });
    } finally {
      cancelHeaderTimer();
    }
    try {
      const reply = await this.#readReply(exchange, response, signal, controller);
      return { reply, timedOut: false, error: null, sentAt, timeout };
    } catch (error) {
      return this.#failure(exchange, error, { sentAt, timeout, response });
    }
  }

  #sendEffect(exchange: Exchange): { readonly body: string | null; readonly timeout: number } {
    const { spec } = exchange;
    const remaining = spec.waitBound?.remaining() ?? null;
    let timeout =
      remaining === null ? spec.requestTimeout : Math.min(spec.requestTimeout, remaining);
    timeout = Math.max(1, timeout);
    let body: Readonly<Record<string, unknown>> | null = spec.body;
    const state = spec.searchState;
    if (exchange.isPost && state !== null) {
      let asyncValue = state.asyncRetry || state.asyncFirst;
      if (spec.asyncDecider !== null && !asyncValue) {
        asyncValue = spec.asyncDecider(timeout);
      }
      body = { ...body, async: asyncValue };
      if (asyncValue && spec.timeoutIsDefault) {
        timeout = Math.min(timeout, REQUEST_TIMEOUT_OTHER);
      }
    }
    return { body: body === null ? null : JSON.stringify(body), timeout };
  }

  #headers(exchange: Exchange, hasBody: boolean): Record<string, string> {
    const headers: Record<string, string> = Object.fromEntries([
      ['Accept', 'application/json'],
      ['User-Agent', this.#config.userAgent],
      ['X-Api-Key', this.#config.apiKey],
    ]);
    if (hasBody) {
      headers['Content-Type'] = 'application/json';
    }
    const key = exchange.spec.idempotencyKey;
    if (exchange.isPost && key !== null) {
      headers['Idempotency-Key'] = key;
    }
    return headers;
  }

  #failure(
    exchange: Exchange,
    error: unknown,
    context: {
      readonly sentAt: number;
      readonly timeout: number;
      readonly response: Response | null;
    },
  ): Sent {
    const { signal } = exchange.spec;
    if (signal?.aborted === true) {
      throw abortReason(signal);
    }
    const { response, sentAt, timeout } = context;
    const partial =
      response === null
        ? null
        : new Reply(response.status, this.#pairs(response), new Uint8Array(0), this.#seams.now());
    return { reply: partial, timedOut: error instanceof AttemptTimeout, error, sentAt, timeout };
  }

  #pairs(response: Response): readonly (readonly [string, string])[] {
    const pairs: (readonly [string, string])[] = [];
    response.headers.forEach((value, name) => {
      pairs.push([name, value]);
    });
    return pairs;
  }

  async #readReply(
    exchange: Exchange,
    response: Response,
    signal: AbortSignal,
    controller: AbortController,
  ): Promise<Reply> {
    const headers = this.#pairs(response);
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    if (reader !== undefined) {
      let finished = false;
      while (!finished) {
        const left = exchange.spec.waitBound?.remaining();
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
          const { done, value } = await abortable(reader.read(), signal);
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
    }
    const body = concat(chunks);
    // `fetch` decodes the Content-Encoding itself and doesn't say when a compressed stream ended early, so a
    // compressed 2xx body that starts like a JSON document and stops before one can end counts as a cut-off
    // transfer. Any other compressed body is a complete response the decoder judges.
    const encoding = response.headers.get('content-encoding');
    if (
      response.status >= 200 &&
      response.status < 300 &&
      encoding !== null &&
      encoding.toLowerCase() !== 'identity' &&
      endsBeforeJsonDoes(body)
    ) {
      throw new TypeError('terminated', { cause: new Error('the compressed body ended early') });
    }
    if (response.redirected) {
      // An injected `fetch` that followed a redirect: the answer came from another host, so it counts as the
      // redirect it was and never as the API's own response.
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
