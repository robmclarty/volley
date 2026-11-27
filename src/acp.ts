/**
 * `volley acp`: volley served to an editor over the Agent Client Protocol,
 * through fascicle's `serve_acp`. Each prompt in the editor's agent panel is
 * a fresh volley run, in place, on the folder the editor has open.
 *
 *   serve_acp
 *   └─ per session/new: acp_turn        one step, whose id no model call shares
 *      └─ per prompt: run_volley        on session.cwd, its state under the state root
 *         ├─ builder                    fascicle's workspace tools + finish, asking through session.approve
 *         ├─ critic                     that set's three reads
 *         └─ trajectory                 the turn's own logger, so the builder's text,
 *                                       cards, and approval prompts reach the editor
 *
 * The task is the conversation so far, then the prompt, and the run's progress
 * events become the round lines, the check's card, the verdict thought, and
 * the summary that ends the turn (`./acp_progress.ts`). A run that fails ends
 * the turn with a summary saying so, rather than as an error, which would
 * leave it out of the session's history; a stopped turn still ends cancelled.
 *
 * Outside a container, unless the operator opted out, a person approving each
 * command takes the container's place: Auto isn't offered, so every builder
 * command and every check asks first in either mode that is. Neither sees the
 * keys the seats spend, and a session reaches the folder it opened on alone.
 *
 * Under `--verify always` the full run's seats join the turn (D59
 * (acp-full-run-held)): each command the builder or the verifier runs asks
 * first, and once allowed starts with the state root out of reach, under the
 * launcher the gate check starts under; each seat opens its own part of the
 * reply, and the turn ends on the verdict, item by item. The tester's tests
 * are held the same way, though the harness runs them (D60
 * (acp-tester-held)): each seed-check command asks, and each hidden test
 * asks on a prompt naming its item's id alone (D62
 * (hidden-test-asks-by-id)). A hidden test's copy of the build sits in a
 * root beside the state root that every other command is denied (D61
 * (hidden-copies-own-root)), and a host where that can't be held is refused
 * at startup.
 *
 * The flags are checked once at startup, and every config error exits 5
 * before serving, so it shows in the editor's agent log once rather than
 * failing every prompt. Stdout carries the protocol alone: the run's renderer
 * writes to stderr, and `--json` is refused.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { step } from 'fascicle';
import type { RunContext, Step } from 'fascicle';
import type { AcpMode, AcpSession, AcpStreamRoute, AcpTurn, ServeAcpConfig } from 'fascicle/acp';
import {
  failure_event,
  follow_rounds,
  progress_updates,
  summary_event,
  turn_task,
} from './acp_progress.js';
import { acp_seat_tools } from './acp_tools.js';
import { resolve_config, unguarded_builder } from './config.js';
import { command_env } from './engine.js';
import { hidden_copies_root } from './hidden_tests.js';
import { run_volley } from './orchestrator.js';
import type { OrchestratorDeps } from './orchestrator.js';
import { check_confinement } from './phases.js';
import type { CheckGate } from './phases.js';
import type { CheckLaunch } from './check/checkride.js';
import { create_renderer } from './render/renderer.js';
import { build_run_summary } from './summary.js';
import { config_error } from './types.js';
import { path_inside } from './workspace.js';
import type { ResolvedConfig, RunResult, VolleyConfig } from './types.js';

type Env = Record<string, string | undefined>;

/** `volley acp`'s flags as config: everything but the workspace and the task,
 * which each prompt supplies. */
type AcpFlags = Omit<VolleyConfig, 'prompt' | 'workspace' | 'criteria'>;

/** `--max-iterations` under acp. A prompt is one short exchange, which the
 * user can follow with another, and `--max-cost-usd` caps what a prompt
 * spends. */
export const ACP_MAX_ITERATIONS = 3;

/** The seat flags `volley acp` requires, by the config field each sets. The
 * CLI's defaults (`claude_cli` on `opus`) would refuse themselves here, and a
 * default hosted model would spend money on a model the editor's entry never
 * names. */
const REQUIRED_SEAT_FLAGS: ReadonlyArray<readonly [keyof AcpFlags, string]> = [
  ['builder_provider', '--builder-provider'],
  ['builder_model', '--builder-model'],
  ['critic_provider', '--critic-provider'],
  ['critic_model', '--critic-model'],
];

