/**
 * The builder's shell under Landlock (D55 (landlock-in-container)): inside
 * volley's container, under `--verify always`, every builder shell command
 * starts through `landlock_launch.py`, which shuts the command out of the
 * state root, where the run's hidden tests and their copies sit, before it
 * execs. Node can't make the Landlock syscalls itself, so the launcher is a
 * small Python file the image's python3 runs.
 *
 * A kernel without Landlock is refused when the run's config resolves, by
 * name, with exit 5, so no builder command ever runs unconfined. A run
 * without `--verify always` starts its shell as it always has.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detect_containment } from './containment.js';
import { hidden_tests_on_host } from './hidden_host.js';
import { command_env } from './engine.js';
import { config_error, denied_roots } from './types.js';
import type { ResolvedConfig } from './types.js';

const LAUNCHER = 'landlock_launch.py';

/** The launcher's path: `src/landlock_launch.py` in the package, found by
 * walking up from this module, so it resolves from `src/` under tsx and from
 * `dist/` in the image, which carries the whole source tree. */
export function landlock_launcher(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(dir, 'src', LAUNCHER);
    if (existsSync(candidate)) return candidate;
    dir = dirname(dir);
  }
  throw config_error(`the Landlock launcher (${LAUNCHER}) was not found beside volley`);
}

/** The argv that starts `command` in a shell with each `deny` path's subtree
 * out of reach: `python3 -I <launcher> --deny <path>… -- /bin/sh -c <command>`.
 * `-I` keeps python from loading anything from the workspace. */
export function landlock_argv(
  launcher: string,
  deny: readonly string[],
  command: string,
): { file: string; args: string[] } {
  return landlock_exec_argv(launcher, deny, '/bin/sh', ['-c', command]);
}

/** The argv that execs `file args…` under the launcher's ruleset with each
 * `deny` path's subtree out of reach: the full run's gate check starts this
 * way on Linux (D56 (check-holds-no-hidden)). */
export function landlock_exec_argv(
  launcher: string,
  deny: readonly string[],
  file: string,
  args: readonly string[],
): { file: string; args: string[] } {
  if (deny.length === 0) throw config_error('a Landlock launch needs at least one path to deny');
  return {
    file: 'python3',
    args: ['-I', launcher, ...deny.flatMap((path) => ['--deny', path]), '--', file, ...args],
  };
}

/** What the probe of the kernel found: its Landlock ABI, or why there is none. */
export type LandlockProbe = { ok: true; abi: number } | { ok: false; reason: string };

/** Ask the launcher for the kernel's Landlock ABI, then, with `reach`, list
 * the workspace from a shell under the ruleset the builder's will run under.
 * A file share that Landlock can't see through refuses even an allowed path:
 * Docker Desktop's on macOS (its `fakeowner` mounts) is one, so a builder
 * there could neither read nor write its workspace. */
export function probe_landlock(
  reach: { deny: readonly string[]; workspace: string } | null = null,
  launcher: string = landlock_launcher(),
): LandlockProbe {
  const result = spawnSync('python3', ['-I', launcher, '--abi'], {
    env: command_env(process.env),
    encoding: 'utf8',
  });
  if (result.error !== undefined) {
    return { ok: false, reason: `python3 could not be started: ${result.error.message}` };
  }
  const abi = Number.parseInt(result.stdout.trim(), 10);
  if (result.status !== 0 || !Number.isInteger(abi) || abi < 1) {
    const said = `${result.stderr}${result.stdout}`.trim();
    return { ok: false, reason: said === '' ? `the probe exited ${String(result.status)}` : said };
  }
  if (reach === null) return { ok: true, abi };
  const listed = landlock_argv(launcher, reach.deny, 'ls -A "$1" > /dev/null');
  const tried = spawnSync(listed.file, [...listed.args, 'sh', reach.workspace], {
    env: command_env(process.env),
    encoding: 'utf8',
  });
  if (tried.status === 0) return { ok: true, abi };
  return {
    ok: false,
    reason:
      `a shell under Landlock (ABI ${String(abi)}) can't read the workspace ${reach.workspace} ` +
      `(${(tried.stderr ?? '').trim() || `exit ${String(tried.status)}`}); a file share Landlock can't see ` +
      "through, such as Docker Desktop's on macOS, refuses every path on it",
  };
}

/** Refuse a contained full run on a kernel without Landlock, by name: its
 * builder's shell would otherwise run with the hidden tests in reach. */
export function refuse_without_landlock(probe: LandlockProbe): number {
  if (probe.ok) return probe.abi;
  throw config_error(
    "--verify always inside the container needs Landlock to keep the builder's shell out of the " +
      `state root, and it doesn't hold here: ${probe.reason}. Run on a Linux kernel with Landlock ` +
      '(5.13 or later, enabled in the LSM list) with the workspace on a native mount, start the run ' +
      'with volley contain on the host, which keeps the hidden tests out of the container, or run ' +
      'without --verify always',
  );
}

/** The Landlock launch a builder's shell takes, or null for the shell it has
 * always had: only a contained full run confines it, with the state root,
 * where the hidden tests and their copies sit, out of reach, and each sealed
 * root beside it (`denied_roots`). */
export function builder_confinement(
  config: Pick<ResolvedConfig, 'mode' | 'verify' | 'state_dir' | 'sealed_roots'>,
  env: Readonly<Record<string, string | undefined>>,
): { launcher: string; deny: string[] } | null {
  if (config.mode !== 'run' || config.verify !== 'always' || !detect_containment(env)) return null;
  // Under the host half no hidden test is in the container to hold the
  // shell away from (D57 (fallback-on-a-mac)).
  if (hidden_tests_on_host(env)) return null;
  if (config.state_dir === null) {
    throw config_error("--verify always inside the container needs a state root to keep out of the builder's shell");
  }
  return { launcher: landlock_launcher(), deny: denied_roots(config) };
}
