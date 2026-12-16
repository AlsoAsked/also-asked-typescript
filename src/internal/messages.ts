import {
  BODY_EXCERPT_LIMIT,
  IDEMPOTENCY_KEY_CLAIM_TIMEOUT,
  IDEMPOTENCY_KEY_RETENTION,
} from './defaults.ts';
import { redactSecret } from './redact.ts';

const MILLISECONDS_PER_MINUTE = 60_000;
const MILLISECONDS_PER_HOUR = 3_600_000;

/** The request an error belongs to: the facts its request-ID sentence reports. */
export interface RequestIdentity {
  readonly requestIds: readonly string[];
  readonly rayIds: readonly string[];
  readonly method: string;
  readonly path: string;
  readonly lastResponseAt: number | null;
  readonly lastAttemptAt: number | null;
}

const MILLISECONDS_SUFFIX = /\.\d{3}Z$/u;

/**
 * Formats a time as RFC 3339 in UTC, to the second.
 *
 * @param milliseconds - Milliseconds since the epoch.
 * @returns The `YYYY-MM-DDTHH:MM:SSZ` text.
 */
function rfc3339(milliseconds: number): string {
  return new Date(milliseconds).toISOString().replace(MILLISECONDS_SUFFIX, 'Z');
}

/**
 * Returns the safe-resend call, written the way this SDK is called.
 *
 * @param key - The idempotency key to resend with.
 * @returns The call text.
 */
function performWithKey(key: string): string {
  return `performSearch(terms, { idempotencyKey: ${JSON.stringify(key)} })`;
}

/**
 * Returns the first characters of a body, decoded as UTF-8 with replacement.
 *
 * @param body - The raw body.
 * @param secret - The client's API key to replace in the decoded text.
 * @returns At most the excerpt limit's code points.
 */
export function bodyExcerpt(body: Uint8Array, secret = ''): string {
  // `ignoreBOM` keeps a leading byte order mark as a code point: the excerpt is the body decoded, and a BOM is
  // never stripped (CONTRACT.md, "Errors").
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(body);
  return Array.from(redactSecret(text, secret)).slice(0, BODY_EXCERPT_LIMIT).join('');
}

/**
 * Returns the sentence an error of `performSearch` gets once the search exists, beginning with a space and put
 * before the request-ID sentence.
 *
 * @param searchId - The search `performSearch` is waiting for, or null for any other call.
 * @returns The sentence, or an empty string.
 */
export function searchKnownSuffix(searchId: string | null): string {
  return searchId === null
    ? ''
    : ` Search ${searchId} was created. To keep waiting for it, call waitForSearch(${JSON.stringify(searchId)}); don't perform it again.`;
}

/**
 * Returns the request-identifying sentence appended to an error message, beginning with a space.
 *
 * @param identity - The request the error belongs to.
 * @returns The suffix.
 */
export function requestSuffix(identity: RequestIdentity): string {
  const where = `${identity.method} ${identity.path}`;
  if (identity.requestIds.length > 0) {
    return ` Request IDs: ${identity.requestIds.join(', ')}.`;
  }
  const rayId = identity.rayIds.at(-1);
  if (rayId !== undefined) {
    const when = rfc3339(identity.lastResponseAt ?? identity.lastAttemptAt ?? Date.now());
    return ` No request ID; Ray ID ${rayId}, last response at ${when}, ${where}.`;
  }
  if (identity.lastResponseAt !== null) {
    return ` No request ID; last response at ${rfc3339(identity.lastResponseAt)}, ${where}.`;
  }
  if (identity.lastAttemptAt === null) {
    return ` No request was sent, ${where}.`;
  }
  return ` No response; last attempt sent at ${rfc3339(identity.lastAttemptAt)}, ${where}.`;
}

/**
 * Returns `1 attempt` or `N attempts`.
 *
 * @param attempts - The attempts sent.
 * @returns The phrase.
 */
