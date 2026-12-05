/**
 * The step bodies behind the nodes of `./flow.ts`, one function per node. Each
 * takes the loop's carry-state and returns the next one. The phase modules they
 * call (`./builder.ts`, `./check/`, `./critic/`) do the work; these bodies add
 * what surrounds it: the renderer lines an operator watches, change detection,
 * git checkpoints, the per-iteration archive, and the progress events a
 * trajectory reader follows the run by.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { aborted_error } from 'fascicle';
import type { RunContext, StreamChunk, ToolApprovalHandler } from 'fascicle';
import { run_builder, TEST_CONFLICT_FILE } from './builder.js';
import type { BuilderLadder, ConfirmedFailure, PreviousRound } from './builder.js';
import { run_keep_out, with_build_copy } from './build_copy.js';
import type { CopyOutcome } from './build_copy.js';
import {
  collect_changes,
  collect_patch,
  restore_locked,
  snapshot_changes,
  tester_written,
  without_tester_edits,
} from './changes.js';
import type { CollectChangesOptions } from './changes.js';
import { run_checkride } from './check/checkride.js';
import type { CheckLaunch } from './check/checkride.js';
import { CHECK_REJECTED, rejected_check, run_command_check, skipped_check } from './check/command.js';
import { builder_rungs } from './config.js';
import { run_critic } from './critic/run.js';
import { accumulate, add_usage, phase_record } from './cost.js';
import { detect_containment } from './containment.js';
import { command_env } from './engine.js';
import type { CriticStep } from './critic/run.js';
import {
  archive_hidden_run,
  DEFAULT_HIDDEN_SHARE,
  failed_hidden_items,
  hide_tests,
  HIDDEN_RUNS_DIR,
  new_hidden_seed,
  run_hidden,
  split_hidden,
} from './hidden_tests.js';
import type { HiddenRunOptions } from './hidden_tests.js';
import { archive_holdout_log, score_build } from './holdout.js';
import {
  archive_check,
  archive_contract,
  archive_iteration,
  archive_red_first,
  archive_refuted,
  archive_seed_check,
  lock_tests,
  run_result_from_state,
} from './iteration.js';
import {
  contract_model,
  FIX_STEPS_MAX,
  FIX_STEPS_TOTAL,
  kept_steps,
  make_contract_step,
  run_contract,
  with_seed_checkout,
} from './contract/run.js';
import type { ContractDeps } from './contract/run.js';
import { archive_ledger, lead_slugs, merge_ledger, open_leads, read_ledger, settle_leads } from './ledger.js';
import {
  climb_reason,
  full_run,
  half_spent,
  half_start,
  repeated_failures,
  rung_for_build,
  steps_left,
} from './loop_state.js';
import type { Renderer } from './render/renderer.js';
import { run_mark_env } from './strays.js';
import { review_model, run_review } from './review/run.js';
import type { ReviewDeps } from './review/run.js';
import { write_run_summary } from './summary.js';
import { run_red_first_tester, tester_model } from './tester/run.js';
import type { RedFirstDeps } from './tester/run.js';
import { check_on_seed, place_tests } from './tester/seed_check.js';
import type { SeedCheckOptions } from './tester/seed_check.js';
import { landlock_exec_argv, landlock_launcher } from './landlock.js';
import { asked_share, hidden_tests_on_host, host_held_share, request_hidden, request_tests } from './hidden_host.js';
import type { TestsReply } from './hidden_host.js';
import { seatbelt_argv, unconfined_check_reason } from './seatbelt.js';
import { names_gate_command } from './verifier/gate_command.js';
import { rerun_in_seed_form, standing_line, STANDING_TESTS_DIR } from './standing_tests.js';
import type { StandingTests } from './standing_tests.js';
import {
  archive_seed_gate,
  seed_gate_red_ok,
  seed_gate_refusal,
  seed_red_of,
  seed_red_subjects,
  seed_unchanged_after,
} from './seed_gate.js';
import { config_error, denied_roots, error_kind, phase_error, seed_red_error } from './types.js';
import { archive_verdict, fold_failures, tally_verdict } from './verdict.js';
import type { CheckedReport } from './verdict.js';
import { apply_rulings, merge_narrow, record_commands, reproduce_report, rerun_recorded, standing_items } from './verifier/index.js';
import type { RecordedCommand, RegressionRun, ReproduceOptions, RulingRecord, SeedOption, VerifierReport } from './verifier/index.js';
import type { NarrowInput, NarrowOpen } from './verifier/prompt.js';
import { join_findings, run_fix_steps, run_pinner, run_prober, run_ruling, run_verifier, verifier_model } from './verifier/run.js';
import type { ProbeOutcome } from './verifier/run.js';
import type { VerifierDeps } from './verifier/run.js';
import type {
  AcceptedTest,
  ChangeSet,
  CheckResult,
  Contract,
  ContractItem,
  HiddenRun,
  HiddenShare,
  LoopState,
  StepEntry,
  PhaseRecord,
  RejectedTest,
  ResolvedConfig,
  TestConflict,
  Verdict,
} from './types.js';
import { git_checkpoint, iteration_dir, run_state_dir, state_root_within, write_atomic } from './workspace.js';
import { contain } from './workspace_tools.js';
import {
  build_root,
  copied_install_env,
  linked_install_env,
  linked_modules,
  linked_modules_env,
  mirror_package_modules,
  reset_worktree,
  worktree_branch,
} from './worktree.js';

/** A round's build starting. */
export type RoundStartEvent = { volley: 'round_start'; round: number };

/** The check starting, with the command line it runs. */
export type CheckStartEvent = { volley: 'check_start'; round: number; command: string };

/** The check's outcome. */
export type CheckEndEvent = {
  volley: 'check_end';
  round: number;
  ok: boolean;
  exit_code: number | null;
  failing_slots: string[];
  duration_ms: number;
};

/** The critic's verdict, with what it still found missing, and whether it
 * came from the tool-less fallback. */
export type VerdictEvent = {
  volley: 'verdict';
  round: number;
  verdict: Verdict;
  feedback: string;
  unmet_criteria: string[];
  degraded: boolean;
};

/** The progress events the phases emit through `ctx.emit`, discriminated by
 * `volley`, since `ctx.emit` overwrites `kind` with `'emit'`. A CLI run's
 * trajectory keeps them for a viewer, and under acp they become the round
 * lines, the verdict thought, and the rest of what the editor shows. */
export type PhaseEvent =
  | RoundStartEvent
  | CheckStartEvent
  | CheckEndEvent
  | VerdictEvent;

/** The step id the check's card is recorded under: the check step's own, in
 * `./flow.ts`, so each round's check counts as a fresh run of it and opens a
 * card of its own. */
export const CHECK_STEP_ID = 'check';

/** The raw call id and tool name of the check's card. The name sits outside
 * the workspace tools, so nothing dresses the card as one of theirs. */
const CHECK_CALL = { id: 'check', name: 'check' } as const;

function emit(ctx: RunContext, event: PhaseEvent): void {
  ctx.emit(event);
}

/** Record one chunk of the check's card, the way `model_call` records a tool
 * call's, under a streamed run only, since nothing reads a card otherwise. */
function record_check_chunk(ctx: RunContext, chunk: StreamChunk): void {
  if (ctx.streaming) ctx.trajectory.record({ kind: 'model_chunk', step_id: CHECK_STEP_ID, chunk });
}

/** The command line the check runs, or null when no check is configured. */
function check_command(config: ResolvedConfig): string | null {
  if (config.check_resolved === 'checkride') return 'pnpm exec checkride --json --digest';
  if (config.check_resolved === 'command') return config.check;
  return null;
}

/** How the check runs when the caller sets it, as `volley acp` does. Left
 * out, the check runs unasked with volley's environment less the seats' keys,
 * as on the CLI. */
export type CheckGate = {
  /** The whole environment the check runs with, in place of volley's own less
   * the seats' keys. */
  env?: Readonly<Record<string, string>>;
  /** Asked on the check's card before each check, the way a model call asks
   * before a gated tool runs. Anything short of an allow keeps the check from
   * running, and it's recorded as failed. */
  on_approval?: ToolApprovalHandler;
  /** Under `volley acp --verify always`, the root a hidden test's copies are
   * made in, beside the state root (D61 (hidden-copies-own-root)). Set, it
   * holds the tester's tests as the builder's commands are held (D60
   * (acp-tester-held)): each seed-check command and each hidden test asks
   * through `on_approval` and starts confined, and the gate check is denied
   * this root beside the state root. Left out, both start as they always
   * have. */
  hidden_root?: string;
  /** Whether the harness's re-run of a verifier's `command` asks through
   * `on_approval` before it starts, on a prompt naming the command and
   * whether it runs on the build or the seed. `volley acp` answers no for a
   * command the person allowed in the verifier's session and yes for any
   * other, which the verifier reported without running or the person
   * rejected (D77 (reruns-held), as ruled at step 63's pause). Left out, no
   * re-run asks, as on the CLI. */
  rerun_asks?: (command: string) => boolean;
};

/** What every step body closes over, fixed for the whole run. */
export type PhaseDeps = {
  config: ResolvedConfig;
  renderer: Renderer;
  /** The commit every iteration's change set is measured against, read after
   * the worktree exists and before the builder writes anything. Null when the
   * build root is not a git repo — then the run reports no changes at all
   * rather than guessing at them. */
  baseline: string | null;
  /** Set on a rebuild alone (D19 (base-only-when-differs) in
   * `.plumbbob/builds/2026-11-28-runciter-0-5-1-say-what-volley-knows-on-the-wire/`):
   * the run was given the revision its task began from and the build root
   * is already past it, so `baseline` is that revision and not HEAD, and
   * the contract seat and the tester read a checkout of it in place of a
   * copy of the build root (`with_base_checkout`). `head` is the build
   * root's own commit when the run began, which a restart goes back to. */
  rebuild?: { head: string | null };
  check?: CheckGate;
};

/** How many gate edits a warning names before it summarises the rest. */
const LISTED_GATE_EDITS = 5;

/**
 * Say what the builder reached for, every iteration. The count is an info line;
 * a gate edit is a warning, because it is the fact that changes how much a green
 * check is worth — and the operator should hear it from the harness rather than
 * discover it in the diff afterwards (the by-hand check that
 * `research/reckon-local-run-finding.md` recommends making routine).
 */
function report_changes(
  config: ResolvedConfig,
  renderer: Renderer,
  changes: ChangeSet | null,
): void {
  if (changes === null) return;
  renderer.info(
    `changes: ${String(changes.total)} file(s) changed since the run baseline` +
      (changes.truncated ? ` (listing the first ${String(changes.files.length)})` : ''),
  );
  if (changes.gate_edits.length === 0) return;
  const hidden = changes.gate_edits.length - LISTED_GATE_EDITS;
  const listed = changes.gate_edits.slice(0, LISTED_GATE_EDITS).join(', ');
  // A critique's change has no builder behind it, as far as volley knows.
  const [who, whose, edits] =
    config.mode === 'critique'
      ? ['the change under review touches', 'whether it passes', 'the change edits']
      : ['the builder changed', 'whether its work passes', 'the builder can edit'];
  renderer.warn(
    `gate edit: ${who} ${String(changes.gate_edits.length)} file(s) that decide ` +
      `${whose} — ${listed}${hidden > 0 ? ` (+${String(hidden)} more)` : ''}. ` +
      `A green check proves less when ${edits} the gate; the critic is told about ` +
      'this and the run summary records it.' +
      // The halt lands at the loop guard, after this iteration's check and
      // critic have had their say — so promise the outcome, not the timing.
      (config.fail_on_gate_edit
        ? ' This run will end without success (--fail-on-gate-edit, exit 8).'
        : ''),
  );
}

/** The environment the check runs with, and the holdout after it: the one
 * the caller set, else volley's own less the seats' keys, since both run code
 * the builder wrote. Under `--worktree` with the workspace's install linked
 * in, pnpm is told not to verify dependencies it would take for stale there. */
function check_env(deps: PhaseDeps): Record<string, string> {
  const { config } = deps;
  // Under a full run the check carries the run's mark, as the seats' sessions
  // do, so a browser its test runner leaves is stopped when the run ends
  // (`./strays.ts`). Every other run's check runs with what it always had.
  const added = { ...linked_modules_env(config.workspace, config.worktree), ...(full_run(config) ? run_mark_env(config.run_id) : {}) };
  return deps.check?.env === undefined ? command_env(process.env, added) : { ...deps.check.env, ...added };
}

/** The environment of a command the harness runs in a throwaway copy of the
 * build root: the check's, and pnpm told not to verify the install when the
 * build root carries one, linked or its own, since the copy is that install
 * at another path (`copied_install_env`, D25
 * (copied-install-not-reverified)). The check itself runs in the build
 * root, where the install was made, and keeps `check_env`. */
