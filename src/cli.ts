#!/usr/bin/env node
/**
 * CLI entry point: cac argv parsing, dispatch, exit-code mapping.
 * Human progress goes to stderr; stdout carries machine output only.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cac } from 'cac';
import type { Command } from 'cac';
import { serve_acp } from 'fascicle/acp';
import { ACP_MAX_ITERATIONS, acp_base_config, acp_serve_config } from './acp.js';
import {
  DEFAULT_CHECK,
  DEFAULT_SANDBOX_IMAGE,
  PREFILTER_RETIRED,
  TESTER_RETIRED,
  builder_rungs,
  ignores_effort,
  ladder_rung_text,
  load_config_file,
  resolve_config,
} from './config.js';
import { ATTENTION_KINDS, format_attention } from './attention.js';
import { resolve_baseline } from './changes.js';
import { uses_claude_cli } from './claude_cli_permissions.js';
import { exit_code_for_error, exit_code_for_status, EXIT_SUCCESS } from './exit_codes.js';
import { find_run_state, load_resume_state } from './iteration.js';
import { full_run, rounds_remain } from './loop_state.js';
import {
  EXIT_MATRIX_INCOMPLETE,
  load_arms_file,
  parse_repeat,
  parse_shard,
  parse_sweep_models,
  run_matrix,
} from './matrix.js';
import { parse_caller_items, parse_items } from './contract/index.js';
import { make_contract } from './contract/schema.js';
import { run_critique, run_verify, run_volley } from './orchestrator.js';
import {
  file_use_lesson,
  file_use_lesson_under,
  mark_use_run,
  mark_use_run_under,
  use_ledger_lessons,
  use_ledger_lessons_under,
  use_ledger_report,
  use_ledger_report_under,
} from './use_ledger.js';
import { USE_LEDGER_FILE } from './use_ledger.js';
import type { LookCount, UseLedgerReport } from './use_ledger.js';
import { preflight } from './preflight.js';
import {
  hidden_host_role,
  host_half_options,
  refuse_share_in_container,
  run_hidden_test_inside,
  run_host_half,
  run_tests_seat,
} from './hidden_host.js';
import { HOST_GATEWAY_HOST, SANDBOX_STORE_VOLUME } from './sandbox.js';
import { process_io, RUN_PROTOCOL, serve_protocol } from './protocol/index.js';
import { colors_enabled, escaped, shown } from './render/format.js';
import { create_renderer } from './render/renderer.js';
import type { Renderer, RenderMode } from './render/renderer.js';
import { config_error, error_kind } from './types.js';
import type {
  Contract,
  ContractItem,
  BuilderPermissionMode,
  BuilderProvider,
  CriticProvider,
  EffortRung,
  ResolvedConfig,
  RunResult,
  SeedGateSetting,
  VerifySetting,
  VolleyConfig,
} from './types.js';
import { default_state_root, state_path } from './workspace.js';
import { allow_slow_first_token, seat_base_url } from './engine.js';
import {
  calibrate,
  calibration_path,
  read_calibration,
  render_report,
  render_turn,
  suggest,
  write_calibration,
} from './builder/calibrate.js';

/** One help string for every command that takes a state root. */
const STATE_DIR_HELP =
  "Keep each run's state under <path>/<run id>/ (default: $XDG_STATE_HOME/volley, else ~/.local/state/volley)";

export type CliFlags = {
  prompt?: string;
  workspace?: string;
  criteria?: string;
  check?: string;
  builderModel?: string;
  builderProvider?: string;
  builderUrl?: string;
  builderMaxSteps?: number;
  builderMaxToolCalls?: number;
  builderMaxOutputTokens?: number;
  builderTrimHistory?: number;
  effortLadder?: string;
  ladder?: string;
  allowUnsandboxedBuilder?: boolean;
  criticModel?: string;
  criticProvider?: string;
  criticUrl?: string;
  criticEffort?: string;
  tester?: string;
  testerModel?: string;
  verify?: string;
  verifyProvider?: string;
  verifyUrl?: string;
  verifyModel?: string;
  /** A number when cac coerced it, as it does `runId`. */
  hiddenShare?: string | number;
  seedGate?: string;
  contractModel?: string;
  verifierModel?: string;
  reviewModel?: string;
  /** Repeated, an array; once, a string. Each may hold commas. */
  verifierAllowHost?: string | string[];
  criticPrefilter?: string;
  leanSeats?: boolean;
  probe?: boolean;
  lean?: boolean;
  pin?: boolean;
  spec?: boolean;
  steps?: boolean;
  holdout?: string;
  builderPermissionMode?: string;
  critic?: string;
  maxIterations?: number;
  maxCostUsd?: number;
  git?: boolean;
  worktree?: boolean;
  discardWorktree?: boolean;
  gatePaths?: string;
  failOnGateEdit?: boolean;
  sandboxImage?: string;
  stateDir?: string;
  /** A number when cac coerced a numeric-looking value (`0042` arrives as 42). */
  runId?: string | number;
  dryRun?: boolean;
  trustConfig?: boolean;
  config?: string;
  /** A number when cac coerced an all-digit revision, as it does `runId`. */
  baseline?: string | number;
  /** `volley verify --contract <file>`. */
  contract?: string;
  /** `volley run --items <file>`: the caller's items, under `--verify always`. */
  items?: string;
  json?: boolean;
  verbose?: boolean;
  quiet?: boolean;
  thinking?: boolean;
  /** `runciter.run/1`: read one RunInput on stdin, write one RunOutput. */
  protocol?: string;
};

/** `volley contain`'s flags, and the run's own args after `--`. */
type ContainFlags = {
  mount?: string;
  image?: string;
  network?: string;
  modelHost?: string;
  storeVolume?: string;
  stateDir?: string;
  runId?: string;
  '--'?: Array<string | number>;
};

type MatrixFlags = {
  config?: string;
  builders?: string;
  critics?: string;
  arms?: string;
  /** A number when cac coerced a bare `1`; the form is `i/n`. */
  shard?: string | number;
  workspace?: string;
  repeat?: number;
  json?: boolean;
  verbose?: boolean;
  quiet?: boolean;
};

/**
 * volley's own version for `--version`, read from the manifest rather than
 * repeated here — a literal drifts silently, since `pnpm version` bumps only
 * `package.json` (this one sat at `0.2.0` through three releases).
 *
 * Walks up from this module to the nearest `package.json`, the same shape
 * `presets_dir()` uses to find its files: the manifest sits directly above both
 * `src/` (under tsx) and `dist/` (the built bin, and the published package), so
 * one walk serves every entry path. Never throws — an unreadable manifest
 * reports `unknown` rather than failing every command over a version string.
 */
export function package_version(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth += 1) {
    const manifest = join(dir, 'package.json');
    if (existsSync(manifest)) {
      try {
        const version = (JSON.parse(readFileSync(manifest, 'utf8')) as { version?: unknown })
          .version;
        if (typeof version === 'string') return version;
      } catch {
        // A torn or unreadable manifest is not worth failing a run over.
      }
    }
    dir = dirname(dir);
  }
  return 'unknown';
}

/** Split a comma-separated `--gate-paths` value into globs (or a
 * `--verifier-allow-host` value into hosts). An all-empty value yields an
 * empty list — "nothing is the gate", which turns the report off. */
function parse_glob_list(value: string): string[] {
  return value
    .split(',')
    .map((glob) => glob.trim())
    .filter((glob) => glob.length > 0);
}

function render_mode(config: ResolvedConfig): RenderMode {
  if (config.json) return 'json';
  if (config.quiet) return 'quiet';
  if (config.verbose) return 'verbose';
  return 'default';
}

/** `run_id` names the run whose trajectory the verbose hint points at; a
 * sweep passes a placeholder, since each seat has an id of its own. */
function make_renderer(config: ResolvedConfig, run_id: string = config.run_id): Renderer {
  return create_renderer({
    mode: render_mode(config),
    show_thinking: config.show_thinking,
    color: colors_enabled(),
    max_cost_usd: config.max_cost_usd,
    trajectory_path: state_path({ ...config, run_id }, 'trajectory.jsonl'),
  });
}

/** Protocol mode's renderer: human lines without color, and runciter's typed
 * progress and usage lines, all on stderr. */
function protocol_renderer(config: ResolvedConfig): Renderer {
  return create_renderer({
    mode: 'protocol',
    show_thinking: false,
    color: false,
    max_cost_usd: config.max_cost_usd,
    max_iterations: config.max_iterations,
    trajectory_path: state_path(config, 'trajectory.jsonl'),
  });
}

