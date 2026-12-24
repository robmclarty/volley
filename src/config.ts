/**
 * Config resolution: merge CLI flags over an optional config file
 * over defaults, expand `@file` references, validate, and produce the
 * immutable `ResolvedConfig` that the run's `config.json` records.
 */
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { DEFAULT_GATE_PATTERNS } from './changes.js';
import { make_contract } from './contract/schema.js';
import { resolve_check_runner } from './check/detect.js';
import { detect_containment } from './containment.js';
import { probe_landlock, refuse_without_landlock } from './landlock.js';
import { hidden_host_role, refuse_missing_handoff } from './hidden_host.js';
import type { HiddenHostRole } from './hidden_host.js';
import type { LandlockProbe } from './landlock.js';
import { probe_seatbelt, refuse_unconfined_check, unconfined_check_reason } from './seatbelt.js';
import type { SeatbeltProbe } from './seatbelt.js';
import { allowlist_host, is_lan_host, openrouter_api_key, SEAT_URL_PROVIDERS, takes_seat_url } from './engine.js';
import { resolve_holdout } from './holdout.js';
import { writable_gate_patterns } from './tester/tools.js';
import { config_error } from './types.js';
import { default_state_root, path_inside, RUN_ID_PATTERN } from './workspace.js';
import type {
  CheckRunnerKind,
  ContractItem,
  RunMode,
  BuilderPermissionMode,
  BuilderProvider,
  CriticPreset,
  CriticProvider,
  EffortRung,
  LadderRung,
  ResolvedConfig,
  VolleyConfig,
} from './types.js';

export const DEFAULT_BUILDER_MODEL = 'opus';
const DEFAULT_CRITIC_MODEL = 'opus';
export const DEFAULT_MAX_ITERATIONS = 10;
/** `--max-iterations` under `--verify always`, where it caps the rounds from
 * the seed: the first ones, and the ones after the run's one restart
 * (`research/specs/volley-spec-v4.md`, part 6). */
export const DEFAULT_FULL_RUN_ROUNDS = 3;
export const DEFAULT_BUILDER_MAX_STEPS = 50;
export const DEFAULT_BUILDER_MAX_TOOL_CALLS = 1;
export const DEFAULT_BUILDER_MAX_OUTPUT_TOKENS = 16384;
export const DEFAULT_CHECK = 'auto';
const DEFAULT_CRITIC = 'reviewer';
const DEFAULT_BUILDER_PROVIDER: BuilderProvider = 'claude_cli';
const DEFAULT_CRITIC_PROVIDER: CriticProvider = 'claude_cli';
const DEFAULT_PERMISSION_MODE: BuilderPermissionMode = 'acceptEdits';
/** The image volley's own `Dockerfile` builds; the local-builder sandbox runs
 * it unless `--sandbox-image` / `VOLLEY_SANDBOX_IMAGE` overrides it. */
export const DEFAULT_SANDBOX_IMAGE = 'volley-sandbox:latest';

const BUILDER_PROVIDERS: ReadonlyArray<BuilderProvider> = [
  'claude_cli',
  'ollama',
  'lmstudio',
  'openrouter',
];

/** Builder providers that drive their model through volley's own tool loop —
 * a real `bash` (write + exec), wherever the model runs. Refused unless volley
 * is running inside a container (the correct blast-radius default) or the
 * operator explicitly opts out; `claude_cli` has its own permission model and
 * is exempt. */
const TOOL_LOOP_BUILDER_PROVIDERS: ReadonlyArray<BuilderProvider> = [
  'ollama',
  'lmstudio',
  'openrouter',
];

const CRITIC_PROVIDERS: ReadonlyArray<CriticProvider> = [
  'claude_cli',
  'ollama',
  'lmstudio',
  'openrouter',
];

const CRITIC_PRESETS: ReadonlyArray<CriticPreset> = [
  'reviewer',
  'optimizer',
  'researcher',
];

const PERMISSION_MODES: ReadonlyArray<BuilderPermissionMode> = [
  'acceptEdits',
  'bypassPermissions',
];

/** The efforts a rung or the critic may take, lowest first. */
export const EFFORT_RUNGS: ReadonlyArray<EffortRung> = ['low', 'medium', 'high', 'xhigh', 'max'];

/** The critic's effort when a ladder is set and nothing names one: reading a
 * diff costs far less than writing it, and the critic is what makes a cheap
 * build safe. */
const DEFAULT_LADDER_CRITIC_EFFORT: EffortRung = 'high';

/** Builder providers whose fascicle transport drops `effort` and records
 * `effort_ignored`, so every rung of a ladder runs the same there. */
const EFFORT_IGNORED_PROVIDERS: ReadonlyArray<BuilderProvider> = ['ollama', 'lmstudio'];

/** Whether a builder on `provider` ignores the effort a rung sets. */
export function ignores_effort(provider: BuilderProvider): boolean {
  return EFFORT_IGNORED_PROVIDERS.includes(provider);
}

/** `@path/to/file` reads the file; any other string passes through. */
export function expand_at_file(value: string, cwd: string): string {
  if (!value.startsWith('@')) return value;
  const path = resolve(cwd, value.slice(1));
  if (!existsSync(path)) {
    throw config_error(`file not found: ${path} (from ${value})`);
  }
  return readFileSync(path, 'utf8');
}

function is_critic_preset(value: string): value is CriticPreset {
  return (CRITIC_PRESETS as ReadonlyArray<string>).includes(value);
}

/** Load a `volley.config.ts` / `.js` file's default export. */
export async function load_config_file(path: string): Promise<VolleyConfig> {
  const abs = resolve(path);
  if (!existsSync(abs)) {
    throw config_error(`config file not found: ${abs}`);
  }
  let loaded: unknown;
  try {
    const mod = (await import(pathToFileURL(abs).href)) as {
      default?: unknown;
    };
    loaded = mod.default;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw config_error(`failed to load config file ${abs}: ${detail}`);
  }
  if (typeof loaded !== 'object' || loaded === null) {
    throw config_error(`config file ${abs} must default-export a VolleyConfig object`);
  }
  return loaded as VolleyConfig;
}

/** The workspace, absolute, held to exist as a directory and, unless the
 * run only reads it, to be writable: the host half's seat container reads
 * the build mounted read-only (D57 (fallback-on-a-mac)). */
function validate_workspace(workspace: string, writable = true): string {
  const abs = isAbsolute(workspace) ? workspace : resolve(workspace);
  if (!existsSync(abs)) {
    throw config_error(`workspace not found: ${abs}`);
  }
  if (!statSync(abs).isDirectory()) {
    throw config_error(`workspace is not a directory: ${abs}`);
  }
  if (!writable) return abs;
  try {
    accessSync(abs, constants.W_OK);
  } catch {
    throw config_error(`workspace not writable: ${abs}`);
  }
  return abs;
}

function resolve_critic(
  critic: string,
  cwd: string,
): { critic_preset: CriticPreset | 'custom' | 'none'; critic_prompt_path: string | null } {
  if (is_critic_preset(critic) || critic === 'none') {
    return { critic_preset: critic, critic_prompt_path: null };
  }
  const path = resolve(cwd, critic);
  if (!existsSync(path)) {
    throw config_error(
      `--critic must be one of ${CRITIC_PRESETS.join(', ')}, none, or a path to a prompt file; got: ${critic}`,
    );
  }
  return { critic_preset: 'custom', critic_prompt_path: path };
}

/** `--critic none` (D26 (critic-none-baseline)): the plain single-builder
 * run, gated by the check alone. Refused before any spend (P1) wherever it
 * can't mean that: a critique is nothing but its critic, and a check of
 * `none` would leave nothing to gate the run, so the first build would end
 * it. */
function refuse_misfit_critic_none(critique: boolean, check_resolved: CheckRunnerKind): void {
  if (critique) {
    throw config_error(
      'volley critique refuses --critic none: a critique is one critic call, so name a preset or a prompt file',
    );
  }
  if (check_resolved === 'none') {
    throw config_error(
      '--critic none needs a check to gate the run, and --check resolved to none: give --check a ' +
        'command, or keep a critic',
    );
  }
}