function attemptsPhrase(attempts: number): string {
  return attempts === 1 ? '1 attempt' : `${String(attempts)} attempts`;
}

/** Builds the outcome-unknown message with the safe-resend instruction. */
export function outcomeUnknownMessage(input: {
  readonly key: string;
  readonly firstSentAt: number;
  readonly conflict: boolean;
  readonly attempts: number;
  readonly identity: RequestIdentity;
}): string {
  const retryBefore = rfc3339(input.firstSentAt + IDEMPOTENCY_KEY_RETENTION);
  const lead = `No usable response from POST /search after ${attemptsPhrase(input.attempts)}`;
  const detail = input.conflict
    ? `: another request is still using the idempotency key. The search may have been created and charged. The key becomes usable again within ${String(IDEMPOTENCY_KEY_CLAIM_TIMEOUT / MILLISECONDS_PER_MINUTE)} minutes.`
    : '. The search may have been created and charged.';
  const ask = input.conflict
    ? 'To get the search without paying twice, call'
    : 'To get it without paying twice, call';
  const resend = `${performWithKey(input.key)} again before ${retryBefore}, with the same terms in the same order and the same options.`;
  return `${lead}${detail} ${ask} ${resend}${requestSuffix(input.identity)}`;
}

/** Builds the message of a call whose time limit passed before a response arrived. */
export function deadlineMessage(identity: RequestIdentity): string {
  return `The call's time limit passed before a response arrived.${requestSuffix(identity)}`;
}

/** Builds the message of an attempt that got no whole response. */
export function connectionMessage(
  timedOut: boolean,
  identity: RequestIdentity,
  searchId: string | null = null,
): string {
  return (
    (timedOut ? 'The request timed out.' : 'No response from the AlsoAsked API.') +
    searchKnownSuffix(searchId) +
    requestSuffix(identity)
  );
}

/** Builds the message of a 3xx response, which the SDK never follows. */
export function redirectMessage(
  location: string | null,
  identity: RequestIdentity,
  searchId: string | null = null,
): string {
  return (
    (location === null
      ? 'The API redirected without a Location header; redirects are never followed.'
      : `The API redirected to ${location}; redirects are never followed.`) +
    searchKnownSuffix(searchId) +
    requestSuffix(identity)
  );
}

/** Builds the message of a wait that outlived its bound. */
export function waitTimeoutMessage(searchId: string, identity: RequestIdentity | null): string {
  return `Search ${searchId} is still running. Call waitForSearch(${JSON.stringify(searchId)}) to keep waiting; don't perform it again.${identity === null ? '' : requestSuffix(identity)}`;
}

/** Builds the message of a search that is deleted. */
export function deletedMessage(
  searchId: string,
  identity: RequestIdentity,
  whileWaiting: boolean,
): string {
  const text = whileWaiting
    ? `Search ${searchId} was deleted while waiting for it. Perform a new search to get results.`
    : `Search ${searchId} was deleted. Perform a new search with a new idempotencyKey.`;
  return text + requestSuffix(identity);
}

/** Builds the message of a response whose body doesn't decode. */
export function decodeFailureMessage(
  status: number,
  identity: RequestIdentity,
  resendKey: string | null,
  encoding: string | null = null,
  searchId: string | null = null,
): string {
  const body =
    encoding === null
      ? "a body that doesn't decode"
      : `a body with Content-Encoding ${encoding}, which can't be decoded`;
  if (resendKey !== null) {
    return `POST /search returned ${String(status)} with ${body}, after an attempt whose outcome was unknown. The search may have been created and charged. To get it without paying twice, call ${performWithKey(resendKey)} again within ${String(IDEMPOTENCY_KEY_RETENTION / MILLISECONDS_PER_HOUR)} hours of the first attempt, with the same terms in the same order and the same options.${requestSuffix(identity)}`;
  }
  return `The AlsoAsked API returned HTTP ${String(status)} with ${body}.${searchKnownSuffix(searchId)}${requestSuffix(identity)}`;
}
