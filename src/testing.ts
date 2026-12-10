/**
 * Test helpers: sign a webhook body as AlsoAsked does, to test your own handler.
 *
 * @packageDocumentation
 */
import {
  SIGNATURE_HEADER,
  signBody,
  TIMESTAMP_HEADER,
  validateSigningKey,
} from './internal/signing.ts';

const SAMPLE_BODY = String.raw`{"event_id":"k3N8y7xBDvJMlXgy19pzKr14jGZamoQg","event_type":"search_succeeded","environment":"live","id":"k3N8y7xBDvJMlXgY6JpzKr14jGZamoQg","language":"en","region":"gb","latitude":51.5072,"longitude":-0.1276,"status":"success","deleted":false,"depth":3,"cached":false,"created_at":"2026-12-01T12:00:00+00:00","updated_at":"2026-12-01T12:00:21+00:00","cached_at":null,"queries":[{"term":"When to plant out broad beans?","status":"success","language_fallback":false,"region_fallback":false,"results":[{"question":"When to plant out broad beans?","position":[1],"answer_excerpt":"An answer to the question When to plant out broad beans?","answer_href":"https:\/\/example.com\/broad-beans\/r1","answer_page_title":"When to plant out broad beans? - Example Gardening","ai_overview":true,"ai_overview_hrefs":["https:\/\/example.com\/broad-beans\/r1","https:\/\/example.org\/beans"],"ai_overview_page_titles":["When to plant out broad beans? - Example Gardening","Beans - Example Org"],"results":[{"question":"When can I transplant broad beans?","position":[1,1],"answer_excerpt":"An answer to the question When can I transplant broad beans?","answer_href":"https:\/\/example.com\/broad-beans\/r1-1","answer_page_title":"When can I transplant broad beans? - Example Gardening","ai_overview":false,"ai_overview_hrefs":null,"ai_overview_page_titles":null,"results":[{"question":"Do you get a second crop of broad beans?","position":[1,1,1],"answer_excerpt":"An answer to the question Do you get a second crop of broad beans?","answer_href":"https:\/\/example.com\/broad-beans\/r1-1-1","answer_page_title":"Do you get a second crop of broad beans? - Example Gardening","ai_overview":false,"ai_overview_hrefs":null,"ai_overview_page_titles":null,"results":[]},{"question":"What not to plant with broad beans?","position":[1,1,2],"answer_excerpt":"An answer to the question What not to plant with broad beans?","answer_href":"https:\/\/example.com\/broad-beans\/r1-1-2","answer_page_title":"What not to plant with broad beans? - Example Gardening","ai_overview":false,"ai_overview_hrefs":null,"ai_overview_page_titles":null,"results":[]}]},{"question":"Do broad beans need to be dried before planting?","position":[1,2],"answer_excerpt":"An answer to the question Do broad beans need to be dried before planting?","answer_href":"https:\/\/example.com\/broad-beans\/r1-2","answer_page_title":"Do broad beans need to be dried before planting? - Example Gardening","ai_overview":false,"ai_overview_hrefs":null,"ai_overview_page_titles":null,"results":[]}]},{"question":"How deep do you plant broad beans?","position":[2],"answer_excerpt":"An answer to the question How deep do you plant broad beans?","answer_href":"https:\/\/example.com\/broad-beans\/r2","answer_page_title":"How deep do you plant broad beans? - Example Gardening","ai_overview":false,"ai_overview_hrefs":null,"ai_overview_page_titles":null,"results":[{"question":"Can you plant broad beans too deep?","position":[2,1],"answer_excerpt":"An answer to the question Can you plant broad beans too deep?","answer_href":"https:\/\/example.com\/broad-beans\/r2-1","answer_page_title":"Can you plant broad beans too deep? - Example Gardening","ai_overview":false,"ai_overview_hrefs":null,"ai_overview_page_titles":null,"results":[]}]}]}]}`;

/**
 * Signs a webhook body as AlsoAsked does and returns the headers a delivery carries.
 *
 * @param rawBody - The body's bytes; {@link sampleWebhookBody} gives a v1.1 body.
 * @param signingKey - The webhook signing key your handler verifies with.
 * @param timestamp - The delivery time; default now. Use a time more than 300 seconds away for a stale event.
 * @returns The `X-AlsoAsked-Timestamp` and `X-AlsoAsked-Signature` headers.
 *
 * @example
 * ```ts
 * const body = sampleWebhookBody();
 * const headers = await signWebhookForTesting(body, signingKey);
 * const event = await verifyWebhook(body, headers, signingKey);
 * ```
 *
 * @public
 */
export async function signWebhookForTesting(
  rawBody: Uint8Array,
  signingKey: string,
  timestamp?: Date,
): Promise<Readonly<Record<string, string>>> {
  validateSigningKey(signingKey);
  const seconds = Math.floor((timestamp ?? new Date()).getTime() / 1000);
  const stamp = String(seconds);
  return {
    [SIGNATURE_HEADER.toLowerCase()]: await signBody(rawBody, signingKey, stamp),
    [TIMESTAMP_HEADER.toLowerCase()]: stamp,
  };
}

/**
 * Returns a sample v1.1 webhook body, a completed search from the `live` environment, as fresh bytes on every
 * call.
 *
 * @remarks
 * A handler that only accepts its own environment, as the README's does, ignores this event when it runs against
 * a sandbox key.
 *
 * @returns The body's bytes.
 *
 * @example
 * ```ts
 * const body = sampleWebhookBody();
 * ```
 *
 * @public
 */
export function sampleWebhookBody(): Uint8Array {
  return new TextEncoder().encode(SAMPLE_BODY);
}
