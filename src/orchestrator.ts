/**
 * The shell around the volley flow (`./flow.ts`): set up the workspace, wrap
 * the run in the worktree lifecycle, execute the flow with a single `run` call,
 * and turn its outcome into the run summary. No hand-rolled runner — rounds,
 * abort threading, signal handlers, and cleanup order all belong to the
 * substrate.
 *
 *   run_volley
 *   ├─ resolve a given baseline         a full run's only; a bad revision is a config error
 *   ├─ initialize the run's state (or preserve it, on resume)
 *   ├─ with_worktree                    off unless --worktree
 *   │  ├─ capture the change baseline   HEAD, or the given baseline when the build root is past it
 *   │  ├─ run_loop                      run the flow (streamed when a sink is given), then the final summary
 *   │  └─ integrate                     a successful --worktree --git run only
 *   └─ report a kept checkout, or a salvaged branch (re-stamping the summary)
 *
 *   run_critique
 *   ├─ resolve the baseline              --baseline, else HEAD; a bad revision exits 5
 *   ├─ initialize the run's state
 *   └─ run the critique flow             one round on the critic's engine alone, then the final summary
 *
 *   run_verify
 *   ├─ resolve the baseline              --baseline, needed unless --contract gave the contract
 *   ├─ refuse an unholdable verifier     a claude_cli verifier with no sandbox here exits 5
 *   ├─ initialize the run's state
 *   └─ run the verify flow               the contract seat (unless given), the verifier, the tally
 */
import { existsSync, readFileSync } from 'node:fs';
import { run } from 'fascicle';
import { filesystem_logger, tee_logger } from 'fascicle/adapters';
import type { Engine, RunOptions, Step, TrajectoryLogger } from 'fascicle';
import type { VerifierSandboxOptions } from './engine.js';
import type { SandboxProbes } from './preflight.js';
import type { BashExecutor } from './builder/tools.js';
import { capture_baseline, differs_from, resolve_baseline } from './changes.js';
import { detect_containment } from './containment.js';
import { create_seat_engines, create_volley_engine, dispose_seat_engines } from './engine.js';
import type { SeatEngines } from './engine.js';
import { with_builder_sandbox } from './builder.js';
import { build_critique_flow, build_flow, build_full_flow, build_verify_flow, initial_verify_state } from './flow.js';
import type { BuilderSeat, CriticSeat, HeldEngine, VerifyState } from './flow.js';
import type { CheckGate, VerifierRoundSeat } from './phases.js';
import { run_result_from_state } from './iteration.js';
import { full_run, initial_state, run_verdict_of, status_of } from './loop_state.js';
import type { RunVerdict } from './verdict.js';
import { verifier_sandbox_refusal } from './preflight.js';
import { verify_summary_of, write_run_summary } from './summary.js';
import { trust_key_path } from './trust.js';
import { record_use_run } from './use_ledger.js';
import type { Renderer } from './render/renderer.js';
import { sweep_line, sweep_strays } from './strays.js';
import type { SweepReport } from './strays.js';
import { config_error, converged_status, error_kind } from './types.js';
import type { Contract, LoopState, ResolvedConfig, RunResult, RunStatus, VerifySummary } from './types.js';
import {
  initialize_run_state,
  integrate_worktree,
  run_state_dir,
  state_path,
  write_resolved_config,
} from './workspace.js';
import {
  build_root,
  report_worktree_fate,
  with_worktree,
  worktree_branch,
  worktree_fate,
} from './worktree.js';