/** Only `VOLLEY_AUTH_MODE=api_key` hands the claude CLI a key: under `auto`
 * and `oauth` it gets none and stays on its own login, whatever is set. */
export function warn_api_key_meter(
  config: ResolvedConfig,
  renderer: Renderer,
  env: Record<string, string | undefined> = process.env,
): void {
  if (uses_claude_cli(config) && env['VOLLEY_AUTH_MODE'] === 'api_key') {
    renderer.warn(
      'VOLLEY_AUTH_MODE=api_key: the claude CLI bills this run to ANTHROPIC_API_KEY at API rates, not to a subscription. Know which meter you are on.',
    );
  }
}

/** What to try when a `claude_cli` seat on the subscription login can't
 * authenticate, which is how every such seat fails once `claude -p` runs bare by
 * default (volley#9). Null for any other error. */
export function claude_login_hint(
  err: unknown,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const auth_failure = [err, (err as { cause?: unknown } | null)?.cause].some(
    (e) =>
      error_kind(e) === 'provider_auth_error' && (e as { provider?: unknown }).provider === 'claude_cli',
  );
  const auth_mode = env['VOLLEY_AUTH_MODE'] ?? 'auto';
  if (!auth_failure || auth_mode === 'api_key') return null;
  return (
    `a claude_cli seat on the subscription login (VOLLEY_AUTH_MODE=${auth_mode}) could not ` +
    'authenticate. If `claude auth login` does not fix it, a Claude Code release that runs ' +
    '`claude -p` bare by default would explain it (volley#9): set VOLLEY_AUTH_MODE=api_key with ' +
    'ANTHROPIC_API_KEY to run on the API key meanwhile.'
  );
}

/** One loud warning when a tool-loop builder is about to run *uncontained* on
 * the host via the opt-out. Config resolution has already refused this
 * unless volley is contained or the opt-out is set, so reaching here with the
 * opt-out active means the operator accepted the uncontained risk. */
export function warn_unsandboxed_builder(config: ResolvedConfig, renderer: Renderer): void {
  if (config.builder_provider !== 'claude_cli' && config.allow_unsandboxed_builder) {
    renderer.warn(
      `UNSANDBOXED BUILDER: '${config.builder_provider}' runs volley's tool loop with a real bash ` +
        `(write + exec) directly on this machine in ${config.workspace} — no container isolation. ` +
        `Proceeding because --allow-unsandboxed-builder / VOLLEY_ALLOW_UNSANDBOXED_BUILDER is set; ` +
        `run volley inside its sandbox container for blast-radius containment instead.`,
    );
  }
}

/** One warning when a ladder is set on a builder whose provider drops effort
 * (ollama, lmstudio) and every rung builds on one model, its own or the
 * builder's: every build there runs at the same effort on the same model, so
 * the ladder is flat, and the run goes on rather than refusing a setting that
 * does no harm. A ladder that changes model still climbs there. */
export function warn_flat_ladder(config: ResolvedConfig, renderer: Renderer): void {
  const flag = one_model_ladder(config);
  if (flag !== null && ignores_effort(config.builder_provider)) {
    renderer.warn(
      `${flag}: the ${config.builder_provider} provider ` +
        'ignores effort, so every build runs at the same effort and the ladder is flat.',
    );
  }
}

/** The run's ladder as its flag was given, when every rung builds on one
 * model (a rung's own, else `builder_model`), else null: no ladder, or one
 * that changes model. */
function one_model_ladder(config: ResolvedConfig): string | null {
  if (config.effort_ladder !== null) return `--effort-ladder ${config.effort_ladder.join(',')}`;
  if (config.ladder === null) return null;
  const models = new Set(config.ladder.map((rung) => rung.model ?? config.builder_model));
  if (models.size > 1) return null;
  return `--ladder ${escaped(config.ladder.map(ladder_rung_text).join(','))}`;
}

/** A matrix sweeps the builder's model with `--builders`, and each pairing
 * runs on the base config, so a base whose ladder names a model would build
 * every pairing on the rung's model while the table names the pairing's:
 * refused before any seat spends (P1). An effort-only ladder climbs on each
 * pairing's model and is kept, and with no `--builders` (arms alone) there is
 * no swept model to override. An arm's own ladder is the arm's treatment and is
 * not refused: arms are laid over the base and never reach a pairing. */
export function refuse_model_ladder_sweep(config: ResolvedConfig, builders: readonly string[]): void {
  if (builders.length === 0) return;
  const named = config.ladder?.find((rung) => rung.model !== null);
  if (named === undefined) return;
  throw config_error(
    `volley matrix sweeps the builder's model with --builders, but the base config's ladder (ladder) ` +
      `rung ${shown(ladder_rung_text(named))} names a model, which every seat would build on instead: ` +
      'give the base config effort-only rungs, or run the model ladder with volley run',
  );
}

/** The critic seat's options: its model, provider, and URL. `required` marks
 * the model and provider as having no default, as under `acp`. */
function with_critic_options(command: Command, required = false): Command {
  const model_note = required ? ' (required)' : '';
  const provider_note = required ? 'required' : 'default: claude_cli';
  return command
    .option('--critic-model <model>', `Critic model${model_note}`)
    .option('--critic-provider <name>', `claude_cli | ollama | lmstudio | openrouter (${provider_note})`)
    .option('--critic-url <url>', "Critic's model server base URL, ollama, lmstudio, or openrouter only (default: VOLLEY_OLLAMA_URL / VOLLEY_LMSTUDIO_URL / VOLLEY_OPENROUTER_URL)")
    .option('--critic-effort <effort>', "Critic's effort on every call: low | medium | high | xhigh | max (default: high with --effort-ladder or --ladder, else the provider's)");
}

/** The seat options, declared once for every command that runs seats: each
 * seat's model, provider, and URL, the tool-loop builder's step cap, and the
 * unsandboxed opt-out. `required` marks each seat's model and provider as
 * having no default, as under `acp`. */
function with_seat_options(command: Command, required = false): Command {
  const model_note = required ? ' (required)' : '';
  const provider_note = required ? 'required' : 'default: claude_cli';
  return with_critic_options(
    command
      .option('--builder-model <model>', `Builder model${model_note}`)
      .option('--builder-provider <name>', `claude_cli | ollama | lmstudio | openrouter (${provider_note})`)
      .option('--builder-url <url>', "Builder's model server base URL, ollama, lmstudio, or openrouter only (default: VOLLEY_OLLAMA_URL / VOLLEY_LMSTUDIO_URL / VOLLEY_OPENROUTER_URL)")
      .option('--builder-max-steps <n>', 'Tool-loop builder step cap per iteration, any provider but claude_cli (default: 50)')
      .option('--builder-max-tool-calls <n>', 'Tool calls a tool-loop builder may make per turn, reads aside, any provider but claude_cli (default: 1)')
      .option('--builder-max-output-tokens <n>', "Output tokens a tool-loop builder may generate per turn, reasoning included, any provider but claude_cli (default: 16384 on ollama and lmstudio, the provider's on openrouter)")
      .option('--builder-trim-history <tokens>', "Experimental: above this estimated request size, a tool-loop builder's turns send older tool results as one-line stubs, any provider but claude_cli (default: off)")
      .option('--effort-ladder <rungs>', "Comma-separated builder efforts from low | medium | high | xhigh | max, one rung further up each build, the last repeating; ignored on ollama and lmstudio (default: off, the provider's effort)")
      .option('--ladder <rungs>', "Comma-separated builder rungs, each a model, an effort, or model@effort (haiku@high,sonnet@high,opus@high), one rung further up each build, the last repeating; a model rung stays on the builder's provider (default: off)")
      .option('--allow-unsandboxed-builder', 'Permit a builder other than claude_cli to run without a sandbox (real host bash + write)'),
    required,
  );
}

/** What a critique declares only so that it can refuse each by name, with
 * exit 5: cac would answer an undeclared one with a bare "Unknown option".
 * `resolve_config` refuses all but `--config`, which the command does. */
