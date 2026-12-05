/**
 * The volley flow: the whole topology of one run, and nothing else. Step bodies
 * live in `./phases.ts`, the model boundaries in `./builder.ts` and
 * `./critic/run.ts`, the stopping rule in `./loop_state.ts`, and the shell
 * around the flow (workspace setup, the worktree lifecycle, `run`, the final
 * summary) in `./orchestrator.ts`.
 *
 * With `--critic none`, `critique` is `judge`, a step that calls no seat (the tree
 * below is drawn with a critic): the check alone gates the run, a green
 * one ends the run in the guard, and a red one's output goes to the next
 * build. It is the plain single-builder arm keyframes C4 keeps for the
 * experiment.
 *
 * Under `--verify always`, an iteration whose gate went green runs `hide`:
 * the hidden share of the red-first tests, each in a copy of the build.
 * A failed one holds the run back as a red check would, and the next
 * builder hears only its item's id and text.
 *
 * With `--holdout`, every iteration that built then runs `score`: the harness
 * runs the hidden holdout over the build, whatever the check and the critic
 * said, and `record` archives its score. No seat sees it, and the guard never
 * reads it.
 *
 * A critique (`build_critique_flow`) is one round over a change already made,
 * so it has no builder, no loop, and no guard: `measure`, which opens the
 * round and measures the change from its baseline, then the same `check`,
 * `critique`, and `record` a run's round ends with.
 *
 * A verify (`build_verify_flow`) is one round of the same kind with no critic:
 * `measure` and `check`, then the contract seat over a checkout of the
 * baseline (unless the caller gave the contract), the verifier in a throwaway
 * copy with the harness's re-runs, the harness's tally and its archive, and
 * `record`. Nothing a seat says decides the verdict; the tally does.
 *
 * The red-first tests (`red_first_step`) are one step a run under
 * `--verify always` takes before its first build: the tester writes a test
 * per contract item in a copy of the seed, the harness runs each alone on the
 * seed, and only the ones it accepts are written into the build root. A
 * caller's flow can run it alone over items it holds.
 *
 * The full run (`build_full_flow`, `--verify always`) is that and more: the
 * contract seat drafts the items over a copy of the seed, the red-first tests
 * are written from them, and each round is a fresh builder, the check, the
 * hidden tests and then, on a green gate whose hidden tests passed, a fresh
 * read-only review of the change's diff and a fresh verifier in a copy of
 * the build, handed the review's leads, whose every command the harness
 * re-runs before it tallies the round. A lead the verifier turned into a
 * confirmed finding blocks as any finding does; every other lead goes to the
 * run's ledger and sends no work back. A round after a verified one is
 * narrow: `regress` re-runs every command the last verified round left on
 * the record before any model call, a recorded `pass` that now fails opening
 * its item as a confirmed failure, and the verifier is handed only the items
 * left open and the fix's diff. No critic runs and no seat's word ends the
 * run: the guard reads the tally (D8 (harness-tallies)). A confirmed `fail`
 * goes to the next builder with its command and what it showed. The rounds
 * stop at `max_iterations`, three unless the caller says. Under `--worktree`
 * the run then goes back to the seed once, as it does early when the same
 * failure shows twice running: a fresh builder, told nothing of the rounds
 * before, gets as many rounds again, with the contract, the tests and the
 * recorded commands kept. With no worktree there is no restart, since the
 * harness never resets the caller's workspace. A resumed full run keeps its
 * contract and its tests, so neither seat runs again, and lands in the half
 * it stopped in.
 * Drawn the same way:
 *
 *   volley_full                           sequence
 *   ├─ open                               the run's state: fresh, or the resumed run's
 *   ├─ seed_gate                          the gate check on the seed, before any seat is called (no model call): a red one stops the run unless --seed-gate red-ok; a resumed run skips it
 *   ├─ contract                           model call drafting the contract over a throwaway copy of the seed
 *   ├─ tests                              model call writing one test per contract item in a copy of the seed, then each test alone on the seed: rejected and archived, or written into the build root
 *   └─ halves                             loop: the rounds from the seed, then under --worktree once more from the seed with a fresh builder
 *      ├─ half                            sequence
 *      │  ├─ again                        branch: did the rounds so far run out, under --worktree, with the one restart not yet taken?
 *      │  │  ├─ then  restart             put the worktree back at the seed with the locked tests (no model call); the contract and the recorded commands are kept, and the next builder hears nothing of the rounds before
 *      │  │  └─ else  no_restart          the rounds go on from where the run is
 *      │  ├─ hand_over                    the contract and the tests go to the next build
 *      │  └─ volley                       loop: one round per iteration, up to max_iterations
 *      │     ├─ iteration                 sequence
 *      │     │  ├─ build                  open the iteration, run the builder, measure the change
 *      │     │  │  └─ builder             model call: one agentic session in the build root
 *      │     │  ├─ gate_check             branch: did the build alone cross the cost cap, or flag a test conflict?
 *      │     │  │  ├─ then  skip_check    record the check as skipped: no check, hidden test or verifier this iteration
 *      │     │  │  └─ else  check         the deterministic gate: checkride, a command, or none
 *      │     │  ├─ ledger                 under --steps, record the step this round's session did, the files changed and how the check stood (no model call); every other round passes through
 *      │     │  ├─ hide                   branch: did this iteration build to a green gate, with hidden tests kept?
 *      │     │  │  ├─ then  hidden        run the hidden tests in copies of the build root; a seat hears only a failed item
 *      │     │  │  └─ else  no_hidden     no hidden test due this iteration
 *      │     │  ├─ prove                  branch: did this iteration build to a green gate whose hidden tests passed?
 *      │     │  │  ├─ then  verify_round  sequence
 *      │     │  │  │  ├─ regress          from the second verified round, re-run every command on the record in clean copies of the build root, before any model call
 *      │     │  │  │  ├─ review           model call reading the change read-only in a throwaway copy, for leads on the lines it adds
 *      │     │  │  │  ├─ verifier         model call with a shell in a throwaway copy of the build root, handed the review's leads (a later round: only the open items and the fix's diff), then the harness's re-runs, its tally and the ledger
 *      │     │  │  │  └─ fix_steps        under --steps, when the tally failed: model call in a throwaway copy of the build laying the fix out as steps, which the next rounds do one a session; every other round passes through
 *      │     │  │  └─ else  no_verifier   nothing to verify this iteration
 *      │     │  ├─ score                  branch: did this iteration build, with --holdout set?
 *      │     │  │  ├─ then  holdout       run the hidden holdout in a copy of the build root and archive its output; no seat sees either
 *      │     │  │  └─ else  no_holdout    nothing to score this iteration
 *      │     │  └─ record                 archive the iteration and rewrite the run summary
 *      │     └─ guard  gate               stop on a green check, passed hidden tests and a tally that isn't failed, the cost cap, a gate edit, a test conflict, max_iterations rounds since the seed, or the same failure twice running with a restart left
 *      └─ guard  settled                  stop unless the rounds ran out with a restart left: only under --worktree, and once
 *
 * fascicle's `describe.diagram` draws the tree below from the flow itself, and
 * `test/unit/flow_diagram.test.ts` holds it to the code: change a row by changing
 * its step's `description`, then paste `pnpm diagram --prefix ' *   '` over it.
 *
 *   volley                                loop: one round per iteration, up to max_iterations
 *   ├─ iteration                          sequence
 *   │  ├─ build                           open the iteration, run the builder, measure the change
 *   │  │  └─ builder                      model call: one agentic session in the build root
 *   │  ├─ verify                          branch: did the build alone cross the cost cap, or flag a test conflict?
 *   │  │  ├─ then  skip_verify            record the check as skipped and call no critic
 *   │  │  └─ else  sequence
 *   │  │     ├─ check                     the deterministic gate: checkride, a command, or none
 *   │  │     └─ critique                  the read-only critic's verdict and feedback
 *   │  │        └─ critic                 fallback: judge without tools if a critic on any provider but claude_cli keeps dying or runs out of steps
 *   │  │           ├─ retry               one more try after a stream death, on any provider but claude_cli
 *   │  │           │  └─ critic_tools     model call with read-only workspace tools
 *   │  │           └─ pipe                mark the verdict degraded
 *   │  │              └─ critic_toolless  model call judging from the check output and a file list
 *   │  ├─ hide                            branch: did this iteration build to a green gate, with hidden tests kept?
 *   │  │  ├─ then  hidden                 run the hidden tests in copies of the build root; a seat hears only a failed item
 *   │  │  └─ else  no_hidden              no hidden test due this iteration
 *   │  ├─ score                           branch: did this iteration build, with --holdout set?
 *   │  │  ├─ then  holdout                run the hidden holdout in a copy of the build root and archive its output; no seat sees either
 *   │  │  └─ else  no_holdout             nothing to score this iteration
 *   │  └─ record                          archive the iteration and rewrite the run summary
 *   └─ guard  gate                        stop on approval over a green check and passed hidden tests, the cost cap, a gate edit, or a test conflict
 */
