/**
 * Enriched run summary (the run's `summary.json`): the `RunResult` projection plus
 * a `comparison` block that makes the two blessed examples' runs diff-able.
 * The block gathers the seven comparison metrics — transport,
 * iterations-to-converge, wall-clock, cost, verdict, the deterministic check
 * trajectory, and the local salvage rate — into one self-contained surface so
 * the model-vs-transport write-up (verification §4) reads them from a single
 * object rather than re-deriving them from the per-iteration archive.
 *
 * This is the only writer of `summary.json`; the flow's `record` step calls it
 * every iteration (status `running`, `completed_at` still null), the orchestrator
 * once more with the final status, and — when a `--worktree` run's work was
 * salvaged onto its branch rather than integrated — a third time, to stamp the
 * surviving branch on `salvaged_branch`, which teardown only names after the
 * final status is known.
 * Each write recomputes the comparison from what is currently archived under
 * the run's `iterations/`, so the trajectory grows as the run does.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EFFORT_RUNGS } from './config.js';
import { attention_reasons } from './attention.js';
import type { AttentionInput, AttentionReason } from './attention.js';
import { read_ledger } from './ledger.js';
import type {
  BuilderProvider,
  CriticProvider,
  DegradeCause,
  EffortRung,
  FirstGreenHidden,
  HoldoutResult,
  ResolvedConfig,
  RunResult,
  TesterProof,
  Verdict,
  Verification,
  VerifySummary,
} from './types.js';
import { converged_status } from './types.js';
import { run_state_dir, state_path } from './workspace.js';

/** How a role reached the model. volley stays on the `ai_sdk` transport for the
 * local providers (fascicle 0.14.0 defaults `transport` to `'ai_sdk'`, so
 * volley sets no field); `openrouter` runs on fascicle's `native` transport
 * (`src/engine.ts` sets it); `claude_cli` drives Claude through its own CLI
 * subprocess, not an ai-sdk transport at all. Recording each keeps the
 * transport a clean second variable in the comparison (model vs transport). */
export type Transport = 'ai_sdk' | 'native' | 'claude_cli';

export function transport_of(provider: BuilderProvider | CriticProvider): Transport {
  switch (provider) {
    case 'claude_cli':
      return 'claude_cli';
    case 'openrouter':
      return 'native';
    case 'ollama':
    case 'lmstudio':
      return 'ai_sdk';
  }
}

/** One iteration's deterministic-gate outcome, in run order. */
export type CheckTrajectoryPoint = {
  iteration: number;
  ran: boolean;
  ok: boolean;
  failing_slots: string[];
};

/** One iteration's hidden holdout outcome, in run order: an iteration's
 * `holdout` record less its duration. */
export type HoldoutPoint = { iteration: number } & Omit<HoldoutResult, 'duration_ms'>;

/** Run-level salvage aggregate (a health metric): the share of builder tool
 * calls recovered from assistant text rather than returned structurally. A high
 * rate on a local run means the model's native tool-call encoding is drifting
 * from its runtime's parser. `rate` is 0 when the builder made no tool calls
 * (the `claude_cli` builder runs its own loop and reports none). */
export type SalvageStats = {
  tool_calls: number;
  salvaged_tool_calls: number;
  rate: number;
};

/** The self-contained comparison surface the two blessed examples are read
 * through. Cost and verdict echo the `RunResult` top level on
 * purpose — this block is the single object the write-up diffs, so it carries
 * every comparison metric rather than pointing back out for some of them. */
