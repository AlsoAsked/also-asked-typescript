/**
 * Decodes the generated 1,000-term depth-3 body through the packed tarball and reports peak memory and time
 * (CONTRACT.md: Large bodies).
 *
 * Usage: node scripts/memory-budget.ts   (after `mise run pack`, which installs the tarball into tests/package)
 *
 * It generates the body, then decodes it in a fresh process with `tests/package/memory-decode.mjs`, so the peak is
 * the decode's own. It records a figure for the docs page and the release runbook and gates nothing except that the
 * decode must complete. It runs on demand, not on every push or release (CONTRACT.md: Large bodies).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execPath, stdout } from 'node:process';
import { fileURLToPath } from 'node:url';
import { replyBody } from '../tests/conformance/corpus.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const body = replyBody({ body: { generated: { kind: 'search', terms: 1000, depth: 3 } } });
const directory = mkdtempSync(join(tmpdir(), 'alsoasked-memory-'));
const file = join(directory, 'body.json');
writeFileSync(file, body);
try {
  stdout.write(
    execFileSync(execPath, [`${root}tests/package/memory-decode.mjs`, file], { encoding: 'utf8' }),
  );
} finally {
  rmSync(directory, { recursive: true, force: true });
}
