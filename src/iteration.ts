/**
 * Iteration archiving, run-level summary, and resume-state recovery.
 * `feedback.md` and `verdict` are harness-written projections
 * of the critic's validated structured output.
 */
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { PATCH_CAP_BYTES } from './changes.js';
import type { RunPatch } from './changes.js';
import { read_failing_artifacts } from './check/checkride.js';
import type { CheckrideSummary, CheckrideSummaryCheck } from './check/checkride.js';
import { EFFORT_RUNGS, ladder_rung_text } from './config.js';
import { print_items } from './contract/index.js';
import { EMPTY_USAGE } from './cost.js';
import { shown } from './render/format.js';
import { full_run_extras, verify_summary_of } from './summary.js';
import { config_error } from './types.js';
import type {
  AcceptedTest,
  BuilderPermissionMode,
  BuilderProvider,
  CheckArtifact,
  CheckResult,
  ClimbReason,
  Contract,
  CriticProvider,
  EffortRung,
  LockedFile,
  LoopState,
  PhaseRecord,
  RedFirstRecord,
  RejectedTest,
  ResolvedConfig,
  RunResult,
  RunStatus,
  Verdict,
  Verification,
  VolleyConfig,
} from './types.js';
import { detect_containment } from './containment.js';
import { config_signed } from './trust.js';
import {
  CONFIG_SIGNATURE,
  iteration_dir,
  keep_in_run,
  RUN_ID_PATTERN,
  run_state_dir,
  state_path,
  write_atomic,
} from './workspace.js';
import type { StateLocation } from './workspace.js';

