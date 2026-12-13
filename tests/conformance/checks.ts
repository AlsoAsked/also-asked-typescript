/** The checks only a runner's matcher can get wrong, and the matcher for `scenarios/checker-vectors.json`. */
import type { Json } from './corpus.ts';
import { missing } from './normalise.ts';

const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** The first secret, in its raw or its trimmed form, that appears in one of the strings; null when none does. */
export function leakedSecret(
  strings: readonly string[],
  secrets: readonly string[],
): string | null {
  for (const secret of secrets) {
    // A blank secret (a whitespace-only signing key) has nothing to leak, and its raw form is in any text.
    if (secret.trim() === '') {
      continue;
    }
    for (const form of new Set([secret, secret.trim()])) {
      if (strings.some((text) => text.includes(form))) {
        return secret.trim();
      }
    }
  }
  return null;
}

/** The first of the texts that appears in one of the string forms; null when none does. */
export function shownText(forms: readonly string[], texts: readonly string[]): string | null {
  return texts.find((text) => text !== '' && forms.some((form) => form.includes(text))) ?? null;
}

const KNOWN_KEYS: ReadonlySet<string> = new Set([
  'secretsAbsent',
  'stringFormsOmit',
  'messageNotContains',
  'exactlyOnce',
  'uuid4',
  'replayed',
  'requestIds',
  'hasCause',
  'serialisedKeeps',
  'serialisedDrops',
  'searchInputsOmit',
  'match',
]);

function compare(
  key: string,
  wanted: Json,
  actual: Json,
  secrets: readonly string[],
): string | null {
  const strings: string[] = actual.strings ?? [];
  const headers: [string, string][] = actual.headers ?? [];
  const serialised: Record<string, unknown> = actual.serialised ?? {};
  switch (key) {
    case 'secretsAbsent':
      return wanted === true && leakedSecret(strings, secrets) !== null
        ? 'a secret appears in a message or string form'
        : null;
    case 'stringFormsOmit':
      return shownText(strings, wanted) === null ? null : 'a string form shows an omitted text';
    case 'messageNotContains':
      return (wanted as string[]).some((text) => String(actual.message ?? '').includes(text))
        ? 'the message contains forbidden text'
        : null;
    case 'exactlyOnce':
      return (wanted as string[]).some(
        (name) =>
          headers.filter(([header]) => header.toLowerCase() === name.toLowerCase()).length !== 1,
      )
        ? 'a header is not sent exactly once'
        : null;
    case 'uuid4': {
      const values = headers
        .filter(([name]) => name.toLowerCase() === String(wanted).toLowerCase())
        .map(([, value]) => value);
      return values.length === 1 && UUID4.test(values[0] ?? '')
        ? null
        : `${wanted} isn't one version 4 UUID`;
    }
    case 'replayed':
      return actual.meta?.replayed === wanted ? null : 'meta.replayed differs';
    case 'requestIds':
      return JSON.stringify(actual.requestIds) === JSON.stringify(wanted)
        ? null
        : 'requestIds differ, or are in another order';
    case 'hasCause':
      return wanted === true && (actual.cause ?? null) === null
        ? 'the error dropped its cause'
        : null;
    case 'serialisedKeeps':
      return (wanted as string[]).some((name) => !(name in serialised))
        ? 'the serialised error lost a field'
        : null;
    case 'serialisedDrops':
      return (wanted as string[]).some((name) => name in serialised)
        ? 'the serialised error still holds a field'
        : null;
    case 'match': {
      // The runner's own matcher decides: a nested `$absent` matches a missing key and a null, and fails a value.
      const problems = missing(actual.value, wanted);
      return problems.length === 0 ? null : (problems[0] ?? null);
    }
    default:
      return (wanted as string[]).some((text) =>
        JSON.stringify(actual.searchInputs ?? {}).includes(text),
      )
        ? 'searchInputs holds a value it must omit'
        : null;
  }
}

/** The error expectation keys about its cause and its serialised form, which the checker vectors prove. */
export const CAUSE_KEYS: readonly string[] = [
  'hasCause',
  'serialisedKeeps',
  'serialisedDrops',
  'searchInputsOmit',
];

/**
 * What the cause and serialisation keys read from an error, in the checker vectors' shape: its `cause`, its
 * TypeScript round trip (`JSON.parse(JSON.stringify(error))`) with the null fields left out, and its normalised
 * `searchInputs`.
 */
export function observedError(error: Error, searchInputs: Json): Json {
  const roundTrip = JSON.parse(JSON.stringify(error)) as Record<string, unknown>;
  return {
    cause: error.cause ?? null,
    serialised: Object.fromEntries(
      Object.entries(roundTrip).filter(([, value]) => value !== null && value !== undefined),
    ),
    searchInputs: searchInputs ?? {},
  };
}

/** Returns why an error fails one of its cause and serialisation keys, or null when it matches. */
export function causeKeyFailure(key: string, wanted: Json, observed: Json): string | null {
  return compare(key, wanted, observed, []);
}

/** Returns why a checker vector's observed value fails its expectation, or null when it matches. */
export function vectorFailure(vector: Json): string | null {
  for (const [key, wanted] of Object.entries(vector.expect as Record<string, Json>)) {
    if (!KNOWN_KEYS.has(key)) {
      return `unknown expectation key ${key}`;
    }
    const problem = compare(key, wanted, vector.actual, vector.secrets ?? []);
    if (problem !== null) {
      return problem;
    }
  }
  return null;
}