import { branch, fallback, loop, pipe, retry, sequence, step } from 'fascicle';
import type { Engine, GenerateResult, RunContext, Step } from 'fascicle';
import { run_keep_out } from './build_copy.js';
import { make_builder_ladder } from './builder.js';
import type { BuilderDeps } from './builder.js';
import type { BashExecutor } from './builder/tools.js';
import { contract_model, make_contract_step, run_contract, with_seed_checkout } from './contract/run.js';
import { add_usage, cost_cap_hit, phase_record } from './cost.js';
import { command_env } from './engine.js';
import type { VerifierSandboxOptions } from './engine.js';
import { holdout_due } from './holdout.js';
import {
  as_degraded,
  critic_degradable,
  critic_retryable,
  make_critic_toolless_step,
  make_critic_tools_step,
  MAX_CRITIC_RETRIES,
  toolless_critic_prompt,
  with_fallback_cause,
  with_retries,
} from './critic/run.js';
import type { CriticDeps, CriticStep } from './critic/run.js';
import {
  critic_off,
  gate,
  hidden_due,
  verify_due,
  initial_state,
  ran_out,
  remaining_iterations,
  restart_due,
} from './loop_state.js';
import { run_mark_env } from './strays.js';
import {
  build_phase,
  check_phase,
  contract_line,
  contract_run_phase,
  critique_phase,
  hidden_phase,
  holdout_phase,
  measure_phase,
  record_phase,
  red_first_phase,
  seed_gate_phase,
  skip_verify_phase,
  regress_phase,
  restart_phase,
  pin_due,
  pin_phase,
  review_round_phase,
  verifier_round_phase,
  fix_steps_phase,
  ledger_phase,
} from './phases.js';
import { FIX_STEPS_TOTAL, STEPS_MAX } from './contract/run.js';
import type { PhaseDeps, ReviewRoundSeat, SeatEngineFor, VerifierRoundSeat } from './phases.js';
import { phase_error } from './types.js';
import type {
  Contract,
  ContractItem,
  LoopState,
  PhaseRecord,
  RunInput,
  VolleyPhase,
} from './types.js';
import { archive_verdict, tally_verdict } from './verdict.js';
import type { ArchivedFiles, CheckedReport, VerdictRecord } from './verdict.js';
import { reproduce_report } from './verifier/index.js';
import { run_verifier, verifier_model } from './verifier/run.js';
import type { SettleNote } from './verifier/run.js';
import { run_state_dir } from './workspace.js';

