/**
 * Docker sandbox invocation spec: the hardened
 * `docker run` argv that launches the *whole* volley builder inside one
 * container. volley no longer orchestrates the container — instead
 * the operator/example runs `docker run <these flags> <image> <volley args>` and
 * volley detects it is already contained. The create/`exec`/reap/teardown
 * lifecycle and the `docker exec` bash executor were retired; what
 * remains here is the *spec* — pure, daemon-free flag-builders the blessed
 * examples and a parent harness render into the `docker run` line,
 * unit-testable without a daemon.
 *
 * Inside that container volley's `bash` is the local `host_bash_executor`
 * (`spawnSync`, now running in-container), its file tools write straight to the
 * bind-mounted worktree at `/workspace`, and its model client reaches the host
 * LLM endpoint across the boundary at `host.docker.internal` (the allowlist
 * target; see the `VOLLEY_MODEL_HOST` crossing in `src/engine.ts`).
 *
 * Hardening: non-root as the worktree owner, cap-drop-all,
 * no-new-privileges, default seccomp, tini as PID 1 (`--init`), memory/cpu/pids
 * caps, a read-only rootfs with tmpfs for the few writable paths, and, when the
 * caller names one, the pnpm store on a named volume. Never `--privileged`,
 * never `--user 0`. volley's Node process reaps its own bash children
 * in-container, so the old reap-between-`exec` rider falls away.
 */
import { join, resolve } from 'node:path';
import { config_error } from './types.js';
import { default_state_root, RUN_ID_PATTERN } from './workspace.js';

/** The in-container mount point for the bind-mounted worktree; matches the
 * `Dockerfile`'s `WORKDIR`, so a workspace-relative path resolves against the
 * same tree volley's file tools write. */
export const SANDBOX_WORKDIR = '/workspace';

/** The container user's home; matches the `Dockerfile`'s `node` user. `HOME` is
 * pinned here (a numeric `--user` has no `/etc/passwd` entry, so `~` is
 * otherwise unset) and its `.cache` is a tmpfs so the read-only rootfs does not
 * brick tools that scribble there. */
const SANDBOX_HOME = '/home/node';

/** The image's `XDG_STATE_HOME` (`Dockerfile` `ENV`): a top-level path of its
 * own, so the Landlock ruleset a confined builder shell runs under can leave
 * the state root out and cost nothing but `ls /` (D55
 * (landlock-in-container)). */
const SANDBOX_STATE_HOME = '/state';

/** Where volley inside the container keeps each run's state when no
 * `--state-dir` names a root: the default root under the image's
 * `XDG_STATE_HOME`. `sandbox_run_args`'s `run_state` binds one run's host
 * directory at that run's directory under it, so the state outlives the `--rm`
 * container, over a private tmpfs at the root itself, where a full run's
 * hidden-test copies are made. Exported so a harness can map a contained
 * run's `run_state_dir` back to the directory it mounted. */
export const SANDBOX_STATE_ROOT = default_state_root({ XDG_STATE_HOME: SANDBOX_STATE_HOME }, SANDBOX_HOME);

/** Named volume for the pnpm store: survives the read-only rootfs and
 * persists the content-addressed store across runs. (Making a `--user`-mapped,
 * non-1000 uid writable to a fresh volume is a footgun handled where pnpm
 * actually runs — the blessed examples — not here.) `sandbox_invocation` mounts
 * it; a bare `sandbox_run_args` caller chooses whether to. */
export const SANDBOX_STORE_VOLUME = 'volley-pnpm-store';

/** The host spelling of the Docker gateway (Linux-portable; Docker Desktop
 * already provides it). It is both the `--add-host` target for the allowlist
 * bridge and the value the example injects as `VOLLEY_MODEL_HOST` so the
 * in-container model client crosses to the host LLM endpoint (see
 * `seat_base_url` in `src/engine.ts`). */
export const HOST_GATEWAY_HOST = 'host.docker.internal';

/** Canonical identity of the allowlist bridge the examples create (`docker
 * network create --subnet <SANDBOX_NETWORK_SUBNET> <SANDBOX_NETWORK_NAME>`) and
 * the host `DOCKER-USER` rules scope to. Exported so the blessed examples
 * share one spelling of the invocation spec. */
export const SANDBOX_NETWORK_NAME = 'volley-sandbox-net';
export const SANDBOX_NETWORK_SUBNET = '172.31.99.0/24';

