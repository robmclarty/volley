/**
 * `volley matrix` (v0.4.1): sweep a set of builder×critic *model*
 * combinations serially over one otherwise-fixed config, then aggregate every
 * run's `comparison` block into a single table. A subcommand — not a bash
 * wrapper around `docker run` — so it reuses `resolve_config`, the forced
 * per-combo worktree reset, and the enriched summary writer instead of
 * reimplementing them.
 *
 * Execution is serial by design: the local providers share one GPU, so
 * parallel combos would thrash the Ollama model loader. Each combo forces
 * `--worktree --discard-worktree` for a clean per-combo reset: a sweep
 * wants verdicts, not effects, so every seat's work is thrown away with its
 * branch — never salvaged onto one, never squash-merged onto the operator's
 * branch.
 *
 * **A seat is measured over `repeat` attempts, not one.** A single run answers
 * "did this pairing converge that time", which is the only question n=1 can
 * answer honestly: local runs are stochastic, so one sample supports a *hard*
 * failure (`research/v3-comparison-finding.md` reproduced the qwen3.6 critic
 * death 2/2) and nothing else — not iterations-to-converge, not wall clock. With
 * `--repeat` the row reports a pass *rate* and averages over the attempts behind
 * it, and every attempt's own summary is kept.
 *
 * **A row says why a seat fell off**, not just that it did. `budget_exhausted`
 * is a status, not a diagnosis; the failing check slots, the criteria still
 * unmet, a cost cap, or a gate edit are. Each is read from the attempt's
 * `comparison` block and folded into one `reason`.
 *
 * Sweep-level exit semantics: an attempt that *runs* — even to a
 * non-success status — is a *result*, shown in the table; the sweep only
 * "breaks" (nonzero) when an attempt yields no recoverable summary at all.
 *
 * **Arms** (the seat tournament): a tournament compares whole arrangements —
 * a ladder, a tester, a prefilter, seats, efforts — and a builder×critic cross
 * product can't name those. `--arms <file>` takes named arms, each a partial
 * config laid over the base, and sweeps them repeat by repeat so time of day and
 * rate limits fall evenly across the arms instead of on whichever ran last.
 * A tournament also outlives one process and one workspace, so an arm's runs
 * get ids fixed by task, arm and repeat: a finished run is skipped and read
 * back, an unfinished one is moved aside and run again, `--shard i/n` splits
 * the enumeration across workspace clones, and a `STOP` file ends it between
 * runs. Its results carry the hidden holdout (trusted and false passes), so
 * they are written under the state root, where no seat's shell can read them,
 * and never into the workspace.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolve_config } from './config.js';
import { run_volley } from './orchestrator.js';
import type { Renderer } from './render/renderer.js';
import { build_run_summary } from './summary.js';
import type { HoldoutPoint, RunSummary } from './summary.js';
import { config_error, converged_status } from './types.js';
import type { DegradeCause, ResolvedConfig, RunStatus, Verdict, VolleyConfig } from './types.js';
import { default_state_root, path_inside, RUN_ID_PATTERN, state_path } from './workspace.js';

/** The sweep's nonzero exit: at least one attempt produced no summary at all.
 * Distinct from an attempt that merely did not converge — that is still a
 * result and the sweep exits 0. Kept matrix-local (not a phase exit code) so the
 * existing exit-code semantics are untouched. */
export const EXIT_MATRIX_INCOMPLETE = 1;

/** How many times each seat runs when `--repeat` is not given. One attempt is
 * enough to smoke-test a pairing and is what a quick sweep wants; anything that
 * compares seats should raise it. */
const DEFAULT_REPEAT = 1;

/** One builder×critic model pairing in the cross product. */
export type MatrixCombo = { builder: string; critic: string };

/** One run of one seat: what the sweep reads back from that attempt's summary.
 * `status: 'broke'` means the attempt produced no summary at all — the only
 * outcome that fails the sweep. */
export type MatrixAttempt = {
  attempt: number;
  status: RunStatus | 'broke';
  converged: boolean;
  iterations_to_converge: number | null;
  wall_clock_ms: number | null;
  total_cost_usd: number | null;
  final_verdict: Verdict | null;
  /** The check slots failing on the last iteration that ran one. */
  failing_slots: string[];
  /** What the critic still judged unmet when the run stopped. */
  unmet_criteria: string[];
  gate_edits: string[];
  critic_degraded: boolean;
  /** Why this attempt's degraded verdicts degraded; empty when none did. */
  critic_degrade_causes: DegradeCause[];
  tool_calls: number;
  salvaged_tool_calls: number;
  error: string | null;
  /** Why this attempt did not converge, in a few words; null when it did. */
  reason: string | null;
  /** The run's fixed id, for a sweep that fixes them (`--arms`). */
  run_id?: string;
  /** True when the run had a finished summary already and was read back, not
   * run again. */
  skipped?: boolean;
} & Partial<AttemptHoldout>;

/** What the hidden holdout says of one attempt. Present on a sweep with arms or
 * a holdout, absent on a plain one so its `--json` is as it was. */
export type AttemptHoldout = {
  /** The run succeeded and its final holdout ran and passed. */
  trusted_pass: boolean;
  /** The run succeeded and its final holdout ran and failed: the work the
   * seats approved and the holdout didn't. */
  false_pass: boolean;
  /** The holdout's passed/total after build 1, or null where it scored none. */
  holdout_first: number | null;
  /** The holdout's passed/total on the work the run ended on, or null. */
  holdout_final: number | null;
};

/** One table row: a seat, aggregated over its attempts, with every attempt kept
 * for `--json` consumers that want the spread rather than the average. */
