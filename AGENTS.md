# Agent notes

- Run `mise run check` before pushing; `mise run lint` is the quick subset the pre-push hook runs
  (`mise generate git-pre-commit --hook pre-push --task lint --write`). `check` is everything CI runs except the
  Bun, Deno and Workers job (`mise run runtimes`, which needs the mise-installed `bun` and `deno`), the Node.js 22.12 and
  26 legs. The sandbox smoke suite (`mise run smoke`, which needs `ALSOASKED_API_KEY`) runs at release and weekly.
- `CHANGELOG.md` is for users only: add to it when a change is visible to them, and never for refactors, tests,
  tooling or CI. Keep each entry to one short line saying what changed for the user, with no edge cases, mechanism or
  test detail.
- Use the pinned Node from `.nvmrc` and the committed Yarn: `node .yarn/releases/yarn-4.19.0.cjs`. Never `npx`.
  The repo's TypeScript scripts run on Node 22.12 only with `NODE_OPTIONS=--experimental-strip-types`.
- The contract is `conformance/CONTRACT.md`, with the names in `conformance/contract/names.json`. Never edit
  `conformance/`; it is a submodule pinned to a contract commit.
- Generated, don't edit by hand: `src/locales.ts` (`yarn locales`), `etc/*.api.md` (`yarn api:update`), the
  README's snippet blocks (copied from `examples/` by `mise run fmt`).
- The version lives in `src/version.ts` and `package.json`; both must match, and the release job compares them with
  the tag. The package is published as `alsoasked`, not private; the owner's first upload is handled by the
  `NPM_SKIP_PUBLISH` repository variable.
- No job may publish to npm directly: the trusted publisher is stage-only, and `release.yml` only stages.
- Conformance: `yarn conformance` runs the scenarios (`ALSOASKED_PASSES=in-process,socket` adds the mock-server
  pass), `node scripts/check-results.ts [--socket-pass]` compares the results with the manifest. A skip needs a
  committed reason in `conformance-skips.json`, and none may remain at 1.0.0.