/**
 * The container's egress posture. Under whole-process containment
 * the model client and the `fetch` tool run inside the container, so its
 * legitimate egress is the package registry for `pnpm install` plus the host LLM
 * endpoint the model client reaches via host-gateway.
 *
 * - `'none'` — `--network none`: no interface at all, a complete L3 egress deny.
 *   The default-deny default; it fits a genuinely offline run where the model and
 *   deps are already in-container (a host-run model is unreachable under `none`).
 *   With the whole process in-container, `fetch` has no route either, so it
 *   degrades cleanly to a returned error result and the run continues.
 * - `'allowlist'` — the container sits on volley's dedicated user-defined bridge
 *   with `host.docker.internal:host-gateway`, collapsing the allowlist targets
 *   (the package registry, and the host LLM endpoint the in-container model
 *   client now reaches) onto the host gateway. The L3/L4 default-DROP that
 *   makes the bridge a true allowlist is the host-applied, subnet-scoped
 *   `DOCKER-USER` rule the operator installs (volley never installs it — that
 *   chain is root and host-global, and on Docker Desktop lives inside a VM). The
 *   always-on tool-level SSRF deny-list is the second, in-process defense-in-depth
 *   layer. Host hardening, run once as root on a Linux host, scoped to volley's
 *   subnet so it never touches other containers (insert ahead of the chain's
 *   terminating RETURN, in order):
 *     iptables -I DOCKER-USER -s 172.31.99.0/24 -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
 *     iptables -I DOCKER-USER -s 172.31.99.0/24 -d <host-gateway-ip> -j ACCEPT   # collapsed allowlist
 *     iptables -I DOCKER-USER -s 172.31.99.0/24 -p udp --dport 53 -j ACCEPT      # DNS
 *     iptables -I DOCKER-USER -s 172.31.99.0/24 -j DROP                          # default-deny the rest
 */
export type SandboxNetwork = 'none' | 'allowlist';

/**
 * The network-related `docker run` args for a posture, pure and exported
 * so the policy is unit-testable without a daemon. `'none'` denies all egress
 * (`--network none`); `'allowlist'` attaches the dedicated user-defined bridge and
 * collapses the allowlist targets onto the host gateway (`host.docker.internal`,
 * the Linux-portable spelling — harmless where Docker Desktop already provides it).
 */
export function network_run_args(network: SandboxNetwork, network_name: string): string[] {
  if (network === 'none') return ['--network', 'none'];
  return ['--network', network_name, '--add-host', `${HOST_GATEWAY_HOST}:host-gateway`];
}

/**
 * The hardened `docker run` argv that launches volley inside its container.
 * Pure and exported so the flag set is unit-testable without a
 * daemon and the blessed examples and a parent harness can render it.
 *
 * A one-shot, foreground `--rm` container — the whole run *is* this
 * container (an earlier design ran a detached `-d … sleep infinity` daemon volley
 * `exec`'d against), so `--rm` cleans it up when volley exits. `command`
 * appends the container command (the volley args); omit it to use the image's
 * `volley` entrypoint. `env` injects `-e KEY=VALUE` pairs (the `VOLLEY_MODEL_HOST`
 * crossing). `labels` adds `--label KEY=VALUE` pairs, so a caller that owns the
 * container's lifecycle can find and reap it by label. `entrypoint` overrides
 * the image entrypoint (the opt-in real-docker isolation test runs a raw `sh`
 * this way).
 *
 * `run_state` binds the run's own state directory on the host,
 * `<root>/<run_id>/`, at `<SANDBOX_STATE_ROOT>/<run_id>/`, where volley inside
 * keeps that run's state when no `--state-dir` names a root, so it outlives the
 * container at the path a run on the host would use. Only the one directory
 * is mounted, never the root: the builder inside runs arbitrary commands, so
 * it can rewrite its own run's state but can't read another run's trajectory
 * or plant a check in another run's config. Its own run's state is still the
 * builder's to rewrite, config.json included, so a host-side resume refuses
 * that config, which volley signs only outside the sandbox (`./trust.ts`), and
 * a directory holding a symlink: resume a contained run inside the container,
 * with the same mount. Create the
 * directory on the host first, empty (Docker on Linux makes a missing bind
 * source owned by root, which the container's user can't write), and pass the
 * same id to volley as `--run-id`. Keep it outside `build_root`, so the check
 * never reads it, and pass no `XDG_STATE_HOME` in `env`, which would move the
 * root off the mount (the image sets it to `SANDBOX_STATE_HOME`). Omit it and no state is mounted: a contained run keeping
 * its state under the default root then stops before spending (exit 5),
 * since the read-only root filesystem leaves it nowhere to write.
 *
 * `store_volume` mounts the named volume as the pnpm store; omit it and no store
 * is mounted. A store is shared by every run that mounts it, so a caller that
 * installs dependencies in a separate container first can keep the builder's
 * container off it, and no builder can leave files in a store a later install
 * trusts.
 *
 * Never emits `--privileged` and refuses `--user 0`: volley must not hand
 * the sandbox root or full capabilities. Everything writable under the
 * `--read-only` rootfs is an explicit tmpfs or volume; the bind-mounted worktree
 * and, when one is named, the state root are the host-visible write paths.
 */
