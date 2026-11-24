/**
 * `--dry-run` preflight: prove a run can
 * proceed *before any model spend*. It always renders the resolved config and,
 * when checkride is the resolved check, runs `checkride doctor`. Under
 * `--worktree` it also predicts what a successful run will do with its effects
 * (`report_worktree_fate`) — integrate, salvage onto the run branch, or
 * discard — so no fate arrives as a surprise at teardown.
 *
 * For a containment-requiring tool-loop builder (local or `openrouter`) — run
 * from *inside* its container — it additionally checks the two things that
 * contained build needs: the toolchain is present and the worktree is
 * creatable. Any containment check failing exits 5 (`EXIT_CONFIG_ERROR`).
 *
 * Every seat on a URL-taking provider then gets its model endpoint probed: each
 * seat's own resolved base URL (`seat_base_url`, which crosses a loopback
 * authority to the gateway when `VOLLEY_MODEL_HOST` is set — engine.ts), one
 * probe when both seats share a server. An unreachable endpoint exits 5 too.
 *
 * The all-Claude path runs *none* of the containment checks or probes — it
 * never requires Docker or a model server — so they never contribute an exit 5
 * on that path.
 *
 * A `claude_cli` seat gets one read of `claude --version`, which only ever
 * warns: below the version that enforces the settings blocks keeping the seat's
 * file tools in the build root, the dry run says what goes unenforced.
 *
 * A *local critic* additionally gets the critic-seat canary: one tiny $0
 * generate through the real critic tool wiring, run
 * whatever the builder provider is. A degradable failure warns and predicts
 * `critic_degraded`; only a would-fail-even-degraded combo (endpoint down,
 * model missing) exits 5. The `claude_cli` and `openrouter` critic paths never
 * run it: a canary that costs nothing on a local model costs money there.
 * Under `--critic none` the critic's seat is never called, so it gets no
 * endpoint probe and no canary, and the dry run says the check alone gates.
 *
 * With `--critic-prefilter`, the prefilter seat is named with its effort, and
 * on a local critic provider it gets the critic's canary on its own model,
 * which predicts its degradation as it does the critic's.
 *
 * With `--lean-seats`, the dry run names the read-mostly seats that will run
 * in the lean Claude Code session: the critic, and the prefilter and the
 * tester when they are on.
 *
 * With `--tester on`, the tester seat is named, and a local tester gets a
 * canary of its own: one $0 call with its model and system prompt that must
 * make a read, through read tools only, so a dry run writes nothing. It has no
 * fallback to predict, so a failure exits 5.
 *
 * The probes are injectable so the exit-code contract is unit-testable without
 * a daemon, a git repo, or a live model endpoint.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { capture_baseline } from './changes.js';
import {
  claude_sandbox_refusal,
  format_version,
  LINUX_SANDBOX_TOOLS,
  MIN_CLAUDE_READ_BLOCK,
  MIN_CLAUDE_WRITE_BLOCK,
  parse_claude_version,
  uses_claude_cli,
  version_below,
} from './claude_cli_permissions.js';
import { builder_rungs, ignores_effort, ladder_rung_text } from './config.js';
import { detect_containment } from './containment.js';
import { critic_off, full_run } from './loop_state.js';
import { contract_model } from './contract/run.js';
import { critic_canary, critic_seat_model } from './critic/run.js';
import type { CriticSeatKind } from './critic/run.js';
import { tester_canary, tester_model } from './tester/run.js';
import { writable_gate_patterns } from './tester/tools.js';
import { verifier_model, verifier_network } from './verifier/run.js';
import {
  command_env,
  create_volley_engine,
  seat_base_url,
  takes_seat_url,
  verifier_network_allowlist,
} from './engine.js';
import type { Engine } from './engine.js';
import { EXIT_CONFIG_ERROR, EXIT_SUCCESS } from './exit_codes.js';
import { escaped } from './render/format.js';
import type { Renderer } from './render/renderer.js';
import type { BuilderProvider, CriticProvider, ResolvedConfig } from './types.js';
import { run_state_dir } from './workspace.js';
import { build_root, report_worktree_fate } from './worktree.js';

/** Executables the in-container builder shells out to (checkride/pnpm invoke
 * node; git drives the worktree). Their presence proves the sandbox image
 * carries the toolchain (Dockerfile). */
