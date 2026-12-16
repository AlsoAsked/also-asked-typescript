/** Runs one scenario in process (virtual time) or through the mock server, and returns its result entry. */
import { createHash } from 'node:crypto';
import { inspect } from 'node:util';
import { AlsoAskedClient, withSeams } from '../../src/client.ts';
import type { WebhookEvent } from '../../src/index.ts';
import type { ClientConfig } from '../../src/internal/config.ts';
import { defaultsDump } from '../../src/internal/defaults.ts';
import { realSeams, type Seams } from '../../src/internal/seams.ts';
import { sampleWebhookBody, signWebhookForTesting } from '../../src/testing.ts';
import { verifyWebhookAt } from '../../src/webhooks.ts';
import { CAUSE_KEYS, causeKeyFailure, leakedSecret, observedError, shownText } from './checks.ts';
import {
  apiKeyOf,
  DEFAULT_CLOCK_START,
  fill,
  type Json,
  loadScenario,
  loadVector,
  parseTime,
  syntheticKey,
} from './corpus.ts';
import { InProcessFetch, KeySeam, VirtualClock } from './inprocess.ts';
import type { MockServer } from './mock-server.ts';
import {
  errorClass,
  match,
  missing,
  normaliseError,
  normaliseMeta,
  normaliseValue,
} from './normalise.ts';

export interface RunResult {
  status: 'passed' | 'failed';
  pass: string[];
  reason?: string;
  /** Something a runtime condition records without failing the run, such as whether HTTPS_PROXY was used. */
  note?: string;
  /** The normalised trace of an in-process run that passed (CONTRACT.md, "Runners"). */
  trace?: Json;
  /** The passes a runtime condition left out, each with its reason. */
  notApplicable?: Record<string, string>;
}

const IN_PROCESS_PLACEHOLDERS: Record<string, string> = {
  $mockBaseUrl: 'http://127.0.0.1/s/inprocess/v1.1',
  $mockSessionUrl: 'http://127.0.0.1/s/inprocess',
  $closedPortBaseUrl: 'http://127.0.0.1:1/v1.1',
  $redirectTargetUrl: 'http://localhost/r/inprocess/v1.1/account',
  $mockProxyUrl: 'http://127.0.0.1',
};

function replacePlaceholders(text: string, placeholders: Readonly<Record<string, string>>): string {
  let out = text;
  for (const [name, value] of Object.entries(placeholders)) {
    out = out.replaceAll(name, value);
  }
  return out;
}

function sequence(values: readonly number[]): () => number {
  let index = 0;
  return () => {
    const value = values[Math.min(index, values.length - 1)] ?? 0;
    index += 1;
    return value;
  };
}

/** An IEEE value JSON can't hold, from its `$number` tag. */
function taggedNumber(value: Json): number | undefined {
  return (
    {
      NaN: Number.NaN,
      Infinity: Number.POSITIVE_INFINITY,
      '-Infinity': Number.NEGATIVE_INFINITY,
    } as Record<string, number>
  )[String(value.$number)];
}

/** A `{"seconds": n}` duration in milliseconds; `n` may be a `$number` tag, converted with the runner's arithmetic. */
function seconds(value: Json): number {
  const amount: Json = value.seconds;
  if (typeof amount === 'object' && amount !== null && '$number' in amount) {
    return (taggedNumber(amount) ?? Number.NaN) * 1000;
  }
  return Number(amount) * 1000;
}

function pickBinding(value: unknown, path: readonly string[]): { found: boolean; value?: unknown } {
  let current: unknown = value;
  for (const part of path) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return { found: false };
    }
    if (!(part in current)) {
      return { found: false };
    }
    current = (current as Record<string, unknown>)[part];
  }
  if (current === null || current === undefined) {
    return { found: false };
  }
  return { found: true, value: current };
}

/** Resolves a step argument binding from an earlier step's value, error or meta. */
function resolveBinding(
  ref: string,
  steps: Readonly<Record<string, Json>>,
): { found: boolean; value?: unknown } {
  const [stepId, kind, ...path] = ref.split('.');
  const outcome = stepId === undefined ? undefined : steps[stepId];
  if (outcome === undefined || kind === undefined) {
    return { found: false };
  }
  if (kind === 'error') {
    return outcome instanceof Error ? pickBinding(outcome, path) : { found: false };
  }
  if (outcome instanceof Error) {
    return { found: false };
  }
  if (kind === 'value') {
    return pickBinding(outcome, path);
  }
  if (kind === 'meta') {
    if (outcome === null || (typeof outcome !== 'object' && typeof outcome !== 'function')) {
      return { found: false };
    }
    const record = outcome as Record<string, unknown>;
    const meta = 'meta' in record ? record['meta'] : outcome;
    return meta === null || meta === undefined ? { found: false } : pickBinding(meta, path);
  }
  return { found: false };
}

function resolveArg(value: Json, steps: Readonly<Record<string, Json>>): Json {
  if (Array.isArray(value)) {
    return value.map((item: Json) => resolveArg(item, steps));
  }
  if (typeof value === 'object' && value !== null) {
    if ('$ref' in value) {
      const ref = String(value.$ref);
      const resolved = resolveBinding(ref, steps);
      if (!resolved.found) {
        throw new Error(`binding ${ref} names a value no step produced`);
      }
      return resolved.value;
    }
    if ('$number' in value) {
      return taggedNumber(value);
    }
    if ('seconds' in value) {
      return seconds(value);
    }
    return Object.fromEntries(
      Object.entries(value as Record<string, Json>).map(([key, item]) => [
        key,
        resolveArg(item, steps),
      ]),
    );
  }
  return value;
}

/** The vector's headers as a plain object: a repeated name is a list, or, as Node's `IncomingMessage` has it, joined. */
function vectorHeaders(vector: Json, joined: boolean): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [name, value] of vector.headers as [string, string][]) {
    const existing = out[name];
    if (existing === undefined) {
      out[name] = value;
    } else if (joined) {
      out[name] = `${String(existing)}, ${value}`;
    } else {
      out[name] = [...(Array.isArray(existing) ? existing : [existing]), value];
    }
  }
  return out;
}

