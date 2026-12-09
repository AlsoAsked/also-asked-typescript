import { APIConnectionError, APITimeoutError } from '../errors/transport.ts';
import type { ResponseMeta } from '../models.ts';
import { Call } from './call.ts';
import type { ClientConfig } from './config.ts';
import { typedBody } from './decode.ts';
import { REQUEST_TIMEOUT_OTHER } from './defaults.ts';
import { metaFields, outcomeUnknownError, waitTimeoutError } from './failures.ts';
import { makeError } from './make-error.ts';
import { requestSuffix } from './messages.ts';
import { type Action, type Bound, backoff, boundedDelay, classify } from './policy.ts';
import { Reply } from './reply.ts';
import { metaOf, ResponseErrors } from './response-errors.ts';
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
interface Sent {
  readonly reply: Reply | null;
  readonly timedOut: boolean;
  readonly error: unknown;
  readonly sentAt: number;
  readonly confirmedDeleted: boolean;
}

/** A successful response and its metadata. */
export interface Outcome {
  readonly reply: Reply;
  readonly meta: ResponseMeta;
}

const RETRIED = Symbol('retried');

async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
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

function endsLikeJson(body: Uint8Array): boolean {
  let end = body.length - 1;
  while (
    end >= 0 &&
    (body[end] === 0x20 || body[end] === 0x0a || body[end] === 0x0d || body[end] === 0x09)
  ) {
    end -= 1;
  }
  return body[end] === 0x7d || body[end] === 0x5d;
}

/** Sends the SDK's requests with the contract's retry policy over a `fetch`. */
export class Transport {
  readonly config: ClientConfig;
  readonly seams: Seams;
  readonly errors: ResponseErrors;

  constructor(config: ClientConfig, seams: Seams) {
    this.config = config;
    this.seams = seams;
    this.errors = new ResponseErrors(() => seams.now());
  }

  /**
   * Sends one logical request with the contract's retry policy.
   *
   * @param call - The call's state.
   * @returns The successful response and its metadata.
   */
  async request(call: Call): Promise<Outcome> {
    let finished: Outcome | null = null;
    while (finished === null) {
      this.#raiseIfBounded(call);
      call.signal?.throwIfAborted();
      call.attemptNumber += 1;
      const sent = await this.#attempt(call);
      call.lastAttemptAt = sent.sentAt;
      const { reply } = sent;
      let retried = false;
      if (reply !== null) {
        call.record(reply);
        call.lastResponseAt = reply.arrivedAt;
        this.#rememberIdentity(call);
        const outcome = await this.#handleResponse(call, sent, reply);
        retried = outcome === RETRIED;
        finished = outcome === RETRIED ? null : outcome;
      }
      if (finished === null && !retried) {
        this.#rememberIdentity(call);
        await this.#retryConnection(call, sent, reply);
      }
    }
    return finished;
  }

