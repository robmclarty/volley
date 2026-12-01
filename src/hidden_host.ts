/**
 * D55 (landlock-in-container)'s fallback, the hidden tests held on the host
 * (D57 (fallback-on-a-mac)). Docker Desktop's macOS file share refuses every
 * path under Landlock, so on a Mac the builder's shell in its container can't
 * be held out of the state root, and a hidden test kept there would be in its
 * reach. Here no hidden test, its path or its output ever enters the
 * builder's container: a host half keeps them, and the two sides hand off
 * through two folders.
 *
 * - **The host half** is `volley contain`, on the host. It launches the
 *   builder's container with the run's own state mounted as today, a
 *   `requests` folder it may write and a `replies` folder it may only read,
 *   then answers what the run inside asks for until the container exits, and
 *   exits as it does.
 * - **The tests.** The builder's container drafts the contract as today. Its
 *   `tests` step then asks the host half for the red-first tests, by the
 *   contract's items. The host half runs the tester and the seed check in a
 *   seat container of its own, over the build root mounted read-only, splits
 *   off the hidden share by a fresh seed (D44 (share-rounds-down)), keeps it
 *   in a folder of its own, and replies with the visible tests whole, the
 *   rejected ones, and of each hidden test its item's id and text alone. The
 *   run inside places and locks the visible ones as it always has.
 * - **The hidden run.** After a green gate the run inside asks for the hidden
 *   run, naming its iteration and a fingerprint of the build. The host half
 *   runs each hidden test alone in a hardened container of its own, with no
 *   network, the build mounted read-only and a private copy of it to run in,
 *   keeps every output in its own archive, and replies with the counts and
 *   each item's outcome. The fingerprint is taken on both sides, and before
 *   and after the tests on the host's, so a reply about any other build is
 *   refused rather than counted.
 *
 * The builder can write the `requests` folder, so the host half reads each
 * request as untrusted: one tests request a run, and hidden runs only for an
 * iteration after the last it answered. A forged request can cost the run
 * its verdict, never buy a builder more than a failed item's id. A workspace
 * on a native Linux mount keeps step 48's Landlock path, with no host half.
 */
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, posix, relative, resolve, sep } from 'node:path';
import { filesystem_logger } from 'fascicle/adapters';
import { run, step } from 'fascicle';
import { z } from 'zod';
import { run_keep_out, with_build_copy } from './build_copy.js';
import { detect_containment } from './containment.js';
import { contract_item_schema } from './contract/schema.js';
import { phase_record } from './cost.js';
import { command_env, create_volley_engine } from './engine.js';
import {
  archive_hidden_run,
  DEFAULT_HIDDEN_SHARE,
  HIDDEN_FILE,
  hide_tests,
  kept_hidden_files,
  new_hidden_seed,
  outcome_of,
  split_hidden,
  write_hidden_files,
} from './hidden_tests.js';
import type { HiddenTestRun } from './hidden_tests.js';
import { run_red_first_tester, tester_model } from './tester/run.js';
import type { RedFirstDeps } from './tester/run.js';
import { check_on_seed } from './tester/seed_check.js';
import {
  HOST_GATEWAY_HOST,
  SANDBOX_NETWORK_NAME,
  SANDBOX_STORE_VOLUME,
  SANDBOX_WORKDIR,
  sandbox_run_args,
} from './sandbox.js';
import { SANDBOX_STATE_ROOT } from './sandbox.js';
import type { SandboxNetwork } from './sandbox.js';
import type { Renderer } from './render/renderer.js';
import { config_error } from './types.js';
import type {
  AcceptedTest,
  ContractItem,
  HiddenOutcome,
  HiddenRun,
  HiddenShare,
  LoopState,
  PhaseRecord,
  RejectedTest,
  ResolvedConfig,
} from './types.js';
import { RUN_ID_PATTERN, write_atomic } from './workspace.js';
import { build_root, linked_modules, linked_modules_env } from './worktree.js';

/** Which part of the host half's run a container is: the builder's, the
 * seat that writes the tests, or one hidden test. Set by `volley contain` on
 * each container it starts, and read only inside one. */
export const HIDDEN_HOST_ENV = 'VOLLEY_HIDDEN_HOST';

/** Where the handoff folders are inside a container: `/handoff` unless a
 * test says. */
export const HANDOFF_DIR_ENV = 'VOLLEY_HANDOFF_DIR';
const HANDOFF_ROOT = '/handoff';

export type HiddenHostRole = 'builder' | 'seat' | 'test';

const ROLES: ReadonlySet<string> = new Set(['builder', 'seat', 'test']);

/** The part of a host half's run this process is, or null for a run with no
 * host half: on the host, or in a container a person started by hand. A
 * value volley doesn't know is refused, never read as none. */
export function hidden_host_role(env: Readonly<Record<string, string | undefined>>): HiddenHostRole | null {
  const value = env[HIDDEN_HOST_ENV];
  if (value === undefined || value === '' || !detect_containment(env)) return null;
  if (!ROLES.has(value)) {
    throw config_error(`${HIDDEN_HOST_ENV} is builder, seat or test, as volley contain sets it; got: ${value}`);
  }
  return value as HiddenHostRole;
}