async function settle(run: Promise<WebhookEvent>): Promise<unknown> {
  try {
    return await run;
  } catch (error) {
    return error;
  }
}

/** The raw form with both shapes a server gives repeated headers; they must agree. */
async function runRaw(
  now: () => number,
  body: Uint8Array,
  vector: Json,
  key: string,
): Promise<unknown> {
  const lists = await settle(verifyWebhookAt(now, body, vectorHeaders(vector, false), key));
  const joined = await settle(verifyWebhookAt(now, body, vectorHeaders(vector, true), key));
  const same =
    lists instanceof Error || joined instanceof Error
      ? errorClass(lists) === errorClass(joined)
      : (lists as WebhookEvent).eventId === (joined as WebhookEvent).eventId;
  if (!same) {
    throw new Error(
      `the list and joined header shapes disagree: ${errorClass(lists)} and ${errorClass(joined)}`,
    );
  }
  if (lists instanceof Error) {
    throw lists;
  }
  return lists;
}

function vectorKey(vector: Json): string {
  const key: Json = vector.signingKey;
  if (typeof key === 'object' && key !== null) {
    if (key.key === 'synthetic-1') {
      return syntheticKey(1);
    }
    if (key.key === 'synthetic-2') {
      return syntheticKey(2);
    }
    return String(key.key);
  }
  return String(key);
}

/** Runs one webhook vector through one form, returning the event or the error. */
async function runVector(
  vector: Json,
  form: 'raw' | 'request',
): Promise<{ value: unknown; reads?: Json }> {
  const body = new Uint8Array(Buffer.from(vector.body.base64 as string, 'base64'));
  const key = vectorKey(vector);
  const now = (): number => Number(vector.now);
  try {
    if (form === 'raw') {
      return { value: await runRaw(now, body, vector, key) };
    }
    const chunkBytes = Number(vector.reads?.chunkBytes ?? 64 * 1024);
    let chunksRead = 0;
    let cancelled = false;
    let offset = 0;
    const pairs = vector.headers as [string, string][];
    const headers = {
      get: (name: string): string | null => {
        const values = pairs
          .filter(([key]) => key.toLowerCase() === name.toLowerCase())
          .map(([, value]) => value);
        return values.length === 0 ? null : values.join(', ');
      },
    };
    const request = {
      headers,
      body: {
        getReader: () => ({
          read: (): Promise<{ done: boolean; value?: Uint8Array }> => {
            if (offset >= body.length) {
              return Promise.resolve({ done: true });
            }
            chunksRead += 1;
            const chunk = body.slice(offset, offset + chunkBytes);
            offset += chunkBytes;
            return Promise.resolve({ done: false, value: chunk });
          },
          cancel: (): Promise<void> => {
            cancelled = true;
            return Promise.resolve();
          },
        }),
      },
    };
    const options =
      vector.maxBodyBytes === null ? undefined : { maxBodyBytes: Number(vector.maxBodyBytes) };
    try {
      const value = await verifyWebhookAt(now, request, key, options);
      return { value, reads: { chunksRead, cancelled } };
    } catch (error) {
      return { value: error, reads: { chunksRead, cancelled } };
    }
  } catch (error) {
    return { value: error };
  }
}

async function callOne(
  call: string,
  rawArgs: Json,
  client: AlsoAskedClient,
  steps: Readonly<Record<string, Json>>,
  signal: AbortSignal | undefined,
): Promise<unknown> {
  const args = resolveArg(rawArgs ?? {}, steps) as Record<string, Json>;
  validateArguments(call, args);
  const withSignal = (extra: Record<string, unknown>): Record<string, unknown> => ({
    ...extra,
    ...(signal === undefined ? {} : { signal }),
  });
  switch (call) {
    case 'op.performSearch': {
      const { terms, ...rest } = args;
      return await client.performSearch(terms as string | string[], withSignal(rest));
    }
    case 'op.startSearch': {
      const { terms, ...rest } = args;
      return await client.startSearch(terms as string | string[], withSignal(rest));
    }
    case 'op.getAccount':
      return await client.getAccount(withSignal(args));
    case 'op.getSearch': {
      const { searchId, ...rest } = args;
      return await client.getSearch(searchId as string, withSignal(rest));
    }
    case 'op.deleteSearch': {
      const { searchId, ...rest } = args;
      return await client.deleteSearch(searchId as string, withSignal(rest));
    }
    case 'op.listSearches':
      return await client.listSearches(withSignal(args));
    case 'helper.waitForSearch': {
      const { searchId, ...rest } = args;
      return await client.waitForSearch(searchId as string, withSignal(rest));
    }
    case 'helper.iterateSearches': {
      const items: unknown[] = [];
      for await (const item of client.iterateSearches(withSignal(args))) {
        items.push(item);
      }
      return items;
    }
    case 'helper.newIdempotencyKey':
      return client.newIdempotencyKey();
    case 'helper.sampleWebhookBody':
      return { sha256: createHash('sha256').update(sampleWebhookBody()).digest('hex') };
    case 'helper.verifyWebhook':
    case 'helper.verifyWebhook.request': {
      const vector = loadVector(String(args['vector']));
      const form =
        call === 'helper.verifyWebhook.request' || !(vector.forms as string[]).includes('raw')
          ? 'request'
          : 'raw';
      const outcome = await runVector(vector, form);
      if (outcome.value instanceof Error) {
        throw outcome.value;
      }
      return outcome.value;
    }
    case 'helper.signWebhookForTesting': {
      const vector = loadVector(String(args['vector']));
      const timestamp = Number(vector.signedWith?.signedTimestamp ?? vector.now);
      return await signWebhookForTesting(
        new Uint8Array(Buffer.from(vector.body.base64 as string, 'base64')),
        vectorKey(vector),
        new Date(timestamp * 1000),
      );
    }
    default:
      throw new Error(`unknown call ${call}`);
  }
}

const SEARCH_ARGUMENTS = [
  'terms',
  'language',
  'region',
  'depth',
  'fresh',
  'notifyWebhooks',
  'coordinates',
  'idempotencyKey',
] as const;

const CALL_LIMIT_ARGUMENTS = ['requestTimeout', 'maxRetries', 'maxRetryWait'] as const;

