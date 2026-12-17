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
  readonly boundEnds: number[] = [];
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

  /** Notes where the wait and deadline bounds of the calls about to start end, in milliseconds. */
  watchBounds(calls: readonly Json[]): void {
    for (const call of calls) {
      const args: unknown = call?.args;
      if (args === null || typeof args !== 'object') {
        continue;
      }
      for (const name of ['waitTimeout', 'deadline']) {
        const bound: unknown = (args as Record<string, unknown>)[name];
        if (bound === null || typeof bound !== 'object') {
          continue;
        }
        const seconds: unknown = (bound as Record<string, unknown>)['seconds'];
        if (typeof seconds === 'number') {
          this.boundEnds.push(this.mono + seconds * 1000);
        }
      }
    }
  }

  async sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
    const wait = Math.max(0, ms);
    const endsAtBound = this.boundEnds.some((end) => Math.abs(this.mono + wait - end) < 1e-6);
    this.sleeps.push(wait);
    this.advance(wait > 0 && !endsAtBound ? wait + this.sleepOverrun : wait, signal);
    await Promise.resolve();
    if (signal?.aborted === true) {
      throw signal.reason as Error;
    }
  }
}

/** The key seam: the scenario's `keys` in order, or real UUIDs when it has none. */
export class KeySeam {
  readonly #values: readonly string[] | undefined;
  asked = 0;

  constructor(values: readonly string[] | undefined) {
    this.#values = values;
  }

  next(): string {
    this.asked += 1;
    if (this.#values === undefined) {
      return randomUUID();
    }
    return this.#values[this.asked - 1] ?? `overflow-key-${String(this.asked).padStart(4, '0')}`;
  }
}

function headerPairs(raw: RequestInit['headers']): [string, string][] {
  if (raw === undefined) {
    return [];
  }
  if (raw instanceof Headers) {
    const pairs: [string, string][] = [];
    raw.forEach((value, name) => {
      pairs.push([name, value]);
    });
    return pairs;
  }
  if (Array.isArray(raw)) {
    return (raw as [string, string][]).map(([name, value]) => [String(name), String(value)]);
  }
  return Object.entries(raw as Record<string, unknown>).map(([name, value]) => [
    name,
    Array.isArray(value) ? value.join(', ') : String(value),
  ]);
}

function httpDate(epochMs: number): string {
  return new Date(epochMs).toUTCString();
}

/** The in-process `fetch`: consumes scripted exchanges in order, on virtual time, and records every request. */
export class InProcessFetch {
  readonly requests: Json[] = [];
  readonly #scenario: Json;
  readonly #exchanges: Json[];
  readonly #clock: VirtualClock;
  readonly #basePath: string;
  #index = 0;
  readonly #laneExchanges = new Map<number, Json[]>();
  readonly #lanePositions = new Map<number, number>();
  readonly #laneByKey = new Map<string, number>();
  readonly #laneStarted = new Map<number, number>();
  readonly #windowStarts = new Map<Json, number>();
  timeToHeaders: number | null = null;

  constructor(scenario: Json, clock: VirtualClock, basePath: string) {
    this.#scenario = scenario;
    this.#clock = clock;
    this.#basePath = basePath;
    this.#exchanges = structuredClone(scenario.exchanges ?? []) as Json[];
    let windowStart = 0;
    for (const exchange of this.#exchanges) {
      const window = exchange.request?.window;
      if (window !== undefined && window !== null) {
        windowStart = Number(window[0]);
      }
      this.#windowStarts.set(exchange, windowStart);
      if (exchange.lane !== undefined) {
        const lane = Number(exchange.lane);
        this.#laneExchanges.set(lane, [...(this.#laneExchanges.get(lane) ?? []), exchange]);
        this.#lanePositions.set(lane, 0);
      }
    }
  }

  #next(method: string, path: string, key: string | undefined): Json | null {
    if (this.#laneExchanges.size === 0) {
      const exchange = this.#exchanges[this.#index++] ?? null;
      return exchange;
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
    const timeToHeaders = this.timeToHeaders === null ? null : this.timeToHeaders / 1000;
    await Promise.resolve();
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    const path = url.pathname.slice(this.#basePath.length) || '/';
    const method = init?.method ?? 'GET';
    const pairs = headerPairs(init?.headers);
    const header = (name: string): string | undefined =>
      pairs.find(([key]) => key.toLowerCase() === name)?.[1];
    const bodyText = typeof init?.body === 'string' ? init.body : '';
    let body: unknown = null;
    if (bodyText !== '') {
      try {
        body = JSON.parse(bodyText);
      } catch {
        body = null;
      }
    }
    const exchange = this.#next(method, path, header('idempotency-key'));
    const lane =
      exchange === null || exchange.lane === undefined ? undefined : Number(exchange.lane);
    this.requests.push({
      exchange: exchange === null ? null : exchange.id,
      method,
      path,
      urlPath: url.pathname,
      query: [...url.searchParams.entries()],
      headers: pairs,
      body,
      bodyPresent: bodyText !== '',
      timeToHeaders,
      at: this.#clock.mono / 1000,
      laneStartedAt: lane === undefined ? null : (this.#laneStarted.get(lane) ?? 0) / 1000,
    });
    if (exchange === null) {
      return new Response('{"message":"unexpected"}', { status: 418 });
    }
    return await this.#reply(exchange, init?.signal ?? undefined);
  };

  async #reply(exchange: Json, signal: AbortSignal | undefined): Promise<Response> {
    const reply: Json = exchange.reply;
    const expected: Json = exchange.request;
    const fault: string | undefined = reply.fault;
    if (fault === 'timeout') {
      const limit =
        this.timeToHeaders === null
          ? expected.timeToHeaders === undefined
            ? 60_000
            : Number(expected.timeToHeaders) * 1000
          : this.timeToHeaders;
      this.#clock.advance(limit, signal);
      if (signal?.aborted === true) {
        throw signal.reason as Error;
      }
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    }
    if (fault === 'reset-before-write' || fault === 'reset-after-write') {
      throw new TypeError('fetch failed', { cause: new Error('scripted reset') });
    }
    const delay = Number(reply.delayHeaders ?? 0);
    if (delay > 0) {
      const delayMs = delay * 1000;
      if (this.timeToHeaders !== null && delayMs >= this.timeToHeaders) {
        this.#clock.advance(this.timeToHeaders, signal);
        if (signal?.aborted === true) {
          throw signal.reason as Error;
        }
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      }
      this.#clock.advance(delayMs, signal);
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
      const start =
        parseTime((this.#scenario.clock?.start as string | undefined) ?? '2026-12-01T12:00:00Z') *
        1000;
      const at = start + this.#clock.serverOffset + (this.#windowStarts.get(exchange) ?? 0) * 1000;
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
