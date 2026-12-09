import { APIConnectionError, APITimeoutError } from '../errors/transport.ts';
import type { ResponseMeta } from '../models.ts';
import { Exchange, type RequestSpec, requestSpec, type SearchState } from './call.ts';
import { typedBody } from './decode.ts';
import { metaFields, outcomeUnknownError, waitTimeoutError } from './failures.ts';
import { makeError } from './make-error.ts';
import { requestSuffix } from './messages.ts';
import { type Action, type Bound, backoff, boundedDelay, classify } from './policy.ts';
import type { Reply } from './reply.ts';
import { metaOf, type ResponseErrors } from './response-errors.ts';
import type { Seams } from './seams.ts';
import type { Sent, Transport } from './transport.ts';

/** A successful response, its metadata and the exchange that got it. */
export interface Outcome {
  readonly reply: Reply;
  readonly meta: ResponseMeta;
  readonly exchange: Exchange;
}

/** What one attempt led to: a finished request, another attempt, or a failure to get a whole response. */
type Step = Outcome | 'retried' | 'no-response';

/** Sends a request with the contract's retry policy, one attempt at a time over a {@link Transport}. */
export class RetryLoop {
  readonly #transport: Transport;
  readonly #errors: ResponseErrors;
  readonly #seams: Seams;

  constructor(transport: Transport, errors: ResponseErrors, seams: Seams) {
    this.#transport = transport;
    this.#errors = errors;
    this.#seams = seams;
  }

  /**
   * Sends one logical request with the contract's retry policy.
   *
   * @param spec - What to send.
   * @returns The successful response and its metadata.
   */
  async request(spec: RequestSpec): Promise<Outcome> {
    const exchange = new Exchange(spec);
    let outcome: Outcome | null = null;
    while (outcome === null) {
      this.#raiseIfBounded(exchange);
      spec.signal?.throwIfAborted();
      exchange.attemptNumber += 1;
      const sent = await this.#transport.attempt(exchange);
      exchange.lastAttemptAt = sent.sentAt;
      const step = await this.#step(exchange, sent);
      if (typeof step === 'object') {
        outcome = step;
      } else if (step === 'no-response') {
        await this.#retryConnection(exchange, sent);
      }
    }
    return outcome;
  }

