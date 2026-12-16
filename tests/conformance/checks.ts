/** SDK value and error serialisation forms the central checker's expectations need. */
import { inspect } from 'node:util';
import type { Json } from './corpus.ts';

function jsonForm(value: unknown): string[] {
  try {
    return [JSON.stringify(value) ?? ''];
  } catch {
    return [];
  }
}

/**
 * Every string, debug and JSON form of a value or error, including its cause chain, that a secret must stay out
 * of. The central checker compares these forms against the scenario's secrets.
 */
export function secretForms(value: unknown, depth = 0, seen = new Set<unknown>()): string[] {
  if (value !== null && (typeof value === 'object' || typeof value === 'function')) {
    if (seen.has(value)) {
      return [];
    }
    seen.add(value);
  }
  const forms: string[] = [];
  try {
    forms.push(String(value), inspect(value, { depth: 6, showHidden: true }));
  } catch {
    // An unprintable value has no form to leak.
  }
  forms.push(...jsonForm(value));
  if (value instanceof Error && value.cause !== undefined && depth < 6) {
    forms.push(...secretForms(value.cause, depth + 1, seen));
  }
  return forms;
}

/** The string forms a scenario's `stringFormsOmit` expectation checks: its string, inspect and JSON forms. */
export function displayForms(value: unknown): string[] {
  const forms: string[] = [];
  try {
    forms.push(String(value), inspect(value, { depth: 6 }));
  } catch {
    // An unprintable value has no display form.
  }
  forms.push(...jsonForm(value));
  return forms;
}

/** The error's non-null concept fields after the TypeScript JSON round trip, as the central checker reads them. */
export function serialisedFields(error: unknown): Json {
  if (!(error instanceof Error)) {
    return [];
  }
  try {
    const roundTrip: Json = JSON.parse(JSON.stringify(error));
    if (roundTrip === null || typeof roundTrip !== 'object') {
      return [];
    }
    return Object.entries(roundTrip as Record<string, unknown>)
      .filter(([, value]) => value !== null && value !== undefined)
      .map(([name]) => name);
  } catch {
    return [];
  }
}
