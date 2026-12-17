/** Drives the SDK through scenarios and vectors and records raw observations for the central checker. */
import { createHash } from 'node:crypto';
import { AlsoAskedClient, withSeams } from '../../src/client.ts';
import type { WebhookEvent } from '../../src/index.ts';
import type { ClientConfig } from '../../src/internal/config.ts';
import { defaultsDump } from '../../src/internal/defaults.ts';
import { realSeams, type Seams } from '../../src/internal/seams.ts';
import type { FetchLike } from '../../src/options.ts';
import { sampleWebhookBody, signWebhookForTesting } from '../../src/testing.ts';
import { verifyWebhookAt } from '../../src/webhooks.ts';
import { displayForms, secretForms, serialisedFields } from './checks.ts';
import {
  apiKeyOf,
  DEFAULT_CLOCK_START,
  type Json,
  loadScenario,
  loadVector,
  parseTime,
  syntheticKey,
} from './corpus.ts';
import { InProcessFetch, KeySeam, VirtualClock } from './inprocess.ts';
import type { MockServer } from './mock-server.ts';
import { errorClass, normaliseError, normaliseMeta, normaliseValue } from './normalise.ts';

export interface RunResult {
  status: string;
  pass: string[];
  reason?: string;
  note?: string;
  trace?: Json;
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

class BindingError extends Error {}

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
        throw new BindingError(`binding ${ref} names a value no step produced`);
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

class Cancelled {
  readonly kind = 'cancelled';
}

function runtimeType(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (value === undefined) {
    return 'undefined';
  }
  if (typeof value === 'object' || typeof value === 'function') {
    const name = (value as { constructor?: { name?: string } }).constructor?.name;
    if (name !== undefined && name !== '') {
      return name;
    }
  }
  return typeof value;
}

function isResponseMeta(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (typeof record['replayed'] !== 'boolean') {
    return false;
  }
  return Object.keys(record).every((name) =>
    ['requestId', 'rayId', 'credits', 'rateLimit', 'idempotencyKey', 'replayed'].includes(name),
  );
}

function metaOf(value: unknown): { hasMeta: boolean; meta: Json } {
  if (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    'meta' in value
  ) {
    const meta = (value as Record<string, unknown>)['meta'];
    return {
      hasMeta: true,
      meta: meta === null || meta === undefined ? null : normaliseMeta(meta as Json),
    };
  }
  if (isResponseMeta(value)) {
    return { hasMeta: true, meta: normaliseMeta(value as Json) };
  }
  if (runtimeType(value) === 'SearchSummary') {
    return { hasMeta: true, meta: null };
  }
  return { hasMeta: false, meta: null };
}

function observeError(error: unknown, expected: Json | undefined): Json {
  const want: Json = expected?.error ?? {};
  const observation: Json = {
    kind: 'error',
    type: runtimeType(error),
    error: normaliseError(error),
    cause:
      error instanceof Error && error.cause !== undefined && error.cause !== null ? true : null,
  };
  if (want.secretsAbsent === true) {
    observation.strings = secretForms(error);
  }
  if ('serialisedKeeps' in want || 'serialisedDrops' in want) {
    observation.serialised = serialisedFields(error);
  }
  return observation;
}

function observeOutcome(outcome: unknown, expected: Json | undefined): Json {
  if (outcome instanceof Cancelled) {
    return { kind: 'cancelled', type: 'Cancelled' };
  }
  if (outcome instanceof BindingError) {
    return { kind: 'binding-error', type: 'BindingError', message: outcome.message };
  }
  if (outcome instanceof Error) {
    return observeError(outcome, expected);
  }
  const observation: Json = {
    kind: 'value',
    type: runtimeType(outcome),
    value: normaliseValue(outcome),
  };
  const meta = metaOf(outcome);
  observation.hasMeta = meta.hasMeta;
  observation.meta = meta.meta;
  const want: Json = expected ?? {};
  if (want.secretsAbsent === true) {
    observation.strings = secretForms(outcome);
  }
  if ('stringFormsOmit' in want) {
    observation.displayStrings = displayForms(outcome);
  }
  return observation;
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

/** Runs one webhook vector through one form and records its raw observation. */
export async function observeVector(name: string, form: 'raw' | 'request'): Promise<Json> {
  const vector = loadVector(name);
  const outcome = await runVector(vector, form);
  const expected: Json = vector.expect;
  const outcomeExpected: Json =
    'error' in expected ? { error: expected.error } : { value: expected.event };
  const observation: Json = {
    kind: 'vector',
    pass: 'in-process',
    outcome: observeOutcome(outcome.value, outcomeExpected),
  };
  if (vector.reads !== undefined && outcome.reads !== undefined) {
    observation.reads = {
      maxChunksRead: Number(outcome.reads.chunksRead),
      cancelled: outcome.reads.cancelled === true,
    };
  }
  return observation;
}

/**
 * The `fetch` a scenario's `httpClient` names, built over the pass's own: the in-process fetch, or the platform's.
 * `sdk` leaves the SDK's own; the stack's default, the README's counting form and the variants meant for other
 * stacks (a default timeout, client-level default headers) are all the platform's `fetch`, called through a wrapper.
 */
function injectedClient(
  kind: string | undefined,
  base: FetchLike | undefined,
): FetchLike | undefined {
  if (kind === undefined || kind === 'sdk') {
    return base;
  }
  const send: FetchLike = base ?? (async (input, init) => await fetch(input, init));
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
  base: FetchLike | undefined,
  logger?: { called: boolean },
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
  for (const name of ['environment', 'maxRetries', 'userAgentSuffix', 'dangerouslyAllowBrowser']) {
    if (name in given) {
      options[name] = given[name];
    }
  }
  if (typeof given['baseUrl'] === 'string') {
    options['baseUrl'] = replacePlaceholders(given['baseUrl'], placeholders);
  }
  const hasFetchAlias = 'fetch' in given;
  const httpClient =
    given['httpClient'] !== undefined || !hasFetchAlias
      ? injectedClient(given['httpClient'] as string | undefined, base)
      : undefined;
  const fetchAlias = hasFetchAlias
    ? injectedClient(given['fetch'] as string | undefined, base)
    : undefined;
  const unknownOptions = Object.keys(given).filter(
    (name) =>
      ![
        'environment',
        'maxRetries',
        'userAgentSuffix',
        'dangerouslyAllowBrowser',
        'baseUrl',
        'httpClient',
        'fetch',
        'logger',
      ].includes(name),
  );
  if (unknownOptions.length > 0) {
    throw new Error(`unknown client option ${unknownOptions.join(', ')}`);
  }
  if (httpClient !== undefined) {
    options['httpClient'] = httpClient;
  }
  if (fetchAlias !== undefined) {
    options['fetch'] = fetchAlias;
  }
  if (spec.seams?.logger === 'throwing' || given['logger'] === 'throwing') {
    options['logger'] = (): void => {
      if (logger !== undefined) {
        logger.called = true;
      }
      throw new Error('the conformance logger throws');
    };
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

function constructObservation(
  scenario: Json,
  expected: Json,
  placeholders: Readonly<Record<string, string>>,
  seams: Seams,
): Json {
  let resolved: ClientConfig | undefined;
  const observing: Seams = {
    ...seams,
    observeConfig: (config) => {
      resolved = config;
    },
  };
  let client: AlsoAskedClient;
  try {
    client = buildClient(scenario, placeholders, observing, undefined);
  } catch (error) {
    return observeError(error, expected);
  }
  if ('error' in expected) {
    return { kind: 'value', type: 'AlsoAskedClient' };
  }
  const observation: Json = {
    kind: 'value',
    type: 'AlsoAskedClient',
    value: {
      environment: client.environment,
      baseUrl: resolved?.baseUrl,
      defaults: resolved === undefined ? null : defaultsDump(resolved, observing),
    },
  };
  if (expected.secretsAbsent === true) {
    observation.strings = secretForms(client);
  }
  if ('stringFormsOmit' in expected) {
    observation.displayStrings = displayForms(client);
  }
  return observation;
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
  readonly logger: { called: boolean };
  readonly baseUrl: string;
  readonly seams: Seams;
  /** The in-process fetch, once built; the attempt observer reads it to tell the server each attempt's timeout. */
  readonly attempt: { fake: InProcessFetch | undefined };
}

/** What the steps produced: each step's value or error, and the time they took. */
interface Played {
  readonly steps: Record<string, unknown>;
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
  const logger = { called: false };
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
    logger,
    baseUrl,
    seams,
    attempt,
  };
}

/** Runs the scenario's steps, one after the other, with the parallel calls of a step started together. */
async function playSteps(setup: Setup, client: AlsoAskedClient): Promise<Played> {
  const { scenario, clock } = setup;
  const steps: Record<string, unknown> = {};
  const cancels = (scenario.steps as Json[]).filter((step) => 'cancel' in step);
  const startMono = clock.mono;
  const realStart = performance.now();
  for (const step of scenario.steps as Json[]) {
    if ('cancel' in step) {
      continue;
    }
    if (step.at !== undefined) {
      const at = Number(step.at);
      const atMono = startMono + at * 1000;
      if (!Number.isFinite(at) || at < 0 || atMono < clock.mono - 1e-6) {
        throw new Error(`step ${String(step.id)} has an unusable at ${String(step.at)}`);
      }
      if (atMono > clock.mono) {
        clock.advance(atMono - clock.mono);
      }
    }
    const stepStart = clock.mono;
    const calls: Json[] = step.parallel ?? [step];
    clock.watchBounds(calls);
    const controllers = new Map<string, AbortController>();
    for (const cancel of cancels) {
      if (calls.some((call) => call.id === cancel.cancel)) {
        const cancelAt = Number(cancel.at);
        const cancelMono = startMono + cancelAt * 1000;
        if (!Number.isFinite(cancelAt) || cancelAt < 0 || cancelMono < stepStart - 1e-6) {
          throw new Error(
            `cancel ${String(cancel.id)} at ${String(cancel.at)} is before its target ${String(cancel.cancel)} started`,
          );
        }
        const controller = new AbortController();
        controllers.set(String(cancel.cancel), controller);
        clock.at(cancelMono, () => {
          controller.abort();
        });
      }
    }
    const settled = await Promise.all(
      calls.map(async (call) => {
        const controller = controllers.get(call.id as string);
        try {
          return [
            call.id as string,
            await callOne(
              call.call as string,
              call.args,
              client,
              steps as Record<string, Json>,
              controller?.signal,
            ),
          ] as const;
        } catch (error) {
          if (controller?.signal.aborted === true && error === controller.signal.reason) {
            return [call.id as string, new Cancelled()] as const;
          }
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
    elapsed: (clock.mono - startMono) / 1000,
    startMono,
    realSeconds: (performance.now() - realStart) / 1000,
  };
}

/** Drives one scenario (and case) and returns its raw observation for the central checker. */
export async function observeScenario(
  scenarioId: string,
  caseName: string | undefined,
  options: RunOptions,
): Promise<Json> {
  const setup = await openSetup(scenarioId, caseName, options);
  const { scenario, expected, placeholders, seams } = setup;
  const recordProxy =
    setup.socket && expected.proxySawConnect === 'record' && options.server !== undefined;
  if (recordProxy && options.server !== undefined) {
    await options.server.clearConnects();
  }
  const hasSteps = ((scenario.steps ?? []) as Json[]).length > 0;
  const constructExpected: Json | undefined = expected.construct;
  let construct: Json | undefined;
  if (constructExpected !== undefined) {
    construct = constructObservation(scenario, constructExpected, placeholders, seams);
    if (!hasSteps || 'error' in constructExpected) {
      return {
        kind: 'scenario',
        pass: hasSteps ? setup.passName : 'in-process',
        construct,
        requests: [],
      };
    }
  }
  if (!setup.socket) {
    setup.attempt.fake = new InProcessFetch(scenario, setup.clock, basePathOf(setup.baseUrl));
  }
  const { fake } = setup.attempt;
  const client = buildClient(scenario, placeholders, seams, fake?.fetch, setup.logger);
  const played = await withProcessEnv(otherEnvironment(scenario, placeholders), () =>
    playSteps(setup, client),
  );
  const observation: Json = {
    kind: 'scenario',
    pass: setup.passName,
    steps: Object.fromEntries(
      Object.entries(played.steps).map(([stepId, outcome]) => [
        stepId,
        observeOutcome(outcome, expected.steps?.[stepId]),
      ]),
    ),
    startedAt: played.startMono / 1000,
    elapsed: played.elapsed,
    realTime: played.realSeconds,
    keysAsked: setup.keySeam.asked,
  };
  if (expected.loggerCalled !== undefined) {
    observation.loggerCalled = setup.logger.called;
  }
  if (construct !== undefined) {
    observation.construct = construct;
  }
  if (fake !== undefined) {
    observation.requests = fake.requests;
  }
  if (setup.sessionId !== undefined && options.server !== undefined) {
    const verdict: Json = await options.server.verdict(setup.sessionId);
    observation.server = {
      failures: verdict.failures ?? [],
      unconsumed: verdict.unconsumed ?? [],
      unchecked: verdict.unchecked ?? [],
    };
  }
  if (recordProxy && options.server !== undefined) {
    observation.proxySawConnect = (await options.server.connects()).length > 0;
  }
  return observation;
}