/** The builder seat: the engine its calls go through, and, when the caller
 * injects them, the tools that replace volley's own set, the name of that set
 * (which its prompt names), and the handler that answers their approval
 * requests. */
export type BuilderSeat = Pick<BuilderDeps, 'engine' | 'tools' | 'tool_set' | 'on_tool_approval'>;

/** The critic seat: its engine and, when injected, the tools that replace its
 * reads and the name of their set. It takes no approval handler, since its
 * reads never ask. */
export type CriticSeat = Pick<CriticDeps, 'engine' | 'tools' | 'tool_set'>;

/** What the flow is built from: the step bodies' dependencies, plus each
 * seat's model wiring and the builder's `bash` executor. The two seats share
 * one engine unless they reach one provider at different URLs. */
export type FlowDeps = PhaseDeps & {
  seats: {
    builder: BuilderSeat;
    critic: CriticSeat;
    verifier?: VerifierRoundSeat;
    review?: ReviewRoundSeat;
  };
  /** The local builder's `bash` executor, or null for the host `spawnSync`
   * default (and for `claude_cli`, which supplies no volley tools). */
  bash_executor: BashExecutor | null;
};

/** What the flow resolves to: the final state, and whether the guard stopped the
 * loop (success, the cost cap, a gate edit) rather than the round budget. */
export type LoopOutcome = { value: LoopState; converged: boolean };

/** The critic arm: the degradation ladder. A critic on any provider but
 * `claude_cli` whose tool-bearing stream dies is retried at once (the death is
 * stochastic parser failure, not load, so waiting buys nothing), then judged
 * once without tools. One that runs out of steps skips the retry, since
 * another identical tool loop would only run out again, and goes straight to
 * the tool-less pass. Anything else propagates from either rung untouched. */
export function build_critic(deps: CriticDeps): CriticStep {
  const retryable = critic_retryable(deps.config);
  return fallback(
    retry(make_critic_tools_step(deps), {
      description: 'one more try after a stream death, on any provider but claude_cli',
      max_attempts: MAX_CRITIC_RETRIES + 1,
      backoff_ms: 0,
      when: retryable,
      project: with_retries,
    }),
    pipe(make_critic_toolless_step(deps), as_degraded, {
      description: 'mark the verdict degraded',
    }),
    {
      name: 'critic',
      description: 'judge without tools if a critic on any provider but claude_cli keeps dying or runs out of steps',
      when: critic_degradable(deps.config),
      handoff: (prompt) => toolless_critic_prompt(deps.config, prompt),
      project: with_fallback_cause,
    },
  );
}

/** The steps a run and a critique share, built one way for both. */
function check_step(deps: PhaseDeps): Step<LoopState, LoopState> {
  return step('check', (s: LoopState, ctx) => check_phase(deps, s, ctx), {
    description: 'the deterministic gate: checkride, a command, or none',
  });
}

function critique_step(deps: PhaseDeps, seat: CriticSeat): Step<LoopState, LoopState> {
  const critic = build_critic({ ...seat, config: deps.config, on_chunk: deps.renderer.critic_chunk });
  return step('critique', (s: LoopState, ctx) => critique_phase(deps, critic, s, ctx), {
    description: "the read-only critic's verdict and feedback",
    arm: critic,
  });
}

/** The critic's verdict on the iteration, today's critique. Under `--critic
 * none` (D26 (critic-none-baseline)) no seat is built, since building one
 * reads a critic prompt the run has none of: the step calls no critic, the
 * guard reads the check alone, and the run's only model call is the
 * builder's. */
function judged_step(deps: FlowDeps): Step<LoopState, LoopState> {
  if (critic_off(deps.config)) {
    return step('judge', (s: LoopState) => s, {
      description: 'call no critic: --critic none, so the check decides',
    });
  }
  return critique_step(deps, deps.seats.critic);
}

