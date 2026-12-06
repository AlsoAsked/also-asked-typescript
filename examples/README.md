# Examples

A separate project with its own `yarn.lock`, so framework dependencies stay out of the SDK's manifest and
lockfile (plan section 2.17). `node scripts/subproject.ts examples typecheck`, run from the repo root by
`yarn examples`, installs this project and unpacks the packed SDK tarball into its `node_modules`, then
type-checks every example against it.

| Example | Shows |
|---|---|
| [core/quickstart.ts](core/quickstart.ts) | The README quick start: `fromEnv()`, `performSearch`, every question per term |
| [core/handle-errors.ts](core/handle-errors.ts) | One branch per error class, `requestId`, `rayId` and `retryable` |
| [webhooks/express/server.ts](webhooks/express/server.ts) | The README webhook handler: Express with `express.raw()` |

The SDK is a signature-only stub at this step, so the examples type-check but don't run. The rest of the
plan's example set arrives with the SDK's real bodies.