export type OrchestratorDeps = {
  renderer: Renderer;
  /** An engine to run both seats on in place of the ones built from the
   * config. It serves both seats as-is, so the seat URLs then steer only
   * volley's own requests (prewarm and the context probe), not model calls. */
  engine?: Engine;
  /** What to hand each seat in place of volley's own wiring: the builder's
   * tools and the handler that answers their approval requests, and the
   * critic's tools. A seat or a field left out keeps today's wiring, and a
   * `claude_cli` seat, which brings its own tools, takes none of it. */
  seats?: {
    builder?: Omit<BuilderSeat, 'engine'>;
    critic?: Omit<CriticSeat, 'engine'>;
    /** A full run's tool-loop verifier's shell: how its commands ask and
     * start, as `volley acp` sets it (D59 (acp-full-run-held)). */
    verifier?: Pick<VerifierRoundSeat, 'shell'>;
  };
  /** A second sink for the run's trajectory, beside the run's
   * `trajectory.jsonl`. With one, the flow runs through `run.stream`, so the
   * sink also receives each model call's streamed chunks as `model_chunk`
   * events, which the file never keeps. */
  trajectory?: TrajectoryLogger;
  /** The environment the check runs with and the approval it asks first, in
   * place of inheriting volley's environment and running unasked. */
  check?: CheckGate;
  abort?: AbortSignal;
  install_signal_handlers?: boolean;
  /** Stops what the run's seats left running, by the run's mark; `sweep_strays`
   * (`./strays.ts`) unless a test hands another. */
  sweep?: (run_id: string) => Promise<SweepReport>;
  /** volley's own environment, which a full run's verifier guard and its
   * commands read; `process.env` unless a test says. */
  env?: Record<string, string | undefined>;
  /** Derives a full run's `claude_cli` verifier's sandboxed engine; volley's
   * own unless a test stands in for it. */
  sandbox_engine?: (engine: Engine, options: VerifierSandboxOptions) => Engine;
  /** What a full run's `claude_cli` verifier's sandbox is judged by; the
   * machine's own unless a test says. */
  sandbox_probes?: SandboxProbes;
  /** Who is calling, as a full run's entry in the real-use ledger names it:
   * `cli`, `acp` or `protocol`; `api` when an embedder names none. */
  caller?: string;
  /** The revision a full run's task began from, for a run started again in
   * a build root that already holds an earlier attempt (D9
   * (base-is-the-seed) in
   * `.plumbbob/builds/2026-11-28-runciter-0-5-1-say-what-volley-knows-on-the-wire/`).
   * When the build root is past it, its HEAD another commit or a tracked
   * file changed, every seed is a checkout of this revision and the change
   * set is measured from it, so the earlier attempt is judged as part of
   * the build. A build root that isn't past it, a run with none given, and
   * every run without `--verify always` take HEAD as they always have. */
  baseline?: string;
};