const CALL_ARGUMENTS: Readonly<Record<string, readonly string[]>> = {
  'op.performSearch': [...SEARCH_ARGUMENTS, 'waitTimeout', 'deadline', ...CALL_LIMIT_ARGUMENTS],
  'op.startSearch': [...SEARCH_ARGUMENTS, 'deadline', ...CALL_LIMIT_ARGUMENTS],
  'op.getAccount': ['deadline', ...CALL_LIMIT_ARGUMENTS],
  'op.getSearch': ['searchId', 'deadline', ...CALL_LIMIT_ARGUMENTS],
  'op.deleteSearch': ['searchId', 'deadline', ...CALL_LIMIT_ARGUMENTS],
  'op.listSearches': ['page', 'count', 'deadline', ...CALL_LIMIT_ARGUMENTS],
  'helper.waitForSearch': ['searchId', 'waitTimeout', 'deadline', ...CALL_LIMIT_ARGUMENTS],
  'helper.iterateSearches': ['page', 'count', 'deadline', ...CALL_LIMIT_ARGUMENTS],
  'helper.newIdempotencyKey': [],
  'helper.verifyWebhook': ['vector'],
  'helper.verifyWebhook.request': ['vector'],
  'helper.signWebhookForTesting': ['vector'],
  'helper.sampleWebhookBody': [],
};

/** Rejects an argument the concept doesn't take, so a misspelt input can't be silently ignored. */
function validateArguments(call: string, args: Readonly<Record<string, Json>>): void {
  const allowed = CALL_ARGUMENTS[call];
  if (allowed === undefined) {
    return;
  }
  for (const name of Object.keys(args)) {
    if (!allowed.includes(name)) {
      throw new Error(`unknown argument ${name} for ${call}`);
    }
  }
}

/**
 * Runs a webhook vector through a form and returns what differs from its expectation: the event's fields, or the
 * error's fields, message and secrets through the step matcher, and that a rejected body stops being read.
 */
export async function checkVector(vector: Json, form: 'raw' | 'request'): Promise<string[]> {
  const outcome = await runVector(vector, form);
  const expected: Json = vector.expect;
  const reads = vectorReadFailures(vector, outcome);
  if ('event' in expected) {
    const failures =
      outcome.value instanceof Error
        ? [`event: got ${errorClass(outcome.value)}: ${outcome.value.message}`]
        : missing(normaliseValue(outcome.value), expected.event, 'event');
    return [...failures, ...reads];
  }
  if (!(outcome.value instanceof Error)) {
    return [`error: expected ${expected.error.class}, got an event`, ...reads];
  }
  const failures = checkError('', outcome.value, expected.error, {}, [vectorKey(vector)]).map(
    (failure) => `error: ${failure}`,
  );
  return [...failures, ...reads];
}

/** The vector's `reads` expectations a request-form outcome must meet, whether it produced an event or an error. */
function vectorReadFailures(vector: Json, outcome: { reads?: Json }): string[] {
  const failures: string[] = [];
  if (vector.reads?.cancelled === true && outcome.reads?.cancelled !== true) {
    failures.push('reads: the body was not cancelled');
  }
  const maxChunks = vector.reads?.maxChunksRead;
  if (maxChunks !== undefined && Number(outcome.reads?.chunksRead) > Number(maxChunks)) {
    failures.push(`reads: ${outcome.reads?.chunksRead} chunks read, over ${maxChunks}`);
  }
  return failures;
}

function secretForms(error: unknown, depth = 0): string[] {
  const forms: string[] = [];
  try {
    forms.push(String(error), inspect(error, { depth: 6, showHidden: true }));
  } catch {
    // An unprintable value has no form to leak.
  }
  try {
    forms.push(JSON.stringify(error) ?? '');
  } catch {
    // A circular value isn't serialised.
  }
  if (error instanceof Error && error.cause !== undefined && depth < 6) {
    forms.push(...secretForms(error.cause, depth + 1));
  }
  return forms;
}

function repeatedSentences(message: string): string[] {
  const sentences = message
    .split(/(?<=[.!?])\s+/u)
    .map((part) => part.trim())
    .filter((part) => part !== '');
  return [...new Set(sentences)]
    .filter((sentence) => sentences.filter((item) => item === sentence).length > 1)
    .map((sentence) => `message repeats ${JSON.stringify(sentence)}`);
}

/**
 * A scenario's `pattern`, with search semantics. A leading `(?i)`, RE2's flag group, which ECMAScript has no syntax
 * for, becomes the `i` flag; CONTRACT.md ("Scenario sources") asks for the syntax the two share, and
 * `options/wait-timeout-refused` and `options/wait-timeout-non-finite` use it all the same.
 */
function scenarioPattern(pattern: string): RegExp {
  return pattern.startsWith('(?i)') ? new RegExp(pattern.slice(4), 'iu') : new RegExp(pattern, 'u');
}

const ERROR_EXPECTATION_KEYS: ReadonlySet<string> = new Set([
  'class',
  'type',
  'statusCode',
  'retryable',
  'reason',
  'requestId',
  'rayId',
  'requestIds',
  'rayIds',
  'attempts',
  'fieldErrors',
  'searchId',
  'page',
  'idempotencyKey',
  'retryBefore',
  'firstSentAt',
  'retryAfter',
  'rateLimit',
  'credits',
  'contentType',
  'bodyExcerptLength',
  'location',
  'argument',
  'fields',
  'present',
  'absent',
  'messageContains',
  'messageNotContains',
  'secretsAbsent',
  ...CAUSE_KEYS,
]);

function stepPrefix(stepId: string): string {
  return stepId === '' ? '' : `${stepId}: `;
}