const REQUIRED_TOOLCHAIN: ReadonlyArray<string> = ['node', 'pnpm', 'git'];

/** A short cap on the endpoint probe so a wrong/unreachable host fails fast
 * rather than hanging the preflight before the loop even starts. */
const ENDPOINT_PROBE_TIMEOUT_MS = 3000;

const CLAUDE_VERSION_TIMEOUT_MS = 10_000;

/** Builders that drive their model through volley's own tool loop, local or
 * hosted, so the containment preflight applies. `claude_cli` never does. */
export function is_tool_loop_builder(
  provider: BuilderProvider,
): provider is 'ollama' | 'lmstudio' | 'openrouter' {
  return provider !== 'claude_cli';
}

/** Critics that run a local model through volley's own tool wiring, so the
 * critic-seat canary applies. `claude_cli` never does: that path is
 * proven and its calls cost real money. Nor does `openrouter`, whose calls cost
 * money too. */
export function is_local_critic(
  provider: CriticProvider,
): provider is 'ollama' | 'lmstudio' {
  return provider === 'ollama' || provider === 'lmstudio';
}

/** One model server a seat (or both seats) will reach, and who reaches it. */
type SeatEndpoint = { seats: string; url: string };

/** The model endpoint each seat on a URL-taking provider will hit, resolved by
 * the same `seat_base_url` the run uses, so the preflight probes exactly what
 * the run will hit. Two seats on one server are merged into one endpoint, so
 * a shared server is probed once. */
function seat_endpoints(
  config: ResolvedConfig,
  env: Record<string, string | undefined>,
): SeatEndpoint[] {
  const builder = takes_seat_url(config.builder_provider)
    ? seat_base_url(config.builder_provider, config.builder_url, env)
    : null;
  // Under `--critic none` the critic's seat is never called, so nothing of it
  // is probed, unless the full run seats its contract writer, tester and
  // verifier there.
  const critic =
    (!critic_off(config) || full_run(config)) && takes_seat_url(config.critic_provider)
      ? seat_base_url(config.critic_provider, config.critic_url, env)
      : null;
  // The prefilter and the tester sit on the critic's server.
  const on_critic = [
    'critic',
    ...(config.critic_prefilter !== null ? ['prefilter'] : []),
    ...(config.tester ? ['tester'] : []),
  ];
  const critic_seats = seat_list(on_critic);
  if (builder !== null && builder === critic) {
    return [{ seats: seat_list(['builder', ...on_critic]), url: builder }];
  }
  return [
    ...(builder === null ? [] : [{ seats: 'builder', url: builder }]),
    ...(critic === null ? [] : [{ seats: critic_seats, url: critic }]),
  ];
}

/** Seats named as a list: `a`, `a and b`, `a, b and c`. */
function seat_list(seats: ReadonlyArray<string>): string {
  if (seats.length <= 1) return seats.join('');
  return `${seats.slice(0, -1).join(', ')} and ${seats.at(-1) ?? ''}`;
}

/** Probe each seat's model endpoint before any spend. False, after naming the
 * seat and the URL, when one is unreachable. */
async function probe_seat_endpoints(
  config: ResolvedConfig,
  renderer: Renderer,
  env: Record<string, string | undefined>,
  reachable: (url: string) => Promise<boolean>,
): Promise<boolean> {
  for (const { seats, url } of seat_endpoints(config, env)) {
    if (!(await reachable(url))) {
      renderer.error(`preflight: ${seats} model endpoint unreachable: ${url}`);
      return false;
    }
    renderer.info(`${seats} model endpoint: reachable (${url})`);
  }
  return true;
}

/** Which required executables are not runnable on the current PATH. */
function toolchain_missing(tools: ReadonlyArray<string> = REQUIRED_TOOLCHAIN): string[] {
  return tools.filter((tool) => {
    const result = spawnSync(tool, ['--version'], { env: command_env(process.env), stdio: 'ignore' });
    return result.error !== undefined || result.status !== 0;
  });
}

/** Non-destructive check that a git worktree could be created here: git runs and
 * `workspace` is a git work tree. Does not create anything (create/rotate is the
 * run's job — worktree.ts). */