export function sandbox_run_args(options: {
  image: string;
  build_root: string;
  uid: number | null;
  gid: number | null;
  run_state?: { root: string; run_id: string } | null;
  store_volume?: string | null;
  network: SandboxNetwork;
  network_name: string;
  name?: string | null;
  env?: ReadonlyArray<readonly [string, string]>;
  labels?: ReadonlyArray<readonly [string, string]>;
  entrypoint?: string | null;
  command?: ReadonlyArray<string>;
  /** Bind the build root read-only: a container that only reads the build,
   * the host half's seat and hidden-test containers (D57 (fallback-on-a-mac)). */
  build_read_only?: boolean;
  /** More binds, each `source` on the host at `target` inside, read-only when
   * it says so: the host half's handoff folders. */
  mounts?: ReadonlyArray<SandboxMount>;
  /** More private tmpfs mounts, each a `--tmpfs` value. */
  tmpfs?: ReadonlyArray<string>;
}): string[] {
  if (options.uid === 0) {
    throw config_error('refusing to start the builder sandbox as root (uid 0)');
  }
  const user =
    options.uid !== null && options.gid !== null
      ? ['--user', `${String(options.uid)}:${String(options.gid)}`]
      : [];
  const name =
    options.name !== undefined && options.name !== null ? ['--name', options.name] : [];
  const entrypoint =
    options.entrypoint !== undefined && options.entrypoint !== null
      ? ['--entrypoint', options.entrypoint]
      : [];
  const env = (options.env ?? []).flatMap(([key, value]) => ['-e', `${key}=${value}`]);
  const labels = (options.labels ?? []).flatMap(([key, value]) => ['--label', `${key}=${value}`]);
  // The run's own directory, over a private tmpfs for the rest of the state
  // root: the full run's hidden-test copies sit there, and leave with the
  // container.
  const state =
    options.run_state !== undefined && options.run_state !== null
      ? ['--tmpfs', state_root_tmpfs(options.uid, options.gid), '-v', run_state_mount(options.run_state)]
      : [];
  const store =
    options.store_volume !== undefined && options.store_volume !== null
      ? ['-v', `${options.store_volume}:${SANDBOX_HOME}/.local/share/pnpm/store`]
      : [];
  const mounts = (options.mounts ?? []).flatMap((mount) => [
    '-v',
    `${resolve(mount.source)}:${mount.target}${mount.read_only === true ? ':ro' : ''}`,
  ]);
  const tmpfs = (options.tmpfs ?? []).flatMap((value) => ['--tmpfs', value]);
  return [
    'run',
    // One-shot, foreground container: the whole run *is* this container, so
    // remove it when volley exits.
    '--rm',
    ...name,
    ...labels,
    ...user,
    // Network policy: default-deny egress. `'none'` gives the container
    // no interface; `'allowlist'` puts it on the user-defined bridge and collapses
    // the allowlist targets onto the host gateway.
    ...network_run_args(options.network, options.network_name),
    // Resource caps: contain a runaway / fork-bomb / OOM without starving
    // pnpm/tsc (pids 1024, not 100; nofile high enough for esbuild/watchers).
    '--memory=4g',
    '--memory-swap=4g',
    '--memory-swappiness=0',
    '--cpus=2',
    '--pids-limit=1024',
    '--ulimit',
    'nofile=8192:16384',
    '--ulimit',
    'core=0',
    // Privilege caps: drop every capability, forbid privilege
    // escalation, keep the default seccomp profile, and run tini (PID 1) to reap
    // zombies. Never `--privileged`.
    '--cap-drop=ALL',
    '--security-opt',
    'no-new-privileges',
    '--init',
    // Read-only rootfs with tmpfs for the few writable paths the toolchain
    // needs; a pnpm store, when mounted, persists on a named volume.
    '--read-only',
    '--tmpfs',
    '/tmp',
    '--tmpfs',
    '/run',
    '--tmpfs',
    `${SANDBOX_HOME}/.cache`,
    '-e',
    `HOME=${SANDBOX_HOME}`,
    ...env,
    // The bind-mounted worktree (writable — a bind mount is exempt from
    // `--read-only`) and, when one is named, the state root and the
    // persistent pnpm store.
    ...tmpfs,
    '-v',
    `${resolve(options.build_root)}:${SANDBOX_WORKDIR}${options.build_read_only === true ? ':ro' : ''}`,
    ...state,
    ...store,
    ...mounts,
    '-w',
    SANDBOX_WORKDIR,
    ...entrypoint,
    options.image,
    ...(options.command ?? []),
  ];
}

