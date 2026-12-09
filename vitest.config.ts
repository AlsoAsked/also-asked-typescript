import { defineConfig } from 'vitest/config';

// The coverage floor of plan section 4.1: 90 % of lines of the shipped code, with the conformance scenarios
// included, and 100 % of lines of the webhook, retry and error files. The generated locale constants are data,
// and `src/index.ts` only re-exports.
const critical = { lines: 100 };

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
        lines: 90,
        'src/webhooks.ts': critical,
        'src/errors/**': critical,
        'src/internal/policy.ts': critical,
        'src/internal/transport.ts': critical,
        'src/internal/response-errors.ts': critical,
        'src/internal/reply.ts': critical,
        'src/internal/failures.ts': critical,
        'src/internal/messages.ts': critical,
        'src/internal/call.ts': critical,
      },
    },
  },
});
