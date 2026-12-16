/** Loads the conformance corpus: the manifest, expanded scenarios, webhook vectors and byte-exact bodies. */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { env } from 'node:process';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const CONFORMANCE = `${ROOT}conformance`;
export const LANGUAGE = 'typescript';
export const DEFAULT_CLOCK_START = 1_796_126_400;
export const CORPUS_SKIP_MESSAGE = 'run `git submodule update --init` for the conformance suite';
export const IS_CI = (env['CI'] ?? '') !== '';

/** Whether the conformance submodule's corpus is initialised. */
export const CORPUS_PRESENT =
  existsSync(`${CONFORMANCE}/scenarios/manifest.json`) &&
  existsSync(`${CONFORMANCE}/contract/errors.json`) &&
  existsSync(`${CONFORMANCE}/contract/names.json`);

const PASS_VALUES = ['in-process', 'socket', 'wire'] as const;

/** A pass name `ALSOASKED_PASSES` may select. */
export type PassToken = (typeof PASS_VALUES)[number];

/**
 * Reads the scenario passes from `ALSOASKED_PASSES`: the comma-separated names in {@link PASS_VALUES}, defaulting
 * to both `in-process` and `socket`. An empty value or an unknown name is refused rather than running nothing.
 *
 * @param value - The environment variable's value, or undefined.
 * @returns The passes to run.
 */
export function parsePasses(value: string | undefined): readonly PassToken[] {
  const text = value ?? 'in-process,socket';
  if (text === '') {
    throw new Error('ALSOASKED_PASSES is empty; use one or more of in-process, socket and wire');
  }
  const tokens = text.split(',');
  const unknown = tokens.filter((token) => !(PASS_VALUES as readonly string[]).includes(token));
  if (unknown.length > 0) {
    throw new Error(
      `ALSOASKED_PASSES has unknown pass ${unknown.map((token) => JSON.stringify(token)).join(', ')}; use in-process, socket and wire`,
    );
  }
  return [...new Set(tokens as PassToken[])];
}

// biome-ignore lint/suspicious/noExplicitAny: scenario files are untyped JSON.
export type Json = any;

export interface ManifestEntry {
  readonly id: string;
  readonly file: string;
  readonly tags: readonly string[];
  readonly onlyFor?: readonly string[];
  readonly negativeControlKey?: string;
  readonly requires?: string;
  readonly cases: readonly {
    readonly name: string;
    readonly onlyFor?: readonly string[];
    readonly requires?: string;
  }[];
}

export function readJson(path: string): Json {
  return JSON.parse(readFileSync(path, 'utf8')) as Json;
}

export const manifest: { readonly scenarios: readonly ManifestEntry[]; readonly count: number } =
  CORPUS_PRESENT
    ? readJson(`${CONFORMANCE}/scenarios/manifest.json`)
    : { scenarios: [], count: 0, vectors: [], conditions: [] };

const errorsData: Json = CORPUS_PRESENT ? readJson(`${CONFORMANCE}/contract/errors.json`) : {};
const namesData: Json = CORPUS_PRESENT ? readJson(`${CONFORMANCE}/contract/names.json`) : {};

const symbols = new Map<string, string>();
for (const row of (namesData.rows ?? []) as readonly Json[]) {
  const cell = row.cells?.[LANGUAGE];
  if (cell !== undefined && typeof cell === 'object' && 'symbol' in cell) {
    symbols.set(row.id as string, String(cell.symbol).split('.').pop() ?? '');
  }
}

const PLACEHOLDER = /\{([A-Za-z]+(?:\.[A-Za-z0-9_]+)*)\}/gu;

/** Fills a message part's `{concept}` and `{call.name}` placeholders from this SDK's names. */
export function fill(text: string, values: Readonly<Record<string, string>>): string {
  return text.replace(PLACEHOLDER, (whole, name: string) => {
    const given = values[name];
    if (given !== undefined) {
      return given;
    }
    if (name.startsWith('call.')) {
      const form: unknown = errorsData.callForms?.[name.slice(5)]?.[LANGUAGE];
      if (typeof form === 'string') {
        return fill(form, values);
      }
    }
    return symbols.get(name) ?? whole;
  });
}

/** Merges one case over a scenario, as the mock server's `merge_case` does. */
function mergeCase(scenario: Json, caseData: Json): Json {
  const { cases: _cases, ...merged } = scenario;
  if ('client' in caseData) {
    merged.client = { ...(scenario.client ?? {}), ...caseData.client };
  }
  for (const key of ['exchanges', 'expect', 'onlyFor']) {
    if (key in caseData) {
      merged[key] = caseData[key];
    }
  }
  return merged;
}