function copy_env(deps: PhaseDeps): Record<string, string> {
  const { config } = deps;
  const root = build_root(config.workspace, config.worktree);
  return { ...check_env(deps), ...copied_install_env(root, linked_modules(config.workspace, config.worktree)) };
}

/**
 * How the gate check starts (D56 (check-holds-no-hidden)): under `--verify
 * always` with the state root out of reach, since the check runs code the
 * builder wrote and its output reaches the next builder, and the run's hidden
 * tests and their copies sit under that root. Inside the container and on a
 * Linux host it starts through step 48's Landlock launcher, on macOS through
 * `sandbox-exec` with a profile denying the root; resolving the config
 * already refused a host where neither holds. A run without the flag starts
 * its check as it always has (C2 (baseline-holds)), and so does one with no
 * state root of its own, which resolving the config refuses under the flag.
 *
 * Under `--protocol runciter.run/1` the run directory's parent is out of
 * reach too, where every earlier run's hidden tests sit
 * (`ResolvedConfig.sealed_roots`).
 *
 * `beside` names what else is out of reach: under `volley acp` the root of
 * the hidden tests' copies, for every command but a hidden test's own (D61
 * (hidden-copies-own-root)).
 */
export function check_confinement(
  config: Pick<ResolvedConfig, 'verify' | 'state_dir' | 'sealed_roots'>,
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
  beside: readonly string[] = [],
): CheckLaunch | undefined {
  if (config.verify !== 'always' || config.state_dir === null) return undefined;
  // Under the host half no hidden test is in the container to hold the
  // check away from (D57 (fallback-on-a-mac)), and Docker Desktop's share
  // would refuse the workspace under Landlock.
  if (hidden_tests_on_host(env)) return undefined;
  // The state root, and under the protocol every run's beside it (D18
  // (all-runs-out-of-reach)).
  const deny = [...denied_roots(config), ...beside];
  if (detect_containment(env) || platform === 'linux') {
    const launcher = landlock_launcher();
    return (file, args) => landlock_exec_argv(launcher, deny, file, args);
  }
  if (platform === 'darwin') return (file, args) => seatbelt_argv(deny, file, args);
  throw config_error(unconfined_check_reason(platform));
}

/** What a full run's commands are denied beside the state root: under
 * `volley acp`, the root of the hidden tests' copies. */
function denied_beside(deps: PhaseDeps): string[] {
  const root = deps.check?.hidden_root;
  return root === undefined ? [] : [root];
}

/** How every command but a hidden test's own starts under a full run: the
 * gate check's confinement, with the hidden copies' root out of reach too
 * where the caller named one. */
function command_confinement(deps: PhaseDeps): CheckLaunch | undefined {
  return check_confinement(deps.config, process.env, process.platform, denied_beside(deps));
}

/** Run the configured check, checkride or a command, with `check_env`, and
 * confined under a full run (`check_confinement`). */
async function execute_check(deps: PhaseDeps, abort: AbortSignal, over?: string): Promise<CheckResult> {
  const { config } = deps;
  // The check gates the tree the builder actually wrote: the worktree
  // under `--worktree`, else the workspace. The seed-form re-run names a
  // throwaway copy of it instead (`over`).
  const root = over ?? build_root(config.workspace, config.worktree);
  const confine = command_confinement(deps);
  // Over a copy the install sits at another path than the one pnpm recorded.
  const env = over === undefined ? check_env(deps) : copy_env(deps);
  const options = { abort, env, ...(confine !== undefined ? { confine } : {}) };
  return config.check_resolved === 'checkride'
    ? run_checkride({ ...options, workspace: root })
    : run_command_check({ ...options, command: config.check, workspace: root });
}

/** Whether the check may run `command`: yes, unless the caller set an
 * approval and it answers no. It asks on the check's card under the command
 * line as its tool name, which titles the prompt the way the card is titled,
 * and which names none of fascicle's gated tools, so the prompt offers Allow
 * and Reject alone, never an "always" that would cover the builder's commands
 * too. A stop while it asks ends the check as a stop, not a rejection. */
async function check_allowed(
  deps: PhaseDeps,
  command: string,
  abort: AbortSignal,
): Promise<boolean> {
  return ask_first(deps, { title: command, input: { command }, id: CHECK_CALL.id }, abort);
}

/** Ask the caller's approval, when it set one, before the harness runs
 * something of its own: `title` heads the prompt and `input` is all it
 * shows. Yes with no approval set. A stop while it asks ends the run as a
 * stop, not a rejection. */
async function ask_first(
  deps: PhaseDeps,
  call: { title: string; input: Record<string, unknown>; id: string },
  abort: AbortSignal,
): Promise<boolean> {
  const approve = deps.check?.on_approval;
  if (approve === undefined) return true;
  const allowed = await approve({
    tool_name: call.title,
    input: call.input,
    tool_call_id: call.id,
    step_index: 0,
    abort,
  });
  if (abort.aborted) throw new aborted_error('check aborted');
  return allowed;
}

/** How the seed check holds the tester's tests under `volley acp` (D60
 * (acp-tester-held)): each command asks first, as the gate check asks, on a
 * prompt showing the command, and starts with the state root and the hidden
 * copies' root out of reach. Nothing off acp, where the caller named no
 * hidden root. */
function held_seed_check(deps: PhaseDeps, abort: AbortSignal): Pick<SeedCheckOptions, 'allow' | 'confine'> {
  if (deps.check?.hidden_root === undefined) return {};
  const confine = command_confinement(deps);
  return {
    allow: (test) =>
      ask_first(deps, { title: test.command, input: { command: test.command }, id: `seed_check:${test.item}` }, abort),
    ...(confine !== undefined ? { confine } : {}),
  };
}

/** How the hidden run is held under `volley acp`: each test asks first on a
 * prompt that names its item's id and nothing else of it (D62
 * (hidden-test-asks-by-id)), its copy is made in the root beside the state
 * root, and its command starts with the state root out of reach and that
 * copy in it (D61 (hidden-copies-own-root)). Off acp the copies stay under
 * the state root and a test starts as it always has. */
function held_hidden_run(
  deps: PhaseDeps,
  abort: AbortSignal,
): Pick<HiddenRunOptions, 'temp_root' | 'allow' | 'confine'> {
  const root = deps.check?.hidden_root;
  if (root === undefined) return { temp_root: hidden_runs_root(deps.config) };
  const confine = check_confinement(deps.config);
  return {
    temp_root: root,
    allow: (item) => ask_first(deps, { title: `hidden test for ${item}`, input: { item }, id: `hidden_test:${item}` }, abort),
    ...(confine !== undefined ? { confine } : {}),
  };
}

/** How the harness's own re-runs of a verifier's commands are held under a
 * full run (D77 (reruns-held)): the reproduction check, the seed re-run and
 * the regression re-run each start as the gate check does, with the state
 * root out of reach, and under `volley acp` the hidden copies' root too,
 * since each runs the builder's code and a confirmed failure's output goes
 * to the next builder. A re-run of a command the caller says must ask
 * (`rerun_asks`: under `volley acp`, one the person never allowed) asks
 * first, as the check asks; every other starts unasked. Nothing for a run
 * without `--verify always`, which re-runs nothing. */
function held_reruns(deps: PhaseDeps, abort: AbortSignal): Pick<ReproduceOptions, 'confine' | 'allow'> {
  const confine = command_confinement(deps);
  const asks = deps.check?.rerun_asks;
  let asked = 0;
  return {
    ...(confine !== undefined ? { confine } : {}),
    ...(asks !== undefined
      ? {
          allow: ({ command, on }) => {
            if (!asks(command)) return Promise.resolve(true);
            asked += 1;
            return ask_first(deps, { title: `re-run on the ${on}: ${command}`, input: { command }, id: `rerun:${String(asked)}` }, abort);
          },
        }
      : {}),
  };
}

/** Open the next iteration: advance the counter and clear every per-iteration
 * field, so nothing from the last round leaks into this one. */
function next_iteration(s: LoopState): LoopState {
  return {
    ...s,
    iteration: s.iteration + 1,
    iteration_started_at: new Date().toISOString(),
    iteration_cost_usd: 0,
    builder: null,
    critic: null,
    check: null,
    verdict: null,
    unmet_criteria: [],
    tester: null,
    holdout: null,
    restored_tests: [],
    hidden: null,
    test_conflict: null,
    verifier: null,
    review: null,
    verification: null,
    regression: null,
    repeats: [],
  };
}

/** What the builder of the iteration after `s` hears about it beyond the
 * critic's feedback: its check, whether its builder ran out of steps, and
 * each item whose hidden test failed there, by id and text alone. Null
 * before the first iteration, and before the first one after a full run's
 * restart, whose builder hears nothing of the rounds before it. A resumed
 * run's state carries the first two, read back from the last archived
 * iteration. */
/** The failures the harness confirmed in the last verification, as a seat
 * hears of them: a prober's finding held, a lean run's guard told as one. */
function round_failures(config: ResolvedConfig, s: LoopState): ConfirmedFailure[] {
  return confirmed_failures(
    s.contract,
    s.verification?.report ?? null,
    new Set(s.recorded.filter((entry) => entry.probe === true).map((entry) => entry.subject)),
    config.lean && !config.spec,
  );
}

function previous_round(config: ResolvedConfig, s: LoopState): PreviousRound | null {
  if (s.iteration === half_start(s)) return null;
  // A stepped build's session with a step still to do reads the ledger, not
  // the last check: that check ran on work not yet finished.
  if (steps_left(s) > 0) return null;
  const hidden_failed = failed_hidden_items(s.red_first?.hidden, s.hidden);
  const confirmed = round_failures(config, s);
  return {
    check: s.check,
    step_limit_hit: s.builder?.finish_reason === 'max_steps' ? config.builder_max_steps : null,
    ...(hidden_failed.length > 0 ? { hidden_failed } : {}),
    ...(confirmed.length > 0 ? { confirmed } : {}),
  };
}

/** The tail of what a confirmed failure's command printed in the harness's
 * last run of it, or nothing when no run of it exited. */
function confirmed_output(check: CheckedReport['results'][number]['check']): string {
  if (!('attempts' in check)) return '';
  const last = check.attempts.at(-1);
  return last?.kind === 'exited' ? last.output : '';
}

/** Each failure the harness confirmed in a verification, as the next builder
 * hears of it: an item's id and text, or a finding's slug and text, with the
 * command, what the verifier saw, and what the command printed. A result or
 * finding the harness didn't confirm is left out: a seat's claim alone sends
 * nothing back (D8 (harness-tallies)). */
function confirmed_failures(
  contract: Contract | null,
  report: CheckedReport | null,
  probed: ReadonlySet<string> = new Set(),
  guards = false,
): ConfirmedFailure[] {
  if (report === null) return [];
  const text = new Map((contract?.items ?? []).map((item) => [item.id, item.text]));
  const items = report.results
    .filter((result) => result.status === 'fail' && result.command !== undefined)
    .map((result) => ({
      subject: result.item,
      text: text.get(result.item) ?? '',
      command: result.command ?? '',
      // A guard that broke is told by what held on the seed, which the
      // re-run's own line wraps (`rerun_pass`).
      saw: guards ? (/^a pass in round \d+ \((.*)\); in a clean copy it now /s.exec(result.saw)?.[1] ?? result.saw) : result.saw,
      output: confirmed_output(result.check),
      // A lean run's items are its guards, and go back without their commands.
      ...(guards ? { held: true as const, guard: true as const } : {}),
    }));
  const findings = report.findings
    .filter((finding) => finding.check.outcome === 'confirmed')
    .map((finding) => ({
      subject: finding.slug,
      text: finding.text,
      command: finding.command,
      saw: finding.saw,
      output: confirmed_output(finding.check),
      // A prober's finding goes back without its command (`ConfirmedFailure`).
      ...(probed.has(finding.slug) ? { held: true as const } : {}),
    }));
  return [...items, ...findings];
}

/** What changed in the build root since the baseline, reported as it's
 * measured: the count, and a warning for any gate edit. A run measures the
 * builder's work this way after every build, and a critique measures the
 * change under review the same way, so the critic is shown one shape either
 * way. */
function measure_changes(
  deps: PhaseDeps,
  root: string,
  tester_hashes: Readonly<Record<string, string>> = {},
): ChangeSet | null {
  const { config, renderer } = deps;
  const changes = without_tester_edits(collect_changes(change_options(deps, root)), root, tester_hashes);
  report_changes(config, renderer, changes);
  return changes;
}

/** How the build root's changes are collected: from the run's baseline,
 * against the gate, leaving out a state root inside it. */
function change_options(deps: PhaseDeps, root: string): CollectChangesOptions {
  return {
    root,
    baseline: deps.baseline,
    gate_patterns: deps.config.gate_paths,
    excluded_dir: state_root_within(root, deps.config.state_dir),
  };
}

/** The next build counted, with the rung it runs at and why that rung is
 * above the last build's, read off the state the last build left. */
