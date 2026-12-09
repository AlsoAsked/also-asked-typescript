/**
 * Decodes the generated 1,000-term depth-3 body and reports peak memory and time (plan section 2.12).
 *
 * Usage: node scripts/memory-budget.ts
 *
 * It generates the body, then decodes it in a fresh process, so the peak is the decode's own. It records a figure
 * for the README and the release runbook and gates nothing except that the decode must complete. It runs weekly
 * and in each release's verify job, never on every push.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { argv, execPath, resourceUsage, stdout, version } from 'node:process';
import { fileURLToPath } from 'node:url';
import { decodeSearch, parseJson } from '../src/internal/decode.ts';

const MIB = 1024;
const decodeFlag = argv.indexOf('--decode');

if (decodeFlag === -1) {
  const { replyBody } = await import('../tests/conformance/corpus.ts');
  const body = replyBody({ body: { generated: { kind: 'search', terms: 1000, depth: 3 } } });
  const directory = mkdtempSync(join(tmpdir(), 'alsoasked-memory-'));
  const file = join(directory, 'body.json');
  writeFileSync(file, body);
  try {
    stdout.write(
      execFileSync(execPath, [fileURLToPath(import.meta.url), '--decode', file], {
        encoding: 'utf8',
      }),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
} else {
  const body = new Uint8Array(readFileSync(argv[decodeFlag + 1] ?? ''));
  const baselineKiB = resourceUsage().maxRSS;
  const start = performance.now();
  const search = decodeSearch(parseJson(body), null);
  const seconds = (performance.now() - start) / 1000;
  const peakKiB = resourceUsage().maxRSS;
  stdout.write(
    `${JSON.stringify(
      {
        language: 'typescript',
        terms: 1000,
        depth: 3,
        bodyBytes: body.length,
        queries: search.queries.length,
        baselineRssMiB: Math.round((baselineKiB / MIB) * 10) / 10,
        peakRssMiB: Math.round((peakKiB / MIB) * 10) / 10,
        decodePeakDeltaMiB: Math.round(((peakKiB - baselineKiB) / MIB) * 10) / 10,
        decodeSeconds: Math.round(seconds * 100) / 100,
        runtime: version.slice(1),
      },
      null,
      2,
    )}\n`,
  );
}