/** One more bind for a container: a host path, where it lands inside, and
 * whether the container may only read it. */
export type SandboxMount = { source: string; target: string; read_only?: boolean };

/** The `--tmpfs` value for the state root: executable, since a hidden test
 * runs in a copy there, and private to the container's user when one is
 * named. Docker makes the directories above a nested mount as root, so the
 * tmpfs is the root itself, which the user can write. */
function state_root_tmpfs(uid: number | null, gid: number | null): string {
  const owner = uid !== null && gid !== null ? `,uid=${String(uid)},gid=${String(gid)},mode=0700` : '';
  return `${SANDBOX_STATE_ROOT}:exec${owner}`;
}

/** The `-v` value for one run's state directory. The run id becomes a path on
 * both sides, so it is held to volley's own `--run-id` rule, which keeps it to
 * one directory name. */
function run_state_mount(run_state: { root: string; run_id: string }): string {
  if (!RUN_ID_PATTERN.test(run_state.run_id)) {
    throw config_error(
      `run_state.run_id must be letters, digits, '-', and '_', starting with a letter or digit; got: ${run_state.run_id}`,
    );
  }
  return `${join(resolve(run_state.root), run_state.run_id)}:${SANDBOX_STATE_ROOT}/${run_state.run_id}`;
}

/**
 * The small helper that surfaces the full invocation spec: compose the
 * hardened `docker run` argv with the canonical bridge + pnpm store, the run's
 * own host state directory mounted where volley inside keeps it, and, when
 * crossing to a host-run model (the `'allowlist'` posture), the
 * `VOLLEY_MODEL_HOST` env the base-url normalizer consumes (engine.ts). The
 * operator/example runs this (`format_docker_run` renders it as a copy-paste
 * shell line); volley detects it is contained rather than running it itself.
 */
export function sandbox_invocation(options: {
  image: string;
  build_root: string;
  /** The run's host state directory, `<root>/<run_id>/` (`run_state` on
   * `sandbox_run_args`), usually under the host's `default_state_root`;
   * `command` must pass the same `--run-id`. */
  run_state: { root: string; run_id: string };
  uid: number | null;
  gid: number | null;
  network: SandboxNetwork;
  command: ReadonlyArray<string>;
  name?: string | null;
  /** The host the in-container model client crosses to (e.g. `HOST_GATEWAY_HOST`)
   * — injected as `VOLLEY_MODEL_HOST`; omit for a fully-offline `'none'` run. */
  model_host?: string;
}): string[] {
  const env: ReadonlyArray<readonly [string, string]> =
    options.model_host !== undefined && options.model_host !== ''
      ? [['VOLLEY_MODEL_HOST', options.model_host]]
      : [];
  return sandbox_run_args({
    image: options.image,
    build_root: options.build_root,
    run_state: options.run_state,
    name: options.name ?? null,
    uid: options.uid,
    gid: options.gid,
    store_volume: SANDBOX_STORE_VOLUME,
    network: options.network,
    network_name: SANDBOX_NETWORK_NAME,
    env,
    command: options.command,
  });
}

/** Render a docker argv as a copy-pasteable shell line for the examples.
 * Minimal POSIX quoting: single-quote any token with whitespace or
 * shell-special characters. */
export function format_docker_run(run_args: ReadonlyArray<string>): string {
  return ['docker', ...run_args].map(quote_shell_token).join(' ');
}

function quote_shell_token(token: string): string {
  if (token.length > 0 && /^[A-Za-z0-9_./:=@-]+$/.test(token)) return token;
  return `'${token.replace(/'/g, `'\\''`)}'`;
}