export async function run_volley(
  config: ResolvedConfig,
  deps: OrchestratorDeps,
  resume_from: LoopState | null = null,
): Promise<RunResult> {
  const { renderer } = deps;
  // A full run's verifier runs the build's code with a shell, so a
  // `claude_cli` one that can't be sandboxed here is refused before any
  // state is written or any seat spends (D28 (verifier-claude-sandbox)).
  if (full_run(config)) {
    const refusal = verifier_sandbox_refusal(config.critic_provider, deps.env ?? process.env, deps.sandbox_probes);
    if (refusal !== null) throw config_error(`the claude_cli verifier can't be held here: ${refusal}`);
  }
  // Before any state is written, so a revision that isn't a commit fails
  // first. Only a full run reads it: every other run is as it was.
  const given = full_run(config) && deps.baseline !== undefined ? resolve_baseline(config.workspace, deps.baseline) : null;

  if (resume_from === null) {
    initialize_run_state(config);
    // Unsigned on the host only when the machine's key can't be read or made.
    if (!write_resolved_config(config) && !detect_containment(process.env)) {
      renderer.warn(
        `could not sign this run's config with this machine's key (${trust_key_path(process.env)}), ` +
          'so resuming it here will need --trust-config',
      );
    }
  } else {
    initialize_run_state(config, { preserve: true });
  }
  renderer.info(`state: ${run_state_dir(config)}`);

  // Say what this run will do with its effects before it spends anything — the
  // same notice `--dry-run` prints, repeated here so a run started without a dry
  // run still hears it (the same predict-then-warn shape).
  report_worktree_fate(config, renderer);

  // The worktree lifecycle wraps the whole builder loop: created before the
  // first iteration, torn down after the last. Off unless `--worktree` is set
  // (config.worktree), so the default path never touches git here.
  const branch = worktree_branch(config.run_id);
  const fate = worktree_fate(config);
  const caller = deps.caller ?? 'api';
  let outcome: Awaited<ReturnType<typeof with_worktree<RunResult>>>;
  try {
    outcome = await with_worktree<RunResult>(
      {
        enabled: config.worktree,
        workspace: config.workspace,
        branch,
        log: (message) => renderer.info(message),
        warn: (message) => renderer.warn(message),
        // The one case teardown must keep rather than force-delete: a converged run
        // that integrated nothing, whose only copy of its work is the worktree.
        salvage: (result) => fate === 'salvage' && converged_status(result.status),
      },
      async () => {
        // Whole-process containment: volley runs *inside* its hardened
        // container already — the operator/example's `docker run … <volley args>`
        // launched it — so there is no container lifecycle to orchestrate here. `bash`
        // is the local `host_bash_executor` running in-container (null executor,
        // the host `spawnSync` default) and the file tools write straight to the
        // bind-mounted worktree; the retired `docker exec` path is gone. The
        // hardened `docker run` invocation spec the example uses lives in
        // `src/sandbox.ts`.
        // The commit every iteration's change set is measured against, read after
        // the worktree exists and before the builder writes anything. Null when the
        // build root is not a git repo — then the run reports no changes at all
        // rather than guessing at them.
        const root = build_root(config.workspace, config.worktree);
        const head = capture_baseline(root);
        // A rebuild: the build root already holds work past the revision the
        // task began from, so that revision is the seed and not HEAD (D19
        // (base-only-when-differs)).
        const rebuild = given !== null && differs_from(root, given) ? { head } : null;
        if (rebuild !== null) {
          renderer.info(
            `baseline: ${String(given)}; the build root is past it, so every seed is a checkout of it ` +
              'and what the build root already holds is judged as part of the build',
          );
        }
        const result = await run_loop(config, deps, resume_from, null, rebuild === null ? head : given, rebuild);
        // Integration: a *successful* `--worktree --git` run squash-merges the
        // phase branch's checkpoints onto the workspace branch before teardown
        // discards it. Any non-success outcome (cost cap, budget, interrupt,
        // error) is abandoned — teardown discards the branch wholesale, nothing
        // integrated. Gated on `--git` too (`fate === 'integrate'`), so volley only
        // commits to the workspace branch when the operator opted into checkpoints;
        // without it the same work is salvaged onto its own branch instead.
        if (fate === 'integrate' && converged_status(result.status)) {
          integrate_worktree(config.workspace, branch, `volley run ${config.run_id}: integrate worktree (squash)`);
          renderer.info(`worktree: squash-merged ${branch} onto the workspace branch`);
        }
        return result;
      },
    );
  } catch (err) {
    // A full run that stopped short is real use too, and the ledger says how
    // it ended.
    record_use_run(config, { status: failed_status(err) }, caller);
    throw err;
  }

  if (outcome.kept_path !== null) {
    renderer.warn(
      `worktree: could not commit this run's work onto ${branch}, so the checkout at ` +
        `${outcome.kept_path} was left standing rather than deleted — its files are intact, and ` +
        'the next --worktree run rotates the directory aside instead of destroying it.',
    );
  }
  if (outcome.salvaged_branch === null) {
    record_use_run(config, outcome.value, caller);
    return outcome.value;
  }
  renderer.info(
    `worktree: this run was not integrated; its work is preserved on branch ` +
      `${outcome.salvaged_branch} (git switch ${outcome.salvaged_branch}, or cherry-pick it).`,
  );
  // Teardown salvaged the branch *after* `run_loop` wrote the final summary, so
  // re-stamp it: the run's `summary.json` and `--json` both name the survivor.
  const salvaged: RunResult = { ...outcome.value, salvaged_branch: outcome.salvaged_branch };
  write_run_summary(config, salvaged);
  record_use_run(config, salvaged, caller);
  return salvaged;
}

