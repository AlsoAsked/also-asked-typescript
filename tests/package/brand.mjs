// Loaded as ESM: imports the ESM copy and requires the CommonJS copy of the packed tarball.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const check = require('./check.cjs');
check('brand.mjs', {
  esm: await import('alsoasked'),
  cjs: require('alsoasked'),
  esmTesting: await import('alsoasked/testing'),
  cjsTesting: require('alsoasked/testing'),
});