export type MatrixRow = {
  builder: string;
  critic: string;
  /** Attempts made, and how many converged: the row's headline. */
  runs: number;
  converged: number;
  /** Mean over *converged* attempts — averaging in a run that never converged
   * would report an iteration count that never happened. Null when none did. */
  mean_iterations: number | null;
  /** Mean over every attempt that reported a wall clock, converged or not: a
   * seat that burns twenty minutes before giving up costs you that either way. */
  mean_wall_clock_ms: number | null;
  mean_cost_usd: number | null;
  /** Salvaged tool calls over total tool calls across all attempts — a ratio of
   * totals, not a mean of ratios, so a busy attempt weighs more than a quiet one. */
  salvage_rate: number | null;
  /** True when *any* attempt's critic degraded to the tool-less rung. */
  critic_degraded: boolean;
  /** Every reason any attempt's critic degraded, each once. */
  critic_degrade_causes: DegradeCause[];
  /** Every gate path any attempt's builder edited (`src/changes.ts`). */
  gate_edits: string[];
  /** The most recent non-converged attempt's reason; null when all converged. */
  reason: string | null;
  attempts: MatrixAttempt[];
  /** The arm's name, or for a pairing swept beside arms its `builder__critic`
   * key. Set on a sweep with arms only. */
  arm?: string;
  /** Attempts that succeeded with a passing final holdout, and attempts that
   * succeeded with a failing one. Set on a sweep with arms or a holdout. */
  trusted_passes?: number;
  false_passes?: number;
  /** Mean holdout fraction (passed/total) after build 1 and at the end, over
   * the attempts that scored one; null where none did. */
  holdout_first_mean?: number | null;
  holdout_final_mean?: number | null;
};

/** The sweep as one document: what `--json` prints and `matrix.json` holds. */
export type MatrixDocument = {
  combos: MatrixRow[];
  /** The arms file's task name. Set on a sweep with arms only. */
  task?: string;
  /** Which part of the sweep this is. Set on a sharded sweep only. */
  shard?: MatrixShard;
  /** A STOP file ended the sweep before its last run. */
  stopped?: boolean;
};

export type MatrixOutcome = {
  rows: MatrixRow[];
  ok: boolean;
  /** A STOP file ended the sweep before its last run. */
  stopped: boolean;
  document: MatrixDocument;
  /** The file the document was written to. */
  path: string;
};

/** Runs one attempt at one seat and returns its enriched summary. Injected in
 * tests so the cross product, repeats, persistence, and table can be exercised
 * with stubbed runs. `run_id` is the run's fixed id where the sweep fixes them
 * (`--arms`), else undefined and the run draws its own. */
export type ComboRunner = (
  base: VolleyConfig,
  combo: MatrixCombo,
  renderer: Renderer,
  attempt: number,
  run_id?: string,
) => Promise<RunSummary>;

/** Resolves one run's config before the sweep starts anything, so a bad arm
 * fails before the first run spends. Returns the models the run will use. */
export type RunResolver = (
  config: VolleyConfig,
  run_id: string,
) => Pick<ResolvedConfig, 'builder_model' | 'critic_model'>;

/** One named arm: a partial config laid over the base. */
export type MatrixArm = { name: string; overlay: Partial<VolleyConfig> };

/** The arms file: a short task name and its arms, in the file's order. */
export type MatrixArms = { task: string; arms: MatrixArm[] };

/** `--shard i/n`: this process runs every nth run, starting at the ith. */
export type MatrixShard = { index: number; of: number };

export type RunMatrixOptions = {
  base: VolleyConfig;
  builders: string[];
  critics: string[];
  matrix_dir: string;
  renderer: Renderer;
  repeat?: number;
  run_combo?: ComboRunner;
  arms?: MatrixArms;
  shard?: MatrixShard;
  /** The root each run's state sits under, where a sweep with arms or a
   * holdout keeps its results and looks for finished runs. Defaults to the
   * default state root. */
  state_root?: string;
  /** Resolves a run's config up front; defaults to `resolve_config`. */
  resolve_run?: RunResolver;
  /** The arms file's path, so a sweep whose arms carry a holdout command can
   * refuse an arms file kept inside the workspace, where a seat could read it. */
  arms_path?: string;
  /** Called once for each arm after its config resolved, so the caller can warn
   * about what that arm turns on (an unsandboxed builder, a flat ladder). */
  on_arm_resolved?: (arm: string, config: VolleyConfig) => void;
  /** Where the run markers and the stop notice go; defaults to stderr, which
   * `--json` leaves open for humans. */
  log?: (line: string) => void;
};

/** Split a `--builders`/`--critics` value into a trimmed, non-empty model
 * list. Empty or all-whitespace is a config error, refused before any spend. */
