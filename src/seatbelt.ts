/**
 * The full run's gate check on macOS, the state root out of reach (D56
 * (check-holds-no-hidden)): under `--verify always` the check starts through
 * `sandbox-exec` with a Seatbelt profile that allows everything but the state
 * root, where the run's hidden tests and their copies sit. The check runs
 * builder-written code and its output reaches the next builder, so a test
 * that printed a hidden test would hand it over.
 *
 * The profile denies every read, write and exec beneath the state root, and
 * every write to each directory above it: renaming a parent would otherwise
 * carry the state root out from under the rule, which a live probe showed.
 * Paths are written as the kernel resolves them (`/tmp` is `/private/tmp`),
 * since Seatbelt matches the resolved path.
 *
 * A host where the profile can't be applied (no `sandbox-exec`, or volley
 * already inside a sandbox that forbids another) is refused when the run's
 * config resolves, by name, with exit 5. A run without `--verify always`
 * runs its check as it always has.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { command_env } from './engine.js';
import { config_error } from './types.js';

/** macOS's own Seatbelt launcher; deprecated in its man page, still shipped. */
export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

/** `path` as the kernel resolves it: its nearest existing ancestor through
 * `realpath`, the rest joined on, so a state root not made yet still matches. */
export function resolved_path(path: string): string {
  const absolute = resolve(path);
  if (existsSync(absolute)) return realpathSync(absolute);
  const parent = dirname(absolute);
  if (parent === absolute) return absolute;
  return join(resolved_path(parent), basename(absolute));
}

/** A Scheme string literal for the profile. */
function sbpl_string(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Every directory above `path`, nearest first, up to and including `/`. */
function ancestors(path: string): string[] {
  const above: string[] = [];
  let dir = dirname(path);
  for (;;) {
    above.push(dir);
    const parent = dirname(dir);
    if (parent === dir) return above;
    dir = parent;
  }
}

/** The Seatbelt profile that allows everything but each `deny` path: nothing
 * beneath one is read, written or executed, and no directory above one is
 * written (renamed, removed, or touched), while its other entries stay free. */
export function seatbelt_profile(deny: readonly string[]): string {
  if (deny.length === 0) throw config_error('a Seatbelt profile needs at least one path to deny');
  const roots = [...new Set(deny.flatMap((path) => [resolve(path), resolved_path(path)]))];
  const above = [...new Set(roots.flatMap(ancestors))];
  return [
    '(version 1)',
    '(allow default)',
    `(deny file-read* file-write* process-exec* ${roots.map((root) => `(subpath ${sbpl_string(root)})`).join(' ')})`,
    `(deny file-write* ${above.map((dir) => `(literal ${sbpl_string(dir)})`).join(' ')})`,
  ].join('\n');
}

/** The argv that starts `file args…` under the profile denying each `deny`
 * path. */
export function seatbelt_argv(
  deny: readonly string[],
  file: string,
  args: readonly string[],
): { file: string; args: string[] } {
  return { file: SANDBOX_EXEC, args: ['-p', seatbelt_profile(deny), file, ...args] };
}

/** What the probe of the host's Seatbelt found. */
export type SeatbeltProbe = { ok: true } | { ok: false; reason: string };

/** Exit codes the probe's shell uses to say which half failed. */
const PROBE_NO_WORKSPACE = 3;
const PROBE_STATE_READ = 4;

/** Under the profile the check will run under, list the workspace (which the
 * check needs) and try the state root (which it must not reach). */
export function probe_seatbelt(reach: { deny: readonly string[]; workspace: string }): SeatbeltProbe {
  const [state] = reach.deny;
  if (state === undefined) return { ok: false, reason: 'no path to deny was named' };
  // The state root first, then each root denied beside it: none may list.
  const script =
    `ls -A "$1" > /dev/null || exit ${String(PROBE_NO_WORKSPACE)}; shift; ` +
    `for denied in "$@"; do ls -A "$denied" > /dev/null 2>&1 && exit ${String(PROBE_STATE_READ)}; done; exit 0`;
  const launch = seatbelt_argv(reach.deny, '/bin/sh', ['-c', script, 'sh', reach.workspace, ...reach.deny]);
  const tried = spawnSync(launch.file, launch.args, { env: command_env(process.env), encoding: 'utf8' });
  if (tried.error !== undefined) {
    return { ok: false, reason: `${SANDBOX_EXEC} could not be started: ${tried.error.message}` };
  }
  if (tried.status === 0) return { ok: true };
  if (tried.status === PROBE_NO_WORKSPACE) {
    return { ok: false, reason: `a check under the profile can't read the workspace ${reach.workspace}` };
  }
  if (tried.status === PROBE_STATE_READ) {
    const which = reach.deny.length === 1 ? `the state root ${state}` : `one of ${reach.deny.join(', ')}`;
    return { ok: false, reason: `a check under the profile could still list ${which}` };
  }
  const said = `${tried.stderr}${tried.stdout}`.trim();
  return {
    ok: false,
    reason: said === '' ? `${SANDBOX_EXEC} exited ${String(tried.status)}` : `${SANDBOX_EXEC} said: ${said}`,
  };
}

/** Refuse a full run whose gate check can't be held out of the state root,
 * by name, with exit 5: `how` names the confinement this host needs, and
 * `reason` why it doesn't hold here. */
export function refuse_unconfined_check(how: string, reason: string): never {
  throw config_error(
    "--verify always runs the gate check with the state root out of reach, since the check runs the builder's " +
      `code and its output reaches the next builder, and here that needs ${how}, which doesn't hold: ${reason}. ` +
      'Run on macOS or on a Linux kernel with Landlock, or run without --verify always',
  );
}

/** Why a platform with neither Seatbelt nor Landlock can't take a full run. */
export function unconfined_check_reason(platform: NodeJS.Platform): string {
  return (
    `--verify always runs the gate check with the state root out of reach, and volley can hold it only on ` +
    `macOS (sandbox-exec) or Linux (Landlock), not on ${platform}. Run without --verify always`
  );
}
