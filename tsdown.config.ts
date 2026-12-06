import { defineConfig } from 'tsdown';

// One source, two builds (plan section 3): ESM `dist/*.js` + `*.d.ts` and CommonJS `dist/*.cjs` + a
// self-contained `*.d.cts`, with declarations from oxc because `isolatedDeclarations` is on.
export default defineConfig({
  entry: { index: 'src/index.ts', testing: 'src/testing.ts' },
  format: ['esm', 'cjs'],
  platform: 'neutral',
  target: 'es2023',
  outDir: 'dist',
  clean: true,
  sourcemap: false,
  treeshake: true,
  unbundle: false,
  fixedExtension: false,
  dts: { generator: 'oxc' },
  publint: false,
});