export function parse_model_list(value: string | undefined, flag: string): string[] {
  const items = (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (items.length === 0) {
    throw config_error(`${flag} must be a comma-separated list of at least one model`);
  }
  return items;
}

/** Validate `--repeat`: attempts per seat, a positive integer. Refused before
 * any spend, like every other cap. */
export function parse_repeat(value: number | string | undefined): number {
  if (value === undefined) return DEFAULT_REPEAT;
  const repeat = Number(value);
  if (!Number.isInteger(repeat) || repeat < 1) {
    throw config_error(`--repeat must be a positive integer; got: ${String(value)}`);
  }
  return repeat;
}

/** The kind of value each setting takes. */
type SettingKind = 'string' | 'number' | 'boolean' | 'strings';

/** Every setting a config file takes, with the kind of value it takes. Typed
 * against `VolleyConfig`, so a new setting fails to compile here until an arm
 * is told whether it may name it. The kind is checked in the arms file because
 * a boolean written as the string "false" is truthy to the code that reads it,
 * and would flip the arm's treatment without a word. */
/** What an arm never names: the caller's items, which a host hands a run
 * (runciter's criteria), not a setting a sweep varies. */
type ArmlessKey = 'caller_items';

const VOLLEY_CONFIG_KEYS: Readonly<Record<Exclude<keyof VolleyConfig, ArmlessKey>, SettingKind>> = {
  prompt: 'string',
  workspace: 'string',
  criteria: 'string',
  check: 'string',
  builder_model: 'string',
  builder_provider: 'string',
  builder_url: 'string',
  builder_max_steps: 'number',
  builder_max_tool_calls: 'number',
  builder_max_output_tokens: 'number',
  builder_trim_history: 'number',
  effort_ladder: 'strings',
  ladder: 'strings',
  allow_unsandboxed_builder: 'boolean',
  critic_model: 'string',
  critic_provider: 'string',
  critic_url: 'string',
  critic_effort: 'string',
  tester: 'string',
  tester_model: 'string',
  contract_model: 'string',
  verifier_model: 'string',
  review_model: 'string',
  verify: 'string',
  verify_provider: 'string',
  verify_url: 'string',
  verify_model: 'string',
  hidden_share: 'number',
  seed_gate: 'string',
  verifier_allow_hosts: 'strings',
  critic_prefilter: 'string',
  lean_seats: 'boolean',
  probe: 'boolean',
  lean: 'boolean',
  pin: 'boolean',
  spec: 'boolean',
  steps: 'boolean',
  holdout: 'string',
  builder_permission_mode: 'string',
  critic: 'string',
  max_iterations: 'number',
  max_cost_usd: 'number',
  git_checkpoints: 'boolean',
  worktree: 'boolean',
  discard_worktree: 'boolean',
  gate_paths: 'strings',
  fail_on_gate_edit: 'boolean',
  sandbox_image: 'string',
  state_dir: 'string',
  verbose: 'boolean',
  quiet: 'boolean',
  json: 'boolean',
  show_thinking: 'boolean',
  dry_run: 'boolean',
};

function setting_matches(kind: SettingKind, value: unknown): boolean {
  switch (kind) {
    case 'string':
      return typeof value === 'string' && value.trim().length > 0;
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'strings':
      return Array.isArray(value) && value.every((item) => typeof item === 'string' && item.length > 0);
  }
}

const KIND_NOUNS: Readonly<Record<SettingKind, string>> = {
  string: 'a non-empty string',
  number: 'a number',
  boolean: 'true or false (not a string)',
  strings: 'a list of non-empty strings',
};

/** Arm names that would collide with a file the sweep keeps beside the arms'
 * folders (`STOP`, `matrix.json`), compared without case since the folders may
 * sit on a case-insensitive disk. */
const RESERVED_ARM_NAMES: readonly string[] = ['stop', 'matrix'];

/** What the whole sweep shares, so no arm may differ on it: the workspace and
 * state root every run is found by, the throw-away worktree the sweep forces,
 * and the output the one renderer was made with. */
const SWEEP_WIDE_KEYS: ReadonlyArray<keyof VolleyConfig> = [
  'workspace',
  'state_dir',
  'worktree',
  'discard_worktree',
  'dry_run',
  'json',
  'verbose',
  'quiet',
  'show_thinking',
];

function is_plain_object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const NAME_RULE = "letters, digits, '-' and '_', starting with a letter or digit";

function parse_arm(name: string, value: unknown, source: string): MatrixArm {
  if (!RUN_ID_PATTERN.test(name)) {
    throw config_error(
      `${source}: arm name "${name}" must be ${NAME_RULE}, since it names the arm's runs`,
    );
  }
  if (/^\d+$/.test(name)) {
    throw config_error(
      `${source}: arm name "${name}" is all digits, which a JSON parser lists first whatever the file's order: add a letter, such as "A${name}"`,
    );
  }
  if (RESERVED_ARM_NAMES.includes(name.toLowerCase())) {
    throw config_error(
      `${source}: arm name "${name}" is kept for the sweep's own files (the STOP file and matrix.json): rename it, such as "${name}_arm"`,
    );
  }
  if (!is_plain_object(value)) {
    throw config_error(`${source}: arm "${name}" must be an object of config settings`);
  }
  const overlay: Record<string, unknown> = {};
  for (const [key, setting] of Object.entries(value)) {
    const kind = Object.hasOwn(VOLLEY_CONFIG_KEYS, key)
      ? VOLLEY_CONFIG_KEYS[key as Exclude<keyof VolleyConfig, ArmlessKey>]
      : null;
    if (kind === null) {
      throw config_error(
        `${source}: arm "${name}" names an unknown setting "${key}": use a config file's snake_case keys, such as builder_model`,
      );
    }
    if ((SWEEP_WIDE_KEYS as readonly string[]).includes(key)) {
      throw config_error(
        `${source}: arm "${name}" sets ${key}, which the whole sweep shares: set it in the base config or on the command line`,
      );
    }
    // A null clears what the base set. It is kept as `undefined`, which laid
    // over the base replaces its value and leaves the setting to its default;
    // leaving the key out would let the base's value through.
    if (setting === null) {
      overlay[key] = undefined;
      continue;
    }
    if (!setting_matches(kind, setting)) {
      throw config_error(
        `${source}: arm "${name}" sets ${key} to ${JSON.stringify(setting)}, which must be ${KIND_NOUNS[kind]}`,
      );
    }
    overlay[key] = setting;
  }
  return { name, overlay: overlay as Partial<VolleyConfig> };
}

/** Parse an arms file's text: `{ "task": "t1", "arms": { "C0": { ... } } }`.
 * Names and shape are checked here, before any run, because a typo in an arm's
 * setting would otherwise run a tournament arm that never had its treatment. */
export function parse_arms(text: string, source = '--arms'): MatrixArms {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw config_error(`${source} is not valid JSON: ${detail}`);
  }
  if (!is_plain_object(parsed)) {
    throw config_error(`${source} must be a JSON object with a "task" and its "arms"`);
  }
  for (const key of Object.keys(parsed)) {
    if (key !== 'task' && key !== 'arms') {
      throw config_error(`${source} has an unknown key "${key}": it takes "task" and "arms"`);
    }
  }
  const task = parsed['task'];
  if (typeof task !== 'string' || !RUN_ID_PATTERN.test(task)) {
    throw config_error(
      `${source}: "task" must be a short name of ${NAME_RULE}, since it names every run; got: ${JSON.stringify(task)}`,
    );
  }
  const arms = parsed['arms'];
  if (!is_plain_object(arms) || Object.keys(arms).length === 0) {
    throw config_error(`${source}: "arms" must be an object with at least one named arm`);
  }
  const parsed_arms = Object.entries(arms).map(([name, value]) => parse_arm(name, value, source));
  const lowered = new Set<string>();
  for (const arm of parsed_arms) {
    const folded = arm.name.toLowerCase();
    if (lowered.has(folded)) {
      throw config_error(
        `${source}: arm "${arm.name}" repeats another arm's name apart from its case, and run ids are lowercased: rename one`,
      );
    }
    lowered.add(folded);
  }
  return { task, arms: parsed_arms };
}

