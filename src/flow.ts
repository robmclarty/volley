/**
 * The volley flow: the whole topology of one run, and nothing else. Step bodies
 * live in `./phases.ts`, the model boundaries in `./builder.ts` and
 * `./critic/run.ts`, the stopping rule in `./loop_state.ts`, and the shell
 * around the flow (workspace setup, the worktree lifecycle, `run`, the final
 * summary) in `./orchestrator.ts`.
 *
 * With `--tester on`, the run's first iteration opens with the test phase: the
 * check runs once as a baseline, the tester writes a failing test, then the
 * check must fail on it, and its red is read against the baseline. A green
 * check there, or a tester that crossed the cost cap, holds the iteration with
 * no build, and the guard ends the run. Every other iteration, and every run with
 * the tester off, passes through `test` and `work` to today's build and verify.
 *
 * With `--critic-prefilter`, a green check goes to the prefilter first: a
 * cheaper judge of the critic's kind. Its rejection goes to the next build and
 * `judge` calls no critic; its approval hands the work to the critic, which
 * decides. A prefilter that crosses the cost cap is followed by no critic
 * either, and the guard ends the run. Without one, `screen` and `judge` pass
 * straight through to today's critique.
 *
 * With `--critic none`, `screen` and `judge` are steps that call no seat (the
 * tree below is drawn with a critic): the check alone gates the run, a green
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
 *      │     │  ├─ build                  open the iteration unless the tester did, run the builder, measure the change
 *      │     │  │  └─ builder             model call: one agentic session in the build root
 *      │     │  ├─ gate_check             branch: did the build alone cross the cost cap, or flag a test conflict?
 *      │     │  │  ├─ then  skip_check    record the check as skipped: no check, hidden test or verifier this iteration
 *      │     │  │  └─ else  check         the deterministic gate: checkride, a command, or none
 *      │     │  ├─ hide                   branch: did this iteration build to a green gate, with hidden tests kept?
 *      │     │  │  ├─ then  hidden        run the hidden tests in copies of the build root; a seat hears only a failed item
 *      │     │  │  └─ else  no_hidden     no hidden test due this iteration
 *      │     │  ├─ prove                  branch: did this iteration build to a green gate whose hidden tests passed?
 *      │     │  │  ├─ then  verify_round  sequence
 *      │     │  │  │  ├─ regress          from the second verified round, re-run every command on the record in clean copies of the build root, before any model call
 *      │     │  │  │  ├─ review           model call reading the change read-only in a throwaway copy, for leads on the lines it adds
 *      │     │  │  │  └─ verifier         model call with a shell in a throwaway copy of the build root, handed the review's leads (a later round: only the open items and the fix's diff), then the harness's re-runs, its tally and the ledger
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
 *   volley                                            loop: one round per iteration, up to max_iterations
 *   ├─ iteration                                      sequence
 *   │  ├─ test                                        branch: does the tester open this iteration? (--tester on, the run's first)
 *   │  │  ├─ then  sequence
 *   │  │  │  ├─ baseline                              open the iteration, then the check once before the tester writes anything (no model call)
 *   │  │  │  ├─ write_test                            run the tester, record what it wrote
 *   │  │  │  │  └─ tester                             model call writing a failing test under the test and fixture gate paths
 *   │  │  │  └─ red                                   branch: did the tester alone cross the cost cap?
 *   │  │  │     ├─ then  skip_red                     record the check as skipped and build nothing
 *   │  │  │     └─ else  red_check                    the check, which must fail on the tester's test, read against the baseline
 *   │  │  └─ else  no_test                            no tester this iteration
 *   │  ├─ work                                        branch: did the test phase end the run: a green check, or the cost cap?
 *   │  │  ├─ then  hold                               build nothing, and leave the run to the guard
 *   │  │  └─ else  sequence
 *   │  │     ├─ build                                 open the iteration unless the tester did, run the builder, measure the change
 *   │  │     │  └─ builder                            model call: one agentic session in the build root
 *   │  │     └─ verify                                branch: did the build alone cross the cost cap, or flag a test conflict?
 *   │  │        ├─ then  skip_verify                  record the check as skipped and call no critic
 *   │  │        └─ else  sequence
 *   │  │           ├─ check                           the deterministic gate: checkride, a command, or none
 *   │  │           ├─ screen                          branch: did the check pass, with --critic-prefilter set?
 *   │  │           │  ├─ then  prescreen              the prefilter's verdict, on the critic's seat: a rejection goes to the next build, an approval to the critic
 *   │  │           │  │  └─ prefilter                 fallback: judge without tools if a prefilter on any provider but claude_cli keeps dying or runs out of steps
 *   │  │           │  │     ├─ retry                  one more try after a stream death, on any provider but claude_cli
 *   │  │           │  │     │  └─ prefilter_tools     model call with read-only workspace tools
 *   │  │           │  │     └─ pipe                   mark the verdict degraded
 *   │  │           │  │        └─ prefilter_toolless  model call judging from the check output and a file list
 *   │  │           │  └─ else  no_prefilter           no prefilter this iteration
 *   │  │           └─ judge                           branch: did the prefilter send the work back, or cross the cost cap?
 *   │  │              ├─ then  skip_critic            call no critic: a prefilter never approves a run by itself
 *   │  │              └─ else  critique               the read-only critic's verdict and feedback
 *   │  │                 └─ critic                    fallback: judge without tools if a critic on any provider but claude_cli keeps dying or runs out of steps
 *   │  │                    ├─ retry                  one more try after a stream death, on any provider but claude_cli
 *   │  │                    │  └─ critic_tools        model call with read-only workspace tools
 *   │  │                    └─ pipe                   mark the verdict degraded
 *   │  │                       └─ critic_toolless     model call judging from the check output and a file list
 *   │  ├─ hide                                        branch: did this iteration build to a green gate, with hidden tests kept?
 *   │  │  ├─ then  hidden                             run the hidden tests in copies of the build root; a seat hears only a failed item
 *   │  │  └─ else  no_hidden                          no hidden test due this iteration
 *   │  ├─ score                                       branch: did this iteration build, with --holdout set?
 *   │  │  ├─ then  holdout                            run the hidden holdout in a copy of the build root and archive its output; no seat sees either
 *   │  │  └─ else  no_holdout                         nothing to score this iteration
 *   │  └─ record                                      archive the iteration and rewrite the run summary
 *   └─ guard  gate                                    stop on approval over a green check and passed hidden tests, the cost cap, a gate edit, a test conflict, or a green check before any build
 */