const CRITIQUE_REFUSED_OPTIONS = [
  '--builder-model <model>',
  '--builder-provider <name>',
  '--builder-url <url>',
  '--builder-max-steps <n>',
  '--builder-max-tool-calls <n>',
  '--builder-max-output-tokens <n>',
  '--builder-trim-history <tokens>',
  '--effort-ladder <rungs>',
  '--ladder <rungs>',
  '--tester <on|off>',
  '--tester-model <model>',
  '--verify <mode>',
  '--verify-provider <name>',
  '--verify-url <url>',
  '--verify-model <model>',
  '--hidden-share <share>',
  '--seed-gate <mode>',
  '--critic-prefilter <model[@effort]>',
  '--holdout <command>',
  '--builder-permission-mode <mode>',
  '--allow-unsandboxed-builder',
  '--sandbox-image <tag>',
  '--max-iterations <n>',
  '--max-cost-usd <usd>',
  '--git',
  '--worktree',
  '--discard-worktree',
  '--fail-on-gate-edit',
  '--config <path>',
];

/** What a verify declares only so that it can refuse each by name, with exit
 * 5: a critique's list less `--allow-unsandboxed-builder`, which holds a
 * verifier off `claude_cli`, and with `--critic` and `--criteria`, since a
 * verify judges by its contract. */
const VERIFY_REFUSED_OPTIONS = [
  ...CRITIQUE_REFUSED_OPTIONS.filter((option) => option !== '--allow-unsandboxed-builder'),
  '--critic <critic>',
  '--criteria <criteria>',
];

/** `--contract <file>`: the items of a contract in keyframes form, such as a
 * verify's own `contract.md`, as the caller's. A file that can't be read,
 * holds no item, or doesn't make a contract is refused, naming it. */
export function load_contract_file(path: string): Contract {
  let markdown: string;
  try {
    markdown = readFileSync(resolve(path), 'utf8');
  } catch (err) {
    throw config_error(`--contract could not be read: ${path} (${err instanceof Error ? err.message : String(err)})`);
  }
  const parsed = parse_items(markdown, 'caller');
  if (!parsed.ok) throw config_error(`--contract ${path}: ${parsed.reason}`);
  if (parsed.value.length === 0) {
    throw config_error(`--contract ${path} holds no item in keyframes form (- **S1 (slug)**: text)`);
  }
  const made = make_contract(parsed.value);
  if (!made.ok) throw config_error(`--contract ${path}: ${made.reason}`);
  return made.value;
}

/** `--items <file>`: the caller's items for a full run, from a file in
 * keyframes form (a `keyframes context` slice, its S and C items kept with
 * their ids) or as plain lines (a plumbbob step's `proof:` lines, one item
 * each), every item's text as the file has it. A file that can't be read or
 * holds no item is refused, naming it; the cap and the full run are held
 * where the config resolves. */
export function load_items_file(path: string): ContractItem[] {
  let text: string;
  try {
    text = readFileSync(resolve(path), 'utf8');
  } catch (err) {
    throw config_error(`--items could not be read: ${path} (${err instanceof Error ? err.message : String(err)})`);
  }
  const parsed = parse_caller_items(text, 'caller');
  if (!parsed.ok) throw config_error(`--items ${path}: ${parsed.reason}`);
  if (parsed.value.length === 0) {
    throw config_error(
      `--items ${path} holds no item: give S or C items in keyframes form (- **S1 (slug)**: text) or one item per line`,
    );
  }
  return parsed.value;
}

/** The flags a command was given, over its config file's values: each flag
 * as `VolleyConfig` names it, a comma-separated list split into its items.
 * The retired `--tester` and `--critic-prefilter` are refused whatever value
 * they are given, naming what replaced each (D22 (retire-tester-prefilter)). */
export function merge_flags(base: VolleyConfig, flags: CliFlags): VolleyConfig {
  if (flags.tester !== undefined) throw config_error(TESTER_RETIRED);
  if (flags.criticPrefilter !== undefined) throw config_error(PREFILTER_RETIRED);
  // The items take the criteria's place, and the contract seat would read
  // only one of the two.
  if (flags.items !== undefined && flags.criteria !== undefined) {
    throw config_error('--items and --criteria name the same thing: give the criteria as items in the --items file');
  }
  return {
    ...base,
    ...(flags.prompt !== undefined ? { prompt: flags.prompt } : {}),
    ...(flags.workspace !== undefined ? { workspace: flags.workspace } : {}),
    ...(flags.criteria !== undefined ? { criteria: flags.criteria } : {}),
    ...(flags.items !== undefined ? { caller_items: load_items_file(String(flags.items)) } : {}),
    ...(flags.check !== undefined ? { check: flags.check } : {}),
    ...(flags.builderModel !== undefined ? { builder_model: flags.builderModel } : {}),
    ...(flags.builderProvider !== undefined
      ? { builder_provider: flags.builderProvider as BuilderProvider }
      : {}),
    ...(flags.builderUrl !== undefined ? { builder_url: flags.builderUrl } : {}),
    ...(flags.builderMaxSteps !== undefined
      ? { builder_max_steps: Number(flags.builderMaxSteps) }
      : {}),
    ...(flags.builderMaxToolCalls !== undefined
      ? { builder_max_tool_calls: Number(flags.builderMaxToolCalls) }
      : {}),
    ...(flags.builderMaxOutputTokens !== undefined
      ? { builder_max_output_tokens: Number(flags.builderMaxOutputTokens) }
      : {}),
    ...(flags.builderTrimHistory !== undefined
      ? { builder_trim_history: Number(flags.builderTrimHistory) }
      : {}),
    ...(flags.effortLadder !== undefined
      ? { effort_ladder: String(flags.effortLadder).split(',') as EffortRung[] }
      : {}),
    ...(flags.ladder !== undefined ? { ladder: parse_glob_list(String(flags.ladder)) } : {}),
    ...(flags.allowUnsandboxedBuilder === true ? { allow_unsandboxed_builder: true } : {}),
    ...(flags.criticModel !== undefined ? { critic_model: flags.criticModel } : {}),
    ...(flags.criticProvider !== undefined
      ? { critic_provider: flags.criticProvider as CriticProvider }
      : {}),
    ...(flags.criticUrl !== undefined ? { critic_url: flags.criticUrl } : {}),
    ...(flags.criticEffort !== undefined ? { critic_effort: flags.criticEffort as EffortRung } : {}),
    ...(flags.testerModel !== undefined ? { tester_model: String(flags.testerModel) } : {}),
    ...(flags.verify !== undefined ? { verify: String(flags.verify) as VerifySetting } : {}),
    ...(flags.verifyProvider !== undefined ? { verify_provider: flags.verifyProvider as CriticProvider } : {}),
    ...(flags.verifyUrl !== undefined ? { verify_url: String(flags.verifyUrl) } : {}),
    ...(flags.verifyModel !== undefined ? { verify_model: String(flags.verifyModel) } : {}),
    ...(flags.hiddenShare !== undefined ? { hidden_share: Number(flags.hiddenShare) } : {}),
    ...(flags.seedGate !== undefined ? { seed_gate: String(flags.seedGate) as SeedGateSetting } : {}),
    ...(flags.contractModel !== undefined ? { contract_model: String(flags.contractModel) } : {}),
    ...(flags.verifierModel !== undefined ? { verifier_model: String(flags.verifierModel) } : {}),
    ...(flags.reviewModel !== undefined ? { review_model: String(flags.reviewModel) } : {}),
    ...(flags.verifierAllowHost !== undefined
      ? { verifier_allow_hosts: [flags.verifierAllowHost].flat().flatMap((value) => parse_glob_list(String(value))) }
      : {}),
    ...(flags.leanSeats === true ? { lean_seats: true } : {}),
    ...(flags.probe === true ? { probe: true } : {}),
    ...(flags.lean === true ? { lean: true } : {}),
    ...(flags.pin === true ? { pin: true } : {}),
    ...(flags.spec === true ? { spec: true } : {}),
    ...(flags.steps === true ? { steps: true } : {}),
    ...(flags.holdout !== undefined ? { holdout: String(flags.holdout) } : {}),
    ...(flags.builderPermissionMode !== undefined
      ? { builder_permission_mode: flags.builderPermissionMode as BuilderPermissionMode }
      : {}),
    ...(flags.critic !== undefined ? { critic: flags.critic } : {}),
    ...(flags.maxIterations !== undefined ? { max_iterations: Number(flags.maxIterations) } : {}),
    ...(flags.maxCostUsd !== undefined ? { max_cost_usd: Number(flags.maxCostUsd) } : {}),
    ...(flags.git === true ? { git_checkpoints: true } : {}),
    ...(flags.worktree === true ? { worktree: true } : {}),
    ...(flags.discardWorktree === true ? { discard_worktree: true } : {}),
    ...(flags.gatePaths !== undefined ? { gate_paths: parse_glob_list(flags.gatePaths) } : {}),
    ...(flags.failOnGateEdit === true ? { fail_on_gate_edit: true } : {}),
    ...(flags.sandboxImage !== undefined ? { sandbox_image: flags.sandboxImage } : {}),
    ...(flags.stateDir !== undefined ? { state_dir: flags.stateDir } : {}),
    ...(flags.dryRun === true ? { dry_run: true } : {}),
    ...(flags.json === true ? { json: true } : {}),
    ...(flags.verbose === true ? { verbose: true } : {}),
    ...(flags.quiet === true ? { quiet: true } : {}),
    ...(flags.thinking === false ? { show_thinking: false } : {}),
  };
}