/** Read and parse the file `--arms` names. */
export function load_arms_file(path: string): MatrixArms {
  const abs = resolve(path);
  if (!existsSync(abs)) {
    throw config_error(`--arms file not found: ${abs}`);
  }
  let text: string;
  try {
    text = readFileSync(abs, 'utf8');
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw config_error(`--arms file could not be read: ${abs}: ${detail}`);
  }
  return parse_arms(text, `--arms ${abs}`);
}

/** Validate `--shard i/n`: `i` from 1 to `n`. A bare number is what cac makes
 * of `1`, so it can only be a missing `/n`. Undefined is no sharding. */
export function parse_shard(value: number | string | undefined): MatrixShard | null {
  if (value === undefined) return null;
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(String(value));
  const index = Number(match?.[1]);
  const of = Number(match?.[2]);
  if (match === null || index > of) {
    throw config_error(
      `--shard must be i/n with i from 1 to n, such as 2/4 for the second of four processes; got: ${String(value)}`,
    );
  }
  return { index, of };
}

/** The builder and critic lists of a sweep. Without arms both are required, as
 * ever. With arms they are optional, but a cross product needs both sides, so
 * naming one alone is refused rather than guessed at. */
export function parse_sweep_models(
  builders: string | undefined,
  critics: string | undefined,
  arms_given: boolean,
): { builders: string[]; critics: string[] } {
  if (arms_given && builders === undefined && critics === undefined) {
    return { builders: [], critics: [] };
  }
  if (arms_given && (builders === undefined) !== (critics === undefined)) {
    throw config_error(
      'with --arms, --builders and --critics go together: give both for a builder×critic sweep beside the arms, or neither',
    );
  }
  return {
    builders: parse_model_list(builders, '--builders'),
    critics: parse_model_list(critics, '--critics'),
  };
}

/** The config one seat runs under: the base task with this combo's models and a
 * forced throw-away worktree — `--worktree` isolates the seat's effects and
 * `--discard-worktree` throws them away at teardown, so a sweep of N seats leaves
 * neither N branches behind nor N squash commits on the operator's branch. */
export function combo_config(base: VolleyConfig, combo: MatrixCombo): VolleyConfig {
  return {
    ...base,
    builder_model: combo.builder,
    critic_model: combo.critic,
    worktree: true,
    discard_worktree: true,
  };
}

/** The default combo runner: resolve this seat's config, run the loop, and fold
 * on the comparison block.
 * If the run throws (an unsalvageable phase failure), recover the best-effort
 * `summary.json` the orchestrator wrote so the attempt is still a result;
 * rethrow only when nothing is recoverable — then the sweep breaks. */
const default_run_combo: ComboRunner = async (base, combo, renderer, _attempt, run_id) => {
  const config = resolve_config(combo_config(base, combo), run_id === undefined ? {} : { run_id });
  try {
    const result = await run_volley(config, { renderer });
    return build_run_summary(config, result);
  } catch (err) {
    const recovered = read_run_summary(config);
    if (recovered === null) throw err;
    return recovered;
  }
};

/** Read a run's `summary.json` from its state directory (a base config's
 * `state_dir` moves it there), or null if it is missing/unparseable — the
 * signal `default_run_combo` uses to tell a merely-errored attempt (summary on
 * disk) from a truly broken one (nothing to recover). */
function read_run_summary(config: ResolvedConfig): RunSummary | null {
  const path = state_path(config, 'summary.json');
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as RunSummary;
  } catch {
    return null;
  }
}

/** How much of a criterion or an error a `reason` carries before it is cut —
 * enough to recognise which one, short enough for a table cell. */
const REASON_MAX = 44;

function clip(text: string): string {
  const flat = text.replaceAll(/\s+/g, ' ').trim();
  return flat.length > REASON_MAX ? `${flat.slice(0, REASON_MAX - 1)}…` : flat;
}

/** The check slots failing on the last iteration that ran a check. */
function last_failing_slots(summary: RunSummary): string[] {
  const ran = summary.comparison.check_trajectory.filter((point) => point.ran);
  return ran.at(-1)?.failing_slots ?? [];
}

/**
 * Why this attempt did not converge, in a few words — the column that turns a
 * sweep from "which seats passed" into "where each one falls off".
 *
 * Ordered by how *specific* the answer is: a halt names itself, a failing check
 * names its slots, and a run that was gated only by the critic names what it
 * still judged unmet. `budget_exhausted` with nothing else to say means the loop
 * ran out of iterations while the critic kept asking for changes it did not
 * enumerate — worth seeing as exactly that.
 */
export function failure_reason(summary: RunSummary): string | null {
  if (converged_status(summary.status)) return null;
  if (summary.status === 'cost_cap_reached') return 'cost cap';
  if (summary.status === 'interrupted') return 'interrupted';
  if (summary.status === 'gate_edit_blocked') {
    return clip(`gate edit: ${summary.comparison.gate_edits.join(', ')}`);
  }
  const failing = last_failing_slots(summary);
  if (failing.length > 0) return clip(`check: ${failing.join(', ')}`);
  const unmet = summary.comparison.unmet_criteria;
  if (unmet.length === 1) return clip(`unmet: ${unmet[0] ?? ''}`);
  if (unmet.length > 1) return clip(`unmet: ${String(unmet.length)} criteria`);
  return summary.status === 'error' ? 'run error' : String(summary.status);
}

/** A holdout score as a fraction of its total, or null where it scored none
 * (no point, a check that gave only an exit code, or an empty suite). */
function holdout_score(point: HoldoutPoint | null | undefined): number | null {
  if (point === null || point === undefined) return null;
  if (point.passed === null || point.total === null || point.total <= 0) return null;
  return point.passed / point.total;
}

const NO_HOLDOUT: AttemptHoldout = {
  trusted_pass: false,
  false_pass: false,
  holdout_first: null,
  holdout_final: null,
};

/** What the hidden holdout says of a run. A pass is trusted only when the run
 * succeeded and its final holdout ran and passed; a false pass is a success the
 * holdout failed. A run that failed, or whose final iteration ran no holdout,
 * is neither. */