function worktree_creatable(workspace: string): { ok: boolean; detail: string } {
  const repo = resolve(workspace);
  const version = spawnSync('git', ['--version'], { env: command_env(process.env), stdio: 'ignore' });
  if (version.error !== undefined || version.status !== 0) {
    return { ok: false, detail: 'git is not available' };
  }
  if (!existsSync(resolve(repo, '.git'))) {
    return { ok: false, detail: `${repo} is not a git repository` };
  }
  const inside = spawnSync('git', ['-C', repo, 'rev-parse', '--is-inside-work-tree'], {
    env: command_env(process.env),
    encoding: 'utf8',
  });
  if (inside.status !== 0 || (inside.stdout ?? '').trim() !== 'true') {
    return { ok: false, detail: `${repo} is not a git work tree` };
  }
  return { ok: true, detail: repo };
}

/** What `claude --version` printed, from the binary the run will spawn, or
 * null when it didn't run. */
function claude_version(env: Record<string, string | undefined>): string | null {
  const binary = env['VOLLEY_CLAUDE_BIN'];
  const result = spawnSync(
    binary !== undefined && binary.length > 0 ? binary : 'claude',
    ['--version'],
    { env: command_env(process.env), encoding: 'utf8', timeout: CLAUDE_VERSION_TIMEOUT_MS },
  );
  if (result.error !== undefined || result.status !== 0) return null;
  return result.stdout;
}

/** Which of `tools` the shell finds no command for on the current PATH. */
function commands_missing(tools: ReadonlyArray<string>): string[] {
  return tools.filter((tool) => {
    const result = spawnSync('sh', ['-c', 'command -v "$1"', 'sh', tool], {
      env: command_env(process.env),
      stdio: 'ignore',
    });
    return result.error !== undefined || result.status !== 0;
  });
}

/** What a `claude_cli` verifier's shell may reach under Claude Code's
 * sandbox (D53 (verifier-lan-only)): localhost on macOS, and the LAN hosts
 * of its allowlist. */
export function verifier_reach_line(
  config: ResolvedConfig,
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform,
): string {
  const hosts = verifier_network_allowlist(verifier_network(config), env);
  const local = platform === 'darwin' ? 'localhost (any port)' : "its own commands' localhost";
  return `verifier network: ${local}${hosts.length > 0 ? `, ${hosts.join(', ')}` : ''}; no other host`;
}

/** What `verifier_sandbox_refusal` reads the machine through; each defaults
 * to the real probe. */
export type SandboxProbes = {
  claude_version?: (env: Record<string, string | undefined>) => string | null;
  commands_missing?: (tools: ReadonlyArray<string>) => string[];
  platform?: NodeJS.Platform;
};

/**
 * Why a `claude_cli` verifier can't run on this machine, or null when it
 * can: the facts `claude_sandbox_refusal` judges, read here. A command that
 * seats a verifier refuses on a reason before any model call (P1), since the
 * seat has no other confinement on the host (D28 (verifier-claude-sandbox)
 * in `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`).
 * A verifier on any other provider is held by volley's own container, so it
 * is never refused here.
 */
export function verifier_sandbox_refusal(
  critic_provider: CriticProvider,
  env: Record<string, string | undefined>,
  probes: SandboxProbes = {},
): string | null {
  if (critic_provider !== 'claude_cli') return null;
  const platform = probes.platform ?? process.platform;
  const printed = (probes.claude_version ?? claude_version)(env);
  return claude_sandbox_refusal({
    platform,
    version: printed === null ? null : parse_claude_version(printed),
    missing_tools:
      platform === 'linux' ? (probes.commands_missing ?? commands_missing)(LINUX_SANDBOX_TOOLS) : [],
  });
}

/** Name the Claude Code version a `claude_cli` seat runs on, and warn when it
 * is too old to enforce the blocks that keep the seat's file tools in the
 * build root. Never fails the dry run. */
function report_claude_cli(
  config: ResolvedConfig,
  renderer: Renderer,
  env: Record<string, string | undefined>,
  probe: (env: Record<string, string | undefined>) => string | null,
): void {
  if (!uses_claude_cli(config)) return;
  const printed = probe(env);
  const version = printed === null ? null : parse_claude_version(printed);
  if (version === null) {
    renderer.warn(
      'claude: could not read the Claude Code version (`claude --version`), so whether it keeps ' +
        "a claude_cli seat's file tools in the build root is unknown",
    );
    return;
  }
  renderer.info(`claude: ${format_version(version)}`);
  if (version_below(version, MIN_CLAUDE_WRITE_BLOCK)) {
    renderer.warn(
      `claude: Claude Code ${format_version(version)} ignores the block on writes outside the build ` +
        `root (needs ${format_version(MIN_CLAUDE_WRITE_BLOCK)}). Edit(/**) still keeps a builder's ` +
        'edits there under acceptEdits, but not under bypassPermissions.',
    );
  }
  if (version_below(version, MIN_CLAUDE_READ_BLOCK)) {
    renderer.warn(
      `claude: Claude Code ${format_version(version)} ignores the block on reads outside the build ` +
        `root (needs ${format_version(MIN_CLAUDE_READ_BLOCK)}).`,
    );
  }
}

