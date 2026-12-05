/**
 * Builder invocation: one call to the builder leaf per iteration is one
 * complete agentic session in the workspace — Claude Code under `claude_cli`,
 * or a model driving volley's tools on any other provider, local or hosted.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { model_call } from 'fascicle';
import type {
  Engine,
  GenerateOptions,
  GenerateResult,
  ModelCallInput,
  PrepareStepHook,
  RunContext,
  Step,
  StreamChunk,
  Tool,
  ToolApprovalHandler,
} from 'fascicle';
import { warn_small_local_context } from './builder/context_check.js';
import { step_countdown } from './builder/countdown.js';
import { compose_prepare_steps } from './builder/prepare_step.js';
import { step_trim } from './builder/trim.js';
import { note_tool, NOTES_SECTION, step_trim_with_notes } from './builder/notes.js';
import { builder_tools, type BashExecutor } from './builder/tools.js';
import { CHECK_REJECTED } from './check/command.js';
import { BUILDER_ALLOWED_TOOLS, SANDBOX_CONFIG_ENV, settings_args } from './claude_cli_permissions.js';
import { builder_rungs, ignores_effort } from './config.js';
import { accumulate } from './cost.js';
import { builder_sandboxed, host_run_env, seat_base_url } from './engine.js';
import type { BuilderSandboxOptions } from './engine.js';
import { run_mark_env } from './strays.js';
import { builder_confinement } from './landlock.js';
import { host_builder_seatbelt } from './seatbelt.js';
import { detect_containment } from './containment.js';
import { homedir } from 'node:os';
import { prewarm_ollama_model } from './prewarm.js';
import { config_error, phase_error } from './types.js';
import type { CheckResult, ContractItem, LadderRung, LoopState, StepEntry, ResolvedConfig } from './types.js';
import type { ToolSet } from './workspace_tools.js';
import { build_root, linked_modules, linked_modules_env } from './worktree.js';

/** The file a builder writes, at the top of its working directory, to flag
 * a test as conflicting with the goal (D13 (conflict-by-file)): every
 * builder can write a file, and a `claude_cli` builder has no volley tool to
 * call instead. */
export const TEST_CONFLICT_FILE = 'VOLLEY_TEST_CONFLICT.md';

/** What a builder under `--verify always` is told about a test it can't
 * make pass without going against the task: flag it in the file, naming the
 * item, and stop. */
function test_conflict_section(): string {
  return [
    'IF A TEST CONFLICTS WITH THE TASK',
    'The tests you are given were written from contract items, each named by an',
    'id like S1 or C2. If one can only pass by doing what the task rules out, do',
    'not bend the work to fit it, and never edit the test. Instead write',
    `${TEST_CONFLICT_FILE} at the top of the workspace: the item's id on its first`,
    'line, then why its test conflicts with the task. Then finish. The run stops',
    'there for a person to rule on the item.',
    '',
    'If two items contradict, so that no work can meet both, write the same file',
    "with both items' ids on its first line, then why they contradict. Then finish.",
  ].join('\n');
}

/** `body` with the test conflict section after it, when `conflict` is on. */
function with_conflict_section(body: string, conflict: boolean): string {
  return conflict ? `${body}\n\n${test_conflict_section()}` : body;
}

/** What a builder held in Claude Code's sandbox is told of its shell: what
 * does not start there, so it does not wait out a launch that can't succeed.
 * In three live runs each builder ran the project's browser tests, each launch
 * hung for its whole timeout, and each left a browser behind. */
function sandboxed_shell_section(): string {
  return [
    'Your shell runs in a sandbox. A browser, a container or a simulator does not',
    'start in it: a test that launches one waits out its timeout and fails here',
    'whatever your work does. Do not run such a test to check your work, and do',
    "not change it or its timeout to get past this. Run the tests that don't need",
    "one. The harness runs the project's whole check outside this sandbox when",
    'you finish, and anything that fails there comes back to you.',
  ].join('\n');
}

/** The `claude_cli` builder's system prompt. `sandboxed` adds what its shell
 * cannot start, for the full run's builder alone; every other run's prompt is
 * the one it always was. */
export function compose_builder_system(conflict = false, sandboxed = false): string {
  const identity = [
    'You are the builder inside the volley harness: an autonomous agent',
    'iterating on a workspace until it satisfies a task and its acceptance',
    'criteria. Work directly in the current working directory. Plan',
    'internally, make the changes, and verify your own work before finishing.',
  ].join('\n');
  return with_conflict_section(sandboxed ? `${identity}\n\n${sandboxed_shell_section()}` : identity, conflict);
}

/** Walk up from this module to the package root (works from src/ under tsx
 * and from dist/ in the published package, which ships src/builder/presets). */
export function builder_presets_dir(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(dir, 'src', 'builder', 'presets');
    if (existsSync(candidate)) return candidate;
    dir = dirname(dir);
  }
  throw config_error('builder presets directory not found');
}

/** The harness append each tool set's builder reads: one naming volley's own
 * tools, or one naming fascicle's workspace tools under `volley acp` and
 * saying what a call the user refused means. */
const HARNESS_APPENDS: Record<ToolSet, string> = {
  volley: 'harness_append_local.md',
  acp: 'harness_append_acp.md',
};