export type ResolveOptions = {
  cwd?: string;
  run_id?: string;
  started_at?: string;
  env?: Record<string, string | undefined>;
  /** What happens to a tool-loop builder with nothing between its commands
   * and the host (`unguarded_builder`): the CLI `refuse`s it, the default,
   * while under `volley acp` each of its commands `ask`s a person first, which
   * takes the container's place. */
  uncontained_builder?: 'refuse' | 'ask';
  /** Where the run's state goes, in place of what the config says: `volley
   * resume` passes the root it found the run under, or null for a run an older
   * volley kept in the workspace's `.volley/`, which resumes there. */
  state_dir?: string | null;
  /** Directories beside the state root to keep every seat and the check out
   * of (`ResolvedConfig.sealed_roots`). Protocol mode passes the run
   * directory's parent; no flag and no config key sets it. */
  sealed_roots?: readonly string[];
  /** Take the prompt and the criteria as words, never `@path` to a file.
   * Protocol mode sets it, since runciter always sends text and its prompt
   * opens with a person's `pre_prompt`. `volley resume` sets it too: the run's
   * config.json holds the text the first round read, any `@file` already
   * read. */
  literal_text?: boolean;
  /** A run (the default), or a critique or a verify, which have no builder
   * or loop. */
  mode?: RunMode;
  /** Read the kernel's Landlock, and the workspace from under it, which a
   * contained full run needs; the launcher's own probe unless a test says
   * otherwise. */
  landlock_probe?: (reach: { deny: readonly string[]; workspace: string }) => LandlockProbe;
  /** Read the macOS Seatbelt profile a full run's gate check runs under on
   * the host, and the workspace from under it; `sandbox-exec`'s own unless a
   * test says otherwise. */
  seatbelt_probe?: (reach: { deny: readonly string[]; workspace: string }) => SeatbeltProbe;
  /** The host's platform, which picks the check's confinement on the host;
   * volley's own unless a test says otherwise. */
  platform?: NodeJS.Platform;
};

/** What only a builder, or the loop around it, uses, with the flag that sets
 * each: a critique and a verify have no use for any of them, so naming one is
 * an error rather than something quietly ignored. A verify keeps
 * `--allow-unsandboxed-builder`, the opt-out its verifier's shell is held by
 * on any provider but `claude_cli` (keyframes C2 (contained-builder)). */
const CRITIQUE_REFUSED: ReadonlyArray<readonly [keyof VolleyConfig, string]> = [
  ['builder_model', '--builder-model'],
  ['builder_provider', '--builder-provider'],
  ['builder_url', '--builder-url'],
  ['builder_max_steps', '--builder-max-steps'],
  ['builder_max_tool_calls', '--builder-max-tool-calls'],
  ['builder_max_output_tokens', '--builder-max-output-tokens'],
  ['builder_trim_history', '--builder-trim-history'],
  ['effort_ladder', '--effort-ladder'],
  ['ladder', '--ladder'],
  ['tester_model', '--tester-model'],
  ['verify', '--verify'],
  ['hidden_share', '--hidden-share'],
  ['seed_gate', '--seed-gate'],
  ['verify_provider', '--verify-provider'],
  ['verify_url', '--verify-url'],
  ['verify_model', '--verify-model'],
  ['holdout', '--holdout'],
  ['builder_permission_mode', '--builder-permission-mode'],
  ['allow_unsandboxed_builder', '--allow-unsandboxed-builder'],
  ['sandbox_image', '--sandbox-image'],
  ['max_iterations', '--max-iterations'],
  ['max_cost_usd', '--max-cost-usd'],
  ['git_checkpoints', '--git'],
  ['worktree', '--worktree'],
  ['discard_worktree', '--discard-worktree'],
  ['fail_on_gate_edit', '--fail-on-gate-edit'],
];

/** What a verify refuses beyond a critique's list, with the reason: it
 * judges by its contract, so a critic's preset and criteria mean nothing to
 * it. */
const VERIFY_REFUSED: ReadonlyArray<readonly [keyof VolleyConfig, string]> = [
  ['critic', '--critic'],
  ['criteria', '--criteria'],
];

function refuse_builder_settings(raw: VolleyConfig, mode: 'critique' | 'verify'): void {
  for (const [field, flag] of CRITIQUE_REFUSED) {
    if (mode === 'verify' && field === 'allow_unsandboxed_builder') continue;
    if (raw[field] !== undefined && raw[field] !== false && raw[field] !== 'off') {
      throw config_error(
        `volley ${mode} refuses ${flag} (${field}): a ${mode} runs no builder and no loop`,
      );
    }
  }
  if (mode !== 'verify') return;
  for (const [field, flag] of VERIFY_REFUSED) {
    if (raw[field] !== undefined) {
      throw config_error(
        `volley verify refuses ${flag} (${field}): a verify judges by its contract, and runs no critic`,
      );
    }
  }
}

/** A tool-loop builder's count: its step cap, its tool calls per turn, or
 * its output tokens per turn, with the value it takes when nothing sets it. */
type BuilderCount<fallback extends number | null = number> = {
  flag: string;
  env_var: string;
  fallback: fallback;
};

const BUILDER_MAX_STEPS: BuilderCount = {
  flag: '--builder-max-steps',
  env_var: 'VOLLEY_BUILDER_MAX_STEPS',
  fallback: DEFAULT_BUILDER_MAX_STEPS,
};

const BUILDER_MAX_TOOL_CALLS: BuilderCount = {
  flag: '--builder-max-tool-calls',
  env_var: 'VOLLEY_BUILDER_MAX_TOOL_CALLS',
  fallback: DEFAULT_BUILDER_MAX_TOOL_CALLS,
};

/** The builders whose turns are capped when nothing sets a cap: the local
 * ones, where nothing else bounds a turn. Ollama's MLX runner lets an unset
 * `num_predict` run to the model's trained context less the prompt, which is
 * how one qwen3.8 turn spent 30,847 tokens thinking. A hosted model on
 * OpenRouter has its own output limit, and a request for more than it allows
 * can be refused, so it's capped only when asked. */
const CAPPED_BY_DEFAULT: ReadonlyArray<BuilderProvider> = ['ollama', 'lmstudio'];

/** The output cap's flag and env var, and its default for `provider`: 16k
 * tokens on a local builder, else the provider's own limit (null). */
function builder_max_output_tokens_count(provider: BuilderProvider): BuilderCount<number | null> {
  return {
    flag: '--builder-max-output-tokens',
    env_var: 'VOLLEY_BUILDER_MAX_OUTPUT_TOKENS',
    fallback: CAPPED_BY_DEFAULT.includes(provider) ? DEFAULT_BUILDER_MAX_OUTPUT_TOKENS : null,
  };
}

/** The history trim's size: off unless something sets it. */
const BUILDER_TRIM_HISTORY: BuilderCount<null> = {
  flag: '--builder-trim-history',
  env_var: 'VOLLEY_BUILDER_TRIM_HISTORY',
  fallback: null,
};

/** A builder count's flag or config value wins over its env var, which wins
 * over the default, and either must be a positive integer. Local builder
 * only; ignored by the `claude_cli` arm. */
function resolve_builder_count<fallback extends number | null>(
  value: number | undefined,
  env: Record<string, string | undefined>,
  count: BuilderCount<fallback>,
): number | fallback {
  if (value !== undefined) return positive_count(value, value, count);
  const env_value = env[count.env_var];
  if (env_value !== undefined && env_value !== '') {
    return positive_count(Number(env_value), env_value, count);
  }
  return count.fallback;
}

function positive_count(
  value: number,
  original: unknown,
  count: Pick<BuilderCount, 'flag' | 'env_var'>,
): number {
  if (!Number.isInteger(value) || value < 1) {
    throw config_error(
      `${count.flag} / ${count.env_var} must be a positive integer; got: ${String(original)}`,
    );
  }
  return value;
}

/** An effort setting's flag, config key and env var, for its errors. */
type EffortSetting = { flag: string; field: string; env_var: string };

const EFFORT_LADDER: EffortSetting = {
  flag: '--effort-ladder',
  field: 'effort_ladder',
  env_var: 'VOLLEY_EFFORT_LADDER',
};

const CRITIC_EFFORT: EffortSetting = {
  flag: '--critic-effort',
  field: 'critic_effort',
  env_var: 'VOLLEY_CRITIC_EFFORT',
};

/** One effort, held to the five from `low` to `max`. `none` gets its own
 * reason, since it's fascicle's level and the likeliest to be tried. */
function effort_rung(value: unknown, setting: EffortSetting): EffortRung {
  const rung = typeof value === 'string' ? value.trim() : value;
  if ((EFFORT_RUNGS as ReadonlyArray<unknown>).includes(rung)) return rung as EffortRung;
  const why =
    rung === 'none' ? " (none sets no effort, and on claude_cli leaves Claude Code at its own default)" : '';
  throw config_error(
    `${setting.flag} (${setting.field}) / ${setting.env_var} takes ${EFFORT_RUNGS.join(', ')}; ` +
      `got: ${String(value)}${why}`,
  );
}

