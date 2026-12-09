/**
 * Compares the conformance results file with the manifest, with the contract's own check.
 *
 * Usage: node scripts/check-results.ts [--socket-pass]
 *
 * It reads `.cache/results.json`, which `yarn conformance` writes, and passes the SDK version and contract tag the
 * file records to `conformance/tools/check_results.py`.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { argv, exit } from 'node:process';
import { fileURLToPath } from 'node:url';

interface Results {
  readonly sdkVersion: string;
  readonly contract: string;
}

function isResults(value: unknown): value is Results {
  return (
    typeof value === 'object' &&
    value !== null &&
    'sdkVersion' in value &&
    typeof value.sdkVersion === 'string' &&
    'contract' in value &&
    typeof value.contract === 'string'
  );
}

const root = fileURLToPath(new URL('..', import.meta.url));
const parsed: unknown = JSON.parse(readFileSync(`${root}.cache/results.json`, 'utf8'));
if (!isResults(parsed)) {
  throw new Error('.cache/results.json has no sdkVersion and contract');
}
const results = parsed;
const args = [
  `${root}conformance/tools/check_results.py`,
  `${root}.cache/results.json`,
  '--language',
  'typescript',
  '--skips',
  `${root}conformance-skips.json`,
  '--sdk-version',
  results.sdkVersion,
  '--contract',
  results.contract,
  ...(argv.includes('--socket-pass') ? ['--socket-pass'] : []),
];
try {
  execFileSync('python3', args, { stdio: 'inherit' });
} catch {
  exit(1);
}