function record_step(deps: PhaseDeps): Step<LoopState, LoopState> {
  return step('record', (s: LoopState) => record_phase(deps, s), {
    description: 'archive the iteration and rewrite the run summary',
  });
}

/** The hidden holdout (`--holdout`): after an iteration that built, whatever
 * its check and critic said, the harness scores the build with a command no
 * seat sees, before `record` archives it. Every other iteration, and every
 * run without one, passes straight through. */
function score_step(deps: PhaseDeps): Step<LoopState, LoopState> {
  return branch({
    name: 'score',
    description: 'did this iteration build, with --holdout set?',
    when: (s: LoopState) => holdout_due(deps.config, s),
    // oxlint-disable-next-line unicorn/no-thenable
    then: step('holdout', (s: LoopState, ctx) => holdout_phase(deps, s, ctx), {
      description: 'run the hidden holdout in a copy of the build root and archive its output; no seat sees either',
    }),
    otherwise: step('no_holdout', (s: LoopState) => s, { description: 'nothing to score this iteration' }),
  });
}

/** The hidden tests (`--verify always`): after an iteration whose gate went
 * green, the harness runs the hidden share of its red-first tests in copies
 * of the build, and the guard reads them. Every other iteration, and every
 * run without hidden tests, passes straight through. */
function hidden_step(deps: PhaseDeps): Step<LoopState, LoopState> {
  return branch({
    name: 'hide',
    description: 'did this iteration build to a green gate, with hidden tests kept?',
    when: (s: LoopState) => hidden_due(s),
    // oxlint-disable-next-line unicorn/no-thenable
    then: step('hidden', (s: LoopState, ctx) => hidden_phase(deps, s, ctx), {
      description: 'run the hidden tests in copies of the build root; a seat hears only a failed item',
    }),
    otherwise: step('no_hidden', (s: LoopState) => s, { description: 'no hidden test due this iteration' }),
  });
}

/** The review and the verifier (`--verify always`): after a green gate
 * whose hidden tests passed, a fresh read-only review session reads the
 * change's diff for leads, then a fresh verifier session tries each
 * contract item in a copy of the build and is handed those leads to
 * reproduce. The harness re-runs what it recorded and tallies the round,
 * a lead it confirmed blocking as any finding does and every other going to
 * the run's ledger, and the guard reads the tally. Every other iteration
 * passes straight through. Only a flow built with a verifier seat has this
 * step; one built without a review seat runs the verifier alone. */
function prove_step(deps: PhaseDeps, seat: VerifierRoundSeat, review: ReviewRoundSeat | undefined): Step<LoopState, LoopState> {
  const verifier = step('verifier', (s: LoopState, ctx) => verifier_round_phase(deps, seat, s, ctx), {
    description:
      "model call with a shell in a throwaway copy of the build root, handed the review's leads (a later round: only the open items and the fix's diff), then the harness's re-runs, its tally and the ledger",
  });
  return branch({
    name: 'prove',
    description: 'did this iteration build to a green gate whose hidden tests passed?',
    when: (s: LoopState) => verify_due(s),
    // oxlint-disable-next-line unicorn/no-thenable
    then: sequence(
      [
        step('regress', (s: LoopState, ctx) => regress_phase(deps, s, ctx), {
          description: 'from the second verified round, re-run every command on the record in clean copies of the build root, before any model call',
        }),
        ...(review === undefined
          ? []
          : [
              step('review', (s: LoopState, ctx) => review_round_phase(deps, review, s, ctx), {
                description: 'model call reading the change read-only in a throwaway copy, for leads on the lines it adds',
              }),
            ]),
        verifier,
        step('fix_steps', (s: LoopState, ctx) => fix_steps_phase(deps, seat, s, ctx), {
          description:
            "under --steps, when the tally failed: model call in a throwaway copy of the build laying the fix out as steps, which the next rounds do one a session; every other round passes through",
        }),
      ],
      { name: 'verify_round' },
    ),
    otherwise: step('no_verifier', (s: LoopState) => s, { description: 'nothing to verify this iteration' }),
  });
}