/** `--effort-ladder` (`effort_ladder`), as a list or the flag's comma-separated
 * form, wins over `VOLLEY_EFFORT_LADDER`; an empty variable counts as unset.
 * Unset is null, which passes no effort. A value that names no rung is refused
 * rather than read as unset, since it was asked for. */
function resolve_effort_ladder(
  value: unknown,
  env: Record<string, string | undefined>,
): EffortRung[] | null {
  const named = ladder_items(value, env, EFFORT_LADDER, EFFORT_RUNGS.join(', '));
  return named === null ? null : named.map((item) => effort_rung(item, EFFORT_LADDER));
}

/** A ladder setting's rungs as given, before each is read: its value, as a
 * list or the flag's comma-separated form, else its env var, an empty one
 * counting as unset. Null when unset. Empty rungs in the comma-separated form
 * are skipped, and a ladder that names none is refused, naming `choices`. */
function ladder_items(
  value: unknown,
  env: Record<string, string | undefined>,
  setting: EffortSetting,
  choices: string,
): unknown[] | null {
  const env_value = env[setting.env_var];
  const given = value ?? (env_value === '' ? undefined : env_value);
  if (given === undefined || given === null) return null;
  const items: unknown = typeof given === 'string' ? given.split(',') : given;
  if (!Array.isArray(items)) {
    throw config_error(`${setting.flag} (${setting.field}) must be a list of rungs; got a ${typeof given}`);
  }
  const named = items.filter((item) => typeof item !== 'string' || item.trim() !== '');
  if (named.length === 0) {
    throw config_error(
      `${setting.flag} (${setting.field}) / ${setting.env_var} names no rung; ` +
        `give one or more of ${choices}, comma-separated`,
    );
  }
  return named;
}

const LADDER: EffortSetting = {
  flag: '--ladder',
  field: 'ladder',
  env_var: 'VOLLEY_LADDER',
};

/** One `--ladder` rung from its text: `model@effort`, or a bare token, which
 * is an effort when it names one of the five and a model otherwise. A bare
 * `none` is refused rather than read as a model of that name, since it's
 * fascicle's effort level and the likeliest to be meant as one, and so is an
 * effort in another case. */
function ladder_rung(value: unknown): LadderRung {
  if (typeof value !== 'string') {
    throw config_error(
      `${LADDER.flag} (${LADDER.field}) rungs are strings (model, effort, or model@effort); got a ${typeof value}`,
    );
  }
  const text = value.trim();
  const at = text.lastIndexOf('@');
  if (at === -1) {
    if (text === 'none') return { model: null, effort: effort_rung(text, LADDER) };
    if ((EFFORT_RUNGS as ReadonlyArray<string>).includes(text)) return { model: null, effort: text as EffortRung };
    refuse_effort_lookalike(text);
    return { model: text, effort: null };
  }
  const model = text.slice(0, at).trim();
  if (model.length === 0) {
    throw config_error(
      `${LADDER.flag} (${LADDER.field}) / ${LADDER.env_var} rung ${text} names no model before the @; ` +
        'write model@effort, or the effort alone',
    );
  }
  return { model, effort: effort_rung(text.slice(at + 1), LADDER) };
}

/** A bare rung that is an effort but for its case (`High`, `MAX`, `None`) is
 * refused rather than read as a model of that name, which would fail only at
 * its build, after the rungs below it had spent (P1). A model named so is
 * still given as `model@effort`. */
function refuse_effort_lookalike(text: string): void {
  const folded = text.toLowerCase();
  if (folded !== 'none' && !(EFFORT_RUNGS as ReadonlyArray<string>).includes(folded)) return;
  throw config_error(
    `${LADDER.flag} (${LADDER.field}) / ${LADDER.env_var} rung ${text} reads as a model, but it's the ` +
      `effort ${folded} in another case: efforts are lowercase (${EFFORT_RUNGS.join(', ')}), so write ` +
      `${folded}, or ${text}@<effort> for a model of that name`,
  );
}

/** A rung as `--ladder` takes it: `model@effort`, the model alone, or the
 * effort alone. The inverse of `ladder_rung`, so a recorded ladder reads back
 * as the one the run was given. */
export function ladder_rung_text(rung: LadderRung): string {
  if (rung.model !== null && rung.effort !== null) return `${rung.model}@${rung.effort}`;
  return rung.model ?? rung.effort ?? '';
}

/** `--ladder` (`ladder`), as a list or the flag's comma-separated form, wins
 * over `VOLLEY_LADDER`; an empty variable counts as unset. Unset is null. A
 * value that names no rung is refused rather than read as unset, since it was
 * asked for. */
function resolve_ladder(value: unknown, env: Record<string, string | undefined>): LadderRung[] | null {
  const choices = `a model, an effort (${EFFORT_RUNGS.join(', ')}), or model@effort`;
  return ladder_items(value, env, LADDER, choices)?.map(ladder_rung) ?? null;
}

/** The builder's rungs, from whichever ladder the run set: `--ladder`'s as
 * given, or `--effort-ladder`'s as effort-only rungs, which run every build
 * on `builder_model`. Null with neither, which passes no effort and keeps the
 * builder's model. Config refuses both at once. */
export function builder_rungs(
  config: Pick<ResolvedConfig, 'ladder' | 'effort_ladder'>,
): LadderRung[] | null {
  if (config.ladder !== null) return config.ladder;
  return config.effort_ladder?.map((effort) => ({ model: null, effort })) ?? null;
}

/** `--critic-effort` (`critic_effort`) wins over `VOLLEY_CRITIC_EFFORT`; an
 * empty variable counts as unset. Unset is `high` when a ladder is set, else
 * null, so a run without a ladder sends the critic what it always has. */
function resolve_critic_effort(
  value: unknown,
  env: Record<string, string | undefined>,
  ladder: unknown[] | null,
): EffortRung | null {
  const env_value = env[CRITIC_EFFORT.env_var];
  const given = value ?? (env_value === '' ? undefined : env_value);
  if (given !== undefined && given !== null) return effort_rung(given, CRITIC_EFFORT);
  return ladder === null ? null : DEFAULT_LADDER_CRITIC_EFFORT;
}

/** What replaced the retired `--tester`, as its refusal names it (D22
 * (retire-tester-prefilter)). */
export const TESTER_RETIRED =
  '--tester (tester) is retired: the full run, --verify always, writes a failing test for each ' +
  'contract item before the first build, checks each on the seed, and locks the ones it keeps. ' +
  'Drop --tester, or pass --verify always';

/** What replaced the retired `--critic-prefilter`, as its refusal names it
 * (D22 (retire-tester-prefilter)). */
export const PREFILTER_RETIRED =
  '--critic-prefilter (critic_prefilter) is retired: the full run, --verify always, has a verifier ' +
  'run the build in a throwaway copy and the harness re-run what it claims, in place of a cheap judge ' +
  'before the critic. Drop --critic-prefilter, or pass --verify always';

/** Refuse the retired `--tester` and `--critic-prefilter`, naming what
 * replaced each, before anything else is read. What they recorded when off
 * stays readable, so an older run's `config.json` resumes: `tester: false`
 * or `off` (and `VOLLEY_TESTER=off`), and a prefilter of `off`. */
function refuse_retired_seats(raw: VolleyConfig, env: Record<string, string | undefined>): void {
  const tester: unknown = raw.tester ?? env['VOLLEY_TESTER'];
  const tester_off =
    tester === undefined ||
    tester === null ||
    tester === false ||
    (typeof tester === 'string' && ['', 'off'].includes(tester.trim()));
  if (!tester_off) throw config_error(TESTER_RETIRED);
  const prefilter: unknown = raw.critic_prefilter;
  const prefilter_off =
    prefilter === undefined ||
    prefilter === null ||
    (typeof prefilter === 'string' && prefilter.trim().toLowerCase() === 'off');
  if (!prefilter_off) throw config_error(PREFILTER_RETIRED);
}

/** `--verify` (`verify`): `always` is the full run, and `never` or unset is
 * today's (D29 (verify-opt-in)). `auto` is refused until something says what
 * it should key on (D23 (auto-unset)). */
function resolve_verify(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  const setting = typeof value === 'string' ? value.trim() : value;
  if (setting === 'always' || setting === 'never') return setting === 'always';
  if (setting === 'auto') {
    throw config_error(
      '--verify auto (verify) is not available yet: nothing says which runs it should verify. ' +
        'Pass always for the full run, or never for the run without it',
    );
  }
  throw config_error(`--verify (verify) takes always or never; got: ${JSON.stringify(value)}`);
}

