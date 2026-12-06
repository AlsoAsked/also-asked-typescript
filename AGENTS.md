# Agent notes

- Run `mise run check` before pushing; `mise run lint` is the quick subset the pre-push hook runs
  (`mise generate git-pre-commit --hook pre-push --task lint --write`).
- Use the pinned Node from `.nvmrc` and the committed Yarn: `node .yarn/releases/yarn-4.19.0.cjs`. Never `npx`.
- The contract is `conformance/CONTRACT.md`, with the names in `conformance/contract/names.json`. Never edit
  `conformance/`; it is a submodule pinned to a contract commit.
- Generated, don't edit by hand: `src/locales.ts` (`yarn locales`), `etc/*.api.md` (`yarn api:update`), the
  README's snippet blocks (copied from `examples/` by `mise run fmt`).