/** Step 2 of "Work this way", as both harness appends word it for a builder
 * held to one tool call a turn. */
const ONE_CALL_A_TURN = '2. Call one tool at a time and read its result before deciding the next\n   call.';

/** Step 2 for a builder that may make several calls a turn: fascicle runs a
 * turn's calls in order, so a read can't race an edit, but each change or
 * command is still worth reading before the next. Reads don't count toward
 * the cap, so the step names no number. */
const BATCHED_CALLS = [
  '2. Batch independent reads into one turn, but make one change or command per',
  '   turn, and read its result before deciding the next call.',
].join('\n');

// The CLI system prompt assumes CLI semantics (built-in tools, implicit
// cwd), so the local builder gets its own — its tool set, the
// workspace-is-cwd convention, and the harness-enforced `finish` stop.
export function compose_builder_system_local(
  tool_set: ToolSet = 'volley',
  max_tool_calls = 1,
  conflict = false,
  notes = false,
): string {
  const identity = [
    'You are the builder inside the volley harness: an autonomous agent',
    'iterating on a workspace until it satisfies a task and its acceptance',
    'criteria.',
  ].join('\n');
  const append = readFileSync(join(builder_presets_dir(), HARNESS_APPENDS[tool_set]), 'utf8');
  const worded =
    max_tool_calls > 1 ? append.replace(ONE_CALL_A_TURN, BATCHED_CALLS) : append;
  const body = notes ? `${worded.trimEnd()}\n\n${NOTES_SECTION}` : worded.trimEnd();
  return with_conflict_section(`${identity}\n\n${body}`, conflict);
}

/** Whether this builder keeps notes (`./builder/notes.ts`): one on volley's
 * own tools whose history is trimmed. An editor's tool set is the caller's,
 * and a session sent whole has nothing to remember past. */
function keeps_notes(config: ResolvedConfig, own_tools: boolean): boolean {
  return own_tools && config.builder_provider !== 'claude_cli' && config.builder_trim_history !== null;
}

/** The builder system prompt for the active provider: the `claude_cli`
 * prompt (implicit built-in tools, "the current working directory") for the
 * CLI builder, which never takes an injected set, or the local prompt naming
 * the seat's tool set for every provider that runs volley's tool loop,
 * `openrouter` included. Mirrors the critic's `resolve_critic_prompt`. Under
 * `--verify always` either one ends on how to flag a test that conflicts with
 * the goal; on every other run it is the prompt it always was. */
function resolve_builder_system(config: ResolvedConfig, tool_set?: ToolSet): string {
  // A lean run seats no tester, so no test was written from an item and there
  // is nothing for a builder to flag: told of the file anyway, three lean and
  // full-run builders flagged one of the seed's own tests, which the goal has
  // to change, and each run stopped for a person after one round.
  const conflict = config.verify === 'always' && (!config.lean || config.spec);
  return config.builder_provider === 'claude_cli'
    ? compose_builder_system(conflict, builder_sandboxed(config))
    : compose_builder_system_local(
        tool_set,
        config.builder_max_tool_calls,
        conflict,
        keeps_notes(config, tool_set === undefined || tool_set === 'volley'),
      );
}

// Salvage budget for a tool call a local model emits as assistant text instead
// of a structured tool_call (Hermes / json-fenced / Qwen3-Coder XML). Must be
// > 0 to turn salvage on; the budget is shared across the whole
// generate call and each salvage is observable on the result for the
// salvage-rate health metric.
const BUILDER_TOOL_CALL_REPAIR_ATTEMPTS = 3;

/** How the step countdown tells the builder to run the check: the command
 * volley gates on, with the digest and without `--json`, the configured
 * command, or the project's own tests when no check gates the run. A
 * workspace can hold checkride with no `check` script, so not `pnpm check`. */
function check_hint(config: ResolvedConfig): string {
  if (config.check_resolved === 'checkride') return 'the check (`pnpm exec checkride --digest`)';
  if (config.check_resolved === 'command') return `the check (\`${config.check}\`)`;
  return "the project's tests";
}

/** What one `bash` call may return to a local model, per stream. The 100 kB a
 * hosted model gets is 25k to 70k tokens, and a local server reads those at
 * about 100 a second and reads them again on later turns once the session
 * outgrows what it can keep cached: one `grep` took a qwen session from 65k to
 * 100k tokens and no later turn finished. The model can page a longer output
 * with `head`, `tail` or `sed`, as the tool's description tells it the limit. */
const LOCAL_BASH_MAX_OUTPUT_BYTES = 16_000;

/** What one `read_file` call returns to a local model: a file this size or
 * smaller whole, a longer one a window of lines at a time. The same budget
 * as a `bash` stream, for the same reason. */
const LOCAL_READ_WINDOW_BYTES = 16_000;

function local_window(config: Pick<ResolvedConfig, 'builder_provider'>): boolean {
  return config.builder_provider === 'ollama' || config.builder_provider === 'lmstudio';
}

/** The builder's `prepare_step`: the countdown, after the history trim when
 * `--builder-trim-history` turns it on, so the countdown's note still goes
 * last. */