/** What a resume is about to run on a config this machine didn't sign, said
 * once before it runs, so `--trust-config` is never a blind yes. Every value
 * came from that config, so each is quoted with its control characters
 * escaped, and can't redraw the line it's warned on. */
function warn_trusted_config(config: ResolvedConfig, renderer: Renderer): void {
  renderer.warn(
    `resuming on a config volley on this machine didn't sign (--trust-config): check ` +
      `${shown(config.check)} (resolved: ${config.check_resolved}), builder ` +
      `${config.builder_provider} ${shown(config.builder_model)} (${config.builder_permission_mode}), ` +
      `critic ${config.critic_provider} ${shown(config.critic_model)}, workspace ${shown(config.workspace)}` +
      trusted_ladder(config) +
      (config.holdout === null ? '' : `, holdout ${shown(config.holdout)}`),
  );
}

/** The builder's ladder for `warn_trusted_config`, as `--ladder` names it,
 * since a rung's model is a model the run builds on; empty with no ladder. */
function trusted_ladder(config: ResolvedConfig): string {
  const rungs = builder_rungs(config);
  return rungs === null ? '' : `, ladder ${shown(rungs.map(ladder_rung_text).join(','))}`;
}

/** A flag's value as typed. cac reads an all-digit value as a number, which
 * drops leading zeros, so a coerced id or revision would silently name another
 * run or commit: refused rather than guessed at. */
function not_a_bare_number(name: string, value: string | number | undefined): string | undefined {
  if (typeof value === 'number') {
    throw config_error(`${name} must not be a bare number (read as ${String(value)})`);
  }
  return value;
}

/** A dry run's baseline line. A revision that isn't a commit fails the dry
 * run as it would the critique or the verify. */
function report_baseline(config: ResolvedConfig, renderer: Renderer, baseline: string | undefined): void {
  const sha = resolve_baseline(config.workspace, baseline);
  renderer.info(`baseline: ${sha ?? 'none (not a git repository, or no commit yet)'}`);
}

function emit_result(config: ResolvedConfig, result: RunResult, renderer: Renderer): number {
  renderer.final_summary(result);
  if (config.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  }
  return exit_code_for_status(result.status);
}

function report_error(err: unknown): number {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`volley: ${message}\n`);
  if (error_kind(err) === 'phase_error') {
    const cause = (err as { cause?: unknown }).cause;
    if (cause instanceof Error && cause.message !== message) {
      process.stderr.write(`  cause: ${cause.message}\n`);
    }
  }
  const hint = claude_login_hint(err);
  if (hint !== null) process.stderr.write(`  hint: ${hint}\n`);
  return exit_code_for_error(err);
}

/** `volley ledger`: with no words, every recorded full run with its verdict,
 * Rob's mark and its attention reasons, then the false-pass count over the
 * marked ones and, for each kind of reason, how often a look was worth it;
 * with `mark <run-id> right|wrong`, his label, dated today, and under
 * `--look` whether he looked and whether it was worth it (D64
 * (attention-reasons)) and under `--lesson` what the run got wrong; with
 * `lessons`, the lessons no one has filed (`lessons_command`). People read
 * it on stderr, and `--json` puts it on stdout alone (keyframes C5
 * (machine-stdout)). `where` is the one state root, or under `--under` the
 * directory whose state roots are all read, each run marked in the ledger
 * of the root that holds it (D17 (ledger-read-under)). */
type LedgerPlace = { root: string } | { under: string };