/** Whether this process is the builder's container of a host half's run. */
export function hidden_tests_on_host(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return hidden_host_role(env) === 'builder';
}

function handoff_dir(env: Readonly<Record<string, string | undefined>>): string {
  const value = env[HANDOFF_DIR_ENV];
  return value === undefined || value === '' ? HANDOFF_ROOT : value;
}

/** The builder's container's two handoff folders: where it asks, and where
 * the host half answers. */
function handoff_folders(env: Readonly<Record<string, string | undefined>> = process.env): {
  requests: string;
  replies: string;
} {
  const root = handoff_dir(env);
  return { requests: join(root, 'requests'), replies: join(root, 'replies') };
}

/** Refuse a full run in a host half's builder container that has nowhere to
 * ask and be answered, by name, before any spend. */
export function refuse_missing_handoff(env: Readonly<Record<string, string | undefined>>): void {
  const { requests, replies } = handoff_folders(env);
  if (!existsSync(requests) || !existsSync(replies)) {
    throw config_error(
      `${HIDDEN_HOST_ENV}=builder needs the host half's handoff folders at ${requests} and ${replies}, ` +
        'and they are not mounted: start the run with volley contain, or without ' +
        HIDDEN_HOST_ENV,
    );
  }
}

/** Refuse to resume, in a host half's builder container, a run whose hidden
 * tests were kept in its own state: there the builder's shell would have them
 * in reach. */
export function refuse_share_in_container(state: Pick<LoopState, 'red_first'>): void {
  const share = state.red_first?.hidden;
  if (share !== undefined && share.held_by !== 'host' && share.tests.length > 0) {
    throw config_error(
      "this run kept its hidden tests in its own state, which the builder's container can read here; " +
        'resume it where it started, under Landlock, or start a new run with volley contain',
    );
  }
}

// ---------------------------------------------------------------------------
// The fingerprint both sides take of the build.

/** Folders a fingerprint passes over: git's, and installed dependencies,
 * which are no build's work and would cost the most to read. */
const UNPRINTED = new Set(['.git', 'node_modules']);

/** A SHA-256 over every file and link under `root`, by its path from there
 * and its content or target, in path order. Both sides of the handoff read
 * the same bytes through the share, so they print the same build alike. */
export function build_fingerprint(root: string): string {
  const hash = createHash('sha256');
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).toSorted()) {
      if (UNPRINTED.has(name)) continue;
      const full = join(dir, name);
      const path = relative(root, full).split(sep).join('/');
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) hash.update(`L ${path}\0${readlinkSync(full)}\0`);
      else if (stat.isDirectory()) walk(full);
      else if (stat.isFile()) hash.update(`F ${path}\0`).update(readFileSync(full)).update('\0');
    }
  };
  walk(root);
  return hash.digest('hex');
}

// ---------------------------------------------------------------------------
// What crosses: the requests the builder's container writes and the replies
// the host half writes.

const tests_request_schema = z.strictObject({
  kind: z.literal('tests'),
  items: z.array(contract_item_schema).min(1),
  share: z.number().min(0).max(1),
});

const hidden_request_schema = z.strictObject({
  kind: z.literal('hidden'),
  iteration: z.number().int().min(1),
  build_root: z.string().min(1),
  linked_modules: z.string().min(1).nullable(),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
});

type TestsRequest = z.infer<typeof tests_request_schema>;
type HiddenRequest = z.infer<typeof hidden_request_schema>;

/** The host half's answer to the tests request: the visible tests whole, the
 * rejected ones, the untested items, the tester's record, and of the hidden
 * share each item's id and text alone. */
export type TestsReply = {
  kind: 'tests';
  visible: AcceptedTest[];
  rejected: RejectedTest[];
  untested: Array<{ item: string; reason: string }>;
  /** The items of every accepted test never seen to fail, hidden or not. */
  guards: string[];
  accepted: number;
  hidden: Array<{ item: string; text: string }>;
  share: number;
  seed: string;
  record: PhaseRecord;
};

/** The host half's answer to a hidden run: the counts and each item's
 * outcome, over the build the fingerprint names. */
type HiddenReply = {
  kind: 'hidden';
  iteration: number;
  fingerprint: string;
  results: HiddenOutcome[];
};

type Reply = TestsReply | HiddenReply | { kind: 'error'; reason: string };

/** The tests request's name in the folders. */
const TESTS_NAME = 'tests.json';

function hidden_name(iteration: number): string {
  return `hidden-${String(iteration).padStart(3, '0')}.json`;
}

/** How often each side looks for the other's file. */
const POLL_MS = 200;

/** How long the run inside waits for the tests: a tester's session. */
const TESTS_WAIT_MS = 90 * 60_000;

/** How long one hidden test may run in its container before it is stopped
 * and fails, as long as it may in a copy (`./hidden_tests.ts`). */
const HIDDEN_TIMEOUT_MS = 5 * 60_000;

/** A hidden test container's start and stop, beside the test's own time. */
const CONTAINER_SLACK_MS = 60_000;

async function pause(ms: number, abort: AbortSignal): Promise<void> {
  await new Promise<void>((done) => {
    const timer = setTimeout(done, ms);
    abort.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        done();
      },
      { once: true },
    );
  });
}

/** Write `name` into the requests folder and wait for the host half's reply
 * of the same name. A reply that says it couldn't answer throws, as does one
 * that never comes. */