export type ComparisonSummary = {
  /** Null for a critique, which has no builder. */
  builder_transport: Transport | null;
  critic_transport: Transport;
  /** The iteration the run converged on (check green + critic approved); null
   * when it never converged (budget/cap/interrupt/error). */
  iterations_to_converge: number | null;
  /** Total wall-clock across the run; null until `completed_at` is stamped. */
  wall_clock_ms: number | null;
  total_cost_usd: number;
  builder_cost_usd: number;
  critic_cost_usd: number;
  /** The full run's red-first tester's spend; 0 on every other run.
   * Additive. */
  tester_cost_usd: number;
  /** The retired `--tester`'s early pass, read from a run that had one; false
   * on every run now. Kept so the block's shape is what it was. */
  tester_passed_early: boolean;
  /** What the retired `--tester`'s red check proved, read from an older
   * run's archive; null on every run now. Kept for the block's shape. */
  tester_proof: TesterProof | null;
  /** The retired prefilter's spend, always 0 now. Kept for the block's
   * shape. */
  prefilter_cost_usd: number;
  final_verdict: Verdict | null;
  check_trajectory: CheckTrajectoryPoint[];
  local_salvage: SalvageStats;
  /** Every gate path any iteration's builder edited — the tests, fixtures, and
   * check configuration that decide whether its own work passes (`src/changes.ts`).
   * Empty on a run that only touched the implementation, which is the shape of
   * the by-hand verification `research/reckon-local-run-finding.md` recommends
   * making routine: a green check plus an empty list is worth more than a green
   * check alone. Sorted and de-duplicated across iterations. */
  gate_edits: string[];
  /** Every locked red-first test file a build edited or deleted, which the
   * harness put back from its copy before that build's check
   * (`restore_locked` in `src/changes.ts`). Each one is also a gate edit:
   * the build did make it, and only the check saw it undone. Sorted and
   * de-duplicated across iterations; empty on a run without red-first tests.
   * Additive. */
  restored_tests: string[];
  /** What the critic still judged unmet when the run stopped — the last
   * iteration's `unmet_criteria`, verbatim. Empty on a converged run. This is the
   * "why not" a non-success status alone cannot give: `budget_exhausted` says the
   * run ran out of iterations, not what it was still missing. */
  unmet_criteria: string[];
  /** Any iteration's standing verdict, the critic's or a prefilter's
   * rejection, was rendered by the tool-less fallback: the tool-bearing critique kept dying on the provider's stream, so
   * the critic judged without read access — real, but shallower. The run's
   * headline honesty flag, and the "degraded" column the matrix runner
   * reads straight from this block. */
  critic_degraded: boolean;
  /** Why the degraded verdicts degraded, each cause once, in the order the
   * iterations first hit it. Empty when no verdict degraded. Additive. */
  critic_degrade_causes: DegradeCause[];
  /** Each iteration's build effort, in run order: its rung on the ladder, or
   * null for a build with none. Empty for a critique, which builds nothing.
   * Additive. */
  rungs: Array<EffortRung | null>;
  /** Each iteration's build model where a `--ladder` rung named one, in run
   * order beside `rungs`, or null for a build on the builder's own model.
   * Empty for a critique. Additive. */
  rung_models: Array<string | null>;
  /** The hidden holdout after each iteration that ran it, in run order. Empty
   * with no `--holdout`. Additive. */
  holdout_trajectory: HoldoutPoint[];
  /** The last iteration's holdout, or null when it ran none: the score of the
   * work the run ended on. Additive. */
  holdout_final: HoldoutPoint | null;
  /** Every build ran on one model at one effort, counting a build whose
   * provider ignored its effort as running at the provider's own: the ladder
   * never climbed, or climbed on a seat where it changes nothing, or there was
   * no ladder. A change of model is a climb wherever it runs. Additive. */
  ladder_flat: boolean;
};

/** A run's summary, as `summary.json` holds it: its result and the
 * comparison block. A full run's result carries its ledger, the review leads
 * that never became evidence and so sent no work back. */
export type RunSummary = RunResult & { comparison: ComparisonSummary };

/** The subset of an archived per-iteration summary (written by
 * `archive_iteration`) the comparison block reads. Every field is optional so a
 * half-written or older archive degrades to zeros/empties rather than throwing. */
type IterationArchive = {
  iteration?: number;
  rung?: unknown;
  rung_model?: unknown;
  tester_proof?: unknown;
  holdout?: Partial<HoldoutResult> | null;
  hidden?: { passed?: unknown; total?: unknown } | null;
  effort_ignored?: boolean;
  builder?: { tool_calls?: number; salvaged_tool_calls?: number } | null;
  check?: { ran?: boolean; ok?: boolean; failing_slots?: string[] } | null;
  changes?: { gate_edits?: string[]; files?: Array<{ path?: unknown }> } | null;
  restored_tests?: Array<{ path?: unknown }>;
  critic?: { critic_degraded?: boolean; degrade_cause?: DegradeCause } | null;
  prefilter?: { verdict?: unknown; critic_degraded?: boolean; degrade_cause?: DegradeCause } | null;
  unmet_criteria?: string[];
};