function attempt_holdout(summary: RunSummary): AttemptHoldout {
  const c = summary.comparison;
  const final = c.holdout_final;
  const judged = converged_status(summary.status) && final !== null && final.ran;
  return {
    trusted_pass: judged && final.ok,
    false_pass: judged && !final.ok,
    holdout_first: holdout_score(c.holdout_trajectory.find((point) => point.iteration === 1)),
    holdout_final: holdout_score(final),
  };
}

/** What a sweep adds to an attempt beyond the summary it read. */
type AttemptExtras = { run_id: string | null; skipped: boolean; holdout: boolean };

const PLAIN_ATTEMPT: AttemptExtras = { run_id: null, skipped: false, holdout: false };

function with_extras(attempt: MatrixAttempt, summary: RunSummary | null, extras: AttemptExtras): MatrixAttempt {
  return {
    ...attempt,
    ...(extras.run_id !== null ? { run_id: extras.run_id } : {}),
    ...(extras.skipped ? { skipped: true } : {}),
    ...(extras.holdout ? (summary === null ? NO_HOLDOUT : attempt_holdout(summary)) : {}),
  };
}

function attempt_from_summary(
  attempt: number,
  summary: RunSummary,
  extras: AttemptExtras = PLAIN_ATTEMPT,
): MatrixAttempt {
  return with_extras(summary_attempt(attempt, summary), summary, extras);
}

function summary_attempt(attempt: number, summary: RunSummary): MatrixAttempt {
  const c = summary.comparison;
  return {
    attempt,
    status: summary.status,
    converged: converged_status(summary.status),
    iterations_to_converge: c.iterations_to_converge,
    wall_clock_ms: c.wall_clock_ms,
    total_cost_usd: c.total_cost_usd,
    final_verdict: c.final_verdict,
    failing_slots: last_failing_slots(summary),
    unmet_criteria: c.unmet_criteria,
    gate_edits: c.gate_edits,
    critic_degraded: c.critic_degraded,
    critic_degrade_causes: c.critic_degrade_causes,
    tool_calls: c.local_salvage.tool_calls,
    salvaged_tool_calls: c.local_salvage.salvaged_tool_calls,
    error: null,
    reason: failure_reason(summary),
  };
}

function broke_attempt(
  attempt: number,
  message: string,
  extras: AttemptExtras = PLAIN_ATTEMPT,
): MatrixAttempt {
  return with_extras(plain_broke_attempt(attempt, message), null, extras);
}

function plain_broke_attempt(attempt: number, message: string): MatrixAttempt {
  return {
    attempt,
    status: 'broke',
    converged: false,
    iterations_to_converge: null,
    wall_clock_ms: null,
    total_cost_usd: null,
    final_verdict: null,
    failing_slots: [],
    unmet_criteria: [],
    gate_edits: [],
    critic_degraded: false,
    critic_degrade_causes: [],
    tool_calls: 0,
    salvaged_tool_calls: 0,
    error: message,
    reason: clip(`broke: ${message}`),
  };
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((total, value) => total + value, 0) / values.length;
}

function defined_numbers(values: Array<number | null>): number[] {
  return values.filter((value): value is number => value !== null);
}

/** Fold a seat's attempts into one row. Every aggregate names the population it
 * is over (see `MatrixRow`), because averaging the wrong set is how a sweep
 * reports a number nothing actually did. */
function aggregate_row(row: SweepRow, attempts: MatrixAttempt[], sweep: SweepShape): MatrixRow {
  const { combo } = row;
  const converged = attempts.filter((attempt) => attempt.converged);
  const tool_calls = attempts.reduce((total, attempt) => total + attempt.tool_calls, 0);
  const salvaged = attempts.reduce((total, attempt) => total + attempt.salvaged_tool_calls, 0);
  const gate_edits = new Set(attempts.flatMap((attempt) => attempt.gate_edits));
  return {
    builder: combo.builder,
    critic: combo.critic,
    runs: attempts.length,
    converged: converged.length,
    mean_iterations: mean(defined_numbers(converged.map((a) => a.iterations_to_converge))),
    mean_wall_clock_ms: mean(defined_numbers(attempts.map((a) => a.wall_clock_ms))),
    mean_cost_usd: mean(defined_numbers(attempts.map((a) => a.total_cost_usd))),
    salvage_rate: tool_calls === 0 ? null : salvaged / tool_calls,
    critic_degraded: attempts.some((attempt) => attempt.critic_degraded),
    critic_degrade_causes: [
      ...new Set(attempts.flatMap((attempt) => attempt.critic_degrade_causes)),
    ],
    gate_edits: [...gate_edits].toSorted(),
    reason: attempts.findLast((attempt) => !attempt.converged)?.reason ?? null,
    attempts,
    ...(sweep.arms ? { arm: row.key } : {}),
    ...(sweep.holdout
      ? {
          trusted_passes: attempts.filter((a) => a.trusted_pass === true).length,
          false_passes: attempts.filter((a) => a.false_pass === true).length,
          holdout_first_mean: mean(defined_numbers(attempts.map((a) => a.holdout_first ?? null))),
          holdout_final_mean: mean(defined_numbers(attempts.map((a) => a.holdout_final ?? null))),
        }
      : {}),
  };
}

/** One line of the sweep: an arm, or a builder×critic pairing. `key` names its
 * run ids and its folder of summaries. `config` is what the run starts from:
 * the base, laid over with the arm's settings. */
type SweepRow = { key: string; combo: MatrixCombo; config: VolleyConfig };

/** What a sweep shows: an `arm` column, and the holdout columns. */
type SweepShape = { arms: boolean; holdout: boolean };

function cross_product(builders: string[], critics: string[]): MatrixCombo[] {
  return builders.flatMap((builder) => critics.map((critic) => ({ builder, critic })));
}

/** Filesystem-safe slug for a model name in a `.volley-matrix/` path (model
 * ids carry `:` and `/`, e.g. `qwen3.6:latest`). */
function slug(model: string): string {
  return model.replace(/[^a-zA-Z0-9._-]/g, '_');
}

function combo_key(combo: MatrixCombo): string {
  return `${slug(combo.builder)}__${slug(combo.critic)}`;
}