export function build_flow(
  deps: FlowDeps,
  resume_from: LoopState | null,
): Step<RunInput, LoopOutcome> {
  const { config, renderer } = deps;

  const builders = make_builder_ladder({
    ...deps.seats.builder,
    config,
    on_chunk: renderer.builder_chunk,
    bash_executor: deps.bash_executor,
  });

  // `build` and `critique` hand their model boundary to `ctx.call` from inside
  // the body, because the prompt comes from the carried state and the result
  // folds back into it. Each declares that boundary as its `arm`, so it shows
  // up under the step in `describe` and the trajectory's flow structure. The
  // build picks its leaf by the build's rung; the arm is the first build's.
  const build = step('build', (s: LoopState, ctx) => build_phase(deps, builders, s, ctx), {
    description: 'open the iteration, run the builder, measure the change',
    arm: builders.arm,
  });
  const skip_verify = step('skip_verify', (s: LoopState) => skip_verify_phase(deps, s), {
    description: 'record the check as skipped and call no critic',
  });
  const check = check_step(deps);
  const record = record_step(deps);

  const verify: Step<LoopState, LoopState> = branch({
    name: 'verify',
    description: 'did the build alone cross the cost cap, or flag a test conflict?',
    when: (s: LoopState) => cost_cap_hit(config, s) || s.test_conflict !== null,
    // fascicle names this arm `then`. It holds a Step object, never a function,
    // so nothing can mistake the config for a thenable.
    // oxlint-disable-next-line unicorn/no-thenable
    then: skip_verify,
    otherwise: sequence([check, judged_step(deps)]),
  });

  const verifier = deps.seats.verifier;
  // The full run's round has no critic: the build, the check, the hidden
  // tests, then the verifier.
  const iteration: Step<LoopState, LoopState> =
    verifier === undefined
      ? sequence([build, verify, hidden_step(deps), score_step(deps), record], { name: 'iteration' })
      : sequence(
          [
            build,
            branch({
              name: 'gate_check',
              description: 'did the build alone cross the cost cap, or flag a test conflict?',
              when: (s: LoopState) => cost_cap_hit(config, s) || s.test_conflict !== null,
              // oxlint-disable-next-line unicorn/no-thenable
              then: step('skip_check', (s: LoopState) => skip_verify_phase(deps, s), {
                description: 'record the check as skipped: no check, hidden test or verifier this iteration',
              }),
              otherwise: check,
            }),
            step('ledger', (s: LoopState) => ledger_phase(s), {
              description:
                "under --steps, record the step this round's session did, the files changed and how the check stood (no model call); every other round passes through",
            }),
            hidden_step(deps),
            prove_step(deps, verifier, deps.seats.review),
            score_step(deps),
            record,
          ],
          { name: 'iteration' },
        );
  const verifies = { verifies: verifier !== undefined };

  return loop<RunInput, LoopState, LoopOutcome>({
    name: 'volley',
    description: 'one round per iteration, up to max_iterations',
    init: (input) => input.resume_from ?? initial_state(),
    body: iteration,
    guard: step('gate', (s: LoopState) => gate(config, s, verifies), {
      description:
        verifier !== undefined
          ? "stop on a green check, passed hidden tests and a tally that isn't failed, the cost cap, a gate edit, a test conflict, max_iterations rounds since the seed, or the same failure twice running with a restart left"
          : 'stop on approval over a green check and passed hidden tests, the cost cap, a gate edit, or a test conflict',
    }),
    // Where the flow verifies, the guard also stops rounds that ran out, and
    // those converged on nothing.
    finish: (s, { converged }) => ({ value: s, converged: converged && !ran_out(config, s, verifies) }),
    // The full run's guard counts its rounds from the seed it last started
    // from, a resumed run's included, so the loop's own bound is the cap.
    // A lean run's cap is counted from its probed round (`half_spent`), so
    // its loop may run the rounds before the probe and as many after it.
    // A stepped build's steps are rounds before any of those.
    max_rounds:
      verifier !== undefined
        ? config.max_iterations * (config.lean ? 2 : 1) + (config.steps ? STEPS_MAX + FIX_STEPS_TOTAL : 0)
        : remaining_iterations(config, resume_from),
  });
}

/** What the red-first tests' step is built from: the step bodies'
 * dependencies, and the engine for the tester's session in its copy of the
 * seed (built on the copy, since a `claude_cli` seat works in its engine's
 * session directory). */
export type RedFirstFlowDeps = PhaseDeps & { tester_engine: (copy_root: string) => HeldEngine };

/** What the red-first tests' step takes: the run's state before its first
 * build, and the contract's items. */
export type RedFirstStepInput = { round: LoopState; items: readonly ContractItem[] };

/** The red-first tests (`--verify always`, part 2): the tester's one session
 * over a copy of the seed, then the harness's seed check, its archive, and
 * the accepted tests written into the build root. It returns the run's state
 * with the tests on it, for the first build to start from. */
export function red_first_step(deps: RedFirstFlowDeps): Step<RedFirstStepInput, LoopState> {
  return step(
    'tests',
    (given: RedFirstStepInput, ctx) =>
      red_first_phase(deps, { engine_for: deps.tester_engine }, given.items, given.round, ctx),
    {
      description:
        'model call writing one test per contract item in a copy of the seed, then each test alone on the seed: rejected and archived, or written into the build root',
    },
  );
}

/** What the full run is built from: what a run's flow is, with the
 * verifier's seat, and the engine the contract seat and the tester each read
 * their copy of the seed through. */
export type FullFlowDeps = FlowDeps & {
  seats: FlowDeps['seats'] & { verifier: VerifierRoundSeat };
  seed_engine: SeatEngineFor;
};

/** The full run's rounds, twice at most: the rounds from the seed, and under
 * `--worktree`, when those ran out, the rounds from the seed again. */
const MAX_HALVES = 2;

