/**
 * Starts each webhook handler of `examples/` on a loopback port and has the conformance mock server deliver
 * signed webhooks to it, as production does (plan section 2.17): a valid body, a tampered body, a stale body, an
 * empty body, a valid body from the other environment, and a body above the frameworks' default limits.
 *
 * Usage: node scripts/run-handlers.ts [express|fastify|hono|nextjs|workers ...]
 *
 * It needs the packed SDK installed into the example packages (`yarn examples` does that) and Python 3.11 or later
 * for the mock server. Express, Fastify and Hono run as their own processes. The Next.js route and the Worker are
 * plain functions of a web `Request`, so a small `node:http` adapter hosts them.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { argv, env, execPath, exit, stderr, stdout } from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startMockServer } from './mock-server.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const examples = `${root}examples`;
const SIGNING_KEY = '0'.repeat(96);
const SANDBOX_KEY = `aa-sandbox-handlers${'0'.repeat(32)}`;
const QUEUED = /^Queued search (\S+)$/u;
/** The deliveries a sandbox handler queues: the valid event and the large one; every other kind is refused or ignored. */
const QUEUED_DELIVERIES = 2;

/** The answer each kind of delivery needs: the status class every handler gives. */
const EXPECTED: readonly (readonly [string, (status: number) => boolean])[] = [
  ['valid', (status) => status >= 200 && status < 300],
  ['tampered', (status) => status === 401],
  ['stale', (status) => status === 401],
  ['empty', (status) => status >= 200 && status < 300],
  ['other-environment', (status) => status >= 200 && status < 300],
  ['large', (status) => status >= 200 && status < 300],
];

interface RunningHandler {
  readonly url: string;
  /** The search IDs the handler has queued so far. */
  readonly queued: readonly string[];
  stop(): Promise<void> | void;
}

type WebHandler = (request: Request) => Promise<Response>;

function handlerEnvironment(): Record<string, string> {
  return {
    ALSOASKED_API_KEY: SANDBOX_KEY,
    ALSOASKED_WEBHOOK_SIGNING_KEY: SIGNING_KEY,
    ALSOASKED_ENVIRONMENT: 'sandbox',
  };
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('the server has no port');
  }
  return address.port;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
}

async function freePort(): Promise<number> {
  const probe = createServer();
  const port = await listen(probe);
  await close(probe);
  return port;
}

async function waitForPort(port: number, child: ChildProcess): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`the handler exited with ${String(child.exitCode)}`);
    }
    try {
      await fetch(`http://127.0.0.1:${String(port)}/`, { signal: AbortSignal.timeout(1000) });
      return;
    } catch {
      await sleep(50);
    }
  }
  throw new Error(`nothing listened on port ${String(port)}`);
}

/** Runs a Node server example as its own process. */
async function startProcess(file: string, path: string): Promise<RunningHandler> {
  const port = await freePort();
  const child = spawn(execPath, [file], {
    cwd: examples,
    env: { ...env, ...handlerEnvironment(), PORT: String(port) },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const queued: string[] = [];
  let pending = '';
  child.stdout.on('data', (chunk: Buffer) => {
    pending += chunk.toString('utf8');
    const lines = pending.split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines) {
      const id = QUEUED.exec(line)?.[1];
      if (id !== undefined) {
        queued.push(id);
      }
    }
  });
  try {
    await waitForPort(port, child);
  } catch (error) {
    child.kill('SIGKILL');
    throw error;
  }
  return {
    url: `http://127.0.0.1:${String(port)}${path}`,
    queued,
    stop: () => {
      child.kill('SIGTERM');
    },
  };
}

function webRequest(incoming: IncomingMessage): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== undefined) {
        headers.append(name, item);
      }
    }
  }
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      incoming.on('data', (chunk: Buffer) => {
        controller.enqueue(new Uint8Array(chunk));
      });
      incoming.on('end', () => {
        controller.close();
      });
      incoming.on('error', (error) => {
        controller.error(error);
      });
    },
  });
  return new Request(`http://127.0.0.1${incoming.url ?? '/'}`, {
    method: incoming.method ?? 'POST',
    headers,
    body,
    duplex: 'half',
  });
}