/** One attempt's run summary, copied out of the run's own state into the
 * sweep, so the sweep keeps its evidence beside its table. Every attempt gets
 * its own `run-NN/` so a repeated seat keeps all of its evidence, not just the
 * last run's. */
function persist_attempt(out_dir: string, row: SweepRow, attempt: number, summary: RunSummary): void {
  const dir = join(out_dir, row.key, `run-${String(attempt).padStart(2, '0')}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
}

/** The whole sweep as one machine-readable document, written where the run state
 * is — a long ladder sweep is worth re-reading without re-running. A shard has
 * a file of its own, so processes sharing one folder never overwrite each
 * other. */
function persist_matrix(out_dir: string, document: MatrixDocument, shard: MatrixShard | null): string {
  mkdirSync(out_dir, { recursive: true });
  const name = shard === null ? 'matrix.json' : `matrix.shard-${String(shard.index)}-of-${String(shard.of)}.json`;
  const path = join(out_dir, name);
  writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`);
  return path;
}

/** A run id fixed by task, arm and repeat: the same on every process and every
 * rerun, so a stopped sweep finds its own runs again. */
export function matrix_run_id(task: string, key: string, attempt: number): string {
  const part = key.replaceAll(/[^A-Za-z0-9_-]/g, '_');
  return `${task}-${part}-r${String(attempt).padStart(2, '0')}`.toLowerCase();
}

/** Whether a run's `summary.json` is final: completed, and ended in a state
 * that is a result. An interrupted or errored run is the sweep's to run again. */
function finished_summary(state_root: string, run_id: string): RunSummary | null {
  const path = join(state_root, run_id, 'summary.json');
  if (!existsSync(path)) return null;
  let summary: Partial<RunSummary> | null;
  try {
    summary = JSON.parse(readFileSync(path, 'utf8')) as Partial<RunSummary> | null;
  } catch {
    return null;
  }
  if (summary === null || typeof summary !== 'object') return null;
  const { completed_at, status, comparison } = summary;
  if (typeof completed_at !== 'string' || completed_at.length === 0) return null;
  if (status === undefined || status === 'interrupted' || status === 'error') return null;
  if (typeof comparison !== 'object' || comparison === null) return null;
  // A summary from a volley that predates the holdout fields can't be read for
  // them, so it is not a result this sweep can use: that run is run again.
  if (!Array.isArray(comparison.holdout_trajectory) || comparison.holdout_final === undefined) return null;
  return summary as RunSummary;
}

/** Refuse to count a finished run under a seat it was not run with. A run is
 * found by its id alone, so an arm edited since, or another arms file sharing
 * the task name, would otherwise have its old results read back as the new
 * treatment. The run's `config.json` records the models it resolved; a missing
 * or unreadable one is let through, since there is nothing to compare. Only the
 * models are compared, so a change to any other setting needs a new task name. */
function check_finished_matches(state_root: string, run: PlannedRun): void {
  const { run_id, row } = run;
  if (run_id === null || finished_summary(state_root, run_id) === null) return;
  const path = join(state_root, run_id, 'config.json');
  if (!existsSync(path)) return;
  let recorded: { builder_model?: unknown; critic_model?: unknown };
  try {
    recorded = JSON.parse(readFileSync(path, 'utf8')) as typeof recorded;
  } catch {
    return;
  }
  const { builder, critic } = row.combo;
  if (recorded.builder_model === builder && recorded.critic_model === critic) return;
  throw config_error(
    `${run_id} already finished with builder ${String(recorded.builder_model)} and critic ${String(recorded.critic_model)}, ` +
      `but "${row.key}" now resolves to builder ${builder} and critic ${critic}: its old result would be counted as the new arm's. ` +
      `Use a new task name for the changed arms file, or move ${join(state_root, run_id)} aside`,
  );
}

/** Move a run's unfinished state directory aside to `<run id>.void-N` under the
 * state root, never deleting it, so the run starts clean and what the stopped
 * attempt left stays to read. Returns where it went, or null when there was
 * nothing to move. */
function void_unfinished(state_root: string, run_id: string): string | null {
  const dir = join(state_root, run_id);
  if (!existsSync(dir)) return null;
  let n = 1;
  while (existsSync(`${dir}.void-${String(n)}`)) n += 1;
  const moved = `${dir}.void-${String(n)}`;
  renameSync(dir, moved);
  return moved;
}

/** One run the sweep will make or has made: which line, which repeat, and the
 * id it runs under where the sweep fixes them. */
type PlannedRun = { row: SweepRow; row_number: number; attempt: number; run_id: string | null };

/** Every run in the order the sweep makes them. With arms that is repeat by
 * repeat across the rows, so time of day and rate limits fall evenly on every
 * arm. Without arms it is row by row, as a builder×critic sweep always was. */
function enumerate_runs(rows: SweepRow[], repeat: number, by_repeat: boolean, task: string | null): PlannedRun[] {
  const attempts = Array.from({ length: repeat }, (_, index) => index + 1);
  const planned = (row: SweepRow, row_number: number, attempt: number): PlannedRun => ({
    row,
    row_number,
    attempt,
    run_id: task === null ? null : matrix_run_id(task, row.key, attempt),
  });
  return by_repeat
    ? attempts.flatMap((attempt) => rows.map((row, index) => planned(row, index + 1, attempt)))
    : rows.flatMap((row, index) => attempts.map((attempt) => planned(row, index + 1, attempt)));
}

/** The runs this process makes: every nth of the enumeration, run `j` counted
 * from 0 belonging to shard `(j mod n) + 1`. */
function shard_runs(runs: PlannedRun[], shard: MatrixShard | null): PlannedRun[] {
  if (shard === null) return runs;
  return runs.filter((_, position) => (position % shard.of) + 1 === shard.index);
}

const default_resolve_run: RunResolver = (config, run_id) =>
  resolve_config({ ...config, worktree: true, discard_worktree: true }, { run_id });

/** Resolve a run's config now, so a bad arm fails here, before the first run
 * spends, and says which arm it was. */
function resolve_up_front(resolve_run: RunResolver, label: string, config: VolleyConfig, run_id: string) {
  try {
    return resolve_run(config, run_id);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw config_error(`${label}: ${message}`);
  }
}

