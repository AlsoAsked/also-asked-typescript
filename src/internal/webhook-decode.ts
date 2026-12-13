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

/** The number of results in a result's subtree, itself included. */
function subtreeSize(result: JsonObject): number {
  return 1 + childObjects(result).reduce((sum, child) => sum + subtreeSize(child), 0);
}

/**
 * Keeps the real top-level results of a v1 body. A live v1 body lists every child result again at the top level,
 * with its own subtree; a sandbox one doesn't, so copies are removed only when present, by multiset subtraction
 * (CONTRACT.md, "Webhooks"). The top-level results are taken from the largest subtree down, and among equal sizes
 * from the last listed back: one whose whole subtree (compared as canonical JSON) equals a strict descendant that a
 * kept root still owes is a copy, which pays that one occurrence; any other is a root, which owes each of its
 * strict descendants once. The roots keep v1's order, and positions are then rebuilt from the tree.
 */
function v1Roots(results: readonly JsonObject[]): readonly JsonObject[] {
  const order = results
    .map((result, index) => ({ index, size: subtreeSize(result), key: canonical(result) }))
    .sort((a, b) => b.size - a.size || b.index - a.index);
  const owed = new Map<string, number>();
  const copies = new Set<number>();
  for (const { index, key } of order) {
    const debt = owed.get(key) ?? 0;
    if (debt > 0) {
      owed.set(key, debt - 1);
      copies.add(index);
      continue;
    }
    for (const descendant of descendantObjects(results[index] ?? {})) {
      const descendantKey = canonical(descendant);
      owed.set(descendantKey, (owed.get(descendantKey) ?? 0) + 1);
    }
  }
  return withPositions(
    results.filter((_result, index) => !copies.has(index)),
    [],
  );
}

/**
 * Rewrites a v1 body into the v1.1 shape the decoder reads: each query's status comes from its results (v1 can't
 * tell `error` from `no_results`, so a query without results has a null status). `queries` keeps every query when
 * the search's status is `success`, the one status the server lists v1 queries for; for any other status it is
 * null when the wire's is null and empty otherwise, so `isComplete` reads the same as for the v1.1 body.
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
  let decoded: unknown = [];
  if (body['status'] === 'success') {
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