/** Reachability probe: any HTTP response (even a 404) proves the TCP connect
 * landed; a thrown error (connection refused, DNS failure, timeout) means the
 * endpoint is unreachable. */
async function endpoint_reachable(
  url: string,
  timeout_ms: number = ENDPOINT_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  try {
    await fetch(url, { method: 'GET', signal: AbortSignal.timeout(timeout_ms) });
    return true;
  } catch {
    return false;
  }
}

/** Injectable probes so the exit-code contract is testable without a daemon,
 * git, or a live endpoint; each defaults to the real implementation above.
 * `canary_engine` fakes the *engine*, not the canary, so the tests exercise the
 * real two-rung classification in `critic_canary`. */
export type PreflightProbes = {
  toolchain_missing?: (tools?: ReadonlyArray<string>) => string[];
  worktree_creatable?: (workspace: string) => { ok: boolean; detail: string };
  endpoint_reachable?: (url: string) => Promise<boolean>;
  checkride_doctor?: (workspace: string) => boolean;
  claude_version?: (env: Record<string, string | undefined>) => string | null;
  canary_engine?: (
    config: ResolvedConfig,
    env: Record<string, string | undefined>,
  ) => Engine;
  /** What a verify's `claude_cli` verifier's sandbox is judged by. */
  sandbox?: SandboxProbes;
};

/** The canary drives the same engine construction the run itself uses, with the
 * critic role's provider wired in at the critic seat's URL; consulted only after
 * `is_local_critic` says the canary applies, so the claude_cli critic path never
 * builds an engine. */
function default_canary_engine(
  config: ResolvedConfig,
  env: Record<string, string | undefined>,
): Engine {
  return create_volley_engine({
    workspace: config.workspace,
    critic_provider: config.critic_provider,
    critic_url: config.critic_url,
    env,
  });
}

/** A seat's info line: its model and provider, and the endpoint a seat on a
 * URL-taking provider will reach. */
function seat_line(
  seat: 'builder' | 'critic' | 'tester' | 'prefilter' | 'contract' | 'verifier',
  model: string,
  provider: BuilderProvider | CriticProvider,
  url: string | null,
  env: Record<string, string | undefined>,
): string {
  const endpoint = takes_seat_url(provider)
    ? `, endpoint: ${seat_base_url(provider, url, env)}`
    : '';
  return `${seat} model: ${model} (provider: ${provider}${endpoint})`;
}

/** The builder's ladder, one line a rung, when the run set one: each rung as
 * `--ladder` names it, with the model and effort it runs at, so a rung's model
 * is named where the builder's is. Every rung is on the builder's provider and
 * endpoint, which the builder's line names and the endpoint probe reaches.
 * A resumed run's rungs come from its config.json, so their text is escaped. */
function report_ladder(config: ResolvedConfig, renderer: Renderer): void {
  const rungs = builder_rungs(config);
  if (rungs === null) return;
  const ignored = ignores_effort(config.builder_provider) ? ', ignored on this provider' : '';
  for (const [index, rung] of rungs.entries()) {
    const effort = rung.effort === null ? "the provider's" : `${rung.effort}${ignored}`;
    const top = index === rungs.length - 1 ? '; the top rung, repeating' : '';
    renderer.info(
      `builder rung ${String(index + 1)}: ${escaped(ladder_rung_text(rung))} ` +
        `(model: ${rung.model === null ? config.builder_model : escaped(rung.model)}, effort: ${effort}${top})`,
    );
  }
}

/**
 * What this run will do about a builder that edits its own gate, said before any
 * spend — the same predict-then-warn shape as the worktree fate and the
 * critic-seat canary.
 *
 * The warning that earns its place here: `--fail-on-gate-edit` outside a git
 * repository is a refusal that cannot fire. Change detection needs a baseline to
 * diff against, so a non-git workspace silently reports nothing — and an
 * operator who asked for the refusal should learn that now, not from a summary
 * whose `gate_edits` is empty for the wrong reason.
 */
