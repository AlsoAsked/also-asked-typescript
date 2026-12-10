import { execFileSync } from 'node:child_process';
import { execPath } from 'node:process';
import { fileURLToPath } from 'node:url';

/** The repository root, with a trailing slash. */
export const root = fileURLToPath(new URL('..', import.meta.url));

/** The committed Yarn release; `.yarnrc.yml`, `mise.toml` and the workflows name the same file. */
export const yarnRelease = `${root}.yarn/releases/yarn-4.19.0.cjs`;

/**
 * Runs the committed Yarn with the pinned Node, showing its output.
 *
 * @param args - The Yarn arguments.
 * @param cwd - The directory to run in; the repository root by default.
 */
export function runYarn(args: readonly string[], cwd: string = root): void {
  execFileSync(execPath, [yarnRelease, ...args], { cwd, stdio: 'inherit' });
}
