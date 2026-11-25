/**
 * The loop's carry-state across its life: the fresh state a run starts from,
 * the stopping rule the loop guard applies after every iteration, and the run
 * status the final state resolves to. Pure functions over `LoopState`; the
 * flow (`./flow.ts`) plugs them in.
 */
import type { CheckrideSummary } from './check/checkride.js';
import { cost_cap_hit, EMPTY_USAGE } from './cost.js';
import { run_verdict } from './verdict.js';
import type { RunVerdict } from './verdict.js';
import type {
  CheckResult,
  ClimbReason,
  FailureRecord,
  HaltReason,
  LoopState,
  ResolvedConfig,
  RestartReason,
  RunStatus,
  TesterProof,
} from './types.js';

export function initial_state(): LoopState {
  return {
    iteration: 0,
    iteration_started_at: new Date().toISOString(),
    feedback: null,
    verdict: null,
    unmet_criteria: [],
    check: null,
    changes: null,
    builder: null,
    critic: null,
    tester: null,
    tester_check: null,
    tester_changes: null,
    tester_hashes: {},
    baseline_check: null,
    tester_proof: null,
    prefilter: null,
    holdout: null,
    total_usage: EMPTY_USAGE,
    total_cost_usd: 0,
    builder_cost_usd: 0,
    critic_cost_usd: 0,
    tester_cost_usd: 0,
    prefilter_cost_usd: 0,
    check_duration_ms: 0,
    builder_max_steps_hits: 0,
    builds: 0,
    rung: null,
    rung_model: null,
    climbed: null,
    iteration_cost_usd: 0,
    halt: null,
    cost_warned: false,
    red_first: null,
    restored_tests: [],
    hidden: null,
    failures: [],
    test_conflict: null,
    contract: null,
    contract_record: null,
    contract_cost_usd: 0,
    verifier: null,
    verifier_cost_usd: 0,
    review: null,
    verification: null,
    refuted: [],
    recorded: [],
    verified_hashes: {},
    regression: null,
    repeats: [],
    restart: null,
  };
}

/** The rung build `build` (counted from 1) runs at: one rung further up the
 * ladder per build before it, the top rung repeating once it's reached. Null
 * with no ladder, which passes no effort and keeps the builder's model. An
 * effort ladder's rungs and a model and effort ladder's climb the same way. */
export function rung_for_build<Rung>(ladder: ReadonlyArray<Rung> | null, build: number): Rung | null {
  if (ladder === null || ladder.length === 0) return null;
  return ladder[Math.min(Math.max(build, 1), ladder.length) - 1] ?? null;
}

/** Why build `build` runs a rung above the build before it, read off the state
 * that build left (`previous`). That build didn't end the run, so its check
 * failed, the prefilter sent it back with no critic called, or the critic did:
 * a check that didn't fail and no prefilter rejection means the critic, which
 * is also how a resumed run reads it, since a resume keeps the last check and
 * prefilter but not the last verdict. Null when it doesn't climb, because it's
 * the first build, the ladder's top has been reached, or there is no ladder. */
export function climb_reason(
  ladder: ReadonlyArray<unknown> | null,
  build: number,
  previous: LoopState,
): ClimbReason | null {
  if (ladder === null || build < 2 || build > ladder.length) return null;
  if (previous.check?.ok === false) return 'check_failed';
  return prefilter_rejected(previous) ? 'prefilter_rejected' : 'critic_rejected';
}

/** Whether the prefilter judges this iteration: one is set, and the check
 * passed (or there is none, which leaves the gate open). A red check goes to
 * the critic as it always has. */
export function prefilter_due(config: ResolvedConfig, s: LoopState): boolean {
  return config.critic_prefilter !== null && s.check?.ok === true;
}

/** Whether this iteration's prefilter sent the work back, so the critic isn't
 * called and its feedback goes to the next build. */
export function prefilter_rejected(s: LoopState): boolean {
  return s.prefilter?.verdict === 'changes_requested' && s.critic === null;
}

/** Whether the run has no critic (`--critic none`, D26 (critic-none-baseline)):
 * `judge` calls none, and a check that ran green is the run's acceptance. */
