/**
 * Packs the package into .cache/package/alsoasked.tgz with the repo's Yarn, the tarball the packaging test,
 * the consumer fixtures and the examples install. Nothing is published.
 */
import { mkdirSync } from 'node:fs';
import { root, runYarn } from './shared.ts';

mkdirSync(`${root}.cache/package`, { recursive: true });
runYarn(['pack', '--out', `${root}.cache/package/alsoasked.tgz`]);