function climb(config: ResolvedConfig, s: LoopState, next: LoopState): LoopState {
  const builds = s.builds + 1;
  const rungs = builder_rungs(config);
  const rung = rung_for_build(rungs, builds);
  return {
    ...next,
    builds,
    rung: rung?.effort ?? null,
    rung_model: rung?.model ?? null,
    climbed: climb_reason(rungs, builds, s),
  };
}

/** The red-first tester's seat: how to get an engine for a session in its
 * copy of the seed, as `run_red_first_tester` takes it. */
export type RedFirstSeat = Pick<RedFirstDeps, 'engine_for'>;

/** `tests`: under `--verify always`, before the first build, the red-first
 * tester writes one test per contract item in a throwaway copy of the build
 * root, which is still the seed; on a rebuild, in a copy of a checkout of
 * the baseline with the build root's install linked in (D9
 * (base-is-the-seed), D20 (install-linked-in)), since the build root holds
 * an earlier attempt. The harness then runs each test alone on a
 * copy of the seed, with no model call and the check's environment: one that
 * passes there on a scenario item, or can't run, is rejected and kept in the
 * run's archive with the reason, and never reaches the workspace. A share
 * of the accepted ones (a third unless `--hidden-share` says) is kept
 * hidden: its files go to the run's state directory and never the build
 * root, to run only after a green gate (`hidden_phase`). The visible
 * accepted ones are written into the build root, recorded by hash as a
 * tester's files are, so a build that leaves them alone edited no gate, and
 * locked: hashed and copied into the run's state directory, so a build that
 * edits or deletes one has it put back before its check. Nothing is
 * committed in the workspace for them, `--git` or not, since the copy holds
 * them and the workspace may be the caller's own branch (D37
 * (no-caller-commits)). It opens no iteration: the session's spend joins the
 * run's totals, and its record is kept with the tests. */
export async function red_first_phase(
  deps: PhaseDeps,
  seat: RedFirstSeat,
  items: readonly ContractItem[],
  s: LoopState,
  ctx: RunContext,
): Promise<LoopState> {
  const { config, renderer } = deps;
  if (hidden_tests_on_host()) return red_first_from_host(deps, items, s, ctx);
  renderer.phase_start(s.iteration, 'tester');
  const root = resolve(build_root(config.workspace, config.worktree));
  const live = {
    seed_root: root,
    linked_modules: linked_modules(config.workspace, config.worktree),
    keep_out: run_keep_out(config, [config.workspace, run_state_dir(config)]),
  };
  // The session and the seed check read one seed: the build root, or on a
  // rebuild one checkout of the baseline, held until both are done.
  const write_and_check = async (copy: typeof live, env: Record<string, string>) => {
    let wrote: Awaited<ReturnType<typeof run_red_first_tester>>;
    try {
      wrote = await run_red_first_tester(
        { ...copy, config, engine_for: seat.engine_for, on_chunk: renderer.tester_chunk },
        { items },
        ctx,
      );
    } catch (err) {
      throw phase_error('tester', s.iteration, err);
    }
    if (!wrote.ok) throw phase_error('tester', s.iteration, new Error(wrote.reason));
    const { plan, notes, result } = wrote.value;
    const folded = accumulate(s, 'tester', result, tester_model(config));
    const record = folded.tester;
    if (record === null) throw phase_error('tester', s.iteration, new Error("the tester's session left no record"));
    tester_ended(renderer, s, folded, record);
    notes.forEach((note) => renderer.warn(`tester: ${note.subject} ${note.reason}`));

    const checked = await check_on_seed(plan.tests, {
      ...copy,
      env,
      abort: ctx.abort,
      ...held_seed_check(deps, ctx.abort),
    });
    return { plan, folded, record, checked };
  };
  const tried =
    deps.rebuild === undefined
      ? { ok: true as const, value: await write_and_check(live, copy_env(deps)) }
      : await with_base_checkout(deps, root, (seed) =>
          write_and_check(
            { ...live, seed_root: seed.root, linked_modules: seed.linked_modules },
            // The checkout links the build root's install whatever the run, so
            // pnpm is told not to verify it, as on the verifier's seed.
            { ...copy_env(deps), ...linked_install_env(seed.linked_modules) },
          ),
        );
  if (!tried.ok) throw phase_error('tester', s.iteration, new Error(`the seed checkout was refused: ${tried.reason}`));
  const { plan, folded, record, checked } = tried.value;
  checked.rejected.forEach((test) => renderer.warn(`tester: the test for ${test.item} was rejected: ${test.reason}`));
  const guards = checked.accepted.filter((test) => !test.seen_to_fail).map((test) => test.item);
  const archive = archive_seed_check(config, { ...checked, untested: plan.untested });
  // The hidden share is chosen from the accepted tests by a seed the record
  // keeps, and its files go to the run's state directory, never the build
  // root (D44 (share-rounds-down)).
  const choice = { share: config.hidden_share ?? DEFAULT_HIDDEN_SHARE, seed: new_hidden_seed() };
  const { visible, hidden } = split_hidden(checked.accepted, choice.share, choice.seed);
  renderer.info(
    `tests: ${String(checked.accepted.length)} accepted (${String(hidden.length)} hidden), ` +
      `${String(checked.rejected.length)} rejected, ` +
      `${String(plan.untested.length)} item(s) untested` +
      (guards.length > 0 ? `; never seen to fail, kept as a guard: ${guards.join(', ')}` : ''),
  );

  let kept: ReturnType<typeof hide_tests>;
  try {
    kept = hide_tests(run_state_dir(config), hidden, items, choice);
  } catch (err) {
    throw phase_error('tester', s.iteration, err);
  }
  return keep_red_first(deps, folded, s, {
    root,
    record,
    visible,
    rejected: checked.rejected,
    untested: plan.untested,
    archive,
    kept,
  });
}

/** Close the tester's phase on the operator's screen: its end, its spend,
 * and a warning when its cost is unknown. */
function tester_ended(renderer: Renderer, s: LoopState, folded: LoopState, record: NonNullable<LoopState['tester']>): void {
  renderer.phase_end(s.iteration, 'tester', true);
  renderer.cost_line(s.iteration, 'tester', record.cost_usd, folded.total_cost_usd);
  if (folded.cost_warned && !s.cost_warned) {
    renderer.warn('cost unavailable for this phase; recording null (run totals sum what is known)');
  }
}

/** On a rebuild, the visible tests that can be placed, and the ones stood
 * down as untested (D16 (taken-path-stands-down)): the tester wrote against
 * the baseline, and the build root may hold an earlier attempt's kept test
 * at a path it chose. A test with a file whose path is taken by other
 * content is not placed; its item is still the verifier's to judge. */
function stand_down_taken(
  root: string,
  visible: readonly AcceptedTest[],
): { visible: AcceptedTest[]; stood_down: Array<{ item: string; reason: string }> } {
  const other_content = (path: string, content: string): boolean => {
    try {
      const target = contain(root, path);
      return existsSync(target) && readFileSync(target, 'utf8') !== content;
    } catch {
      // A path that can't be read here is `place_tests`'s to refuse.
      return false;
    }
  };
  const taken = (test: AcceptedTest): string | null =>
    test.files.find((file) => other_content(file.path, file.content))?.path ?? null;
  return {
    visible: visible.filter((test) => taken(test) === null),
    stood_down: visible.flatMap((test) => {
      const path = taken(test);
      if (path === null) return [];
      const reason = `${path} is already in the build root with other content, from before this run, so its test was not placed`;
      return [{ item: test.item, reason }];
    }),
  };
}

/** Place and lock the visible red-first tests and record them, with the
 * hidden share as `kept` holds it: the tail of the `tests` step, wherever
 * its tests were written. */
function keep_red_first(
  deps: PhaseDeps,
  folded: LoopState,
  s: LoopState,
  tests: {
    root: string;
    record: NonNullable<LoopState['tester']>;
    visible: AcceptedTest[];
    rejected: RejectedTest[];
    untested: Array<{ item: string; reason: string }>;
    archive: string;
    kept: HiddenShare;
  },
): LoopState {
  const { config } = deps;
  const { root, record, kept, archive } = tests;
  const { visible, stood_down } = deps.rebuild === undefined ? { visible: tests.visible, stood_down: [] } : stand_down_taken(root, tests.visible);
  stood_down.forEach((test) => deps.renderer.warn(`tester: the test for ${test.item} was stood down: ${test.reason}`));
  const before = snapshot_changes(change_options(deps, root));
  try {
    place_tests(root, visible);
  } catch (err) {
    throw phase_error('tester', s.iteration, err);
  }
  const written = tester_written(change_options(deps, root), before);
  let lock: ReturnType<typeof lock_tests>;
  try {
    lock = lock_tests(config, visible);
  } catch (err) {
    throw phase_error('tester', s.iteration, err);
  }
  const red_first = {
    tester: record,
    accepted: visible,
    rejected: tests.rejected,
    untested: [...tests.untested, ...stood_down],
    archive,
    lock,
    hidden: kept,
  };
  // Last, once the tests are placed and locked, so a resume that finds it
  // finds them all, and runs no tester again.
  archive_red_first(config, red_first);
  return {
    ...folded,
    // An iteration's field, and this session opened none: left as it was, so
    // the first build opens round 1 itself.
    tester: s.tester,
    tester_hashes: { ...s.tester_hashes, ...written.hashes },
    red_first,
  };
}

/** The `tests` step when the host half holds the hidden tests (D57
 * (fallback-on-a-mac)): the host half runs the tester and the seed check in
 * a seat container of its own and keeps the hidden share, and this side gets
 * the visible tests whole, the rejected ones, and of each hidden test its
 * item's id and text. They are placed, locked and recorded here as the
 * tester's own would be, and the tester's spend joins the run's totals. */
async function red_first_from_host(
  deps: PhaseDeps,
  items: readonly ContractItem[],
  s: LoopState,
  ctx: RunContext,
): Promise<LoopState> {
  const { config, renderer } = deps;
  renderer.phase_start(s.iteration, 'tester');
  let reply: TestsReply;
  try {
    reply = await request_tests(items, asked_share(config), ctx.abort);
  } catch (err) {
    if (ctx.abort.aborted) throw err;
    throw phase_error('tester', s.iteration, err);
  }
  const record = reply.record;
  const cost = record.cost_usd ?? 0;
  const folded: LoopState = {
    ...s,
    tester: record,
    total_usage: add_usage(s.total_usage, record.usage),
    total_cost_usd: s.total_cost_usd + cost,
    iteration_cost_usd: s.iteration_cost_usd + cost,
    tester_cost_usd: s.tester_cost_usd + cost,
    cost_warned: s.cost_warned || record.cost_usd === null,
  };
  tester_ended(renderer, s, folded, record);
  reply.rejected.forEach((test) => renderer.warn(`tester: the test for ${test.item} was rejected: ${test.reason}`));
  const archive = archive_seed_check(config, { accepted: reply.visible, rejected: reply.rejected, untested: reply.untested });
  renderer.info(
    `tests: ${String(reply.accepted)} accepted (${String(reply.hidden.length)} hidden, held by the host half), ` +
      `${String(reply.rejected.length)} rejected, ` +
      `${String(reply.untested.length)} item(s) untested` +
      (reply.guards.length > 0 ? `; never seen to fail, kept as a guard: ${reply.guards.join(', ')}` : ''),
  );
  return keep_red_first(deps, folded, s, {
    root: resolve(build_root(config.workspace, config.worktree)),
    record,
    visible: reply.visible,
    rejected: reply.rejected,
    untested: reply.untested,
    archive,
    kept: host_held_share(reply),
  });
}

/** How a seat that reads a copy gets its engine: one built on the copy, since
 * a `claude_cli` seat works in its engine's session directory, and how to let
 * it go. */
export type SeatEngineFor = RedFirstDeps['engine_for'];

/** What the full run's contract seat reads as the goal: the prompt, and the
 * acceptance criteria when the caller gave any, unless they came as the
 * caller's items, which the seat is handed as items and must not restate. */
function contract_goal(config: ResolvedConfig): string {
  const as_items = (config.caller_items?.length ?? 0) > 0;
  return config.criteria.length === 0 || as_items
    ? config.prompt
    : `${config.prompt}\n\nAcceptance criteria:\n${config.criteria}`;
}

/** `contract`: under `--verify always`, before the tests and the first
 * build, the contract seat reads the goal and a throwaway copy of the build
 * root, which is still the seed, and drafts the items the build is judged
 * against (part 1). On a rebuild it reads a checkout of the baseline, with
 * the build root's install linked in, in that copy's place. It sees no
 * implementation, since the seed holds none, and
 * nothing it does reaches the build (keyframes C1
 * (only-the-builder-changes-the-build)). The contract is written to the
 * run's state directory by rename, where a resume reads it back, and opens
 * no iteration: the session's spend joins the run's totals, apart from the
 * other seats'. */
