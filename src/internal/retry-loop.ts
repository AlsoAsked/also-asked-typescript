import { Exchange, type Outcome, type RequestSpec, requestSpec } from './call.ts';
import { type Action, type Bound, backoff, boundedDelay, classify } from './policy.ts';
import type { Reply } from './reply.ts';
import { metaOf, type RequestErrors } from './request-errors.ts';
import type { Seams } from './seams.ts';
import { type FailedSent, InvalidResponseError, type Sent, type Transport } from './transport.ts';

/** What one attempt led to: a finished request, another attempt, or a failure to get a whole response. */
type Step =
  | { readonly kind: 'done'; readonly outcome: Outcome }
  | { readonly kind: 'retried' }
  | { readonly kind: 'failed'; readonly sent: FailedSent };

const RETRIED: Step = { kind: 'retried' };

/** Sends a request with the contract's retry policy, one attempt at a time over a {@link Transport}. */
export class RetryLoop {
  readonly #transport: Transport;
  readonly #errors: RequestErrors;
  readonly #seams: Seams;
  readonly #logger: ((message: string) => void) | null;

  constructor(
    transport: Transport,
    errors: RequestErrors,
    seams: Seams,
    logger: ((message: string) => void) | null = null,
  ) {
    this.#transport = transport;
    this.#errors = errors;
    this.#seams = seams;
    this.#logger = logger;
  }