/**
 * The full run (`--verify always`): the gate check on the seed (D67
 * (seed-gate-first)), the contract seat over a copy of the
 * seed, the red-first tests from that contract, then the run's rounds, each
 * a fresh builder, the check, the hidden tests and the verifier, with no
 * critic (D39 (verify-seat-flags)). The contract and the tests are each
 * written once a run: a resume that finds them skips their seat (`kept_*`).
 * Every seat's call is a session of its own (keyframes D2 (fresh-context)).
 *
 * The rounds are two fascicle loops, one inside the other (keyframes C9
 * (flow-owns-iteration)). The inner one is a run's own, a round per
 * iteration, whose guard stops it at `max_iterations` rounds since the seed.
 * The outer one runs it again once, under `--worktree`, when the first rounds
 * ran out: `restart` puts the worktree back at the seed and the next builder
 * hears nothing of them (D41 (repeat-restarts)). Both read where the run is
 * off its state alone, so a resumed run lands in the half it stopped in.
 */
export function build_full_flow(deps: FullFlowDeps, resume_from: LoopState | null): Step<RunInput, LoopOutcome> {
  const lean = deps.config.lean;
  // Under `--spec` a lean run keeps the contract seat, which then writes the
  // builder's brief too, and the tester.
  const spec_contract: Step<LoopState, LoopState> = step('spec', (s: LoopState, ctx) => contract_run_phase(deps, deps.seed_engine, s, ctx), {
    description: "model call drafting the contract and the builder's brief over a throwaway copy of the seed",
  });
  const contract: Step<LoopState, LoopState> =
    (resume_from?.contract ?? null) !== null
      ? step('kept_contract', (s: LoopState) => s, { description: 'the resumed run kept its contract: no contract seat' })
      : lean && deps.config.spec
        ? spec_contract
      : pin_due(deps.config)
        ? step('pin', (s: LoopState, ctx) => pin_phase(deps, deps.seats.verifier, s, ctx), {
            description:
              'model call pinning, in a throwaway copy of the code before any build, what must not change; the harness keeps each check that exits 0 there',
          })
      : lean
        ? step('no_contract', (s: LoopState) => ({ ...s, contract: { items: [], amendments: [] } }), {
            description: 'the lean run drafts no contract: the goal is the bar until the prober sets one (no model call)',
          })
      : step('contract', (s: LoopState, ctx) => contract_run_phase(deps, deps.seed_engine, s, ctx), {
          description: 'model call drafting the contract over a throwaway copy of the seed',
        });
  const seed_gate: Step<LoopState, LoopState> = step(
    'seed_gate',
    (s: LoopState, ctx) => seed_gate_phase(deps, s, ctx, resume_from !== null),
    {
      description:
        'the gate check on the seed, before any seat is called (no model call): a red one stops the run unless --seed-gate red-ok; a resumed run skips it',
    },
  );
  const tests: Step<LoopState, LoopState> =
    (resume_from?.red_first ?? null) !== null
      ? step('kept_tests', (s: LoopState) => s, { description: 'the resumed run kept its tests: no tester' })
      : lean && !deps.config.spec
        ? step('no_tests', (s: LoopState) => s, { description: 'the lean run seats no tester (no model call)' })
      : step(
          'tests',
          (s: LoopState, ctx) => {
            if (s.contract === null) throw phase_error('tester', s.iteration, new Error('there is no contract to test'));
            return red_first_phase(deps, { engine_for: deps.seed_engine }, s.contract.items, s, ctx);
          },
          {
            description:
              'model call writing one test per contract item in a copy of the seed, then each test alone on the seed: rejected and archived, or written into the build root',
          },
        );
  const { config } = deps;
  const restart: Step<LoopOutcome, LoopState> = branch({
    name: 'again',
    description: 'did the rounds so far run out, under --worktree, with the one restart not yet taken?',
    when: (outcome: LoopOutcome) => restart_due(config, outcome.value),
    // oxlint-disable-next-line unicorn/no-thenable
    then: step('restart', (outcome: LoopOutcome) => restart_phase(deps, outcome.value), {
      description:
        'put the worktree back at the seed with the locked tests (no model call); the contract and the recorded commands are kept, and the next builder hears nothing of the rounds before',
    }),
    otherwise: step('no_restart', (outcome: LoopOutcome) => outcome.value, {
      description: 'the rounds go on from where the run is',
    }),
  });
  const half: Step<LoopOutcome, LoopOutcome> = sequence(
    [
      restart,
      step('hand_over', (s: LoopState): RunInput => ({ resume_from: s }), {
        description: 'the contract and the tests go to the next build',
      }),
      // The review seat reads its own copy of the build, through an engine
      // made on that copy as the contract seat's and the tester's are.
      // The lean run seats no review.
      build_flow(lean ? deps : { ...deps, seats: { ...deps.seats, review: { engine_for: deps.seed_engine } } }, resume_from),
    ],
    { name: 'half' },
  );
  return sequence(
    [
      step('open', (input: RunInput) => input.resume_from ?? initial_state(), {
        description: "the run's state: fresh, or the resumed run's",
      }),
      seed_gate,
      contract,
      tests,
      loop<LoopState, LoopOutcome, LoopOutcome>({
        name: 'halves',
        description: 'the rounds from the seed, then under --worktree once more from the seed with a fresh builder',
        init: (s) => ({ value: s, converged: false }),
        body: half,
        guard: step('settled', (outcome: LoopOutcome) => ({ stop: !restart_due(config, outcome.value), state: outcome }), {
          description: 'stop unless the rounds ran out with a restart left: only under --worktree, and once',
        }),
        finish: (outcome) => outcome,
        max_rounds: MAX_HALVES,
      }),
    ],
    { name: 'volley_full' },
  );
}