export async function contract_run_phase(
  deps: PhaseDeps,
  engine_for: SeatEngineFor,
  s: LoopState,
  ctx: RunContext,
): Promise<LoopState> {
  const { config, renderer } = deps;
  const n = s.iteration;
  renderer.phase_start(n, 'contract');
  const root = resolve(build_root(config.workspace, config.worktree));
  const draft = async (seed_root: string) => {
    const held = engine_for(seed_root);
    try {
      const seat_deps: ContractDeps = {
        engine: held.engine,
        config,
        seed_root,
        on_chunk: renderer.critic_chunk,
      };
      return await run_contract(
        make_contract_step(seat_deps),
        seat_deps,
        { goal: contract_goal(config), caller: config.caller_items ?? [] },
        ctx,
      );
    } catch (err) {
      throw phase_error('contract', n, err);
    } finally {
      await held.dispose();
    }
  };
  // On a rebuild the build root holds an earlier attempt, so the seat reads
  // a checkout of the baseline, which holds none (D9 (base-is-the-seed)).
  const copied =
    deps.rebuild === undefined
      ? await with_build_copy(
          {
            build_root: root,
            linked_modules: linked_modules(config.workspace, config.worktree),
            keep_out: run_keep_out(config, [config.workspace, run_state_dir(config)]),
            prefix: 'volley-contract-',
          },
          (copy) => draft(copy.root),
        )
      : await with_base_checkout(deps, root, (seed) => draft(seed.root));
  if (!copied.ok) {
    const what = deps.rebuild === undefined ? "the seed's copy was refused" : 'the seed checkout was refused';
    throw phase_error('contract', n, new Error(`${what}: ${copied.reason}`));
  }
  const drafted = copied.value;
  if (!drafted.ok) throw phase_error('contract', n, new Error(drafted.reason));
  const { contract, left_out, result } = drafted.value;
  archive_contract(config, contract);
  const next = { ...s, contract };
  const folded = result === null ? next : accumulate(next, 'contract', result, contract_model(config));
  renderer.phase_end(n, 'contract', true);
  renderer.cost_line(n, 'contract', folded.contract_record?.cost_usd ?? null, folded.total_cost_usd);
  renderer.info(contract_line(contract, left_out.length));
  return folded;
}

/** The operator's line on a drafted contract: its items, and how many drafts
 * were left out of it. */
export function contract_line(contract: Contract, left_out: number): string {
  return (
    `contract: ${String(contract.items.length)} item(s), ${contract.items.map((item) => item.id).join(', ')}` +
    (left_out > 0 ? `; ${String(left_out)} drafted item(s) left out` : '')
  );
}

/** The review seat of a run: how it gets an engine on its copy of the
 * build, as `run_review` takes it. */
export type ReviewRoundSeat = Pick<ReviewDeps, 'engine_for'>;

/** `review`: under `--verify always`, on a round the verifier is due, one
 * fresh read-only session over a throwaway copy of the build reads the
 * change's diff from the baseline for what running can't see (part 5). The
 * leads it raises on lines the change added are held for the verifier's
 * pass that follows, which reproduces them or leaves them for the ledger;
 * none reaches a builder (D18 (review-own-seat)). A change with no diff, or
 * a build root outside git, has nothing to review, and the seat isn't
 * called. Its spend joins the run's and the round's totals. */
export async function review_round_phase(
  deps: PhaseDeps,
  seat: ReviewRoundSeat,
  s: LoopState,
  ctx: RunContext,
): Promise<LoopState> {
  const { config, renderer } = deps;
  const n = s.iteration;
  const contract = s.contract;
  if (contract === null) throw phase_error('review', n, new Error('there is no contract to review against'));
  // A narrow round with nothing open has no verifier pass for a lead to go
  // to, so the review isn't called either.
  if (s.regression !== null && !narrow_open(contract, s.regression)) return { ...s, review: null };
  const root = build_root(config.workspace, config.worktree);
  const patch = collect_patch(change_options(deps, root))?.text.toString('utf8') ?? '';
  if (patch.trim() === '') return { ...s, review: null };
  renderer.phase_start(n, 'review');
  let ran: Awaited<ReturnType<typeof run_review>>;
  try {
    ran = await run_review(
      {
        build_root: resolve(root),
        linked_modules: linked_modules(config.workspace, config.worktree),
        keep_out: run_keep_out(config, [config.workspace, run_state_dir(config)]),
        ...seat,
        config,
        on_chunk: renderer.critic_chunk,
      },
      { goal: config.prompt, items: contract.items, patch },
      ctx,
    );
  } catch (err) {
    throw phase_error('review', n, err);
  }
  if (!ran.ok) throw phase_error('review', n, new Error(ran.reason));
  const { leads, dropped, result } = ran.value;
  const record = phase_record(result, review_model(config));
  const cost = record.cost_usd ?? 0;
  const kept = open_leads(leads);
  renderer.phase_end(n, 'review', true, `${String(kept.length)} lead(s)`);
  renderer.cost_line(n, 'review', record.cost_usd, s.total_cost_usd + cost);
  dropped.forEach((lead) => renderer.info(`review: dropped a lead at ${lead.lead.file}:${String(lead.lead.line)}, ${lead.reason}`));
  return {
    ...s,
    review: { record, leads: kept, dropped },
    total_usage: add_usage(s.total_usage, result.usage),
    total_cost_usd: s.total_cost_usd + cost,
    iteration_cost_usd: s.iteration_cost_usd + cost,
    cost_warned: s.cost_warned || record.cost_usd === null,
  };
}

/** What a call of the verifier's seat came to, or the phase's error: a call
 * that threw, and one refused before it ran, each fail the verifier's phase
 * of round `n`. */
async function seat_value<T>(n: number, call: () => Promise<{ ok: true; value: T } | { ok: false; reason: string }>): Promise<T> {
  const ran = await call().catch((err: unknown) => {
    throw phase_error('verifier', n, err);
  });
  if (!ran.ok) throw phase_error('verifier', n, new Error(ran.reason));
  return ran.value;
}

/** The run's state with one more session of the verifier's seat counted: a
 * prober's or a ruling's. Its spend joins the run's, the round's and the
 * verifier's totals, and the verifier's own record stays the verifier's. */
function with_seat_spend(s: LoopState, usage: Parameters<typeof add_usage>[1], record: PhaseRecord): LoopState {
  const cost = record.cost_usd ?? 0;
  return {
    ...s,
    total_usage: add_usage(s.total_usage, usage),
    total_cost_usd: s.total_cost_usd + cost,
    iteration_cost_usd: s.iteration_cost_usd + cost,
    verifier_cost_usd: s.verifier_cost_usd + cost,
    cost_warned: s.cost_warned || record.cost_usd === null,
  };
}

/** Where a session of the verifier's seat works from: the run's state
 * directory, the build root, and what a throwaway copy of it is made with,
 * the workspace and the run's state kept out of reach. */
function seat_site(config: ResolvedConfig): {
  run_dir: string;
  root: string;
  copy: Pick<VerifierDeps, 'build_root' | 'linked_modules' | 'keep_out'>;
} {
  const run_dir = run_state_dir(config);
  const root = build_root(config.workspace, config.worktree);
  return {
    run_dir,
    root,
    copy: {
      build_root: resolve(root),
      linked_modules: linked_modules(config.workspace, config.worktree),
      keep_out: run_keep_out(config, [config.workspace, run_dir]),
    },
  };
}

/** Where a lean run keeps its guards' commands: in the run's state
 * directory, which no seat that builds can read, beside the contract that
 * holds their words. */
const GUARDS_FILE = 'guards.json';

/** A lean run's guards as the record holds a standing pass: each under its
 * item's id, with the command the harness saw exit 0 on the seed. None when
 * the run pinned nothing. */
function read_guards(run_dir: string): RecordedCommand[] {
  const path = join(run_dir, GUARDS_FILE);
  if (!existsSync(path)) return [];
  const stored = JSON.parse(readFileSync(path, 'utf8')) as { guards?: RecordedCommand[] };
  return stored.guards ?? [];
}

/** Whether a lean run pins anything before its first build: `--pin`, or a
 * caller's constraint for the pinner to write a check for. */
export function pin_due(config: ResolvedConfig): boolean {
  return config.lean && (config.pin || (config.caller_items ?? []).some((item) => item.kind === 'C'));
}

/**
 * `pin`: before a lean run's first build, one session of the verifier's seat
 * over a copy of the code as it is writes a check for each behaviour the
 * build must leave alone (`run_pinner`): each of the caller's constraints
 * (`--items`), and under `--pin` what it finds beside the change. The
 * harness then runs each check itself in a clean copy of the same code and
 * keeps those that exit 0: a check that fails on the code as it is describes
 * nothing. The kept ones are the run's contract, every item a constraint,
 * and their commands go to the run's state directory, where no builder
 * reads them. Each later verified round re-runs them, and one that stops
 * passing sends the build back in words (`ConfirmedFailure.guard`).
 */
export async function pin_phase(deps: PhaseDeps, seat: VerifierRoundSeat, s: LoopState, ctx: RunContext): Promise<LoopState> {
  const { config, renderer } = deps;
  const n = s.iteration;
  const { run_dir, copy } = seat_site(config);
  const constraints = (config.caller_items ?? []).filter((item) => item.kind === 'C').map((item) => item.text);
  renderer.phase_start(n, 'contract');
  const outcome = await seat_value(n, () =>
    run_pinner(
      { ...copy, ...seat, config, on_chunk: renderer.critic_chunk },
      { goal: config.prompt, constraints, own: config.pin },
      ctx,
    ),
  );
  outcome.notes.forEach((note) => renderer.warn(`pin: ${note.subject} ${note.reason}`));
  const offered = outcome.pins.map(
    (pin, index): RecordedCommand => ({
      kind: 'item',
      subject: `C${String(index + 1)}`,
      text: pin.text,
      status: 'pass',
      command: pin.command,
      saw: pin.saw,
      round: 0,
    }),
  );
  // On the seed, which the workspace still is: no builder has run.
  const on_seed = await rerun_recorded(offered, { ...copy_run_options(deps, ctx), ...held_reruns(deps, ctx.abort) });
  const holds = new Set(on_seed.results.filter((result) => result.status === 'pass').map((result) => result.item));
  const kept = offered.filter((entry) => holds.has(entry.subject));
  offered
    .filter((entry) => !holds.has(entry.subject))
    .forEach((entry) => renderer.warn(`pin: dropped "${entry.text}": its check does not exit 0 on the code as it is`));
  // Renumbered, so the items a builder reads run C1, C2 with no gap.
  const guards = kept.map((entry, index): RecordedCommand => ({ ...entry, subject: `C${String(index + 1)}` }));
  const slugs = new Map(outcome.pins.map((pin) => [pin.command, pin.slug]));
  const contract: Contract = {
    items: guards.map((guard) => ({
      id: guard.subject,
      kind: 'C' as const,
      slug: slugs.get(guard.command) ?? 'pinned',
      text: guard.text,
      source: 'contract' as const,
    })),
    amendments: [],
  };
  archive_contract(config, contract);
  write_atomic(join(run_dir, GUARDS_FILE), `${JSON.stringify({ guards }, null, 2)}\n`);
  const record = phase_record(outcome.result, verifier_model(config));
  renderer.phase_end(n, 'contract', true, `${String(guards.length)} guard(s) of ${String(offered.length)} pinned`);
  renderer.cost_line(n, 'contract', record.cost_usd, s.total_cost_usd + (record.cost_usd ?? 0));
  return { ...with_seat_spend(s, outcome.result.usage, record), contract };
}

/** The tail of what a recorded command printed in the re-run's last run of
 * it, for the ruling call to read. */
function rerun_output(check: RegressionRun['findings'][number]['check']): string {
  if (!('attempts' in check)) return '';
  const last = check.attempts.at(-1);
  return last?.kind === 'exited' ? last.output : '';
}

/** The ruling call of a round after a fix (`--probe`): each prober finding
 * whose recorded command the re-run found still failing, and which has not
 * been ruled on before, is put to one fresh session of the prober's seat in
 * a copy of the fixed build (`run_ruling`), and the harness acts on each
 * ruling with no further model call (`apply_rulings`). Null when nothing is
 * disputed or the run has no prober. Its spend joins the run's, the round's
 * and the verifier's totals. */