function report_gate_posture(config: ResolvedConfig, renderer: Renderer): void {
  const root = build_root(config.workspace, config.worktree);
  const detectable = capture_baseline(root) !== null || existsSync(join(root, '.git'));
  if (config.fail_on_gate_edit && !detectable) {
    renderer.warn(
      '--fail-on-gate-edit is set, but the build root is not a git repository, so there is no ' +
        'baseline to diff against and gate edits cannot be detected. The flag will not fire: ' +
        'run against a git workspace to get the refusal you asked for.',
    );
    return;
  }
  if (config.gate_paths.length === 0) {
    const edits = config.mode === 'run' ? 'builder edits' : 'changes';
    renderer.info(`gate: no gate paths configured; ${edits} to tests and check config are not flagged.`);
    return;
  }
  renderer.info(
    `gate: watching ${String(config.gate_paths.length)} path pattern(s)` +
      (config.fail_on_gate_edit
        ? ' — a builder edit to any of them halts the run (--fail-on-gate-edit, exit 8).'
        : ' — edits are reported to the critic and recorded in the summary, not refused.'),
  );
}

/** The prefilter seat, when one is set: its model and effort on the critic's
 * provider, and what it decides. */
function report_prefilter(
  config: ResolvedConfig,
  renderer: Renderer,
  env: Record<string, string | undefined>,
): void {
  const prefilter = config.critic_prefilter;
  if (prefilter === null) {
    if (config.mode === 'run') renderer.info('prefilter: off');
    return;
  }
  renderer.info(seat_line('prefilter', escaped(prefilter.model), config.critic_provider, config.critic_url, env));
  const ignored = ignores_effort(config.critic_provider) ? ', ignored on this provider' : '';
  renderer.info(
    `prefilter effort: ${prefilter.effort === null ? "the provider's" : `${prefilter.effort}${ignored}`}; ` +
      "after a green check it judges first, under the critic's read-only list: its rejection skips the " +
      'critic, and its approval hands the work to the critic, which decides',
  );
}

/** The tester seat, when it's on: its model and provider (the critic's), and
 * where it may write. */
function report_tester(
  config: ResolvedConfig,
  renderer: Renderer,
  env: Record<string, string | undefined>,
): void {
  if (full_run(config)) {
    // The full run's tester writes one test per contract item in a copy of
    // the seed, and the harness places what it accepts.
    renderer.info(seat_line('tester', tester_model(config), config.critic_provider, config.critic_url, env));
    return;
  }
  if (!config.tester) {
    if (config.mode === 'run') renderer.info('tester: off');
    return;
  }
  renderer.info(
    seat_line('tester', tester_model(config), config.critic_provider, config.critic_url, env),
  );
  renderer.info(
    `tester writes: ${writable_gate_patterns(config.gate_paths).join(', ')} ` +
      '(not package.json, *.config.* or .github/)',
  );
}

/** Under `--lean-seats`, which seats run in the lean session. Resolving the
 * config refused the flag unless the critic is on `claude_cli`, so each seat
 * named here does; the builder's session never changes (C4). Off, it says
 * nothing, so a dry run without the flag reads as it did. */
function report_lean_seats(config: ResolvedConfig, renderer: Renderer): void {
  if (!config.lean_seats) return;
  const seats = [
    'critic',
    ...(config.critic_prefilter !== null ? ['prefilter'] : []),
    ...(config.tester ? ['tester'] : []),
  ];
  renderer.info(
    `lean seats: the ${seat_list(seats)} ${seats.length === 1 ? 'runs' : 'run'} in a smaller Claude Code session (--tools with each ` +
      "seat's list, no MCP servers, volley's prompt as the whole system prompt)" +
      (config.mode === 'run' ? "; the builder's session is unchanged" : ''),
  );
}

/** The local tester's canary, on the engine the critic's uses. False, after
 * naming the seat, when it failed. */