function write_json(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function persist_verdict_files(
  config: ResolvedConfig,
  feedback: string,
  verdict: Verdict,
): void {
  writeFileSync(state_path(config, 'feedback.md'), feedback.endsWith('\n') ? feedback : `${feedback}\n`);
  writeFileSync(state_path(config, 'verdict'), `${verdict}\n`);
}

function phase_summary(record: PhaseRecord | null): Record<string, unknown> | null {
  if (record === null) return null;
  return {
    provider: record.provider,
    model: record.model,
    session_id: record.session_id,
    duration_ms: record.duration_ms,
    usage: record.usage,
    cost_usd: record.cost_usd,
    cost_source: record.cost_source,
    finish_reason: record.finish_reason,
    tool_calls: record.tool_calls,
    salvaged_tool_calls: record.salvaged_tool_calls,
    // Salvage rate (a health metric): the share of tool calls recovered from
    // assistant text. A high rate on a local run means the model's native
    // tool-call encoding is drifting from its runtime's parser (pin them as one
    // unit). 0 when the phase made no tool calls (the CLI builder's own loop).
    salvage_rate: record.tool_calls === 0 ? 0 : record.salvaged_tool_calls / record.tool_calls,
    // Turns cut off at the builder's output cap before a tool call. Emitted
    // only when there were any. Additive.
    ...(record.truncated_turns !== undefined ? { truncated_turns: record.truncated_turns } : {}),
    // Degradation-ladder bookkeeping, critic-only: the provider-error
    // retries that preceded this verdict, their cause, whether it was rendered
    // by the tool-less fallback, and why. Emitted only when set, so the builder
    // record and old summary consumers are untouched. `critic_degraded` and
    // `degrade_cause` are the on-disk half of the contract — the comparison
    // block reads them back from here.
    ...(record.retries !== undefined ? { retries: record.retries } : {}),
    ...(record.retry_cause_kind !== undefined
      ? { retry_cause_kind: record.retry_cause_kind }
      : {}),
    ...(record.critic_degraded === true ? { critic_degraded: true } : {}),
    ...(record.degrade_cause !== undefined ? { degrade_cause: record.degrade_cause } : {}),
    // The critic's findings about the tester's test. Emitted only when it named
    // any. Additive.
    ...(record.test_findings !== undefined ? { test_findings: record.test_findings } : {}),
    // The prefilter's verdict, on its record alone, since its approval is
    // never the iteration's. Prefilter-only. Additive.
    ...(record.verdict !== undefined ? { verdict: record.verdict } : {}),
    // The seat asked for an effort its provider drops. Emitted only when it
    // did. Additive.
    ...(record.effort_ignored === true ? { effort_ignored: true } : {}),
    // Model speed, where fascicle could time the turns (never `claude_cli`).
    // Emitted only when measured. Additive.
    ...(record.throughput !== undefined ? { throughput: record.throughput } : {}),
    // Each builder turn's request size, timing split, and tool output sizes,
    // so a session's growth can be read back (#7). Builder-only. Additive.
    ...(record.steps !== undefined ? { steps: record.steps } : {}),
  };
}

/** A check as the iteration archive records it, its artifacts aside. */
function check_summary(check: CheckResult | null): Record<string, unknown> | null {
  return check === null
    ? null
    : {
        ran: check.ran,
        runner: check.runner,
        ok: check.ok,
        exit_code: check.exit_code,
        duration_ms: check.duration_ms,
        failing_slots: check.failing_slots,
      };
}

/** The suffix every archived tester file carries. The state directory can sit
 * inside the build root (`state_dir` null is the legacy `<workspace>/.volley/`,
 * and `--state-dir` may name a path in the tree), and a runner that scans the
 * tree would otherwise find the copy of a test at `.../tester/test/a.test.mjs`
 * and run it, with its relative imports resolving to nothing. A name no test
 * glob, package manifest or module loader reads keeps the copy inert wherever
 * the state directory is. */
const ARCHIVED_SUFFIX = '.archived';

/** What `tester/` keeps at most, in file bytes: the patch's cap, so the archive
 * stays small for the disk whatever the tester wrote. */
export const TESTER_CAP_BYTES = PATCH_CAP_BYTES;

/** Where an iteration's `tester/` marker lists what the cap left out. */
export const TESTER_TRUNCATED_FILE = 'TRUNCATED.txt';

/** Keep a copy of each file the tester wrote in iteration `iteration`'s
 * archive, under `tester/` at its path relative to the build root plus
 * `ARCHIVED_SUFFIX`. A Claude seat's trajectory doesn't record tool inputs, and
 * a worktree is gone when the run ends, so this is the one place the test
 * survives as written. It reads `root` and writes only the state directory. A
 * path that is gone (the tester deleted it), isn't a regular file, or would
 * land outside `tester/` is left out. Files are kept whole, in order, until
 * `TESTER_CAP_BYTES` is spent; a file that would pass it is not kept, and
 * `TRUNCATED.txt` says which and at what size. Returns the paths it kept. */
export function archive_tester_files(
  config: ResolvedConfig,
  iteration: number,
  root: string,
  paths: ReadonlyArray<string>,
): string[] {
  const target = join(iteration_dir(config, iteration), 'tester');
  const kept: string[] = [];
  const left_out: string[] = [];
  let size = 0;
  for (const path of paths) {
    const destination = join(target, `${path}${ARCHIVED_SUFFIX}`);
    if (relative(target, destination).startsWith('..')) continue;
    try {
      const source = join(root, path);
      const stat = lstatSync(source);
      if (!stat.isFile()) continue;
      if (size + stat.size > TESTER_CAP_BYTES) {
        left_out.push(path);
        continue;
      }
      mkdirSync(dirname(destination), { recursive: true });
      copyFileSync(source, destination);
      size += stat.size;
      kept.push(path);
    } catch {
      // Evidence, never a precondition: a file that can't be copied is left out.
    }
  }
  if (left_out.length > 0) {
    try {
      mkdirSync(target, { recursive: true });
      writeFileSync(
        join(target, TESTER_TRUNCATED_FILE),
        `# volley: tester files past the ${String(TESTER_CAP_BYTES)}-byte cap were not kept\n${left_out.join('\n')}\n`,
      );
    } catch {
      // Same: the marker is evidence too.
    }
  }
  return kept;
}

/** Where a run's red-first tests are recorded, under its state directory. */
const TESTS_DIR = 'tests';

/** The record of the seed check, as a path from the run's state directory. */
export const SEED_CHECK_FILE = join(TESTS_DIR, 'seed_check.json');

/** A checked test as the record lists it: everything but its files' bodies,
 * which a reader finds in the build root (accepted) or beside the record
 * (rejected). */
function test_entry<T extends { files: ReadonlyArray<{ path: string }> }>(test: T): Omit<T, 'files'> & { files: string[] } {
  return { ...test, files: test.files.map((file) => file.path) };
}

/**
 * Record what the seed check made of the red-first tester's tests, in the
 * run's state directory: `tests/seed_check.json` lists every accepted test
 * (with whether it was seen to fail), every rejected one with its reason, and
 * every untested item, each test with its command and how its run on the seed
 * ended. A rejected test's files never reach the workspace, so each is kept
 * here as written, at `tests/rejected/<item>/<its path>.archived`, the suffix
 * keeping it inert as it does a tester's file in an iteration's archive. The
 * record is written by rename, since a resume reads it back. Returns
 * `SEED_CHECK_FILE`.
 */
export function archive_seed_check(
  config: ResolvedConfig,
  checked: {
    accepted: ReadonlyArray<AcceptedTest>;
    rejected: ReadonlyArray<RejectedTest>;
    untested: ReadonlyArray<{ item: string; reason: string }>;
  },
): string {
  const run_dir = run_state_dir(config);
  mkdirSync(join(run_dir, TESTS_DIR), { recursive: true });
  for (const test of checked.rejected) {
    const target = join(run_dir, TESTS_DIR, 'rejected', test.item);
    for (const file of test.files) {
      const destination = join(target, `${file.path}${ARCHIVED_SUFFIX}`);
      if (relative(target, destination).startsWith('..')) continue;
      mkdirSync(dirname(destination), { recursive: true });
      write_atomic(destination, file.content);
    }
  }
  write_atomic(
    join(run_dir, SEED_CHECK_FILE),
    `${JSON.stringify(
      {
        accepted: checked.accepted.map(test_entry),
        rejected: checked.rejected.map(test_entry),
        untested: checked.untested,
      },
      null,
      2,
    )}\n`,
  );
  return SEED_CHECK_FILE;
}

/** The lock on the accepted red-first tests, as a path from the run's state
 * directory: every locked file with its item, its hash and its copy. */
export const TEST_LOCK_FILE = join(TESTS_DIR, 'lock.json');

/** Where the lock's copies are kept, under the run's state directory. */
const LOCKED_DIR = join(TESTS_DIR, 'locked');

/**
 * Lock the accepted red-first tests before the first build: each of their
 * files is hashed and copied into the run's state directory, at
 * `tests/locked/<its path>.archived`, and `tests/lock.json` lists them. A
 * build that edits or deletes one is undone from that copy
 * (`restore_locked` in `./changes.ts`), and nothing is committed in the
 * workspace to hold them (D37 (no-caller-commits)): the run folder is the
 * harness's, while the workspace may be the caller's own branch. Every copy
 * and the list are written by rename, since a resume reads them back
 * (D14 (atomic-verdict-writes)). A path that would land outside the lock's
 * folder throws: the lock can't hold it, so the test can't be trusted to
 * stay as written. Returns the locked files in the order the tests came in.
 */
export function lock_tests(config: ResolvedConfig, accepted: ReadonlyArray<AcceptedTest>): LockedFile[] {
  const run_dir = run_state_dir(config);
  const lock: LockedFile[] = [];
  for (const test of accepted) {
    for (const file of test.files) {
      const copy = join(LOCKED_DIR, `${file.path}${ARCHIVED_SUFFIX}`);
      keep_in_run(
        run_dir,
        LOCKED_DIR,
        copy,
        file.content,
        `the test for ${test.item} can't be locked: ${file.path} leaves the build root`,
      );
      lock.push({
        item: test.item,
        path: file.path,
        sha256: createHash('sha256').update(file.content).digest('hex'),
        copy,
      });
    }
  }
  mkdirSync(join(run_dir, TESTS_DIR), { recursive: true });
  write_atomic(join(run_dir, TEST_LOCK_FILE), `${JSON.stringify({ files: lock }, null, 2)}\n`);
  return lock;
}

/** The full run's contract as its seat drafted it, as a path from the run's
 * state directory: what a resume reads back, so the contract seat runs once
 * a run. `contract.md` beside it is the same items in keyframes form, for a
 * person. */
const CONTRACT_FILE = 'contract.json';

/** The full run's red-first tests as the harness holds them after the seed
 * check (visible, hidden by hash, rejected and untested), as a path from the
 * run's state directory, which a resume reads back so the tester runs once
 * a run. */
const RED_FIRST_FILE = join(TESTS_DIR, 'red_first.json');

/** The commands the harness refuted across the full run's rounds, as a path
 * from the run's state directory, which a resume reads back so a refuted
 * command never runs again. */
const REFUTED_FILE = 'refuted.json';

/** Write the full run's contract, by rename (D14 (atomic-verdict-writes)):
 * `contract.json`, which a resume reads, and `contract.md`, its items in
 * keyframes form. */
export function archive_contract(config: ResolvedConfig, contract: Contract): void {
  const run_dir = run_state_dir(config);
  mkdirSync(run_dir, { recursive: true });
  write_atomic(join(run_dir, CONTRACT_FILE), `${JSON.stringify(contract, null, 2)}\n`);
  write_atomic(join(run_dir, 'contract.md'), `# Contract\n\n${print_items(contract.items)}`);
}

/** Write the full run's red-first record, by rename, once its tests are
 * placed and locked. It holds no hidden test's body, only the paths and
 * hashes of the harness's own copies, as the run's state does. */
export function archive_red_first(config: ResolvedConfig, record: RedFirstRecord): void {
  const run_dir = run_state_dir(config);
  mkdirSync(join(run_dir, TESTS_DIR), { recursive: true });
  write_atomic(join(run_dir, RED_FIRST_FILE), `${JSON.stringify(record, null, 2)}\n`);
}

/** Write the run's refuted commands, by rename, after each verification. */
export function archive_refuted(config: ResolvedConfig, refuted: LoopState['refuted']): void {
  write_atomic(state_path(config, REFUTED_FILE), `${JSON.stringify({ refuted }, null, 2)}\n`);
}

/** What a resumed full run reads back from its state directory: the
 * contract, the red-first tests, the refuted commands, and from the last
 * completed iteration its failure record, its hidden run and its
 * verification, which the next builder hears of, and the record of commands
 * the next round re-runs, with the hashes its narrow pass's diff is read
 * against, the failures it saw twice running, and its restart, which say
 * which half the run stopped in. Each is what the run had
 * before it stopped, or none when it hadn't got that far. */
function archived_full_run(
  run: StateLocation,
  completed: number,
): Pick<
  LoopState,
  | 'contract'
  | 'red_first'
  | 'refuted'
  | 'failures'
  | 'hidden'
  | 'verification'
  | 'recorded'
  | 'verified_hashes'
  | 'repeats'
  | 'restart'
> {
  const contract = read_json(state_path(run, CONTRACT_FILE)) as Contract | null;
  const red_first = read_json(state_path(run, RED_FIRST_FILE)) as RedFirstRecord | null;
  const refuted = (read_json(state_path(run, REFUTED_FILE)) as { refuted?: unknown } | null)?.refuted;
  const recorded =
    completed === 0
      ? null
      : (read_json(join(iteration_dir(run, completed), 'summary.json')) as Record<string, unknown> | null);
  return {
    contract: contract !== null && Array.isArray(contract.items) ? contract : null,
    red_first: red_first !== null && Array.isArray(red_first.accepted) ? red_first : null,
    refuted: Array.isArray(refuted) ? (refuted as LoopState['refuted']) : [],
    failures: Array.isArray(recorded?.['failures']) ? (recorded['failures'] as LoopState['failures']) : [],
    hidden: (recorded?.['hidden'] ?? null) as LoopState['hidden'],
    verification: (recorded?.['verification'] ?? null) as Verification | null,
    recorded: Array.isArray(recorded?.['recorded']) ? (recorded['recorded'] as LoopState['recorded']) : [],
    verified_hashes: (recorded?.['verified_hashes'] ?? {}) as LoopState['verified_hashes'],
    repeats: Array.isArray(recorded?.['repeats'])
      ? recorded['repeats'].filter((key): key is string => typeof key === 'string')
      : [],
    restart: archived_restart(recorded?.['restart']),
  };
}

/** An archived restart, or null for none: a run that hasn't taken it, or an
 * archive from before a run could. */
function archived_restart(recorded: unknown): LoopState['restart'] {
  if (typeof recorded !== 'object' || recorded === null) return null;
  const { after_round, reason } = recorded as Record<string, unknown>;
  if (typeof after_round !== 'number' || !Number.isInteger(after_round) || after_round < 1) return null;
  return reason === 'round_cap' || reason === 'repeat_failure' ? { after_round, reason } : null;
}

/** Archive one completed iteration: verdict files, check artifacts, the
 * build root's patch against the run's baseline (`changes.patch`, when the
 * build root is a git repository), and the per-iteration summary. */
export function archive_iteration(
  config: ResolvedConfig,
  state: LoopState,
  patch: RunPatch | null = null,
): void {
  const dir = iteration_dir(config, state.iteration);
  mkdirSync(join(dir, 'check'), { recursive: true });
  if (patch !== null) writeFileSync(join(dir, 'changes.patch'), patch.text);

  if (state.verdict !== null && state.feedback !== null) {
    persist_verdict_files(config, state.feedback, state.verdict);
    writeFileSync(join(dir, 'feedback.md'), readFileSync(state_path(config, 'feedback.md')));
    writeFileSync(join(dir, 'verdict'), `${state.verdict}\n`);
  }

  const check = state.check;
  if (check !== null && check.ran) {
    if (check.runner === 'checkride') {
      if (check.summary !== undefined) {
        write_json(join(dir, 'check', 'summary.json'), check.summary);
      }
      for (const artifact of check.detail) {
        if (artifact.path !== null && existsSync(artifact.path)) {
          writeFileSync(join(dir, 'check', basename(artifact.path)), readFileSync(artifact.path));
        }
      }
      if (check.digest !== undefined) {
        writeFileSync(join(dir, 'check', 'digest.md'), check.digest);
      }
      // A checkride check has a log only when it was rejected, and the log
      // says so.
      if (check.log !== undefined) {
        writeFileSync(join(dir, 'check', 'check.log'), check.log);
      }
    } else {
      writeFileSync(join(dir, 'check', 'check.log'), check.log ?? '');
      writeFileSync(join(dir, 'check', 'check.exit'), `${String(check.exit_code)}\n`);
    }
  }

  const completed_at = new Date().toISOString();
  write_json(join(dir, 'summary.json'), {
    iteration: state.iteration,
    started_at: state.iteration_started_at,
    completed_at,
    duration_ms: Date.parse(completed_at) - Date.parse(state.iteration_started_at),
    // The builds the run has started, and the effort this one ran at and why
    // it climbed, which a resumed run reads back to pick its next rung.
    // Additive.
    builds: state.builds,
    rung: state.rung,
    // The model a `--ladder` rung put this build on, or null for the
    // builder's own. Additive.
    rung_model: state.rung_model,
    climbed: state.climbed,
    // This build asked for an effort its provider drops (ollama, lmstudio), so
    // it ran at the provider's own whatever its rung. Additive.
    effort_ignored: state.builder?.effort_ignored === true,
    builder: phase_summary(state.builder),
    check: check_summary(check),
    critic: phase_summary(state.critic),
    // The prefilter's session beside the critic's, with its verdict, or null
    // when none ran: no prefilter, or a check that wasn't green. Where it sent
    // the work back, `critic` is null and its feedback is this iteration's;
    // where it approved, `critic` decided. A resumed run reads it back to
    // tell a prefilter's rejection from the critic's. Additive.
    prefilter: phase_summary(state.prefilter),
    // The tester's session, the check right after it, which had to fail, and
    // what it wrote, in the iteration it opened; null in every other. Its
    // files' hashes ride in every iteration, since a resume reads them back
    // to tell a builder's edit to the tester's test from the test itself.
    // Additive.
    tester: phase_summary(state.tester),
    tester_check: check_summary(state.tester_check),
    // The check run once before the tester wrote anything, and what the red
    // check after it proves against that: `newly_red`, or `baseline_red` when
    // the gate was red already. Null in every iteration the tester didn't
    // open. The run summary's `comparison.tester_proof` reads it back.
    // Additive.
    baseline_check: check_summary(state.baseline_check),
    tester_proof: state.tester_proof,
    tester_changes: state.tester_changes,
    tester_hashes: state.tester_hashes,
    // What the builder reached for this iteration (`src/changes.ts`), archived
    // beside the check's verdict so the two can be read against each other after
    // the fact: green + a gate edit is a different result from green alone.
    // Null when the build root is not a git repository. Additive.
    changes: state.changes,
    // The locked red-first test files this build edited or deleted, each put
    // back from the harness's copy before the check ran, so the check judged
    // the tests as the tester wrote them. Empty on a run without them.
    // Additive.
    restored_tests: state.restored_tests,
    // Whether `changes.patch` was cut at its cap. Present only when a patch
    // was written, so an archive without one doesn't read as a whole one.
    // Additive.
    ...(patch !== null ? { patch_truncated: patch.truncated } : {}),
    verdict: state.verdict,
    // The criteria the critic judged unmet, verbatim. The run-level summary
    // reads the last iteration's list, so a non-converged run says what it was
    // still missing when it stopped instead of only that it stopped. Additive.
    unmet_criteria: state.unmet_criteria,
    // The hidden holdout's score of this iteration's build, or null with no
    // `--holdout` or no build; its raw output is `holdout.log` beside this
    // file. The run summary's holdout trajectory reads it back. Additive.
    holdout: state.holdout,
    // The hidden tests run after this iteration's green gate: how many
    // passed of how many ran, the items whose test failed, and each test's
    // outcome, or null when none ran. The first green gate's counts are the
    // run's first-green hidden pass rate (D46 (first-green-hidden)). Their
    // output is `hidden.json` beside this file. Additive.
    hidden: state.hidden,
    // The run's confirmed failures so far, each with the part that raised
    // it and whether it was gone by this iteration (D47 (failure-source)).
    // Additive.
    failures: state.failures,
    // The build's flag that a test conflicts with the goal: the item it
    // named, or null when it named none the run has a test for, and the
    // file it wrote, lifted out to this folder (D13 (conflict-by-file)).
    // Null on every iteration that flagged none. Additive.
    test_conflict: state.test_conflict,
    // The full run's review and verifier sessions and its verification:
    // the leads the review kept and dropped, the report after the harness's
    // re-runs, the tally with what became of each lead, and where the
    // archive put them. Null when no review or verifier ran this iteration,
    // and absent on every other run. A resumed run reads the verification
    // back, for its next builder. Additive.
    ...(config.verify === 'always'
      ? {
          review:
            state.review === null
              ? null
              : { ...phase_summary(state.review.record), leads: state.review.leads, dropped: state.review.dropped },
          verifier: phase_summary(state.verifier),
          verification: state.verification,
          // The regression re-run of the record before this iteration's
          // verifier, or null in a round with no record or no verifier due;
          // the record it leaves, which the next round re-runs, and the
          // hashes the next narrow pass's diff is read against. A resumed run
          // reads the last two back.
          regression: state.regression,
          recorded: state.recorded,
          verified_hashes: state.verified_hashes,
          // The failures open this iteration and the one before it with the
          // same reproduction, and the run's restart once it has taken it:
          // the round it came after and why (D41 (repeat-restarts)). A
          // resumed run reads both back, to land in the half it stopped in.
          repeats: state.repeats,
          restart: state.restart,
        }
      : {}),
    iteration_cost_usd: state.iteration_cost_usd,
    iteration_total_cost_usd: state.total_cost_usd,
  });
}

export function run_result_from_state(
  config: ResolvedConfig,
  state: LoopState,
  status: RunStatus,
  completed_at: string | null,
): RunResult {
  return {
    run_id: config.run_id,
    status,
    started_at: config.started_at,
    completed_at,
    iterations_completed: state.iteration,
    total_usage: state.total_usage,
    total_cost_usd: state.total_cost_usd,
    builder_cost_usd: state.builder_cost_usd,
    critic_cost_usd: state.critic_cost_usd,
    tester_cost_usd: state.tester_cost_usd,
    prefilter_cost_usd: state.prefilter_cost_usd,
    check_duration_ms: state.check_duration_ms,
    builder_max_steps_hits: state.builder_max_steps_hits,
    final_verdict: state.verdict,
    // The loop itself never salvages: the orchestrator re-stamps this after
    // teardown when a converged `--worktree` run's work was kept on its branch,
    // which is the only moment the branch's survival is known.
    salvaged_branch: null,
    run_state_dir: run_state_dir(config),
    mode: config.mode,
    ...(config.verify === 'always' ? full_run_result(config, state) : {}),
  };
}

/** What a full run's summary adds: each new seat's spend, its ledger, the
 * hidden tests at its first green gate, and the last round's tally once a
 * verifier has run, as `volley verify` reports its own. */
function full_run_result(
  config: ResolvedConfig,
  state: LoopState,
): Pick<RunResult, 'contract_cost_usd' | 'verifier_cost_usd' | 'verify' | 'ledger' | 'hidden_first_green'> {
  const last = state.verification;
  return {
    contract_cost_usd: state.contract_cost_usd,
    verifier_cost_usd: state.verifier_cost_usd,
    ...full_run_extras(config),
    ...(last !== null && state.contract !== null
      ? {
          verify: verify_summary_of({
            verification: last,
            contract_source: 'drafted',
            contract_cost_usd: state.contract_cost_usd,
            verifier_cost_usd: state.verifier_cost_usd,
          }),
        }
      : {}),
  };
}

export type ResumeState = {
  raw_config: VolleyConfig;
  run_id: string;
  started_at: string;
  state: LoopState;
  iterations_completed: number;
  /** Whether this machine's signature held over the run's config: false only
   * when `trust_config` let an unsigned one through, and null inside the
   * sandbox, where nothing is checked. */
  config_signed: boolean | null;
};

export type ResumeOptions = {
  /** Resume a config this machine didn't sign (`--trust-config`): another
   * machine's, an older volley's, one edited by hand, or a contained run's,
   * whose builder could have rewritten it. */
  trust_config?: boolean;
  env?: Readonly<Record<string, string | undefined>>;
};

/** Why a host-side resume won't run a config this machine didn't sign. */
function untrusted_config(run_id: string, config_path: string): Error {
  return config_error(
    `run ${run_id}'s config.json has no signature from volley on this machine, so a resume here ` +
      "won't run it: inside the sandbox a run's builder can rewrite its config, and a resume runs " +
      'the check and the seats it names. Resume a contained run inside its container, with the same ' +
      `mount. If ${config_path} is another machine's, an older volley's, or one you edited, read it, ` +
      'then pass --trust-config.',
  );
}

/** Whether a host-side resume may run the config in `text`: signed by this
 * machine, or trusted by the caller. Inside the sandbox nothing is checked: a
 * resume there runs only within the container, as the builder already does. */
function check_config_trust(
  text: string,
  run: StateLocation,
  options: ResumeOptions,
): boolean | null {
  const env = options.env ?? process.env;
  if (detect_containment(env)) return null;
  const signature_path = state_path(run, CONFIG_SIGNATURE);
  const signature = existsSync(signature_path) ? readFileSync(signature_path, 'utf8') : null;
  const signed = config_signed(text, signature, env);
  if (!signed && options.trust_config !== true) {
    throw untrusted_config(run.run_id, state_path(run, 'config.json'));
  }
  return signed;
}

/** The run id an older volley's `.volley/config.json` records, or null when
 * there is none to read. */
function legacy_run_id(workspace: string): string | null {
  try {
    const recorded = JSON.parse(readFileSync(join(workspace, '.volley', 'config.json'), 'utf8')) as {
      run_id?: unknown;
    };
    return typeof recorded.run_id === 'string' ? recorded.run_id : null;
  } catch {
    return null;
  }
}

/** Where `volley resume <run_id>` finds a run: under `root` (`--state-dir`,
 * else the default root) at `<root>/<run_id>/`, returned as that root, or, for
 * a run an older volley kept in the workspace, `.volley/`, returned as null so
 * the resumed run stays there. Finding neither is a config error naming both
 * places it looked. The id becomes a path, so it must be one a run could have
 * had. */
export function find_run_state(workspace: string, run_id: string, root: string): string | null {
  if (!RUN_ID_PATTERN.test(run_id)) {
    throw config_error(`not a run id: ${run_id} (letters, digits, '-', and '_', starting with a letter or digit)`);
  }
  if (existsSync(join(root, run_id, 'config.json'))) return root;
  const legacy = legacy_run_id(workspace);
  if (legacy === run_id) return null;
  // Read from a file nothing has vouched for, so quoted and escaped.
  const holds = legacy === null ? '' : ` (it holds run ${shown(legacy)})`;
  throw config_error(
    `run ${run_id} not found in ${join(root, run_id)} or in ${join(resolve(workspace), '.volley')}${holds}; ` +
      'pass --state-dir for the root it ran under, or --workspace for a run kept in .volley/',
  );
}

/** A resumed run writes into its state directory, and a contained run's
 * builder could have written there first, so a symlink anywhere in it would
 * aim the resume's writes, or its pruning of a half-finished iteration, at a
 * file of the host's. volley never makes one, so any is refused. The walk
 * reads each entry's own type and never descends a link, which Node's
 * recursive `readdirSync` would. */
function refuse_symlinks(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      throw config_error(`refusing to resume: ${path} is a symbolic link, which volley never writes`);
    }
    if (entry.isDirectory()) refuse_symlinks(path);
  }
}

