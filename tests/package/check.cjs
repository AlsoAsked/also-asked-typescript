'use strict';
// The brand check: with the ESM and the CommonJS copy of the packed tarball loaded in one
// process, `instanceof` of every exported error class and `isAlsoAskedError` give the same answer whichever copy
// made the error and whichever copy's class is on the right, following the hierarchy in contract/errors.json.
const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
const path = require('node:path');
const process = require('node:process');

const contract = path.join(__dirname, '..', '..', 'conformance', 'contract');
const missing = !(
  existsSync(path.join(contract, 'errors.json')) && existsSync(path.join(contract, 'names.json'))
);
const errors = missing
  ? { classes: [] }
  : JSON.parse(readFileSync(path.join(contract, 'errors.json'), 'utf8'));
const names = missing
  ? { rows: [] }
  : JSON.parse(readFileSync(path.join(contract, 'names.json'), 'utf8'));
const symbolOf = (name) =>
  names.rows.find((row) => row.id === `error.${name}`).cells.typescript.symbol;

const classes = errors.classes.map((entry) => ({
  name: symbolOf(entry.name),
  parent: entry.parent && symbolOf(entry.parent),
  retryable: entry.retryable,
}));
const parentOf = new Map(classes.map((entry) => [entry.name, entry.parent]));

function isSameOrSubclass(child, ancestor) {
  for (let current = child; current; current = parentOf.get(current)) {
    if (current === ancestor) {
      return true;
    }
  }
  return false;
}

/** Every class from each copy against every class and isAlsoAskedError of each copy. */
function checkMatrix(copies) {
  let checks = 0;
  for (const made of classes) {
    for (const [from, copy] of Object.entries(copies)) {
      const error = new copy[made.name]('message');
      assert.equal(error.name, made.name);
      assert.equal(error.message, 'message');
      assert.ok(error instanceof Error);
      // errors.json gives a boolean, or a rule for APIError, whose default before a response is false.
      assert.equal(error.retryable, made.retryable === true, `${made.name}.retryable`);
      for (const [to, other] of Object.entries(copies)) {
        assert.equal(
          other.isAlsoAskedError(error),
          true,
          `${to}.isAlsoAskedError(${from} ${made.name})`,
        );
        checks += 1;
        for (const target of classes) {
          const expected = isSameOrSubclass(made.name, target.name);
          const message = `${from} ${made.name} instanceof ${to} ${target.name} should be ${expected}`;
          assert.equal(error instanceof other[target.name], expected, message);
          checks += 1;
        }
      }
    }
  }
  return checks;
}

/** The named cases: the refusals and an app's own subclass. */
function checkCases({ esm, cjs }) {
  const cases = [
    () => new cjs.RateLimitError('rate limited') instanceof esm.RateLimitError,
    () => new cjs.RateLimitError('rate limited') instanceof esm.APIError,
    () => new cjs.RateLimitError('rate limited') instanceof esm.AlsoAskedError,
    () => !(new cjs.RateLimitError('rate limited') instanceof esm.ServerError),
    () => !(new esm.APITimeoutError('timeout') instanceof cjs.APIError),
    () => new esm.APITimeoutError('timeout') instanceof cjs.APIConnectionError,
  ];
  for (const copy of [esm, cjs]) {
    cases.push(
      () => !copy.isAlsoAskedError(new Error('plain')),
      () => !copy.isAlsoAskedError({ name: 'AlsoAskedError' }),
      () => !copy.isAlsoAskedError(null),
      () => !(new Error('plain') instanceof copy.AlsoAskedError),
      () => !(Object.create(copy.RateLimitError.prototype) instanceof copy.RateLimitError),
    );
  }
  class AppError extends esm.RateLimitError {}
  cases.push(
    () => new AppError('app') instanceof AppError,
    () => !(new esm.RateLimitError('sdk') instanceof AppError),
    () => new AppError('app') instanceof cjs.RateLimitError,
    () => new AppError('app') instanceof cjs.APIError,
  );
  for (const check of cases) {
    assert.ok(check(), check.toString());
  }
  return cases.length;
}

module.exports = function check(label, copies) {
  if (missing) {
    if (process.env.CI) {
      throw new Error('the conformance submodule is empty; run git submodule update --init');
    }
    process.stdout.write(
      `${label}: skipped the brand check; run git submodule update --init for the conformance suite\n`,
    );
    return;
  }
  const { esm, cjs, esmTesting, cjsTesting } = copies;
  assert.notEqual(esm.RateLimitError, cjs.RateLimitError, 'the two copies must be distinct');
  assert.equal(typeof esmTesting.signWebhookForTesting, 'function');
  assert.equal(typeof cjsTesting.signWebhookForTesting, 'function');
  const checks = checkMatrix({ esm, cjs }) + checkCases({ esm, cjs });
  process.stdout.write(
    `${label}: ${checks} brand checks passed across the ESM and CommonJS copies (${classes.length} error classes) on Node ${process.version}\n`,
  );
};
