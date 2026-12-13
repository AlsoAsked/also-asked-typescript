/** The virtual clock, the key seam and the in-process `fetch` that answers from a scenario's exchanges. */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CONFORMANCE, type Json, parseTime, replyBody } from './corpus.ts';

interface Timer {
  readonly id: number;
  readonly due: number;
  readonly callback: () => void;
}

/** A virtual wall clock, monotonic clock, sleep and timers for one scenario, in milliseconds. */
export class VirtualClock {
  wall: number;
  mono = 0;
  readonly sleeps: number[] = [];
  readonly serverOffset: number;
  #timers: Timer[] = [];
  #nextId = 1;

  readonly sleepOverrun: number;

  constructor(startSeconds: number, serverOffsetSeconds: number, sleepOverrunSeconds = 0) {
    this.sleepOverrun = sleepOverrunSeconds * 1000;
    this.wall = startSeconds * 1000;
    this.serverOffset = serverOffsetSeconds * 1000;
  }

  /** Runs the timers due within `ms`, in order, and stops early when `signal` aborts. */
  advance(ms: number, signal?: AbortSignal): void {
    const target = this.mono + Math.max(0, ms);
    while (true) {
      const next = [...this.#timers]
        .filter((timer) => timer.due <= target)
        .sort((a, b) => a.due - b.due || a.id - b.id)[0];
      if (next === undefined) {
        break;
      }
      this.#timers = this.#timers.filter((timer) => timer.id !== next.id);
      this.#moveTo(Math.max(this.mono, next.due));
      next.callback();
      if (signal?.aborted === true) {
        return;
      }
    }
    this.#moveTo(target);
  }

  #moveTo(mono: number): void {
    this.wall += mono - this.mono;
    this.mono = mono;
  }

  setTimer(ms: number, callback: () => void): () => void {
    const id = this.#nextId;
    this.#nextId += 1;
    this.#timers.push({ id, due: this.mono + Math.max(0, ms), callback });
    return () => {
      this.#timers = this.#timers.filter((timer) => timer.id !== id);
    };
  }

  /** Schedules a callback at an absolute virtual time, in milliseconds since the scenario started. */
  at(ms: number, callback: () => void): void {
    this.setTimer(ms - this.mono, callback);
  }

  async sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
    const wait = Math.max(0, ms);
    this.sleeps.push(wait);
    this.advance(wait > 0 ? wait + this.sleepOverrun : wait, signal);
    await Promise.resolve();
    if (signal?.aborted === true) {
      throw signal.reason as Error;
    }
  }
}

/** The key seam: the scenario's `keys` in order, or real UUIDs when it has none. */
export class KeySeam {
  readonly #values: readonly string[] | undefined;
  #asked = 0;

  constructor(values: readonly string[] | undefined) {
    this.#values = values;
  }

  next(): string {
    this.#asked += 1;
    if (this.#values === undefined) {
      return randomUUID();
    }
    return this.#values[this.#asked - 1] ?? `overflow-key-${String(this.#asked).padStart(4, '0')}`;
  }

  failures(): string[] {
    if (this.#values !== undefined && this.#asked > this.#values.length) {
      return [
        `the SDK asked for ${this.#asked} keys, but the scenario lists ${this.#values.length}`,
      ];
    }
    return [];
  }
}

function httpDate(epochMs: number): string {
  return new Date(epochMs).toUTCString();
}

/** How many times each header name occurs in the request as the SDK built it, case-insensitively. */
function headerCounts(init: RequestInit | undefined): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (name: string): void => {
    counts.set(name.toLowerCase(), (counts.get(name.toLowerCase()) ?? 0) + 1);
  };
  const raw = init?.headers;
  if (raw instanceof Headers) {
    raw.forEach((_value, name) => {
      add(name);
    });
  } else if (Array.isArray(raw)) {
    for (const [name] of raw as [string, string][]) {
      add(name);
    }
  } else if (raw !== undefined) {
    for (const name of Object.keys(raw)) {
      add(name);
    }
  }
  return counts;
}

function lowerHeaders(init: RequestInit | undefined): Map<string, string> {
  const out = new Map<string, string>();
  new Headers(init?.headers).forEach((value, name) => {
    out.set(name.toLowerCase(), value);
  });
  return out;
}

