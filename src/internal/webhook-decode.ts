import { WebhookFormat } from '../enums.ts';
import type { WebhookEvent } from '../models.ts';
import {
  asList,
  asOptionalText,
  DecodeError,
  decodeSearch,
  isObject,
  type JsonObject,
  parseJson,
  requireObject,
} from './decode.ts';
import { WebhookEventModel } from './model-classes.ts';

function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${(value as readonly unknown[]).map(canonical).join(',')}]`;
  }
  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function childObjects(result: JsonObject): readonly JsonObject[] {
  return asList(result['results']).filter(isObject);
}

function descendantObjects(result: JsonObject): readonly JsonObject[] {
  return childObjects(result).flatMap((child) => [child, ...descendantObjects(child)]);
}

function withPositions(
  results: readonly JsonObject[],
  parent: readonly number[],
): readonly JsonObject[] {
  return results.map((result, index) => {
    const position = [...parent, index + 1];
    return { ...result, position, results: withPositions(childObjects(result), position) };
  });
}

function checkedResults(value: unknown, where: string): readonly JsonObject[] {
  if (value === null || value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new DecodeError(`${where} is not a list`);
  }
  return (value as readonly unknown[]).map((item, index) => {
    if (!isObject(item)) {
      throw new DecodeError(`${where}[${String(index)}] is not an object`);
    }
    checkedResults(item['results'], `${where}[${String(index)}].results`);
    return item;
  });
}

/**
 * Keeps the real top-level results of a v1 body. v1 lists every child result again at the top level, with its
 * own subtree, so a top-level result whose whole subtree equals one nested under another result is a copy and is
 * dropped (compared as canonical JSON); positions are then rebuilt from the tree.
 */
function v1Roots(results: readonly JsonObject[]): readonly JsonObject[] {
  const nested = new Set(results.flatMap(descendantObjects).map(canonical));
  return withPositions(
    results.filter((result) => !nested.has(canonical(result))),
    [],
  );
}

/**
 * Rewrites a v1 body into the v1.1 shape the decoder reads: each query's status comes from its results (v1 can't
 * tell `error` from `no_results`), and `queries` is empty unless the whole search succeeded.
 * See CONTRACT.md, Webhooks.
 */
function normaliseV1(body: JsonObject): JsonObject {
  const queries = body['queries'];
  if (queries !== null && queries !== undefined && !Array.isArray(queries)) {
    throw new DecodeError('queries is not a list');
  }
  const normalised = ((queries ?? []) as readonly unknown[]).map((query, index) => {
    if (!isObject(query)) {
      throw new DecodeError(`queries[${String(index)}] is not an object`);
    }
    const roots = v1Roots(checkedResults(query['results'], `queries[${String(index)}].results`));
    return { ...query, status: roots.length > 0 ? 'success' : null, results: roots };
  });
  const wholeSuccess =
    body['status'] === 'success' &&
    normalised.length > 0 &&
    normalised.every((query) => query.status === 'success');
  // A search that didn't wholly succeed has no queries; one whose `queries` was null stays null, so
  // `isComplete` reads the same as for the v1.1 body.
  let decoded: unknown = [];
  if (wholeSuccess) {
    decoded = normalised;
  } else if (queries === null || queries === undefined) {
    decoded = null;
  }
  return { ...body, queries: decoded };
}

/**
 * Decodes an authentic webhook body into its event envelope.
 *
 * @param raw - The webhook's raw body.
 * @returns The event.
 */
export function decodeWebhook(raw: Uint8Array): WebhookEvent {
  let body = requireObject(parseJson(raw));
  for (const name of ['event_id', 'id']) {
    if (name in body && typeof body[name] !== 'string') {
      throw new DecodeError(`${name} is not a string`);
    }
  }
  const isV1 = !('event_id' in body);
  if (isV1) {
    body = normaliseV1(body);
  }
  return new WebhookEventModel({
    eventId: isV1 ? null : asOptionalText(body['event_id']),
    format: isV1 ? WebhookFormat.V1 : WebhookFormat.V1_1,
    type: isV1 ? null : asOptionalText(body['event_type']),
    environment: isV1 ? null : asOptionalText(body['environment']),
    search: decodeSearch(body, null),
  });
}
