import type { ResponseMeta, Search } from '../models.ts';
import type { SearchInputs, SearchOptions } from '../options.ts';
import type { Exchange, SearchState } from './call.ts';
import { DecodeError, decodeAccount, decodePage, decodeSearch, parseJson } from './decode.ts';
import { ASYNC_FIRST_MARGIN, SERVER_SYNCHRONOUS_WAIT } from './defaults.ts';
import { deletedError, waitTimeoutError } from './failures.ts';
import type { SearchModel } from './model-classes.ts';
import type { Bound } from './policy.ts';
import type { Reply } from './reply.ts';
import { metaOf, type ResponseErrors } from './response-errors.ts';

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
  errors: ResponseErrors,
  exchange: Exchange,
  reply: Reply,
  decode: (wire: unknown) => T,
  resendKey: string | null = null,
): T {
  try {
    return decode(parseJson(reply.body));
  } catch (error) {
    if (error instanceof DecodeError) {
      throw errors.unexpected(reply, exchange, error, resendKey);
    }
    throw error;
  }
}

/**
 * Decodes the account.
 *
 * @param errors - The error builder.
 * @param exchange - The request's retry state.
 * @param reply - The response.
 * @param meta - The response's metadata.
 * @returns The account.
 */
export function readAccount(
  errors: ResponseErrors,
  exchange: Exchange,
  reply: Reply,
  meta: ResponseMeta,
): ReturnType<typeof decodeAccount> {
  return decodeOrUnexpected(errors, exchange, reply, (wire) => decodeAccount(wire, meta));
}

/**
 * Decodes one page of the history.
 *
 * @param errors - The error builder.
 * @param exchange - The request's retry state.
 * @param reply - The response.
 * @param meta - The response's metadata.
 * @returns The page.
 */
export function readPage(
  errors: ResponseErrors,
  exchange: Exchange,
  reply: Reply,
  meta: ResponseMeta,
): ReturnType<typeof decodePage> {
  return decodeOrUnexpected(errors, exchange, reply, (wire) => decodePage(wire, meta));
}

/**
 * Decodes a search.
 *
 * @param errors - The error builder.
 * @param exchange - The request's retry state.
 * @param reply - The response.
 * @param meta - The response's metadata.
 * @returns The search.
 */
export function readSearch(
  errors: ResponseErrors,
  exchange: Exchange,
  reply: Reply,
  meta: ResponseMeta,
): SearchModel {
  return decodeOrUnexpected(errors, exchange, reply, (wire) => decodeSearch(wire, meta));
}

/**
 * Reads the response of POST /search and updates the search state.
 *
 * @returns The search, and whether the call is finished, so no wait follows.
 */
export function startedSearch(
  errors: ResponseErrors,
  exchange: Exchange,
  reply: Reply,
  meta: ResponseMeta,
  state: SearchState,
  wait: boolean,
): { readonly search: Search; readonly finished: boolean } {
  const search = decodeOrUnexpected(
    errors,
    exchange,
    reply,
    (wire) => decodeSearch(wire, meta),
    state.ambiguous ? state.idempotencyKey : null,
  );
  if (search.isDeleted) {
    if (!wait) {
      return { search, finished: true };
    }
    throw deletedError(search.id, {
      key: state.idempotencyKey,
      identity: errors.identityOf(reply, exchange),
      meta,
      whileWaiting: false,
    });
  }
  state.searchId = search.id;
  state.lastSearch = search;
  state.replayed = meta.replayed;
  return { search, finished: !wait || search.isComplete };
}

/**
 * Reads a poll's response and updates the search state.
 *
 * @returns The complete search, or null while it is still running.
 */
export function polledSearch(
  errors: ResponseErrors,
  exchange: Exchange,
  reply: Reply,
  meta: ResponseMeta,
  state: SearchState,
): Search | null {
  const search = readSearch(errors, exchange, reply, meta);
  state.lastSearch = search;
  state.lastMeta = meta;
  const key = state.idempotencyKey === '' ? null : state.idempotencyKey;
  if (search.isDeleted) {
    throw deletedError(search.id, {
      key,
      identity: errors.identityOf(reply, exchange),
      meta,
      whileWaiting: true,
    });
  }
  if (!search.isComplete) {
    return null;
  }
  const completedMeta = metaOf(reply, key);
  return search.withMeta(state.replayed ? { ...completedMeta, replayed: true } : completedMeta);
}

/** Builds the error of a wait that outlived its bound. */
export function waitTimedOut(state: SearchState, searchId: string): Error {
  return waitTimeoutError(searchId, {
    key: state.idempotencyKey === '' ? null : state.idempotencyKey,
    lastSearch: state.lastSearch,
    identity: state.lastIdentity,
    meta: state.lastMeta,
  });
}