const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** The in-process `fetch`: consumes scripted exchanges in order, on virtual time. */
export class InProcessFetch {
  readonly exchanges: Json[];
  readonly unexpected: string[] = [];
  /** Each request as it arrived, with the virtual monotonic time (ms): the in-process trace's requests. */
  readonly log: { request: string; mono: number; origin: number | null }[] = [];
  readonly #scenario: Json;
  readonly #clock: VirtualClock;
  readonly #basePath: string;
  readonly #apiKey: string;
  #index = 0;
  readonly #laneExchanges = new Map<number, Json[]>();
  readonly #lanePositions = new Map<number, number>();
  readonly #laneByKey = new Map<string, number>();
  readonly #laneStarted = new Map<number, number>();
  timeToHeaders: number | null = null;

  constructor(scenario: Json, clock: VirtualClock, basePath: string, apiKey: string) {
    this.#scenario = scenario;
    this.#clock = clock;
    this.#basePath = basePath;
    this.#apiKey = apiKey;
    this.exchanges = structuredClone(scenario.exchanges ?? []) as Json[];
    for (const exchange of this.exchanges) {
      if (exchange.lane !== undefined) {
        const lane = Number(exchange.lane);
        this.#laneExchanges.set(lane, [...(this.#laneExchanges.get(lane) ?? []), exchange]);
        this.#lanePositions.set(lane, 0);
      }
    }
  }

  get consumed(): number {
    let lanes = 0;
    for (const position of this.#lanePositions.values()) {
      lanes += position;
    }
    return this.#index + lanes;
  }

  get remaining(): number {
    return this.exchanges.length - this.consumed;
  }