function sets_holdout(config: VolleyConfig): boolean {
  return typeof config.holdout === 'string' && config.holdout.length > 0;
}

type SweepPlan = {
  rows: SweepRow[];
  task: string | null;
  shape: SweepShape;
  out_dir: string;
  state_root: string;
};

/** Lay out the sweep before anything runs. With arms, every run's id is fixed
 * and checked, and every arm and pairing is resolved once, so nothing bad
 * surprises the sweep after its first run has spent. */
function plan_sweep(options: RunMatrixOptions, repeat: number): SweepPlan {
  const { base, arms } = options;
  const resolve_run = options.resolve_run ?? default_resolve_run;
  const task = arms?.task ?? null;
  const state_root = options.state_root ?? default_state_root(process.env);
  const pairings = cross_product(options.builders, options.critics);

  const arm_rows: SweepRow[] =
    arms === undefined
      ? []
      : arms.arms.map((arm) => {
          const config: VolleyConfig = { ...base, ...arm.overlay };
          const first_id = matrix_run_id(arms.task, arm.name, 1);
          const resolved = resolve_up_front(resolve_run, `arm "${arm.name}"`, config, first_id);
          options.on_arm_resolved?.(arm.name, config);
          return {
            key: arm.name,
            combo: { builder: resolved.builder_model, critic: resolved.critic_model },
            config,
          };
        });
  const rows: SweepRow[] = [
    ...arm_rows,
    ...pairings.map((combo) => {
      const row = { key: combo_key(combo), combo, config: base };
      if (task !== null) {
        const label = `builder ${combo.builder} with critic ${combo.critic}`;
        resolve_up_front(resolve_run, label, combo_config(base, combo), matrix_run_id(task, row.key, 1));
      }
      return row;
    }),
  ];

  if (task !== null) {
    const seen = new Set<string>();
    for (const run of enumerate_runs(rows, repeat, true, task)) {
      const id = run.run_id ?? '';
      if (seen.has(id)) {
        throw config_error(
          `run id ${id} would name two runs: rename the arm or pairing "${run.row.key}" so no two share one`,
        );
      }
      seen.add(id);
    }
  }

  const carries_holdout = sets_holdout(base) || rows.some((row) => sets_holdout(row.config));
  const holdout = arms !== undefined || carries_holdout;
  // Holdout results are for the operator alone, and a seat's shell can read the
  // workspace, so a sweep that carries them is written under the state root,
  // and that root has to be outside the workspace for that to mean anything.
  // The task name is folded because run ids are, so two spellings of one task
  // share one folder as they share their runs.
  const out_dir = holdout ? join(state_root, 'matrix', (task ?? 'sweep').toLowerCase()) : options.matrix_dir;
  if (carries_holdout && path_inside(base.workspace, state_root)) {
    throw config_error(
      `the sweep carries a holdout, but its state root ${state_root} sits inside the workspace ${base.workspace}, where a seat's shell could read the results: set state_dir to a path outside the workspace`,
    );
  }
  const arms_with_holdout = arms?.arms.some((arm) => sets_holdout(arm.overlay as VolleyConfig)) ?? false;
  if (arms_with_holdout && options.arms_path !== undefined && path_inside(base.workspace, options.arms_path)) {
    throw config_error(
      `an arm sets a holdout command, but the arms file ${options.arms_path} sits inside the workspace ${base.workspace}, where a seat's shell could read it: keep the arms file outside the workspace`,
    );
  }
  return { rows, task, shape: { arms: arms !== undefined, holdout }, out_dir, state_root };
}

/** The label a run is logged under: the old `matrix [i/n]` tag, with the
 * attempt when the seat repeats. */
function run_label(run: PlannedRun, rows: number, repeat: number): string {
  const tag = `matrix [${String(run.row_number)}/${String(rows)}]`;
  return repeat === 1 ? tag : `${tag} run ${String(run.attempt)}/${String(repeat)}`;
}

/** Run the sweep serially — `repeat` attempts per line — persisting every
 * attempt's summary and aggregating them into one table. */