/** Checks the error a step must have raised: its class, fields, message and that no secret leaked into it. */
function checkError(
  stepId: string,
  actual: unknown,
  want: Json,
  values: Readonly<Record<string, string>>,
  secrets: readonly string[],
): string[] {
  const prefix = stepPrefix(stepId);
  if (!(actual instanceof Error)) {
    return [`${prefix}expected error ${want.class}, got ${typeof actual}`];
  }
  const failures: string[] = [];
  const unknown = Object.keys(want as Record<string, Json>).filter(
    (key) => !ERROR_EXPECTATION_KEYS.has(key),
  );
  if (unknown.length > 0) {
    failures.push(`${prefix}unknown error expectation key ${unknown.join(', ')}`);
  }
  const dump = normaliseError(actual);
  if (dump.class !== want.class) {
    failures.push(`${prefix}class ${dump.class} != ${want.class}`);
  }
  const skip = new Set([
    'class',
    'messageContains',
    'messageNotContains',
    'present',
    'absent',
    'fields',
    'secretsAbsent',
    'bodyExcerptLength',
    'argument',
    ...CAUSE_KEYS,
  ]);
  for (const [key, value] of Object.entries(want as Record<string, Json>)) {
    if (!ERROR_EXPECTATION_KEYS.has(key)) {
      continue;
    }
    if (!(skip.has(key) || match(dump[key], value))) {
      failures.push(`${prefix}${key} ${JSON.stringify(dump[key])} != ${JSON.stringify(value)}`);
    }
  }
  if (
    'bodyExcerptLength' in want &&
    Array.from(String(dump.bodyExcerpt ?? '')).length !== want.bodyExcerptLength
  ) {
    failures.push(`${prefix}bodyExcerpt length != ${want.bodyExcerptLength}`);
  }
  if ('argument' in want) {
    const wanted: Json = want.argument;
    const ok =
      typeof wanted === 'string'
        ? dump.argument === fill(wanted, values)
        : scenarioPattern(String(wanted.pattern)).test(String(dump.argument));
    if (!ok) {
      failures.push(`${prefix}argument ${dump.argument} != ${JSON.stringify(wanted)}`);
    }
  }
  for (const [name, value] of Object.entries((want.fields ?? {}) as Record<string, Json>)) {
    if (!match(dump[name], value)) {
      failures.push(
        `${prefix}field ${name} ${JSON.stringify(dump[name])} != ${JSON.stringify(value)}`,
      );
    }
  }
  const observed = observedError(actual, dump.searchInputs);
  for (const key of CAUSE_KEYS.filter((name) => name in want)) {
    const problem = causeKeyFailure(key, want[key], observed);
    if (problem !== null) {
      failures.push(`${prefix}${key}: ${problem}`);
    }
  }
  for (const name of (want.present ?? []) as string[]) {
    if (dump[name] === null || dump[name] === undefined) {
      failures.push(`${prefix}present ${name} missing`);
    }
  }
  for (const name of (want.absent ?? []) as string[]) {
    if (dump[name] !== null && dump[name] !== undefined) {
      failures.push(`${prefix}absent ${name} present`);
    }
  }
  failures.push(...checkMessage(stepId, actual, dump, want, values));
  if (want.secretsAbsent === true && leakedSecret(secretForms(actual), secrets) !== null) {
    failures.push(`${prefix}secretsAbsent: a secret appears in the error's forms`);
  }
  return failures;
}

/** Checks the error message against the scenario's required and forbidden text, and for repeated sentences. */
function checkMessage(
  stepId: string,
  actual: Error,
  dump: Json,
  want: Json,
  values: Readonly<Record<string, string>>,
): string[] {
  const failures: string[] = [];
  const prefix = stepPrefix(stepId);
  const message = String(dump.message);
  const stepValues = valuesFor(actual, values);
  for (const text of (want.messageContains ?? []) as string[]) {
    const part = fill(text, stepValues);
    if (!message.includes(part)) {
      failures.push(`${prefix}message lacks ${JSON.stringify(part)}`);
    }
  }
  for (const text of (want.messageNotContains ?? []) as string[]) {
    if (message.includes(fill(text, stepValues))) {
      failures.push(`${prefix}message contains ${JSON.stringify(text)}`);
    }
  }
  failures.push(...repeatedSentences(message).map((problem) => `${prefix}${problem}`));
  return failures;
}

const META_EXPECTATION_KEYS: ReadonlySet<string> = new Set([
  'requestId',
  'rayId',
  'credits',
  'rateLimit',
  'idempotencyKey',
  'replayed',
  'present',
  'absent',
]);

const META_FIELD_KEYS: ReadonlySet<string> = new Set([
  'requestId',
  'rayId',
  'credits',
  'rateLimit',
  'retryAfter',
  'idempotencyKey',
]);

/** Checks the response metadata of a step's value against the scenario's `meta` expectation. */
function checkMeta(stepId: string, actual: unknown, want: Json): string[] {
  const rawMeta = (actual as Json)?.meta ?? actual;
  if (rawMeta === null || rawMeta === undefined) {
    return [`${stepId}: meta missing`];
  }
  const failures: string[] = [];
  const unknown = Object.keys(want as Record<string, Json>).filter(
    (key) => !META_EXPECTATION_KEYS.has(key),
  );
  if (unknown.length > 0) {
    failures.push(`${stepId}: unknown meta expectation key ${unknown.join(', ')}`);
  }
  for (const list of ['present', 'absent'] as const) {
    for (const name of (want[list] ?? []) as string[]) {
      if (!META_FIELD_KEYS.has(name)) {
        failures.push(`${stepId}: meta.${list} names unknown field ${name}`);
      }
    }
  }
  const dump = normaliseMeta(rawMeta);
  for (const name of (want.present ?? []) as string[]) {
    if (!META_FIELD_KEYS.has(name)) {
      continue;
    }
    if (dump[name] === null || dump[name] === undefined) {
      failures.push(`${stepId}: meta.${name} missing`);
    }
  }
  for (const name of (want.absent ?? []) as string[]) {
    if (!META_FIELD_KEYS.has(name)) {
      continue;
    }
    if (name === 'replayed' && dump[name] === false) {
      continue;
    }
    if (dump[name] !== null && dump[name] !== undefined) {
      failures.push(`${stepId}: meta.${name} present`);
    }
  }
  for (const [name, value] of Object.entries(want as Record<string, Json>)) {
    if (
      name !== 'present' &&
      name !== 'absent' &&
      META_EXPECTATION_KEYS.has(name) &&
      !match(dump[name], value)
    ) {
      failures.push(`${stepId}: meta.${name} mismatch`);
    }
  }
  return failures;
}