function builder_prepare_step(config: ResolvedConfig, own_tools: boolean): PrepareStepHook {
  const countdown = step_countdown(config.builder_max_steps, check_hint(config));
  if (config.builder_trim_history === null) return countdown;
  const trim = keeps_notes(config, own_tools)
    ? step_trim_with_notes(config.builder_trim_history)
    : step_trim(config.builder_trim_history);
  return compose_prepare_steps([trim, countdown]);
}

/** Per-provider tool wiring for the builder, mirroring `critic_tool_options`.
 * The `claude_cli` builder is confined at the CLI permission layer (allowlist +
 * permission mode) and brings its own built-in tools — this arm is unchanged
 * from v2, and takes no injected tools or approval handler. Every other
 * builder, local or `openrouter`, brings none, so volley supplies its whole
 * workspace tool surface (or the set the caller injected in its place, with
 * the handler that answers its approvals), the per-call loop knobs, the step
 * countdown (`./builder/countdown.ts`) and the history trim when it's on
 * (`./builder/trim.ts`), the output cap when one is set, and
 * **no** schema (it produces a workspace, not a verdict); per-call values win
 * over engine defaults. */
function builder_tool_options(
  deps: BuilderDeps,
): Pick<
  GenerateOptions,
  | 'tools'
  | 'on_tool_approval'
  | 'provider_options'
  | 'max_steps'
  | 'tool_error_policy'
  | 'tool_call_repair_attempts'
  | 'max_tool_calls_per_step'
  | 'prepare_step'
  | 'max_tokens'
  | 'truncated_turn_policy'
> {
  const { config } = deps;
  const bash_executor = deps.bash_executor ?? null;
  if (config.builder_provider === 'claude_cli') {
    // The file tools stay in the build root, the session's cwd: the allowlist
    // scopes them under `acceptEdits`, and the settings blocks hold under
    // `bypassPermissions` too, where allow rules decide nothing.
    // The one addition a worktree with the workspace's install linked in
    // makes: pnpm told not to verify dependencies it would take for stale
    // there. Without that link the call is what it has always been.
    const linked = linked_modules_env(config.workspace, config.worktree);
    // Under the full run the engine holds the builder in Claude Code's own
    // sandbox (`builder_sandbox` in `./engine.ts`), which carries the two
    // file-tool blocks itself, and fascicle refuses a second `--settings`
    // beside it.
    const sandboxed = builder_sandboxed(config);
    const settings = sandboxed ? [] : settings_args();
    // The sandbox refuses every read in the home directory, pnpm's and npm's
    // user configs included, and `pnpm` stops on the refusal, so a sandboxed
    // session points both at nothing, as the verifier's does
    // (`SANDBOX_CONFIG_ENV`). Unsandboxed, the call's env is what it has
    // always been (C2 (baseline-holds)).
    // A sandboxed session also carries the run's own mark, so the run can
    // stop what its commands leave behind when it ends (`./strays.ts`). A
    // host's mark on its run goes with either (`host_run_env`); with no host
    // there is none, and the unsandboxed call is unchanged.
    const env = {
      ...(sandboxed ? { ...linked, ...SANDBOX_CONFIG_ENV, ...run_mark_env(config.run_id) } : linked),
      ...host_run_env(),
    };
    return {
      provider_options: {
        claude_cli: {
          allowed_tools: [...BUILDER_ALLOWED_TOOLS],
          extra_args: ['--permission-mode', config.builder_permission_mode, ...settings],
          ...(Object.keys(env).length > 0 ? { env } : {}),
        },
      },
    };
  }
  const linked = linked_modules_env(config.workspace, config.worktree);
  // Inside the container under `--verify always`, each command starts under
  // Landlock with the state root out of reach (D55 (landlock-in-container)).
  // On a macOS host the same run's shell is held by Seatbelt instead (D17
  // (host-builder-held)), which is what lets it sit beside `claude_cli` seats.
  const confine =
    deps.tools === undefined
      ? (builder_confinement(config, process.env) ??
        host_builder_seatbelt(config, build_root(config.workspace, config.worktree), {
          contained: detect_containment(process.env),
          platform: process.platform,
          home: homedir(),
        }))
      : null;
  return {
    // Containment root re-points to the worktree under `--worktree`, so
    // the model's writes, edits, and `bash` cwd land there and leave the
    // workspace untouched. When the sandbox is active its `docker exec` executor
    // runs `bash` in the container against the bind-mounted worktree; the
    // host `spawnSync` default stands in otherwise.
    tools:
      deps.tools === undefined
        ? [
            ...builder_tools(
              build_root(config.workspace, config.worktree),
              {
                ...(bash_executor !== null ? { bash_executor } : {}),
                ...(Object.keys(linked).length > 0 ? { bash_env: linked } : {}),
                ...(confine !== null ? { bash_confine: confine } : {}),
                ...(local_window(config)
                  ? { bash_max_output_bytes: LOCAL_BASH_MAX_OUTPUT_BYTES, read_window_bytes: LOCAL_READ_WINDOW_BYTES }
                  : {}),
              },
            ),
            ...(keeps_notes(config, true) ? [note_tool()] : []),
          ]
        : [...deps.tools],
    ...(deps.on_tool_approval !== undefined ? { on_tool_approval: deps.on_tool_approval } : {}),
    max_steps: config.builder_max_steps,
    tool_error_policy: 'feed_back',
    tool_call_repair_attempts: BUILDER_TOOL_CALL_REPAIR_ATTEMPTS,
    max_tool_calls_per_step: config.builder_max_tool_calls,
    prepare_step: builder_prepare_step(config, deps.tools === undefined),
    // A capped turn that runs out before it calls a tool goes on to the next
    // step instead of ending the session; with no cap, a turn cut off at the
    // provider's own limit still ends it, as one cut off at a full context
    // window would only be cut off again.
    ...(config.builder_max_output_tokens !== null
      ? { max_tokens: config.builder_max_output_tokens, truncated_turn_policy: 'continue' as const }
      : {}),
  };
}