async function ask(name: string, body: unknown, wait_ms: number, abort: AbortSignal): Promise<Reply> {
  const { requests, replies } = handoff_folders(process.env);
  const reply_path = join(replies, name);
  write_atomic(join(requests, name), `${JSON.stringify(body)}\n`);
  const until = Date.now() + wait_ms;
  while (!existsSync(reply_path)) {
    if (abort.aborted) throw abort.reason instanceof Error ? abort.reason : new Error('the run was stopped');
    if (Date.now() > until) throw new Error(`the host half never answered ${name} in ${String(Math.round(wait_ms / 60_000))} minutes`);
    await pause(POLL_MS, abort);
  }
  const reply = JSON.parse(readFileSync(reply_path, 'utf8')) as Reply;
  if (reply.kind === 'error') throw new Error(`the host half could not answer ${name}: ${reply.reason}`);
  return reply;
}

/** Ask the host half for the run's red-first tests, by the contract's items. */
export async function request_tests(
  items: readonly ContractItem[],
  share: number,
  abort: AbortSignal,
): Promise<TestsReply> {
  const body: TestsRequest = { kind: 'tests', items: [...items], share };
  const reply = await ask(TESTS_NAME, body, TESTS_WAIT_MS, abort);
  if (reply.kind !== 'tests') throw new Error(`the host half answered the tests with a ${reply.kind} reply`);
  return reply;
}

/** The hidden share the run inside holds of a host half's tests: each item's
 * id and text, no command and no file. */
export function host_held_share(reply: Pick<TestsReply, 'hidden' | 'share' | 'seed'>): HiddenShare {
  return {
    share: reply.share,
    seed: reply.seed,
    tests: reply.hidden.map((test) => ({ item: test.item, text: test.text, command: '', files: [] })),
    archive: 'held by the host half',
    held_by: 'host',
  };
}

/** Ask the host half to run the hidden tests over the build at `build_root`
 * after iteration `iteration`'s green gate, and read its reply against this
 * side's fingerprint of the build. */
export async function request_hidden(
  share: HiddenShare,
  options: { iteration: number; build_root: string; linked_modules: string | null; abort: AbortSignal },
): Promise<HiddenRun> {
  const fingerprint = build_fingerprint(options.build_root);
  const body: HiddenRequest = {
    kind: 'hidden',
    iteration: options.iteration,
    build_root: options.build_root,
    linked_modules: options.linked_modules,
    fingerprint,
  };
  const wait_ms = share.tests.length * (HIDDEN_TIMEOUT_MS + CONTAINER_SLACK_MS) + 2 * CONTAINER_SLACK_MS;
  const reply = await ask(hidden_name(options.iteration), body, wait_ms, options.abort);
  if (reply.kind !== 'hidden' || reply.iteration !== options.iteration) {
    throw new Error(`the host half's reply to iteration ${String(options.iteration)}'s hidden run is for another request`);
  }
  if (reply.fingerprint !== fingerprint) {
    throw new Error(
      `the host half ran the hidden tests over another build than iteration ${String(options.iteration)}'s, ` +
        'so its counts are not this build\'s',
    );
  }
  const asked = new Set(share.tests.map((test) => test.item));
  if (reply.results.length !== asked.size || reply.results.some((result) => !asked.has(result.item))) {
    throw new Error("the host half's hidden run doesn't name the run's hidden items");
  }
  return {
    passed: reply.results.filter((result) => result.passed).length,
    total: reply.results.length,
    failed_items: reply.results.filter((result) => !result.passed).map((result) => result.item),
    results: reply.results,
    log: 'held by the host half',
  };
}

// ---------------------------------------------------------------------------
// Inside the seat container: the tester and the seed check, nothing else.

type SeatEngineFor = RedFirstDeps['engine_for'];

/** What the seat container writes for the host half alone: the tester's
 * record, its notes, and every test the seed check judged. */
type SeatOutput = {
  record: PhaseRecord;
  notes: Array<{ subject: string; reason: string }>;
  accepted: AcceptedTest[];
  rejected: RejectedTest[];
  untested: Array<{ item: string; reason: string }>;
};

/** The seat container's folder inside: its contract in, its tests out. */
function seat_folder(env: Readonly<Record<string, string | undefined>>): string {
  return join(handoff_dir(env), 'seat');
}

/**
 * The seat container's run: the red-first tester's session over a copy of
 * the build root, still the seed, and each test it wrote alone on a copy of
 * the seed, exactly as a full run's `tests` step runs them, written to the
 * seat folder for the host half. No builder runs here, and the host half
 * throws this container away.
 */