  async #handleResponse(
    call: Call,
    sent: Sent,
    reply: Reply,
  ): Promise<Outcome | typeof RETRIED | null> {
    if (sent.error === null) {
      if (sent.confirmedDeleted) {
        return this.#finish(call, reply);
      }
      const action = this.#classify(call, reply);
      if (action.kind === 'done') {
        return this.#finish(call, reply);
      }
      if (action.kind === 'retry') {
        await this.#retry(call, action, reply);
        return RETRIED;
      }
      throw this.errors.errorFor(reply, call);
    }
    if (reply.status >= 300) {
      const action = this.#classify(call, reply);
      if (action.kind === 'retry') {
        await this.#retry(call, action, reply);
        return RETRIED;
      }
      throw this.errors.errorFor(reply, call);
    }
    return null;
  }

  #finish(call: Call, reply: Reply): Outcome {
    reply.requestIds = [...call.requestIds];
    reply.rayIds = [...call.rayIds];
    reply.attempts = call.attemptNumber;
    this.#rememberIdentity(call);
    return { reply, meta: metaOf(reply, call.idempotencyKey) };
  }

  #classify(call: Call, reply: Reply): Action {
    return classify(
      {
        status: reply.status,
        typedStatus: this.errors.typedStatus(reply),
        isPost: call.isPost,
        poll: call.poll,
        retryAfter: this.errors.retryAfter(reply),
        retryNumber: call.retryNumber + 1,
        conflictAttempt: call.conflictAttempt + 1,
        maxRetryWait: call.maxRetryWait,
      },
      () => this.seams.random(),
    );
  }

  async #retry(
    call: Call,
    action: Extract<Action, { kind: 'retry' }>,
    reply: Reply,
  ): Promise<void> {
    call.lastFailureRetryable = !action.rateLimited;
    if (action.ambiguous) {
      call.markAmbiguous();
      call.markAsync();
    }
    if (action.conflict) {
      call.conflictAttempt += 1;
      if (call.searchState !== null) {
        call.searchState.conflictSeen = true;
        if (call.conflictBound?.expired() === true) {
          call.searchState.conflictBudgetExhausted = true;
        }
      }
    } else if (!(call.poll && action.rateLimited)) {
      call.retryNumber += 1;
      if (call.retryNumber > call.maxRetries) {
        throw this.errors.errorFor(reply, call);
      }
    }
    // Only a 409's sleep is cut at the conflict budget; 429 and backoff sleeps answer to the wait timeout.
    const bounds: (Bound | null)[] = [call.waitBound];
    if (action.conflict) {
      bounds.push(call.conflictBound);
    }
    const { sleep, cut } = boundedDelay(action.delay, bounds);
    await this.seams.sleep(sleep, call.signal);
    if (cut) {
      if (action.conflict && call.searchState !== null) {
        call.searchState.conflictBudgetExhausted = true;
      }
      throw this.#deadlineExpired(call, reply);
    }
  }

  async #retryConnection(call: Call, sent: Sent, reply: Reply | null): Promise<void> {
    call.markAmbiguous();
    call.lastFailureRetryable = true;
    this.#raiseIfBounded(call);
    if (call.retryNumber >= call.maxRetries) {
      throw this.#connectionError(call, sent);
    }
    call.retryNumber += 1;
    const { sleep, cut } = boundedDelay(backoff(call.retryNumber, this.seams.random()), [
      call.waitBound,
    ]);
    await this.seams.sleep(sleep, call.signal);
    if (cut) {
      throw this.#deadlineExpired(call, reply);
    }
    call.markAsync();
  }

  #sendEffect(call: Call): { readonly body: string | null; readonly timeout: number } {
    const remaining = call.waitBound?.remaining() ?? null;
    let timeout =
      remaining === null ? call.requestTimeout : Math.min(call.requestTimeout, remaining);
    timeout = Math.max(1, timeout);
    let body: Readonly<Record<string, unknown>> | null = call.body;
    const state = call.searchState;
    if (call.isPost && state !== null) {
      let asyncValue = state.asyncRetry || state.asyncFirst;
      if (call.asyncDecider !== null && !asyncValue) {
        asyncValue = call.asyncDecider(timeout);
      }
      body = { ...body, async: asyncValue };
      if (asyncValue && call.timeoutIsDefault) {
        timeout = Math.min(timeout, REQUEST_TIMEOUT_OTHER);
      }
    }
    return { body: body === null ? null : JSON.stringify(body), timeout };
  }

  #headers(call: Call, hasBody: boolean): Record<string, string> {
    const headers: Record<string, string> = Object.fromEntries([
      ['Accept', 'application/json'],
      ['User-Agent', this.config.userAgent],
      ['X-Api-Key', this.config.apiKey],
    ]);
    if (hasBody) {
      headers['Content-Type'] = 'application/json';
    }
    if (call.isPost && call.idempotencyKey !== null) {
      headers['Idempotency-Key'] = call.idempotencyKey;
    }
    return headers;
  }

  async #attempt(call: Call): Promise<Sent> {
    const { body, timeout } = this.#sendEffect(call);
    const sentAt = this.seams.now();
    this.seams.onAttempt?.(timeout);
    const controller = new AbortController();
    const signal =
      call.signal === undefined
        ? controller.signal
        : AbortSignal.any([call.signal, controller.signal]);
    const cancelHeaderTimer = this.seams.setTimer(timeout, () => {
      controller.abort(new AttemptTimeout());
    });
    let response: Response;
    try {
      const send = this.config.httpClient ?? fetch;
      response = await abortable(
        send(this.config.baseUrl + call.path, {
          method: call.method,
          headers: this.#headers(call, body !== null),
          ...(body === null ? {} : { body }),
          redirect: 'manual',
          signal,
        }),
        signal,
      );
    } catch (error) {
      return this.#failure(call, error, sentAt, null);
    } finally {
      cancelHeaderTimer();
    }
    let reply: Reply;
    try {
      reply = await this.#readReply(call, response, signal, controller);
    } catch (error) {
      return this.#failure(call, error, sentAt, response);
    }
    if (this.#needsDeleteConfirmation(call, reply)) {
      const confirmed = await this.#confirmDeleted(call, timeout);
      return { reply, timedOut: false, error: null, sentAt, confirmedDeleted: confirmed };
    }
    return { reply, timedOut: false, error: null, sentAt, confirmedDeleted: false };
  }

  #failure(call: Call, error: unknown, sentAt: number, response: Response | null): Sent {
    if (call.signal?.aborted === true) {
      throw abortReason(call.signal);
    }
    const timedOut = error instanceof AttemptTimeout;
    const partial =
      response === null
        ? null
        : new Reply(response.status, this.#pairs(response), new Uint8Array(0), this.seams.now());
    return { reply: partial, timedOut, error, sentAt, confirmedDeleted: false };
  }

  #pairs(response: Response): readonly (readonly [string, string])[] {
    const pairs: (readonly [string, string])[] = [];
    response.headers.forEach((value, name) => {
      pairs.push([name, value]);
    });
    return pairs;
  }

  async #readReply(
    call: Call,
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
        const left = call.waitBound?.remaining();
        if (left !== undefined && left <= 0) {
          controller.abort(new AttemptTimeout());
        }
        const limit = Math.max(
          1,
          left === undefined
            ? this.seams.bodyInactivityLimit
            : Math.min(this.seams.bodyInactivityLimit, left),
        );
        const cancelTimer = this.seams.setTimer(limit, () => {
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
    // 2xx JSON body that was compressed and doesn't end like a JSON document counts as a cut-off transfer.
    const encoding = response.headers.get('content-encoding');
    if (
      response.status >= 200 &&
      response.status < 300 &&
      encoding !== null &&
      encoding.toLowerCase() !== 'identity' &&
      body.length > 0 &&
      !endsLikeJson(body)
    ) {
      throw new TypeError('terminated', { cause: new Error('the compressed body ended early') });
    }
    return new Reply(response.status, headers, body, this.seams.now());
  }

  #needsDeleteConfirmation(call: Call, reply: Reply): boolean {
    return (
      call.method === 'DELETE' &&
      reply.status === 404 &&
      call.attemptNumber > 1 &&
      call.lastFailureRetryable &&
      call.deleteSearchId !== null &&
      typedBody(reply.body).type === 'not_found'
    );
  }

  /** After a retried DELETE's typed `not_found`, confirms the deletion with one GET. */
  async #confirmDeleted(call: Call, requestTimeout: number): Promise<boolean> {
    const confirm = new Call('GET', `/search/${call.deleteSearchId ?? ''}`);
    confirm.requestTimeout = requestTimeout;
    confirm.maxRetries = 0;
    confirm.signal = call.signal;
    confirm.waitBound = call.waitBound;
    try {
      const { reply } = await this.request(confirm);
      const { object } = typedBody(reply.body);
      return object?.['deleted'] === true;
    } catch (error) {
      if (call.signal?.aborted === true) {
        throw error;
      }
      return false;
    }
  }

  #rememberIdentity(call: Call): void {
    if (call.searchState !== null) {
      call.searchState.lastIdentity = call.identity();
    }
  }

  #raiseIfBounded(call: Call): void {
    if (call.waitBound?.expired() === true) {
      throw this.#deadlineExpired(call, null);
    }
  }

  #deadlineExpired(call: Call, reply: Reply | null): Error {
    const state = call.searchState;
    if (state !== null && (state.ambiguous || call.ambiguous)) {
      return this.#outcomeUnknown(call, reply, undefined);
    }
    const knownId = call.searchId ?? state?.searchId ?? null;
    if (knownId !== null) {
      const meta = reply === null ? null : metaOf(reply, call.idempotencyKey);
      return waitTimeoutError(knownId, {
        key: call.idempotencyKey,
        lastSearch: state?.lastSearch ?? null,
        identity: call.attemptNumber > 0 ? call.identity() : null,
        meta: meta ?? state?.lastMeta ?? null,
        retryAfter: reply === null ? null : this.errors.retryAfter(reply),
      });
    }
    if (reply?.status === 429) {
      return this.errors.errorFor(reply, call);
    }
    const message = `The call's time limit passed before a response arrived.${requestSuffix(call.identity())}`;
    return makeError(APITimeoutError, message, {
      requestIds: call.requestIds,
      rayIds: call.rayIds,
      attempts: call.attemptNumber,
      idempotencyKey: call.idempotencyKey ?? undefined,
    });
  }

  #connectionError(call: Call, sent: Sent): Error {
    if (call.isPost && call.searchState !== null && call.ambiguous) {
      const cause = makeError(
        sent.timedOut ? APITimeoutError : APIConnectionError,
        (sent.timedOut ? 'The request timed out.' : 'No response from the AlsoAsked API.') +
          requestSuffix(call.identity()),
        {
          requestIds: call.requestIds,
          rayIds: call.rayIds,
          attempts: call.attemptNumber,
          idempotencyKey: call.idempotencyKey ?? undefined,
          searchId: call.searchState.searchId ?? undefined,
        },
        sent.error,
      );
      return this.#outcomeUnknown(call, sent.reply, cause);
    }
    const meta = sent.reply === null ? null : metaOf(sent.reply, call.idempotencyKey);
    return makeError(
      sent.timedOut ? APITimeoutError : APIConnectionError,
      (sent.timedOut ? 'The request timed out.' : 'No response from the AlsoAsked API.') +
        requestSuffix(call.identity()),
      {
        requestIds: call.requestIds,
        rayIds: call.rayIds,
        attempts: call.attemptNumber,
        idempotencyKey: call.idempotencyKey ?? undefined,
        searchId: call.searchId ?? call.searchState?.searchId ?? undefined,
        ...metaFields(meta),
      },
      sent.error,
    );
  }

  #outcomeUnknown(call: Call, reply: Reply | null, cause: unknown): Error {
    const state = call.searchState;
    if (state === null) {
      return new Error('outcome-unknown needs search state');
    }
    return outcomeUnknownError(state, {
      attempts: call.attemptNumber,
      identity: call.identity(),
      meta: reply === null ? null : metaOf(reply, state.idempotencyKey),
      retryAfter: reply === null ? null : this.errors.retryAfter(reply),
      cause,
    });
  }
}