async function rule_round(
  deps: PhaseDeps,
  seat: VerifierRoundSeat,
  copy: Pick<VerifierDeps, 'build_root' | 'linked_modules' | 'keep_out'>,
  root: string,
  regression: RegressionRun,
  s: LoopState,
  ctx: RunContext,
): Promise<{ folded: LoopState; record: PhaseRecord; records: RulingRecord[]; regression: RegressionRun } | null> {
  const { config, renderer } = deps;
  if (!config.probe) return null;
  const open = new Set(
    s.recorded.filter((entry) => entry.probe === true && entry.ruled !== true).map((entry) => entry.subject),
  );
  const disputed = regression.findings.filter((finding) => finding.check.outcome === 'confirmed' && open.has(finding.slug));
  if (disputed.length === 0) return null;
  const n = s.iteration;
  renderer.info(`ruling: ${disputed.map((finding) => finding.slug).join(', ')} still fail(s) after the fix, so the prober rules on each, once`);
  const outcome = await seat_value(n, () =>
    run_ruling(
      { ...copy, ...seat, config, on_chunk: renderer.critic_chunk },
      {
        goal: config.prompt,
        disputed: disputed.map((finding) => ({
          slug: finding.slug,
          text: finding.text,
          command: finding.command,
          saw: finding.saw,
          output: rerun_output(finding.check),
        })),
        diff: fix_diff(deps, root, s.verified_hashes).diff,
      },
      ctx,
    ),
  );
  outcome.notes.forEach((note) => renderer.warn(`ruling: ${note.subject} ${note.reason}`));
  const applied = await apply_rulings(regression, outcome.rulings, (recorded) =>
    rerun_recorded(recorded, { ...copy_run_options(deps, ctx), ...held_reruns(deps, ctx.abort) }),
  );
  applied.records.forEach((record) => renderer.info(`ruling: ${record.slug} ${record.ruling}, ${record.outcome}: ${record.reason}`));
  const record = phase_record(outcome.result, verifier_model(config));
  const cost = record.cost_usd ?? 0;
  renderer.cost_line(n, 'verifier', record.cost_usd, s.total_cost_usd + cost);
  return {
    folded: with_seat_spend(s, outcome.result.usage, record),
    record,
    records: applied.records,
    regression: applied.regression,
  };
}

/** The prober's session of the wide round (`--probe`): one fresh session of
 * the verifier's seat in a copy of its own, told to break the build against
 * the goal's words (`run_prober`). Its spend joins the run's, the round's
 * and the verifier's totals, and the verifier's own record stays the
 * verifier's. What comes back is the state with that spend, the session's
 * record, and its findings, which nothing has re-run yet. */
async function probe_round(
  deps: PhaseDeps,
  seat: VerifierRoundSeat,
  copy: Pick<VerifierDeps, 'build_root' | 'linked_modules' | 'keep_out'>,
  s: LoopState,
  tester_paths: readonly string[],
  ctx: RunContext,
): Promise<{ folded: LoopState; record: PhaseRecord; outcome: ProbeOutcome }> {
  const { config, renderer } = deps;
  const n = s.iteration;
  const outcome = await seat_value(n, () =>
    run_prober(
      { ...copy, ...seat, config, on_chunk: renderer.critic_chunk },
      { goal: config.prompt, ...(tester_paths.length > 0 ? { tester_paths } : {}) },
      ctx,
    ),
  );
  outcome.notes.forEach((note) => renderer.warn(`probe: ${note.subject} ${note.reason}`));
  const record = phase_record(outcome.result, verifier_model(config));
  const cost = record.cost_usd ?? 0;
  renderer.info(`probe: ${String(outcome.findings.length)} finding(s) for the harness to re-run`);
  renderer.cost_line(n, 'verifier', record.cost_usd, s.total_cost_usd + cost);
  return {
    folded: with_seat_spend(s, outcome.result.usage, record),
    record,
    outcome,
  };
}

/** The verifier seat of a run: the engine its session goes through, the
 * environment its guard and commands read, and how a `claude_cli` seat's
 * sandboxed engine is derived, as `run_verifier` takes them. */
export type VerifierRoundSeat = Pick<VerifierDeps, 'engine' | 'env' | 'sandbox_engine' | 'shell'>;

/** `verifier`: under `--verify always`, after a green gate whose hidden
 * tests all passed, one fresh verifier session in a throwaway copy of the
 * build root tries each contract item (part 4), and is handed the round's
 * review leads to reproduce. A round after a verified one is narrow: the
 * regression re-run (`regress_phase`) has already run every recorded
 * command, the session is handed only the items it left open and the
 * findings on the record with what each showed, and the fix's diff, and its
 * report joins the re-run's (`merge_narrow`); with nothing open no session
 * runs and the re-run alone is tallied. The round leaves the record the next
 * one re-runs, and the hashes its fix is read against. The harness then re-runs every command it
 * recorded in clean copies, with no model call, skipping any it refuted in
 * an earlier round (D27 (exit-code-reproduction), D33 (pass-reproduced)),
 * and tallies the round (D8 (harness-tallies)): a confirmed `fail` sends the
 * work back, with its command and what it showed, and nothing the seat says
 * ends the run. A lead the verifier turned into a confirmed finding blocks
 * as any finding does, raised by a review lead (D47 (failure-source)); every
 * other lead goes to the run's ledger, which never sends work back. The
 * tally, the contract, each item's evidence and the ledger are archived in
 * the run's state directory, the refuted commands beside them, each by
 * rename. */
export async function verifier_round_phase(
  deps: PhaseDeps,
  seat: VerifierRoundSeat,
  s: LoopState,
  ctx: RunContext,
): Promise<LoopState> {
  const { config, renderer } = deps;
  const n = s.iteration;
  const contract = s.contract;
  if (contract === null) throw phase_error('verifier', n, new Error('there is no contract to verify against'));
  const { run_dir, root, copy } = seat_site(config);
  const leads = s.review?.leads ?? [];
  const regression = s.regression;
  const items = regression === null ? contract.items : open_items(contract, regression);
  let folded = s;
  let fresh: CheckedReport | null = null;
  let probe: Awaited<ReturnType<typeof probe_round>> | null = null;
  // A wide pass always calls the seat, which refuses a contract with no
  // item; a narrow one only when an item or a finding is open.
  // The ruling call (`--probe`): a prober's finding whose recorded command
  // still fails after a fix is put to the prober's seat once, before
  // anything else reads the re-run, so the round is tallied on what the
  // ruling left standing.
  const ruled = regression === null ? null : await rule_round(deps, seat, copy, root, regression, s, ctx);
  const rerun = ruled?.regression ?? regression;
  if (ruled !== null) folded = ruled.folded;
  // The lean run (`--lean`) has no contract item and no verifier pass: its
  // round is the prober's, once, and after that the regression re-run alone.
  const verifier_due = !config.lean && (rerun === null || narrow_open(contract, rerun));
  // The prober's pass (`--probe`) is due once, on the wide round: its
  // findings set the bar, and later rounds re-run that bar and add nothing to
  // it. Probing again after each fix was tried by hand on 2026-12-03: all ten
  // probes over four builds reported four to eight defects, a build at 35 of
  // 36 hidden cases included, so the bar never stopped moving, and six later
  // fix rounds moved the hidden score by -2, -1, +1, +1, -2 and -2.
  const probe_due = config.probe && regression === null;
  const tester_paths = Object.keys(s.tester_hashes).toSorted();
  let reported: VerifierReport | null = null;
  if (verifier_due || probe_due) renderer.phase_start(n, 'verifier');
  if (verifier_due) {
    const narrow = rerun === null ? null : narrow_input(deps, root, rerun, items, s);
    let ran: Awaited<ReturnType<typeof run_verifier>>;
    try {
      ran = await run_verifier(
        { ...copy, ...seat, config, on_chunk: renderer.critic_chunk },
        {
          goal: config.prompt,
          items,
          ...(leads.length > 0 ? { leads } : {}),
          ...(tester_paths.length > 0 ? { tester_paths } : {}),
          ...(narrow !== null ? { narrow } : {}),
        },
        ctx,
      );
    } catch (err) {
      throw phase_error('verifier', n, err);
    }
    if (!ran.ok) throw phase_error('verifier', n, new Error(ran.reason));
    ran.value.notes.forEach((note) => renderer.warn(`verifier: ${note.subject} ${note.reason}`));
    folded = accumulate(folded, 'verifier', ran.value.result, verifier_model(config));
    reported = ran.value.report;
  } else {
    renderer.info(
      config.lean
        ? regression === null
          ? 'lean: no verifier pass; the prober sets the bar this round'
          : "lean: the regression re-run of the prober's findings alone tallies the round, with no model call"
        : 'verifier: nothing is open after the regression re-run, so the re-run alone tallies the round, with no verifier call',
    );
  }
  if (probe_due) {
    probe = await probe_round(deps, seat, copy, folded, tester_paths, ctx);
    folded = probe.folded;
  }
  // The prober's findings join the verifier's before the harness re-runs any
  // of them, so a finding of either seat stands or falls by the same re-run.
  const own = reported?.findings ?? [];
  const joined = join_findings(own, probe?.outcome.findings ?? []);
  const probed_now = joined.slice(own.length).map((finding) => finding.slug);
  if (reported !== null || joined.length > 0) {
    const report_in: VerifierReport = { results: reported?.results ?? [], findings: joined };
    fresh = await with_seed(deps, root, (seed) =>
      reproduce_report(report_in, {
        ...copy,
        env: copy_env(deps),
        abort: ctx.abort,
        ...held_reruns(deps, ctx.abort),
        refuted: s.refuted,
        seed,
        // The verifier runs only after a gate the harness ran green, so a
        // result it could not verify that names that gate takes its result.
        ...(s.check?.ran === true && s.check.ok
          ? { gate: { names: (command: string) => names_gate_command(command, config, root), red_on_seed: s.seed_red !== null } }
          : {}),
      }),
    );
  }
  // A lean run's guards join the record on its first verified round: each is
  // run on the build as a recorded pass is, with no model call, so one the
  // build broke stands as a confirmed failure, and every later round re-runs
  // them with the rest of the record.
  const guards = regression === null && config.lean ? read_guards(run_dir) : [];
  const guarded =
    guards.length === 0
      ? null
      : await rerun_recorded(guards, { ...copy_run_options(deps, ctx), ...held_reruns(deps, ctx.abort) });
  const report =
    guarded !== null
      ? merge_narrow(
          contract.items.map((item) => item.id),
          guarded,
          fresh,
          s.refuted,
        )
      : regression === null
      ? (fresh ?? merge_narrow([], { results: [], findings: [] }, null, s.refuted))
      : merge_narrow(
          contract.items.map((item) => item.id),
          rerun ?? regression,
          fresh,
          s.refuted,
        );
  const slugs = new Set([
    ...lead_slugs(leads),
    ...s.recorded.filter((entry) => entry.lead === true).map((entry) => entry.subject),
  ]);
  const standing = await standing_tests_rerun(deps, root, ctx);
  const verdict = tally_verdict({
    // A lean run with a spec (`--spec`) has items and no verifier pass over
    // them: its tests judge them, visible in the gate and hidden after it,
    // both passed before this round is reached. So the tally reads only what
    // the prober and the record say, with no item to call unverified.
    contract: config.lean && config.spec ? { items: [], amendments: [] } : contract,
    report,
    standing,
    gate_green: true,
    hidden: s.hidden === null ? null : { passed: s.hidden.passed, total: s.hidden.total, failed_items: s.hidden.failed_items },
    round: n,
    history: s.failures,
    lead_slugs: slugs,
  });
  const files = archive_verdict(run_dir, contract, report, verdict);
  archive_refuted(config, report.refuted);
  const settled = s.review === null ? null : settle_leads(leads, report, n);
  if (settled !== null && settled.ledger.length > 0) {
    archive_ledger(run_dir, merge_ledger(read_ledger(run_dir), settled.ledger));
    settled.ledger.forEach((entry) =>
      renderer.info(`ledger: ${entry.slug} at ${entry.file}:${String(entry.line)}, a lead the verifier did not reproduce`),
    );
  }
  if (verifier_due || probe_due) {
    renderer.phase_end(n, 'verifier', verdict.status !== 'failed', verdict.status);
    renderer.cost_line(n, 'verifier', folded.verifier?.cost_usd ?? null, folded.total_cost_usd);
  }
  renderer.info(`verdict: ${verdict.status}${verdict.reasons.length > 0 ? ` (${verdict.reasons.join('; ')})` : ''}`);
  return {
    ...folded,
    verification: {
      report,
      verdict,
      files,
      ...(settled !== null ? { leads: settled } : {}),
      ...(probe !== null ? { probe: { record: probe.record, findings: probed_now } } : {}),
      ...(ruled !== null ? { rulings: { record: ruled.record, rulings: ruled.records } } : {}),
    },
    refuted: report.refuted,
    failures: verdict.failures,
    repeats: repeated_failures(s.failures, verdict.failures, n),
    recorded: record_commands(
      report,
      n,
      slugs,
      new Set([...probed_now, ...s.recorded.filter((entry) => entry.probe === true).map((entry) => entry.subject)]),
      new Set([
        ...(ruled?.records.map((record) => record.slug) ?? []),
        ...s.recorded.filter((entry) => entry.ruled === true).map((entry) => entry.subject),
      ]),
    ),
    verified_hashes: Object.fromEntries(snapshot_changes(change_options(deps, root))),
  };
}