/** Checks a step's value against the scenario's `value`, and that the named fields stay out of its string forms. */
function checkValue(
  stepId: string,
  actual: unknown,
  expected: Json,
  secrets: readonly string[],
): string[] {
  const failures = missing(normaliseValue(actual), expected.value, stepId);
  const forms = [String(actual), inspect(actual, { depth: 6 }), JSON.stringify(actual) ?? ''];
  const named = ((expected.stringFormsOmit ?? []) as string[]).map((name) => [
    name,
    String((actual as Json)?.[name] ?? ''),
  ]);
  for (const [name, text] of named) {
    if (shownText(forms, [text ?? '']) !== null) {
      failures.unshift(`${stepId}: stringFormsOmit: ${name} appears in a string form`);
    }
  }
  if (expected.secretsAbsent === true && leakedSecret(forms, secrets) !== null) {
    failures.push(`${stepId}: secretsAbsent: a secret appears in the value's forms`);
  }
  return failures;
}

const OUTCOME_KEYS: ReadonlySet<string> = new Set([
  'error',
  'cancelled',
  'value',
  'meta',
  'stringFormsOmit',
  'secretsAbsent',
]);

function checkOutcome(
  stepId: string,
  actual: unknown,
  expected: Json,
  secrets: readonly string[],
  values: Readonly<Record<string, string>>,
  cancelReason?: unknown,
): string[] {
  const unknown = Object.keys(expected as object).filter((key) => !OUTCOME_KEYS.has(key));
  if (unknown.length > 0) {
    return [`${stepId}: unknown expectation key ${unknown.join(', ')}`];
  }
  if ('error' in expected) {
    return checkError(stepId, actual, expected.error, values, secrets);
  }
  if ('cancelled' in expected) {
    // The call must reject with the reason of the signal the runner aborted, not with some other error.
    return cancelReason === undefined || actual !== cancelReason
      ? [`${stepId}: expected cancellation, got ${errorClass(actual)}`]
      : [];
  }
  if (actual instanceof Error) {
    return [`${stepId}: unexpected error ${errorClass(actual)}: ${actual.message}`];
  }
  return [
    ...('meta' in expected ? checkMeta(stepId, actual, expected.meta) : []),
    ...('value' in expected ? checkValue(stepId, actual, expected, secrets) : []),
  ];
}

function valuesFor(error: unknown, base: Readonly<Record<string, string>>): Record<string, string> {
  const fields = error as Record<string, unknown>;
  const out: Record<string, string> = { ...base };
  if (typeof fields['idempotencyKey'] === 'string') {
    out['idempotencyKey'] = fields['idempotencyKey'];
  }
  if (typeof fields['searchId'] === 'string') {
    out['searchId'] = fields['searchId'];
  }
  return out;
}

/**
 * The `fetch` a scenario's `httpClient` names, built over the pass's own: the in-process fetch, or the platform's.
 * `sdk` leaves the SDK's own; the stack's default, the README's counting form and the variants meant for other
 * stacks (a default timeout, client-level default headers) are all the platform's `fetch`, called through a wrapper.
 */
function injectedClient(
  kind: string | undefined,
  base: typeof fetch | undefined,
): typeof fetch | undefined {
  if (kind === undefined || kind === 'sdk') {
    return base;
  }
  const send: typeof fetch = base ?? (async (input, init) => await fetch(input, init));
  if (kind === 'marker-header') {
    return async (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('X-Injected-Client', '1');
      return await send(input, { ...init, headers });
    };
  }
  return async (input, init) => await send(input, init);
}

/** Builds the client a scenario describes, with this pass's seams. */
function buildClient(
  scenario: Json,
  placeholders: Readonly<Record<string, string>>,
  seams: Seams,
  base: typeof fetch | undefined,
): AlsoAskedClient {
  const spec: Json = scenario.client ?? {};
  const key = apiKeyOf(scenario);
  const options: Record<string, unknown> = {};
  const given: Record<string, Json> = { ...(spec.options ?? {}) };
  for (const name of ['requestTimeout', 'maxRetryWait']) {
    if (name in given) {
      options[name] = seconds(given[name]);
      delete given[name];
    }
  }
  for (const name of ['environment', 'maxRetries', 'userAgentSuffix']) {
    if (name in given) {
      options[name] = given[name];
    }
  }
  if (typeof given['baseUrl'] === 'string') {
    options['baseUrl'] = replacePlaceholders(given['baseUrl'], placeholders);
  }
  const httpClient = injectedClient(given['httpClient'] as string | undefined, base);
  const unknownOptions = Object.keys(given).filter(
    (name) =>
      !['environment', 'maxRetries', 'userAgentSuffix', 'baseUrl', 'httpClient'].includes(name),
  );
  if (unknownOptions.length > 0) {
    throw new Error(`unknown client option ${unknownOptions.join(', ')}`);
  }
  if (httpClient !== undefined) {
    options['httpClient'] = httpClient;
  }
  if (spec.construct === 'fromEnv') {
    return withEnvironment(spec, key, placeholders, () =>
      withSeams(seams, () => AlsoAskedClient.fromEnv(options)),
    );
  }
  return withSeams(seams, () => new AlsoAskedClient(key, options));
}

/** The scenario's environment variables that `fromEnv` doesn't read, such as `HTTPS_PROXY`, with placeholders filled. */
function otherEnvironment(
  scenario: Json,
  placeholders: Readonly<Record<string, string>>,
): Record<string, string> {
  const values = Object.fromEntries(
    Object.entries((scenario.client?.env ?? {}) as Record<string, string>)
      .filter(([name]) => !name.startsWith('ALSOASKED_'))
      .map(([name, value]) => [name, replacePlaceholders(value, placeholders)]),
  );
  for (const [name, value] of Object.entries(values)) {
    if (name.includes('PROXY')) {
      values[name.toLowerCase()] = value;
    }
  }
  return values;
}

/** Runs with the variables set in `process.env`, then puts the earlier values back. */
async function withProcessEnv<T>(
  variables: Readonly<Record<string, string>>,
  run: () => Promise<T>,
): Promise<T> {
  const previous = Object.keys(variables).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, variables);
  try {
    return await run();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  }
}