export async function run_tests_seat(
  config: ResolvedConfig,
  deps: {
    renderer: Renderer;
    env?: Readonly<Record<string, string | undefined>>;
    /** The tester's engine on its copy; the critic's provider's unless a test says. */
    engine_for?: SeatEngineFor;
    install_signal_handlers?: boolean;
  },
): Promise<number> {
  const env = deps.env ?? process.env;
  const folder = seat_folder(env);
  const asked = tests_request_schema.parse(JSON.parse(readFileSync(join(folder, 'contract.json'), 'utf8')));
  const root = resolve(build_root(config.workspace, config.worktree));
  const copy = {
    seed_root: root,
    linked_modules: linked_modules(config.workspace, config.worktree),
    keep_out: run_keep_out(config, [config.workspace]),
  };
  const check_env = command_env(env, linked_modules_env(config.workspace, config.worktree));
  const seat = step('tests_seat', async (_input: null, ctx): Promise<SeatOutput> => {
    const wrote = await run_red_first_tester(
      {
        ...copy,
        config,
        engine_for:
          deps.engine_for ??
          ((copy_root: string) => {
            const engine = create_volley_engine({
              workspace: copy_root,
              critic_provider: config.critic_provider,
              critic_url: config.critic_url,
            });
            return { engine, dispose: () => engine.dispose() };
          }),
        on_chunk: deps.renderer.tester_chunk,
      },
      { items: asked.items },
      ctx,
    );
    if (!wrote.ok) throw new Error(wrote.reason);
    const { plan, notes, result } = wrote.value;
    const checked = await check_on_seed(plan.tests, { ...copy, env: check_env, abort: ctx.abort });
    return {
      record: phase_record(result, tester_model(config)),
      notes,
      accepted: checked.accepted,
      rejected: checked.rejected,
      untested: plan.untested,
    };
  });
  const output = await run(seat, null, {
    trajectory: filesystem_logger({ output_path: join(folder, 'trajectory.jsonl') }),
    ...(deps.install_signal_handlers !== undefined ? { install_signal_handlers: deps.install_signal_handlers } : {}),
  });
  write_atomic(join(folder, 'tests.json'), `${JSON.stringify(output, null, 2)}\n`);
  return 0;
}

// ---------------------------------------------------------------------------
// Inside a hidden test's container: one test over a copy of the build.

/** A hidden test's container's spec, in its read-only folder beside the
 * test's files. */
type TestSpec = {
  build_root: string;
  linked_modules: string | null;
  command: string;
  files: Array<{ path: string; name: string }>;
};

/** The exit a hidden test's container gives when no copy could be made or
 * its files written: docker's own code for a failure of its own, so a
 * container that never ran its test reads one way. */
export const EXIT_HIDDEN_HARNESS = 125;

/** Where a hidden test's copy is made inside its container: a private,
 * executable tmpfs. */
const COPY_ROOT = '/copy';

/**
 * A hidden test's container's run (`volley hidden-test`): copy the build,
 * write the test's files over it, and run its command there, its output on
 * this container's own, exiting as the command does. The host half reads
 * the exit, and the output stays with it.
 */
export async function run_hidden_test_inside(env: Readonly<Record<string, string | undefined>> = process.env): Promise<number> {
  if (hidden_host_role(env) !== 'test') {
    throw config_error('volley hidden-test runs only in the container volley contain starts for one hidden test');
  }
  const folder = join(handoff_dir(env), 'test');
  const fail = (why: string): number => {
    process.stderr.write(`volley hidden-test: harness: ${why}\n`);
    return EXIT_HIDDEN_HARNESS;
  };
  let spec: TestSpec;
  try {
    spec = JSON.parse(readFileSync(join(folder, 'spec.json'), 'utf8')) as TestSpec;
  } catch (err) {
    return fail(`the spec could not be read: ${err instanceof Error ? err.message : String(err)}`);
  }
  const files = spec.files.map((file) => ({ path: file.path, content: readFileSync(join(folder, file.name)) }));
  const temp_root = env[HANDOFF_DIR_ENV] === undefined ? COPY_ROOT : join(handoff_dir(env), 'copy');
  mkdirSync(temp_root, { recursive: true });
  // No config reaches this container and no run's state is mounted in it,
  // so its denied roots are the two places one could be: where the image
  // keeps a state root, and this test's own folder (D27
  // (copies-keep-out-denied-roots)).
  const keep_out = [SANDBOX_STATE_ROOT, folder];
  const ran = await with_build_copy(
    { build_root: spec.build_root, linked_modules: spec.linked_modules, keep_out, temp_root, prefix: 'volley-hidden-' },
    async (copy): Promise<number> => {
      try {
        write_hidden_files(copy.root, files);
      } catch (err) {
        return fail(`its files could not be written over the build: ${err instanceof Error ? err.message : String(err)}`);
      }
      const child = spawnSync('/bin/sh', ['-c', spec.command], { cwd: copy.root, stdio: 'inherit', env: command_env(env) });
      if (child.error !== undefined) return fail(`the command could not start: ${child.error.message}`);
      return child.status ?? 128 + signal_number(child.signal);
    },
  );
  return ran.ok ? ran.value : fail(`no copy of the build could be made: ${ran.reason}`);
}

function signal_number(signal: NodeJS.Signals | null): number {
  const numbers: Record<string, number> = { SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 };
  return signal === null ? 0 : (numbers[signal] ?? 0);
}

// ---------------------------------------------------------------------------
// On the host: `volley contain`.

/** One container the host half starts, and how it waits on it. */
export type ContainerJob = {
  /** The `docker` argv after `docker`. */
  args: string[];
  /** The container's name, which a stop kills by. */
  name: string;
  /** What the container writes: to the host's terminal, or kept for the
   * host half's archive alone. */
  output: 'inherit' | 'stderr' | 'capture';
  timeout_ms?: number;
};