/** `--verify-provider`, `--verify-url` and `--verify-model` set the full
 * run's seats, so on any other run each is refused by name rather than
 * ignored. */
function refuse_stray_verify_seat_flags(raw: VolleyConfig, full_run: boolean): void {
  if (full_run) return;
  const flags: ReadonlyArray<readonly [keyof VolleyConfig, string]> = [
    ['verify_provider', '--verify-provider'],
    ['verify_url', '--verify-url'],
    ['verify_model', '--verify-model'],
  ];
  for (const [field, flag] of flags) {
    if (raw[field] !== undefined) {
      throw config_error(
        `${flag} (${field}) applies only with --verify always, which seats a contract writer, a tester and a verifier`,
      );
    }
  }
}

/** `--hidden-share` (`hidden_share`): the share of the accepted red-first
 * tests kept hidden, a number from 0 to 1, on the full run alone. Unset, it
 * is left absent, and the run hides a third (D19 (hidden-third)). */
/** The caller's items (`--items`, or runciter's criteria, under `--verify always`), held
 * to what a contract takes before any spend: refused off the full run, which
 * alone has a contract seat to hand them to, and refused by name when they
 * can't make a contract (more than the cap, or two with one id or slug). */
function resolve_caller_items(value: ContractItem[] | undefined, full_run: boolean): ContractItem[] | undefined {
  if (value === undefined || value.length === 0) return undefined;
  if (!full_run) {
    throw config_error('--items (caller_items) applies only with --verify always, whose contract seat keeps them');
  }
  const made = make_contract(value.map((item) => ({ ...item, source: 'caller' as const })));
  if (!made.ok) throw config_error(`the caller's items can't make a contract: ${made.reason}`);
  return made.value.items;
}

function resolve_hidden_share(value: unknown, full_run: boolean): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (!full_run) {
    throw config_error('--hidden-share (hidden_share) applies only with --verify always, which keeps tests hidden');
  }
  const share = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof share !== 'number' || !Number.isFinite(share) || share < 0 || share > 1) {
    throw config_error(
      `--hidden-share (hidden_share) takes a number from 0 to 1, such as 0.33 for a third; got: ${typeof value === 'number' ? String(value) : JSON.stringify(value)}`,
    );
  }
  return share;
}

/** `--seed-gate` (`seed_gate`): what a full run does when its gate is red on
 * the seed. `stop`, the default, is left absent, so a full run that doesn't
 * name it resolves to the config it always did. */
function resolve_seed_gate(value: unknown, full_run: boolean): 'red-ok' | undefined {
  if (value === undefined || value === null) return undefined;
  if (!full_run) {
    throw config_error('--seed-gate (seed_gate) applies only with --verify always, which checks the gate on the seed');
  }
  if (value === 'stop') return undefined;
  if (value === 'red-ok') return 'red-ok';
  throw config_error(
    `--seed-gate (seed_gate) takes stop or red-ok: stop ends a run whose gate is red before any build, red-ok goes on; got: ${JSON.stringify(value)}`,
  );
}

/**
 * Refuse a full run whose hidden tests would have no place its builder can't
 * read, before any spend. On the host only a `claude_cli` builder is held away
 * from them, by Claude Code's own sandbox with the state root denied (D42
 * (host-builder-sandboxed)). Inside the container the builder's shell starts
 * under Landlock with the state root out of reach (D55
 * (landlock-in-container)), so the kernel must have Landlock, and the builder
 * must be one whose shell volley starts: a `claude_cli` builder's Bash is
 * Claude Code's own. And the state root must be its own place, outside the
 * workspace, where the builder works. The gate check runs the builder's code
 * too, so it starts held out of the state root as well (D56
 * (check-holds-no-hidden)), and a host where that can't hold is refused.
 * Under `volley contain` the host half keeps the hidden tests out of the
 * container altogether (D57 (fallback-on-a-mac)), so its builder's and seat's
 * containers need no Landlock.
 */
function refuse_unheld_hidden_tests(
  builder_provider: BuilderProvider,
  contained: boolean,
  state_dir: string | null,
  workspace: string,
  landlock: (reach: { deny: readonly string[]; workspace: string }) => LandlockProbe,
  host: HostConfinement,
  role: HiddenHostRole | null = null,
  asks = false,
  sealed_roots: readonly string[] = [],
  on_trust = false,
): void {
  if (role === 'test') {
    throw config_error('a hidden test\'s container runs volley hidden-test alone, never a run');
  }
  if (contained && builder_provider === 'claude_cli') {
    throw config_error(
      "--verify always inside the container needs a builder whose shell volley starts under Landlock, and " +
        "a claude_cli builder's shell is Claude Code's own. Use a local or openrouter builder in the " +
        'container, or run the claude_cli builder on the host',
    );
  }
  // Under `volley acp` a person asks before each of the builder's commands,
  // and each approved one starts confined as the gate check does, so the
  // person and the sandbox take the container's place (D59
  // (acp-full-run-held)).
  // `--allow-unsandboxed-builder` is the operator's word that this builder
  // may run on the host, outside the container. On macOS its shell is then
  // held by Seatbelt with the state root out of reach (D17
  // (host-builder-held)), which the probe below checks. On any other host
  // nothing holds it and the hidden tests are on trust, which the preflight
  // says on every such run.
  if (!contained && builder_provider !== 'claude_cli' && !asks && !on_trust) {
    throw config_error(
      `--verify always with a ${builder_provider} builder runs inside volley's container, where its shell ` +
        "is held away from the hidden tests by Landlock; on the host only a claude_cli builder's shell is " +
        "(in Claude Code's sandbox). Launch volley in its container, pass --builder-provider claude_cli, or " +
        'pass --allow-unsandboxed-builder to run it on the host: held by Seatbelt on macOS, with the hidden tests on trust elsewhere',
    );
  }
  if (state_dir === null || path_inside(workspace, state_dir)) {
    throw config_error(
      '--verify always keeps its hidden tests in the state root, so it needs one outside the workspace: ' +
        'pass --state-dir a directory elsewhere, or leave it unset for the XDG state root',
    );
  }
  const reach = { deny: [state_dir, ...sealed_roots], workspace };
  // Under the host half no hidden test enters the builder's container, nor
  // the seat's, which runs no builder (D57 (fallback-on-a-mac)): neither
  // needs Landlock, and Docker Desktop's share refuses it.
  if (contained && role !== null) return;
  // In the container the one probe covers the builder's shell and the check,
  // which start through the same launcher (D55 (landlock-in-container)).
  if (contained) {
    refuse_without_landlock(landlock(reach));
    return;
  }
  refuse_unconfined_host_check(reach, landlock, host);
}

/** What holds a full run's gate check on the host: the platform and its
 * Seatbelt probe. */
type HostConfinement = {
  platform: NodeJS.Platform;
  seatbelt: (reach: { deny: readonly string[]; workspace: string }) => SeatbeltProbe;
};

/**
 * Refuse a full run on a host where its gate check can't be held out of the
 * state root, by name, with exit 5 (D56 (check-holds-no-hidden)): the check
 * runs the builder's code, and its output reaches the next builder. macOS
 * holds it with a Seatbelt profile, Linux with step 48's Landlock launcher,
 * and each is probed here with the workspace in reach; any other platform
 * has neither.
 */
function refuse_unconfined_host_check(
  reach: { deny: readonly string[]; workspace: string },
  landlock: (reach: { deny: readonly string[]; workspace: string }) => LandlockProbe,
  host: HostConfinement,
): void {
  if (host.platform === 'darwin') {
    const probe = host.seatbelt(reach);
    if (!probe.ok) refuse_unconfined_check('a Seatbelt profile (sandbox-exec)', probe.reason);
    return;
  }
  if (host.platform === 'linux') {
    const probe = landlock(reach);
    if (!probe.ok) refuse_unconfined_check('Landlock (Linux 5.13 or later, enabled in the LSM list)', probe.reason);
    return;
  }
  throw config_error(unconfined_check_reason(host.platform));
}

/** The full run's red-first tester's model: `--tester-model` (`tester_model`), else
 * `VOLLEY_TESTER_MODEL`, else the critic's. With neither, null, and a model
 * named by flag or config is refused rather than ignored; the variable,
 * which may be set for every run, is left unread. */