function withEnvironment<T>(
  spec: Json,
  key: string,
  placeholders: Readonly<Record<string, string>>,
  run: () => T,
): T {
  const names = ['ALSOASKED_API_KEY', 'ALSOASKED_BASE_URL'];
  const previous = names.map((name) => process.env[name]);
  process.env['ALSOASKED_API_KEY'] = key;
  const base = spec.env?.ALSOASKED_BASE_URL as string | undefined;
  if (base === undefined) {
    delete process.env['ALSOASKED_BASE_URL'];
  } else {
    process.env['ALSOASKED_BASE_URL'] = replacePlaceholders(base, placeholders);
  }
  try {
    return run();
  } finally {
    names.forEach((name, index) => {
      const value = previous[index];
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    });
  }
}

function basePathOf(baseUrl: string): string {
  return new URL(baseUrl).pathname.replace(/\/$/u, '');
}

function constructFailures(
  scenario: Json,
  expected: Json,
  placeholders: Readonly<Record<string, string>>,
  seams: Seams,
): string[] {
  const failures: string[] = [];
  const secret = apiKeyOf(scenario);
  let client: AlsoAskedClient | undefined;
  let resolved: ClientConfig | undefined;
  const observing: Seams = {
    ...seams,
    observeConfig: (config) => {
      resolved = config;
    },
  };
  try {
    client = buildClient(scenario, placeholders, observing, undefined);
  } catch (error) {
    if (!('error' in expected)) {
      return [`unexpected construction error ${String(error)}`];
    }
    const want: Json = expected.error;
    return checkError('c1', error, want, {}, [secret]);
  }
  if ('error' in expected) {
    return ['c1: construction succeeded'];
  }
  // The defaults are the constructed client's own resolved options, read through its configuration seam.
  const value = {
    environment: client.environment,
    baseUrl: resolved?.baseUrl,
    defaults: resolved === undefined ? null : defaultsDump(resolved, observing),
  };
  failures.push(...missing(value, expected.value, 'c1'));
  if (expected.secretsAbsent === true && leakedSecret(secretForms(client), [secret]) !== null) {
    failures.push('c1: secretsAbsent: a secret appears in the client');
  }
  return failures;
}

export interface RunOptions {
  readonly pass: 'in-process' | 'socket';
  readonly server?: MockServer | undefined;
  /** A scenario supplied directly by a harness self-test instead of loaded from the corpus. */
  readonly scenario?: Json | undefined;
}

/** What a scenario run needs before its first step: the scenario, its clock, placeholders and seams. */
interface Setup {
  readonly scenario: Json;
  readonly expected: Json;
  readonly clock: VirtualClock;
  readonly placeholders: Readonly<Record<string, string>>;
  readonly sessionId: string | undefined;
  readonly passName: string;
  readonly socket: boolean;
  readonly keySeam: KeySeam;
  readonly baseUrl: string;
  readonly seams: Seams;
  /** The in-process fetch, once built; the attempt observer reads it to tell the server each time to headers. */
  readonly attempt: { fake: InProcessFetch | undefined };
}

/** What the steps produced: each step's value or error, and the time they took. */
interface Played {
  readonly steps: Record<string, unknown>;
  readonly cancelControllers: ReadonlyMap<string, AbortController>;
  /** Step timing and ordering failures found before the steps ran. */
  readonly failures: readonly string[];
  /** The virtual seconds the steps took. */
  readonly elapsed: number;
  /** The virtual monotonic time (ms) the first step started at. */
  readonly startMono: number;
  readonly realSeconds: number;
}

async function openSetup(
  scenarioId: string,
  caseName: string | undefined,
  options: RunOptions,
): Promise<Setup> {
  const socket = options.pass === 'socket';
  const scenario =
    options.scenario === undefined
      ? loadScenario(scenarioId, caseName)
      : (structuredClone(options.scenario) as Json);
  const spec: Json = scenario.client ?? {};
  const clockSpec: Json = scenario.clock ?? {};
  const clock = new VirtualClock(
    clockSpec.start === undefined ? DEFAULT_CLOCK_START : parseTime(String(clockSpec.start)),
    Number(clockSpec.serverOffset ?? 0),
    Number(clockSpec.sleepOverrun ?? 0),
  );
  let placeholders = IN_PROCESS_PLACEHOLDERS;
  let sessionId: string | undefined;
  if (socket && options.server !== undefined) {
    const timeScale = (scenario.tags as string[]).includes('wire-only') ? 1 : 0.01;
    const created: Json = await options.server.createSession(scenarioId, caseName, timeScale);
    sessionId = String(created.id);
    placeholders = {
      ...(created.placeholders as Record<string, string>),
      $closedPortBaseUrl: await options.server.closedPort(),
    };
    if (spec.options?.baseUrl === undefined && spec.env?.ALSOASKED_BASE_URL === undefined) {
      scenario.client = { ...spec, options: { ...(spec.options ?? {}), baseUrl: created.baseUrl } };
    }
  }
  const keySeam = new KeySeam(scenario.keys as string[] | undefined);
  const inprocessBase =
    placeholders['$mockBaseUrl'] ?? IN_PROCESS_PLACEHOLDERS['$mockBaseUrl'] ?? '';
  const baseUrl = replacePlaceholders(
    String((scenario.client?.options?.baseUrl as string | undefined) ?? inprocessBase),
    placeholders,
  );
  const attempt: Setup['attempt'] = { fake: undefined };
  const seams: Seams = {
    ...realSeams(),
    now: () => clock.wall,
    monotonic: () => clock.mono,
    sleep: async (ms, signal) => {
      await clock.sleep(ms, signal);
    },
    random: sequence((scenario.random as number[] | undefined) ?? [0]),
    newKey: () => keySeam.next(),
    onAttempt: (timeToHeaders) => {
      if (attempt.fake !== undefined) {
        attempt.fake.timeToHeaders = timeToHeaders;
      }
    },
    ...(socket
      ? {}
      : { setTimer: (ms: number, callback: () => void) => clock.setTimer(ms, callback) }),
  };
  if (spec.seams?.bodyInactivityLimit !== undefined) {
    seams.bodyInactivityLimit = seconds(spec.seams.bodyInactivityLimit);
  }
  return {
    scenario,
    expected: scenario.expect,
    clock,
    placeholders,
    sessionId,
    passName: socket ? 'socket' : 'in-process',
    socket,
    keySeam,
    baseUrl,
    seams,
    attempt,
  };
}

