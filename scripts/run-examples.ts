/**
 * Runs every runnable example against its example session of the mock server and compares its standard output
 * with `examples/expected/<name>.txt` (plan section 2.17).
 *
 * Usage: node scripts/run-examples.ts [--write] [<name>...]
 *
 * It needs the packed SDK installed into `examples/node_modules` (`yarn examples` does that) and Python 3.11 or
 * later for the mock server. `--write` records the output as the expected files instead of comparing it.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { argv, env, execPath, exit, stderr, stdout } from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const examples = `${root}examples`;

/** Example name (the conformance example scenario) -> its file under examples/. `null` needs no session. */
const RUNNABLE: Readonly<Record<string, string>> = {
  quickstart: 'core/quickstart.ts',
  get_account: 'core/get-account.ts',
  perform_search: 'core/perform-search.ts',
  start_and_wait: 'core/start-and-wait.ts',
  get_search: 'core/get-search.ts',
  delete_search: 'core/delete-search.ts',
  list_searches: 'core/list-searches.ts',
  iterate_searches: 'core/iterate-searches.ts',
  idempotency_key: 'core/idempotency-key.ts',
  custom_http_client: 'core/custom-http-client.ts',
  handle_errors: 'core/handle-errors.ts',
  safe_resend: 'core/safe-resend.ts',
  retry_loop: 'core/retry-loop.ts',
  rate_limits: 'core/rate-limits.ts',
  timeouts_and_cancellation: 'core/timeouts-and-cancellation.ts',
  wait_timeout: 'core/wait-timeout.ts',
  bulk_search: 'core/bulk-search.ts',
  queue_job: 'jobs/bullmq/job.ts',
  serverless: 'serverless/run.ts',
  verify_webhook: 'core/verify-webhook.ts',
  testing: 'core/testing.ts',
};
const NO_SESSION: ReadonlySet<string> = new Set(['verify_webhook', 'testing']);

async function startServer(directory: string): Promise<{ stop(): void; base: string }> {
  const portFile = join(directory, 'port');
  const child = spawn(
    'python3',
    ['-I', '-S', `${root}conformance/mock/server.py`, '--port', '0', '--port-file', portFile],
    { stdio: 'ignore' },
  );
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (existsSync(portFile) && readFileSync(portFile, 'utf8').trim() !== '') {
      const port = readFileSync(portFile, 'utf8').trim();
      return {
        base: `http://127.0.0.1:${port}`,
        stop: () => {
          child.kill('SIGTERM');
        },
      };
    }
    await sleep(50);
  }
  child.kill('SIGKILL');
  throw new Error("the mock server didn't write its port");
}

async function openSession(base: string, name: string): Promise<string> {
  const response = await fetch(`${base}/_mock/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ example: name, timeScale: 0.01 }),
    signal: AbortSignal.timeout(10_000),
  });
  const body: unknown = await response.json();
  if (
    typeof body !== 'object' ||
    body === null ||
    !('baseUrl' in body) ||
    typeof body.baseUrl !== 'string'
  ) {
    throw new Error(`the mock server opened no session for ${name}`);
  }
  return body.baseUrl;
}

const write = argv.includes('--write');
// `--package` runs the plain-JavaScript quick start of the packaging test in tests/package instead.
const packageMode = argv.includes('--package');
const runnable: Readonly<Record<string, string>> = packageMode
  ? { quickstart: 'quickstart.mjs' }
  : RUNNABLE;
const workingDirectory = packageMode ? `${root}tests/package` : examples;
const wanted = argv.slice(2).filter((arg) => !arg.startsWith('--'));
const directory = mkdtempSync(join(tmpdir(), 'alsoasked-examples-'));
const server = await startServer(directory);
let failures = 0;
let ran = 0;
try {
  for (const [name, file] of Object.entries(runnable)) {
    if (wanted.length > 0 && !wanted.includes(name)) {
      continue;
    }
    const baseUrl = NO_SESSION.has(name) ? undefined : await openSession(server.base, name);
    const completed = spawnSync(execPath, [file], {
      cwd: workingDirectory,
      encoding: 'utf8',
      timeout: 120_000,
      env: {
        ...env,
        ...(baseUrl === undefined ? {} : { ALSOASKED_BASE_URL: baseUrl }),
        ALSOASKED_API_KEY: `aa-sandbox-conformance${'0'.repeat(32)}`,
        ALSOASKED_WEBHOOK_SIGNING_KEY: '0'.repeat(96),
      },
    });
    const expectedPath = `${examples}/expected/${name}.txt`;
    ran += 1;
    if (completed.status !== 0) {
      failures += 1;
      stderr.write(
        `FAIL ${file}: exit ${String(completed.status)}\n${completed.stdout}${completed.stderr}\n`,
      );
    } else if (write) {
      mkdirSync(`${examples}/expected`, { recursive: true });
      writeFileSync(expectedPath, completed.stdout);
      stdout.write(`wrote ${expectedPath}\n`);
    } else if (
      !existsSync(expectedPath) ||
      readFileSync(expectedPath, 'utf8') !== completed.stdout
    ) {
      failures += 1;
      stderr.write(`FAIL ${file}: output differs from ${expectedPath}\n${completed.stdout}\n`);
    } else {
      stdout.write(`ok ${file}\n`);
    }
  }
} finally {
  server.stop();
  rmSync(directory, { recursive: true, force: true });
}
stdout.write(`${String(ran - failures)}/${String(ran)} examples passed\n`);
exit(failures === 0 ? 0 : 1);
