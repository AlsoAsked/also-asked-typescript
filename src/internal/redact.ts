import type { ResponseMeta } from '../models.ts';
import type { RequestIdentity } from './messages.ts';

const REDACTED = '[redacted]';

/**
 * Replaces every occurrence of a secret in text from outside the SDK with `[redacted]`.
 *
 * @param text - The text to scrub.
 * @param secret - The client's API key.
 * @returns The scrubbed text.
 */
export function redactSecret(text: string, secret: string): string {
  return secret === '' || !text.includes(secret) ? text : text.split(secret).join(REDACTED);
}

/**
 * Replaces the secret in the server-supplied request and Ray IDs of a request identity.
 *
 * @param identity - The identity.
 * @param secret - The client's API key.
 * @returns The scrubbed identity.
 */
export function redactIdentity(identity: RequestIdentity, secret: string): RequestIdentity {
  if (secret === '') {
    return identity;
  }
  return {
    ...identity,
    requestIds: identity.requestIds.map((value) => redactSecret(value, secret)),
    rayIds: identity.rayIds.map((value) => redactSecret(value, secret)),
  };
}

/**
 * Replaces the secret in the server-supplied request and Ray IDs of response metadata.
 *
 * @param meta - The metadata.
 * @param secret - The client's API key.
 * @returns The scrubbed metadata.
 */
export function redactMeta(meta: ResponseMeta, secret: string): ResponseMeta {
  if (secret === '') {
    return meta;
  }
  return {
    ...meta,
    ...(meta.requestId === undefined ? {} : { requestId: redactSecret(meta.requestId, secret) }),
    ...(meta.rayId === undefined ? {} : { rayId: redactSecret(meta.rayId, secret) }),
  };
}
