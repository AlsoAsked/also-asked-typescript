import { ConfigurationError } from '../errors/base.ts';
import { makeError } from './make-error.ts';

/** The header that carries a delivery's signature. */
export const SIGNATURE_HEADER = 'X-AlsoAsked-Signature';
/** The header that carries a delivery's Unix timestamp, in seconds. */
export const TIMESTAMP_HEADER = 'X-AlsoAsked-Timestamp';

/** A key whose first and last characters are printable ASCII without the space, U+0021 to U+007E. */
const PRINTABLE_EDGES = /^[\x21-\x7E](?:.*[\x21-\x7E])?$/su;

/**
 * Checks that a webhook signing key can be used: a non-empty string whose first and last characters are printable
 * ASCII other than the space (CONTRACT.md, "Webhooks"). That refuses a whitespace-only key and one with a control
 * character, a BOM or any other character outside printable ASCII at either end. The key is never trimmed.
 *
 * @param signingKey - The key to check, which a JavaScript caller may have left unset.
 * @throws {@link ConfigurationError} for an empty key, or one that starts or ends with such a character.
 */
export function validateSigningKey(signingKey: unknown): asserts signingKey is string {
  if (typeof signingKey !== 'string' || !PRINTABLE_EDGES.test(signingKey)) {
    throw makeError(
      ConfigurationError,
      'The webhook signing key is empty, or starts or ends with a space or a character outside printable ASCII.',
    );
  }
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

async function hmacKey(signingKey: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  return await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(signingKey),
    { name: 'HMAC', hash: 'SHA-384' },
    false,
    [usage],
  );
}

/** The bytes the signature covers: the body, a dot and the timestamp text. One copy, by design. */
function signedMessage(body: Uint8Array, timestamp: string): Uint8Array<ArrayBuffer> {
  const stamp = new TextEncoder().encode(timestamp);
  const message = new Uint8Array(body.length + 1 + stamp.length);
  message.set(body, 0);
  message[body.length] = 0x2e;
  message.set(stamp, body.length + 1);
  return message;
}

/**
 * Signs a body as AlsoAsked does.
 *
 * @param body - The body's bytes.
 * @param signingKey - The signing key.
 * @param timestamp - The timestamp text signed with the body.
 * @returns The signature as lowercase hex.
 */
export async function signBody(
  body: Uint8Array,
  signingKey: string,
  timestamp: string,
): Promise<string> {
  const key = await hmacKey(signingKey, 'sign');
  const signature = await crypto.subtle.sign('HMAC', key, signedMessage(body, timestamp));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
}

/**
 * Checks a signature in constant time.
 *
 * @param body - The body's bytes.
 * @param signingKey - The signing key.
 * @param timestamp - The timestamp text signed with the body.
 * @param signatureHex - The signature, as 96 hexadecimal characters.
 * @returns Whether the signature matches.
 */
export async function signatureMatches(
  body: Uint8Array,
  signingKey: string,
  timestamp: string,
  signatureHex: string,
): Promise<boolean> {
  const key = await hmacKey(signingKey, 'verify');
  return await crypto.subtle.verify(
    'HMAC',
    key,
    hexToBytes(signatureHex),
    signedMessage(body, timestamp),
  );
}