/** What a critique's flow is built from: the step bodies' dependencies and the
 * critic seat. There's no builder seat, so no builder is ever constructed. */
export type CritiqueFlowDeps = PhaseDeps & { critic: CriticSeat };

/** A critique: one round over a change already made. `measure` opens it and
 * measures the change from the baseline, then the check, the critic, and the
 * record, as in a run's round. No loop and no guard: there is nothing to
 * iterate on, and the caller reads the outcome off the final state. */
export function build_critique_flow(deps: CritiqueFlowDeps): Step<LoopState, LoopState> {
  const measure = step('measure', (s: LoopState, ctx) => measure_phase(deps, s, ctx), {
    description: 'open the round and measure the change under review',
  });
  return sequence([measure, check_step(deps), critique_step(deps, deps.critic), record_step(deps)], {
    name: 'critique_run',
  });
}

/** What a verify carries from step to step: its one round (the change, the
 * check and the run's totals, as a critique's round holds them), the
 * contract, each seat's record and spend, the verifier's report once the
 * harness has re-run it, and the tally. */
export type VerifyState = {
  round: LoopState;
  contract: Contract | null;
  contract_source: 'given' | 'drafted';
  contract_record: PhaseRecord | null;
  verifier_record: PhaseRecord | null;
  contract_cost_usd: number;
  verifier_cost_usd: number;
  report: CheckedReport | null;
  /** What the harness changed or left out of the verifier's report. */
  settle_notes: SettleNote[];
  verdict: VerdictRecord | null;
  files: ArchivedFiles | null;
};

/** A verify's state before its first step: the contract, when the caller
 * gave one, else none yet. */
export function initial_verify_state(contract: Contract | null): VerifyState {
  return {
    round: initial_state(),
    contract,
    contract_source: contract === null ? 'drafted' : 'given',
    contract_record: null,
    verifier_record: null,
    contract_cost_usd: 0,
    verifier_cost_usd: 0,
    report: null,
    settle_notes: [],
    verdict: null,
    files: null,
  };
}

/** An engine for one stretch of a verify, and how to let it go. */
export type HeldEngine = { engine: Engine; dispose: () => Promise<void> };

/** What a verify's flow is built from: the step bodies' dependencies, the
 * engine the contract seat reads the seed through (built on the seed, since a
 * `claude_cli` seat reads in its engine's session directory), and the
 * verifier's. */
export type VerifyFlowDeps = PhaseDeps & {
  seed_engine: (seed_root: string) => HeldEngine;
  verifier_engine: Engine;
  /** volley's own environment, which the verifier's guard and its commands
   * read; `process.env` unless a test says. */
  env?: Record<string, string | undefined>;
  /** Derives a `claude_cli` verifier's sandboxed engine, as `run_verifier`
   * takes it. */
  sandbox_engine?: (engine: Engine, options: VerifierSandboxOptions) => Engine;
};

/** Fold one seat's call into the verify: its record, its spend, and the
 * round's totals, which the run's summary reads. */
function fold_seat(
  s: VerifyState,
  seat: 'contract' | 'verifier',
  result: GenerateResult<unknown>,
  model: string,
): VerifyState {
  const record = phase_record(result, model);
  const cost = record.cost_usd ?? 0;
  const round: LoopState = {
    ...s.round,
    total_usage: add_usage(s.round.total_usage, result.usage),
    total_cost_usd: s.round.total_cost_usd + cost,
    iteration_cost_usd: s.round.iteration_cost_usd + cost,
    cost_warned: s.round.cost_warned || record.cost_usd === null,
  };
  return seat === 'contract'
    ? { ...s, round, contract_record: record, contract_cost_usd: s.contract_cost_usd + cost }
    : { ...s, round, verifier_record: record, verifier_cost_usd: s.verifier_cost_usd + cost };
}

/** A seat's refusal, as the error its phase fails with. */
function refused(phase: VolleyPhase, iteration: number, reason: string): Error {
  return phase_error(phase, iteration, new Error(reason));
}

/** `contract`: the contract seat drafts the items over a throwaway checkout
 * of the baseline, which holds no implementation (D5 (contract-from-baseline)).
 * A verify given `--contract` never reaches here. */
async function contract_phase(deps: VerifyFlowDeps, s: VerifyState, ctx: RunContext): Promise<VerifyState> {
  const { config, renderer } = deps;
  const n = s.round.iteration;
  if (deps.baseline === null) {
    throw refused('contract', n, 'the contract seat reads a checkout of the baseline, and there is none');
  }
  const checked_out = await with_seed_checkout(
    { workspace: config.workspace, baseline: deps.baseline, keep_out: run_keep_out(config, [run_state_dir(config)]) },
    async (seed_root) => {
      const held = deps.seed_engine(seed_root);
      try {
        const seat = make_contract_step({ engine: held.engine, config, seed_root, on_chunk: renderer.critic_chunk });
        return await run_contract(seat, { config, seed_root }, { goal: config.prompt, caller: [] }, ctx);
      } catch (err) {
        throw phase_error('contract', n, err);
      } finally {
        await held.dispose();
      }
    },
  );
  if (!checked_out.ok) throw refused('contract', n, `the seed checkout was refused: ${checked_out.reason}`);
  const drafted = checked_out.value;
  if (!drafted.ok) throw refused('contract', n, drafted.reason);
  const { contract, left_out, result } = drafted.value;
  renderer.info(contract_line(contract, left_out.length));
  const next = { ...s, contract };
  return result === null ? next : fold_seat(next, 'contract', result, contract_model(config));
}