/** The run command's options `volley acp` declares only to refuse, by the
 * config field each sets, with the reason it gives. */
const REFUSED_FLAGS: ReadonlyArray<readonly [keyof AcpFlags, string, string]> = [
  ['worktree', '--worktree', 'a sibling worktree sits outside the project the editor has open'],
  [
    'git_checkpoints',
    '--git',
    'it commits to the open repo after every phase, which no permission prompt covers',
  ],
  ['json', '--json', 'stdout carries the protocol alone'],
];

/** What the startup check resolves in place of a prompt, which no session has
 * sent yet. */
const STAND_IN_TASK = 'volley acp: startup check';

/** What the startup check resolves `--check auto` to: auto finds a check in
 * the workspace a session opens, and the startup check has none, so a run
 * that needs one would be refused there for want of it. Each prompt's run
 * resolves the real check, and refuses then if it finds none. */
const STAND_IN_CHECK = 'true';

/** Unset, or set to nothing but whitespace. Any other value goes on to
 * `resolve_config`, which says what's wrong with it. */
function is_blank(value: unknown): boolean {
  return value === undefined || (typeof value === 'string' && value.trim() === '');
}

/** A refusal or a missing seat flag, as one config error. */
function refuse_unservable(raw: AcpFlags): void {
  for (const [field, flag, reason] of REFUSED_FLAGS) {
    if (raw[field] === true) throw config_error(`volley acp refuses ${flag}: ${reason}`);
  }
  // The command line offers no --holdout; this holds an embedder to the same.
  if (raw.holdout !== undefined) {
    throw config_error(
      'volley acp refuses holdout: the editor shows each turn and its summary, so nothing stays ' +
        'hidden there. Score runs with volley run --holdout',
    );
  }
  const missing = REQUIRED_SEAT_FLAGS.filter(([field]) => is_blank(raw[field])).map(
    ([, flag]) => flag,
  );
  if (missing.length > 0) {
    throw config_error(`volley acp requires every seat flag, and these are missing: ${missing.join(', ')}`);
  }
  // A claude_cli verifier's commands run in Claude Code's own sandbox, and
  // never reach the editor's prompts (D59 (acp-full-run-held)).
  if (raw.verify === 'always' && (raw.verify_provider ?? raw.critic_provider) === 'claude_cli') {
    throw config_error(
      'volley acp --verify always refuses a claude_cli verifier: its commands run under the Claude ' +
        "CLI's own permissions, so they would never reach the editor's prompts. Pass --verify-provider " +
        'a tool-loop provider',
    );
  }
  if (raw.builder_provider === 'claude_cli') {
    throw config_error(
      'volley acp refuses a claude_cli builder: the Claude CLI runs its own tools under its own ' +
        "permission model, so its edits would never reach the editor's prompts",
    );
  }
}

/** The flags `volley acp` was started with, with acp's default filled in:
 * three rounds. Run state goes under the default root, outside the workspace,
 * unless `--state-dir` names one, as it does for any run. Each refusal, a
 * missing seat flag, and any other config error, an unwritable state root
 * among them, throws here, before serving: the whole config resolves once
 * against the system temp directory with a stand-in task, since no session has
 * named a workspace yet. */
export function acp_base_config(raw: AcpFlags, env: Env = process.env): AcpFlags {
  refuse_unservable(raw);
  const base: AcpFlags = {
    ...raw,
    max_iterations: raw.max_iterations ?? ACP_MAX_ITERATIONS,
  };
  held_commands(base, env);
  return base;
}

/** The whole config resolved once with a stand-in task, as the startup check
 * resolves it. A full run refuses a workspace that holds its state root, and
 * the temp directory may hold one, so it resolves against an empty folder of
 * its own, removed after. */
function startup_config(base: AcpFlags, env: Env): ResolvedConfig {
  const check = base.check === undefined || base.check === 'auto' ? STAND_IN_CHECK : base.check;
  const full = base.verify === 'always';
  const workspace = full ? mkdtempSync(join(tmpdir(), 'volley-acp-startup-')) : tmpdir();
  try {
    return resolve_config(
      { ...base, check, workspace, prompt: STAND_IN_TASK, criteria: STAND_IN_TASK },
      { env, uncontained_builder: 'ask' },
    );
  } finally {
    if (full) rmSync(workspace, { recursive: true, force: true });
  }
}