  #next(method: string, path: string, key: string | undefined): Json | null {
    if (this.#laneExchanges.size === 0) {
      return this.exchanges[this.#index++] ?? null;
    }
    const lanes = [...this.#laneExchanges.keys()].sort((a, b) => a - b);
    let lane: number | null = null;
    if (key === undefined) {
      for (const candidate of lanes) {
        const position = this.#lanePositions.get(candidate) ?? 0;
        const expected = this.#laneExchanges.get(candidate)?.[position]?.request;
        if (expected !== undefined && expected.method === method && expected.path === path) {
          lane = candidate;
          break;
        }
      }
    } else {
      lane = this.#laneByKey.get(key) ?? null;
      if (lane === null) {
        const taken = new Set(this.#laneByKey.values());
        for (const candidate of lanes) {
          if (
            (this.#lanePositions.get(candidate) ?? 0) <
              (this.#laneExchanges.get(candidate)?.length ?? 0) &&
            !taken.has(candidate)
          ) {
            lane = candidate;
            this.#laneByKey.set(key, candidate);
            break;
          }
        }
      }
    }
    if (lane === null) {
      return null;
    }
    const position = this.#lanePositions.get(lane) ?? 0;
    const exchange = this.#laneExchanges.get(lane)?.[position];
    if (exchange === undefined) {
      return null;
    }
    this.#lanePositions.set(lane, position + 1);
    if (!this.#laneStarted.has(lane)) {
      this.#laneStarted.set(lane, this.#clock.mono);
    }
    return exchange;
  }

  readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    await Promise.resolve();
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    const path = url.pathname.slice(this.#basePath.length) || '/';
    const method = init?.method ?? 'GET';
    const query = new URLSearchParams(
      [...url.searchParams.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ).toString();
    const headers = lowerHeaders(init);
    const exchange = this.#next(method, path, headers.get('idempotency-key'));
    if (exchange === null) {
      this.unexpected.push(`${method} ${url.pathname}`);
      return new Response('{"message":"unexpected"}', { status: 418 });
    }
    const lane = exchange.lane === undefined ? undefined : Number(exchange.lane);
    this.log.push({
      request: `${method} ${path}${query === '' ? '' : `?${query}`}`,
      mono: this.#clock.mono,
      origin: lane === undefined ? null : (this.#laneStarted.get(lane) ?? 0),
    });
    const problems = this.#check(exchange, method, path, url, headers, init);
    exchange.failures = [...(exchange.failures ?? []), ...problems];
    return await this.#reply(exchange, init?.signal ?? undefined);
  };

  #check(
    exchange: Json,
    method: string,
    path: string,
    url: URL,
    headers: Map<string, string>,
    init: RequestInit | undefined,
  ): string[] {
    const problems: string[] = [];
    const expected: Json = exchange.request;
    const lane: number | undefined = exchange.lane;
    if (expected.window !== undefined) {
      const started = lane === undefined ? 0 : (this.#laneStarted.get(lane) ?? 0);
      const elapsed = (this.#clock.mono - started) / 1000;
      if (!(Number(expected.window[0]) <= elapsed && elapsed <= Number(expected.window[1]))) {
        problems.push(
          `request at ${elapsed} outside window ${expected.window[0]}..${expected.window[1]}`,
        );
      }
    }
    if (expected.timeToHeaders !== undefined) {
      const actual = this.timeToHeaders === null ? null : this.timeToHeaders / 1000;
      if (actual === null || Math.abs(actual - Number(expected.timeToHeaders)) > 0.05) {
        problems.push(`timeToHeaders ${actual} != ${expected.timeToHeaders}`);
      }
    }
    if (method !== expected.method) {
      problems.push(`method ${method} != ${expected.method}`);
    }
    if (path !== expected.path) {
      problems.push(`path ${path} != ${expected.path}`);
    }
    // The exact query on every method: an absent expectation is an empty one, and a repeated name never matches.
    const entries = [...url.searchParams.entries()];
    const query = Object.fromEntries(entries);
    if (
      entries.length !== Object.keys(query).length ||
      JSON.stringify(sortKeys(query)) !== JSON.stringify(sortKeys(expected.query ?? {}))
    ) {
      problems.push(`query ${url.search} != ${JSON.stringify(expected.query ?? {})}`);
    }
    const body = typeof init?.body === 'string' ? init.body : '';
    if (expected.body !== undefined && expected.body !== null) {
      let actual: unknown = null;
      try {
        actual = JSON.parse(body);
      } catch {
        actual = null;
      }
      if (
        JSON.stringify(canonicalJson(actual)) !== JSON.stringify(canonicalJson(expected.body.json))
      ) {
        problems.push(`body ${body} != ${JSON.stringify(expected.body.json)}`);
      }
    } else if (body !== '') {
      problems.push('unexpected body');
    }
    const required: Record<string, Json> = expected.headers?.required ?? {};
    const counts = headerCounts(init);
    for (const [name, wanted] of Object.entries(required)) {
      const actual = headers.get(name.toLowerCase());
      const sent = counts.get(name.toLowerCase()) ?? 0;
      if (sent > 1) {
        // A repeated required header fails whatever its first value is.
        problems.push(`header ${name} was sent ${sent} times, expected exactly once`);
      }
      problems.push(...this.#headerProblems(name, actual, wanted));
    }
    for (const name of (expected.headers?.forbidden ?? []) as string[]) {
      if (headers.has(name.toLowerCase())) {
        problems.push(`forbidden header ${name}`);
      }
    }
    for (const name of (expected.headers?.exactlyOnce ?? []) as string[]) {
      const sent = counts.get(name.toLowerCase()) ?? 0;
      if (sent !== 1) {
        problems.push(`header ${name} was sent ${sent} times, expected exactly once`);
      }
    }
    const key = headers.get('idempotency-key');
    exchange.key = key;
    if (expected.sameIdempotencyKeyAs !== undefined) {
      const earlier = this.exchanges.find((item) => item.id === expected.sameIdempotencyKeyAs);
      if (earlier === undefined || earlier.key !== key) {
        problems.push(`Idempotency-Key differs from exchange ${expected.sameIdempotencyKeyAs}'s`);
      }
    }
    return problems;
  }

  #headerProblems(name: string, actual: string | undefined, wanted: Json): string[] {
    if (name === 'X-Api-Key' && wanted === '$apiKey') {
      return actual === this.#apiKey ? [] : [`header ${name} is not the API key`];
    }
    if (typeof wanted === 'string' && wanted.startsWith('$')) {
      if (wanted === '$uuid4') {
        return actual !== undefined && UUID4.test(actual)
          ? []
          : [`header ${name} ${actual} is no UUID`];
      }
      return [];
    }
    if (typeof wanted === 'object' && wanted !== null) {
      if ('$ref' in wanted) {
        return [];
      }
      if ('mediaType' in wanted) {
        return actual?.split(';')[0]?.trim() === wanted.mediaType
          ? []
          : [`header ${name} ${actual} mediaType ${wanted.mediaType}`];
      }
      if ('pattern' in wanted) {
        return actual !== undefined && new RegExp(wanted.pattern as string, 'u').test(actual)
          ? []
          : [`header ${name} ${actual} !~ ${wanted.pattern}`];
      }
      if ('$uuid4' in wanted) {
        return actual !== undefined && UUID4.test(actual)
          ? []
          : [`header ${name} ${actual} !~ uuid4`];
      }
    }
    return actual === wanted ? [] : [`header ${name} ${actual} != ${JSON.stringify(wanted)}`];
  }

  async #reply(exchange: Json, signal: AbortSignal | undefined): Promise<Response> {
    const reply: Json = exchange.reply;
    const expected: Json = exchange.request;
    const fault: string | undefined = reply.fault;
    if (fault === 'timeout') {
      const limit = expected.timeToHeaders === undefined ? 60 : Number(expected.timeToHeaders);
      this.#clock.advance(limit * 1000, signal);
      if (signal?.aborted === true) {
        throw signal.reason as Error;
      }
      throw new TypeError('fetch failed', { cause: new Error('scripted timeout') });
    }
    if (fault === 'reset-before-write' || fault === 'reset-after-write') {
      throw new TypeError('fetch failed', { cause: new Error('scripted reset') });
    }
    const delay = Number(reply.delayHeaders ?? 0);
    if (delay > 0) {
      this.#clock.advance(delay * 1000, signal);
      if (signal?.aborted === true) {
        throw signal.reason as Error;
      }
    }
    const pairs: [string, string][] = ((reply.headers ?? []) as [string, string][]).map(
      ([name, value]) => [name, value],
    );
    const omitted = new Set(
      ((reply.omitHeaders ?? []) as string[]).map((name) => name.toLowerCase()),
    );
    if (!(omitted.has('date') || pairs.some(([name]) => name.toLowerCase() === 'date'))) {
      let at = this.#clock.wall + this.#clock.serverOffset;
      if (expected.window !== undefined) {
        const start =
          parseTime((this.#scenario.clock?.start as string | undefined) ?? '2026-12-01T12:00:00Z') *
          1000;
        at = start + this.#clock.serverOffset + Number(expected.window[0]) * 1000;
      }
      pairs.push(['Date', httpDate(at)]);
    }
    let body = replyBody(reply);
    const status = Number(reply.status ?? 200);
    if (reply.encoding !== undefined) {
      body = new Uint8Array(
        readFileSync(`${CONFORMANCE}/scenarios/${reply.encoding.file as string}`),
      );
      pairs.push(['Content-Encoding', reply.encoding.contentEncoding as string]);
    }
    const responseHeaders = new Headers();
    for (const [name, value] of pairs) {
      responseHeaders.append(name, value);
    }
    if (fault === 'truncated-body') {
      const half = body.slice(0, Math.floor(body.length / 2));
      const stream = new ReadableStream<Uint8Array>({
        start(controller): void {
          controller.enqueue(half);
        },
        pull(controller): void {
          controller.error(
            new TypeError('terminated', { cause: new Error('scripted truncated body') }),
          );
        },
      });
      return new Response(stream, { status, headers: responseHeaders });
    }
    const gap = Number(reply.bodyGap ?? 0) * 1000;
    if (gap > 0 && body.length > 0) {
      return new Response(this.#pausedBody(body, gap, signal), {
        status,
        headers: responseHeaders,
      });
    }
    const nullBody = status === 204 || status === 304 || body.length === 0;
    return new Response(nullBody ? null : body, { status, headers: responseHeaders });
  }

  /**
   * A body that sends its first half, then pauses `gap` milliseconds on the virtual clock before the rest, as the
   * mock server's `bodyGap` does; a cancel during the pause errors the stream with the signal's reason.
   */
  #pausedBody(body: Uint8Array, gap: number, signal: AbortSignal | undefined): ReadableStream {
    const half = Math.floor(body.length / 2);
    let sentFirst = false;
    const clock = this.#clock;
    return new ReadableStream<Uint8Array>(
      {
        pull(controller): void {
          if (!sentFirst) {
            sentFirst = true;
            controller.enqueue(body.slice(0, half));
            return;
          }
          clock.advance(gap, signal);
          if (signal?.aborted === true) {
            controller.error(signal.reason);
            return;
          }
          controller.enqueue(body.slice(half));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
  }
}

function sortKeys(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
}

function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalJson);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonicalJson(item)]),
    );
  }
  return value;
}