/** `verify`: the verifier's session in a throwaway copy of the build, then
 * the harness's re-run of every command it recorded, with no model call
 * (D27 (exit-code-reproduction), D33 (pass-reproduced)). */
async function verifier_phase(deps: VerifyFlowDeps, s: VerifyState, ctx: RunContext): Promise<VerifyState> {
  const { config, renderer } = deps;
  const n = s.round.iteration;
  const contract = s.contract;
  if (contract === null) throw refused('verifier', n, 'there is no contract to verify against');
  const env = deps.env ?? process.env;
  const copy = { build_root: config.workspace, linked_modules: null, keep_out: run_keep_out(config, [run_state_dir(config)]) };
  let ran: Awaited<ReturnType<typeof run_verifier>>;
  try {
    ran = await run_verifier(
      {
        ...copy,
        engine: deps.verifier_engine,
        config,
        on_chunk: renderer.critic_chunk,
        env,
        ...(deps.sandbox_engine !== undefined ? { sandbox_engine: deps.sandbox_engine } : {}),
      },
      { goal: config.prompt, items: contract.items },
      ctx,
    );
  } catch (err) {
    throw phase_error('verifier', n, err);
  }
  if (!ran.ok) throw refused('verifier', n, ran.reason);
  ran.value.notes.forEach((note) => renderer.warn(`verifier: ${note.subject} ${note.reason}`));
  const folded = fold_seat(s, 'verifier', ran.value.result, verifier_model(config));
  const report = await reproduce_report(ran.value.report, {
    ...copy,
    // The seat's commands run again carry the run's mark, as the seat's
    // session did (`./strays.ts`).
    env: { ...(deps.check?.env ?? command_env(env)), ...run_mark_env(config.run_id) },
    abort: ctx.abort,
  });
  return { ...folded, report, settle_notes: ran.value.notes };
}

/** `tally`: what the round's evidence adds up to, with no model call, and
 * the archive of it in the run's state directory (D8 (harness-tallies)). */
function tally_phase(deps: VerifyFlowDeps, s: VerifyState): VerifyState {
  const { config, renderer } = deps;
  if (s.contract === null || s.report === null) return s;
  const verdict = tally_verdict({
    contract: s.contract,
    report: s.report,
    gate_green: s.round.check?.ok !== false,
    hidden: null,
    round: s.round.iteration,
  });
  const files = archive_verdict(run_state_dir(config), s.contract, s.report, verdict);
  renderer.info(`verdict: ${verdict.status}${verdict.reasons.length > 0 ? ` (${verdict.reasons.join('; ')})` : ''}`);
  return { ...s, verdict, files };
}

/** A step over the verify's round alone, the way a critique's runs. */
function on_round(
  name: string,
  description: string,
  body: (s: LoopState, ctx: RunContext) => LoopState | Promise<LoopState>,
): Step<VerifyState, VerifyState> {
  return step(name, async (s: VerifyState, ctx) => ({ ...s, round: await body(s.round, ctx) }), { description });
}

/** A verify: one round over a change already made, with no builder and no
 * loop (D4 (verify-entry)). `measure` opens it and measures the change from
 * the baseline, then the check, the contract seat unless the caller gave the
 * contract, the verifier with the harness's re-runs, the tally and its
 * archive, and the record a critique's round ends with. */
export function build_verify_flow(deps: VerifyFlowDeps, given_contract: boolean): Step<VerifyState, VerifyState> {
  const contract = given_contract
    ? step('given_contract', (s: VerifyState) => s, { description: 'the caller gave the contract: no contract seat' })
    : step('contract', (s: VerifyState, ctx) => contract_phase(deps, s, ctx), {
        description: 'model call drafting the contract over a checkout of the baseline',
      });
  return sequence(
    [
      on_round('measure', 'open the round and measure the change under verification', (s, ctx) =>
        measure_phase(deps, s, ctx),
      ),
      on_round('check', 'the deterministic gate: checkride, a command, or none', (s, ctx) => check_phase(deps, s, ctx)),
      contract,
      step('verify', (s: VerifyState, ctx) => verifier_phase(deps, s, ctx), {
        description: "model call with a shell in a throwaway copy, then the harness's re-runs",
      }),
      step('tally', (s: VerifyState) => tally_phase(deps, s), {
        description: 'tally the evidence and archive the contract, the verdict and each item',
      }),
      on_round('record', 'archive the round and rewrite the run summary', (s) => record_phase(deps, s)),
    ],
    { name: 'verify_run' },
  );
}