  #log(message: string): void {
    this.#logger?.(message);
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
      // A sleep that returned late, past the bound, ends the call with the 429 it was waiting out. The first
      // attempt of a request that `waitTimeout` doesn't cap goes out whatever the bound.
      const { lastReply } = exchange;
      if (!(spec.firstAttemptUnbounded && exchange.attemptNumber === 0)) {
        this.#raiseIfBounded(exchange, lastReply?.status === 429 ? lastReply : null);
      }
      spec.signal?.throwIfAborted();
      exchange.attemptNumber += 1;
      const sent = await this.#transport.attempt(exchange);
      exchange.lastAttemptAt = sent.sentAt;
      exchange.lastSent = sent;
      const step = await this.#step(exchange, sent);
      if (step.kind === 'done') {
        ({ outcome } = step);
      } else if (step.kind === 'failed') {
        await this.#retryConnection(exchange, step.sent);
      }
    }
    return outcome;
  }

  async #step(exchange: Exchange, sent: Sent): Promise<Step> {
    const { spec } = exchange;
    if (sent.kind !== 'none') {
      exchange.record(sent.reply);
      exchange.lastResponseAt = sent.reply.arrivedAt;
      this.#log(
        `response ${spec.method} ${spec.path} attempt ${String(exchange.attemptNumber)}: ${String(sent.reply.status)}`,
      );
    } else {
      this.#log(
        `request ${spec.method} ${spec.path} attempt ${String(exchange.attemptNumber)} failed: ${sent.timedOut ? 'timeout' : 'connection error'}`,
      );
    }
    exchange.searchState?.remember(exchange.identity());
    if (sent.kind === 'none') {
      return { kind: 'failed', sent };
    }
    if (sent.kind === 'partial' && sent.reply.status < 300) {
      // The headers say success but the body never arrived whole, so the response can't be used.
      return { kind: 'failed', sent };
    }
    return await this.#handleResponse(exchange, sent);
  }

  async #handleResponse(
    exchange: Exchange,
    sent: Exclude<Sent, { readonly kind: 'none' }>,
  ): Promise<Step> {
    const { reply } = sent;
    const whole = sent.kind === 'whole';
    if (whole && (await this.#confirmedDeleted(exchange, reply, sent.timeout))) {
      return this.#done(exchange, reply);
    }
    const action = this.#classify(exchange, reply);
    if (action.kind === 'done' && whole) {
      return this.#done(exchange, reply);
    }
    if (action.kind === 'retry') {
      await this.#retry(exchange, action, reply);
      return RETRIED;
    }
    throw this.#errors.errorFor(reply, exchange);
  }

  #done(exchange: Exchange, reply: Reply): Step {
    return {
      kind: 'done',
      outcome: { reply, meta: metaOf(reply, exchange.spec.idempotencyKey), exchange },
    };
  }

  #classify(exchange: Exchange, reply: Reply): Action {
    return classify(
      {
        status: reply.status,
        typedStatus: reply.status >= 300 ? reply.typed.type : null,
        isPost: exchange.isPost,
        poll: exchange.isPoll,
        retryAfter: this.#errors.retryAfter(reply),
        retryNumber:
          exchange.isPoll && reply.status === 429
            ? exchange.rateLimitRun
            : exchange.retryNumber + 1,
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
    const { search } = spec;
    if (!action.rateLimited) {
      exchange.sawUncertainFailure = true;
    }
    if (action.ambiguous) {
      exchange.markAmbiguous();
    }
    if (action.conflict) {
      exchange.conflictAttempt += 1;
    } else if (!((exchange.isPoll && action.rateLimited) || exchange.useRetry())) {
      throw this.#errors.errorFor(reply, exchange);
    }
    // Only a 409's sleep is cut at the conflict budget; 429 and backoff sleeps answer to the wait timeout.
    const bounds: (Bound | null)[] = [spec.waitBound];
    if (action.conflict) {
      bounds.push(search?.conflictBound ?? null);
    }
    // An attempt that a cancel or a passed bound has already ended draws no jitter; a sleep that starts does,
    // even when a bound then cuts it.
    spec.signal?.throwIfAborted();
    const ended = bounds.some((bound) => bound?.expired() === true);
    const { sleep, cut } = ended ? { sleep: 0, cut: true } : boundedDelay(action.delay(), bounds);
    if (!ended) {
      this.#log(
        `retry ${spec.method} ${spec.path} after ${String(reply.status)} in ${String(sleep)} ms`,
      );
      await this.#seams.sleep(sleep, spec.signal);
    }
    if (cut) {
      throw this.#errors.deadline(exchange, reply);
    }
  }

  async #retryConnection(exchange: Exchange, sent: FailedSent): Promise<void> {
    const { spec } = exchange;
    exchange.markAmbiguous();
    exchange.sawUncertainFailure = true;
    spec.signal?.throwIfAborted();
    if (sent.kind === 'none' && sent.error instanceof InvalidResponseError) {
      const pending = exchange.ambiguousPost;
      if (pending !== null) {
        throw this.#errors.outcomeUnknown(exchange, pending, null, sent.error);
      }
      throw sent.error;
    }
    this.#raiseIfBounded(exchange, sent.kind === 'partial' ? sent.reply : null);
    if (!exchange.useRetry()) {
      throw this.#errors.connection(exchange, sent);
    }
    const { sleep, cut } = boundedDelay(backoff(exchange.retryNumber, this.#seams.random()), [
      spec.waitBound,
    ]);
    if (!cut) {
      this.#log(
        `retry ${spec.method} ${spec.path} after ${sent.kind === 'partial' ? String(sent.reply.status) : 'connection error'} in ${String(sleep)} ms`,
      );
    }
    await this.#seams.sleep(sleep, spec.signal);
    if (cut) {
      throw this.#errors.deadline(exchange, sent.kind === 'partial' ? sent.reply : null);
    }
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
      reply.status !== 404 ||
      exchange.attemptNumber <= 1 ||
      !exchange.sawUncertainFailure ||
      reply.typed.type !== 'not_found'
    ) {
      return false;
    }
    try {
      const { reply: confirmation } = await this.request(
        requestSpec(
          {
            requestTimeout,
            timeoutIsDefault: false,
            maxRetries: spec.maxRetries,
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
      return confirmation.typed.object?.['deleted'] === true;
    } catch (error) {
      if (spec.signal?.aborted === true) {
        throw error;
      }
      return false;
    }
  }

  #raiseIfBounded(exchange: Exchange, reply: Reply | null = null): void {
    const waitPassed = exchange.spec.waitBound?.expired() === true;
    // The 409 budget bounds only a startSearch whose last response was the typed conflict. A sleep that returns
    // late past it still ends the call before another POST.
    const conflictPassed =
      exchange.spec.search?.conflictBound?.expired() === true && exchange.lastResponseIsConflict;
    if (waitPassed || conflictPassed) {
      throw this.#errors.deadline(exchange, reply);
    }
  }
}