/** The sandbox a run's builder engine holds its `claude_cli` sessions in,
 * as `create_seat_engines` takes it: on the full run, the build root as the
 * session's working directory and the state root, where the hidden tests
 * are, unreadable (D42 (host-builder-sandboxed)). On every other run, none,
 * and the engine is the one it has always been. */
export function with_builder_sandbox(config: ResolvedConfig): { builder_sandbox?: BuilderSandboxOptions } {
  if (!builder_sandboxed(config) || config.state_dir === null) return {};
  return {
    builder_sandbox: {
      build_root: resolve(build_root(config.workspace, config.worktree)),
      state_root: config.state_dir,
      ...(config.sealed_roots !== undefined ? { sealed_roots: config.sealed_roots } : {}),
      linked_modules: linked_modules(config.workspace, config.worktree),
    },
  };
}

/** What the builder is told about the iteration before its own, besides the
 * critic's feedback. */
export type PreviousRound = {
  /** That iteration's check. Its output goes in the prompt when it failed. */
  check: CheckResult | null;
  /** The step limit that iteration's builder hit before it called finish, or
   * null when it stopped on its own. */
  step_limit_hit: number | null;
  /** The items whose hidden test failed after that iteration's green gate,
   * each by its id and text alone; absent when none failed or none ran. */
  hidden_failed?: Array<{ id: string; text: string }>;
  /** The failures the harness confirmed in that iteration's verification,
   * each with the command that shows it and what it showed; absent when
   * none was confirmed or no verifier ran. */
  confirmed?: ConfirmedFailure[];
};

/** A failure the harness reproduced, as the next builder hears of it: what
 * it is about (a contract item's id and text, or a finding's slug and
 * text), the command, what the verifier saw, and the tail of what the
 * command printed when the harness ran it in a clean copy. */
export type ConfirmedFailure = {
  subject: string;
  text: string;
  command: string;
  saw: string;
  output: string;
  /** Set on a prober's finding (`--probe`): the builder is told what is
   * wrong and what was seen, and never the command or what it printed. In
   * the first live run with a prober, on 2026-12-02, the builder was shown
   * the command for "a file the holdout writes reaches no seat and doesn't
   * stay in the workspace", which checked only the model calls; its fix made
   * that command exit 0 and left the file in the workspace. A check a
   * builder can read is a check it can build to, as with a hidden test
   * (keyframes C12 (hidden-holdout)). */
  held?: true;
  /** Set on a lean run's guard (`--pin`, `--items`): a behaviour the harness
   * saw hold before the build and no longer sees. Held as a prober's finding
   * is, and told apart, since the remedy is to put something back. */
  guard?: true;
};

/** The tester's test, as the builder hears of it: the files it wrote, and,
 * in the iteration it opened, the check that failed on them. */
export type TesterTest = {
  paths: string[];
  check: CheckResult | null;
};

export type BuilderPromptInput = {
  task: string;
  criteria: string;
  feedback: string | null;
  iteration: number;
  checkride: boolean;
  previous: PreviousRound | null;
  /** Absent, or null, when no tester ran: the prompt is what it always was. */
  tester?: TesterTest | null;
  /** The full run's contract items; absent on every other run, whose prompt
   * is what it always was. */
  contract?: readonly ContractItem[];
  /** Set on a lean run (`--lean`), whose items are guards: behaviour the
   * harness saw hold before the build, which must hold after it. */
  guards?: true | 'tests';
  /** Under `--spec`, the contract seat's brief for the builder. */
  brief?: string;
  /** Under `--steps`, the one step this session does, and how many there are. */
  step?: { index: number; total: number; text: string };
  /** Under `--steps`, the steps done before this session, as the harness
   * recorded them. */
  ledger?: readonly StepEntry[];
};

/** How much of a session's closing words the ledger keeps. */
const LEDGER_SUMMARY_MAX_CHARS = 600;

/** How many changed paths a ledger entry lists before it counts the rest. */
const LEDGER_FILES_SHOWN = 12;

function ledger_lines(ledger: readonly StepEntry[]): string[] {
  return ledger.flatMap((entry) => {
    const files = entry.files.slice(0, LEDGER_FILES_SHOWN).join(', ');
    const more = entry.files.length > LEDGER_FILES_SHOWN ? `, and ${String(entry.files.length - LEDGER_FILES_SHOWN)} more` : '';
    return [
      `Step ${String(entry.step)}: ${entry.text}`,
      `  the session said: ${entry.summary === '' ? '(nothing)' : entry.summary}`,
      `  files changed in the build by then: ${entry.files.length === 0 ? '(none)' : `${files}${more}`}`,
      `  the check after it: ${entry.check === 'not_run' ? 'not run' : entry.check}`,
    ];
  });
}

