/** Calls the conformance repository's central observation checker for raw observations. */
import {
  type ChildProcessWithoutNullStreams,
  execFileSync,
  spawn,
  spawnSync,
} from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { version as nodeVersion, release } from 'node:process';
import { VERSION } from '../../src/version.ts';
import { CONFORMANCE, type Json, LANGUAGE, ROOT } from './corpus.ts';

const FORMAT = 'also-asked-observations/1';

function git(...args: string[]): string {
  return execFileSync('git', ['-C', CONFORMANCE, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/** The tag at the submodule's commit; a shallow CI checkout may not have it, so the remote is asked. */
function contractTag(): string {
  try {
    return git('describe', '--tags', '--exact-match');
  } catch {
    const head = git('rev-parse', 'HEAD');
    try {
      const tags = git('ls-remote', '--tags', 'origin').split('\n');
      const peeled = tags.find((line) => line.startsWith(head) && line.endsWith('^{}'));
      const plain = tags.find((line) => line.startsWith(head));
      const line = peeled ?? plain;
      if (line !== undefined) {
        return (line.split('\t')[1] ?? '').replace('refs/tags/', '').replace('^{}', '');
      }
    } catch {
      // No network or no origin: record the commit below instead of losing the results file.
    }
    return head;
  }
}

let metadata: { contract: string; commit: string; runtime: string } | undefined;

function contractMetadata(): { contract: string; commit: string; runtime: string } {
  if (metadata === undefined) {
    metadata = {
      contract: contractTag(),
      commit: git('rev-parse', 'HEAD'),
      runtime: `${release.name} ${nodeVersion.slice(1)}`,
    };
  }
  return metadata;
}

/** The top-level fields of an observations document, keyed by the pass and client lane. */
export function observationDocument(
  observations: Readonly<Record<string, Json>>,
  mode: 'in-process' | 'socket',
): Json {
  return {
    format: FORMAT,
    sdk: LANGUAGE,
    sdkVersion: VERSION,
    contract: contractMetadata().contract,
    contractCommit: contractMetadata().commit,
    runtime: contractMetadata().runtime,
    mode,
    client: 'sync',
    observations,
  };
}

interface Pending {
  resolve: (value: Json) => void;
  reject: (error: Error) => void;
}

let child: ChildProcessWithoutNullStreams | undefined;
let buffer = '';
let stderr = '';
const pending: Pending[] = [];

function failPending(error: Error): void {
  for (const item of pending.splice(0)) {
    item.reject(error);
  }
}

function ensureWorker(): ChildProcessWithoutNullStreams {
  if (child !== undefined && child.exitCode === null) {
    return child;
  }
  stderr = '';
  const started = spawn(
    'python3',
    ['-u', `${CONFORMANCE}/tools/check_observations.py`, '--serve', '--language', LANGUAGE],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );
  started.stdout.setEncoding('utf8');
  started.stderr.setEncoding('utf8');
  started.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });
  started.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    let newline = buffer.indexOf('\n');
    while (newline !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      const item = pending.shift();
      try {
        const response = JSON.parse(line) as Json;
        if (item !== undefined) {
          if (response.error !== undefined) {
            item.reject(new Error(String(response.error)));
          } else {
            item.resolve(response);
          }
        }
      } catch (error) {
        failPending(new Error(`central checker returned bad JSON: ${String(error)}\n${stderr}`));
      }
      newline = buffer.indexOf('\n');
    }
  });
  started.on('error', (error) => {
    failPending(error);
  });
  started.on('exit', (code, signal) => {
    if (pending.length > 0) {
      failPending(
        new Error(`central checker exited (${String(code)}/${String(signal)})\n${stderr}`),
      );
    }
  });
  child = started;
  return started;
}

/** Stops the central checker worker process, if one is running. */
export function stopChecker(): void {
  if (child !== undefined) {
    child.kill();
    child = undefined;
    pending.splice(0);
  }
}

/** Sends one request to the central checker's `--serve` mode and waits for its answer line. */
async function checkRequest(request: Json): Promise<Json> {
  const worker = ensureWorker();
  return await new Promise<Json>((resolve, reject) => {
    pending.push({ resolve, reject });
    worker.stdin.write(`${JSON.stringify(request)}\n`);
  });
}

/** Returns the central checker's result entry for one observation. */
export async function checkEntry(key: string, observation: Json): Promise<Json> {
  const mode = observation.pass === 'socket' ? 'socket' : 'in-process';
  const output = await checkRequest({
    op: 'document',
    document: observationDocument({ [key]: observation }, mode),
  });
  if (output.error !== undefined) {
    throw new Error(String(output.error));
  }
  return (output as { results: Record<string, Json> }).results[key] as Json;
}

/**
 * Writes a raw observations document, invokes `conformance/tools/check_observations.py` on it, and returns its
 * results document. The checker exits non-zero when an observation fails (negative controls always do), so the
 * results document's presence is what proves the invocation worked.
 */
export function checkWithScript(name: string, document: Json): Json {
  mkdirSync(`${ROOT}.cache`, { recursive: true });
  const observationsPath = `${ROOT}.cache/observations-${name}.json`;
  const resultsPath = `${ROOT}.cache/results-${name}.json`;
  writeFileSync(observationsPath, `${JSON.stringify(document, null, 2)}\n`);
  const run = spawnSync(
    'python3',
    [
      `${CONFORMANCE}/tools/check_observations.py`,
      observationsPath,
      '--language',
      LANGUAGE,
      '--output',
      resultsPath,
    ],
    { encoding: 'utf8' },
  );
  if (![0, 1].includes(run.status ?? -1)) {
    throw new Error(
      `check_observations.py failed (${String(run.status)}/${String(run.signal)}): ${run.stderr}`,
    );
  }
  return JSON.parse(readFileSync(resultsPath, 'utf8')) as Json;
}

/** Asks the conformance repository's reference matcher to check every checker vector. */
export function checkerVectorProblems(): string[] {
  const run = spawnSync(
    'python3',
    [`${CONFORMANCE}/tools/check_observations.py`, '--serve', '--language', LANGUAGE],
    { encoding: 'utf8', input: `${JSON.stringify({ op: 'vectors' })}\n` },
  );
  if (run.status !== 0) {
    throw new Error(`check_observations.py --serve failed: ${run.stderr}`);
  }
  const response = JSON.parse((run.stdout as string).split('\n')[0] ?? '') as Json;
  if (response.error !== undefined) {
    throw new Error(String(response.error));
  }
  return response as unknown as string[];
}