/** Hosts a function of a web `Request` on a loopback port. */
async function startFunction(
  handle: WebHandler,
  path: string,
  queued: readonly string[],
): Promise<RunningHandler> {
  const server = createServer((incoming, outgoing) => {
    handle(webRequest(incoming)).then(
      (response) => {
        outgoing.writeHead(response.status).end();
      },
      (error: unknown) => {
        stderr.write(`handler threw: ${String(error)}\n`);
        outgoing.writeHead(500).end();
      },
    );
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${String(port)}${path}`,
    queued,
    stop: async () => {
      await close(server);
    },
  };
}

function isNextRoute(value: unknown): value is { readonly POST: WebHandler } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'POST' in value &&
    typeof value.POST === 'function'
  );
}

interface Worker {
  readonly fetch: (request: Request, bindings: unknown) => Promise<Response>;
}

function isWorkerModule(value: unknown): value is { readonly default: Worker } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'default' in value &&
    typeof value.default === 'object' &&
    value.default !== null &&
    'fetch' in value.default &&
    typeof value.default.fetch === 'function'
  );
}

async function startNextRoute(): Promise<RunningHandler> {
  Object.assign(env, handlerEnvironment());
  const route: unknown = await import(
    pathToFileURL(`${examples}/nextjs/app/api/webhooks/alsoasked/route.ts`).href
  );
  if (!isNextRoute(route)) {
    throw new Error('the Next.js route exports no POST');
  }
  const queued: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]): void => {
    const id = QUEUED.exec(String(args[0]))?.[1];
    if (id === undefined) {
      log(...args);
    } else {
      queued.push(id);
    }
  };
  const handler = await startFunction(
    async (request) => await route.POST(request),
    '/api/webhooks/alsoasked',
    queued,
  );
  return {
    ...handler,
    stop: async () => {
      console.log = log;
      await handler.stop();
    },
  };
}

async function startWorker(): Promise<RunningHandler> {
  const module: unknown = await import(pathToFileURL(`${examples}/workers/src/webhook.ts`).href);
  if (!isWorkerModule(module)) {
    throw new Error('the Worker exports no fetch handler');
  }
  const { default: worker } = module;
  const queue: string[] = [];
  const bindings = {
    ALSOASKED_WEBHOOK_SIGNING_KEY: SIGNING_KEY,
    ALSOASKED_ENVIRONMENT: 'sandbox',
    SEARCHES: {
      send: (id: string): void => {
        queue.push(id);
      },
    },
  };
  return await startFunction(async (request) => await worker.fetch(request, bindings), '/', queue);
}

const HANDLERS: Readonly<Record<string, () => Promise<RunningHandler>>> = {
  express: async () => await startProcess('webhooks/express/server.ts', '/webhooks/alsoasked'),
  fastify: async () => await startProcess('webhooks/fastify/server.ts', '/webhooks/alsoasked'),
  hono: async () => await startProcess('webhooks/hono/server.ts', '/webhooks/alsoasked'),
  nextjs: startNextRoute,
  workers: startWorker,
};

async function deliver(mock: string, url: string, kind: string): Promise<number> {
  const response = await fetch(`${mock}/_mock/deliver`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, signingKey: SIGNING_KEY, kind, environment: 'sandbox' }),
    signal: AbortSignal.timeout(60_000),
  });
  const result: unknown = await response.json();
  if (typeof result !== 'object' || result === null || !('status' in result)) {
    throw new Error(`the mock server's delivery record has no status: ${JSON.stringify(result)}`);
  }
  return Number(result.status);
}

const wanted = argv.slice(2);
const names = wanted.length > 0 ? wanted : Object.keys(HANDLERS);
const directory = mkdtempSync(join(tmpdir(), 'alsoasked-handlers-'));
const mock = await startMockServer(directory);
let failures = 0;
try {
  for (const name of names) {
    const start = HANDLERS[name];
    if (start === undefined) {
      throw new Error(`no handler called ${name}`);
    }
    const handler = await start();
    try {
      for (const [kind, accepts] of EXPECTED) {
        const status = await deliver(mock.base, handler.url, kind);
        if (accepts(status)) {
          stdout.write(`ok ${name} ${kind}: ${String(status)}\n`);
        } else {
          failures += 1;
          stderr.write(`FAIL ${name} ${kind}: answered ${String(status)}\n`);
        }
      }
      // A queued search is logged after the answer is sent, so give the last one time to arrive, and any extra one
      // (an event from the other environment that the handler should have ignored) time to show.
      for (let waited = 0; waited < 40 && handler.queued.length < QUEUED_DELIVERIES; waited += 1) {
        await sleep(50);
      }
      await sleep(250);
      if (handler.queued.length === QUEUED_DELIVERIES) {
        stdout.write(`ok ${name} queued ${String(handler.queued.length)} searches\n`);
      } else {
        failures += 1;
        stderr.write(
          `FAIL ${name}: queued ${String(handler.queued.length)} searches, expected ${String(QUEUED_DELIVERIES)} (the valid and the large event)\n`,
        );
      }
    } finally {
      await handler.stop();
    }
  }
} finally {
  mock.stop();
  rmSync(directory, { recursive: true, force: true });
}
exit(failures === 0 ? 0 : 1);