export type ContainerExit = { exit_code: number; output: string; timed_out: boolean };

/** How the host half starts a container and waits for it; docker unless a
 * test says. */
export type ContainerRunner = (job: ContainerJob) => Promise<ContainerExit>;

/** The most of a hidden test's output the host's archive keeps. */
const OUTPUT_TAIL_CHARS = 4_000;

/** Start `docker <args>`, its output where the job says, and stop it by name
 * when it runs past its time. */
/** The containers the host half has running, by name, so a stop of the
 * host half stops them too: a killed `docker run` leaves its container up. */
const live_containers = new Set<string>();

let stop_handlers_set = false;

/** On SIGINT or SIGTERM, kill every container still running, then exit as
 * a stopped run does. */
function stop_containers_on_signal(): void {
  if (stop_handlers_set) return;
  stop_handlers_set = true;
  const stop = (signal: NodeJS.Signals): void => {
    for (const name of live_containers) {
      spawnSync('docker', ['kill', name], { stdio: 'ignore', env: command_env(process.env) });
    }
    process.exit(128 + signal_number(signal));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

const docker_runner: ContainerRunner = (job) =>
  new Promise<ContainerExit>((done) => {
    stop_containers_on_signal();
    live_containers.add(job.name);
    const stdio: Array<'inherit' | 'pipe' | 'ignore'> =
      job.output === 'inherit' ? ['inherit', 'inherit', 'inherit'] : ['ignore', 'pipe', 'pipe'];
    const child: ChildProcess = spawn('docker', job.args, { stdio, env: command_env(process.env) });
    let output = '';
    const keep = (chunk: Buffer): void => {
      if (job.output === 'stderr') process.stderr.write(chunk);
      else output = `${output}${chunk.toString('utf8')}`.slice(-OUTPUT_TAIL_CHARS);
    };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    let timed_out = false;
    const timer =
      job.timeout_ms === undefined
        ? null
        : setTimeout(() => {
            timed_out = true;
            spawn('docker', ['kill', job.name], { stdio: 'ignore', env: command_env(process.env) });
          }, job.timeout_ms);
    child.on('error', (err) => {
      live_containers.delete(job.name);
      if (timer !== null) clearTimeout(timer);
      done({ exit_code: EXIT_HIDDEN_HARNESS, output: `docker could not start: ${err.message}`, timed_out });
    });
    child.on('close', (code, signal) => {
      live_containers.delete(job.name);
      if (timer !== null) clearTimeout(timer);
      done({ exit_code: code ?? 128 + signal_number(signal), output, timed_out });
    });
  });

export type HostHalfOptions = {
  /** The host folder bound at `/workspace` in every container. */
  mount: string;
  image: string;
  /** The host's state root: the run's own folder is `<root>/<run id>`, and
   * the host half's is `<root>/.host-half/<run id>`. */
  state_root: string;
  run_id: string;
  /** The volley args the builder's container runs with; `resume <id>` resumes. */
  volley_args: string[];
  network: SandboxNetwork;
  /** The host the containers' model clients cross to, under `allowlist`. */
  model_host: string | null;
  /** The pnpm store's named volume, mounted in the builder's container. */
  store_volume: string | null;
  uid: number | null;
  gid: number | null;
  runner?: ContainerRunner;
  /** Where volley inside sees the mount; `/workspace` unless a test says. */
  workdir?: string;
  log?: (line: string) => void;
  abort?: AbortSignal;
};

/** The host half's own folders for a run: none is ever mounted into the
 * builder's container but the exchange, and the replies only to read. */
export function host_half_folders(state_root: string, run_id: string): {
  run: string;
  host: string;
  requests: string;
  replies: string;
  seat: string;
  seat_state: string;
  kept: string;
  specs: string;
} {
  const host = join(state_root, '.host-half', run_id);
  return {
    run: join(state_root, run_id),
    host,
    requests: join(host, 'exchange', 'requests'),
    replies: join(host, 'exchange', 'replies'),
    seat: join(host, 'seat'),
    seat_state: join(host, 'seat-state'),
    kept: join(host, 'kept'),
    specs: join(host, 'specs'),
  };
}

/** The volley args with this run's id: a fresh run's take `--run-id`, a
 * resume names its own. */
function with_run_id(args: readonly string[], run_id: string): string[] {
  if (args[0] === 'resume') return [...args];
  if (args.some((arg) => arg === '--run-id' || arg.startsWith('--run-id='))) {
    throw config_error('volley contain names the run with its own --run-id; leave it out of the volley args');
  }
  return [...args, '--run-id', run_id];
}

/** The run id the volley args resume, when they resume one. */
function resumed_run_id(args: readonly string[]): string | null {
  return args[0] === 'resume' && typeof args[1] === 'string' ? args[1] : null;
}

function container_name(run_id: string, part: string): string {
  return `volley-${run_id}-${part}`.slice(0, 120);
}

function network_env(options: HostHalfOptions): Array<readonly [string, string]> {
  return options.network === 'allowlist' && options.model_host !== null ? [['VOLLEY_MODEL_HOST', options.model_host]] : [];
}

/** The builder's container: the run's own state as today, the requests
 * folder to write and the replies folder only to read. */
function builder_container_args(options: HostHalfOptions): string[] {
  const folders = host_half_folders(options.state_root, options.run_id);
  return sandbox_run_args({
    image: options.image,
    build_root: options.mount,
    uid: options.uid,
    gid: options.gid,
    run_state: { root: options.state_root, run_id: options.run_id },
    store_volume: options.store_volume,
    network: options.network,
    network_name: SANDBOX_NETWORK_NAME,
    name: container_name(options.run_id, 'builder'),
    env: [...network_env(options), [HIDDEN_HOST_ENV, 'builder']],
    mounts: [
      { source: folders.requests, target: `${HANDOFF_ROOT}/requests` },
      { source: folders.replies, target: `${HANDOFF_ROOT}/replies`, read_only: true },
    ],
    command: with_run_id(options.volley_args, options.run_id),
  });
}

/** The seat container: the build read-only, a state folder of its own, and
 * the seat folder its contract comes in and its tests go out by. */
function seat_container_args(options: HostHalfOptions): string[] {
  const folders = host_half_folders(options.state_root, options.run_id);
  return sandbox_run_args({
    image: options.image,
    build_root: options.mount,
    build_read_only: true,
    uid: options.uid,
    gid: options.gid,
    run_state: { root: folders.seat_state, run_id: options.run_id },
    network: options.network,
    network_name: SANDBOX_NETWORK_NAME,
    name: container_name(options.run_id, 'seat'),
    env: [...network_env(options), [HIDDEN_HOST_ENV, 'seat']],
    mounts: [{ source: folders.seat, target: `${HANDOFF_ROOT}/seat` }],
    command: with_run_id(options.volley_args, options.run_id),
  });
}

/** One hidden test's container: no network, the build read-only, the test's
 * own folder read-only, and a private executable tmpfs to copy the build
 * into. Nothing it writes outlives it. */
function hidden_test_container_args(options: HostHalfOptions, spec_dir: string, name: string): string[] {
  return sandbox_run_args({
    image: options.image,
    build_root: options.mount,
    build_read_only: true,
    uid: options.uid,
    gid: options.gid,
    network: 'none',
    network_name: SANDBOX_NETWORK_NAME,
    name,
    env: [[HIDDEN_HOST_ENV, 'test']],
    mounts: [{ source: spec_dir, target: `${HANDOFF_ROOT}/test`, read_only: true }],
    tmpfs: [copy_tmpfs(options.uid, options.gid)],
    command: ['hidden-test'],
  });
}

function copy_tmpfs(uid: number | null, gid: number | null): string {
  const owner = uid !== null && gid !== null ? `,uid=${String(uid)},gid=${String(gid)},mode=0700` : '';
  return `${COPY_ROOT}:exec${owner}`;
}

/** The most hidden runs a run can ask for: its rounds from the seed, twice
 * under `--worktree` for the one restart. Read from the budget the host half
 * kept when it wrote the tests, else from the run's config, which volley
 * wrote before any builder ran; none readable gives none. */
function round_budget(folders: { run: string; kept: string }): number {
  const kept = kept_budget(folders);
  if (kept !== null) return kept;
  const config = read_record(join(folders.run, 'config.json'));
  const rounds = config?.['max_iterations'];
  if (typeof rounds !== 'number' || !Number.isInteger(rounds) || rounds < 1) return 0;
  return config?.['worktree'] === true ? 2 * rounds : rounds;
}

function read_record(path: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** The budget the host half kept when it wrote the tests, or null. */
function kept_budget(folders: { kept: string }): number | null {
  const kept = read_record(join(folders.kept, 'budget.json'))?.['hidden_runs'];
  return typeof kept === 'number' && Number.isInteger(kept) && kept >= 0 ? kept : null;
}

function private_dir(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
}

/** Map a path inside the containers' mount to the host's, or null for one
 * outside it. */
function host_path(options: HostHalfOptions, inside: string): string | null {
  const workdir = options.workdir ?? SANDBOX_WORKDIR;
  const rel = posix.relative(workdir, posix.normalize(inside));
  if (rel === '' ) return resolve(options.mount);
  if (rel.startsWith('..') || posix.isAbsolute(rel)) return null;
  return join(resolve(options.mount), ...rel.split('/'));
}

/**
 * The host half's run (`volley contain`): make its folders, start the
 * builder's container, answer its requests until it exits, and exit as it
 * does. Its own notes go to `log`, the host's terminal; nothing of a hidden
 * test goes anywhere but its own folders.
 */
export async function run_host_half(options: HostHalfOptions): Promise<number> {
  if (!RUN_ID_PATTERN.test(options.run_id)) {
    throw config_error(`the run id must be letters, digits, '-', and '_', starting with a letter or digit; got: ${options.run_id}`);
  }
  const runner = options.runner ?? docker_runner;
  const log = options.log ?? ((line: string) => process.stderr.write(`volley contain: ${line}\n`));
  const folders = host_half_folders(options.state_root, options.run_id);
  const resuming = resumed_run_id(options.volley_args) !== null;
  if (!resuming && existsSync(folders.run) && readdirSync(folders.run).length > 0) {
    throw config_error(`run ${options.run_id} already has state at ${folders.run}; pick a fresh run id, or resume it`);
  }
  mkdirSync(folders.run, { recursive: true });
  for (const dir of [folders.host, folders.requests, folders.replies, folders.seat, folders.seat_state, folders.kept, folders.specs]) {
    private_dir(dir);
  }
  mkdirSync(join(folders.seat_state, options.run_id), { recursive: true });
  // A start answers only what this start's container asks: a request or a
  // reply left from an earlier one, which a builder could have written, goes.
  for (const dir of [folders.requests, folders.replies]) {
    for (const name of readdirSync(dir)) rmSync(join(dir, name), { recursive: true, force: true });
  }
  // The containers' user writes the exchange and the run's folder, and may
  // be another uid than this one on Linux; the host half's own folders stay
  // its own.
  log(`the hidden tests stay in ${folders.host}; the builder's container never sees it`);

  const answered = new Set<string>();
  let last_hidden = 0;
  // The hidden runs a run may ask for: one per round it can have, read from
  // its config before any builder runs, and kept on the host. A request the
  // host half takes counts against it however it ends, so a process the
  // builder left behind can't ask over and over.
  let hidden_budget = round_budget(folders);
  let hidden_taken = 0;
  let stopped = false;
  const builder = runner({ args: builder_container_args(options), name: container_name(options.run_id, 'builder'), output: 'inherit' });
  const stop = (): void => {
    stopped = true;
  };
  builder.then(stop, stop);

  const serve = async (): Promise<void> => {
    while (!stopped) {
      for (const name of readdirSync(folders.requests).toSorted()) {
        if (name.startsWith('.') || answered.has(name)) continue;
        answered.add(name);
        const reply = await answer(name);
        if (reply !== null) write_atomic(join(folders.replies, name), `${JSON.stringify(reply)}\n`);
      }
      await pause(POLL_MS, options.abort ?? new AbortController().signal);
    }
  };

  const answer = async (name: string): Promise<Reply | null> => {
    let body: unknown;
    try {
      body = JSON.parse(readFileSync(join(folders.requests, name), 'utf8'));
    } catch {
      log(`ignored ${name}: not a request`);
      return null;
    }
    try {
      if (name === TESTS_NAME) return await answer_tests(tests_request_schema.parse(body));
      const hidden = hidden_request_schema.safeParse(body);
      if (!hidden.success || name !== hidden_name(hidden.data.iteration)) {
        log(`ignored ${name}: not a request volley makes`);
        return null;
      }
      // The kept budget sits where no container reaches, so it is read again.
      hidden_budget = kept_budget(folders) ?? hidden_budget;
      if (hidden_taken >= hidden_budget) {
        log(`ignored ${name}: the run's ${String(hidden_budget)} hidden run(s) are spent`);
        return { kind: 'error', reason: `this run's ${String(hidden_budget)} hidden run(s) are spent` };
      }
      if (hidden.data.iteration <= last_hidden) {
        log(`ignored ${name}: iteration ${String(hidden.data.iteration)}'s hidden run was answered already`);
        return null;
      }
      last_hidden = hidden.data.iteration;
      hidden_taken += 1;
      return await answer_hidden(hidden.data);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      log(`could not answer ${name}: ${reason}`);
      return { kind: 'error', reason };
    }
  };

  const answer_tests = async (request: TestsRequest): Promise<Reply> => {
    if (existsSync(join(folders.kept, HIDDEN_FILE))) {
      throw new Error("this run's tests were written already, and are written once a run");
    }
    // Before any builder has run, the run's config is volley's own.
    hidden_budget = round_budget(folders);
    write_atomic(join(folders.kept, 'budget.json'), `${JSON.stringify({ hidden_runs: hidden_budget })}\n`);
    write_atomic(join(folders.seat, 'contract.json'), `${JSON.stringify(request)}\n`);
    rmSync(join(folders.seat, 'tests.json'), { force: true });
    if (resuming) {
      // A resumed run's seat resolves the run's own config from a copy of
      // its state, which holds nothing hidden yet.
      cpSync(folders.run, join(folders.seat_state, options.run_id), { recursive: true });
    }
    log('the seat container writes the red-first tests');
    const seat = await runner({ args: seat_container_args(options), name: container_name(options.run_id, 'seat'), output: 'stderr' });
    if (seat.exit_code !== 0 || !existsSync(join(folders.seat, 'tests.json'))) {
      throw new Error(`the seat container exited ${String(seat.exit_code)} without the tests`);
    }
    const out = JSON.parse(readFileSync(join(folders.seat, 'tests.json'), 'utf8')) as SeatOutput;
    out.notes.forEach((note) => log(`tester: ${note.subject} ${note.reason}`));
    const choice = { share: request.share, seed: new_hidden_seed() };
    const { visible, hidden } = split_hidden(out.accepted, choice.share, choice.seed);
    const kept = hide_tests(folders.kept, hidden, request.items, choice);
    write_atomic(
      join(folders.kept, 'tests', 'seat.json'),
      `${JSON.stringify({ accepted: out.accepted.map((test) => test.item), hidden: hidden.map((test) => test.item) }, null, 2)}\n`,
    );
    log(`tests: ${String(out.accepted.length)} accepted, ${String(hidden.length)} of them kept here`);
    return {
      kind: 'tests',
      visible,
      rejected: out.rejected,
      untested: out.untested,
      guards: out.accepted.filter((test) => !test.seen_to_fail).map((test) => test.item),
      accepted: out.accepted.length,
      hidden: kept.tests.map((test) => ({ item: test.item, text: test.text })),
      share: kept.share,
      seed: kept.seed,
      record: out.record,
    };
  };

  const answer_hidden = async (request: HiddenRequest): Promise<Reply> => {
    const root = host_path(options, request.build_root);
    if (root === null) throw new Error(`the build root ${request.build_root} is outside the mount`);
    const share_path = join(folders.kept, HIDDEN_FILE);
    if (!existsSync(share_path)) throw new Error('this run has no hidden tests kept here');
    const share = JSON.parse(readFileSync(share_path, 'utf8')) as Omit<HiddenShare, 'archive'>;
    const before = build_fingerprint(root);
    if (before !== request.fingerprint) {
      throw new Error(`iteration ${String(request.iteration)}'s build changed before its hidden run`);
    }
    const runs: HiddenTestRun[] = [];
    for (const [index, test] of share.tests.entries()) {
      const name = container_name(options.run_id, `hidden-${String(request.iteration)}-${String(index + 1)}-${randomBytes(3).toString('hex')}`);
      const spec_dir = join(folders.specs, name);
      private_dir(spec_dir);
      // The containers' user reads the test's folder, which may not be this
      // uid on Linux; it holds only this one test.
      chmodSync(spec_dir, 0o755);
      try {
        const files = kept_hidden_files(folders.kept, test);
        files.forEach((file, at) => writeFileSync(join(spec_dir, `file-${String(at)}`), file.content));
        const spec: TestSpec = {
          build_root: request.build_root,
          linked_modules: request.linked_modules,
          command: test.command,
          files: files.map((file, at) => ({ path: file.path, name: `file-${String(at)}` })),
        };
        writeFileSync(join(spec_dir, 'spec.json'), `${JSON.stringify(spec)}\n`);
        const started = Date.now();
        const ran = await runner({
          args: hidden_test_container_args(options, spec_dir, name),
          name,
          output: 'capture',
          timeout_ms: HIDDEN_TIMEOUT_MS + CONTAINER_SLACK_MS,
        });
        const duration_ms = Date.now() - started;
        if (ran.timed_out) {
          runs.push(outcome_of(test, { kind: 'timed_out', duration_ms }));
        } else if (ran.exit_code === EXIT_HIDDEN_HARNESS) {
          throw new Error(`the container for ${test.item}'s hidden test never ran it`);
        } else {
          runs.push(outcome_of(test, { kind: 'exited', exit_code: ran.exit_code, stdout: ran.output, stderr: '', duration_ms }));
        }
      } finally {
        rmSync(spec_dir, { recursive: true, force: true });
      }
    }
    if (build_fingerprint(root) !== before) {
      throw new Error(`iteration ${String(request.iteration)}'s build changed while its hidden tests ran`);
    }
    const archived = archive_hidden_run(folders.kept, request.iteration, runs);
    log(
      `hidden tests after iteration ${String(request.iteration)}: ${String(archived.passed)} of ${String(archived.total)} passed; ` +
        `output in ${join(folders.kept, archived.log)}`,
    );
    return { kind: 'hidden', iteration: request.iteration, fingerprint: before, results: archived.results };
  };

  const served = serve();
  const exit = await builder;
  stopped = true;
  await served;
  return exit.exit_code;
}

/** The options `volley contain` builds its run from, its defaults filled. */
export function host_half_options(flags: {
  mount: string;
  image: string;
  state_root: string;
  run_id: string | undefined;
  volley_args: string[];
  network: string | undefined;
  model_host: string | undefined;
  store_volume: string | undefined;
}): HostHalfOptions {
  if (!existsSync(flags.mount)) throw config_error(`--mount ${flags.mount} does not exist`);
  if (flags.volley_args.length === 0) {
    throw config_error('volley contain needs the volley args the run starts with, after --');
  }
  const network = flags.network ?? 'allowlist';
  if (network !== 'none' && network !== 'allowlist') {
    throw config_error(`--network is none or allowlist; got: ${network}`);
  }
  const resumed = resumed_run_id(flags.volley_args);
  if (resumed !== null && flags.run_id !== undefined && flags.run_id !== resumed) {
    throw config_error(`--run-id ${flags.run_id} isn't the run the args resume (${resumed})`);
  }
  const run_id = resumed ?? flags.run_id ?? `contain-${new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14)}`;
  return {
    mount: resolve(flags.mount),
    image: flags.image,
    state_root: resolve(flags.state_root),
    run_id,
    volley_args: flags.volley_args,
    network,
    model_host: network === 'allowlist' ? (flags.model_host ?? HOST_GATEWAY_HOST) : null,
    store_volume: flags.store_volume === 'none' ? null : (flags.store_volume ?? SANDBOX_STORE_VOLUME),
    uid: typeof process.getuid === 'function' ? process.getuid() : null,
    gid: typeof process.getgid === 'function' ? process.getgid() : null,
  };
}

/** The share a run asks the host half to hide. */
export function asked_share(config: Pick<ResolvedConfig, 'hidden_share'>): number {
  return config.hidden_share ?? DEFAULT_HIDDEN_SHARE;
}