/** Runs the scenario's steps, one after the other, with the parallel calls of a step started together. */
async function playSteps(setup: Setup, client: AlsoAskedClient): Promise<Played> {
  const { scenario, clock } = setup;
  const steps: Record<string, unknown> = {};
  setup.attempt.fake?.setSteps(steps);
  const cancels = (scenario.steps as Json[]).filter((step) => 'cancel' in step);
  const cancelControllers = new Map<string, AbortController>();
  const failures: string[] = [];
  const startMono = clock.mono;
  const realStart = performance.now();
  for (const step of scenario.steps as Json[]) {
    if ('cancel' in step) {
      continue;
    }
    if (step.at !== undefined) {
      const at = Number(step.at);
      const atMono = startMono + at * 1000;
      if (!Number.isFinite(at) || at < 0) {
        failures.push(`step ${String(step.id)} has an unusable at ${String(step.at)}`);
        break;
      }
      if (atMono < clock.mono - 1e-6) {
        failures.push(
          `step ${String(step.id)} at ${String(at)} is before the previous step ended at ${String((clock.mono - startMono) / 1000)} seconds`,
        );
        break;
      }
      if (atMono > clock.mono) {
        clock.advance(atMono - clock.mono);
      }
    }
    const stepStart = clock.mono;
    const calls: Json[] = step.parallel ?? [step];
    clock.watchBounds(calls);
    const controllers = new Map<string, AbortController>();
    let orderingFailed = false;
    for (const cancel of cancels) {
      if (calls.some((call) => call.id === cancel.cancel)) {
        const cancelAt = Number(cancel.at);
        const cancelMono = startMono + cancelAt * 1000;
        if (!Number.isFinite(cancelAt) || cancelAt < 0) {
          failures.push(`cancel ${String(cancel.id)} has an unusable at ${String(cancel.at)}`);
          orderingFailed = true;
          break;
        }
        if (cancelMono < stepStart - 1e-6) {
          failures.push(
            `cancel ${String(cancel.id)} at ${String(cancel.at)} is before its target ${String(cancel.cancel)} started at ${String((stepStart - startMono) / 1000)} seconds`,
          );
          orderingFailed = true;
          break;
        }
        const controller = new AbortController();
        controllers.set(String(cancel.cancel), controller);
        cancelControllers.set(String(cancel.cancel), controller);
        clock.at(cancelMono, () => {
          controller.abort();
        });
      }
    }
    if (orderingFailed) {
      break;
    }
    const settled = await Promise.all(
      calls.map(async (call) => {
        try {
          return [
            call.id as string,
            await callOne(
              call.call as string,
              call.args,
              client,
              steps as Record<string, Json>,
              controllers.get(call.id as string)?.signal,
            ),
          ] as const;
        } catch (error) {
          return [call.id as string, error] as const;
        }
      }),
    );
    for (const [id, value] of settled) {
      steps[id] = value;
    }
  }
  return {
    steps,
    cancelControllers,
    failures,
    elapsed: (clock.mono - startMono) / 1000,
    startMono,
    realSeconds: (performance.now() - realStart) / 1000,
  };
}

const EXPECT_KEYS: ReadonlySet<string> = new Set([
  'construct',
  'distinctIdempotencyKeys',
  'distinctSteps',
  'elapsed',
  'proxySawConnect',
  'realTime',
  'steps',
]);

/** Checks that the named steps returned values and that no two returned the same normalised value. */
function checkDistinctSteps(
  stepIds: readonly string[],
  steps: Readonly<Record<string, unknown>>,
): string[] {
  const failures: string[] = [];
  const seen = new Map<string, string>();
  for (const id of stepIds) {
    const value = steps[id];
    if (value === undefined || value === null || value instanceof Error) {
      failures.push(`distinctSteps: step ${id} returned no value`);
      continue;
    }
    const text = JSON.stringify(normaliseValue(value));
    const earlier = seen.get(text);
    if (earlier === undefined) {
      seen.set(text, id);
    } else {
      failures.push(`distinctSteps: steps ${earlier} and ${id} returned the same value`);
    }
  }
  return failures;
}

/** The secrets a step's forms must not show: the API key, and the signing key of a webhook vector it verifies. */
function stepSecrets(scenario: Json, stepId: string): string[] {
  const secrets = [apiKeyOf(scenario)];
  const calls = ((scenario.steps ?? []) as Json[]).flatMap((step) => step.parallel ?? [step]);
  const call = calls.find((item) => item.id === stepId);
  if (typeof call?.args?.vector === 'string') {
    secrets.push(vectorKey(loadVector(call.args.vector)));
  }
  return secrets.filter((secret) => secret !== '');
}

/** Checks what the scenario says about the steps: time, keys, each step's outcome and the elapsed bounds. */
function checkPlayed(setup: Setup, played: Played): string[] {
  const { scenario, expected } = setup;
  const { fake } = setup.attempt;
  const failures: string[] = [];
  const ceiling: number | undefined = expected.realTime?.max;
  if (ceiling !== undefined && played.realSeconds > ceiling) {
    failures.push(
      `the call took ${played.realSeconds.toFixed(2)} real seconds, over the ${ceiling} s ceiling`,
    );
  }
  const distinct: string[] = expected.distinctIdempotencyKeys ?? [];
  if (distinct.length > 0) {
    if (fake !== undefined) {
      const keys = fake.exchanges
        .filter((item) => distinct.includes(item.id as string))
        .map((item) => item.key as string | undefined);
      if (new Set(keys).size !== keys.length) {
        failures.push(`Idempotency-Key values of ${distinct.join(', ')} must all differ`);
      }
    } else if (setup.sessionId === undefined) {
      // The socket pass delegates this check to the mock server's verdict; without either observer it can't run.
      failures.push(
        `distinctIdempotencyKeys ${distinct.join(', ')} cannot be checked without the in-process log or the mock server`,
      );
    }
  }
  const distinctSteps: string[] = expected.distinctSteps ?? [];
  if (distinctSteps.length > 0) {
    failures.push(...checkDistinctSteps(distinctSteps, played.steps));
  }
  const unknown = Object.keys(expected as object).filter((key) => !EXPECT_KEYS.has(key));
  if (unknown.length > 0) {
    failures.push(`unknown expectation key ${unknown.join(', ')}`);
  }
  for (const [stepId, outcome] of Object.entries((expected.steps ?? {}) as Record<string, Json>)) {
    failures.push(
      ...checkOutcome(
        stepId,
        played.steps[stepId],
        outcome,
        stepSecrets(scenario, stepId),
        {},
        played.cancelControllers.get(stepId)?.signal.reason,
      ),
    );
  }
  if ('elapsed' in expected) {
    const bounds: Json = expected.elapsed;
    const inside =
      Number(bounds.min ?? 0) - 1e-6 <= played.elapsed &&
      played.elapsed <= Number(bounds.max ?? Number.POSITIVE_INFINITY) + 1e-6;
    if (!inside) {
      failures.push(`elapsed ${played.elapsed} outside ${JSON.stringify(bounds)}`);
    }
  }
  return failures;
}