/** What a stepped build's session reads about its place in the build: the
 * steps before it as the harness recorded them, then its own. A session
 * after the last step reads the record alone. */
function step_section(step: BuilderPromptInput['step'], ledger: readonly StepEntry[]): string[] {
  const record =
    ledger.length === 0
      ? []
      : [
          '',
          'THE STEPS DONE SO FAR',
          '---------------------',
          'Earlier sessions did these steps, and you have no memory of them. This is the',
          "harness's record: what each step asked, what its session said it did, the files",
          'the build had changed by then, and how the check stood. Their work is in the',
          'workspace. Read the files a step names before you build on it.',
          '',
          ...ledger_lines(ledger),
        ];
  if (step === undefined) return record;
  return [
    ...record,
    '',
    `THIS SESSION'S STEP (${String(step.index)} of ${String(step.total)})`,
    '----------------------------',
    'This build is done one step a session. Do this step, and only this step:',
    '',
    step.text,
    '',
    ...(step.index < step.total
      ? [
          'Later steps are not done yet, so tests of the finished work may still fail when',
          'you are done: that is expected. Do not write a later step\'s code to make them',
          'pass. Check what this step names, then call finish and say what you did and',
          'anything the next session needs to know.',
        ]
      : ['This is the last step: when you are done the whole check should pass.']),
  ];
}

/** How much of the last check's output the builder's prompt carries: a few KB,
 * whatever the runner. checkride's digest already fits in 8 kB, and the builder
 * can run the check again for the rest. */
export const PREVIOUS_CHECK_MAX_CHARS = 6000;

