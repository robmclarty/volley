/**
 * The tester seat: one session before the first build that writes a failing
 * test from the criteria under the test and fixture gate paths (move 1's D5,
 * D20). It takes the critic's provider, URL and effort, and the critic's model
 * unless `--tester-model` names one (D7, D15), since writing the right test is
 * reading work and the critic seat is on every run.
 *
 * Confinement is per provider, as the critic's is. A `claude_cli` tester runs
 * under its own permission list (`tester_allowed_tools`,
 * `TESTER_DISALLOWED_TOOLS`) in the CLI's default mode; every other tester gets
 * volley's `tester_tools`, with no shell. This module builds the call and the
 * dry run's probe of it; the flow runs it.
 *
 * Under `--verify always` the tester is the red-first one
 * (`research/specs/volley-spec-v4.md`, part 2; `run_red_first_tester`). It is
 * the same seat on the same provider, with three differences that follow from
 * what replaced it: on V1 no tester wrote a test a defective build would fail
 * (`research/detection-by-kind-plan.md`).
 *
 * - It reads the contract and the seed, and nothing a builder made. Its
 *   prompt has no input for one.
 * - It writes in a throwaway copy of the seed (`../build_copy.ts`), never in
 *   the workspace, so only the tests the harness accepts reach the builder
 *   and the hidden share never does (keyframes C1
 *   (only-the-builder-changes-the-build)). The harness lifts each test's
 *   files out of the copy before it is gone.
 * - It answers in a schema: per item, a test with its files and the command
 *   that runs it (D12 (tests-carry-commands) in
 *   `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`),
 *   or a place on the untested list. `settle_tests` holds that to exactly one
 *   entry per contract item; a test it can't keep is stood down to untested
 *   with the reason, never silently cut.
 *
 * Whether a test is red on the seed is the harness's to find by running it,
 * with no model call; this module only gathers what was written.
 */