async function run_loop(
  config: ResolvedConfig,
  deps: OrchestratorDeps,
  resume_from: LoopState | null,
  bash_executor: BashExecutor | null,
  baseline: string | null,
  rebuild: { head: string | null } | null = null,
): Promise<RunResult> {
  const { renderer } = deps;

  // The Claude session runs in the build root (the worktree under `--worktree`),
  // because that is where the check, the change report, the checkpoints, and the
  // critic all look. The run's state stays where `state_dir` puts it either
  // way. The seats share one engine unless they reach one provider at
  // different URLs.
  const engines: SeatEngines =
    deps.engine === undefined
      ? await create_seat_engines({
          workspace: build_root(config.workspace, config.worktree),
          builder_provider: config.builder_provider,
          builder_url: config.builder_url,
          critic_provider: config.critic_provider,
          critic_url: config.critic_url,
          // The full run's hidden tests sit in the state root, which its
          // `claude_cli` builder's sandbox keeps out of reach (D42
          // (host-builder-sandboxed)).
          ...with_builder_sandbox(config),
        })
      : { builder: deps.engine, critic: deps.engine };

  const seats = {
    builder: { ...deps.seats?.builder, engine: engines.builder },
    critic: { ...deps.seats?.critic, engine: engines.critic },
  };
  const flow_deps = {
    seats,
    config,
    renderer,
    bash_executor,
    baseline,
    ...(rebuild !== null ? { rebuild } : {}),
    ...(deps.check !== undefined ? { check: deps.check } : {}),
  };
  const flow = full_run(config)
    ? build_full_flow(
        {
          ...flow_deps,
          seats: {
            ...seats,
            // The verifier rides the seats' engine, the critic's, and derives
            // its sandboxed one from it for each session.
            verifier: {
              engine: engines.critic,
              ...(deps.env !== undefined ? { env: deps.env } : {}),
              ...(deps.sandbox_engine !== undefined ? { sandbox_engine: deps.sandbox_engine } : {}),
              ...(deps.seats?.verifier?.shell !== undefined ? { shell: deps.seats.verifier.shell } : {}),
            },
          },
          seed_engine: (seed_root: string): HeldEngine => {
            // A `claude_cli` seat reads in its engine's session directory, so
            // the contract seat and the tester each get one on their copy.
            if (deps.engine !== undefined) return { engine: deps.engine, dispose: async () => {} };
            const engine = create_volley_engine({
              workspace: seed_root,
              critic_provider: config.critic_provider,
              critic_url: config.critic_url,
            });
            return { engine, dispose: () => engine.dispose() };
          },
        },
        resume_from,
      )
    : build_flow(flow_deps, resume_from);

  try {
    const { value, converged } = await execute_flow(config, deps, flow, { resume_from });
    const status = status_of(value, converged, config);
    const result = with_needs_person(
      run_result_from_state(config, value, status, new Date().toISOString()),
      status === 'needs_person' && config.verify === 'always' ? run_verdict_of(value, converged) : null,
    );
    write_run_summary(config, result);
    return result;
  } catch (err) {
    finalize_failed_run(config, err);
    throw err;
  } finally {
    await dispose_seat_engines(engines);
    if (full_run(config)) await stop_strays(config, renderer, deps.sweep);
  }
}

/** Once a run's seats are gone, stop what their commands left running under
 * the run's mark (`./strays.ts`): a browser a test runner launched and never
 * closed, say. It says what it stopped, and never fails the run. */
async function stop_strays(
  config: ResolvedConfig,
  renderer: Renderer,
  sweep: OrchestratorDeps['sweep'] = sweep_strays,
): Promise<void> {
  const report = await sweep(config.run_id);
  const line = sweep_line(report);
  if (line === null) return;
  if (report.cannot_look !== undefined) renderer.info(line);
  else renderer.warn(line);
}

/** Run the flow into its file trajectory and, when the caller passed one, its
 * own sink. Without a sink this is the one `run` it has always been. With one,
 * it goes through `run.stream`, because only a streamed run records each model
 * call's chunks as `model_chunk` events, which are what an outer consumer maps
 * to text, tool cards, and approval prompts. The sink is that consumer, so the
 * handle's own event stream is closed at once rather than left to buffer, and
 * the file skips the chunks, so it holds the same kinds of event either way.
 *
 * The file goes first in the tee because the first sink's span ids are the
 * ones the run hands out as parents, so the file's parent links stay whole.
 * The sink sees parent ids it never issued, which costs an ACP consumer
 * nothing: it counts a step's runs by the `id` on each `span_start`. */
function execute_flow<I, O>(
  config: ResolvedConfig,
  deps: Pick<OrchestratorDeps, 'trajectory' | 'abort' | 'install_signal_handlers'>,
  flow: Step<I, O>,
  input: I,
): Promise<O> {
  const file = filesystem_logger({
    output_path: state_path(config, 'trajectory.jsonl'),
  });
  const options: RunOptions = {
    ...(deps.abort !== undefined ? { abort: deps.abort } : {}),
    ...(deps.install_signal_handlers !== undefined
      ? { install_signal_handlers: deps.install_signal_handlers }
      : {}),
  };
  if (deps.trajectory === undefined) return run(flow, input, { ...options, trajectory: file });
  const handle = run.stream(flow, input, {
    ...options,
    trajectory: tee_logger(without_model_chunks(file), deps.trajectory),
  });
  void handle.events[Symbol.asyncIterator]().return?.();
  return handle.result;
}

/** A logger that passes `inner` every event but a model call's streamed
 * chunks. */
function without_model_chunks(inner: TrajectoryLogger): TrajectoryLogger {
  return {
    ...inner,
    record: (event) => {
      if (event.kind !== 'model_chunk') inner.record(event);
    },
  };
}

/** Best-effort status stamp on the run summary when the loop threw; the
 * on-disk iteration state is already consistent (record runs per round). */