function resolve_tester_model(
  tester: boolean,
  value: unknown,
  env: Record<string, string | undefined>,
  critic_model: string,
): string | null {
  const named = typeof value === 'string' ? value.trim() : value;
  if (!tester) {
    if (named === undefined || named === null || named === '') return null;
    throw config_error('--tester-model (tester_model) applies only with --verify always');
  }
  if (named !== undefined && named !== null && named !== '') {
    if (typeof named !== 'string') {
      throw config_error(`--tester-model (tester_model) must be a model name; got a ${typeof named}`);
    }
    return named;
  }
  const env_value = env['VOLLEY_TESTER_MODEL']?.trim();
  return env_value === undefined || env_value === '' ? critic_model : env_value;
}

/** A v4 seat's model flag: its name, its config field, and the seat as an
 * error names it. */
type SeatModelFlag = { flag: string; field: string; seat: string };

/** A v4 seat's model where the seat runs (`seated`): the flag's value, else
 * none, and the seat takes the critic's (D7 (seats-ride-critic)). Where the
 * seat doesn't run, a model named for it is refused rather than ignored. */
function resolve_seat_model(value: unknown, seated: boolean, named_by: SeatModelFlag): string | undefined {
  const named = typeof value === 'string' ? value.trim() : value;
  if (named === undefined || named === null || named === '') return undefined;
  const flag = `${named_by.flag} (${named_by.field})`;
  if (typeof named !== 'string') {
    throw config_error(`${flag} must be a model name; got a ${typeof named}`);
  }
  if (!seated) {
    throw config_error(`${flag} applies only where ${named_by.seat} runs, and this command runs none`);
  }
  return named;
}

/** The contract seat's model where one runs: `--contract-model`
 * (`contract_model`), else none, and the seat takes the critic's. */
export function resolve_contract_model(value: unknown, seated: boolean): string | undefined {
  return resolve_seat_model(value, seated, {
    flag: '--contract-model',
    field: 'contract_model',
    seat: 'a contract seat',
  });
}

/** The verifier's model where one runs: `--verifier-model` (`verifier_model`),
 * else none, and the seat takes the critic's. */
export function resolve_verifier_model(value: unknown, seated: boolean): string | undefined {
  return resolve_seat_model(value, seated, {
    flag: '--verifier-model',
    field: 'verifier_model',
    seat: 'a verifier',
  });
}

/** The review seat's model where one runs, on the full run alone:
 * `--review-model` (`review_model`), else none, and the seat takes the
 * seats'. */
function resolve_review_model(value: unknown, seated: boolean): string | undefined {
  return resolve_seat_model(value, seated, {
    flag: '--review-model',
    field: 'review_model',
    seat: 'a review seat',
  });
}

/** The hosts `--verifier-allow-host` (`verifier_allow_hosts`) names, each
 * held to the LAN: a private or link-local IP, or a `.local` name, and
 * refused by name otherwise (D53 (verifier-lan-only)). It applies only where
 * a `claude_cli` verifier runs, the one seat whose shell Claude Code's
 * sandbox holds to an allowlist; elsewhere naming one is an error rather than
 * something quietly ignored. Absent when none is named. */
export function resolve_verifier_allow_hosts(
  value: unknown,
  seated: boolean,
  critic_provider: CriticProvider,
): string[] | undefined {
  const flag = '--verifier-allow-host (verifier_allow_hosts)';
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((host) => typeof host !== 'string')) {
    throw config_error(`${flag} must be a list of host names; got: ${JSON.stringify(value)}`);
  }
  const hosts = (value as string[]).map(allowlist_host).filter((host) => host !== '');
  if (hosts.length === 0) return undefined;
  if (!seated) throw config_error(`${flag} applies only where a verifier runs, and this command runs none`);
  if (critic_provider !== 'claude_cli') {
    throw config_error(
      `${flag} applies only to a claude_cli verifier, whose shell Claude Code's sandbox holds to a ` +
        `list of hosts; a verifier on '${critic_provider}' is held by volley's sandbox container`,
    );
  }
  for (const host of hosts) {
    if (!is_lan_host(host)) {
      throw config_error(
        `${flag} refuses '${host}': it is not a LAN address (a private or link-local IP, or a ` +
          `.local name), and a verifier's shell reaches no host beyond the local network`,
      );
    }
  }
  return [...new Set(hosts)];
}

/** Refuse a verifier whose shell nothing holds, before any spend (P1). A
 * verifier runs the builder's code, so on any provider but `claude_cli` it
 * needs the containment a builder needs (keyframes C2 (contained-builder)):
 * `guarded` says volley is inside its sandbox container, or the operator
 * opted out. A `claude_cli` verifier is never refused here: it stays on the
 * host under Claude Code's own sandbox (D28 (verifier-claude-sandbox)). */
export function refuse_uncontained_verifier(critic_provider: CriticProvider, guarded: boolean): void {
  if (critic_provider === 'claude_cli' || guarded) return;
  throw config_error(
    `a verifier on '${critic_provider}' runs the builder's code with a shell of its own, so it is ` +
      `contained as a builder is: launch volley inside its sandbox container (VOLLEY_CONTAINED=1), or ` +
      `pass --allow-unsandboxed-builder (VOLLEY_ALLOW_UNSANDBOXED_BUILDER=1). A claude_cli verifier ` +
      `stays on the host, held by Claude Code's own sandbox.`,
  );
}

/** Refuse a red-first tester that can't do its job, or can't be contained,
 * before any spend (P1). It needs a test or fixture gate pattern to write
 * under, and, on any provider but `claude_cli`, the containment a builder
 * needs, since the harness runs what it writes (D14). A red-first test
 * carries its own command, which the harness runs (D12
 * (tests-carry-commands)), so it needs no check to go red. */
function refuse_unready_tester(
  gate_paths: ReadonlyArray<string>,
  critic_provider: CriticProvider,
  guarded: boolean,
): void {
  if (writable_gate_patterns(gate_paths).length === 0) {
    throw config_error('--verify always needs a test or fixture gate pattern to write under; gate_paths names none');
  }
  if (critic_provider !== 'claude_cli' && !guarded) {
    throw config_error(
      `a tester on '${critic_provider}' writes tests the harness then runs, so it is contained as a ` +
        `builder is: launch volley inside its sandbox container (VOLLEY_CONTAINED=1), or pass ` +
        `--allow-unsandboxed-builder (VOLLEY_ALLOW_UNSANDBOXED_BUILDER=1). A claude_cli builder ` +
        `stays on the host, so with one, the opt-out is the only way.`,
    );
  }
}

/** `--lean`: the lean run, on only under the full run, whose rounds it
 * thins: refused anywhere else, before any spend (P1 (fail-before-spend)).
 * Beside `--items` it drafts no contract, and the caller's constraints go to
 * the pinner, which writes a check for each. */
function resolve_lean(value: unknown, full_run: boolean): boolean {
  if (value === undefined || value === false) return false;
  if (value !== true) {
    throw config_error(`--lean (lean) must be true or false; got: ${JSON.stringify(value)}`);
  }
  if (!full_run) {
    throw config_error('--lean (lean) thins the full run, and this is not one: add --verify always, or drop --lean');
  }
  return true;
}

/** `--pin`: a lean run's pinner, on only there, since the full run's
 * contract and tests take its place: refused anywhere else, before any
 * spend (P1 (fail-before-spend)). */
function resolve_pin(value: unknown, lean: boolean): boolean {
  if (value === undefined || value === false) return false;
  if (value !== true) {
    throw config_error(`--pin (pin) must be true or false; got: ${JSON.stringify(value)}`);
  }
  if (!lean) {
    throw config_error('--pin (pin) pins what a lean run must not change, and this is not one: add --lean, or drop --pin');
  }
  return true;
}

/** `--steps`: the build as steps the spec seat writes, a fresh builder
 * session each. There are no steps without the seat that writes them:
 * refused before any spend (P1 (fail-before-spend)). */
function resolve_steps(value: unknown, spec: boolean): boolean {
  if (value === undefined || value === false) return false;
  if (value !== true) {
    throw config_error(`--steps (steps) must be true or false; got: ${JSON.stringify(value)}`);
  }
  if (!spec) {
    throw config_error('--steps (steps) has the spec seat write the build as steps, and this run has no spec seat: add --lean --spec, or drop --steps');
  }
  return true;
}

/** `--spec`: a lean run's spec seat and red tests, on only there: the full
 * run seats both already. Refused beside `--pin`, whose guards would take
 * the contract the spec's items need: refused before any spend (P1
 * (fail-before-spend)). */
function resolve_spec(value: unknown, lean: boolean, pin: boolean): boolean {
  if (value === undefined || value === false) return false;
  if (value !== true) {
    throw config_error(`--spec (spec) must be true or false; got: ${JSON.stringify(value)}`);
  }
  if (!lean) {
    throw config_error('--spec (spec) adds a spec seat to a lean run, and this is not one: add --lean, or drop --spec');
  }
  if (pin) {
    throw config_error('--spec (spec) and --pin (pin) each write the run\'s contract: use one, and give constraints with --items');
  }
  return true;
}