/**
 * The seed-form re-run of the gate (D63 (standing-tests-in-seed-form)), in a
 * full run's verified round, which is reached only after the build's own
 * gate went green: when the build changed or deleted a gate file that was on
 * the seed, the gate check runs once more, with no model call, on a
 * throwaway copy of the build with those files put back as the seed had
 * them. It starts as the round's check did, with its environment and its
 * confinement, and asks nothing under acp, where the person allowed this
 * command for this round's check already. A red one's output is kept under
 * the run's `standing_tests/`. Null when the build changed no such file,
 * the run has no gate or no baseline, or `volley verify` judges a build with
 * no run behind it.
 */
async function standing_tests_rerun(deps: PhaseDeps, root: string, ctx: RunContext): Promise<StandingTests | null> {
  const { config, renderer } = deps;
  if (config.verify !== 'always' || deps.baseline === null || check_command(config) === null) return null;
  const run_dir = run_state_dir(config);
  const standing = await rerun_in_seed_form({
    ...change_options(deps, root),
    baseline: deps.baseline,
    copy: {
      build_root: resolve(root),
      linked_modules: linked_modules(config.workspace, config.worktree),
      keep_out: run_keep_out(config, [config.workspace, run_dir]),
    },
    run_check: (copy_root) => execute_check(deps, ctx.abort, copy_root),
    archive: (check) => {
      archive_check(join(run_dir, STANDING_TESTS_DIR), check);
      return STANDING_TESTS_DIR;
    },
    abort: ctx.abort,
  });
  if (standing === null) return null;
  const line = standing_line(standing);
  if (standing.outcome === 'green') renderer.info(line);
  else renderer.warn(line);
  return standing;
}

/**
 * Run `body` with the seed a verifier's `pass` must fail on (D58
 * (pass-touches-build)): a throwaway checkout of the run's baseline, the
 * commit the worktree was made from and a restart goes back to, so nothing
 * the builder wrote reaches it and nothing it holds can be rewritten from
 * the build. The build root's `node_modules`, when it has one, is linked in,
 * and each workspace package's is mirrored in, so a command that loads a
 * dependency fails there for want of the build and not of the install. With no baseline, or a checkout git refuses, the body
 * gets the reason, and every `pass` stands as not checked against the seed.
 */
async function with_seed<T>(deps: PhaseDeps, root: string, body: (seed: SeedOption) => Promise<T>): Promise<T> {
  if (deps.baseline === null) return body({ refused: 'has no commit to check out, since the build root is not a git repository' });
  const checked_out = await with_base_checkout(deps, root, body);
  return checked_out.ok ? checked_out.value : body({ refused: `checkout was refused: ${checked_out.reason}` });
}

/** A checkout of the run's baseline and the real path of the install linked
 * into it, which a copy of it needs to keep the link; null with none. */
type BaseCheckout = { root: string; linked_modules: string | null };

/**
 * Run `body` over a throwaway checkout of the run's baseline with the build
 * root's install linked in (`link_seed_modules`, D20 (install-linked-in)):
 * the verifier's seed on every full run, and on a rebuild the seed the
 * contract seat reads and the tester writes and is checked against. It
 * holds the baseline's tracked files and nothing else of the build root, so
 * an untracked file such as a `.env` is absent. Refused, the body never
 * running, with no baseline or a checkout git refuses.
 */
async function with_base_checkout<T>(
  deps: PhaseDeps,
  root: string,
  body: (seed: BaseCheckout) => Promise<T>,
): Promise<CopyOutcome<T>> {
  const { config } = deps;
  if (deps.baseline === null) return { ok: false, reason: 'the build root has no commit to check out' };
  return with_seed_checkout(
    { workspace: config.workspace, baseline: deps.baseline, keep_out: run_keep_out(config, [run_state_dir(config)]) },
    async (seed_root) =>
      body({
        root: seed_root,
        linked_modules: link_seed_modules(root, seed_root, linked_modules(config.workspace, config.worktree)),
      }),
  );
}

/** Link the build root's install into the seed's checkout, and return its
 * path for the copy to keep the link; null when the build root has none. The
 * install is `linked`, the workspace's, when the build root's `node_modules`
 * is volley's mirror of it under `--worktree` (`linked_modules`): the mirror
 * is a directory in the build root, which a build can write into, and the
 * seed holds nothing a build wrote. Otherwise it is the build root's own
 * `node_modules`, by its real path. Each workspace package's own
 * `node_modules` is mirrored in beside it, as a worktree's is
 * (`mirror_package_modules`): the checkout holds tracked files only, and a
 * command that reads a package's install (a workspace's example typecheck)
 * would otherwise exit non-zero on the seed whatever the build did, and count
 * as needing the build. A package the seed doesn't hold gets none. */
export function link_seed_modules(root: string, seed_root: string, linked: string | null = null): string | null {
  let real: string;
  try {
    real = linked ?? realpathSync(join(root, 'node_modules'));
    symlinkSync(real, join(seed_root, 'node_modules'), 'dir');
  } catch {
    return null;
  }
  const quiet = (): void => {};
  mirror_package_modules(root, seed_root, quiet, quiet);
  return real;
}

/** The contract's items a narrow round's verifier is handed: every one the
 * regression re-run left open, in the contract's order. An item stands only
 * when its recorded `pass` reproduced (`standing_items`). */
function open_items(contract: Contract, regression: RegressionRun): ContractItem[] {
  const standing = standing_items(regression);
  return contract.items.filter((item) => !standing.has(item.id));
}

/** Whether a narrow round has anything for the verifier: an open item, or a
 * finding on the record, fixed or not, since the builder was shown its
 * command. */
function narrow_open(contract: Contract, regression: RegressionRun): boolean {
  return open_items(contract, regression).length > 0 || regression.findings.length > 0;
}

type RerunResult = RegressionRun['results'][number] | RegressionRun['findings'][number];

/** What the regression re-run showed of one recorded command, in words a
 * narrow pass is handed. */
function rerun_line(rerun: RerunResult, claimed: 'pass' | 'fail'): string {
  const check = rerun.check;
  if (check.outcome === 'fixed') return 'the recorded command now exits 0 in a clean copy';
  if (check.outcome === 'confirmed') {
    return claimed === 'pass'
      ? 'a recorded pass that now fails in a clean copy, twice: a regression'
      : 'the recorded command still fails in a clean copy, twice';
  }
  if (check.outcome === 'reproduced') return 'the recorded pass still holds in a clean copy';
  return 'reason' in check ? check.reason : 'the recorded command was not run';
}

/** A narrow pass's input: the open items and findings, each with what the
 * re-run showed of its recorded command, and the fix's diff. */
function narrow_input(
  deps: PhaseDeps,
  root: string,
  regression: RegressionRun,
  items: readonly ContractItem[],
  s: LoopState,
): NarrowInput {
  const rerun = new Map(regression.results.map((result) => [result.item, result]));
  const open_item = (item: ContractItem): NarrowOpen => {
    const result = rerun.get(item.id);
    if (result === undefined) {
      return { subject: item.id, text: item.text, command: null, rerun: 'no command of it stands on the record yet' };
    }
    return {
      subject: item.id,
      text: item.text,
      command: result.command ?? null,
      rerun: rerun_line(result, result.claimed === 'pass' ? 'pass' : 'fail'),
    };
  };
  const findings = regression.findings.map((finding): NarrowOpen => ({
    subject: finding.slug,
    text: finding.text,
    command: finding.command,
    rerun: rerun_line(finding, 'fail'),
  }));
  const fix = fix_diff(deps, root, s.verified_hashes);
  return { round: s.iteration, items: items.map(open_item), findings, diff: fix.diff, reverted: fix.reverted };
}

/** The fix: each file whose content differs from what it held at the last
 * verified round (`before`), as its section of the build's diff from the
 * baseline, and each file that went back to the baseline's content. Empty
 * outside git, where no diff is taken. */
function fix_diff(
  deps: PhaseDeps,
  root: string,
  before: Readonly<Record<string, string | null>>,
): { diff: string; reverted: string[] } {
  const options = change_options(deps, root);
  const now = snapshot_changes(options);
  const touched = new Set([...now].filter(([path, hash]) => before[path] !== hash).map(([path]) => path));
  const reverted = Object.keys(before).filter((path) => !now.has(path)).toSorted();
  if (touched.size === 0) return { diff: '', reverted };
  const patch = collect_patch(options)?.text.toString('utf8') ?? '';
  const sections = patch.split(/^(?=diff --git )/m).filter((section) => section.startsWith('diff --git '));
  const kept = sections.filter((section) => {
    const header = section.slice(0, section.indexOf('\n'));
    return [...touched].some((path) => header === `diff --git a/${path} b/${path}`);
  });
  return { diff: kept.join(''), reverted };
}

/** How a harness command runs over the build with no model call: each in a
 * throwaway copy of the build root, the workspace and the run's state kept
 * out of it, with the check's environment and the run's signal. */
function copy_run_options(deps: PhaseDeps, ctx: RunContext) {
  const { config } = deps;
  return {
    build_root: resolve(build_root(config.workspace, config.worktree)),
    linked_modules: linked_modules(config.workspace, config.worktree),
    keep_out: run_keep_out(config, [config.workspace, run_state_dir(config)]),
    env: copy_env(deps),
    abort: ctx.abort,
  };
}

/** `regress`: from the full run's second verified round, before any model
 * call in it, every command on the record runs again in clean copies of the
 * build root with the check's environment (D27 (exit-code-reproduction), D33
 * (pass-reproduced)), held as every re-run is (`held_reruns`). A recorded `pass` that now fails opens its item as a
 * confirmed failure; the rest go to the verifier's narrow pass as what each
 * command showed. A run with no record yet passes straight through. */
export async function regress_phase(deps: PhaseDeps, s: LoopState, ctx: RunContext): Promise<LoopState> {
  const { renderer } = deps;
  if (s.recorded.length === 0) return { ...s, regression: null };
  const regression = await rerun_recorded(s.recorded, { ...copy_run_options(deps, ctx), ...held_reruns(deps, ctx.abort) });
  const regressed = regression.results.filter((result) => result.claimed === 'pass' && result.status === 'fail');
  const fixed = [...regression.results, ...regression.findings].filter((entry) => entry.check.outcome === 'fixed');
  renderer.info(
    `regression: re-ran ${String(s.recorded.length)} recorded command(s) with no model call; ` +
      `${String(standing_items(regression).size)} pass(es) hold, ${String(fixed.length)} failure(s) now exit 0` +
      (regressed.length > 0 ? `, now failing: ${regressed.map((result) => result.item).join(', ')}` : ''),
  );
  return { ...s, regression };
}

/** How a restart's line names why it came. */
function restart_cause(s: LoopState, reason: ReturnType<typeof half_spent>): string {
  const round = String(s.iteration);
  if (reason !== 'repeat_failure') return `round ${round} ended with the work not accepted, at the round cap`;
  const subjects = s.failures.filter((record) => s.repeats.includes(record.key)).map((record) => record.subject);
  return `${subjects.join(', ')} failed the same way in rounds ${String(s.iteration - 1)} and ${round}`;
}

/** `restart`: the full run's first rounds ran out under `--worktree`, at the
 * round cap or on the same failure twice running (D41 (repeat-restarts)), so
 * the worktree goes back to the seed and each locked red-first test is put
 * back from the harness's copy. The rounds that follow are counted from
 * here, and the first of them is built by a session that hears nothing of
 * the ones before: no check, no failed item, no confirmed failure. The
 * contract, the tests, the refuted commands, the failure record and the
 * commands on the record are kept, so the next verified round re-runs that
 * record against the new build before any model call; its narrow pass is
 * shown the whole of the new build's diff, since nothing of the last one is
 * left to read a fix against. It makes no model call. Only the worktree is
 * ever reset, never the caller's workspace (D37 (no-caller-commits)). */
export function restart_phase(deps: PhaseDeps, s: LoopState): LoopState {
  const { config, renderer } = deps;
  const n = s.iteration;
  const reason = half_spent(config, s);
  if (!config.worktree || reason === null) {
    throw phase_error('builder', n, new Error('a restart needs --worktree and a spent first half, and has neither'));
  }
  // The commit the worktree was made from. On a rebuild that is not the
  // baseline the build is judged from: the worktree's branch began at the
  // workspace's HEAD, and going back past it would drop the caller's own
  // commits from the branch a converged run merges back.
  const seed = deps.rebuild === undefined ? deps.baseline : deps.rebuild.head;
  if (seed === null) {
    throw phase_error('builder', n, new Error("the worktree has no commit to go back to, so the run can't restart"));
  }
  try {
    reset_worktree({
      workspace: config.workspace,
      branch: worktree_branch(config.run_id),
      seed,
      warn: renderer.warn,
    });
    restore_locked(resolve(build_root(config.workspace, true)), run_state_dir(config), s.red_first?.lock ?? []);
  } catch (err) {
    throw phase_error('builder', n, err);
  }
  renderer.warn(
    `restart: ${restart_cause(s, reason)}; the worktree is back at the seed with the locked tests, and a fresh ` +
      `builder gets up to ${String(config.max_iterations)} more round(s), told nothing of the first ${String(n)}`,
  );
  // The half from the restart is read by the red-seed rule afresh.
  return { ...s, feedback: null, verified_hashes: {}, restart: { after_round: n, reason }, seed_unchanged: 0, step_ledger: [], step_note: null };
}