import { lstatSync, readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { z } from 'zod';
import { model_call } from 'fascicle';
import type {
  Engine,
  GenerateOptions,
  GenerateResult,
  RunContext,
  Step,
  StreamChunk,
  Tool,
  ToolApprovalHandler,
} from 'fascicle';
import { with_build_copy } from '../build_copy.js';
import type { CopyOptions } from '../build_copy.js';
import {
  lean_seat_call,
  settings_args,
  tester_allowed_tools,
  TESTER_DISALLOWED_TOOLS,
} from '../claude_cli_permissions.js';
import { ignores_effort } from '../config.js';
import { named_item_id } from '../contract/index.js';
import { accumulate } from '../cost.js';
import { seat_base_url } from '../engine.js';
import { prewarm_ollama_model } from '../prewarm.js';
import { phase_error } from '../types.js';
import type { ContractItem, LoopState, ResolvedConfig } from '../types.js';
import { contain, read_only_tools, workspace_inventory, WRITE_FILE_MAX_BYTES } from '../workspace_tools.js';
import type { ToolSet } from '../workspace_tools.js';
import { build_root } from '../worktree.js';
import {
  compose_red_first_prompt,
  compose_tester_prompt,
  resolve_red_first_prompt,
  resolve_tester_prompt,
} from './prompt.js';
import { parse_test_plan } from './schema.js';
import type { ItemTest, TesterResult, TestFile, TestPlan, UntestedItem } from './schema.js';
import { red_first_refusal, red_first_tools, tester_tools, writable_gate_patterns } from './tools.js';

/** The tester's step budget on a tool-loop provider: reading the workspace,
 * then a test file or two. Its own constant, so a change to the builder's or
 * fascicle's default can't move it. */
const TESTER_MAX_STEPS = 30;

/** One write a turn, as a local builder makes by default: some model and
 * runtime pairs return parallel calls badly. Reads don't count. */
const TESTER_MAX_TOOL_CALLS = 1;

/** The model the tester runs: `--tester-model`, else the critic's. */
export function tester_model(config: ResolvedConfig): string {
  return config.tester_model ?? config.critic_model;
}

export type TesterDeps = {
  engine: Engine;
  config: ResolvedConfig;
  on_chunk: (chunk: StreamChunk) => void;
  /** Tools in place of `tester_tools`, as the critic takes them. A
   * `claude_cli` tester uses the CLI's own and never takes these. */
  tools?: ReadonlyArray<Tool>;
  /** Which set `tools` is, so the system prompt names what the tester holds;
   * absent, volley's own. */
  tool_set?: ToolSet;
  /** Answers each call to a tool that asks first, as under `volley acp`,
   * where the tester's writes ask as the builder's do. Absent, such a call
   * fails closed. */
  on_tool_approval?: ToolApprovalHandler;
};

/** The tester's tool wiring for its provider. */
function tester_tool_options(
  config: ResolvedConfig,
  deps: Pick<TesterDeps, 'tools' | 'on_tool_approval'>,
): Pick<
  GenerateOptions,
  | 'tools'
  | 'provider_options'
  | 'max_steps'
  | 'tool_error_policy'
  | 'max_tool_calls_per_step'
  | 'on_tool_approval'
> {
  const { tools } = deps;
  if (config.critic_provider === 'claude_cli') {
    return {
      provider_options: {
        claude_cli: {
          allowed_tools: tester_allowed_tools(writable_gate_patterns(config.gate_paths)),
          extra_args: ['--disallowedTools', TESTER_DISALLOWED_TOOLS, ...settings_args()],
        },
      },
    };
  }
  return {
    tools:
      tools === undefined
        ? tester_tools(build_root(config.workspace, config.worktree), config.gate_paths)
        : [...tools],
    ...(deps.on_tool_approval !== undefined ? { on_tool_approval: deps.on_tool_approval } : {}),
    max_steps: TESTER_MAX_STEPS,
    // A refused write is the tester's to read and route around, not the run's
    // end.
    tool_error_policy: 'feed_back',
    max_tool_calls_per_step: TESTER_MAX_TOOL_CALLS,
  };
}

/** The tester's model boundary: one session, its output the whole result,
 * from which the phase records its usage, cost and timing. */
export type TesterStep = Step<string, GenerateResult<string>>;

/** The tester's one call: its system prompt, its tools, the critic's effort,
 * in the lean session under `--lean-seats`. */
export function make_tester_step(deps: TesterDeps): TesterStep {
  const { config } = deps;
  return model_call(
    lean_seat_call('tester', config.lean_seats, {
      engine: deps.engine,
      id: 'tester',
      description: 'model call writing a failing test under the test and fixture gate paths',
      provider: config.critic_provider,
      model: tester_model(config),
      system: resolve_tester_prompt(config.critic_provider, deps.tool_set),
      on_chunk: deps.on_chunk,
      ...(config.critic_effort !== null ? { effort: config.critic_effort } : {}),
      ...tester_tool_options(config, deps),
    }),
  );
}

/** The prompt of the tester's call, from the run's criteria, writable
 * patterns, check, and the build root as it stands. */
export function tester_prompt(config: ResolvedConfig): string {
  return compose_tester_prompt({
    criteria: config.criteria,
    writable: writable_gate_patterns(config.gate_paths),
    check: config.check,
    inventory: workspace_inventory(build_root(config.workspace, config.worktree)),
  });
}

/** Run the tester's session on the iteration `state` opened, folding its
 * record and spend into the state as `tester` (D21). A failure is a phase
 * error of its own, which exits as a provider error does. */
export async function run_tester(
  tester: TesterStep,
  config: ResolvedConfig,
  state: LoopState,
  ctx: RunContext,
): Promise<LoopState> {
  try {
    // The cold-load guard every Ollama seat takes, on the critic's server.
    if (config.critic_provider === 'ollama') {
      await prewarm_ollama_model(
        seat_base_url('ollama', config.critic_url, process.env),
        tester_model(config),
        ctx.abort,
      );
    }
    const result = await ctx.call(tester, tester_prompt(config));
    const tested = accumulate(state, 'tester', result, tester_model(config));
    // An effort its provider drops (ollama, lmstudio) is said on the record.
    if (config.critic_effort === null || !ignores_effort(config.critic_provider)) return tested;
    return tested.tester === null
      ? tested
      : { ...tested, tester: { ...tested.tester, effort_ignored: true } };
  } catch (err) {
    throw phase_error('tester', state.iteration, err);
  }
}

/** What the dry run learned about a local tester seat. */
export type TesterCanary = { outcome: 'ok' } | { outcome: 'failed'; detail: string };

const TESTER_CANARY_PROMPT = [
  'CANARY CHECK: a tiny wiring probe, not a real task. Write nothing.',
  'Call the read_file tool on the path "package.json", then, whatever it',
  'returns, reply with the one word "canary".',
].join('\n');

/**
 * The `--dry-run` probe of a local tester: one $0 call with the tester's model
 * and system prompt that must make a tool call, as the critic's canary does,
 * since a tool-call death is how a local seat fails. It holds the read tools
 * only, so a dry run never writes; preflight runs it for an `ollama` or
 * `lmstudio` tester, whose calls cost nothing.
 */
export async function tester_canary(
  engine: Engine,
  config: ResolvedConfig,
  env: Record<string, string | undefined> = process.env,
): Promise<TesterCanary> {
  if (config.critic_provider === 'ollama') {
    await prewarm_ollama_model(seat_base_url('ollama', config.critic_url, env), tester_model(config));
  }
  try {
    await engine.generate({
      provider: config.critic_provider,
      model: tester_model(config),
      system: resolve_tester_prompt(config.critic_provider),
      prompt: TESTER_CANARY_PROMPT,
      tools: read_only_tools(build_root(config.workspace, config.worktree)),
      max_steps: 3,
      tool_error_policy: 'feed_back',
    });
    return { outcome: 'ok' };
  } catch (err) {
    return { outcome: 'failed', detail: err instanceof Error ? err.message : String(err) };
  }
}

/** What the red-first tester answers with. A seat that holds tools isn't
 * constrain-decoded, so every field a model might leave out allows null, and
 * `settle_tests` holds the rest. `.describe()` comes last so the description
 * stays on the field. */
export const tests_schema = z.object({
  tests: z
    .array(
      z.object({
        item: z.string().describe("The contract item's id, as the contract gives it: S1, C2."),
        files: z
          .array(z.string())
          .nullable()
          .transform((files) => files ?? [])
          .describe(
            'The path, from the root, of every file you wrote for this test and no other. A file ' +
              'you do not name is not there when the test runs.',
          ),
        command: z
          .string()
          .nullable()
          .describe(
            'One shell command, run with `sh -c` from the root of a fresh copy holding these ' +
              'files, that runs this one test and exits 0 exactly when the item holds.',
          ),
        checks: z
          .string()
          .nullable()
          .describe('One line: what the test runs and what it asserts.'),
      }),
    )
    .nullable()
    .transform((tests) => tests ?? [])
    .describe('At most one test for each contract item.'),
  untested: z
    .array(
      z.object({
        item: z.string().describe("The contract item's id, as the contract gives it."),
        reason: z.string().nullable().describe('One line: why no test of yours can decide this item.'),
      }),
    )
    .nullable()
    .transform((untested) => untested ?? [])
    .describe('Every contract item you wrote no test for, each with the reason.'),
});

export type TestsOutput = z.infer<typeof tests_schema>;

/** One test as the seat reported it. */
type ReportedTest = TestsOutput['tests'][number];

/** The red-first tester's step budget on a tool-loop provider: reading the
 * seed, then a file or two for each of up to twelve items, one write a turn.
 * Its own constant, as the tester's is. */
const RED_FIRST_MAX_STEPS = 80;

/** The prefix of the seat's private directory, so a leftover says whose it
 * was. */
const COPY_PREFIX = 'volley-tester-';

type RedFirstStepDeps = {
  /** The engine the seat's call goes through. A `claude_cli` seat works in
   * this engine's session directory, so it is built on the copy. */
  engine: Engine;
  config: ResolvedConfig;
  /** The seat's copy of the seed: its working directory and its tools' root. */
  copy_root: string;
  /** The seed itself, which says which paths are already taken. Never
   * written. */
  seed_root: string;
  on_chunk: (chunk: StreamChunk) => void;
};

/** The red-first tester's tool wiring for its provider: the CLI's own tools
 * under the tester's permission list, or volley's, rooted at the copy and
 * held to new files. */
function red_first_tool_options(
  deps: RedFirstStepDeps,
): Pick<
  GenerateOptions<TestsOutput>,
  'tools' | 'provider_options' | 'max_steps' | 'tool_error_policy' | 'max_tool_calls_per_step'
> {
  const { config } = deps;
  if (config.critic_provider === 'claude_cli') {
    return {
      provider_options: {
        claude_cli: {
          allowed_tools: tester_allowed_tools(writable_gate_patterns(config.gate_paths)),
          extra_args: ['--disallowedTools', TESTER_DISALLOWED_TOOLS, ...settings_args()],
        },
      },
    };
  }
  return {
    tools: red_first_tools(deps.copy_root, deps.seed_root, config.gate_paths),
    max_steps: RED_FIRST_MAX_STEPS,
    // A refused write is the tester's to read and route around.
    tool_error_policy: 'feed_back',
    max_tool_calls_per_step: TESTER_MAX_TOOL_CALLS,
  };
}

/** The red-first tester's model boundary: one session whose content is its
 * tests as reported, from which a caller records its usage, cost and timing. */
type RedFirstStep = Step<string, GenerateResult<TestsOutput>>;

/** The seat's one call: its system prompt, its tools in the copy, the tests
 * schema and the critic's effort, in the lean session under `--lean-seats`. */
function make_red_first_step(deps: RedFirstStepDeps): RedFirstStep {
  const { config } = deps;
  return model_call(
    lean_seat_call('tester', config.lean_seats, {
      engine: deps.engine,
      id: 'tester',
      description: 'model call writing one test per contract item in a throwaway copy of the seed',
      provider: config.critic_provider,
      model: tester_model(config),
      system: resolve_red_first_prompt(config.critic_provider),
      schema: tests_schema,
      on_chunk: deps.on_chunk,
      ...(config.critic_effort !== null ? { effort: config.critic_effort } : {}),
      ...red_first_tool_options(deps),
    }),
  );
}

/** The prompt of the red-first tester's call: the contract, where it may
 * write, and the seed as it stands. Nothing of a build goes in. */
export function red_first_prompt(
  config: Pick<ResolvedConfig, 'gate_paths'>,
  seed_root: string,
  items: readonly ContractItem[],
): string {
  return compose_red_first_prompt({
    items,
    writable: writable_gate_patterns(config.gate_paths),
    inventory: workspace_inventory(seed_root),
  });
}

/** Something the harness changed or left out of the seat's answer: what it
 * was about (an item's id, `tests[2]`) and why. */
export type TestNote = { subject: string; reason: string };

/** The seat's answer as the harness holds it, and what it changed on the
 * way. */
export type SettledTests = { plan: TestPlan; notes: TestNote[] };

/** Where the seat wrote, what it may not have touched, and where it was
 * allowed to write. */
type TestRoots = {
  copy_root: string;
  seed_root: string;
  gate_paths: ReadonlyArray<string>;
};

/** Text with something in it, trimmed, or null. */
function present(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}

/** One file a test names, read out of the copy, or why it can't be one of
 * the test's: a path the tester may not write, one it didn't write, or one
 * the seed already has. */
function read_test_file(roots: TestRoots, path: string): TesterResult<TestFile> {
  const refusal = red_first_refusal(roots.copy_root, roots.seed_root, roots.gate_paths, path);
  if (refusal !== null) return { ok: false, reason: refusal };
  const abs = contain(roots.copy_root, path);
  const rel = relative(roots.copy_root, abs).split(sep).join('/');
  try {
    const stat = lstatSync(abs);
    if (!stat.isFile()) return { ok: false, reason: `${rel} is not a regular file` };
    if (stat.size > WRITE_FILE_MAX_BYTES) {
      return { ok: false, reason: `${rel} is over the ${String(WRITE_FILE_MAX_BYTES)}-byte cap on a test file` };
    }
    return { ok: true, value: { path: rel, content: readFileSync(abs, 'utf8') } };
  } catch {
    return { ok: false, reason: `it names ${rel}, which the tester did not write` };
  }
}

/** One reported test as an item's test, or why it isn't one. `taken` maps
 * each file an earlier test holds to that test's item. */
function settle_test(
  id: string,
  reported: ReportedTest,
  roots: TestRoots,
  taken: ReadonlyMap<string, string>,
): TesterResult<ItemTest> {
  const command = present(reported.command);
  if (command === null) return { ok: false, reason: 'it names no command that runs it' };
  if (reported.files.length === 0) return { ok: false, reason: 'it names no file' };
  const files: TestFile[] = [];
  for (const path of reported.files) {
    const read = read_test_file(roots, path);
    if (!read.ok) return read;
    const owner = taken.get(read.value.path);
    if (owner !== undefined) {
      return { ok: false, reason: `${read.value.path} already belongs to the test for ${owner}; a file belongs to one test` };
    }
    if (!files.some((file) => file.path === read.value.path)) files.push(read.value);
  }
  return {
    ok: true,
    value: { item: id, files, command, checks: present(reported.checks) ?? 'The tester did not say what it checks.' },
  };
}

/**
 * The seat's answer, held to the contract: every item has exactly one place,
 * a test or an entry on the untested list, each in the contract's order.
 *
 * - An entry that names no item of the contract is left out.
 * - A second test for an item is left out; the first stands.
 * - A test with no command, with no file, or naming a file that isn't its
 *   own to name (not written, outside the writable paths, already in the
 *   seed, or held by an earlier test) is stood down: its item is listed as
 *   untested, with that reason.
 * - An item listed as untested that also has a test keeps the test.
 * - An item with neither is listed as untested, saying so.
 *
 * Each is noted with its reason. The files are read out of `roots.copy_root`
 * here, so this runs while the copy exists. The plan that comes back passes
 * `parse_test_plan`; one that somehow doesn't is a refusal, never a throw.
 */
function settle_tests(
  items: readonly ContractItem[],
  reported: TestsOutput,
  roots: TestRoots,
): TesterResult<SettledTests> {
  const notes: TestNote[] = [];
  const known: ReadonlySet<string> = new Set(items.map((item) => item.id));
  const tests = new Map<string, ItemTest>();
  const untested = new Map<string, UntestedItem>();
  const taken = new Map<string, string>();

  for (const [index, test] of reported.tests.entries()) {
    const id = named_item_id(test.item);
    if (id === null || !known.has(id)) {
      notes.push({
        subject: `tests[${String(index)}]`,
        reason: `names ${JSON.stringify(test.item)}, which is no item of the contract, so it was left out`,
      });
    } else if (tests.has(id) || untested.has(id)) {
      notes.push({ subject: id, reason: 'a second test for the item was left out: an item gets one, the first' });
    } else {
      const settled = settle_test(id, test, roots, taken);
      if (settled.ok) {
        tests.set(id, settled.value);
        for (const file of settled.value.files) taken.set(file.path, id);
      } else {
        notes.push({ subject: id, reason: `its test was left out, so the item stands as untested: ${settled.reason}` });
        untested.set(id, { item: id, reason: `The tester's test was left out: ${settled.reason}` });
      }
    }
  }

  for (const [index, entry] of reported.untested.entries()) {
    const id = named_item_id(entry.item);
    if (id === null || !known.has(id)) {
      notes.push({
        subject: `untested[${String(index)}]`,
        reason: `names ${JSON.stringify(entry.item)}, which is no item of the contract, so it was left out`,
      });
    } else if (tests.has(id)) {
      notes.push({ subject: id, reason: 'listed as untested and given a test; the test stands' });
    } else if (!untested.has(id)) {
      untested.set(id, { item: id, reason: present(entry.reason) ?? 'The tester gave no reason.' });
    }
  }

  for (const item of items) {
    if (tests.has(item.id) || untested.has(item.id)) continue;
    notes.push({ subject: item.id, reason: 'the tester gave the item no test and no reason, so it stands as untested' });
    untested.set(item.id, { item: item.id, reason: 'The tester gave this item no test and no reason.' });
  }

  const checked = parse_test_plan({
    tests: items.flatMap((item) => tests.get(item.id) ?? []),
    untested: items.flatMap((item) => untested.get(item.id) ?? []),
  });
  if (!checked.ok) return checked;
  return { ok: true, value: { plan: checked.value, notes } };
}

/** An engine for the seat's one session, and how to let it go. */
export type TesterEngine = { engine: Engine; dispose: () => Promise<void> };

export type RedFirstDeps = Omit<CopyOptions, 'prefix' | 'build_root'> & {
  config: ResolvedConfig;
  /** The directory the seat's copy is made from: the workspace before the
   * build, or a checkout of the baseline. Never a build, and never written. */
  seed_root: string;
  /** The engine for a session in `root`, the seat's copy. A `claude_cli`
   * seat works in its engine's session directory, so the caller builds one
   * there; a tool-loop seat's tools are rooted at the copy either way. */
  engine_for: (root: string) => TesterEngine;
  on_chunk: (chunk: StreamChunk) => void;
};

export type RedFirstInput = {
  /** The contract's items, each of which gets a test or a place on the
   * untested list. */
  items: readonly ContractItem[];
};

/** What the seat's session came to: its tests as the harness holds them,
 * files included, what the harness changed in its answer, and the call's
 * result, for the caller to record its usage, cost and timing. */
export type RedFirstOutcome = SettledTests & { result: GenerateResult<TestsOutput> };

/**
 * Run the red-first tester's session over a throwaway copy of
 * `deps.seed_root` and settle its answer against the contract. Refused, with
 * no model call, when the contract holds no item or the copy can't be made.
 * Nothing is written to the seed: each test's files come back in the outcome,
 * for the harness to try on the seed and place where it decides. A failure of
 * the call itself propagates as the engine threw it, for the caller to report
 * as its own phase, after the copy and the session's engine are gone.
 */
export async function run_red_first_tester(
  deps: RedFirstDeps,
  input: RedFirstInput,
  ctx: RunContext,
): Promise<TesterResult<RedFirstOutcome>> {
  const { config } = deps;
  if (input.items.length === 0) {
    return { ok: false, reason: 'the contract holds no item, so there is nothing to test' };
  }
  // The cold-load guard every Ollama seat takes, on the critic's server.
  if (config.critic_provider === 'ollama') {
    await prewarm_ollama_model(
      seat_base_url('ollama', config.critic_url, process.env),
      tester_model(config),
      ctx.abort,
    );
  }
  const ran = await with_build_copy(
    {
      build_root: deps.seed_root,
      linked_modules: deps.linked_modules,
      keep_out: deps.keep_out,
      prefix: COPY_PREFIX,
      ...(deps.temp_root !== undefined ? { temp_root: deps.temp_root } : {}),
    },
    async (copy) => {
      const held = deps.engine_for(copy.root);
      try {
        const seat = make_red_first_step({
          engine: held.engine,
          config,
          copy_root: copy.root,
          seed_root: deps.seed_root,
          on_chunk: deps.on_chunk,
        });
        const result = await ctx.call(seat, red_first_prompt(config, copy.root, input.items));
        const settled = settle_tests(input.items, result.content, {
          copy_root: copy.root,
          seed_root: deps.seed_root,
          gate_paths: config.gate_paths,
        });
        return { settled, result };
      } finally {
        await held.dispose();
      }
    },
  );
  if (!ran.ok) return { ok: false, reason: `the tester's copy was refused: ${ran.reason}` };
  if (!ran.value.settled.ok) return ran.value.settled;
  return { ok: true, value: { ...ran.value.settled.value, result: ran.value.result } };
}