/** `--probe`: on only where a verifier is seated, since the prober is the
 * verifier's seat with another job. Anywhere else the flag would change
 * nothing, and a run recorded as probed would be one that wasn't: refused
 * before any spend (P1 (fail-before-spend)). */
function resolve_probe(value: unknown, verifies: boolean): boolean {
  if (value === undefined || value === false) return false;
  if (value !== true) {
    throw config_error(`--probe (probe) must be true or false; got: ${JSON.stringify(value)}`);
  }
  if (!verifies) {
    throw config_error(
      '--probe (probe) adds a pass to the verifier, and this run seats none: ' +
        'add --verify always, or drop --probe',
    );
  }
  return true;
}

/** `--lean-seats`: on only where it changes a call. The read-mostly seat,
 * the critic, runs on the critic's provider, and only a
 * `claude_cli` seat has the smaller session, so on any other provider the flag
 * would change nothing, and a run recorded as lean would be one that wasn't:
 * refused before any spend (P1). */
function resolve_lean_seats(value: unknown, critic_provider: CriticProvider): boolean {
  if (value === undefined || value === false) return false;
  if (value !== true) {
    throw config_error(`--lean-seats (lean_seats) must be true or false; got: ${JSON.stringify(value)}`);
  }
  if (critic_provider !== 'claude_cli') {
    throw config_error(
      `--lean-seats (lean_seats) changes only claude_cli seats, and the critic is on ` +
        `'${critic_provider}': drop --lean-seats, or ` +
        `run the critic on claude_cli (--critic-provider claude_cli)`,
    );
  }
  return true;
}

/** `--sandbox-image` (a merged flag/config value) wins over the
 * `VOLLEY_SANDBOX_IMAGE` env var, which wins over the default image. Used only
 * on the local-builder Docker sandbox path; the `claude_cli` path never
 * runs Docker. */
function resolve_sandbox_image(
  raw: VolleyConfig,
  env: Record<string, string | undefined>,
): string {
  if (raw.sandbox_image !== undefined && raw.sandbox_image !== '') {
    return raw.sandbox_image;
  }
  const env_value = env['VOLLEY_SANDBOX_IMAGE'];
  if (env_value !== undefined && env_value !== '') {
    return env_value;
  }
  return DEFAULT_SANDBOX_IMAGE;
}

/** The `--allow-unsandboxed-builder` flag/config value wins; otherwise
 * `VOLLEY_ALLOW_UNSANDBOXED_BUILDER=1` (or `=true`) opts out. Any other value
 * (incl. `0`/`false`/unset) leaves a tool-loop builder refused unless
 * contained. */
function resolve_allow_unsandboxed_builder(
  raw: Pick<VolleyConfig, 'allow_unsandboxed_builder'>,
  env: Record<string, string | undefined>,
): boolean {
  if (raw.allow_unsandboxed_builder === true) return true;
  const env_value = env['VOLLEY_ALLOW_UNSANDBOXED_BUILDER'];
  return env_value === '1' || env_value === 'true';
}

/** A seat's own model server URL (`--builder-url` / `--critic-url`), trimmed,
 * or null when unset; an empty value counts as unset, as it does for the env
 * vars it overrides. Only a provider volley reaches at a base URL takes one: on
 * a `claude_cli` seat the setting would silently do nothing, so it is refused.
 * The URL must be plain http(s), with no credentials, query, or fragment:
 * volley appends API paths to it for prewarm and the context probe, which a
 * query or fragment would break, and it is persisted and printed, which
 * credentials must never be. */
