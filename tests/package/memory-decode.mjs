// Decodes a body file through the packed tarball's public API and prints peak memory and time (CONTRACT.md: Large bodies).
// `scripts/memory-budget.ts` generates the 1,000-term depth-3 body and runs this in a fresh process, so the peak
// is the decode's own. Usage: node tests/package/memory-decode.mjs <body.json>
import { readFileSync } from 'node:fs';
import { resourceUsage, version } from 'node:process';
import { AlsoAskedClient } from 'alsoasked';

const MIB = 1024;
const body = readFileSync(process.argv[2] ?? '');
const client = new AlsoAskedClient('aa-sandbox-memory0000000000000000000000000000', {
  httpClient: () =>
    Promise.resolve(
      new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } }),
    ),
});
const baselineKiB = resourceUsage().maxRSS;
const start = performance.now();
const search = await client.getSearch('9J1VrsN0ku2E6xW8M5Xh3zylpfZgIcba');
const seconds = (performance.now() - start) / 1000;
const peakKiB = resourceUsage().maxRSS;
console.log(
  JSON.stringify(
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
  ),
);