async function probe_tester(
  config: ResolvedConfig,
  renderer: Renderer,
  env: Record<string, string | undefined>,
  probes: PreflightProbes,
): Promise<boolean> {
  const engine = (probes.canary_engine ?? default_canary_engine)(config, env);
  const seat = `model '${tester_model(config)}' in the tester seat (provider: ${config.critic_provider})`;
  try {
    const canary = await tester_canary(engine, config, env);
    if (canary.outcome === 'failed') {
      renderer.error(`preflight: tester canary failed — ${seat}: ${canary.detail}`);
      return false;
    }
    renderer.info(`tester canary: ok (${seat} answered through its read tools)`);
    return true;
  } finally {
    await engine.dispose();
  }
}

/** The critic-seat canary for a local critic or prefilter, on the engine the
 * critic's uses. False, after naming the seat, when even the tool-less pass
 * died; a degradable death warns and predicts the degraded mark. */
async function probe_critic_seat(
  config: ResolvedConfig,
  renderer: Renderer,
  env: Record<string, string | undefined>,
  probes: PreflightProbes,
  kind: CriticSeatKind,
): Promise<boolean> {
  const engine = (probes.canary_engine ?? default_canary_engine)(config, env);
  const seat = `model '${escaped(critic_seat_model(config, kind))}' in the ${kind} seat (provider: ${config.critic_provider})`;
  try {
    const canary = await critic_canary(engine, config, env, kind);
    if (canary.outcome === 'failed') {
      renderer.error(`preflight: ${kind} canary failed — ${seat}: ${canary.detail}`);
      return false;
    }
    if (canary.outcome === 'degraded') {
      renderer.warn(
        `${kind} canary: ${seat} died on the tool-bearing call (${canary.detail}) ` +
          'but survived tool-less; a real run will likely degrade to the ' +
          'tool-less fallback and be marked critic_degraded',
      );
    } else {
      renderer.info(`${kind} canary: ok (${seat} answered through the real tool wiring)`);
    }
    return true;
  } finally {
    await engine.dispose();
  }
}