/** The status a run that threw ends on: `interrupted` for a stop, else
 * `error`. */
function failed_status(err: unknown): RunStatus {
  const kind = error_kind(err);
  const cause = kind === 'phase_error' ? error_kind((err as { cause?: unknown }).cause) : null;
  return kind === 'aborted_error' || cause === 'aborted_error' ? 'interrupted' : 'error';
}

function finalize_failed_run(config: ResolvedConfig, err: unknown): void {
  const status = failed_status(err);
  try {
    // Preserve accumulated totals when `record` already wrote a summary.
    const summary_path = state_path(config, 'summary.json');
    const prior = existsSync(summary_path)
      ? (JSON.parse(readFileSync(summary_path, 'utf8')) as RunResult)
      : run_result_from_state(config, initial_state(), status, null);
    // A summary an older volley wrote, resumed here, has no run_state_dir
    // and no step-limit count.
    write_run_summary(config, {
      ...prior,
      builder_max_steps_hits: (prior.builder_max_steps_hits as number | undefined) ?? 0,
      run_state_dir: run_state_dir(config),
      status,
      completed_at: new Date().toISOString(),
    });
  } catch {
    // Never mask the original failure with a bookkeeping error.
  }
}

/** What a critique runs with: what a run does, less the builder's seat, plus
 * the revision its change is measured from. */
export type CritiqueDeps = Omit<OrchestratorDeps, 'seats'> & {
  /** The revision the change under review is measured from (`--baseline`):
   * everything that differs from it, committed or not, untracked files
   * included. HEAD when absent, so the uncommitted edits are the change. */
  baseline?: string;
  /** The critic's tools in place of volley's reads, as for a run's critic. */
  critic?: Omit<CriticSeat, 'engine'>;
};

/**
 * `volley critique`: the check and the critic, once, over a change already
 * made. No builder is constructed, and the engine serves the critic's seat
 * alone, so a critic can be measured on fixed, labeled changes without paying
 * for builder turns. It writes the state a one-round run does, with the mode
 * recorded, and ends `success` on approval over a green check, else
 * `rejected`.
 */
export async function run_critique(config: ResolvedConfig, deps: CritiqueDeps): Promise<RunResult> {
  if (config.mode !== 'critique') {
    throw config_error("run_critique needs a config resolved with mode 'critique'");
  }
  const { renderer } = deps;
  // First, so a revision that isn't a commit fails before any state is written.
  const baseline = resolve_baseline(config.workspace, deps.baseline);
  initialize_run_state(config);
  write_resolved_config(config);
  renderer.info(`state: ${run_state_dir(config)}`);
  renderer.info(
    baseline === null
      ? 'baseline: none (not a git repository, or no commit yet); the critic reviews the tree'
      : `baseline: ${baseline}`,
  );

  const engine =
    deps.engine ??
    create_volley_engine({
      workspace: config.workspace,
      critic_provider: config.critic_provider,
      critic_url: config.critic_url,
    });
  const flow = build_critique_flow({
    config,
    renderer,
    baseline,
    critic: { ...deps.critic, engine },
    ...(deps.check !== undefined ? { check: deps.check } : {}),
  });
  try {
    const value = await execute_flow(config, deps, flow, initial_state());
    const passed = value.check?.ok === true && value.verdict === 'approved';
    const result = run_result_from_state(
      config,
      value,
      passed ? 'success' : 'rejected',
      new Date().toISOString(),
    );
    write_run_summary(config, result);
    return result;
  } catch (err) {
    finalize_failed_run(config, err);
    throw err;
  } finally {
    await engine.dispose();
  }
}

/** What a verify runs with: what a critique does, less the critic's tools,
 * plus the revision the contract seat reads and the contract when the caller
 * has one. */
export type VerifyDeps = Omit<OrchestratorDeps, 'seats'> & {
  /** The revision before the build (`--baseline`): the contract seat reads a
   * throwaway checkout of it, and the change is measured from it. Required
   * unless `contract` is given; HEAD then, as a critique's. */
  baseline?: string;
  /** The contract (`--contract`): the contract seat is skipped and the build
   * is verified against these items. */
  contract?: Contract;
  /** volley's own environment, which the verifier's guard and its commands
   * read; `process.env` unless a test says. */
  env?: Record<string, string | undefined>;
  /** Derives a `claude_cli` verifier's sandboxed engine; volley's own unless
   * a test stands in for it. */
  sandbox_engine?: (engine: Engine, options: VerifierSandboxOptions) => Engine;
  /** What the `claude_cli` verifier's sandbox is judged by; the machine's own
   * unless a test says. */
  sandbox_probes?: SandboxProbes;
};