/** Read the archived per-iteration summaries in order. A missing archive root
 * (a run that failed before the first `record`) or an unreadable entry yields an
 * empty/short list — the run summary still writes, just without that trajectory
 * detail. */
function read_iteration_archives(config: ResolvedConfig): IterationArchive[] {
  return read_archives_in(run_state_dir(config));
}

/** The same, for a run known only by its state directory, as the real-use
 * ledger knows an earlier run. */
function read_archives_in(run_dir: string): IterationArchive[] {
  const root = join(run_dir, 'iterations');
  if (!existsSync(root)) return [];
  const dirs = readdirSync(root)
    .filter((dir) => /^\d{3}$/.test(dir))
    .toSorted();
  const archives: IterationArchive[] = [];
  for (const dir of dirs) {
    const path = join(root, dir, 'summary.json');
    if (!existsSync(path)) continue;
    try {
      archives.push(JSON.parse(readFileSync(path, 'utf8')) as IterationArchive);
    } catch {
      // A torn/half-written archive is skipped, never fatal to the run summary.
    }
  }
  return archives;
}

function check_trajectory(archives: IterationArchive[]): CheckTrajectoryPoint[] {
  return archives.map((archive, index) => ({
    iteration: typeof archive.iteration === 'number' ? archive.iteration : index + 1,
    ran: archive.check?.ran === true,
    ok: archive.check?.ok === true,
    failing_slots: archive.check?.failing_slots ?? [],
  }));
}

/** The judgement that stood in an archived iteration: the critic's, or the
 * prefilter's where it sent the build back and the critic wasn't called. A
 * prefilter's approval never stands, since the critic after it decides. */
function standing_judgement(
  archive: IterationArchive,
): { critic_degraded?: boolean; degrade_cause?: DegradeCause } | null {
  if (archive.critic) return archive.critic;
  return archive.prefilter?.verdict === 'changes_requested' ? archive.prefilter : null;
}

/** The run degraded if any archived iteration's standing verdict, the
 * critic's or a prefilter's rejection, came from the tool-less fallback.
 * Reads the same on-disk archives as the other comparison metrics, so it
 * grows with the run. */
function any_critic_degraded(archives: IterationArchive[]): boolean {
  return archives.some((archive) => standing_judgement(archive)?.critic_degraded === true);
}

/** Each distinct reason a standing verdict degraded. An archive from before
 * the cause was recorded reads as a stream error, the only way a verdict
 * could degrade then. */
function critic_degrade_causes(archives: IterationArchive[]): DegradeCause[] {
  const causes = archives
    .map(standing_judgement)
    .filter((judgement) => judgement?.critic_degraded === true)
    .map((judgement) => judgement?.degrade_cause ?? 'stream_error');
  return [...new Set(causes)];
}

/** Every gate path the run's builder touched, across all iterations: an edit in
 * iteration 1 that a later iteration reverted still happened, so the run-level
 * answer is the union rather than the last iteration's list. */
function all_gate_edits(archives: IterationArchive[]): string[] {
  const edits = new Set<string>();
  for (const archive of archives) {
    for (const path of archive.changes?.gate_edits ?? []) edits.add(path);
  }
  return [...edits].toSorted();
}

/** Every locked test file any iteration's build edited or deleted and the
 * harness restored, across all iterations, as `all_gate_edits` reads its
 * list. */
function all_restored_tests(archives: IterationArchive[]): string[] {
  const restored = new Set<string>();
  for (const archive of archives) {
    for (const file of archive.restored_tests ?? []) {
      if (typeof file.path === 'string') restored.add(file.path);
    }
  }
  return [...restored].toSorted();
}

/** An archived build's rung, or null for none, or one this volley doesn't
 * know. */
function archived_rung(archive: IterationArchive): EffortRung | null {
  const rung = archive.rung;
  return (EFFORT_RUNGS as ReadonlyArray<unknown>).includes(rung) ? (rung as EffortRung) : null;
}

