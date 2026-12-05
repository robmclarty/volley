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
import { config_error, denied_roots } from './types.js';
import type { ResolvedConfig } from './types.js';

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

/** Where a builder's shell on the host may write beyond its build root: the
 * system's scratch space, the devices a shell writes to, and the caches the
 * tools a build runs keep under the home directory. */
function builder_write_roots(): string[] {
  // Nothing under the home directory: a cache or a package store there is
  // read later by processes nothing holds, so a builder that could write
  // one could plant what they run.
  return ['/private/tmp', '/private/var/folders', '/dev'];
}

/** A build root's git directory, which the shell never writes: not its
 * config, hooks or attributes, nor anything else in it. volley runs git
 * there on the host, unheld, after every build, and git runs what a config,
 * a filter, a diff driver or a hook names, so a builder that could write
 * any of it would be run outside the sandbox on volley's next `git add`. A
 * worktree's own git directory sits under the workspace's, which is a write
 * root too, so it is covered the same way. The shell can still read the
 * repository: `git status`, `diff` and `log` work, and `add`, `stash` and
 * `commit` do not, which a builder is told not to do in any case. */
function git_exec_paths(root: string): { subpaths: string[]; literals: string[] } {
  // The literal too, so `.git` can't be renamed aside and another put in its place.
  return { subpaths: [join(root, '.git')], literals: [join(root, '.git')] };
}

/** The programs that ask another process, outside the sandbox, to run
 * something: a launch agent, an app, a script in another app. */
const HANDOFF_PROGRAMS = ['/bin/launchctl', '/usr/bin/open', '/usr/bin/osascript'];

/** The services those programs speak to, so a copy of one made in the build
 * root gets no further: Launch Services, which starts apps and opens files. */
const HANDOFF_SERVICES = [
  'com.apple.coreservices.launchservicesd',
  'com.apple.lsd.mapdb',
  'com.apple.lsd.open',
  'com.apple.coreservices.quarantine-resolver',
];

/** What under the home directory a builder's shell never reads: where
 * credentials and other sessions' transcripts are kept. */
function builder_secret_roots(home: string): string[] {
  return ['.ssh', '.aws', '.gnupg', '.claude', '.config/gh', '.netrc', '.docker'].map((name) => join(home, name));
}

/**
 * The Seatbelt profile a local builder's shell runs under on a macOS host
 * (D17 (host-builder-held)). The gate check's profile, and tighter: nothing
 * beneath a `deny` path is read, written or executed, as there; nothing is
 * written outside the build roots and the system's scratch space, nor
 * anywhere in a build root's git directory; the places credentials are kept are
 * not read; and it sends no Apple event and starts none of the programs
 * that hand work to a process outside. Reads are otherwise open, since a
 * build's tools live all over a machine: a caller that needs another
 * checkout kept from the builder names it as a sealed root.
 *
 * It starts from `(allow default)`, so it is a fence for a model that
 * wanders, not a wall against code written to get out: other Mach services
 * are still reachable, the scratch space is shared with the user's other
 * processes, and the network is open.
 *
 * It is what lets a run seat `claude_cli`, which runs only on the host,
 * beside a local builder, which was held only in the container: on its
 * first run unheld, a qwen builder ran commands 43 times in another
 * checkout its prompt named.
 */
export function builder_seatbelt_profile(input: { deny: readonly string[]; write: readonly string[]; home: string }): string {
  const both = (paths: readonly string[]): string[] => [...new Set(paths.flatMap((path) => [resolve(path), resolved_path(path)]))];
  const subpaths = (paths: readonly string[]): string => paths.map((path) => `(subpath ${sbpl_string(path)})`).join(' ');
  const literals = (paths: readonly string[]): string => paths.map((path) => `(literal ${sbpl_string(path)})`).join(' ');
  const denied = both([...input.deny, ...builder_secret_roots(input.home)]);
  const above = [...new Set(both(input.deny).flatMap(ancestors))];
  const git = input.write.map(git_exec_paths);
  return [
    '(version 1)',
    '(allow default)',
    // Later rules win: every write is refused, then the build's own places allowed.
    '(deny file-write*)',
    `(allow file-write* ${subpaths(both([...input.write, ...builder_write_roots()]))})`,
    `(deny file-write* ${subpaths(both(git.flatMap((paths) => paths.subpaths)))} ${literals(both(git.flatMap((paths) => paths.literals)))})`,
    `(deny file-read* file-write* process-exec* ${subpaths(denied)})`,
    `(deny file-write* ${literals(above)})`,
    '(deny appleevent-send)',
    `(deny process-exec* ${literals(HANDOFF_PROGRAMS)})`,
    `(deny mach-lookup ${HANDOFF_SERVICES.map((name) => `(global-name ${sbpl_string(name)})`).join(' ')})`,
  ].join('\n');
}

/** The Seatbelt profile a builder's shell takes on this host, or null for
 * the shell it has always had: a full run's builder off `claude_cli`, on
 * macOS, outside the container. Its build root and the workspace are where
 * it writes; the state root and each sealed root are out of reach. */
export function host_builder_seatbelt(
  config: Pick<ResolvedConfig, 'mode' | 'verify' | 'builder_provider' | 'state_dir' | 'sealed_roots' | 'workspace'>,
  build_root: string,
  host: { contained: boolean; platform: NodeJS.Platform; home: string },
): { seatbelt: string } | null {
  if (config.mode !== 'run' || config.verify !== 'always' || config.builder_provider === 'claude_cli') return null;
  if (host.contained || host.platform !== 'darwin') return null;
  const deny = denied_roots(config);
  if (deny.length === 0) return null;
  return { seatbelt: builder_seatbelt_profile({ deny, write: [build_root, config.workspace], home: host.home }) };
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