/** How a full run's commands are held: the launcher every approved command
 * but a hidden test's own starts under, and the root of the hidden tests'
 * copies, which that launcher denies beside the state root. */
type Held = { confine: CheckLaunch; hidden_root: string };

/** Under `--verify always`, the launcher every approved command starts
 * under, the state root out of reach, as the gate check's does, and the
 * hidden copies' root with it (D61 (hidden-copies-own-root)); resolving the
 * config already refused a host where no launcher holds, and one where the
 * copies' root can't be held is refused here. Undefined otherwise, and when
 * a host half holds the hidden tests, where there is none to hold. */
function held_commands(base: AcpFlags, env: Env): Held | undefined {
  if (base.verify !== 'always') {
    startup_config(base, env);
    return undefined;
  }
  const config = startup_config(base, env);
  const own = check_confinement(config, env);
  if (own === undefined || config.state_dir === null) return undefined;
  const hidden_root = hidden_copies_root(config.state_dir);
  const confine = check_confinement(config, env, process.platform, [hidden_root]);
  if (confine === undefined) return undefined;
  const unheld = probe_hidden_root({ own, confine, hidden_root }, env);
  if (unheld !== null) throw config_error(unheld_hidden_root(hidden_root, unheld));
  return { confine, hidden_root };
}

/** Whether `launch` lets a shell list `path`. */
function lists(launch: CheckLaunch, path: string, env: Env): boolean {
  const { file, args } = launch('/bin/sh', ['-c', 'ls -A "$1" > /dev/null 2>&1', 'sh', path]);
  return spawnSync(file, args, { env: command_env(env), encoding: 'utf8' }).status === 0;
}

/** Make the hidden copies' root and try it from both sides: a hidden test's
 * own launcher must reach it, and every other command's must not. Null when
 * both hold, else why not. */
function probe_hidden_root(held: Held & { own: CheckLaunch }, env: Env): string | null {
  try {
    mkdirSync(held.hidden_root, { recursive: true, mode: 0o700 });
  } catch (err) {
    return `it could not be made (${err instanceof Error ? err.message : String(err)})`;
  }
  if (!lists(held.own, held.hidden_root, env)) return "a hidden test's own sandbox can't read it";
  if (lists(held.confine, held.hidden_root, env)) return 'a command under the sandbox that should deny it could still list it';
  return null;
}

/** The refusal for a host where a hidden test's copies can't be held. */
function unheld_hidden_root(hidden_root: string, reason: string): string {
  return (
    "volley acp --verify always keeps each hidden test's copy of the build in a root of its own beside the " +
    `state root, ${hidden_root}, out of reach of every other command the run starts, and that doesn't hold ` +
    `here: ${reason}. Pass --state-dir a directory whose parent volley can write, or run without --verify always`
  );
}

/** One prompt's run config: the base flags resolved against the session's
 * workspace, with the turn as both the task and the criteria. Those two are
 * set after resolving, because resolving reads a value that starts with `@` as
 * a file to load, and text typed in the editor is never that. A full run
 * takes the turn as its task alone: its contract takes the criteria's place,
 * and the contract seat would read the turn twice. */
function turn_config(
  base: AcpFlags,
  workspace: string,
  task: string,
  env: Env,
  hidden_root: string | undefined,
): ResolvedConfig {
  const resolved = resolve_config(
    { ...base, workspace, prompt: STAND_IN_TASK, criteria: STAND_IN_TASK },
    { env, uncontained_builder: 'ask' },
  );
  // The builder's commands are denied the hidden copies' root, so a
  // workspace inside it could run nothing, and one that holds it would have
  // the copies made where the builder works.
  if (
    hidden_root !== undefined &&
    (path_inside(hidden_root, resolved.workspace) || path_inside(resolved.workspace, hidden_root))
  ) {
    throw config_error(
      `volley acp --verify always keeps its hidden tests' copies in ${hidden_root}, which the builder's commands ` +
        `can't reach, and the workspace ${resolved.workspace} is inside it or holds it. Open a folder elsewhere, ` +
        'or pass --state-dir a directory away from it',
    );
  }
  return { ...resolved, prompt: task, criteria: base.verify === 'always' ? '' : task };
}