/** An archived build's rung model, or null for the builder's own. */
function archived_rung_model(archive: IterationArchive): string | null {
  return typeof archive.rung_model === 'string' ? archive.rung_model : null;
}

/** Whether every build ran on one model at one effort: each build's model,
 * its rung's or else `builder_model`, so a rung naming the builder's own model
 * is no climb, and its effort or the provider's own where the provider ignored
 * it, taking one value across the run. */
function ladder_flat(archives: IterationArchive[], builder_model: string): boolean {
  const rungs = archives.map((archive) =>
    JSON.stringify([
      archived_rung_model(archive) ?? builder_model,
      archive.effort_ignored === true ? 'ignored' : archived_rung(archive),
    ]),
  );
  return new Set(rungs).size <= 1;
}

/** A holdout score's `by` map as archived: each category to `[passed, total]`,
 * dropping any entry that isn't a pair of numbers. */
function archived_by(by: unknown): Record<string, [number, number]> | null {
  if (typeof by !== 'object' || by === null) return null;
  const pairs = Object.entries(by).filter(
    (entry): entry is [string, [number, number]] =>
      Array.isArray(entry[1]) &&
      entry[1].length === 2 &&
      typeof entry[1][0] === 'number' &&
      typeof entry[1][1] === 'number',
  );
  return Object.fromEntries(pairs);
}

/** The holdout after each archived iteration that ran one. An iteration with
 * none, or whose holdout never ran, has no point. */
function holdout_trajectory(archives: IterationArchive[]): HoldoutPoint[] {
  return archives.flatMap((archive, index) => {
    const holdout = archive.holdout;
    if (holdout === undefined || holdout === null || holdout.ran !== true) return [];
    return [
      {
        iteration: typeof archive.iteration === 'number' ? archive.iteration : index + 1,
        ran: true,
        ok: holdout.ok === true,
        passed: typeof holdout.passed === 'number' ? holdout.passed : null,
        total: typeof holdout.total === 'number' ? holdout.total : null,
        by: archived_by(holdout.by),
      },
    ];
  });
}

/** The last archived iteration's holdout point, or null when that iteration
 * ran none: an earlier iteration's score says nothing about the final work. */
function holdout_final(archives: IterationArchive[], trajectory: HoldoutPoint[]): HoldoutPoint | null {
  const last = trajectory.at(-1);
  const final_iteration = archives.at(-1)?.iteration ?? archives.length;
  return last !== undefined && last.iteration === final_iteration ? last : null;
}

/** What the tester's red check proved, from the iteration it opened. */
function archived_tester_proof(archives: IterationArchive[]): TesterProof | null {
  const proof = archives.find((archive) => archive.tester_proof != null)?.tester_proof;
  return proof === 'newly_red' || proof === 'baseline_red' ? proof : null;
}

function salvage_stats(archives: IterationArchive[]): SalvageStats {
  let tool_calls = 0;
  let salvaged_tool_calls = 0;
  for (const archive of archives) {
    tool_calls += archive.builder?.tool_calls ?? 0;
    salvaged_tool_calls += archive.builder?.salvaged_tool_calls ?? 0;
  }
  return {
    tool_calls,
    salvaged_tool_calls,
    rate: tool_calls === 0 ? 0 : salvaged_tool_calls / tool_calls,
  };
}

/** The hidden tests a full run ran at its first green gate: the first
 * archived iteration that ran any, since they run only once the gate is
 * green (D46 (first-green-hidden)). Null when none has: no gate went green
 * yet, or the run hid no test. A later green gate's count says less, as the
 * builder has by then been told which items failed. */
export function first_green_hidden(config: ResolvedConfig): FirstGreenHidden | null {
  const archives = read_iteration_archives(config);
  for (const [index, archive] of archives.entries()) {
    const hidden = archive.hidden;
    if (hidden === undefined || hidden === null) continue;
    if (typeof hidden.passed !== 'number' || typeof hidden.total !== 'number') continue;
    return {
      iteration: typeof archive.iteration === 'number' ? archive.iteration : index + 1,
      passed: hidden.passed,
      total: hidden.total,
    };
  }
  return null;
}