export function critic_off(config: ResolvedConfig): boolean {
  return config.critic_preset === 'none';
}

/** Whether the run is the full run (`--verify always`): the contract, the
 * red-first tests, and a verifier after each green gate, with no critic
 * (D39 (verify-seat-flags)). */
export function full_run(config: ResolvedConfig): boolean {
  return config.verify === 'always';
}

/** What the guard reads beside the config: whether the flow verifies each
 * green build, so that acceptance waits on the harness's tally (D8
 * (harness-tallies)). Off for a flow built with no verifier, which every run
 * but the full one is. */
export type GateOptions = { verifies?: boolean };

/** Whether this iteration's work is accepted: a green check the critic
 * approved, or, with no critic, a check that ran and passed. A check that
 * never ran gates nothing, so it never accepts a run without a critic. Where
 * the flow verifies, a green check also needs the harness's tally of the
 * verifier's report to be anything but `failed`: no seat's word ends the
 * run, only what the harness reproduced. */
function accepted(config: ResolvedConfig, state: LoopState, options: GateOptions): boolean {
  if (!hidden_held(state)) return false;
  if (critic_off(config)) {
    const green = state.check?.ran === true && state.check.ok;
    if (options.verifies !== true) return green;
    return green && state.verification !== null && state.verification.verdict.status !== 'failed';
  }
  return state.check?.ok === true && state.verdict === 'approved';
}

/** Whether this iteration's verifier is due: the build ran to a green gate,
 * and every hidden test it had passed. A red gate or a failed hidden test
 * already sends the work back, so nothing is spent verifying it. */
export function verify_due(s: LoopState): boolean {
  return s.builder !== null && s.check?.ran === true && s.check.ok && hidden_held(s) && s.test_conflict === null;
}

/** Whether this iteration's hidden tests are due: the run has some, its
 * gate ran green, and the iteration built. A gate that wasn't green has
 * nothing for them to judge, and the builder hears its check first. */
export function hidden_due(s: LoopState): boolean {
  return (s.red_first?.hidden.tests.length ?? 0) > 0 && s.builder !== null && s.check?.ran === true && s.check.ok;
}

/** Whether the hidden tests let this iteration's work stand: a run with none
 * has nothing to hold, and one with some needs every one of them run this
 * iteration and passed, since they gate the verdict (keyframes C12
 * (hidden-holdout)). */
function hidden_held(s: LoopState): boolean {
  if ((s.red_first?.hidden.tests.length ?? 0) === 0) return true;
  return s.hidden !== null && s.hidden.total > 0 && s.hidden.passed === s.hidden.total;
}

/** Whether the tester opens the iteration after `s`: it's on, and this is the
 * run's first (move 1's D17). A run resumed before iteration 1 completed runs
 * it again. */
export function tester_opens(config: ResolvedConfig, s: LoopState): boolean {
  return config.tester && s.iteration === 0;
}

/** Whether the test phase opened this iteration and no build has run in it
 * yet: the tester ran, and the run has started no build. The build then works
 * in the iteration the tester opened rather than opening the next. */
export function tester_opened(s: LoopState): boolean {
  return s.tester !== null && s.builds === 0;
}

/** Whether the check passed right after the tester, before any build. A check
 * skipped for the cost cap didn't run, so it never counts. */
export function tester_passed_early(s: LoopState): boolean {
  return tester_opened(s) && s.tester_check?.ran === true && s.tester_check.ok;
}

/** The checkride slots that passed in `check`: each one its summary names as
 * run and green. Empty for any other check, or a summary checkride didn't
 * write. */
function passing_slots(check: CheckResult): Set<string> {
  if (check.runner !== 'checkride') return new Set();
  const checks = (check.summary as Partial<CheckrideSummary> | undefined)?.checks;
  if (!Array.isArray(checks)) return new Set();
  return new Set(
    checks.filter((slot) => slot.ok === true && slot.skipped !== true).map((slot) => slot.name),
  );
}