/** `build`: one builder session at the build's rung edits the build root, then
 * volley lifts out a test conflict it flagged, measures what it changed, its
 * tester's untouched test aside, puts back any locked red-first test the
 * build edited or deleted, and, under `--git`, checkpoints it. It opens the
 * iteration. */
/** The steps a run's first build was laid out in: those the spec seat
 * wrote, which is every step up to the first the fix-steps call added. A
 * run's fix steps are its steps past the cap on the first. */
function fix_steps_added(s: LoopState): number {
  const steps = s.contract?.steps?.length ?? 0;
  return Math.max(0, steps - (s.contract?.build_steps ?? steps));
}

/** Whether this round ends with the fix laid out as steps (`--steps`): the
 * round was verified, the harness confirmed a failure in it, no step is
 * left to do, and the run has not had its share of fix steps. */
export function fix_steps_due(config: ResolvedConfig, s: LoopState): boolean {
  if (!config.steps || (s.contract?.steps?.length ?? 0) === 0 || steps_left(s) > 0) return false;
  if (s.verification === null || s.verification.verdict.round !== s.iteration) return false;
  if (s.verification.verdict.status !== 'failed') return false;
  return fix_steps_added(s) < FIX_STEPS_TOTAL;
}

/**
 * `fix_steps` (`--steps`): after a verified round the harness's tally
 * failed, one session of the verifier's seat in a copy of the build lays the
 * fix out as steps, and they go on the end of the contract's. The rounds
 * that follow are then stepped rounds, as the first build's were: a fresh
 * builder session a step with the ledger, the hidden tests and the harness's
 * re-runs waiting for the last. The seat is told what is wrong and what was
 * seen, never a recorded command, as a builder is. A call that returns no
 * step leaves the run to its ordinary rounds.
 */
export async function fix_steps_phase(deps: PhaseDeps, seat: VerifierRoundSeat, s: LoopState, ctx: RunContext): Promise<LoopState> {
  const { config, renderer } = deps;
  if (!fix_steps_due(config, s) || s.contract === null) return s;
  const defects = round_failures(config, s).map((failure) => ({ subject: failure.subject, text: failure.text, saw: failure.saw }));
  if (defects.length === 0) return s;
  const n = s.iteration;
  const { copy } = seat_site(config);
  renderer.info(`fix steps: ${defects.map((defect) => defect.subject).join(', ')} confirmed, so the verifier's seat lays the fix out as steps`);
  const outcome = await seat_value(n, () =>
    run_fix_steps(
      { ...copy, ...seat, config, on_chunk: renderer.critic_chunk },
      {
        goal: config.prompt,
        brief: s.contract?.brief ?? null,
        done: (s.step_ledger ?? []).map((entry) => `${entry.text} (check after it: ${entry.check === 'not_run' ? 'not run' : entry.check})`),
        defects,
      },
      ctx,
    ),
  );
  outcome.left_out.forEach((note) => renderer.warn(`fix steps: no step for ${note.subject}: ${note.reason}`));
  const room = FIX_STEPS_TOTAL - fix_steps_added(s);
  const added = kept_steps(outcome.steps).slice(0, Math.min(FIX_STEPS_MAX, room));
  const record = phase_record(outcome.result, verifier_model(config));
  renderer.cost_line(n, 'verifier', record.cost_usd, s.total_cost_usd + (record.cost_usd ?? 0));
  const spent = with_seat_spend(s, outcome.result.usage, record);
  if (added.length === 0) {
    renderer.warn('fix steps: the seat returned no step, so the next round is an ordinary one');
    return spent;
  }
  const steps = s.contract.steps ?? [];
  const contract: Contract = { ...s.contract, steps: [...steps, ...added], build_steps: s.contract.build_steps ?? steps.length };
  archive_contract(config, contract);
  renderer.info(`fix steps: ${String(added.length)} step(s) added; the next ${String(added.length)} round(s) each do one`);
  return { ...spent, contract };
}

/** The ledger's entry for the step this round's session did (`--steps`),
 * taken after the check so it says how the check stood: what the step asked,
 * the session's closing words, and the files the build has changed. A round
 * with no step left to do passes through. No model call. */
export function ledger_phase(s: LoopState): LoopState {
  const steps = s.contract?.steps ?? [];
  const ledger = s.step_ledger ?? [];
  if (ledger.length >= steps.length) return s;
  const entry: StepEntry = {
    step: ledger.length + 1,
    text: steps[ledger.length] ?? '',
    summary: s.step_note ?? '',
    files: (s.changes?.files ?? []).map((file) => file.path),
    check: s.check?.ran === true ? (s.check.ok ? 'green' : 'red') : 'not_run',
    round: s.iteration,
  };
  return { ...s, step_ledger: [...ledger, entry], step_note: null };
}

export async function build_phase(
  deps: PhaseDeps,
  builders: BuilderLadder,
  s: LoopState,
  ctx: RunContext,
): Promise<LoopState> {
  const { config, renderer } = deps;
  const next = climb(config, s, next_iteration(s));
  emit(ctx, { volley: 'round_start', round: next.iteration });
  renderer.phase_start(next.iteration, 'builder');
  const rung = { model: next.rung_model, effort: next.rung };
  if (rung.model !== null || rung.effort !== null) renderer.rung(next.iteration, rung, next.climbed);
  const built = await run_builder(
    { builder: builders.at(rung), config, warn: renderer.warn },
    next,
    previous_round(config, s),
    ctx,
  );
  renderer.phase_end(built.iteration, 'builder', true);
  renderer.cost_line(
    built.iteration,
    'builder',
    built.builder?.cost_usd ?? null,
    built.total_cost_usd,
  );
  if (built.cost_warned && !s.cost_warned) {
    renderer.warn('cost unavailable for this phase; recording null (run totals sum what is known)');
  }
  // What the builder actually did, measured before the check runs — so the
  // check's verdict and the builder's reach are two independent facts about
  // the same iteration rather than one inferred from the other.
  const root = build_root(config.workspace, config.worktree);
  const test_conflict = lift_test_conflict(deps, root, built);
  const changes = measure_changes(deps, root, built.tester_hashes);
  const restored_tests = restore_tests(deps, root, built);
  if (config.git_checkpoints) {
    git_checkpoint(
      root,
      `volley iter ${String(built.iteration)}: build`,
      state_root_within(root, config.state_dir),
    );
  }
  return { ...built, changes, restored_tests, test_conflict };
}

/** The ids of the items the run has a test for, the visible ones and the
 * hidden share: the ones a builder can be told of, so the ones a flag can
 * name. */
function tested_items(s: LoopState): Set<string> {
  const record = s.red_first;
  if (record === null) return new Set();
  return new Set([...record.accepted.map((test) => test.item), ...record.hidden.tests.map((test) => test.item)]);
}

/** The ids of the items the run has: each with a test, and each on the
 * contract. */
function known_items(s: LoopState): Set<string> {
  return new Set([...tested_items(s), ...(s.contract?.items.map((item) => item.id) ?? [])]);
}

/** The two items a conflict file's first line names, of those in `items`,
 * when it names two: the build's flag that they contradict. */
function contradicting_items(text: string, items: ReadonlySet<string>): [string, string] | null {
  const first = text.split('\n', 1)[0] ?? '';
  const ids = [...new Set([...first.matchAll(/\b([SC]\d+)\b/g)].map((match) => match[1]))].filter(
    (id): id is string => id !== undefined && items.has(id),
  );
  const [a, b] = ids;
  return a !== undefined && b !== undefined ? [a, b] : null;
}

/** The first item id `text` names of those in `items`, or null when it names
 * none of them. */
function named_item(text: string, items: ReadonlySet<string>): string | null {
  const ids = [...text.matchAll(/\b([SC]\d+)\b/g)].map((match) => match[1]);
  return ids.find((id): id is string => id !== undefined && items.has(id)) ?? null;
}

/** Under `--verify always`, lift out the file a build wrote to flag a test as
 * conflicting with the goal (D13 (conflict-by-file)): it leaves the build
 * root before the change is measured, so it is no part of the work, and goes
 * to the iteration's archive, and the item it names is the run's to halt on.
 * A file that isn't a regular one (a link, say) is removed unread and still
 * flags the conflict, with no item named. Null on a build that wrote none,
 * and on every other run, where the file is only ever part of the work. */
function lift_test_conflict(deps: PhaseDeps, root: string, s: LoopState): TestConflict | null {
  const { config, renderer } = deps;
  if (config.verify !== 'always') return null;
  const path = join(root, TEST_CONFLICT_FILE);
  let regular: boolean;
  try {
    regular = lstatSync(path).isFile();
  } catch {
    return null;
  }
  let text = '';
  try {
    if (regular) text = readFileSync(path, 'utf8');
    rmSync(path, { force: true, recursive: true });
    const dir = iteration_dir(config, s.iteration);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, TEST_CONFLICT_FILE), regular ? text : '(not a regular file, so not read)\n');
  } catch (err) {
    throw phase_error('builder', s.iteration, err);
  }
  const run_dir = run_state_dir(config);
  const file = relative(run_dir, join(iteration_dir(config, s.iteration), TEST_CONFLICT_FILE));
  const contradicts = contradicting_items(text, known_items(s));
  const conflict: TestConflict = {
    item: named_item(text, tested_items(s)),
    file,
    ...(contradicts !== null ? { contradicts } : {}),
  };
  const flagged =
    contradicts !== null
      ? `${contradicts[0]} and ${contradicts[1]} as contradicting each other`
      : `${conflict.item === null ? 'a test, naming no item the run has a test for,' : `the test for ${conflict.item}`} as conflicting with the goal`;
  renderer.warn(
    `test conflict: the build flagged ${flagged}; the run stops for a person (needs_person). The note is in ${join(run_dir, file)}`,
  );
  return conflict;
}

/** Put back each locked red-first test the build edited or deleted, from the
 * harness's copy, after its change is measured (so the edit is still on the
 * record as a gate edit) and before the check, which then runs the tests the
 * seed check accepted. A run without red-first tests restores nothing. */
function restore_tests(deps: PhaseDeps, root: string, s: LoopState): LoopState['restored_tests'] {
  const lock = s.red_first?.lock ?? [];
  if (lock.length === 0) return [];
  let restored: LoopState['restored_tests'];
  try {
    restored = restore_locked(resolve(root), run_state_dir(deps.config), lock);
  } catch (err) {
    throw phase_error('builder', s.iteration, err);
  }
  restored.forEach((file) =>
    deps.renderer.warn(
      `locked test restored: the build ${file.was} ${file.path} (the test for ${file.item}); ` +
        'the check runs it as the tester wrote it, and the run summary records it.',
    ),
  );
  return restored;
}

/** `measure`: a critique's one round opens, and the change under review is
 * measured from the baseline, as a run measures the builder's work. */
export function measure_phase(deps: PhaseDeps, s: LoopState, ctx: RunContext): LoopState {
  const next = next_iteration(s);
  emit(ctx, { volley: 'round_start', round: next.iteration });
  const root = build_root(deps.config.workspace, deps.config.worktree);
  return { ...next, changes: measure_changes(deps, root) };
}

/** `skip_verify`: the build alone crossed the cost cap, or flagged a test as
 * conflicting with the goal, so the check is recorded as skipped, never as a
 * pass, and no critic is called — a doomed iteration spends nothing more. The
 * loop guard then halts the run on the conflict, or the cap. */
export function skip_verify_phase(deps: PhaseDeps, s: LoopState): LoopState {
  if (s.test_conflict === null) deps.renderer.warn('cost cap crossed during build; skipping check and critic');
  return { ...s, check: skipped_check('cost_cap') };
}

/** Open the check's card on a streamed run: the call's start, then the
 * command as its input, the two chunks `model_call` records for a tool call
 * before it runs. */
function open_check_card(ctx: RunContext, command: string): void {
  record_check_chunk(ctx, { kind: 'tool_call_start', ...CHECK_CALL, step_index: 0 });
  record_check_chunk(ctx, { kind: 'tool_call_end', id: CHECK_CALL.id, input: { command }, step_index: 0 });
}

/** Close the check's card with its result, which the card's reader renders,
 * or with the error that stopped the check before it had one. */
function close_check_card(ctx: RunContext, outcome: { result: CheckResult } | { error: unknown }): void {
  record_check_chunk(
    ctx,
    'result' in outcome
      ? { kind: 'tool_result', id: CHECK_CALL.id, output: outcome.result, step_index: 0 }
      : {
          kind: 'tool_result',
          id: CHECK_CALL.id,
          error: {
            message: outcome.error instanceof Error ? outcome.error.message : String(outcome.error),
          },
          step_index: 0,
        },
  );
}