/** What a verdict's seats cost and where its contract came from, beside the
 * round's verification, for `verify_summary_of`. */
export type VerifySummaryInput = {
  verification: Pick<Verification, 'report' | 'verdict' | 'files'>;
  contract_source: VerifySummary['contract_source'];
  contract_cost_usd: number;
  verifier_cost_usd: number;
};

/** A round's verdict as `--json` and `summary.json` carry it, for `volley
 * verify` and a full run alike: each item with its status, the command the
 * verifier ran for it and what that showed, the reasons and the items not
 * verified, every command the harness refuted, and the seed-form re-run of
 * the gate when a full run made one. An item's command and
 * what it showed come from its result after the harness; an item the
 * verifier gave none has neither. */
export function verify_summary_of(input: VerifySummaryInput): VerifySummary {
  const { report, verdict, files } = input.verification;
  const by_item = new Map(report.results.map((result) => [result.item, result]));
  return {
    status: verdict.status,
    contract_source: input.contract_source,
    items: verdict.items.map((item) => {
      const result = by_item.get(item.id);
      return {
        id: item.id,
        slug: item.slug,
        status: item.status,
        command: result?.command ?? null,
        saw: result === undefined || result.saw === '' ? null : result.saw,
      };
    }),
    counts: verdict.counts,
    unverified: verdict.unverified,
    reasons: verdict.reasons,
    refuted: report.refuted.map(({ command, subject, reason }) => ({ command, subject, reason })),
    ...(verdict.standing_tests !== undefined ? { standing_tests: verdict.standing_tests } : {}),
    contract_cost_usd: input.contract_cost_usd,
    verifier_cost_usd: input.verifier_cost_usd,
    files,
  };
}

/** The paths the build changed, as the last iteration that measured them
 * archived them: the change set is measured from the run's baseline, so the
 * last one is the build as it ended. Its gate edits are listed in full and
 * its other files up to the change set's cap, so a manifest among the gate
 * files is never cut. A resumed run measures from where it resumed. */
function changed_paths(archives: readonly IterationArchive[]): string[] {
  const changes = archives.findLast((archive) => archive.changes !== undefined && archive.changes !== null)?.changes;
  if (changes === undefined || changes === null) return [];
  const files = (changes.files ?? []).flatMap((file) => (typeof file.path === 'string' ? [file.path] : []));
  return [...new Set([...(changes.gate_edits ?? []), ...files])];
}

/** The last round's tally as the run folder holds it, or null: no round
 * reached the verifier, or the file is cut short. */
function read_verdict(run_dir: string): AttentionInput['verdict'] {
  try {
    const held = JSON.parse(readFileSync(join(run_dir, 'verdict.json'), 'utf8')) as AttentionInput['verdict'];
    return held !== null && Array.isArray(held.items) ? held : null;
  } catch {
    return null;
  }
}

/**
 * A full run's attention reasons (D64 (attention-reasons)), read from its
 * state directory alone: the last round's `verdict.json`, the lead ledger
 * and the last archived change set. Reading the folder, not the loop's
 * state, means a run recorded before the reasons existed can be read the
 * same way (`./use_ledger.ts`). A folder that is gone has none to give.
 */
export function read_attention(run_dir: string): AttentionReason[] {
  return attention_reasons({
    verdict: read_verdict(run_dir),
    ledger: read_ledger(run_dir),
    changed: changed_paths(read_archives_in(run_dir)),
  });
}

/** The record of a run's red-first tests as `archive_red_first` writes it,
 * as a path from the run's state directory, and as much of it as the kept
 * tests' paths are read from. Every field is optional, so a torn or older
 * record gives no path instead of throwing. */
const RED_FIRST_RECORD = join('tests', 'red_first.json');
type RedFirstArchive = {
  lock?: Array<{ path?: unknown }>;
  hidden?: { tests?: Array<{ files?: Array<{ path?: unknown }> }> } | null;
};

function paths_of(files: ReadonlyArray<{ path?: unknown }> | undefined): string[] {
  return (Array.isArray(files) ? files : []).flatMap((file) => (typeof file.path === 'string' ? [file.path] : []));
}