  async #step(exchange: Exchange, sent: Sent): Promise<Step> {
    const { reply } = sent;
    if (reply === null) {
      this.#rememberIdentity(exchange);
      return 'no-response';
    }
    exchange.record(reply);
    exchange.lastResponseAt = reply.arrivedAt;
    this.#rememberIdentity(exchange);
    const step = await this.#handleResponse(exchange, sent, reply);
    if (step === 'no-response') {
      this.#rememberIdentity(exchange);
    }
    return step;
  }

  async #handleResponse(exchange: Exchange, sent: Sent, reply: Reply): Promise<Step> {
    if (sent.error !== null && reply.status < 300) {
      return 'no-response';
    }
    if (sent.error === null && (await this.#confirmedDeleted(exchange, reply, sent.timeout))) {
      return this.#finish(exchange, reply);
    }
    const action = this.#classify(exchange, reply);
    if (action.kind === 'done' && sent.error === null) {
      return this.#finish(exchange, reply);
    }
    if (action.kind === 'retry') {
      await this.#retry(exchange, action, reply);
      return 'retried';
    }
    throw this.#errors.errorFor(reply, exchange);
  }

  #finish(exchange: Exchange, reply: Reply): Outcome {
    reply.requestIds = [...exchange.requestIds];
    reply.rayIds = [...exchange.rayIds];
    reply.attempts = exchange.attemptNumber;
    this.#rememberIdentity(exchange);
    return { reply, meta: metaOf(reply, exchange.spec.idempotencyKey), exchange };
  }

  #classify(exchange: Exchange, reply: Reply): Action {
    return classify(
      {
        status: reply.status,
        typedStatus: this.#errors.typedStatus(reply),
        isPost: exchange.isPost,
        poll: exchange.spec.poll,
        retryAfter: this.#errors.retryAfter(reply),
        retryNumber: exchange.retryNumber + 1,
        conflictAttempt: exchange.conflictAttempt + 1,
        maxRetryWait: exchange.spec.maxRetryWait,
      },
      () => this.#seams.random(),
    );
  }

  async #retry(
    exchange: Exchange,
    action: Extract<Action, { kind: 'retry' }>,
    reply: Reply,
  ): Promise<void> {
    const { spec } = exchange;
    exchange.lastFailureRetryable = !action.rateLimited;
    if (action.ambiguous) {
      exchange.markAmbiguous();
      exchange.markAsync();
    }
    if (action.conflict) {
      exchange.conflictAttempt += 1;
      if (spec.searchState !== null) {
        spec.searchState.conflictSeen = true;
        if (spec.conflictBound?.expired() === true) {
          spec.searchState.conflictBudgetExhausted = true;
        }
      }
    } else if (!(spec.poll && action.rateLimited)) {
      exchange.retryNumber += 1;
      if (exchange.retryNumber > spec.maxRetries) {
        throw this.#errors.errorFor(reply, exchange);
      }
    }
    // Only a 409's sleep is cut at the conflict budget; 429 and backoff sleeps answer to the wait timeout.
    const bounds: (Bound | null)[] = [spec.waitBound];
    if (action.conflict) {
      bounds.push(spec.conflictBound);
    }
    const { sleep, cut } = boundedDelay(action.delay, bounds);
    await this.#seams.sleep(sleep, spec.signal);
    if (cut) {
      if (action.conflict && spec.searchState !== null) {
        spec.searchState.conflictBudgetExhausted = true;
      }
      throw this.#deadlineExpired(exchange, reply);
    }
  }

  async #retryConnection(exchange: Exchange, sent: Sent): Promise<void> {
    const { spec } = exchange;
    exchange.markAmbiguous();
    exchange.lastFailureRetryable = true;
    this.#raiseIfBounded(exchange);
    if (exchange.retryNumber >= spec.maxRetries) {
      throw this.#connectionError(exchange, sent);
    }
    exchange.retryNumber += 1;
    const { sleep, cut } = boundedDelay(backoff(exchange.retryNumber, this.#seams.random()), [
      spec.waitBound,
    ]);
    await this.#seams.sleep(sleep, spec.signal);
    if (cut) {
      throw this.#deadlineExpired(exchange, sent.reply);
    }
    exchange.markAsync();
  }

  /** After a retried DELETE's typed `not_found`, confirms the deletion with one GET. */
  async #confirmedDeleted(
    exchange: Exchange,
    reply: Reply,
    requestTimeout: number,
  ): Promise<boolean> {
    const { spec } = exchange;
    const searchId = spec.deleteSearchId;
    if (
      searchId === null ||
      spec.method !== 'DELETE' ||
      reply.status !== 404 ||
      exchange.attemptNumber <= 1 ||
      !exchange.lastFailureRetryable ||
      typedBody(reply.body).type !== 'not_found'
    ) {
      return false;
    }
    try {
      const { reply: confirmation } = await this.request(
        requestSpec(
          {
            requestTimeout,
            timeoutIsDefault: false,
            maxRetries: 0,
            maxRetryWait: spec.maxRetryWait,
          },
          {
            method: 'GET',
            path: `/search/${encodeURIComponent(searchId)}`,
            signal: spec.signal,
            waitBound: spec.waitBound,
          },
        ),
      );
      return typedBody(confirmation.body).object?.['deleted'] === true;
    } catch (error) {
      if (spec.signal?.aborted === true) {
        throw error;
      }
      return false;
    }
  }

  #rememberIdentity(exchange: Exchange): void {
    if (exchange.spec.searchState !== null) {
      exchange.spec.searchState.lastIdentity = exchange.identity();
    }
  }

  #raiseIfBounded(exchange: Exchange): void {
    if (exchange.spec.waitBound?.expired() === true) {
      throw this.#deadlineExpired(exchange, null);
    }
  }

  #deadlineExpired(exchange: Exchange, reply: Reply | null): Error {
    const { spec } = exchange;
    const state = spec.searchState;
    const knownId = spec.searchId ?? state?.searchId ?? null;
    if (knownId !== null) {
      const meta = reply === null ? null : metaOf(reply, spec.idempotencyKey);
      return waitTimeoutError(knownId, {
        key: spec.idempotencyKey,
        lastSearch: state?.lastSearch ?? null,
        identity: exchange.attemptNumber > 0 ? exchange.identity() : null,
        meta: meta ?? state?.lastMeta ?? null,
        retryAfter: reply === null ? null : this.#errors.retryAfter(reply),
      });
    }
    // Only a POST whose outcome is unknown can end this way; once the search ID is known, a wait ends above.
    if (state !== null && (state.ambiguous || exchange.ambiguous)) {
      return this.#outcomeUnknown(exchange, state, reply, undefined);
    }
    if (reply?.status === 429) {
      return this.#errors.errorFor(reply, exchange);
    }
    const message = `The call's time limit passed before a response arrived.${requestSuffix(exchange.identity())}`;
    return makeError(APITimeoutError, message, {
      requestIds: exchange.requestIds,
      rayIds: exchange.rayIds,
      attempts: exchange.attemptNumber,
      idempotencyKey: spec.idempotencyKey ?? undefined,
    });
  }

  #connectionError(exchange: Exchange, sent: Sent): Error {
    const { spec } = exchange;
    const state = spec.searchState;
    const meta = sent.reply === null ? null : metaOf(sent.reply, spec.idempotencyKey);
    const failure = makeError(
      sent.timedOut ? APITimeoutError : APIConnectionError,
      (sent.timedOut ? 'The request timed out.' : 'No response from the AlsoAsked API.') +
        requestSuffix(exchange.identity()),
      {
        requestIds: exchange.requestIds,
        rayIds: exchange.rayIds,
        attempts: exchange.attemptNumber,
        idempotencyKey: spec.idempotencyKey ?? undefined,
        searchId: spec.searchId ?? state?.searchId ?? undefined,
        ...metaFields(meta),
      },
      sent.error,
    );
    return exchange.isPost && state !== null && exchange.ambiguous
      ? this.#outcomeUnknown(exchange, state, sent.reply, failure)
      : failure;
  }

  #outcomeUnknown(
    exchange: Exchange,
    state: SearchState,
    reply: Reply | null,
    cause: unknown,
  ): Error {
    return outcomeUnknownError(state, {
      attempts: exchange.attemptNumber,
      identity: exchange.identity(),
      meta: reply === null ? null : metaOf(reply, state.idempotencyKey),
      retryAfter: reply === null ? null : this.#errors.retryAfter(reply),
      cause,
    });
  }
}