function run_checkride_doctor(workspace: string): boolean {
  const doctor = spawnSync('pnpm', ['exec', 'checkride', 'doctor'], {
    cwd: workspace,
    env: command_env(process.env),
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  return doctor.error === undefined && doctor.status === 0;
}

/**
 * Run the preflight and return its exit code (`EXIT_SUCCESS` or, on any failure,
 * `EXIT_CONFIG_ERROR` = 5). `env` supplies the endpoint crossing (`VOLLEY_MODEL_HOST`)
 * and matches what the run itself will read.
 */
export async function preflight(
  config: ResolvedConfig,
  renderer: Renderer,
  env: Record<string, string | undefined>,
  probes: PreflightProbes = {},
): Promise<number> {
  const tool_loop_builder = is_tool_loop_builder(config.builder_provider);

  renderer.info(`dry run: config valid (run ${config.run_id})`);
  renderer.info(`workspace: ${config.workspace}`);
  // Each run gets its own directory under the root; a dry run creates none.
  renderer.info(
    config.state_dir === null ? `state: ${run_state_dir(config)}` : `state root: ${config.state_dir}`,
  );
  renderer.info(`check: ${config.check} (resolved: ${config.check_resolved})`);
  if (config.mode === 'critique') {
    renderer.info('builder: none (a critique checks and critiques the change once)');
  } else if (config.mode === 'verify') {
    renderer.info('builder: none (a verify drafts a contract and verifies the build once)');
  } else {
    renderer.info(
      seat_line('builder', config.builder_model, config.builder_provider, config.builder_url, env),
    );
    renderer.info(`builder max steps: ${config.builder_max_steps}`);
    renderer.info(`builder tool calls per turn: ${config.builder_max_tool_calls}`);
    renderer.info(
      `builder output tokens per turn: ${config.builder_max_output_tokens ?? "the provider's limit"}`,
    );
    renderer.info(
      `builder history trim: ${config.builder_trim_history === null ? 'off' : `above ${String(config.builder_trim_history)} estimated tokens`}`,
    );
    report_ladder(config, renderer);
  }
  if (tool_loop_builder) {
    const contained = detect_containment(env);
    renderer.info(
      contained
        ? 'containment: inside the sandbox container (VOLLEY_CONTAINED)'
        : 'containment: uncontained on the host (--allow-unsandboxed-builder)',
    );
    renderer.info(`sandbox image: ${config.sandbox_image}`);
  }
  if (config.mode === 'verify' || full_run(config)) {
    renderer.info(
      seat_line('contract', contract_model(config), config.critic_provider, config.critic_url, env),
    );
    renderer.info(
      seat_line('verifier', verifier_model(config), config.critic_provider, config.critic_url, env),
    );
    if (config.critic_provider === 'claude_cli') renderer.info(verifier_reach_line(config, env));
  } else if (critic_off(config)) {
    renderer.info('critic: none (--critic none: the check alone gates the run, and a green one ends it)');
  } else {
    renderer.info(
      `critic: ${config.critic_preset}${config.critic_prompt_path !== null ? ` (${config.critic_prompt_path})` : ''}`,
    );
    renderer.info(
      seat_line('critic', config.critic_model, config.critic_provider, config.critic_url, env),
    );
  }
  report_prefilter(config, renderer, env);
  report_tester(config, renderer, env);
  report_lean_seats(config, renderer);
  // What a successful run does with its effects, predicted here for any
  // builder provider — the worktree's fate is not a containment concern, and
  // `--worktree` without `--git` must not quietly end in a discarded build.
  report_worktree_fate(config, renderer);
  report_gate_posture(config, renderer);
  report_claude_cli(config, renderer, env, probes.claude_version ?? claude_version);
  if (config.mode === 'verify' || full_run(config)) {
    const refusal = verifier_sandbox_refusal(config.critic_provider, env, {
      ...probes.sandbox,
      ...(probes.claude_version !== undefined ? { claude_version: probes.claude_version } : {}),
    });
    if (refusal !== null) {
      renderer.error(`preflight: the claude_cli verifier can't be held here: ${refusal}`);
      return EXIT_CONFIG_ERROR;
    }
  }

  if (config.check_resolved === 'checkride') {
    const doctor = probes.checkride_doctor ?? run_checkride_doctor;
    if (!doctor(config.workspace)) {
      renderer.error('checkride doctor failed; fix the workspace check pipeline before running');
      return EXIT_CONFIG_ERROR;
    }
    renderer.info('checkride doctor: ok');
  }

  // Containment preflight — tool-loop builder only, so the all-Claude path
  // never reaches an exit 5 from here.
  if (tool_loop_builder) {
    const missing = (probes.toolchain_missing ?? toolchain_missing)(REQUIRED_TOOLCHAIN);
    if (missing.length > 0) {
      renderer.error(`preflight: missing toolchain in the sandbox: ${missing.join(', ')}`);
      return EXIT_CONFIG_ERROR;
    }
    renderer.info(`toolchain: ${REQUIRED_TOOLCHAIN.join(', ')} present`);

    if (config.worktree) {
      const worktree = (probes.worktree_creatable ?? worktree_creatable)(config.workspace);
      if (!worktree.ok) {
        renderer.error(`preflight: worktree not creatable: ${worktree.detail}`);
        return EXIT_CONFIG_ERROR;
      }
      renderer.info(`worktree: creatable (${worktree.detail})`);
    }
  }

  // Each URL-taking seat's own model endpoint, whatever the other seat runs on,
  // so a critic on a second machine is checked as surely as the builder's
  // server. The all-Claude path has no endpoint to probe.
  const reachable = probes.endpoint_reachable ?? endpoint_reachable;
  if (!(await probe_seat_endpoints(config, renderer, env, reachable))) {
    return EXIT_CONFIG_ERROR;
  }

  // Critic-seat canary — local critic only, whatever the
  // builder provider is, so a claude_cli-builder + local-critic run still gets
  // its doomed-combo warning before any builder spend. A degradable death warns
  // and predicts `critic_degraded` (refusing it would contradict the fallback
  // ladder); only a would-fail-even-degraded combo exits 5, named model×seat.
  if (!critic_off(config) && is_local_critic(config.critic_provider)) {
    if (!(await probe_critic_seat(config, renderer, env, probes, 'critic'))) return EXIT_CONFIG_ERROR;
    // The prefilter takes the critic's wiring and ladder on its own model, so
    // it gets the same probe.
    if (config.critic_prefilter !== null) {
      if (!(await probe_critic_seat(config, renderer, env, probes, 'prefilter'))) return EXIT_CONFIG_ERROR;
    }
  }

  if (config.tester && is_local_critic(config.critic_provider)) {
    if (!(await probe_tester(config, renderer, env, probes))) return EXIT_CONFIG_ERROR;
  }

  return EXIT_SUCCESS;
}