/** The part of an archived iteration's `summary.json` a resumed run reads
 * back. Every field is unknown until checked, since the archive could be torn
 * or older than this volley. */
type ArchivedRound = {
  builds?: unknown;
  rung?: unknown;
  rung_model?: unknown;
  climbed?: unknown;
  builder?: unknown;
  prefilter?: unknown;
  tester_hashes?: unknown;
  check?: {
    ran?: unknown;
    runner?: unknown;
    ok?: unknown;
    exit_code?: unknown;
    duration_ms?: unknown;
    failing_slots?: unknown;
  } | null;
};

/** An archived file's text, or undefined when there's no file to read there. */
function read_text(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

function read_json(path: string): unknown {
  const text = read_text(path);
  if (text === undefined) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** The failing slots' raw artifacts from an archived iteration's `check/`,
 * which holds each under its base name, found through the archived checkride
 * summary. */
function archived_artifacts(check_dir: string, failing_slots: string[]): CheckArtifact[] {
  const summary = read_json(join(check_dir, 'summary.json')) as Partial<CheckrideSummary> | null;
  const checks = Array.isArray(summary?.checks) ? summary.checks : [];
  const failing = failing_slots.map((name): CheckrideSummaryCheck => {
    const output_file = checks.find((check) => check.name === name)?.output_file;
    return {
      name,
      adapter: null,
      ok: false,
      exit_code: null,
      duration_ms: 0,
      output_file: typeof output_file === 'string' ? basename(output_file) : null,
    };
  });
  return read_failing_artifacts(check_dir, failing);
}

/** The check an archived iteration ran, rebuilt from its directory with the
 * output its failure is shown by: the digest and the failing slots' artifacts
 * for checkride, the log for a command or a rejected check. Null when it ran
 * none. */
function archived_check(dir: string, recorded: ArchivedRound['check']): CheckResult | null {
  if (recorded?.ran !== true || typeof recorded.ok !== 'boolean') return null;
  const runner = recorded.runner === 'checkride' ? 'checkride' : 'command';
  const failing_slots = Array.isArray(recorded.failing_slots)
    ? recorded.failing_slots.filter((slot): slot is string => typeof slot === 'string')
    : [];
  const check: CheckResult = {
    ran: true,
    runner,
    ok: recorded.ok,
    exit_code: typeof recorded.exit_code === 'number' ? recorded.exit_code : null,
    duration_ms: typeof recorded.duration_ms === 'number' ? recorded.duration_ms : 0,
    failing_slots,
    detail: [],
  };
  if (check.ok) return check;
  const check_dir = join(dir, 'check');
  const log = read_text(join(check_dir, 'check.log'));
  const logged = log === undefined ? check : { ...check, log };
  if (runner === 'command') return logged;
  const digest = read_text(join(check_dir, 'digest.md'));
  return {
    ...logged,
    detail: archived_artifacts(check_dir, failing_slots),
    ...(digest !== undefined ? { digest } : {}),
  };
}

/** An archived builder record, as `archive_iteration` wrote it from the
 * phase's own, or null when there is none with a finish reason. */
function archived_builder(recorded: unknown): PhaseRecord | null {
  if (typeof recorded !== 'object' || recorded === null) return null;
  return typeof (recorded as Partial<PhaseRecord>).finish_reason === 'string'
    ? (recorded as PhaseRecord)
    : null;
}

/** An archived prefilter record, or null for none: the verdict a resumed
 * run's next build climbs by, so a record without a known one is none. */
function archived_prefilter(recorded: unknown): PhaseRecord | null {
  const record = archived_builder(recorded);
  return record?.verdict === 'approved' || record?.verdict === 'changes_requested' ? record : null;
}

/** An archived rung, or null for none, or one this volley doesn't know. */
function archived_rung(recorded: unknown): EffortRung | null {
  return (EFFORT_RUNGS as ReadonlyArray<unknown>).includes(recorded) ? (recorded as EffortRung) : null;
}

/** Archived tester hashes, path to hash; anything else in the record is
 * dropped, and an archive older than them has none. */
function archived_hashes(recorded: unknown): Record<string, string> {
  if (typeof recorded !== 'object' || recorded === null) return {};
  return Object.fromEntries(
    Object.entries(recorded).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
}

/** A recorded `--ladder` rung's model, or null for the builder's own. */
function archived_rung_model(recorded: unknown): string | null {
  return typeof recorded === 'string' ? recorded : null;
}

/** A `config.json` ladder as `--ladder` text, one rung each. Resolving it
 * checks each rung again, so an effort that isn't one is kept as written, to
 * be refused there rather than dropped here. */
function recorded_ladder(recorded: unknown[]): string[] {
  return recorded.map((rung) => {
    if (typeof rung !== 'object' || rung === null) return String(rung);
    const { model, effort } = rung as Record<string, unknown>;
    return ladder_rung_text({
      model: typeof model === 'string' ? model : null,
      effort: typeof effort === 'string' ? (effort as EffortRung) : null,
    });
  });
}

/** A `config.json` prefilter as the `critic_prefilter` setting, or undefined
 * when the run had none. */
function recorded_prefilter(recorded: unknown): { critic_prefilter: string } | undefined {
  if (typeof recorded !== 'object' || recorded === null) return undefined;
  const { model, effort } = recorded as Record<string, unknown>;
  return {
    critic_prefilter: ladder_rung_text({
      model: typeof model === 'string' ? model : String(model),
      effort: typeof effort === 'string' ? (effort as EffortRung) : null,
    }),
  };
}

function archived_climb(recorded: unknown): ClimbReason | null {
  return recorded === 'check_failed' || recorded === 'critic_rejected' || recorded === 'prefilter_rejected'
    ? recorded
    : null;
}

/** What the last completed iteration left for the next build: its check and
 * its builder's record, which tell the resumed run's first builder what the
 * gate said and whether the last session ran out of steps, as a run that never
 * stopped would have, the builds so far with the last one's rung, which set
 * the next build's rung, and its prefilter's record, which says whether that
 * rung climbed on a prefilter's rejection. Null and none before the first
 * iteration. An archive older than the count had one build an iteration. */
function archived_round(
  run: StateLocation,
  completed: number,
): Pick<
  LoopState,
  'check' | 'builder' | 'prefilter' | 'builds' | 'rung' | 'rung_model' | 'climbed' | 'tester_hashes'
> {
  if (completed === 0) {
    return {
      check: null,
      builder: null,
      prefilter: null,
      builds: 0,
      rung: null,
      rung_model: null,
      climbed: null,
      tester_hashes: {},
    };
  }
  const dir = iteration_dir(run, completed);
  const recorded = read_json(join(dir, 'summary.json')) as ArchivedRound | null;
  const builds = recorded?.builds;
  return {
    check: archived_check(dir, recorded?.check),
    builder: archived_builder(recorded?.builder),
    prefilter: archived_prefilter(recorded?.prefilter),
    builds: typeof builds === 'number' && Number.isInteger(builds) && builds >= 0 ? builds : completed,
    rung: archived_rung(recorded?.rung),
    rung_model: archived_rung_model(recorded?.rung_model),
    climbed: archived_climb(recorded?.climbed),
    tester_hashes: archived_hashes(recorded?.tester_hashes),
  };
}

/** Recover a resumable run from its state directory (`.volley/`, or
 * `<state_dir>/<run_id>/` under a state root): settings from config.json,
 * totals from summary.json, feedback from feedback.md. An iteration directory
 * without a summary.json was interrupted mid-phase and is discarded. A
 * directory with a symlink in it is refused before anything is read. */
export function load_resume_state(
  workspace: string,
  run_id: string,
  state_dir: string | null = null,
  options: ResumeOptions = {},
): ResumeState {
  const run = { workspace, state_dir, run_id };
  const run_dir = run_state_dir(run);
  if (existsSync(run_dir)) {
    if (lstatSync(run_dir).isSymbolicLink()) {
      throw config_error(`refusing to resume: ${run_dir} is a symbolic link, which volley never writes`);
    }
    refuse_symlinks(run_dir);
  }
  const config_path = state_path(run, 'config.json');
  if (!existsSync(config_path)) {
    throw config_error(`no resumable run found: ${config_path} missing`);
  }
  const config_text = readFileSync(config_path, 'utf8');
  const signed = check_config_trust(config_text, run, options);
  const recorded = JSON.parse(config_text) as Record<string, unknown>;
  if (recorded['run_id'] !== run_id) {
    throw config_error(
      `run ${run_id} not found in ${run_state_dir(run)} (recorded run: ${String(recorded['run_id'])})`,
    );
  }
  if (recorded['mode'] === 'critique') {
    throw config_error(
      `run ${run_id} is a critique, which has one round and nothing to resume; run volley critique again`,
    );
  }

  const iterations_root = state_path(run, 'iterations');
  const dirs = existsSync(iterations_root)
    ? readdirSync(iterations_root).filter((d) => /^\d{3}$/.test(d)).toSorted()
    : [];
  let completed = 0;
  for (const dir of dirs) {
    const full = join(iterations_root, dir);
    if (existsSync(join(full, 'summary.json'))) {
      completed = Number(dir);
    } else {
      rmSync(full, { recursive: true, force: true });
    }
  }

  const summary_path = state_path(run, 'summary.json');
  const summary = existsSync(summary_path)
    ? (JSON.parse(readFileSync(summary_path, 'utf8')) as RunResult)
    : null;

  const feedback_path = state_path(run, 'feedback.md');
  const feedback = existsSync(feedback_path) ? readFileSync(feedback_path, 'utf8') : null;

  const full = recorded['verify'] === 'always';
  const raw_config: VolleyConfig = {
    prompt: String(recorded['prompt']),
    workspace: String(recorded['workspace']),
    criteria: String(recorded['criteria']),
    check: String(recorded['check']),
    builder_model: String(recorded['builder_model']),
    builder_provider: (recorded['builder_provider'] ?? 'claude_cli') as BuilderProvider,
    ...(typeof recorded['builder_url'] === 'string'
      ? { builder_url: recorded['builder_url'] }
      : {}),
    ...(recorded['builder_max_steps'] === undefined
      ? {}
      : { builder_max_steps: Number(recorded['builder_max_steps']) }),
    ...(recorded['builder_max_tool_calls'] === undefined
      ? {}
      : { builder_max_tool_calls: Number(recorded['builder_max_tool_calls']) }),
    // Null when the run left it unset, as any run before it was recorded did.
    ...(typeof recorded['builder_max_output_tokens'] === 'number'
      ? { builder_max_output_tokens: recorded['builder_max_output_tokens'] }
      : {}),
    // Null (off) when the run left it unset, as any run before it was recorded did.
    ...(typeof recorded['builder_trim_history'] === 'number'
      ? { builder_trim_history: recorded['builder_trim_history'] }
      : {}),
    // Null (no ladder) when the run set none, as any run before it was
    // recorded did. A recorded ladder wins over `VOLLEY_EFFORT_LADDER`, as a
    // config file's does, and resolving it checks each rung again.
    ...(Array.isArray(recorded['effort_ladder'])
      ? { effort_ladder: recorded['effort_ladder'] as EffortRung[] }
      : {}),
    // The same for a model and effort ladder, recorded as its rungs and read
    // back as the text `--ladder` takes.
    ...(Array.isArray(recorded['ladder']) ? { ladder: recorded_ladder(recorded['ladder']) } : {}),
    critic_model: String(recorded['critic_model']),
    critic_provider: (recorded['critic_provider'] ?? 'claude_cli') as CriticProvider,
    ...(typeof recorded['critic_url'] === 'string' ? { critic_url: recorded['critic_url'] } : {}),
    // Recorded resolved, so a ladder's default `high` comes back as itself.
    ...(typeof recorded['critic_effort'] === 'string'
      ? { critic_effort: recorded['critic_effort'] as EffortRung }
      : {}),
    // Off when the run left it off, as any run before it was recorded did,
    // whatever VOLLEY_TESTER says now: a resume interrupted in iteration 1 runs
    // the tester again only if the run had one.
    tester: recorded['tester'] === true ? 'on' : 'off',
    ...((recorded['tester'] === true || full) && typeof recorded['tester_model'] === 'string'
      ? { tester_model: recorded['tester_model'] }
      : {}),
    // A full run resumes as one, with the seats' models it recorded; its
    // seats' provider and URL are the critic's fields it recorded (D39
    // (verify-seat-flags)).
    ...(full ? { verify: 'always' as const } : {}),
    ...(full && typeof recorded['hidden_share'] === 'number' ? { hidden_share: recorded['hidden_share'] } : {}),
    ...(full && typeof recorded['contract_model'] === 'string' ? { contract_model: recorded['contract_model'] } : {}),
    ...(full && typeof recorded['verifier_model'] === 'string' ? { verifier_model: recorded['verifier_model'] } : {}),
    ...(full && typeof recorded['review_model'] === 'string' ? { review_model: recorded['review_model'] } : {}),
    ...(full && Array.isArray(recorded['verifier_allow_hosts'])
      ? { verifier_allow_hosts: recorded['verifier_allow_hosts'] as string[] }
      : {}),
    // A resumed run keeps the prefilter it recorded, as `--critic-prefilter`
    // takes it, and resolving it checks the model and effort again.
    ...recorded_prefilter(recorded['critic_prefilter']),
    // Off when the run left it off or predates it: a resume never turns lean.
    ...(recorded['lean_seats'] === true ? { lean_seats: true } : {}),
    // A resumed run keeps scoring with the holdout it recorded, and resolving
    // it checks the command and the state directory again.
    ...(typeof recorded['holdout'] === 'string' ? { holdout: recorded['holdout'] } : {}),
    builder_permission_mode: recorded['builder_permission_mode'] as BuilderPermissionMode,
    critic:
      recorded['critic_preset'] === 'custom'
        ? String(recorded['critic_prompt_path'])
        : String(recorded['critic_preset']),
    max_iterations: Number(recorded['max_iterations']),
    max_cost_usd: recorded['max_cost_usd'] as number | null,
    git_checkpoints: recorded['git_checkpoints'] === true,
    worktree: recorded['worktree'] === true,
    discard_worktree: recorded['discard_worktree'] === true,
    ...(Array.isArray(recorded['gate_paths'])
      ? { gate_paths: recorded['gate_paths'] as string[] }
      : {}),
    fail_on_gate_edit: recorded['fail_on_gate_edit'] === true,
    ...(recorded['sandbox_image'] === undefined
      ? {}
      : { sandbox_image: recorded['sandbox_image'] as string }),
    ...(typeof recorded['state_dir'] === 'string' ? { state_dir: recorded['state_dir'] } : {}),
  };

  const state: LoopState = {
    iteration: completed,
    iteration_started_at: new Date().toISOString(),
    feedback,
    verdict: null,
    unmet_criteria: [],
    ...archived_round(run, completed),
    // Re-measured by the resumed run's first `build` step, against a baseline
    // captured at resume — a resumed run reports what it changes from there.
    changes: null,
    critic: null,
    // The tester ran in iteration 1, which a resume past it never repeats.
    tester: null,
    tester_check: null,
    tester_changes: null,
    baseline_check: null,
    tester_proof: null,
    // A resumed iteration runs its own holdout, and its own prefilter: the
    // last one's record, read back above, only says how its build climbed.
    holdout: null,
    total_usage: summary?.total_usage ?? EMPTY_USAGE,
    total_cost_usd: summary?.total_cost_usd ?? 0,
    builder_cost_usd: summary?.builder_cost_usd ?? 0,
    critic_cost_usd: summary?.critic_cost_usd ?? 0,
    // An older volley's summary has none.
    tester_cost_usd: summary?.tester_cost_usd ?? 0,
    prefilter_cost_usd: summary?.prefilter_cost_usd ?? 0,
    check_duration_ms: summary?.check_duration_ms ?? 0,
    // An older volley's summary has no count.
    builder_max_steps_hits: summary?.builder_max_steps_hits ?? 0,
    iteration_cost_usd: 0,
    halt: null,
    cost_warned: false,
    restored_tests: [],
    test_conflict: null,
    contract_record: null,
    // An older volley's summary has none, and every run but the full one
    // spends nothing here.
    contract_cost_usd: summary?.contract_cost_usd ?? 0,
    verifier: null,
    verifier_cost_usd: summary?.verifier_cost_usd ?? 0,
    review: null,
    // A full run keeps its contract, its red-first tests and its refuted
    // commands, so no seat that wrote them runs again, and a refuted command
    // never runs again. Every other run has none of them.
    ...(full
      ? archived_full_run(run, completed)
      : {
          contract: null,
          red_first: null,
          refuted: [],
          failures: [],
          hidden: null,
          verification: null,
          recorded: [],
          verified_hashes: {},
          repeats: [],
          restart: null,
        }),
    regression: null,
  };

  return {
    raw_config,
    run_id,
    started_at: String(recorded['started_at']),
    state,
    iterations_completed: completed,
    config_signed: signed,
  };
}