/** `check`: the deterministic gate over the tree the builder wrote. A check
 * that runs a command emits its start and end, and on a streamed run also
 * records its card as a tool call, so a reader of the stream shows it running
 * while it runs. When the caller set an approval, the check asks on that card
 * first, and a rejected check closes it failed and is recorded as failed. */
export async function check_phase(
  deps: PhaseDeps,
  s: LoopState,
  ctx: RunContext,
): Promise<LoopState> {
  const { config, renderer } = deps;
  renderer.phase_start(s.iteration, 'check');
  const command = check_command(config);
  if (command === null) {
    renderer.info('no deterministic check configured; loop is critic-gated only');
    return { ...s, check: skipped_check('none') };
  }
  emit(ctx, { volley: 'check_start', round: s.iteration, command });
  open_check_card(ctx, command);
  try {
    const allowed = await check_allowed(deps, command, ctx.abort);
    const result = allowed
      ? await execute_check(deps, ctx.abort)
      : rejected_check(config.check_resolved);
    close_check_card(ctx, allowed ? { result } : { error: CHECK_REJECTED });
    emit(ctx, {
      volley: 'check_end',
      round: s.iteration,
      ok: result.ok,
      exit_code: result.exit_code,
      failing_slots: result.failing_slots,
      duration_ms: result.duration_ms,
    });
    renderer.phase_end(
      s.iteration,
      'check',
      result.ok,
      !allowed
        ? 'rejected'
        : result.failing_slots.length > 0
          ? `failing: ${result.failing_slots.join(', ')}`
          : undefined,
    );
    return {
      ...s,
      check: result,
      check_duration_ms: s.check_duration_ms + result.duration_ms,
      // Under --seed-gate red-ok, whether this round is one more from the
      // half's first that failed exactly as the seed did (D68
      // (red-seed-unchanged-stops)); the guard stops at two.
      // A stepped build's round did one step of the work, so a check still
      // red the seed's way after it says nothing about the workspace yet. The
      // ledger takes the step after this check, so the step is still left.
      seed_unchanged:
        steps_left(s) > 0
          ? s.seed_unchanged
          : seed_unchanged_after(s.seed_red, s.seed_unchanged, s.iteration - half_start(s), result),
    };
  } catch (err) {
    close_check_card(ctx, { error: err });
    if (error_kind(err) === 'check_error') throw err;
    throw phase_error('check', s.iteration, err);
  }
}

/**
 * `seed_gate`: the full run's gate check on the seed, once, before any seat
 * is called (D67 (seed-gate-first)). It starts as a round's check does, with
 * its environment, its confinement and, under acp, its ask on the check's
 * card. A green gate goes on. A red one stops the run by name as a config
 * error, with its output kept under the run's `seed_gate/`, unless
 * `--seed-gate red-ok` says the goal is to make it green, or the run is a
 * rebuild, whose build root is past the baseline it was given and may hold
 * the red attempt it is there to fix (D15 (rebuild-gate-goes-on) in
 * `.plumbbob/builds/2026-11-28-runciter-0-5-1-say-what-volley-knows-on-the-wire/`):
 * the check still runs in the build root, where the install is. A run with no gate
 * has nothing to check, a resumed run checked when it began, and a check the
 * person rejects leaves the seed's gate unknown, so the run goes on and says
 * so. A red seed the run goes on from is kept on the state, which checks
 * failed there, for the rule that stops a half whose first two rounds end
 * red the same way (D68 (red-seed-unchanged-stops)).
 */
export async function seed_gate_phase(
  deps: PhaseDeps,
  s: LoopState,
  ctx: RunContext,
  resumed: boolean,
): Promise<LoopState> {
  const { config, renderer } = deps;
  if (resumed) return s;
  const command = check_command(config);
  if (command === null) return s;
  renderer.info('seed gate: running the check on the seed, before any seat is called');
  open_check_card(ctx, command);
  let allowed: boolean;
  let result: CheckResult;
  try {
    allowed = await check_allowed(deps, command, ctx.abort);
    result = allowed ? await execute_check(deps, ctx.abort) : rejected_check(config.check_resolved);
    close_check_card(ctx, allowed ? { result } : { error: CHECK_REJECTED });
  } catch (err) {
    close_check_card(ctx, { error: err });
    if (error_kind(err) === 'check_error') throw err;
    throw phase_error('check', s.iteration, err);
  }
  if (!allowed) {
    renderer.warn("seed gate: the check was rejected, so the seed's gate is unknown; the run goes on");
    return s;
  }
  if (result.ok) {
    renderer.info('seed gate: green');
    return s;
  }
  const kept = archive_seed_gate(config, result);
  // On a rebuild the build root holds an earlier attempt, which may be what
  // is red and what this run is here to fix, so the run goes on as it does
  // under `--seed-gate red-ok`, and says so (D15 (rebuild-gate-goes-on)).
  if (deps.rebuild !== undefined && config.seed_gate !== 'red-ok') {
    renderer.warn(
      `seed gate: red before this run's build (${seed_red_subjects(seed_red_of(result)).join(', ')}); the build root ` +
        'is past the baseline the run was given, so the run goes on as under --seed-gate red-ok: an earlier ' +
        `attempt may be what is red. Its output is in ${kept.dir}`,
    );
    return { ...s, seed_red: seed_red_of(result) };
  }
  if (config.seed_gate !== 'red-ok') throw seed_red_error(seed_gate_refusal(result, kept.dir), kept);
  renderer.warn(seed_gate_red_ok(result, kept.dir));
  // Kept for the rounds to compare against: a half whose first two end red
  // the same way stops for a person (D68 (red-seed-unchanged-stops)).
  return { ...s, seed_red: seed_red_of(result) };
}

/** `critique`: the read-only critic's verdict, feedback, and unmet criteria. */
export async function critique_phase(
  deps: PhaseDeps,
  critic: CriticStep,
  s: LoopState,
  ctx: RunContext,
): Promise<LoopState> {
  const { renderer } = deps;
  renderer.phase_start(s.iteration, 'critic');
  const critiqued = await run_critic({ critic, config: deps.config }, s, ctx);
  if (critiqued.verdict !== null) {
    emit(ctx, {
      volley: 'verdict',
      round: critiqued.iteration,
      verdict: critiqued.verdict,
      feedback: critiqued.feedback ?? '',
      unmet_criteria: critiqued.unmet_criteria,
      degraded: critiqued.critic?.critic_degraded === true,
    });
  }
  renderer.phase_end(
    critiqued.iteration,
    'critic',
    critiqued.verdict === 'approved',
    critiqued.verdict ?? undefined,
  );
  renderer.cost_line(
    critiqued.iteration,
    'critic',
    critiqued.critic?.cost_usd ?? null,
    critiqued.total_cost_usd,
  );
  return critiqued;
}

/** `holdout`: the hidden holdout over the build, after an iteration that
 * built, whatever its check and critic said, and before `record` and any
 * worktree teardown. It runs in a throwaway copy of the build root, in a
 * private temporary directory away from the workspace and the run's state,
 * with the check's environment (`check_env`) plus `VOLLEY_BUILD_ROOT`, so
 * nothing it writes reaches a seat, a change list, the patch the archive
 * keeps, the gate-edit guard or a checkpoint. Its raw output
 * goes to the iteration's archive in the state directory and its result to
 * the carry state, which no prompt reads; the operator gets one line on
 * stderr. It emits no progress event, so nothing of it reaches a stream a
 * host shows. */
export async function holdout_phase(deps: PhaseDeps, s: LoopState, ctx: RunContext): Promise<LoopState> {
  const { config, renderer } = deps;
  if (config.holdout === null) return s;
  const run = await score_build({
    command: config.holdout,
    ...copy_run_options(deps, ctx),
  });
  const log = archive_holdout_log(config, s.iteration, run.log);
  renderer.info(`${run.line}; output in ${log}`);
  return { ...s, holdout: run.result };
}

/** `hidden`: after a green gate, the run's hidden tests, each alone in a
 * throwaway copy of the build root with its files written in, with the
 * check's environment and no model call. The copies sit under the state
 * root, which a `claude_cli` builder's sandbox can't read (D42
 * (host-builder-sandboxed)), and are gone when each test ends. The raw
 * output goes to the iteration's archive alone; the carry state keeps the
 * counts and the failed items, which the guard reads, so a failed hidden
 * test sends the work back, and of which the next builder hears only each
 * item's id and text. Each failed item joins the run's failure record as a
 * hidden test's (D47 (failure-source)). The operator gets one line, and no
 * progress event is emitted. */
export async function hidden_phase(deps: PhaseDeps, s: LoopState, ctx: RunContext): Promise<LoopState> {
  const { config, renderer } = deps;
  const share = s.red_first?.hidden;
  if (share === undefined || share.tests.length === 0) return s;
  if (share.held_by === 'host') return hidden_on_host(deps, s, share, ctx);
  const run_dir = run_state_dir(config);
  let ran: Awaited<ReturnType<typeof run_hidden>>;
  try {
    ran = await run_hidden(share, {
      build_root: resolve(build_root(config.workspace, config.worktree)),
      linked_modules: linked_modules(config.workspace, config.worktree),
      keep_out: [config.workspace, run_dir],
      // Its copies sit under the state root, so the denied roots can't be
      // where a copy must not be; no git state comes from one all the same.
      no_git_from: run_keep_out(config),
      run_dir,
      env: copy_env(deps),
      abort: ctx.abort,
      ...held_hidden_run(deps, ctx.abort),
    });
  } catch (err) {
    if (ctx.abort.aborted) throw err;
    throw phase_error('check', s.iteration, err);
  }
  const hidden = archive_hidden_run(run_dir, s.iteration, ran);
  return fold_hidden(renderer, s, hidden, `output in ${join(run_dir, hidden.log)}`);
}

/** Fold a round's hidden run into the state: its counts, and each failed
 * item into the run's failure record as a hidden test's (D47
 * (failure-source)), with the operator's one line saying where the output
 * is. */
function fold_hidden(renderer: Renderer, s: LoopState, hidden: HiddenRun, output: string): LoopState {
  const failures = fold_failures(
    s.failures,
    s.iteration,
    hidden.failed_items.map((item) => ({ source: 'hidden_test' as const, subject: item, command: null })),
  );
  renderer.info(
    `hidden tests: ${String(hidden.passed)} of ${String(hidden.total)} passed` +
      (hidden.failed_items.length > 0 ? `; failed: ${hidden.failed_items.join(', ')}` : '') +
      `; ${output}`,
  );
  return { ...s, hidden, failures, repeats: repeated_failures(s.failures, failures, s.iteration) };
}

/** The hidden run when the host half holds the tests (D57
 * (fallback-on-a-mac)): asked for across the handoff, each test run by the
 * host half alone in a container of its own, its output kept there. Back
 * come the counts and each item's outcome, which fold into the run as an
 * in-container run's do. */
async function hidden_on_host(deps: PhaseDeps, s: LoopState, share: HiddenShare, ctx: RunContext): Promise<LoopState> {
  const { config, renderer } = deps;
  let hidden: HiddenRun;
  try {
    hidden = await request_hidden(share, {
      iteration: s.iteration,
      build_root: resolve(build_root(config.workspace, config.worktree)),
      linked_modules: linked_modules(config.workspace, config.worktree),
      abort: ctx.abort,
    });
  } catch (err) {
    if (ctx.abort.aborted) throw err;
    throw phase_error('check', s.iteration, err);
  }
  return fold_hidden(renderer, s, hidden, 'output held by the host half');
}

/** Where the hidden runs' copies go: under the state root, beside the
 * runs, so the builder's sandbox keeps them out of reach with it. A run that
 * keeps its state in the workspace (`state_dir: null`) is refused the full
 * run before it starts, so this is never inside the build. */
function hidden_runs_root(config: ResolvedConfig): string {
  return join(config.state_dir ?? run_state_dir(config), HIDDEN_RUNS_DIR);
}

/** `record`: archive the iteration and rewrite the run summary, so the on-disk
 * state is consistent after every round (resume reads it back). */
export function record_phase(deps: PhaseDeps, s: LoopState): LoopState {
  const { config } = deps;
  // Taken here, inside the loop: a worktree is torn down when the run ends,
  // and the patch is what survives of what the builder wrote.
  const patch = collect_patch(change_options(deps, build_root(config.workspace, config.worktree)));
  archive_iteration(config, s, patch);
  write_run_summary(config, run_result_from_state(config, s, 'running', null));
  if (config.git_checkpoints) {
    const root = build_root(config.workspace, config.worktree);
    git_checkpoint(
      root,
      `volley iter ${String(s.iteration)}: critique (${s.verdict ?? 'skipped'})`,
      state_root_within(root, config.state_dir),
    );
  }
  return s;
}