function resolve_seat_url(
  seat: 'builder' | 'critic',
  value: unknown,
  provider: BuilderProvider | CriticProvider,
): string | null {
  const setting = `--${seat}-url (${seat}_url)`;
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw config_error(`${setting} must be a URL string; got a ${typeof value}`);
  }
  const url = value.trim();
  if (url === '') return null;
  if (!takes_seat_url(provider)) {
    const url_providers = new Intl.ListFormat('en', { type: 'disjunction' }).format(
      SEAT_URL_PROVIDERS,
    );
    throw config_error(
      `${setting} applies only to a ${seat} on ${url_providers}; ` +
        `${seat}-provider is ${provider}`,
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw config_error(`${setting} must be an http(s) URL; got: ${url}`);
  }
  // Checked first, so no later message echoes the credentials back.
  if (parsed.username !== '' || parsed.password !== '') {
    throw config_error(`${setting} must not carry credentials`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw config_error(`${setting} must be an http(s) URL; got: ${url}`);
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw config_error(`${setting} must not carry a query or fragment; got: ${url}`);
  }
  return url;
}

/**
 * `sealed_roots` (an option of `resolve_config`, never a flag or a config
 * key): the directories beside the state root that no seat's shell
 * and no check may reach, each made absolute (D18 (all-runs-out-of-reach) in
 * `.plumbbob/builds/2026-11-28-runciter-0-5-1-say-what-volley-knows-on-the-wire/`).
 * Protocol mode names one, the run directory's parent, where every run's
 * hidden tests and ledger sit. Absent or empty, the config carries none and
 * every deny list is what it was. Two places can't be inside one, and each
 * is refused by name before any spend: the workspace, which every seat and
 * the check must read, and the temporary directory, where volley makes each
 * seat's throwaway copy.
 */
function resolve_sealed_roots(value: readonly string[] | undefined, workspace: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (value.some((root) => root.trim() === '')) throw config_error('sealed_roots must be a list of directory paths');
  const roots = [...new Set(value.map((root) => resolve(root)))];
  if (roots.length === 0) return undefined;
  for (const root of roots) {
    if (path_inside(root, workspace)) {
      throw config_error(
        `the workspace ${workspace} is inside ${root}, which holds every run's state and is kept out of reach ` +
          'of the seats and the check: give the run a workspace outside it, or keep run directories elsewhere',
      );
    }
    if (path_inside(root, tmpdir())) {
      throw config_error(
        `the temporary directory ${tmpdir()} is inside ${root}, which is kept out of reach of the seats and the ` +
          'check, and volley makes their throwaway copies there: keep run directories in a directory of their own',
      );
    }
  }
  return roots;
}

/** `--state-dir` (`state_dir`): the root each run's state sits under at
 * `<root>/<run_id>/`, resolved against `cwd` so a resumed run finds the same
 * place. Unset, or empty as a seat URL may be, it's the default root,
 * `$XDG_STATE_HOME/volley`, else `~/.local/state/volley`: outside the
 * workspace, where no check that reads every file can trip over the run's own
 * feedback. */
function resolve_state_dir(
  value: unknown,
  cwd: string,
  env: Record<string, string | undefined>,
): string {
  if (value === undefined || value === null) return default_state_root(env);
  if (typeof value !== 'string') {
    throw config_error(`--state-dir (state_dir) must be a path string; got a ${typeof value}`);
  }
  const path = value.trim();
  return path === '' ? default_state_root(env) : resolve(cwd, path);
}

function is_writable_dir(path: string): boolean {
  try {
    if (!statSync(path).isDirectory()) return false;
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** The run's state directory must be one volley can write: the directory
 * itself when it's there, as a contained run's mount is, else the nearest
 * directory above it, where volley creates it. Checked before any spend,
 * because otherwise the run dies as it starts on a raw EROFS or EACCES. Inside
 * the sandbox the root filesystem is read-only, so that is what an unmounted
 * run directory looks like, and the message says what to mount. */
function validate_run_state_dir(dir: string, contained: boolean): void {
  let existing = dir;
  while (!existsSync(existing) && dirname(existing) !== existing) existing = dirname(existing);
  if (is_writable_dir(existing)) return;
  throw config_error(
    contained
      ? `run state directory not writable: ${dir}. Inside the sandbox, mount the run's own host ` +
          `directory there (sandbox_run_args run_state, or -v <root>/<run id>:${dir}), created on the ` +
          'host first, and pass volley the same --run-id; or point --state-dir at a writable mount'
      : `run state directory not writable: ${dir}. Point --state-dir at a directory volley can write`,
  );
}

/** Whether a tool-loop builder's commands would reach the host with nothing in
 * between: volley isn't contained, and the operator hasn't opted out with
 * `--allow-unsandboxed-builder` or `VOLLEY_ALLOW_UNSANDBOXED_BUILDER`. */
export function unguarded_builder(
  raw: Pick<VolleyConfig, 'allow_unsandboxed_builder'>,
  env: Record<string, string | undefined>,
): boolean {
  return !detect_containment(env) && !resolve_allow_unsandboxed_builder(raw, env);
}

/** A caller's run id, held to `RUN_ID_PATTERN`; none gets a fresh UUID. */
function resolve_run_id(run_id: string | undefined): string {
  if (run_id === undefined) return randomUUID();
  if (!RUN_ID_PATTERN.test(run_id)) {
    throw config_error(
      `--run-id must be letters, digits, '-', and '_', starting with a letter or digit; got: ${run_id}`,
    );
  }
  return run_id;
}

/** Merge, expand, and validate a raw `VolleyConfig` into a `ResolvedConfig`.
 * `check_resolved` comes from check detection against the workspace, so the
 * SDK and the CLI resolve `auto` and a command check the same way. */
export function resolve_config(
  raw: VolleyConfig,
  options: ResolveOptions = {},
): ResolvedConfig {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  // A critique or a verify runs no builder, so it reads nothing a run reads
  // for one: the builder's settings are refused, its env vars go unread, and
  // its seat keeps the defaults. `critique` below means "no builder" for both.
  const verify = options.mode === 'verify';
  const critique = options.mode === 'critique' || verify;
  refuse_retired_seats(raw, critique ? {} : env);
  if (critique) refuse_builder_settings(raw, verify ? 'verify' : 'critique');
  const builder_env = critique ? {} : env;

  // A verify's goal is its prompt, which the contract seat and the verifier
  // read; it has no criteria, since the contract takes their place.
  const has_prompt = typeof raw.prompt === 'string' && raw.prompt.length > 0;
  if (!has_prompt && (!critique || verify)) {
    throw config_error('missing required option: --prompt');
  }
  if (typeof raw.workspace !== 'string' || raw.workspace.length === 0) {
    throw config_error('missing required option: --workspace');
  }
  // The full run's contract takes the criteria's place, so it may go
  // without them; given, the contract seat reads them with the goal.
  const full_run = !critique && resolve_verify(raw.verify);
  // Items given off the full run are refused as such before the criteria
  // they would stand in for are asked for.
  const caller_items = resolve_caller_items(raw.caller_items, full_run);
  if (!verify && !full_run && (typeof raw.criteria !== 'string' || raw.criteria.length === 0)) {
    throw config_error('missing required option: --criteria');
  }

  const workspace = validate_workspace(resolve(cwd, raw.workspace), hidden_host_role(env) !== 'seat');
  const text_of = (value: string): string => (options.literal_text === true ? value : expand_at_file(value, cwd));
  const prompt = has_prompt ? text_of(raw.prompt) : '';
  const criteria =
    verify || (full_run && (typeof raw.criteria !== 'string' || raw.criteria.length === 0))
      ? ''
      : text_of(raw.criteria);

  const max_iterations =
    raw.max_iterations ?? (critique ? 1 : full_run ? DEFAULT_FULL_RUN_ROUNDS : DEFAULT_MAX_ITERATIONS);
  if (!Number.isInteger(max_iterations) || max_iterations < 1) {
    throw config_error(`--max-iterations must be a positive integer; got: ${String(raw.max_iterations)}`);
  }

  const max_cost_usd = raw.max_cost_usd ?? null;
  if (max_cost_usd !== null && !(typeof max_cost_usd === 'number' && max_cost_usd > 0)) {
    throw config_error(`--max-cost-usd must be a positive number; got: ${String(raw.max_cost_usd)}`);
  }

  const builder_permission_mode = raw.builder_permission_mode ?? DEFAULT_PERMISSION_MODE;
  if (!PERMISSION_MODES.includes(builder_permission_mode)) {
    throw config_error(
      `--builder-permission-mode must be one of ${PERMISSION_MODES.join(', ')}; got: ${String(raw.builder_permission_mode)}`,
    );
  }

  // No critic runs in the full run, since no seat gives an overall opinion
  // there, so a preset beside it is refused rather than ignored (D39
  // (verify-seat-flags)); `none` says the same thing and is let through.
  if (full_run && raw.critic !== undefined && raw.critic !== 'none') {
    throw config_error(
      `--critic ${String(raw.critic)} can't be set with --verify always: the full run has no critic, ` +
        'and the harness tallies the verdict. Drop --critic, and set the seats with --verify-provider, ' +
        '--verify-url and --verify-model',
    );
  }
  const { critic_preset, critic_prompt_path } = resolve_critic(
    full_run ? 'none' : (raw.critic ?? DEFAULT_CRITIC),
    cwd,
  );

  const builder_provider = raw.builder_provider ?? DEFAULT_BUILDER_PROVIDER;
  if (!BUILDER_PROVIDERS.includes(builder_provider)) {
    throw config_error(
      `--builder-provider must be one of ${BUILDER_PROVIDERS.join(', ')}; got: ${String(raw.builder_provider)}`,
    );
  }

  // Safety gate: a tool-loop builder gets a real `bash` (write + exec), local
  // model or hosted, so refuse it — before any model spend — unless volley is
  // running *inside* a container (the correct blast-radius default) or the
  // operator explicitly opts out to run uncontained on the host. Under acp,
  // a person approves each command instead, so nothing is refused here.
  // A verify reads the opt-out from the environment as a run does: it holds
  // its verifier's shell, not a builder's.
  const allow_unsandboxed_builder = resolve_allow_unsandboxed_builder(raw, verify ? env : builder_env);
  const contained = detect_containment(env);
  // Under `volley acp` a person asks before each command a seat runs.
  const asks = options.uncontained_builder === 'ask';
  if (
    TOOL_LOOP_BUILDER_PROVIDERS.includes(builder_provider) &&
    options.uncontained_builder !== 'ask' &&
    unguarded_builder(raw, builder_env)
  ) {
    throw config_error(
      `builder-provider '${builder_provider}' runs volley's tool loop with a real bash ` +
        `(write + exec) — refused unless contained. Launch volley inside its sandbox container ` +
        `(docker run <hardened flags> <image> volley run …, which sets VOLLEY_CONTAINED=1), or pass ` +
        `--allow-unsandboxed-builder (VOLLEY_ALLOW_UNSANDBOXED_BUILDER=1) to run uncontained on the host.`,
    );
  }

  const builder_max_steps = resolve_builder_count(raw.builder_max_steps, builder_env, BUILDER_MAX_STEPS);
  const builder_max_tool_calls = resolve_builder_count(
    raw.builder_max_tool_calls,
    builder_env,
    BUILDER_MAX_TOOL_CALLS,
  );
  const builder_max_output_tokens = resolve_builder_count(
    raw.builder_max_output_tokens,
    builder_env,
    builder_max_output_tokens_count(builder_provider),
  );
  const builder_trim_history = resolve_builder_count(
    raw.builder_trim_history,
    builder_env,
    BUILDER_TRIM_HISTORY,
  );

  refuse_stray_verify_seat_flags(raw, full_run);
  // Under the full run, the critic's fields hold the wiring of the four
  // seats beside the builder, the critic's own values being each one's
  // default (D39 (verify-seat-flags)).
  const critic_provider =
    (full_run ? raw.verify_provider : undefined) ?? raw.critic_provider ?? DEFAULT_CRITIC_PROVIDER;
  if (!CRITIC_PROVIDERS.includes(critic_provider)) {
    const flag = full_run && raw.verify_provider !== undefined ? '--verify-provider' : '--critic-provider';
    throw config_error(`${flag} must be one of ${CRITIC_PROVIDERS.join(', ')}; got: ${String(critic_provider)}`);
  }

  const builder_url = resolve_seat_url('builder', raw.builder_url, builder_provider);
  const critic_url = resolve_seat_url(
    'critic',
    (full_run ? raw.verify_url : undefined) ?? raw.critic_url,
    critic_provider,
  );

  // The builder's ladder and the critic's effort are set apart: a critique has
  // no builder, so it reads no ladder, but its critic takes an effort as a
  // run's does.
  const effort_ladder = resolve_effort_ladder(raw.effort_ladder, builder_env);
  const ladder = resolve_ladder(raw.ladder, builder_env);
  if (effort_ladder !== null && ladder !== null) {
    throw config_error(
      'set one ladder, not both: --ladder (ladder) / VOLLEY_LADDER takes effort-only rungs too, so ' +
        'move the efforts there, or unset it and keep --effort-ladder (effort_ladder) / VOLLEY_EFFORT_LADDER',
    );
  }
  const critic_effort = resolve_critic_effort(raw.critic_effort, env, effort_ladder ?? ladder);

  // An openrouter seat sends `OPENROUTER_API_KEY`, so an unset key is refused
  // here, naming the variable, before any work rather than at the first call.
  // Under `--critic none` the critic's seat is never called, so its provider
  // asks nothing of the environment.
  const critic_seated = critic_preset !== 'none' || full_run;
  if (builder_provider === 'openrouter' || (critic_seated && critic_provider === 'openrouter')) {
    openrouter_api_key(env);
  }

  // Containment auth gate: `claude_cli`'s subscription/OAuth credentials
  // do not survive containerization — the token is mangled inside the container —
  // so a contained run may drive Claude only by API key (a plain env var that
  // travels the boundary). Refuse a contained `claude_cli` role (builder and/or
  // critic) that is not explicitly in `api_key` mode; the all-Claude path stays
  // on the host and Docker-free by design, where subscription auth works.
  if (contained) {
    const claude_roles = [
      builder_provider === 'claude_cli' && !critique ? 'builder' : null,
      critic_seated && critic_provider === 'claude_cli' ? 'critic' : null,
    ].filter((role): role is string => role !== null);
    const auth_mode = env['VOLLEY_AUTH_MODE'] ?? 'auto';
    if (claude_roles.length > 0 && auth_mode !== 'api_key') {
      throw config_error(
        `claude_cli (${claude_roles.join(', ')}) cannot use its subscription/OAuth token inside a ` +
          `container — it is mangled there. Set VOLLEY_AUTH_MODE=api_key (with ANTHROPIC_API_KEY) to ` +
          `drive Claude contained, or run claude_cli on the host uncontained.`,
      );
    }
  }

  if (raw.git_checkpoints === true && !existsSync(resolve(workspace, '.git'))) {
    throw config_error(`--git requires the workspace to be a git repository: ${workspace}`);
  }

  // A worktree is checked out from the workspace's git history, so refuse the
  // flag before any model spend when the workspace is not a repository.
  const worktree = raw.worktree ?? false;
  if (worktree && !existsSync(resolve(workspace, '.git'))) {
    throw config_error(`--worktree requires the workspace to be a git repository: ${workspace}`);
  }

  // `--discard-worktree`: opt in to the throw-away mode — a converged run's
  // effects go away with its branch instead of being kept on it. Only meaningful
  // under `--worktree`, so a lone flag is refused rather than silently ignored:
  // it would otherwise read as isolation the run does not have.
  const discard_worktree = raw.discard_worktree ?? false;
  if (discard_worktree && !worktree) {
    throw config_error(
      '--discard-worktree applies only to a --worktree run: there is no worktree to discard',
    );
  }

  // What counts as the gate is the task's call, so a config's own list replaces
  // the defaults outright rather than extending them: a test-writing task owns
  // its tests, and an empty list turns the report off entirely.
  const gate_paths = raw.gate_paths ?? DEFAULT_GATE_PATTERNS;
  if (!Array.isArray(gate_paths) || gate_paths.some((glob) => typeof glob !== 'string')) {
    throw config_error('gate_paths must be an array of glob strings');
  }

  const check = raw.check ?? DEFAULT_CHECK;
  const check_resolved = resolve_check_runner(check, workspace);
  if (full_run) {
    refuse_unready_tester(
      gate_paths,
      critic_provider,
      // A red-first tester writes in a copy and the harness runs its tests,
      // with no one asked, so only containment or the opt-out holds it, or,
      // under `volley acp`, the person asking (D59 (acp-full-run-held)).
      asks || !unguarded_builder(raw, builder_env),
    );
  }
  const lean_seats = resolve_lean_seats(raw.lean_seats, critic_provider);
  const lean = resolve_lean(raw.lean, full_run);
  const pin = resolve_pin(raw.pin, lean);
  const spec = resolve_spec(raw.spec, lean, pin);
  const steps = resolve_steps(raw.steps, spec);
  // The lean run's one judging seat is the prober, so it is always on there.
  const probe = lean || resolve_probe(raw.probe, verify || full_run);
  const critic_model = (full_run ? raw.verify_model : undefined) ?? raw.critic_model ?? DEFAULT_CRITIC_MODEL;
  const tester_model = resolve_tester_model(full_run, raw.tester_model, builder_env, critic_model);
  // `volley verify` and the full run seat a contract writer and a verifier.
  const verifies = verify || full_run;
  const contract_model = resolve_contract_model(raw.contract_model, verifies);
  const verifier_model = resolve_verifier_model(raw.verifier_model, verifies);
  const review_model = resolve_review_model(raw.review_model, full_run);
  const verifier_allow_hosts = resolve_verifier_allow_hosts(raw.verifier_allow_hosts, verifies, critic_provider);
  // A verifier runs the build's code with a shell of its own, so off
  // `claude_cli` it is held as a builder is, refused here before any spend.
  if (verifies) {
    refuse_uncontained_verifier(critic_provider, asks || !unguarded_builder({ allow_unsandboxed_builder }, env));
  }
  if (!critic_seated) refuse_misfit_critic_none(critique, check_resolved);

  const sandbox_image = resolve_sandbox_image(raw, builder_env);
  const state_dir =
    options.state_dir !== undefined ? options.state_dir : resolve_state_dir(raw.state_dir, cwd, env);
  // Each run's folder would land among the workspace's own files, where no
  // exclusion can tell earlier runs' state from the builder's work.
  if (state_dir === workspace) {
    throw config_error(`--state-dir (state_dir) can't be the workspace itself: ${workspace}`);
  }
  const sealed_roots = resolve_sealed_roots(options.sealed_roots, workspace);
  const run_id = resolve_run_id(options.run_id);
  // A legacy `.volley/` lives in the workspace, already checked writable.
  if (state_dir !== null) validate_run_state_dir(join(state_dir, run_id), contained);
  if (full_run) {
    refuse_unheld_hidden_tests(
      builder_provider,
      contained,
      state_dir,
      workspace,
      (reach) => (options.landlock_probe ?? probe_landlock)(reach),
      { platform: options.platform ?? process.platform, seatbelt: options.seatbelt_probe ?? probe_seatbelt },
      hidden_host_role(env),
      asks,
      sealed_roots ?? [],
      allow_unsandboxed_builder,
    );
    if (hidden_host_role(env) === 'builder') refuse_missing_handoff(env);
  }
  const hidden_share = resolve_hidden_share(raw.hidden_share, full_run);
  const seed_gate = resolve_seed_gate(raw.seed_gate, full_run);
  // A critique refused it above, with the builder's settings.
  // The holdout runs with volley's own environment, as the check does.
  const holdout = resolve_holdout(raw.holdout, {
    workspace,
    worktree,
    state_dir,
    cwd,
    contained,
    env: process.env,
  });

  return {
    version: 2,
    run_id,
    started_at: options.started_at ?? new Date().toISOString(),
    mode: verify ? 'verify' : critique ? 'critique' : 'run',
    prompt,
    criteria,
    check,
    check_resolved,
    builder_model: raw.builder_model ?? DEFAULT_BUILDER_MODEL,
    builder_provider,
    builder_url,
    builder_max_steps,
    builder_max_tool_calls,
    builder_max_output_tokens,
    builder_trim_history,
    effort_ladder,
    ladder,
    allow_unsandboxed_builder,
    critic_model,
    critic_provider,
    critic_url,
    critic_effort,
    tester_model,
    ...(full_run ? { verify: 'always' as const } : {}),
    ...(hidden_share !== undefined ? { hidden_share } : {}),
    ...(seed_gate !== undefined ? { seed_gate } : {}),
    ...(contract_model !== undefined ? { contract_model } : {}),
    ...(verifier_model !== undefined ? { verifier_model } : {}),
    ...(review_model !== undefined ? { review_model } : {}),
    ...(verifier_allow_hosts !== undefined ? { verifier_allow_hosts } : {}),
    ...(caller_items !== undefined ? { caller_items } : {}),
    lean_seats,
    probe,
    lean,
    pin,
    spec,
    steps,
    holdout,
    builder_permission_mode,
    critic_preset,
    critic_prompt_path,
    max_iterations,
    max_cost_usd,
    git_checkpoints: raw.git_checkpoints ?? false,
    worktree,
    discard_worktree,
    gate_paths: [...gate_paths],
    fail_on_gate_edit: raw.fail_on_gate_edit ?? false,
    sandbox_image,
    state_dir,
    ...(sealed_roots !== undefined ? { sealed_roots } : {}),
    workspace,
    verbose: raw.verbose ?? false,
    quiet: raw.quiet ?? false,
    json: raw.json ?? false,
    show_thinking: raw.show_thinking ?? true,
  };
}