/** The first `max` characters of `text`, saying where it was cut. */
function head(text: string, max: number, rest: string): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n… (cut at ${String(max)} characters; ${rest})`;
}

/** The last `max` characters of `text`, saying what came before was cut. */
function tail(text: string, max: number): string {
  return text.length <= max
    ? text
    : `… (the last ${String(max)} characters of ${String(text.length)})\n${text.slice(-max)}`;
}

/** The part of a failed check the builder reads first: checkride's digest,
 * else the start of each failing slot's raw output, else the end of a
 * command's output, where test runners and compilers sum up. */
function check_excerpt(check: CheckResult): string {
  const max = PREVIOUS_CHECK_MAX_CHARS;
  if (check.digest !== undefined) {
    return head(check.digest.trimEnd(), max, '.check/digest.md has the rest');
  }
  if (check.detail.length > 0) {
    const slots = check.detail.map((artifact) => {
      const source = artifact.path === null ? '' : ` (.check/${basename(artifact.path)})`;
      return `${artifact.slot}${source}:\n${artifact.content.trimEnd()}`;
    });
    return head(slots.join('\n\n'), max, 'each slot\'s raw output under .check/ has the rest');
  }
  return tail((check.log ?? '').trimEnd(), max);
}

/** The check section of a later iteration's prompt: what the deterministic
 * gate itself said about the last session's work, so the builder starts from
 * its words rather than the critic's account of them, or re-running it to
 * find out. Empty unless that check ran and failed. A check the user rejected
 * when it asked to run is recorded as failed but said nothing, and the
 * section says so rather than call the work failed. */
function previous_check_section(check: CheckResult | null): string[] {
  if (check === null || !check.ran || check.ok) return [];
  const heading = ['', 'PREVIOUS CHECK RESULT', '---------------------'];
  if (check.log === CHECK_REJECTED) {
    return [
      ...heading,
      'The check never ran on the work your last session left: it was rejected when it',
      'asked to run, so nothing has verified that work yet.',
    ];
  }
  const runner = check.runner === 'checkride' ? 'checkride, ' : '';
  const exit = check.exit_code === null ? 'no exit code' : `exit ${String(check.exit_code)}`;
  const lines = [
    ...heading,
    `The check failed on the work your last session left (${runner}${exit}).`,
  ];
  if (check.failing_slots.length > 0) {
    lines.push(`Failing slots: ${check.failing_slots.join(', ')}.`);
  }
  const excerpt = check_excerpt(check);
  if (excerpt.length > 0) lines.push('', excerpt);
  return lines;
}

/** The tester's test, in every build after it: its files, which the builder
 * makes pass rather than edits, and in the build it ran before, the check
 * that failed on them. A tester outside a git repository wrote files volley
 * can't name, so only the check is said. */
function tester_section(tester: TesterTest | null | undefined): string[] {
  if (tester === null || tester === undefined) return [];
  const lines = ['', "THE TESTER'S TEST", '-----------------'];
  if (tester.paths.length > 0) {
    lines.push(
      'Before the first build, a tester wrote these tests from the acceptance',
      'criteria:',
      ...tester.paths.map((path) => `  ${path}`),
      'Do the work that makes them pass. Never weaken, skip or delete one: an edit',
      'to any of them is reported as a gate edit.',
    );
  } else {
    lines.push('Before the first build, a tester wrote a test from the acceptance criteria.');
  }
  const check = tester.check;
  if (check !== null && check.ran && !check.ok) {
    const exit = check.exit_code === null ? 'no exit code' : `exit ${String(check.exit_code)}`;
    lines.push('', `The check fails on it now, as it must (${exit}).`);
    if (check.failing_slots.length > 0) lines.push(`Failing slots: ${check.failing_slots.join(', ')}.`);
    const excerpt = check_excerpt(check);
    if (excerpt.length > 0) lines.push('', excerpt);
  }
  return lines;
}

/** The hidden tests' section of a later iteration's prompt: the items whose
 * hidden test failed on the last session's work, each by its id and text,
 * and nothing else of the test, so the builder works to the item rather than
 * to a test it can't see (keyframes C12 (hidden-holdout)). Empty when none
 * failed. */
function hidden_failed_section(failed: ReadonlyArray<{ id: string; text: string }> | undefined): string[] {
  if (failed === undefined || failed.length === 0) return [];
  return [
    '',
    'HIDDEN TESTS FAILED',
    '-------------------',
    'The check passed on the work your last session left, but tests you are not',
    'shown failed on it, for these contract items:',
    ...failed.map((item) => `  ${item.id}: ${item.text}`),
    'Make the work meet each item as it is written. Those tests are not in the',
    'workspace, and nothing more of them is given.',
  ];
}

/** How much of a confirmed failure's output the builder's prompt carries. */
const CONFIRMED_OUTPUT_MAX_CHARS = 1500;

/** The confirmed failures' section of a later iteration's prompt: each
 * failure the harness reproduced on the last session's work, with the
 * command that shows it and what it showed, so the builder can run it
 * itself. Empty when none was confirmed. */
function confirmed_section(confirmed: ReadonlyArray<ConfirmedFailure> | undefined): string[] {
  if (confirmed === undefined || confirmed.length === 0) return [];
  const lines = [
    '',
    'CONFIRMED FAILURES',
    '------------------',
    'A verifier ran the work your last session left, and the harness reproduced',
    'each failure below in a clean copy. Each command exits 0 once the failure',
    'is fixed; run it yourself before you finish.',
  ];
  const shown = confirmed.filter((failure) => failure.held !== true);
  const held = confirmed.filter((failure) => failure.held === true && failure.guard !== true);
  const broken = confirmed.filter((failure) => failure.guard === true);
  if (shown.length === 0) lines.length = 0;
  for (const failure of shown) {
    lines.push('', `${failure.subject}: ${failure.text}`, `  command: ${failure.command}`, `  saw: ${failure.saw}`);
    const output = failure.output.trimEnd();
    if (output.length > 0) lines.push('  output:', tail(output, CONFIRMED_OUTPUT_MAX_CHARS));
  }
  if (held.length > 0) {
    lines.push(
      '',
      'DEFECTS A PROBER SHOWED',
      '-----------------------',
      'A prober attacked the work your last session left, against the goal\'s own',
      'words, and the harness reproduced each defect below in a clean copy. The',
      'check that shows each one is the harness\'s and is not given to you; the',
      'harness runs it again after your fix. So fix the cause, in every form it',
      'can take, and not only the one case described: what was seen is an example',
      'of the defect, not its whole extent. Write a test of your own for each, and',
      'change nothing that already worked.',
    );
    for (const failure of held) lines.push('', `${failure.subject}: ${failure.text}`, `  seen: ${failure.saw}`);
  }
  if (broken.length > 0) {
    lines.push(
      '',
      'BEHAVIOUR YOUR WORK CHANGED',
      '---------------------------',
      'Each of these held on the code before your work, and the harness checked',
      'it there. On the work your last session left, it no longer holds. The task',
      'does not ask for it to change, so put it back as it was, without undoing',
      'what the task does ask for. The check is the harness\'s and is not given to',
      'you. If the task cannot be met without changing one of these, say so in',
      'your reply, naming it, and leave it changed.',
    );
    for (const failure of broken) lines.push('', `${failure.subject}: ${failure.text}`, `  on the code as it was: ${failure.saw}`);
  }
  return lines;
}

/** The contract's section of a full run's prompt: the items the work is
 * judged against, each by its id, as the tests and the verifier name them. */
function contract_section(items: readonly ContractItem[] | undefined, guards: boolean | 'tests' = false): string[] {
  if (items === undefined || items.length === 0) return [];
  if (guards === 'tests') {
    return [
      '',
      'CONTRACT',
      '--------',
      'The finished work is judged against these items. A test was written from',
      'each one before you started; some are in the workspace and some are kept',
      'where you cannot see them, and all of them are run on your work.',
      ...items.map((item) => `  ${item.id} (${item.slug}): ${item.text}`),
    ];
  }
  if (guards === true) {
    return [
      '',
      'WHAT MUST STILL HOLD',
      '--------------------',
      'Each of these holds on the code as it is now, and the harness checked it',
      'there. It runs the same checks on your work, and you are not shown them.',
      'The task does not ask for any of these to change: leave each as it is.',
      ...items.map((item) => `  ${item.id} (${item.slug}): ${item.text}`),
    ];
  }
  return [
    '',
    'CONTRACT',
    '--------',
    'The finished work is judged against these items. A verifier with a shell',
    'runs the work and tries each one; no reviewer reads the diff for approval.',
    ...items.map((item) => `  ${item.id} (${item.slug}): ${item.text}`),
  ];
}

/** The line a later iteration's prompt carries when the last session ran out
 * of steps: it never got to verify, so this one should check first. */
function step_limit_lines(step_limit_hit: number | null): string[] {
  if (step_limit_hit === null) return [];
  return [
    '',
    `Your last session hit its ${String(step_limit_hit)}-step limit before it called finish, so`,
    'it may never have verified its work. Run the check first this time, and keep',
    'enough steps in hand to verify again before you finish.',
  ];
}

export function compose_builder_prompt(input: BuilderPromptInput): string {
  // A full run may come with no criteria, its contract taking their place.
  const criteria =
    input.contract !== undefined && input.criteria.length === 0
      ? []
      : ['', 'ACCEPTANCE CRITERIA', '-------------------', input.criteria];
  const parts = [
    'TASK',
    '----',
    input.task,
    ...criteria,
    ...(input.brief === undefined
      ? []
      : [
          '',
          "THE SPEC SEAT'S BRIEF",
          '---------------------',
          'A larger model read the task and the code before you and wrote this brief',
          'for you. Follow it. The task above is the caller\'s own words: where the',
          'brief and the task differ, the task wins.',
          '',
          input.brief.trimEnd(),
        ]),
    ...contract_section(input.contract, input.guards ?? false),
    ...step_section(input.step, input.ledger ?? []),
    '',
    `ITERATION: ${input.iteration}`,
  ];
  if (input.iteration > 1 && input.feedback !== null) {
    parts.push(
      '',
      'PREVIOUS CRITIC FEEDBACK',
      '------------------------',
      input.feedback,
      '',
      'Address the feedback above. The workspace already contains your prior work;',
      'read the current state, then make the necessary changes.',
    );
  }
  if (input.iteration > 1 && input.previous !== null) {
    parts.push(
      ...previous_check_section(input.previous.check),
      ...hidden_failed_section(input.previous.hidden_failed),
      ...confirmed_section(input.previous.confirmed),
      ...step_limit_lines(input.previous.step_limit_hit),
    );
  }
  parts.push(...tester_section(input.tester));
  if (input.checkride) {
    parts.push(
      '',
      'The definition of done for this workspace includes checkride exiting 0. Run',
      '`pnpm exec checkride --digest`, the check volley gates on, after each batch of',
      'edits and again before you finish. When it fails, read .check/digest.md',
      'first: it lists each failing slot\'s first findings. Open a slot\'s raw',
      'output under .check/ only if the digest isn\'t enough, then fix and re-run.',
    );
  }
  return parts.join('\n');
}

// A `max_steps` cutoff is not an error. The local builder burned its whole
// step budget without calling `finish`, so its partial workspace goes to check
// + critic exactly like a `finish`-terminated iteration (the critic sees
// incomplete work and requests changes, the loop continues). The renderer
// surfaces this as a warning and `finish_reason: 'max_steps'` is recorded in
// the iteration summary — non-convergence is data, not an exception.
function builder_max_steps_warning(max_steps: number): string {
  return (
    `builder hit the ${String(max_steps)}-step limit without calling finish; ` +
    'handing the partial workspace to check + critic (raise --builder-max-steps if this recurs)'
  );
}

export type BuilderDeps = {
  engine: Engine;
  config: ResolvedConfig;
  on_chunk: (chunk: StreamChunk) => void;
  /** The `bash` executor for a sandboxed local builder (`docker exec` against
   * the run's container), or null to use the host `spawnSync` default (the
   * unsandboxed escape hatch, or `claude_cli` which supplies no volley tools). */
  bash_executor?: BashExecutor | null;
  /** Tools to hand the builder in place of volley's own set; absent, it gets
   * that set. A `claude_cli` builder brings its own tools and never takes
   * these. */
  tools?: ReadonlyArray<Tool>;
  /** Which set `tools` is, so the prompt names the tools the builder holds;
   * absent, volley's own. */
  tool_set?: ToolSet;
  /** Answers each call to a tool that asks first (`needs_approval`). Like
   * `tools`, it reaches every builder but `claude_cli`. Absent, such a call
   * fails closed. */
  on_tool_approval?: ToolApprovalHandler;
};

/** The builder's model boundary: one call is one complete agentic session in
 * the build root, and its output is the whole `GenerateResult`, because the
 * phase records usage, cost, timing, and tool calls from it. */
export type BuilderStep = Step<ModelCallInput, GenerateResult>;

/** Build the builder leaf for this run at `rung`. Everything but the prompt
 * is fixed for the whole run, so it is wired once here: the provider's system
 * prompt, its tool surface, the live chunk stream to the renderer, and the
 * rung's model and effort, which fascicle's `model_call` takes only as it's
 * built. A rung's null model is `builder_model`, on the builder's provider
 * whatever the rung, and its null effort passes none, so a run with no ladder
 * makes the call it always has. */
export function make_builder_step(deps: BuilderDeps, rung: LadderRung | null = null): BuilderStep {
  const { config } = deps;
  const effort = rung?.effort ?? null;
  return model_call({
    engine: deps.engine,
    id: 'builder',
    description: 'model call: one agentic session in the build root',
    provider: config.builder_provider,
    model: rung?.model ?? config.builder_model,
    system: resolve_builder_system(config, deps.tool_set),
    on_chunk: deps.on_chunk,
    ...(effort !== null ? { effort } : {}),
    ...builder_tool_options(deps),
  });
}

/** The builder leaf at each rung of the run's ladder: `at(rung)` is the leaf a
 * build on that rung calls, built the first time it's asked for and reused
 * after, and `arm` is the first build's, which the flow declares. Every leaf
 * keeps the id `builder`, so the stream routes each the same way. */
export type BuilderLadder = {
  arm: BuilderStep;
  at: (rung: LadderRung | null) => BuilderStep;
};

export function make_builder_ladder(deps: BuilderDeps): BuilderLadder {
  const built = new Map<string, BuilderStep>();
  const at = (rung: LadderRung | null): BuilderStep => {
    // A rung with neither part set is the plain leaf, as no rung is.
    const plain = rung === null || (rung.model === null && rung.effort === null);
    const key = plain ? '' : JSON.stringify([rung.model, rung.effort]);
    const cached = built.get(key);
    if (cached !== undefined) return cached;
    const leaf = make_builder_step(deps, plain ? null : rung);
    built.set(key, leaf);
    return leaf;
  };
  return { arm: at(builder_rungs(deps.config)?.[0] ?? null), at };
}

/** The red-first tests' files as `state` carries them, or null when the run
 * has none. No check ran on them alone in the build root, so none is named. */
function tester_test(state: LoopState): TesterTest | null {
  const paths = Object.keys(state.tester_hashes).toSorted();
  if (paths.length === 0) return null;
  return { paths, check: null };
}

/** Mark the builder record as having asked for an effort its provider drops. */
function with_effort_ignored(state: LoopState, ignored: boolean): LoopState {
  if (!ignored || state.builder === null) return state;
  return { ...state, builder: { ...state.builder, effort_ignored: true } };
}

export type BuilderRunDeps = {
  builder: BuilderStep;
  config: ResolvedConfig;
  warn: (message: string) => void;
};

/** Run one builder session on the opened iteration `state`, told what the
 * iteration before it left behind (`previous`, null on the first). */
export async function run_builder(
  deps: BuilderRunDeps,
  state: LoopState,
  previous: PreviousRound | null,
  ctx: RunContext,
): Promise<LoopState> {
  const { config } = deps;
  try {
    // Warn at builder start where a too-small context window is detectable —
    // it silently truncates tool schemas (the #1 local tool-calling failure) —
    // then pre-load the model so a cold multi-GB load doesn't blow the real
    // call's first-byte timeout. Both best-effort and Ollama-only; neither
    // blocks the build. Both go to the builder seat's own server, for the
    // model this build's rung put it on, or the builder's own.
    const model = state.rung_model ?? config.builder_model;
    // A stepped build's next step, when it has one left (`--steps`).
    const steps = state.contract?.steps ?? [];
    const done = (state.step_ledger ?? []).length;
    const step = done < steps.length ? { index: done + 1, total: steps.length, text: steps[done] ?? '' } : null;
    if (config.builder_provider === 'ollama') {
      const base_url = seat_base_url('ollama', config.builder_url, process.env);
      await warn_small_local_context(config.builder_provider, model, base_url, deps.warn, ctx.abort);
      await prewarm_ollama_model(base_url, model, ctx.abort);
    }
    const result = await ctx.call(
      deps.builder,
      compose_builder_prompt({
        task: config.prompt,
        criteria: config.criteria,
        feedback: state.feedback,
        iteration: state.iteration,
        checkride: config.check_resolved === 'checkride',
        previous,
        tester: tester_test(state),
        ...(state.contract !== null ? { contract: state.contract.items } : {}),
        // A lean run's items are its guards: what held before the build.
        ...(config.lean ? { guards: config.spec ? ('tests' as const) : (true as const) } : {}),
        ...(state.contract?.brief !== undefined ? { brief: state.contract.brief } : {}),
        ...(step !== null ? { step } : {}),
        ...((state.step_ledger ?? []).length > 0 ? { ledger: state.step_ledger } : {}),
      }),
    );
    const accumulated = with_effort_ignored(
      accumulate(state, 'builder', result, model),
      state.rung !== null && ignores_effort(config.builder_provider),
    );
    // The session's closing words, for the ledger entry its step gets.
    const built: LoopState =
      step === null
        ? accumulated
        : {
            ...accumulated,
            step_note: (typeof result.content === 'string' ? result.content : '').trim().slice(0, LEDGER_SUMMARY_MAX_CHARS),
          };
    // `max_steps` is a backstop, not a failure — surface it, count it, and
    // carry on.
    if (result.finish_reason !== 'max_steps') return built;
    deps.warn(builder_max_steps_warning(config.builder_max_steps));
    return { ...built, builder_max_steps_hits: built.builder_max_steps_hits + 1 };
  } catch (err) {
    throw phase_error('builder', state.iteration, err);
  }
}