/** What the red check after the tester proves, read against the check run
 * before it (`baseline`). `newly_red`: the baseline was green, or a checkride
 * slot that passed there fails now, so the tester's test is what failed.
 * `baseline_red`: the gate was red before the tester wrote anything, and
 * nothing that passed then fails now, so the red check proves nothing about
 * its test. Null when there's nothing to read: no baseline, a check after the
 * tester that didn't run or passed (`tester_passed_early`). */
export function tester_proof_of(baseline: CheckResult | null, red: CheckResult | null): TesterProof | null {
  if (baseline === null || !baseline.ran || red === null || !red.ran || red.ok) return null;
  if (baseline.ok) return 'newly_red';
  const passed = passing_slots(baseline);
  return red.failing_slots.some((slot) => passed.has(slot)) ? 'newly_red' : 'baseline_red';
}

/** How many rounds the loop may still run: the whole budget on a fresh run, what
 * the resumed run's completed iterations left of it otherwise. The full run's
 * rounds are counted by its guard instead (`half_spent`), since its budget is
 * one per half. */
export function remaining_iterations(
  config: ResolvedConfig,
  resume_from: LoopState | null,
): number {
  return config.max_iterations - (resume_from?.iteration ?? 0);
}

/** The round the full run's current half started after: none before a
 * restart, the round the restart came after from then on. */
export function half_start(s: LoopState): number {
  return s.restart?.after_round ?? 0;
}

/** Whether the full run may still go back to the seed: once, and only under
 * `--worktree`, since the harness never resets the caller's own workspace
 * (D37 (no-caller-commits)). */
function restart_open(config: ResolvedConfig, s: LoopState): boolean {
  return config.worktree && s.restart === null;
}

/**
 * The failures open in `round` that were open in the round before it with
 * the same reproduction (D41 (repeat-restarts)), by key. `before` is the
 * record as the round found it and `after` the record folded with the
 * round's open failures: a record last seen open in the round before, whose
 * command is the one that shows it now, is the same failure twice. A hidden
 * test has no command a seat may see, so the same item's hidden test failing
 * twice is its repeat. A round whose gate was red folds nothing, so a
 * failure on either side of it is not one in consecutive rounds.
 */
export function repeated_failures(
  before: readonly FailureRecord[],
  after: readonly FailureRecord[],
  round: number,
): string[] {
  const last = new Map(before.filter((record) => record.last_round === round - 1).map((record) => [record.key, record.command]));
  return after
    .filter((record) => record.last_round === round && !record.gone_at_end)
    .filter((record) => last.has(record.key) && last.get(record.key) === record.command)
    .map((record) => record.key);
}

/** Why the full run's current half is spent, or null while it has a round
 * left: the same failure in two consecutive rounds, which ends the first
 * half early where a restart can follow it, or `max_iterations` rounds run
 * since the half started. A repeat with no restart to follow changes
 * nothing, and the half runs to its cap. */
export function half_spent(config: ResolvedConfig, s: LoopState): RestartReason | null {
  if (restart_open(config, s) && s.repeats.length > 0) return 'repeat_failure';
  return s.iteration - half_start(s) >= config.max_iterations ? 'round_cap' : null;
}

/** Did this iteration's builder edit the gate that judges it, with the operator
 * having asked for that to stop the run? Reported either way (the critic prompt
 * and the summary always carry it); only `--fail-on-gate-edit` makes it fatal. */
function gate_edit_halt(config: ResolvedConfig, state: LoopState): boolean {
  return config.fail_on_gate_edit && (state.changes?.gate_edits.length ?? 0) > 0;
}

/** What the guard rules on one iteration's state, the round budget aside:
 * whether its work is accepted, and what halts the run.
 * Success wins when it and the cap land on the same iteration.
 *
 * A gate edit is the one condition that *beats* success rather than losing to
 * it: the run passed a check the builder had rewritten, so the pass is exactly
 * what is in question. It stops the run instead of iterating, because a model
 * that just edited the gate is not a promising candidate to be asked again.
 * A test conflict beats everything: that build's work went unchecked, and the
 * item it named is a person's to rule on (D13 (conflict-by-file)). */
