import { WebhookFormat } from '../enums.ts';
import type { WebhookEvent } from '../models.ts';
import { asOptionalText, DecodeError, decodeSearch, parseJson, requireObject } from './decode.ts';
import { WebhookEventModel } from './model-classes.ts';

/**
 * Decodes an authentic webhook body into its event envelope.
 *
 * @param raw - The webhook's raw body.
 * @returns The event.
 */
export function decodeWebhook(raw: Uint8Array): WebhookEvent {
  const body = requireObject(parseJson(raw));
  for (const name of ['event_id', 'id'] as const) {
    if (name in body && typeof body[name] !== 'string') {
      throw new DecodeError(`${name} is not a string`);
    }
  }
  const eventId = body['event_id'];
  if (typeof eventId !== 'string') {
    throw new DecodeError(
      "The webhook body has no event_id: the search was created through API v1, which this SDK doesn't decode.",
    );
  }
  return new WebhookEventModel({
    eventId,
    format: WebhookFormat.V1_1,
    type: asOptionalText(body['event_type']),
    environment: asOptionalText(body['environment']),
    search: decodeSearch(body, null),
  });
}