/** The verdict as `--json` and `summary.json` carry it. */
function verify_summary(state: VerifyState): VerifySummary | undefined {
  const { verdict, files } = state;
  if (verdict === null || files === null || state.report === null) return undefined;
  return verify_summary_of({
    verification: { report: state.report, verdict, files },
    contract_source: state.contract_source,
    contract_cost_usd: state.contract_cost_usd,
    verifier_cost_usd: state.verifier_cost_usd,
  });
}

/**
 * `volley verify`: the contract seat, the verifier and the harness's tally,
 * once, over a build that already exists (D4 (verify-entry)). No builder is
 * constructed and nothing loops. The contract seat reads a throwaway checkout
 * of `--baseline`, never the build (D5 (contract-from-baseline)), and a
 * contract the caller gives skips it. The verifier works in a throwaway copy
 * of the build, and the harness re-runs what it recorded. The run ends
 * `success` when the tally is `satisfied` or `satisfied_unverified`, and
 * `rejected` when it is `failed`: a red gate or a confirmed failure.
 */
export async function run_verify(config: ResolvedConfig, deps: VerifyDeps): Promise<RunResult> {
  if (config.mode !== 'verify') {
    throw config_error("run_verify needs a config resolved with mode 'verify'");
  }
  const { renderer } = deps;
  const env = deps.env ?? process.env;
  if (deps.contract === undefined && deps.baseline === undefined) {
    throw config_error(
      'volley verify needs --baseline, the revision before the build, for the contract seat to read; ' +
        'or --contract, a contract to verify against',
    );
  }
  // First, so a revision that isn't a commit fails before any state is written.
  const baseline = resolve_baseline(config.workspace, deps.baseline);
  const refusal = verifier_sandbox_refusal(config.critic_provider, env, deps.sandbox_probes);
  if (refusal !== null) throw config_error(`the claude_cli verifier can't be held here: ${refusal}`);
  initialize_run_state(config);
  write_resolved_config(config);
  renderer.info(`state: ${run_state_dir(config)}`);
  renderer.info(
    baseline === null
      ? 'baseline: none (not a git repository, or no commit yet); the verifier tries the tree'
      : `baseline: ${baseline}`,
  );
  renderer.info(
    deps.contract === undefined
      ? 'contract: the contract seat drafts it from the goal and a checkout of the baseline'
      : `contract: given, ${String(deps.contract.items.length)} item(s); no contract seat`,
  );

  const make = (workspace: string): Engine =>
    create_volley_engine({ workspace, critic_provider: config.critic_provider, critic_url: config.critic_url });
  const verifier_engine = deps.engine ?? make(config.workspace);
  const seed_engine = (seed_root: string): HeldEngine => {
    if (deps.engine !== undefined) return { engine: deps.engine, dispose: async () => {} };
    const engine = make(seed_root);
    return { engine, dispose: () => engine.dispose() };
  };
  const flow = build_verify_flow(
    {
      config,
      renderer,
      baseline,
      seed_engine,
      verifier_engine,
      env,
      ...(deps.check !== undefined ? { check: deps.check } : {}),
      ...(deps.sandbox_engine !== undefined ? { sandbox_engine: deps.sandbox_engine } : {}),
    },
    deps.contract !== undefined,
  );
  try {
    const value = await execute_flow(config, deps, flow, initial_verify_state(deps.contract ?? null));
    const verify = verify_summary(value);
    const result: RunResult = {
      ...run_result_from_state(
        config,
        value.round,
        verify !== undefined && verify.status !== 'failed' ? 'success' : 'rejected',
        new Date().toISOString(),
      ),
      ...(verify !== undefined ? { verify } : {}),
    };
    write_run_summary(config, result);
    return result;
  } catch (err) {
    finalize_failed_run(config, err);
    throw err;
  } finally {
    await verifier_engine.dispose();
    await stop_strays(config, renderer, deps.sweep);
  }
}

/** A full run's `needs_person` ending on its result: why it stopped for a
 * person, as the run's verdict reads it. Every other ending is as it was. */
function with_needs_person(result: RunResult, ending: RunVerdict | null): RunResult {
  if (ending?.needs_person === null || ending?.needs_person === undefined) return result;
  return { ...result, needs_person: { ...ending.needs_person, line: ending.reasons[0] ?? '' } };
}