/**
 * A full run's kept tests, by path from the build root (D8
 * (kept-tests-on-the-record) in
 * `.plumbbob/builds/2026-11-28-runciter-0-5-1-say-what-volley-knows-on-the-wire/`):
 * the files the harness placed in the build root and locked, read from the
 * run folder's red-first record. The lock holds visible tests only, since a
 * hidden test's file is never in the build root. A path the hidden share
 * names is left out all the same, so no change to how the lock is filled
 * can list one (keyframes C12 (hidden-holdout)). Sorted, each path once;
 * none when no tester ran or the record can't be read.
 */
export function read_tester_files(run_dir: string): string[] {
  let record: RedFirstArchive | null;
  try {
    record = JSON.parse(readFileSync(join(run_dir, RED_FIRST_RECORD), 'utf8')) as RedFirstArchive | null;
  } catch {
    return [];
  }
  if (typeof record !== 'object' || record === null) return [];
  const hidden_tests = Array.isArray(record.hidden?.tests) ? record.hidden.tests : [];
  const hidden = new Set(hidden_tests.flatMap((test) => paths_of(test.files)));
  return [...new Set(paths_of(record.lock))].filter((path) => !hidden.has(path)).toSorted();
}

/** What a full run's result adds to the verdict: its ledger, read from the
 * run folder, the hidden tests at its first green gate, read from the
 * iteration archive, its attention reasons, read from both, and its kept
 * tests' paths, read from the red-first record. */
export function full_run_extras(
  config: ResolvedConfig,
): Pick<RunResult, 'ledger' | 'hidden_first_green' | 'attention' | 'tester_files'> {
  const run_dir = run_state_dir(config);
  return {
    ledger: read_ledger(run_dir),
    hidden_first_green: first_green_hidden(config),
    attention: read_attention(run_dir),
    tester_files: read_tester_files(run_dir),
  };
}

/** Fold the comparison block onto a `RunResult`, reading the per-iteration
 * archive for the check trajectory and salvage aggregate. Pure over its inputs
 * plus the on-disk archive; `write_run_summary` persists the result. */
export function build_run_summary(config: ResolvedConfig, result: RunResult): RunSummary {
  const archives = read_iteration_archives(config);
  const holdout_points = holdout_trajectory(archives);
  const wall_clock_ms =
    result.completed_at === null
      ? null
      : Date.parse(result.completed_at) - Date.parse(result.started_at);
  return {
    ...result,
    comparison: {
      builder_transport: config.mode !== 'run' ? null : transport_of(config.builder_provider),
      critic_transport: transport_of(config.critic_provider),
      iterations_to_converge:
        converged_status(result.status) ? result.iterations_completed : null,
      wall_clock_ms,
      total_cost_usd: result.total_cost_usd,
      builder_cost_usd: result.builder_cost_usd,
      critic_cost_usd: result.critic_cost_usd,
      tester_cost_usd: result.tester_cost_usd,
      tester_passed_early: result.status === 'tester_passed_early',
      tester_proof: archived_tester_proof(archives),
      prefilter_cost_usd: result.prefilter_cost_usd,
      final_verdict: result.final_verdict,
      check_trajectory: check_trajectory(archives),
      gate_edits: all_gate_edits(archives),
      restored_tests: all_restored_tests(archives),
      unmet_criteria: archives.at(-1)?.unmet_criteria ?? [],
      local_salvage: salvage_stats(archives),
      critic_degraded: any_critic_degraded(archives),
      critic_degrade_causes: critic_degrade_causes(archives),
      rungs: config.mode !== 'run' ? [] : archives.map(archived_rung),
      rung_models:
        config.mode !== 'run'
          ? []
          : archives.map(archived_rung_model),
      holdout_trajectory: holdout_points,
      holdout_final: holdout_final(archives, holdout_points),
      ladder_flat: config.mode !== 'run' || ladder_flat(archives, config.builder_model),
    },
  };
}

/** Write the enriched summary to the run's `summary.json` (the projection the
 * examples' comparison is read from). */
export function write_run_summary(config: ResolvedConfig, result: RunResult): void {
  writeFileSync(
    state_path(config, 'summary.json'),
    `${JSON.stringify(build_run_summary(config, result), null, 2)}\n`,
  );
}