function ruling(config: ResolvedConfig, state: LoopState, options: GateOptions): { success: boolean; halt: HaltReason } {
  const conflict = state.test_conflict !== null;
  const gate_edit = gate_edit_halt(config, state);
  const success = accepted(config, state, options) && !gate_edit && !conflict;
  const halt = conflict
    ? 'test_conflict'
    : gate_edit
      ? 'gate_edit'
      : tester_passed_early(state)
        ? 'tester_passed_early'
        : !success && cost_cap_hit(config, state)
          ? 'cost_cap'
          : null;
  return { success, halt };
}

/** Whether a flow that verifies has run its current half out: the work is
 * not accepted, nothing halts the run, and the half is spent. Never so for a
 * flow that doesn't verify, whose budget is the loop's `max_rounds`. */
export function ran_out(config: ResolvedConfig, state: LoopState, options: GateOptions = {}): boolean {
  if (options.verifies !== true) return false;
  const { success, halt } = ruling(config, state, options);
  return !success && halt === null && half_spent(config, state) !== null;
}

/** Whether the full run goes back to the seed for a fresh builder now: its
 * first half ran out, under `--worktree`, with its one restart not yet
 * taken. Read off the state alone, so a resumed run comes to the same
 * answer the run that stopped would have. */
export function restart_due(config: ResolvedConfig, s: LoopState): boolean {
  return full_run(config) && restart_open(config, s) && ran_out(config, s, { verifies: true });
}

/** Whether a run resumed from `s` has a round left: iterations under the cap,
 * and for the full run a round left in its half, or a restart due. */
export function rounds_remain(config: ResolvedConfig, s: LoopState): boolean {
  if (!full_run(config)) return s.iteration < config.max_iterations;
  return s.iteration - half_start(s) < config.max_iterations || restart_due(config, s);
}

/** All stopping conditions live here: acceptance (`accepted`), cost cap, the gate
 * edit refusal, a tester's test passing before any build, a build's flag that
 * a test conflicts with the goal (`ruling`), and the iteration budget:
 * implicitly via `max_rounds`, or, where the flow verifies, the half the run
 * is in running out (`ran_out`), which stops the rounds with nothing
 * accepted and no halt. */
export function gate(
  config: ResolvedConfig,
  state: LoopState,
  options: GateOptions = {},
): { stop: boolean; state: LoopState } {
  const { success, halt } = ruling(config, state, options);
  return {
    stop: success || halt !== null || ran_out(config, state, options),
    state: { ...state, halt },
  };
}

/** A full run's ending as the harness tallies it from the final state
 * (`run_verdict`), or null for a run that ended on a halt of its own (a gate
 * edit, the cost cap), which keeps its status. A conflict file that named two
 * items is the build's flag that they contradict. */
export function run_verdict_of(value: LoopState, converged: boolean): RunVerdict | null {
  if (value.halt !== null && value.halt !== 'test_conflict') return null;
  const contradicts = value.test_conflict?.contradicts ?? null;
  return run_verdict({
    converged,
    last: value.verification?.verdict.status ?? null,
    conflict: contradicts === null ? value.test_conflict : null,
    contradiction: contradicts,
    failures: value.failures,
    repeats: value.repeats,
    restart_after: value.restart?.after_round ?? null,
  });
}

/** The status a finished run ends on. A full run (`--verify always`, read
 * off `config`) ends on one of the four the harness tallies, unless a halt
 * of its own ended it; every other run keeps `success` and
 * `budget_exhausted`. */
export function status_of(
  value: LoopState,
  converged: boolean,
  config?: Pick<ResolvedConfig, 'verify'>,
): RunStatus {
  if (value.halt === 'test_conflict') return 'needs_person';
  if (value.halt === 'gate_edit') return 'gate_edit_blocked';
  if (value.halt === 'tester_passed_early') return 'tester_passed_early';
  if (value.halt === 'cost_cap') return 'cost_cap_reached';
  if (config?.verify === 'always') {
    const ending = run_verdict_of(value, converged);
    if (ending !== null) return ending.status;
  }
  return converged ? 'success' : 'budget_exhausted';
}