export async function run_matrix(options: RunMatrixOptions): Promise<MatrixOutcome> {
  const { renderer } = options;
  const run_combo = options.run_combo ?? default_run_combo;
  const repeat = options.repeat ?? DEFAULT_REPEAT;
  const shard = options.shard ?? null;
  const log = options.log ?? ((line: string): void => void process.stderr.write(`${line}\n`));
  const plan = plan_sweep(options, repeat);
  const { rows, task, shape, out_dir, state_root } = plan;
  const runs = shard_runs(enumerate_runs(rows, repeat, task !== null, task), shard);
  renderer.info(
    `matrix: ${String(rows.length)} seat(s) × ${String(repeat)} run(s) = ` +
      `${String(rows.length * repeat)} run(s), serially` +
      (shard === null ? '' : `; shard ${String(shard.index)}/${String(shard.of)} makes ${String(runs.length)}`),
  );

  for (const run of runs) check_finished_matches(state_root, run);

  const attempts_by_row = new Map<SweepRow, MatrixAttempt[]>(rows.map((row) => [row, []]));
  const stop_path = join(out_dir, 'STOP');
  let ok = true;
  let stopped = false;
  for (const run of runs) {
    const { row, attempt, run_id } = run;
    const label = run_label(run, rows.length, repeat);
    const extras = (skipped: boolean): AttemptExtras => ({ run_id, skipped, holdout: shape.holdout });
    const attempts = attempts_by_row.get(row) ?? [];

    // A finished run is a result already: read it back, don't run it.
    const finished = run_id === null ? null : finished_summary(state_root, run_id);
    if (finished !== null) {
      persist_attempt(out_dir, row, attempt, finished);
      const result = attempt_from_summary(attempt, finished, extras(true));
      attempts.push(result);
      renderer.info(`${label}: ${run_id ?? ''} already finished (${result.status}), not run again`);
      continue;
    }

    if (existsSync(stop_path)) {
      stopped = true;
      ok = false;
      log(
        `matrix: stopped before ${run_id ?? label}: ${stop_path} exists, so no further run was started. ` +
          'Remove it and run the same command again to carry on',
      );
      break;
    }

    if (run_id !== null) {
      const moved = void_unfinished(state_root, run_id);
      if (moved !== null) renderer.info(`${label}: moved the unfinished state of ${run_id} aside to ${moved}`);
      log(`=== run ${run_id} start ===`);
    }
    renderer.info(`${label}: builder=${row.combo.builder} critic=${row.combo.critic}`);
    let end_status: string;
    try {
      const summary = await run_combo(row.config, row.combo, renderer, attempt, run_id ?? undefined);
      persist_attempt(out_dir, row, attempt, summary);
      const result = attempt_from_summary(attempt, summary, extras(false));
      attempts.push(result);
      end_status = result.status;
      renderer.info(`${label}: → ${result.status}${result.reason === null ? '' : ` (${result.reason})`}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      attempts.push(broke_attempt(attempt, message, extras(false)));
      ok = false;
      end_status = 'broke';
      renderer.warn(`${label}: produced no summary: ${message}`);
    }
    if (run_id !== null) log(`=== run ${run_id} end: ${end_status} ===`);
  }

  // A line this process made no run of (another shard's, or past a stop) is
  // left out rather than shown as a row of nothing.
  const table_rows = rows.flatMap((row) => {
    const attempts = attempts_by_row.get(row) ?? [];
    return attempts.length === 0 ? [] : [aggregate_row(row, attempts, shape)];
  });
  const document: MatrixDocument = {
    combos: table_rows,
    ...(task === null ? {} : { task }),
    ...(shard === null ? {} : { shard }),
    ...(stopped ? { stopped: true } : {}),
  };
  renderer.info(render_matrix_table(table_rows));
  const path = persist_matrix(out_dir, document, shard);
  renderer.info(`matrix: wrote ${path}`);
  return { rows: table_rows, ok, stopped, document, path };
}

const MATRIX_COLUMNS = [
  'builder',
  'critic',
  'pass',
  'iters',
  'wall',
  'cost',
  'salvage',
  'flags',
  'why',
] as const;

/** The holdout columns, which sit after `pass`: trusted passes, false passes,
 * and the holdout's mean score after build 1 and at the end. */
const HOLDOUT_COLUMNS = ['trusted', 'false', 'hold@1', 'hold@end'] as const;

function format_wall(ms: number | null): string {
  return ms === null ? '—' : `${(ms / 1000).toFixed(1)}s`;
}

function format_rate(rate: number | null): string {
  return rate === null ? '—' : `${String(Math.round(rate * 100))}%`;
}

function format_cost(usd: number | null): string {
  return usd === null ? '—' : `$${usd.toFixed(2)}`;
}

function format_iterations(iterations: number | null): string {
  return iterations === null ? '—' : iterations.toFixed(1);
}

/** How the degraded flag names a cause in its cell. */
const DEGRADE_CAUSE_LABELS: Readonly<Record<DegradeCause, string>> = {
  stream_error: 'stream',
  step_exhaustion: 'steps',
};

/** The degraded flag with what caused it, `deg:stream`, `deg:steps`, or
 * `deg:stream+steps`, since a bare `deg` can't say whether the critic kept
 * dying or kept reading. */
function degraded_flag(row: MatrixRow): string {
  const causes = row.critic_degrade_causes.map((cause) => DEGRADE_CAUSE_LABELS[cause]);
  return causes.length === 0 ? 'deg' : `deg:${causes.join('+')}`;
}

/** The two facts that qualify a pass rather than explain a failure, so they do
 * not have to compete with `why` for the same cell. */
function format_flags(row: MatrixRow): string {
  const flags = [
    row.critic_degraded ? degraded_flag(row) : null,
    row.gate_edits.length > 0 ? 'gate' : null,
  ].filter((flag): flag is string => flag !== null);
  return flags.length === 0 ? '—' : flags.join(',');
}

function cell_values(row: MatrixRow): string[] {
  return [
    row.builder,
    row.critic,
    `${String(row.converged)}/${String(row.runs)}`,
    format_iterations(row.mean_iterations),
    format_wall(row.mean_wall_clock_ms),
    format_cost(row.mean_cost_usd),
    format_rate(row.salvage_rate),
    format_flags(row),
    row.reason ?? '—',
  ];
}

function count_of_runs(count: number | undefined, row: MatrixRow): string {
  return count === undefined ? '—' : `${String(count)}/${String(row.runs)}`;
}

/** The holdout cells of a row, for the columns `HOLDOUT_COLUMNS` names. */
function holdout_cells(row: MatrixRow): string[] {
  return [
    count_of_runs(row.trusted_passes, row),
    count_of_runs(row.false_passes, row),
    format_rate(row.holdout_first_mean ?? null),
    format_rate(row.holdout_final_mean ?? null),
  ];
}

/** Render the aggregate table as a padded, self-aligning block (stderr).
 * Sourced entirely from the rows' `comparison`-derived fields. A sweep with
 * arms leads with an `arm` column, and one with a holdout carries the holdout
 * columns after `pass`; a plain sweep has neither. */
export function render_matrix_table(rows: MatrixRow[]): string {
  const with_arm = rows.some((row) => row.arm !== undefined);
  const with_holdout = rows.some((row) => row.trusted_passes !== undefined);
  const columns: string[] = [...MATRIX_COLUMNS];
  if (with_holdout) columns.splice(3, 0, ...HOLDOUT_COLUMNS);
  if (with_arm) columns.unshift('arm');
  const body = rows.map((row) => {
    const cells = cell_values(row);
    if (with_holdout) cells.splice(3, 0, ...holdout_cells(row));
    if (with_arm) cells.unshift(row.arm ?? '—');
    return cells;
  });
  const widths = columns.map((title, col) =>
    Math.max(title.length, ...body.map((cells) => (cells[col] ?? '').length)),
  );
  const render_line = (cells: string[]): string =>
    cells.map((cell, col) => cell.padEnd(widths[col] ?? 0)).join('  ').trimEnd();
  const separator = widths.map((w) => '─'.repeat(w)).join('  ');
  return [render_line(columns), separator, ...body.map(render_line)].join('\n');
}