function ledger_command(
  where: LedgerPlace,
  words: readonly string[],
  flags: { force: boolean; json: boolean; look?: string; lesson?: string; filed?: string },
): number {
  const [action, run_id, label, ...rest] = words;
  if (flags.filed !== undefined && action !== 'lessons') throw config_error('--filed applies only to volley ledger lessons');
  if (flags.lesson !== undefined && action !== 'mark') throw config_error('--lesson applies only to volley ledger mark');
  if (action === 'lessons') {
    if (run_id !== undefined) throw config_error('volley ledger lessons takes no words: volley ledger lessons [--filed <run-id>]');
    if (flags.force || flags.look !== undefined) throw config_error('--force and --look apply only to volley ledger mark');
    return lessons_command(where, flags);
  }
  if (action === 'mark') {
    if (run_id === undefined || label === undefined || rest.length > 0) {
      throw config_error(
        'volley ledger mark takes a run id and a label: volley ledger mark <run-id> right|wrong [--look worth|wasted|none]',
      );
    }
    const options = {
      force: flags.force,
      ...(flags.look !== undefined ? { look: flags.look } : {}),
      ...(flags.lesson !== undefined ? { lesson: flags.lesson } : {}),
    };
    const marked =
      'under' in where
        ? mark_use_run_under(where.under, run_id, label, options)
        : { mark: mark_use_run(where.root, run_id, label, options), state_root: null };
    const { mark, state_root } = marked;
    // Under --under the mark says which root's ledger took it.
    if (flags.json) process.stdout.write(`${JSON.stringify(state_root === null ? mark : { ...mark, state_root }, null, 2)}\n`);
    else {
      process.stderr.write(
        `ledger: marked ${run_id} ${mark.label}${mark.look === undefined ? '' : `, look ${mark.look},`} on ${mark.marked_on}` +
          `${state_root === null ? '' : `, in the ledger under ${state_root}`}` +
          `${flags.lesson === undefined ? '' : '; its lesson is kept, and volley ledger lessons prints it as a proposed item'}\n`,
      );
    }
    return EXIT_SUCCESS;
  }
  if (action !== undefined) {
    throw config_error(`volley ledger takes no words, mark <run-id> right|wrong, or lessons; got: ${words.join(' ')}`);
  }
  if (flags.force) throw config_error('--force applies only to volley ledger mark');
  if (flags.look !== undefined) throw config_error('--look applies only to volley ledger mark');
  // Under --under the report is every root's, and says which were read.
  let joined: (UseLedgerReport & { under: string; roots: string[] }) | null = null;
  let report: UseLedgerReport;
  if ('under' in where) {
    joined = { under: resolve(where.under), ...use_ledger_report_under(where.under) };
    report = joined;
  } else {
    report = use_ledger_report(where.root);
  }
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(joined ?? report, null, 2)}\n`);
    return EXIT_SUCCESS;
  }
  if (joined !== null && joined.roots.length === 0) {
    process.stderr.write(`ledger: no ${USE_LEDGER_FILE} within three levels of ${joined.under}\n`);
  }
  for (const { run, mark, attention } of report.runs) {
    process.stderr.write(
      `${run.run_id}  ${run.recorded_at.slice(0, 10)}  ${run.caller}  ${run.status}  ` +
        `${run.verdict ?? 'no verdict'}  ${mark === null ? 'unmarked' : `${mark.label} (${mark.marked_on})`}` +
        `${mark?.look === undefined ? '' : `  look ${mark.look}`}\n`,
    );
    // Each reason under its run, so the look is marked against what was raised.
    attention.forEach((reason) => process.stderr.write(`  attention: ${format_attention(reason)}\n`));
  }
  const read = joined === null ? '' : ` in ${String(joined.roots.length)} ledger(s) under ${joined.under}`;
  process.stderr.write(
    `ledger: ${String(report.runs.length)} run(s)${read}, ${String(report.marked)} marked; false passes: ` +
      `${String(report.false_passes)} of ${String(report.marked_satisfied)} marked run(s) volley called satisfied\n`,
  );
  // For each kind, how often a look was worth it, by which the set is tuned
  // (D64 (attention-reasons)); then the runs that raised nothing.
  const look_line = (name: string, count: LookCount): string =>
    `attention: ${name}: ${String(count.runs)} run(s), ${String(count.looked)} looked at, ${String(count.worth)} worth it\n`;
  for (const kind of ATTENTION_KINDS) process.stderr.write(look_line(kind, report.attention[kind]));
  process.stderr.write(look_line('no reason raised', report.no_attention));
  return EXIT_SUCCESS;
}

/** `volley ledger lessons`: each lesson no one has filed yet, with its run,
 * its workspace and the item volley proposes for the project, in keyframes
 * form; with `--filed <run-id>`, a person's word that one is filed, which
 * takes it off the list. It reads and appends to the ledger alone: a
 * project's `keyframes.md` and `AGENTS.md` are a person's to write (D66
 * (lessons-to-the-project)). */
function lessons_command(where: LedgerPlace, flags: { json: boolean; filed?: string }): number {
  if (flags.filed !== undefined) {
    const filed = 'under' in where ? file_use_lesson_under(where.under, flags.filed) : file_use_lesson(where.root, flags.filed);
    if (flags.json) process.stdout.write(`${JSON.stringify(filed, null, 2)}\n`);
    else process.stderr.write(`ledger: ${filed.run_id}'s lesson filed on ${filed.filed_on}\n`);
    return EXIT_SUCCESS;
  }
  const lessons = 'under' in where ? use_ledger_lessons_under(where.under) : use_ledger_lessons(where.root);
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(lessons, null, 2)}\n`);
    return EXIT_SUCCESS;
  }
  for (const lesson of lessons) {
    process.stderr.write(
      `${lesson.run_id}  marked ${lesson.label} on ${lesson.marked_on}\n` +
        `  workspace: ${lesson.workspace}\n` +
        `  proposed, for its keyframes.md (a habit goes in its AGENTS.md as a line instead):\n` +
        `${lesson.proposed}\n\n`,
    );
  }
  process.stderr.write(
    lessons.length === 0
      ? 'ledger: no lesson is waiting to be filed\n'
      : `ledger: ${String(lessons.length)} lesson(s) to file by hand; volley writes neither file. ` +
          'Once one is in its project: volley ledger lessons --filed <run-id>\n',
  );
  return EXIT_SUCCESS;
}

async function main(argv: string[]): Promise<number> {
  const cli = cac('volley');

  let exit_code = EXIT_SUCCESS;

  // `volley run` is the same command, the spelling a host's argv names it by.
  // It takes no positional words; they're declared only so that protocol mode
  // can refuse them its own way.
  const run_command = cli
    .command('[...words]', 'Run the builder/critic loop')
    .alias('run')
    .option('--prompt <prompt>', 'Task prompt (string or @file)')
    .option('--workspace <path>', 'Workspace directory (must exist and be writable)')
    .option('--criteria <criteria>', 'Acceptance criteria (string or @file)')
    .option('--items <file>', "With --verify always, the caller's items: a keyframes-form file (a `keyframes context` slice) or one item per line (a plumbbob step's proof: lines), each kept word for word; the contract seat adds only what they lack")
    .option('--check <check>', `auto | none | shell command (default: ${DEFAULT_CHECK})`)
    .option('--holdout <command>', "A hidden check: run over a throwaway copy of the build root after every iteration that built and recorded with the run, while its command, files, output and result reach no seat and never change the run's status or exit code (default: none)");
  with_seat_options(run_command)
    .option('--builder-permission-mode <mode>', 'acceptEdits | bypassPermissions')
    .option('--critic <critic>', 'reviewer | optimizer | researcher | path to prompt file | none (no critic: the check alone gates the run, and a green one ends it)')
    .option('--tester <on|off>', 'Retired: refused. --verify always writes a failing test for each contract item instead')
    .option('--tester-model <model>', "The full run's tester's model, with --verify always (default: --verify-model)")
    .option('--verify <mode>', 'always: the full run, where a contract seat, red-first tests and a verifier with a shell judge each build, the harness tallies the verdict, and no critic runs; never: the run without them; auto is not available yet (default: never)')
    .option('--verify-provider <name>', "With --verify always, the contract, tester and verifier seats' provider (default: --critic-provider's)")
    .option('--verify-url <url>', "With --verify always, those seats' server URL (default: --critic-url's)")
    .option('--verify-model <model>', "With --verify always, those seats' model, under each --<seat>-model (default: --critic-model's)")
    .option('--contract-model <model>', "With --verify always, the contract seat's model (default: --verify-model)")
    .option('--verifier-model <model>', "With --verify always, the verifier's model (default: --verify-model)")
    .option('--review-model <model>', "With --verify always, the review seat's model (default: --verify-model)")
    .option('--verifier-allow-host <host>', "With --verify always, a LAN host (a private or link-local IP, or a .local name) a claude_cli verifier's shell may reach, beside the run's seat URLs; repeat it or separate with commas (default: none)")
    .option('--hidden-share <share>', "With --verify always, the share of the accepted tests, 0 to 1, kept out of the workspace and run only after a green gate, rounded down with one hidden once three are accepted (default: a third)")
    .option('--seed-gate <mode>', 'With --verify always, what a gate that is red on the seed does, before any seat is called: stop ends the run there by name; red-ok goes on, for a goal that is to make the gate green (default: stop)')
    .option('--critic-prefilter <model[@effort]>', 'Retired: refused. --verify always has a verifier run the build and the harness re-run its claims instead')
    .option('--lean-seats', 'Run the read-mostly seats (the critic, and the contract, tester and review seats of --verify always) in a smaller Claude Code session, claude_cli only (default: off)')
    .option('--probe', 'With --verify always, a prober beside the verifier: a second fresh session with a shell in a copy of the build, told to break it against the goal\'s own words and never shown the contract; each finding it shows by a command is re-run by the harness and, confirmed, sends the build back without that command; it probes once and later rounds re-run its findings (default: off)')
    .option('--lean', 'With --verify always, the lean run: no contract, tester, review or verifier pass; a round is the builder, the gate and, once, the prober, whose confirmed findings are the bar every later round re-runs until they pass (default: off)')
    .option('--pin', 'With --lean, a pinner before the first build: one session writes checks of how the code beside the change behaves today, the harness keeps those that pass on the untouched code and re-runs them on every build, and one that stops passing sends the build back (default: off; a caller\'s --items constraints are pinned either way)')
    .option('--steps', 'With --spec, the spec seat also writes the build as steps, and the builder gets one fresh session a step, each shown the brief, its step and a ledger of the steps before it; the rounds that follow are the lean run\'s own (default: off)')
    .option('--spec', 'With --lean, a spec seat before the first build: the seats\' larger model turns the goal into items and a brief for the builder, and a tester writes a failing test for each item; the builder gets the goal whole and then the brief (default: off)')
    .option('--max-iterations <n>', 'Iteration cap (default: 10). With --verify always, the rounds from the seed (default: 3); under --worktree a run that uses them all, or sees the same failure twice running, restarts once from the seed with a fresh builder for as many again')
    .option('--max-cost-usd <usd>', 'Hard USD ceiling, enforced in the loop guard')
    .option('--git', 'Auto-commit after each phase (workspace must be a git repo)')
    .option('--worktree', 'Isolate the builder run in a per-run git worktree (workspace must be a git repo)')
    .option('--discard-worktree', "Throw a --worktree run's effects away at teardown instead of keeping them on the run branch")
    .option('--gate-paths <globs>', 'Comma-separated globs naming the gate (tests, fixtures, check config); replaces the defaults')
    .option('--fail-on-gate-edit', 'Halt the run if the builder edits a gate path (exit 8) instead of reporting it')
    .option('--sandbox-image <tag>', `Container image for the local-builder sandbox (default: ${DEFAULT_SANDBOX_IMAGE})`)
    .option('--state-dir <path>', STATE_DIR_HELP)
    .option('--run-id <id>', "The run's id, naming its volley/<id> branch (default: a fresh UUID)")
    .option('--dry-run', 'Validate config (and checkride doctor) without running')
    .option('--config <path>', 'TypeScript config file exporting a VolleyConfig')
    .option('--json', 'Machine mode: final summary JSON on stdout, no streaming')
    .option('--verbose', 'Show full tool inputs/outputs (truncated at 4000 chars)')
    .option('--quiet', 'Only phase transitions, cost updates, and the final summary')
    .option('--no-thinking', 'Hide reasoning chunks (still recorded in the trajectory)')
    .option('--protocol <name>', `Run as a host's child: ${RUN_PROTOCOL} reads one RunInput on stdin and writes one RunOutput on stdout, with exit codes of its own`)
    .action(async (words: string[], flags: CliFlags) => {
      if (flags.protocol !== undefined) {
        if (flags.protocol !== RUN_PROTOCOL) {
          throw config_error(`--protocol takes ${RUN_PROTOCOL}; got: ${String(flags.protocol)}`);
        }
        exit_code = await serve_protocol(
          {
            read_flags: async () => {
              if (flags.items !== undefined) {
                throw config_error("--items applies to a run from the CLI; under --protocol the task's criteria are the caller's items");
              }
              const base = flags.config !== undefined ? await load_config_file(flags.config) : ({} as VolleyConfig);
              const run_id = not_a_bare_number('--run-id', flags.runId);
              return { ...merge_flags(base, flags), ...(run_id !== undefined ? { run_id } : {}) };
            },
            positionals: words,
          },
          process_io(),
          {
            renderer_for: protocol_renderer,
            before_run: (config, renderer) => {
              warn_api_key_meter(config, renderer);
              warn_unsandboxed_builder(config, renderer);
              warn_flat_ladder(config, renderer);
            },
          },
        );
        return;
      }
      // As cac words it for a command that declares none.
      if (words.length > 0) throw new Error(`Unused args: ${words.map((word) => `\`${word}\``).join(', ')}`);
      const base = flags.config !== undefined ? await load_config_file(flags.config) : ({} as VolleyConfig);
      const merged = merge_flags(base, flags);
      const run_id = not_a_bare_number('--run-id', flags.runId);
      const config = resolve_config(merged, run_id !== undefined ? { run_id } : {});
      const renderer = make_renderer(config);
      // The host half's seat container writes the tests and stops.
      if (hidden_host_role(process.env) === 'seat') {
        exit_code = await run_tests_seat(config, { renderer });
        return;
      }
      warn_api_key_meter(config, renderer);
      warn_unsandboxed_builder(config, renderer);
      warn_flat_ladder(config, renderer);
      if (merged.dry_run === true) {
        exit_code = await preflight(config, renderer, process.env);
        return;
      }
      const result = await run_volley(config, { renderer, caller: 'cli' });
      exit_code = emit_result(config, result, renderer);
    });

  cli
    .command('resume <run_id>', 'Resume a run from its last completed iteration')
    .option('--workspace <path>', "Where a run an older volley started keeps its .volley/ state", {
      default: '.',
    })
    .option('--state-dir <path>', 'State root the run was started under (default: $XDG_STATE_HOME/volley, else ~/.local/state/volley)')
    .option('--trust-config', "Resume a config volley on this machine didn't sign: another machine's, an older volley's, or one you edited. Read it first")
    .option('--json', 'Machine mode: final summary JSON on stdout, no streaming')
    .option('--verbose', 'Show full tool inputs/outputs')
    .option('--quiet', 'Only phase transitions, cost updates, and the final summary')
    .option('--no-thinking', 'Hide reasoning chunks')
    .action(async (run_id: string, flags: CliFlags) => {
      // cac refuses any option this command doesn't declare, so what's left
      // once the lookup flags are taken out is the output flags alone.
      const { workspace = '.', stateDir, trustConfig, ...output } = flags;
      // The run is looked for under the root named here, else the default, and
      // where it's found wins over the recorded root, so a moved root resumes
      // where it now is. A run an older volley kept in .volley/ resumes there.
      const root = stateDir === undefined ? default_state_root(process.env) : resolve(stateDir);
      const state_dir = find_run_state(workspace, run_id, root);
      const resume = load_resume_state(workspace, run_id, state_dir, {
        trust_config: trustConfig === true,
      });
      const merged = merge_flags(resume.raw_config, output);
      // config.json records the prompt and the criteria as the first round
      // read them, any `@file` already read, so they are taken as words here:
      // reading them again would turn a protocol run's "@team" into a file,
      // or a file's text that opens with "@" into another file.
      const config = resolve_config(merged, {
        run_id: resume.run_id,
        started_at: resume.started_at,
        state_dir,
        literal_text: true,
      });
      if (!rounds_remain(config, resume.state)) {
        // A full run counts its rounds from the seed it last started from,
        // and may have a restart to take first.
        throw config_error(
          full_run(config)
            ? `run already completed its rounds: ${String(resume.iterations_completed)} iteration(s), at ` +
                `${String(config.max_iterations)} a seed${resume.state.restart === null ? '' : ', with its restart taken'}. ` +
                'There is nothing left to resume; start a new run'
            : `run already completed ${String(resume.iterations_completed)} of ${String(config.max_iterations)} iterations`,
        );
      }
      const renderer = make_renderer(config);
      const role = hidden_host_role(process.env);
      if (role === 'seat') {
        exit_code = await run_tests_seat(config, { renderer });
        return;
      }
      if (role === 'builder') refuse_share_in_container(resume.state);
      warn_api_key_meter(config, renderer);
      warn_unsandboxed_builder(config, renderer);
      warn_flat_ladder(config, renderer);
      if (resume.config_signed === false) warn_trusted_config(config, renderer);
      renderer.info(
        `resuming run ${run_id} at iteration ${String(resume.iterations_completed + 1)}`,
      );
      const result = await run_volley(config, { renderer, caller: 'cli' }, resume.state);
      exit_code = emit_result(config, result, renderer);
    });

  cli
    .command('contain', 'Run volley in its container with the hidden tests held on the host: the args after -- are the run\'s')
    .option('--mount <dir>', 'The host folder bound at /workspace in every container (required)')
    .option('--image <tag>', `The sandbox image (default: ${DEFAULT_SANDBOX_IMAGE})`)
    .option('--network <posture>', 'none | allowlist: the builder and seat containers\' egress; a hidden test\'s has none (default: allowlist)')
    .option('--model-host <host>', `The host the containers' model clients cross to under allowlist (default: ${HOST_GATEWAY_HOST})`)
    .option('--store-volume <name>', `The pnpm store's named volume in the builder's container, or none (default: ${SANDBOX_STORE_VOLUME})`)
    .option('--state-dir <path>', STATE_DIR_HELP)
    .option('--run-id <id>', "The run's id (default: contain-<timestamp>)")
    .action(async (flags: ContainFlags) => {
      if (flags.mount === undefined) throw config_error('volley contain needs --mount, the host folder bound at /workspace');
      const options = host_half_options({
        mount: flags.mount,
        image: flags.image ?? DEFAULT_SANDBOX_IMAGE,
        state_root: flags.stateDir === undefined ? default_state_root(process.env) : resolve(flags.stateDir),
        run_id: not_a_bare_number('--run-id', flags.runId),
        volley_args: (flags['--'] ?? []).map(String),
        network: flags.network,
        model_host: flags.modelHost,
        store_volume: flags.storeVolume,
      });
      exit_code = await run_host_half(options);
    });

  cli
    .command('hidden-test', 'Internal: inside the container volley contain starts for one hidden test, run it over a copy of the build')
    .action(async () => {
      exit_code = await run_hidden_test_inside(process.env);
    });

  const critique_command = cli
    .command('critique', 'Check and critique a change already made, once, with no builder')
    .option('--workspace <path>', 'The repository whose change is reviewed', { default: '.' })
    .option('--baseline <rev>', 'Review everything that differs from this revision, committed or not (default: HEAD)')
    .option('--criteria <criteria>', 'Acceptance criteria (string or @file)')
    .option('--prompt <prompt>', 'The task the change answers, recorded with the run; the critic judges against --criteria')
    .option('--check <check>', `auto | none | shell command (default: ${DEFAULT_CHECK})`);
  with_critic_options(critique_command)
    .option('--critic <critic>', 'reviewer | optimizer | researcher | path to prompt file')
    .option('--lean-seats', 'Run the critic in a smaller Claude Code session, claude_cli only (default: off)')
    .option('--gate-paths <globs>', 'Comma-separated globs naming the gate (tests, fixtures, check config); replaces the defaults')
    .option('--state-dir <path>', STATE_DIR_HELP)
    .option('--run-id <id>', "The run's id, naming its state directory (default: a fresh UUID)")
    .option('--dry-run', 'Validate config and the baseline, run checkride doctor, and probe the critic seat, then exit')
    .option('--json', 'Machine mode: final summary JSON on stdout, no streaming')
    .option('--verbose', 'Show full tool inputs/outputs (truncated at 4000 chars)')
    .option('--quiet', 'Only phase transitions, cost updates, and the final summary')
    .option('--no-thinking', 'Hide reasoning chunks (still recorded in the trajectory)');
  for (const refused of CRITIQUE_REFUSED_OPTIONS) {
    critique_command.option(refused, 'Refused: a critique runs no builder and no loop');
  }
  critique_command.action(async (flags: CliFlags) => {
    if (flags.config !== undefined) {
      throw config_error(
        "volley critique refuses --config: a run's config file sets a builder; pass the critique's settings as flags",
      );
    }
    const run_id = not_a_bare_number('--run-id', flags.runId);
    const baseline = not_a_bare_number('--baseline', flags.baseline);
    const merged = merge_flags({} as VolleyConfig, flags);
    const config = resolve_config(merged, {
      mode: 'critique',
      ...(run_id !== undefined ? { run_id } : {}),
    });
    const renderer = make_renderer(config);
    warn_api_key_meter(config, renderer);
    if (merged.dry_run === true) {
      report_baseline(config, renderer, baseline);
      exit_code = await preflight(config, renderer, process.env);
      return;
    }
    const result = await run_critique(config, {
      renderer,
      ...(baseline !== undefined ? { baseline } : {}),
    });
    exit_code = emit_result(config, result, renderer);
  });

  cli
    .command('ledger [...words]', 'The real-use ledger of full runs: list them and the false-pass count, `ledger mark <run-id> right|wrong [--look worth|wasted|none] [--lesson <text>]`, or `ledger lessons [--filed <run-id>]`')
    .option('--state-dir <path>', 'State root the runs were started under (default: $XDG_STATE_HOME/volley, else ~/.local/state/volley)')
    .option('--under <dir>', "In place of --state-dir, a directory of runs that each have a state root of their own, as runciter's runs do: every ledger.jsonl within three levels of it is read as one ledger, no link followed, and a mark goes to the ledger that holds the run")
    .option('--force', 'With mark, mark a run already marked, the new mark winning')
    .option('--look <look>', 'With mark, whether a person looked at the run: worth (looked, and it was worth it) | wasted (looked, and it was not) | none (did not look)')
    .option('--json', 'Machine mode: the ledger, or the mark, as JSON on stdout')
    .option('--lesson <text>', 'With mark, what the run got wrong, kept with the mark for its project: `volley ledger lessons` prints it as a proposed item')
    .option('--filed <run-id>', "With lessons, record that a run's lesson is filed in its project, which takes it off the list")
    .action((words: string[], flags: CliFlags & { force?: boolean; look?: string; lesson?: string; filed?: string; under?: string }) => {
      if (flags.under !== undefined && flags.stateDir !== undefined) {
        throw config_error('volley ledger takes --state-dir, one state root, or --under, a directory of them, not both');
      }
      const where: LedgerPlace =
        flags.under !== undefined
          ? { under: String(flags.under) }
          : { root: flags.stateDir === undefined ? default_state_root(process.env) : resolve(flags.stateDir) };
      exit_code = ledger_command(where, words, {
        force: flags.force === true,
        json: flags.json === true,
        ...(flags.look !== undefined ? { look: String(flags.look) } : {}),
        ...(flags.lesson !== undefined ? { lesson: String(flags.lesson) } : {}),
        ...(flags.filed !== undefined ? { filed: String(flags.filed) } : {}),
      });
    });

  const verify_command = cli
    .command('verify', 'Draft a contract and verify a build already made against it, once, with no builder')
    .option('--workspace <path>', 'The build to verify', { default: '.' })
    .option('--baseline <rev>', 'The revision before the build: the contract seat reads a throwaway checkout of it, and the change is measured from it (required unless --contract is given)')
    .option('--prompt <prompt>', 'The goal the build is for (string or @file)')
    .option('--contract <file>', "A contract to verify against, in keyframes form (a verify's own contract.md), in place of the contract seat")
    .option('--check <check>', `auto | none | shell command (default: ${DEFAULT_CHECK})`);
  with_critic_options(verify_command)
    .option('--contract-model <model>', "The contract seat's model, on the critic's provider (default: the critic's)")
    .option('--verifier-model <model>', "The verifier's model, on the critic's provider (default: the critic's)")
    .option('--verifier-allow-host <host>', "A LAN host (a private or link-local IP, or a .local name) a claude_cli verifier's shell may reach, beside the run's seat URLs; repeat it or separate with commas (default: none)")
    .option('--lean-seats', 'Run the contract seat in a smaller Claude Code session, claude_cli only (default: off)')
    .option('--probe', 'A prober beside the verifier: a second fresh session, told to break the build against the goal\'s own words and never shown the contract; each finding it shows by a command is re-run by the harness (default: off)')
    .option('--allow-unsandboxed-builder', "Permit a verifier other than claude_cli to run the build's code without a sandbox (real host bash)")
    .option('--gate-paths <globs>', 'Comma-separated globs naming the gate (tests, fixtures, check config); replaces the defaults')
    .option('--state-dir <path>', STATE_DIR_HELP)
    .option('--run-id <id>', "The run's id, naming its state directory (default: a fresh UUID)")
    .option('--dry-run', 'Validate config, the baseline and the contract, run checkride doctor, and probe the seats, then exit')
    .option('--json', "Machine mode: the summary JSON with the verdict on stdout, no streaming")
    .option('--verbose', 'Show full tool inputs/outputs (truncated at 4000 chars)')
    .option('--quiet', 'Only phase transitions, cost updates, and the final summary')
    .option('--no-thinking', 'Hide reasoning chunks (still recorded in the trajectory)');
  for (const refused of VERIFY_REFUSED_OPTIONS) {
    verify_command.option(refused, 'Refused: a verify runs no builder, no loop and no critic');
  }
  verify_command.action(async (flags: CliFlags) => {
    if (flags.config !== undefined) {
      throw config_error(
        "volley verify refuses --config: a run's config file sets a builder; pass the verify's settings as flags",
      );
    }
    const run_id = not_a_bare_number('--run-id', flags.runId);
    const baseline = not_a_bare_number('--baseline', flags.baseline);
    // Read before the config resolves, so a bad file fails before anything else.
    const contract = flags.contract !== undefined ? load_contract_file(String(flags.contract)) : undefined;
    const merged = merge_flags({} as VolleyConfig, flags);
    const config = resolve_config(merged, {
      mode: 'verify',
      ...(run_id !== undefined ? { run_id } : {}),
    });
    if (contract === undefined && baseline === undefined) {
      throw config_error(
        'volley verify needs --baseline, the revision before the build, for the contract seat to read; ' +
          'or --contract, a contract to verify against',
      );
    }
    const renderer = make_renderer(config);
    warn_api_key_meter(config, renderer);
    if (merged.dry_run === true) {
      report_baseline(config, renderer, baseline);
      renderer.info(
        contract === undefined
          ? 'contract: the contract seat drafts it from the goal and a checkout of the baseline'
          : `contract: given, ${String(contract.items.length)} item(s); no contract seat`,
      );
      exit_code = await preflight(config, renderer, process.env);
      return;
    }
    const result = await run_verify(config, {
      renderer,
      ...(baseline !== undefined ? { baseline } : {}),
      ...(contract !== undefined ? { contract } : {}),
    });
    exit_code = emit_result(config, result, renderer);
  });

  cli
    .command('calibrate', "Measure a local builder's model server (ollama only): how fast it reads and writes and how long a session it resumes, then suggest the settings a run should take")
    .option('--model <id>', 'The model to calibrate')
    .option('--url <url>', "The Ollama server's base URL (default: VOLLEY_OLLAMA_URL, else http://localhost:11434)")
    .option('--workspace <path>', 'Where the text the session is filled with comes from', { default: '.' })
    .option('--step <tokens>', 'Tokens each turn adds to the session (default: 8000)')
    .option('--max-tokens <tokens>', 'The session depth to stop at (default: 80000)')
    .option('--budget <minutes>', 'Minutes after which no further turn starts (default: 45)')
    .option('--state-dir <path>', 'State root the calibration is kept under, and the last one read from (default: $XDG_STATE_HOME/volley, else ~/.local/state/volley)')
    .option('--json', 'Machine mode: the calibration and its suggestions as JSON on stdout')
    .action(async (flags: CliFlags & { model?: string; step?: string; maxTokens?: string; budget?: string; url?: string }) => {
      if (flags.model === undefined) {
        throw config_error('volley calibrate requires --model <id>, the model on the Ollama server to measure');
      }
      const whole = (name: string, value: string | undefined, fallback: number): number => {
        if (value === undefined) return fallback;
        const parsed = Number(value);
        if (!Number.isInteger(parsed) || parsed <= 0) {
          throw config_error(`volley calibrate: ${name} takes a whole number above 0, got '${value}'`);
        }
        return parsed;
      };
      const base_url = seat_base_url('ollama', flags.url ?? null, process.env);
      const state_root = flags.stateDir === undefined ? default_state_root(process.env) : resolve(flags.stateDir);
      const path = calibration_path(state_root, base_url, String(flags.model));
      const previous = read_calibration(path);
      // A deep turn reads for minutes before its first token.
      allow_slow_first_token();
      if (flags.json !== true) {
        process.stderr.write(`calibrating ${String(flags.model)} at ${base_url}: each line is one turn of a growing session\n`);
      }
      const calibration = await calibrate({
        base_url,
        model: String(flags.model),
        workspace: resolve(String(flags.workspace ?? '.')),
        step_tokens: whole('--step', flags.step, 8000),
        max_tokens: whole('--max-tokens', flags.maxTokens, 80_000),
        budget_minutes: whole('--budget', flags.budget, 45),
        ...(flags.json === true ? {} : { on_turn: (turn) => process.stderr.write(`${render_turn(turn)}\n`) }),
      });
      write_calibration(path, calibration);
      if (flags.json === true) {
        process.stdout.write(`${JSON.stringify({ calibration, suggestions: suggest(calibration), previous, path }, null, 2)}\n`);
      } else {
        process.stderr.write(`\n${render_report(calibration, previous)}\nkept at ${path}\n`);
      }
    });

  cli
    .command('matrix', 'Sweep builder×critic model combos, or named arms, serially over one config')
    .option('--config <path>', 'Base VolleyConfig (TS/JS): the task, workspace, providers, and caps held fixed')
    .option('--builders <models>', 'Comma-separated builder models to sweep')
    .option('--critics <models>', 'Comma-separated critic models to sweep')
    .option('--arms <file>', 'A JSON file of named arms, each a partial config laid over the base, swept beside or instead of --builders and --critics')
    .option('--shard <i/n>', 'Run every nth run of the sweep, starting at the ith, so several workspace clones share one sweep')
    .option('--workspace <path>', 'Override the base config workspace')
    .option('--repeat <n>', 'Attempts per seat (default: 1); a pass rate needs more than one')
    .option('--json', 'Machine mode: aggregate JSON on stdout, no table')
    .option('--verbose', 'Show full builder/critic streams per combo')
    .option('--quiet', 'Per-combo phase transitions and the final table only')
    .action(async (flags: MatrixFlags) => {
      if (flags.config === undefined) {
        throw config_error('volley matrix requires --config <path> (the base task to sweep)');
      }
      // The arms file, the shard and the lists are read and checked before
      // the config loads or anything resolves [P1 (fail-before-spend)].
      const arms = flags.arms !== undefined ? load_arms_file(String(flags.arms)) : undefined;
      const shard = parse_shard(flags.shard);
      const { builders, critics } = parse_sweep_models(flags.builders, flags.critics, arms !== undefined);
      const repeat = parse_repeat(flags.repeat);
      const base = await load_config_file(flags.config);
      const merged = merge_flags(base, {
        ...(flags.workspace !== undefined ? { workspace: flags.workspace } : {}),
        ...(flags.json === true ? { json: true } : {}),
        ...(flags.verbose === true ? { verbose: true } : {}),
        ...(flags.quiet === true ? { quiet: true } : {}),
      });
      // Resolve once with the forced throw-away worktree to validate the
      // git repo, providers, and task up front — before any combo spends — and to
      // build the renderer and locate the workspace-level `.volley-matrix/`
      // output. Matches what `default_run_combo` resolves per seat.
      const base_config = resolve_config({ ...merged, worktree: true, discard_worktree: true });
      const renderer = make_renderer(base_config, '<run id>');
      refuse_model_ladder_sweep(base_config, builders);
      // An arm can turn on what the base did not (an unsandboxed builder, a
      // flat ladder), so each arm is warned about on its own resolved config;
      // a warning the base already gave is not repeated. The base is warned
      // about first, through the same filter.
      const given = new Set<string>();
      const once = (text: string): void => {
        if (given.has(text)) return;
        given.add(text);
        renderer.warn(text);
      };
      const arm_renderer: Renderer = { ...renderer, warn: once };
      for (const check of [warn_api_key_meter, warn_unsandboxed_builder, warn_flat_ladder]) {
        check(base_config, arm_renderer);
      }
      const outcome = await run_matrix({
        base: merged,
        builders,
        critics,
        matrix_dir: join(base_config.workspace, '.volley-matrix'),
        // Where finished runs are found and, with arms or a holdout, where the
        // results go: out of reach of a seat's shell.
        state_root: base_config.state_dir ?? default_state_root(process.env),
        renderer,
        repeat,
        ...(arms !== undefined ? { arms, arms_path: resolve(String(flags.arms)) } : {}),
        ...(arms !== undefined
          ? {
              on_arm_resolved: (_arm: string, config: VolleyConfig): void => {
                const resolved = resolve_config({ ...config, worktree: true, discard_worktree: true });
                for (const check of [warn_api_key_meter, warn_unsandboxed_builder, warn_flat_ladder]) {
                  check(resolved, arm_renderer);
                }
              },
            }
          : {}),
        ...(shard !== null ? { shard } : {}),
      });
      if (base_config.json) {
        process.stdout.write(`${JSON.stringify(outcome.document, null, 2)}\n`);
      }
      exit_code = outcome.ok ? EXIT_SUCCESS : EXIT_MATRIX_INCOMPLETE;
    });

  // `--worktree`, `--git`, and `--json` are declared only so they can be
  // refused with a reason; cac would answer an undeclared one with a bare
  // "Unknown option".
  const acp_command = cli.command('acp', 'Serve volley to an editor as an ACP agent over stdio');
  with_seat_options(acp_command, true)
    .option('--critic <critic>', 'reviewer | optimizer | researcher | path to prompt file')
    .option('--tester <on|off>', 'Retired: refused. --verify always writes a failing test for each contract item instead')
    .option('--check <check>', `auto | none | shell command (default: ${DEFAULT_CHECK})`)
    .option('--verify <mode>', "always: each prompt is a full run, its builder's and verifier's commands asking first and run with the state root out of reach; never: today's turn (default: never)")
    .option('--verify-provider <name>', "With --verify always, the contract, tester, verifier and review seats' provider, never claude_cli here (default: --critic-provider's)")
    .option('--verify-url <url>', "With --verify always, those seats' server URL (default: --critic-url's)")
    .option('--verify-model <model>', "With --verify always, those seats' model (default: --critic-model's)")
    .option('--hidden-share <share>', 'With --verify always, the share of the accepted tests kept hidden, 0 to 1 (default: a third)')
    .option('--max-iterations <n>', `Iteration cap per prompt (default: ${String(ACP_MAX_ITERATIONS)})`)
    .option('--max-cost-usd <usd>', 'Hard USD ceiling per prompt, enforced in the loop guard')
    .option('--state-dir <path>', STATE_DIR_HELP)
    .option('--worktree', 'Refused: a sibling worktree sits outside the project the editor has open')
    .option('--git', 'Refused: phase commits would bypass the permission prompts')
    .option('--json', 'Refused: stdout carries the protocol')
    .action(async (flags: CliFlags) => {
      const base = acp_base_config(merge_flags({} as VolleyConfig, flags));
      await serve_acp(acp_serve_config(base, { version: package_version() }));
    });

  cli.help();
  cli.version(package_version());

  try {
    cli.parse(argv, { run: false });
    await cli.runMatchedCommand();
  } catch (err) {
    return report_error(err);
  }
  return exit_code;
}

// Guard the entry so importing this module (e.g. from tests, to exercise the
// exported warn helpers) does not run the CLI. `import.meta.main` is true only
// when this file is the process entry point (symlink-safe; Node ≥ 24).
if (import.meta.main) {
  const code = await main(process.argv);
  process.exitCode = code;
}