/**
 * Checks the in-process fetch: every scripted exchange was used, and each request matched its expectations. A
 * cancelled step excuses neither an unconsumed exchange nor an unexpected request (CONTRACT.md, "Runners").
 */
function checkFake(fake: InProcessFetch): string[] {
  const failures: string[] = [];
  if (fake.remaining > 0) {
    failures.push(`unconsumed exchanges: ${fake.remaining}`);
  }
  for (const exchange of fake.exchanges) {
    failures.push(...((exchange.failures ?? []) as string[]));
  }
  failures.push(...fake.unexpected.map((item) => `unexpected request ${item}`));
  return failures;
}

/**
 * Asks the mock server for its verdict on the session: the wire-level checks it ran itself. A cancelled step
 * excuses no unconsumed reply.
 */
async function checkServer(server: MockServer, sessionId: string): Promise<string[]> {
  const verdict: Json = await server.verdict(sessionId);
  const failures: string[] = ((verdict.failures ?? []) as string[]).map((text) =>
    text.replace(/^exchange \S+: /u, ''),
  );
  if ((verdict.unconsumed as string[]).length > 0) {
    failures.push(`unconsumed ${JSON.stringify(verdict.unconsumed)}`);
  }
  const unchecked = ((verdict.unchecked ?? []) as string[]).filter(
    (item) =>
      !(
        item.includes('the reset comes before it is read') || item.includes('(checked in process)')
      ),
  );
  if (unchecked.length > 0) {
    failures.push(`unchecked ${JSON.stringify(unchecked)}`);
  }
  return failures;
}

export async function runScenario(
  scenarioId: string,
  caseName: string | undefined,
  options: RunOptions,
): Promise<RunResult> {
  const setup = await openSetup(scenarioId, caseName, options);
  const { scenario, expected, placeholders, seams } = setup;
  const recordProxy =
    setup.socket && expected.proxySawConnect === 'record' && options.server !== undefined;
  if (recordProxy && options.server !== undefined) {
    await options.server.clearConnects();
  }
  const hasConstruct = 'construct' in expected;
  if (hasConstruct && !(scenario.steps as Json[] | undefined)?.length) {
    return result(
      constructFailures(scenario, expected.construct, placeholders, seams),
      'in-process',
    );
  }
  const constructProblems = hasConstruct
    ? constructFailures(scenario, expected.construct, placeholders, seams)
    : [];
  if (hasConstruct && 'error' in expected.construct) {
    return result(constructProblems, setup.passName);
  }
  if (!setup.socket) {
    setup.attempt.fake = new InProcessFetch(
      scenario,
      setup.clock,
      basePathOf(setup.baseUrl),
      apiKeyOf(scenario),
    );
  }
  const { fake } = setup.attempt;
  const client = buildClient(scenario, placeholders, seams, fake?.fetch);
  const played = await withProcessEnv(otherEnvironment(scenario, placeholders), () =>
    playSteps(setup, client),
  );
  const failures = [
    ...constructProblems,
    ...setup.keySeam.failures(),
    ...played.failures,
    ...checkPlayed(setup, played),
    ...(fake === undefined ? [] : checkFake(fake)),
    ...(setup.sessionId !== undefined && options.server !== undefined
      ? await checkServer(options.server, setup.sessionId)
      : []),
  ];
  let note: string | undefined;
  if (recordProxy && options.server !== undefined) {
    const connects = await options.server.connects();
    note = `HTTPS_PROXY ${connects.length === 0 ? 'was not used' : 'was used'}`;
  }
  const outcome = result(failures, setup.passName, note);
  if (failures.length === 0 && fake !== undefined) {
    outcome.trace = traceOf(fake, played);
  }
  return outcome;
}

/** The normalised trace of an in-process run: the requests with their virtual time, and each step's outcome. */
function traceOf(fake: InProcessFetch, played: Played): Json {
  const round = (value: number): number => Math.round(value * 100) / 100;
  const steps: Json = {};
  for (const [id, outcome] of Object.entries(played.steps)) {
    if (
      outcome instanceof Error &&
      outcome.name === 'AbortError' &&
      played.cancelControllers.has(id)
    ) {
      steps[id] = { cancelled: true };
    } else if (outcome instanceof Error) {
      const dump = normaliseError(outcome);
      steps[id] = {
        error: dump.class,
        retryable: dump.retryable ?? null,
        attempts: dump.attempts ?? null,
      };
    } else {
      steps[id] = { ok: true };
    }
  }
  return {
    elapsed: round(played.elapsed),
    requests: fake.log.map((entry) => ({
      request: entry.request,
      at: round((entry.mono - (entry.origin ?? played.startMono)) / 1000),
    })),
    steps,
  };
}

function result(failures: readonly string[], pass: string, note?: string): RunResult {
  const extra = note === undefined ? {} : { note };
  if (failures.length > 0) {
    return { status: 'failed', pass: [pass], reason: failures.slice(0, 8).join('; '), ...extra };
  }
  return { status: 'passed', pass: [pass], ...extra };
}
