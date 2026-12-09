import { env } from 'node:process';
import { defineConfig } from 'vitest/config';

// The coverage floor of plan section 4.1: COVERAGE_FLOOR (90) percent of lines of the shipped code, with the
// conformance scenarios included, and COVERAGE_CRITICAL_FLOOR (100) percent of lines of the webhook, retry and
// error files. CI sets both through the `coverage-floor` block of its workflow. The generated locale constants
// are data, and `src/index.ts` only re-exports.

/** Reads a percentage from the environment; an empty value is unset, and anything else must be 0 to 100. */
function percentage(name: string, fallback: number): number {
  const text = env[name];
  if (text === undefined || text === '') {
    return fallback;
  }
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0 || value > 100) {
    throw new Error(`${name} must be a number from 0 to 100, not ${JSON.stringify(text)}`);
  }
  return value;
}

const floor = percentage('COVERAGE_FLOOR', 90);
const critical = { lines: percentage('COVERAGE_CRITICAL_FLOOR', 100) };

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/conformance/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    pool: 'forks',
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/locales.ts', 'src/index.ts'],
      reporter: ['text-summary', 'json-summary'],
      reportsDirectory: '.cache/coverage',
      thresholds: {
        lines: floor,
        // Webhooks: verification, signing, the request overload's cap, v1 normalisation and the test helpers.
        'src/webhooks.ts': critical,
        'src/testing.ts': critical,
        'src/internal/signing.ts': critical,
        'src/internal/webhook-decode.ts': critical,
        // Retries and waiting.
        'src/internal/policy.ts': critical,
        'src/internal/transport.ts': critical,
        'src/internal/retry-loop.ts': critical,
        'src/internal/search-flow.ts': critical,
        'src/internal/call.ts': critical,
        // Errors: the classes, their construction and the messages.
        'src/errors/**': critical,
        'src/internal/make-error.ts': critical,
        'src/internal/response-errors.ts': critical,
        'src/internal/reply.ts': critical,
        'src/internal/failures.ts': critical,
        'src/internal/messages.ts': critical,
      },
    },
  },
});
