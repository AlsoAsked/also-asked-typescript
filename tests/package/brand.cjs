'use strict';
// Loaded as CommonJS: requires the CommonJS copy and imports the ESM copy of the packed tarball.
const check = require('./check.cjs');

async function main() {
  const esm = await import('alsoasked');
  const esmTesting = await import('alsoasked/testing');
  check('brand.cjs', {
    esm,
    cjs: require('alsoasked'),
    esmTesting,
    cjsTesting: require('alsoasked/testing'),
  });
}

main().catch((error) => {
  process.stderr.write(`${error.stack}\n`);
  process.exitCode = 1;
});
