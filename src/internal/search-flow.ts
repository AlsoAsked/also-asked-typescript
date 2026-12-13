import type { Search } from '../models.ts';
import type { SearchInputs, SearchOptions } from '../options.ts';
import type { Outcome, SearchState } from './call.ts';
import { DecodeError, decodeAccount, decodePage, decodeSearch, parseJson } from './decode.ts';
import { ASYNC_FIRST_MARGIN, SERVER_SYNCHRONOUS_WAIT } from './defaults.ts';
import { deletedError, waitTimeoutError } from './failures.ts';
import type { SearchModel } from './model-classes.ts';
import type { Bound } from './policy.ts';
import type { RequestErrors } from './request-errors.ts';

/** The fields of the POST /search body, in the order the SDK sends them. */
export function searchBody(
  terms: readonly string[],
  options: SearchOptions,
): { readonly body: Record<string, unknown>; readonly inputs: SearchInputs } {
  const body: Record<string, unknown> = { terms: [...terms] };
  const set = (name: string, value: unknown): void => {
    if (value !== undefined) {
      body[name] = value;
    }
  };
  set('language', options.language);
  set('region', options.region);
  set('depth', options.depth);
  set('fresh', options.fresh);
  set('notify_webhooks', options.notifyWebhooks);
  if (options.coordinates !== undefined) {
    body['latitude'] = options.coordinates.latitude;
    body['longitude'] = options.coordinates.longitude;
  }
  const { idempotencyKey: _key, ...sent } = options;
  return { body, inputs: { terms: [...terms], options: sent } };
}

/**
 * Decides whether a POST asks for an asynchronous search: whenever a limit it can read is below the server's
 * synchronous wait plus a margin.
 *
 * @param waitBound - The wait-timeout bound.
 * @returns The decider, given the attempt's effective time to headers.
 */
export function asyncDecider(waitBound: Bound): (effectiveTimeout: number) => boolean {
  return (effectiveTimeout) =>
    effectiveTimeout < SERVER_SYNCHRONOUS_WAIT + ASYNC_FIRST_MARGIN ||
    waitBound.remaining() < SERVER_SYNCHRONOUS_WAIT + ASYNC_FIRST_MARGIN;
}

/** Decodes a successful body, turning a body that doesn't decode into `UnexpectedResponseError`. */
export function decodeOrUnexpected<T>(
  errors: RequestErrors,
  { exchange, reply }: Pick<Outcome, 'exchange' | 'reply'>,
  decode: (wire: unknown) => T,
  resendKey: string | null = null,
): T {
  try {
    if (reply.undecodedEncoding !== null) {
      throw new DecodeError('the body has a Content-Encoding the stack did not decode');
    }
    return decode(parseJson(reply.body));
  } catch (error) {
    if (error instanceof DecodeError) {
      throw errors.unexpected(reply, exchange, { cause: error, resendKey });
    }
    throw error;
  }
}

/**
 * Decodes the account.
 *
 * @param errors - The error builder.
 * @param outcome - The successful response.
 * @returns The account.
 */
export function readAccount(
  errors: RequestErrors,
  outcome: Outcome,
): ReturnType<typeof decodeAccount> {
  return decodeOrUnexpected(errors, outcome, (wire) => decodeAccount(wire, outcome.meta));
}

/**
 * Decodes one page of the history.
 *
 * @param errors - The error builder.
 * @param outcome - The successful response.
 * @returns The page.
 */
export function readPage(errors: RequestErrors, outcome: Outcome): ReturnType<typeof decodePage> {
  return decodeOrUnexpected(errors, outcome, (wire) => decodePage(wire, outcome.meta));
}

/**
 * Decodes a search.
 *
 * @param errors - The error builder.
 * @param outcome - The successful response.
 * @returns The search.
 */
export function readSearch(errors: RequestErrors, outcome: Outcome): SearchModel {
  return decodeOrUnexpected(errors, outcome, (wire) => decodeSearch(wire, outcome.meta));
}

/**
 * Reads the response of POST /search and updates the search state.
 *
 * @returns The search, and whether the call is finished, so no wait follows.
 */
export function startedSearch(
  errors: RequestErrors,
  outcome: Outcome,
  state: SearchState,
  wait: boolean,
): { readonly search: Search; readonly finished: boolean } {
  const { exchange, meta } = outcome;
  const search = decodeOrUnexpected(
    errors,
    outcome,
    (wire) => decodeSearch(wire, meta),
    state.ambiguous ? state.idempotencyKey : null,
  );
  if (search.isDeleted) {
    if (!wait) {
      return { search, finished: true };
    }
    throw deletedError(search.id, {
      key: state.idempotencyKey,
      identity: exchange.identity(),
      meta,
      whileWaiting: false,
    });
  }
  state.started(search, meta);
  return { search, finished: !wait || search.isComplete };
}

/**
 * Reads a poll's response and updates the search state.
 *
 * @returns The complete search, or null while it is still running.
 */
export function polledSearch(
  errors: RequestErrors,
  outcome: Outcome,
  state: SearchState,
): Search | null {
  const { exchange, meta } = outcome;
  const search = readSearch(errors, outcome);
  state.polled(search, meta);
  if (search.isDeleted) {
    throw deletedError(search.id, {
      key: state.idempotencyKey,
      identity: exchange.identity(),
      meta,
      whileWaiting: true,
    });
  }
  if (!search.isComplete) {
    return null;
  }
  return search.withMeta(state.replayed ? { ...meta, replayed: true } : meta);
}

/** Builds the error of a wait that outlived its bound. */
export function waitTimedOut(state: SearchState, searchId: string): Error {
  return waitTimeoutError(searchId, {
    key: state.idempotencyKey,
    lastSearch: state.lastSearch,
    identity: state.lastIdentity,
    meta: state.lastMeta,
  });
}