/** Only the builder's text is the reply. The critic's calls stream raw verdict
 * JSON, and nothing else in the run streams text. */
function stream_route(step_id: string): AcpStreamRoute {
  return step_id === 'builder' ? 'message' : 'none';
}

/** What one session's turns share: the flags, the environment each turn's
 * config reads, the session's workspace, both seats' tools, and how the check
 * runs. */
type TurnDeps = {
  base: AcpFlags;
  env: Env;
  workspace: string;
  seats: NonNullable<OrchestratorDeps['seats']>;
  check: CheckGate;
  /** Under `--verify always`, the root of the hidden tests' copies. */
  hidden_root?: string;
};

/** One prompt: a volley run on the session's workspace, its events flowing
 * into the turn's own trajectory, then its summary as the turn's last event.
 * A failure is summarized too, naming the round it reached, and the turn ends
 * normally, so the session's history keeps the request for a retry. A turn
 * whose own signal fired rethrows, and ends cancelled. Resolves to the run's
 * result, or null when it failed. */
async function run_turn(deps: TurnDeps, turn: AcpTurn, ctx: RunContext): Promise<RunResult | null> {
  const rounds = follow_rounds(ctx.trajectory);
  try {
    const config = turn_config(deps.base, deps.workspace, turn_task(turn), deps.env, deps.hidden_root);
    const result = await run_volley(config, {
      renderer: create_renderer({
        mode: 'quiet',
        show_thinking: false,
        color: false,
        max_cost_usd: config.max_cost_usd,
      }),
      seats: deps.seats,
      check: deps.check,
      trajectory: rounds.sink,
      abort: ctx.abort,
      install_signal_handlers: false,
    });
    ctx.emit(summary_event(build_run_summary(config, result)));
    return result;
  } catch (err) {
    if (ctx.abort.aborted) throw err;
    ctx.emit(failure_event(err, rounds.round()));
    return null;
  }
}

/** The flow for one session: every seat's tools and the check's gate are
 * built once, from the session, and each prompt runs volley on the session's
 * `cwd` with them. */
function session_flow(
  base: AcpFlags,
  env: Env,
  held: Held | undefined,
): (session: AcpSession) => Step<AcpTurn, RunResult | null> {
  return (session) => {
    const { builder, critic, check, verifier } = acp_seat_tools(session, { env, ...held });
    const deps: TurnDeps = {
      base,
      env,
      workspace: session.cwd,
      seats: { builder, critic, ...(base.verify === 'always' ? { verifier: { shell: verifier } } : {}) },
      check,
      ...(held !== undefined ? { hidden_root: held.hidden_root } : {}),
    };
    return step('acp_turn', (turn: AcpTurn, ctx) => run_turn(deps, turn, ctx), {
      description: "one volley run on the session's workspace, per prompt",
    });
  };
}

type AcpServeOptions = {
  /** Reported to the client as the agent's version. */
  version: string;
  /** Where each turn's config reads its environment; default: the process's. */
  env?: Env;
};

/** The modes a session offers outside a container with no opt-out, where
 * nothing but a person stands between a command and the host: Auto, which
 * runs every command unasked, is left out. */
const HOST_MODES: ReadonlyArray<AcpMode> = ['manual', 'accept_edits'];

/** What `serve_acp` serves: volley, per session, starting each in Manual, on
 * the folder the session opened alone, since the check, the change list, and
 * the critic look nowhere else. The builder's streamed text and volley's own
 * lines make the whole reply, ending with the summary, so `to_text` adds
 * nothing. */
export function acp_serve_config(
  base: AcpFlags,
  options: AcpServeOptions,
): ServeAcpConfig<AcpTurn, RunResult | null> {
  const env = options.env ?? process.env;
  return {
    name: 'volley',
    version: options.version,
    default_mode: 'manual',
    additional_directories: false,
    ...(unguarded_builder(base, env) ? { modes: HOST_MODES } : {}),
    flow: session_flow(base, env, held_commands(base, env)),
    to_input: (turn) => turn,
    stream: stream_route,
    to_updates: progress_updates,
    to_text: () => '',
  };
}