export function loadScenario(id: string, caseName?: string): Json {
  const entry = manifest.scenarios.find((item) => item.id === id);
  if (entry === undefined) {
    throw new Error(`no scenario ${id}`);
  }
  const scenario = readJson(`${CONFORMANCE}/${entry.file}`);
  if (caseName === undefined) {
    return scenario;
  }
  const found = (scenario.cases as Json)[caseName];
  return mergeCase(scenario, found);
}

export function loadVector(name: string): Json {
  return readJson(`${CONFORMANCE}/webhooks/vectors/${name}.json`);
}

/** Every webhook vector of the folder for this language, once per form the runner has (`raw` and `request`). */
export function webhookVectorCases(): { name: string; vector: Json; form: 'raw' | 'request' }[] {
  const cases: { name: string; vector: Json; form: 'raw' | 'request' }[] = [];
  const names =
    (manifest as unknown as { vectors: { name: string; onlyFor?: readonly string[] }[] }).vectors ??
    [];
  const filtered = names
    .filter((entry) => entry.onlyFor === undefined || entry.onlyFor.includes(LANGUAGE))
    .map((entry) => entry.name)
    .sort();
  for (const name of filtered) {
    const vector = loadVector(name);
    if (vector.onlyFor !== undefined && !(vector.onlyFor as string[]).includes(LANGUAGE)) {
      continue;
    }
    for (const form of ['raw', 'request'] as const) {
      if ((vector.forms as string[]).includes(form)) {
        cases.push({ name, vector, form });
      }
    }
  }
  return cases;
}

export function parseTime(value: string): number {
  return Date.parse(value) / 1000;
}

export function apiKeyOf(scenario: Json): string {
  const client = scenario.client ?? {};
  const value: unknown = client.apiKey ?? client.env?.ALSOASKED_API_KEY;
  if (value === '$sandboxKey') {
    return 'aa-sandbox-conformance0000000000000000000000000000';
  }
  if (value === '$liveKey') {
    return 'aa-live-conformance0000000000000000000000000000';
  }
  return typeof value === 'string' ? value : '';
}

/** The synthetic webhook signing keys of the vectors: SHA-384 of a fixed sentence. */
export function syntheticKey(index: number): string {
  return createHash('sha384')
    .update(`also-asked-sdk-conformance synthetic webhook signing key ${index}`)
    .digest('hex');
}

function generatedSearch(terms: number, depth: number): Uint8Array {
  const result = (position: readonly number[], level: number): Json => ({
    question: `Generated question at ${position.join('.')}?`,
    position,
    answer_excerpt: 'x'.repeat(100),
    answer_href: `https://example.com/${position.join('/')}`,
    answer_page_title: 'Example',
    ai_overview: false,
    ai_overview_hrefs: [],
    ai_overview_page_titles: [],
    results: level < depth ? [1, 2, 3].map((index) => result([...position, index], level + 1)) : [],
  });
  const queries = Array.from({ length: terms }, (_, index) => ({
    term: `generated term ${index}`,
    status: 'success',
    language_fallback: false,
    region_fallback: false,
    results: [result([1], 1)],
  }));
  return new TextEncoder().encode(
    JSON.stringify({
      id: '9J1VrsN0ku2E6xW8M5Xh3zylpfZgIcba',
      language: 'en',
      region: 'gb',
      latitude: 51.5072,
      longitude: -0.1276,
      status: 'success',
      deleted: false,
      depth,
      cached: false,
      created_at: '2023-01-01T00:00:00+00:00',
      updated_at: '2023-01-01T00:00:00+00:00',
      cached_at: null,
      queries,
    }),
  );
}

/** The bytes of a scripted reply's body. */
export function replyBody(reply: Json): Uint8Array {
  const body: Json = reply.body;
  if (body === undefined || body === null) {
    return new Uint8Array(0);
  }
  if ('json' in body) {
    return new TextEncoder().encode(JSON.stringify(body.json));
  }
  if ('text' in body) {
    return new TextEncoder().encode(String(body.text));
  }
  if ('file' in body) {
    const data = readFileSync(`${CONFORMANCE}/scenarios/${body.file as string}`);
    return String(body.file).endsWith('.b64')
      ? new Uint8Array(Buffer.from(data.toString('utf8'), 'base64'))
      : new Uint8Array(data);
  }
  const generated: Json = body.generated;
  if (generated.kind === 'search') {
    return generatedSearch(Number(generated.terms ?? 1), Number(generated.depth ?? 2));
  }
  const size = Number(generated.bytes);
  if (generated.kind === 'filler-html') {
    const text = `<html><body>${'<p>Bad gateway.</p>'.repeat(Math.floor(size / 19) + 1)}`;
    return new TextEncoder().encode(text.slice(0, size));
  }
  return new TextEncoder().encode('x'.repeat(size));
}