import { branch, fallback, loop, pipe, retry, sequence, step } from 'fascicle';
import type { Engine, GenerateResult, RunContext, Step } from 'fascicle';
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
  prefilter_due,
  prefilter_rejected,
  ran_out,
  remaining_iterations,
  restart_due,
  tester_opened,
  tester_opens,
  tester_passed_early,
} from './loop_state.js';
import {
  baseline_phase,
  build_phase,
  check_phase,
  contract_line,
  contract_run_phase,
  critique_phase,
  hidden_phase,
  holdout_phase,
  measure_phase,
  prefilter_phase,
  record_phase,
  red_check_phase,
  red_first_phase,
  skip_critic_phase,
  skip_red_phase,
  skip_verify_phase,
  test_phase,
  regress_phase,
  restart_phase,
  review_round_phase,
  verifier_round_phase,
} from './phases.js';
import type { PhaseDeps, ReviewRoundSeat, SeatEngineFor, VerifierRoundSeat } from './phases.js';
import { make_tester_step } from './tester/run.js';
import type { TesterDeps } from './tester/run.js';
import { phase_error } from './types.js';
import type {
  Contract,
  ContractItem,
  LoopState,
  PhaseRecord,
  ResolvedConfig,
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

/** The tester seat: its engine and, when injected, the tools that replace
 * volley's tester tools, the name of their set, and the handler that answers
 * their approval requests. Absent, it rides the critic's engine, whose
 * provider and URL it takes. */
export type TesterSeat = Pick<TesterDeps, 'engine' | 'tools' | 'tool_set' | 'on_tool_approval'>;

/** What the flow is built from: the step bodies' dependencies, plus each
 * seat's model wiring and the builder's `bash` executor. The two seats share
 * one engine unless they reach one provider at different URLs. */
export type FlowDeps = PhaseDeps & {
  seats: {
    builder: BuilderSeat;
    critic: CriticSeat;
    tester?: TesterSeat;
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
 * the tool-less pass. Anything else propagates from either rung untouched. A
 * prefilter (`deps.seat`) climbs the same ladder, named for its seat. */
export function build_critic(deps: CriticDeps): CriticStep {
  const retryable = critic_retryable(deps.config);
  const seat = deps.seat ?? 'critic';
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
      name: seat,
      description: `judge without tools if a ${seat} on any provider but claude_cli keeps dying or runs out of steps`,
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

/** The critic, after the prefilter when one is set (`--critic-prefilter`):
 * after a green check the prefilter judges first, on the critic's seat, and
 * the critic is skipped when it sent the work back or crossed the cost cap.
 * With no prefilter, or a red check, both branches pass through to the
 * critique, so every call is today's. Under `--critic none` (D26
 * (critic-none-baseline)) neither seat is built, since building one reads a
 * critic prompt the run has none of: both steps pass through, the guard reads
 * the check alone, and the run's only model call is the builder's. */
function judged_steps(deps: FlowDeps): [Step<LoopState, LoopState>, Step<LoopState, LoopState>] {
  const { config } = deps;
  if (critic_off(config)) {
    return [
      step('screen', (s: LoopState) => s, { description: 'no prefilter: --critic none' }),
      step('judge', (s: LoopState) => skip_critic_phase(deps, s), {
        description: 'call no critic: --critic none, so the check decides',
      }),
    ];
  }
  const prefilter = build_critic({
    ...deps.seats.critic,
    config,
    seat: 'prefilter',
    on_chunk: deps.renderer.critic_chunk,
  });
  const screen: Step<LoopState, LoopState> = branch({
    name: 'screen',
    description: 'did the check pass, with --critic-prefilter set?',
    when: (s: LoopState) => prefilter_due(config, s),
    // oxlint-disable-next-line unicorn/no-thenable
    then: step('prescreen', (s: LoopState, ctx) => prefilter_phase(deps, prefilter, s, ctx), {
      description: "the prefilter's verdict, on the critic's seat: a rejection goes to the next build, an approval to the critic",
      arm: prefilter,
    }),
    otherwise: step('no_prefilter', (s: LoopState) => s, { description: 'no prefilter this iteration' }),
  });
  const judge: Step<LoopState, LoopState> = branch({
    name: 'judge',
    description: 'did the prefilter send the work back, or cross the cost cap?',
    when: (s: LoopState) => prefilter_rejected(s) || cost_cap_hit(config, s),
    // oxlint-disable-next-line unicorn/no-thenable
    then: step('skip_critic', (s: LoopState) => skip_critic_phase(deps, s), {
      description: 'call no critic: a prefilter never approves a run by itself',
    }),
    otherwise: critique_step(deps, deps.seats.critic),
  });
  return [screen, judge];
}

function record_step(deps: PhaseDeps): Step<LoopState, LoopState> {
  return step('record', (s: LoopState) => record_phase(deps, s), {
    description: 'archive the iteration and rewrite the run summary',
  });
}

/** The test phase (move 1's D6, D17, D21): with the tester on, the run's
 * first iteration opens with the check as a baseline, then the tester writing
 * a failing test, then the check, which must fail on it, unless the tester
 * alone crossed the cost cap. Every other iteration passes straight through. */
function test_step(deps: FlowDeps, resumed: boolean): Step<LoopState, LoopState> {
  const { config } = deps;
  const tester = make_tester_step({
    ...(deps.seats.tester ?? { engine: deps.seats.critic.engine }),
    config,
    on_chunk: deps.renderer.tester_chunk,
  });
  const baseline = step('baseline', (s: LoopState, ctx) => baseline_phase(deps, s, ctx, resumed), {
    description: 'open the iteration, then the check once before the tester writes anything (no model call)',
  });
  const write_test = step('write_test', (s: LoopState, ctx) => test_phase(deps, tester, s, ctx), {
    description: 'run the tester, record what it wrote',
    arm: tester,
  });
  const red: Step<LoopState, LoopState> = branch({
    name: 'red',
    description: 'did the tester alone cross the cost cap?',
    when: (s: LoopState) => cost_cap_hit(config, s),
    // oxlint-disable-next-line unicorn/no-thenable
    then: step('skip_red', (s: LoopState) => skip_red_phase(deps, s), {
      description: 'record the check as skipped and build nothing',
    }),
    otherwise: step('red_check', (s: LoopState, ctx) => red_check_phase(deps, s, ctx), {
      description: "the check, which must fail on the tester's test, read against the baseline",
    }),
  });
  return branch({
    name: 'test',
    description: "does the tester open this iteration? (--tester on, the run's first)",
    when: (s: LoopState) => tester_opens(config, s),
    // oxlint-disable-next-line unicorn/no-thenable
    then: sequence([baseline, write_test, red]),
    otherwise: step('no_test', (s: LoopState) => s, { description: 'no tester this iteration' }),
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
      ],
      { name: 'verify_round' },
    ),
    otherwise: step('no_verifier', (s: LoopState) => s, { description: 'nothing to verify this iteration' }),
  });
}

/** Whether the test phase ended the run before its build: the check passed on
 * the tester's test, or the tester crossed the cost cap. */
function test_ended_run(config: ResolvedConfig, s: LoopState): boolean {
  return tester_opened(s) && (tester_passed_early(s) || cost_cap_hit(config, s));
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
    description: 'open the iteration unless the tester did, run the builder, measure the change',
    arm: builders.arm,
  });
  const skip_verify = step('skip_verify', (s: LoopState) => skip_verify_phase(deps, s), {
    description: 'record the check as skipped and call no critic',
  });
  const check = check_step(deps);
  const [screen, judge] = judged_steps(deps);
  const record = record_step(deps);

  const verify: Step<LoopState, LoopState> = branch({
    name: 'verify',
    description: 'did the build alone cross the cost cap, or flag a test conflict?',
    when: (s: LoopState) => cost_cap_hit(config, s) || s.test_conflict !== null,
    // fascicle names this arm `then`. It holds a Step object, never a function,
    // so nothing can mistake the config for a thenable.
    // oxlint-disable-next-line unicorn/no-thenable
    then: skip_verify,
    otherwise: sequence([check, screen, judge]),
  });

  const work: Step<LoopState, LoopState> = branch({
    name: 'work',
    description: 'did the test phase end the run: a green check, or the cost cap?',
    when: (s: LoopState) => test_ended_run(config, s),
    // oxlint-disable-next-line unicorn/no-thenable
    then: step('hold', (s: LoopState) => s, {
      description: 'build nothing, and leave the run to the guard',
    }),
    otherwise: sequence([build, verify]),
  });

  // A resume reruns the test phase only when iteration 1 hadn't finished.
  const test = test_step(deps, resume_from !== null);
  const verifier = deps.seats.verifier;
  // The full run's round has no tester of today's kind and no critic: the
  // build, the check, the hidden tests, then the verifier.
  const iteration: Step<LoopState, LoopState> =
    verifier === undefined
      ? sequence([test, work, hidden_step(deps), score_step(deps), record], { name: 'iteration' })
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
          : 'stop on approval over a green check and passed hidden tests, the cost cap, a gate edit, a test conflict, or a green check before any build',
    }),
    // Where the flow verifies, the guard also stops rounds that ran out, and
    // those converged on nothing.
    finish: (s, { converged }) => ({ value: s, converged: converged && !ran_out(config, s, verifies) }),
    // The full run's guard counts its rounds from the seed it last started
    // from, a resumed run's included, so the loop's own bound is the cap.
    max_rounds: verifier !== undefined ? config.max_iterations : remaining_iterations(config, resume_from),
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
 * The full run (`--verify always`): the contract seat over a copy of the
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
  const contract: Step<LoopState, LoopState> =
    (resume_from?.contract ?? null) !== null
      ? step('kept_contract', (s: LoopState) => s, { description: 'the resumed run kept its contract: no contract seat' })
      : step('contract', (s: LoopState, ctx) => contract_run_phase(deps, deps.seed_engine, s, ctx), {
          description: 'model call drafting the contract over a throwaway copy of the seed',
        });
  const tests: Step<LoopState, LoopState> =
    (resume_from?.red_first ?? null) !== null
      ? step('kept_tests', (s: LoopState) => s, { description: 'the resumed run kept its tests: no tester' })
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
      build_flow({ ...deps, seats: { ...deps.seats, review: { engine_for: deps.seed_engine } } }, resume_from),
    ],
    { name: 'half' },
  );
  return sequence(
    [
      step('open', (input: RunInput) => input.resume_from ?? initial_state(), {
        description: "the run's state: fresh, or the resumed run's",
      }),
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
    { workspace: config.workspace, baseline: deps.baseline, keep_out: [run_state_dir(config)] },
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
  const copy = { build_root: config.workspace, linked_modules: null, keep_out: [run_state_dir(config)] };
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
    env: deps.check?.env ?? command_env(env),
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
