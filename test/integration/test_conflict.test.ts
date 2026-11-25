/**
 * A test the builder flags as conflicting with the goal, end to end: under
 * `--verify always` the builder's system prompt says it may write
 * `VOLLEY_TEST_CONFLICT.md` naming an item, the harness lifts the file out of
 * the build root into the iteration's archive, and the run halts on it as
 * needs a person, the item named (D13 (conflict-by-file)), with exit 9 (D31
 * (status-exit-codes)). With the flag off, the builder's system prompt is
 * the one it always was and the file is only part of the work.
 *
 * The full run doesn't compose the red-first step yet, so, as
 * `test_lock.test.ts` does, this runs it as a caller's flow would and hands
 * its state to the build flow.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run } from 'fascicle';
import {
  builder_presets_dir,
  compose_builder_system,
  compose_builder_system_local,
  TEST_CONFLICT_FILE,
} from '../../src/builder.js';
import { parse_items } from '../../src/contract/index.js';
import { exit_code_for_status, EXIT_NEEDS_PERSON } from '../../src/exit_codes.js';
import { build_flow, red_first_step } from '../../src/flow.js';
import type { LoopOutcome } from '../../src/flow.js';
import { initial_state, run_verdict_of, status_of } from '../../src/loop_state.js';
import type { TestsOutput } from '../../src/tester/run.js';
import type { ContractItem, LoopState, ResolvedConfig } from '../../src/types.js';
import { run_state_dir } from '../../src/workspace.js';
import { silent_renderer, temp_git_workspace, test_config } from '../helpers/harness.js';
import { mock_engine } from '../helpers/mock_engine.js';
import type { MockReply } from '../helpers/mock_engine.js';

const tool_ctx = { abort: new AbortController().signal, tool_call_id: 't', step_index: 0 } as const;

function git(workspace: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function write(root: string, path: string, content: string): void {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), content);
}

function items_of(markdown: string): ContractItem[] {
  const parsed = parse_items(markdown, 'contract');
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.value;
}

const ITEMS = items_of(
  [
    '- **S1 (feature-exists)**: `src/feature.mjs` exists.',
    '- **S2 (other-exists)**: `src/other.mjs` exists.',
  ].join('\n'),
);

const FEATURE_PATH = 'test/feature.test.sh';
const OTHER_PATH = 'test/other.test.sh';
/** The run's check: both tests. */
const CHECK = `sh ${FEATURE_PATH} && sh ${OTHER_PATH}`;

/** Today's `claude_cli` builder system prompt, word for word. */
const CLI_SYSTEM_TODAY = [
  'You are the builder inside the volley harness: an autonomous agent',
  'iterating on a workspace until it satisfies a task and its acceptance',
  'criteria. Work directly in the current working directory. Plan',
  'internally, make the changes, and verify your own work before finishing.',
].join('\n');

/** Today's local builder system prompt for volley's own tools, one call a
 * turn, word for word: the identity, then the harness append as it is. */
function local_system_today(): string {
  const identity = [
    'You are the builder inside the volley harness: an autonomous agent',
    'iterating on a workspace until it satisfies a task and its acceptance',
    'criteria.',
  ].join('\n');
  const append = readFileSync(join(builder_presets_dir(), 'harness_append_local.md'), 'utf8');
  return `${identity}\n\n${append.trimEnd()}`;
}

type Fixture = { workspace: string; config: ResolvedConfig; run_dir: string; cleanup: () => void };

function fixture(overrides: Partial<ResolvedConfig> = {}, full_run = true): Fixture {
  const made = temp_git_workspace();
  write(made.workspace, 'README.md', 'the seed\n');
  git(made.workspace, ['add', '-A']);
  git(made.workspace, ['commit', '-q', '-m', 'seed']);
  const state_dir = mkdtempSync(join(tmpdir(), 'volley-conflict-state-'));
  const config = test_config({
    workspace: made.workspace,
    state_dir,
    ...(full_run ? { verify: 'always' as const } : {}),
    critic_preset: 'none',
    critic_provider: 'lmstudio',
    critic_model: 'qwen',
    check: CHECK,
    check_resolved: 'command',
    max_iterations: 3,
    max_cost_usd: 20,
    ...overrides,
  });
  const run_dir = run_state_dir(config);
  mkdirSync(run_dir, { recursive: true });
  return {
    workspace: made.workspace,
    config,
    run_dir,
    cleanup: () => {
      rmSync(state_dir, { recursive: true, force: true });
      made.cleanup();
    },
  };
}

/** The red-first step, its tester writing one test per item, each red on the
 * seed. */
async function red_first(f: Fixture): Promise<LoopState> {
  let content: TestsOutput = { tests: [], untested: [] };
  const engine = mock_engine((): MockReply => ({
    get content() {
      return content;
    },
    cost_usd: 0.05,
    effect: async (opts) => {
      const tools = Object.fromEntries((opts.tools ?? []).map((tool) => [tool.name, tool]));
      await tools['write_file']?.execute({ path: FEATURE_PATH, content: 'test -f src/feature.mjs\n' }, tool_ctx);
      await tools['write_file']?.execute({ path: OTHER_PATH, content: 'test -f src/other.mjs\n' }, tool_ctx);
      content = {
        tests: [
          { item: 'S1', files: [FEATURE_PATH], command: `sh ${FEATURE_PATH}`, checks: 'the feature exists' },
          { item: 'S2', files: [OTHER_PATH], command: `sh ${OTHER_PATH}`, checks: 'the other exists' },
        ],
        untested: [],
      };
    },
  }));
  const flow = red_first_step({
    config: f.config,
    renderer: silent_renderer(),
    baseline: git(f.workspace, ['rev-parse', 'HEAD']),
    tester_engine: () => ({ engine, dispose: async () => {} }),
  });
  return run(flow, { round: initial_state(), items: ITEMS }, { install_signal_handlers: false });
}

type Built = { outcome: LoopOutcome; systems: string[]; warnings: string[] };

/** The build flow from `start`, build `n`'s session standing in as
 * `effect(n, root)`, recording each builder call's system prompt and every
 * warning the operator was shown. */
async function build(f: Fixture, start: LoopState, effect: (n: number, root: string) => void): Promise<Built> {
  const systems: string[] = [];
  const warnings: string[] = [];
  let builds = 0;
  const engine = mock_engine((call): MockReply => ({
    content: 'built it',
    cost_usd: 0.1,
    effect: () => {
      builds += 1;
      systems.push(String(call.opts.system));
      effect(builds, f.workspace);
    },
  }));
  const renderer = { ...silent_renderer(), warn: (message: string) => warnings.push(message) };
  const flow = build_flow(
    {
      config: f.config,
      renderer,
      baseline: git(f.workspace, ['rev-parse', 'HEAD']),
      seats: { builder: { engine }, critic: { engine } },
      bash_executor: null,
    },
    null,
  );
  const outcome = await run(flow, { resume_from: start }, { install_signal_handlers: false });
  return { outcome, systems, warnings };
}

function iteration_summary(f: Fixture, n: number): Record<string, unknown> {
  const dir = join(f.run_dir, 'iterations', String(n).padStart(3, '0'));
  return JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8')) as Record<string, unknown>;
}

const NOTE = 'S2\n\nThe task says src/other.mjs must never be written, and S2 tests that it is.\n';

describe('a test the builder flags as conflicting with the goal', () => {
  it('is offered under --verify always, lifted into the archive, and halts the run as needs a person, the item named', async () => {
    const f = fixture();
    try {
      const start = await red_first(f);
      const { outcome, systems, warnings } = await build(f, start, (_n, root) => {
        write(root, 'src/feature.mjs', 'export const feature = 1;\n');
        write(root, TEST_CONFLICT_FILE, NOTE);
      });

      // The builder was told it may flag one, naming an item.
      expect(systems).toHaveLength(1);
      expect(systems[0]).toContain(TEST_CONFLICT_FILE);
      expect(systems[0]).toContain("the item's id on its first");
      expect(systems[0]?.startsWith(CLI_SYSTEM_TODAY)).toBe(true);

      // One build, then the halt: no second build, no check, no critic. The
      // guard stopped the loop, and the halt says why.
      expect(outcome.value.iteration).toBe(1);
      expect(outcome.value.halt).toBe('test_conflict');
      expect(outcome.value.test_conflict).toEqual({ item: 'S2', file: `iterations/001/${TEST_CONFLICT_FILE}` });
      expect(outcome.value.check?.ran).toBe(false);
      expect(outcome.value.check?.ok).toBe(false);
      expect(outcome.value.critic).toBeNull();
      const status = status_of(outcome.value, outcome.converged);
      expect(status).toBe('needs_person');
      expect(exit_code_for_status(status)).toBe(EXIT_NEEDS_PERSON);
      expect(EXIT_NEEDS_PERSON).toBe(9);

      // The file is out of the build root and in the archive, word for word,
      // and no part of the work's change.
      expect(existsSync(join(f.workspace, TEST_CONFLICT_FILE))).toBe(false);
      expect(readFileSync(join(f.run_dir, 'iterations', '001', TEST_CONFLICT_FILE), 'utf8')).toBe(NOTE);
      const summary = iteration_summary(f, 1);
      expect(summary['test_conflict']).toEqual({ item: 'S2', file: `iterations/001/${TEST_CONFLICT_FILE}` });
      expect(JSON.stringify(summary['changes'])).not.toContain(TEST_CONFLICT_FILE);
      expect(JSON.stringify(summary['changes'])).toContain('src/feature.mjs');

      // The operator is told which item, and where the note is.
      const said = warnings.find((line) => line.startsWith('test conflict:'));
      expect(said).toContain('the test for S2');
      expect(said).toContain('needs_person');
      expect(said).toContain(join(f.run_dir, 'iterations', '001', TEST_CONFLICT_FILE));
      expect(warnings.some((line) => line.includes('cost cap'))).toBe(false);
    } finally {
      f.cleanup();
    }
  });

  it('beats a green gate, and halts on a later build too', async () => {
    const f = fixture();
    try {
      const start = await red_first(f);
      // Build 1 leaves the gate red; build 2 makes it green and flags S1.
      const { outcome, systems } = await build(f, start, (n, root) => {
        if (n < 2) return;
        write(root, 'src/feature.mjs', 'export const feature = 1;\n');
        write(root, 'src/other.mjs', 'export const other = 1;\n');
        write(root, TEST_CONFLICT_FILE, 'the test for S1 checks a file name the task renames\n');
      });
      expect(systems).toHaveLength(2);
      expect(outcome.value.iteration).toBe(2);
      expect(outcome.value.test_conflict).toEqual({ item: 'S1', file: `iterations/002/${TEST_CONFLICT_FILE}` });
      expect(status_of(outcome.value, outcome.converged)).toBe('needs_person');
      expect(iteration_summary(f, 1)['test_conflict']).toBeNull();
    } finally {
      f.cleanup();
    }
  });

  it('reads two items on the first line as the two contradicting, and the run says which', async () => {
    const f = fixture();
    try {
      const start = await red_first(f);
      const { outcome, systems, warnings } = await build(f, start, (_n, root) => {
        write(root, TEST_CONFLICT_FILE, 'S1 S2\n\nS1 needs src/feature.mjs and S2 rules out any new file.\n');
      });
      expect(systems[0]).toContain("with both items' ids on its first line");
      expect(outcome.value.halt).toBe('test_conflict');
      expect(outcome.value.test_conflict).toEqual({
        item: 'S1',
        file: `iterations/001/${TEST_CONFLICT_FILE}`,
        contradicts: ['S1', 'S2'],
      });
      const status = status_of(outcome.value, outcome.converged, f.config);
      expect(status).toBe('needs_person');
      expect(exit_code_for_status(status)).toBe(EXIT_NEEDS_PERSON);
      expect(run_verdict_of(outcome.value, outcome.converged)).toEqual({
        status: 'needs_person',
        needs_person: { reason: 'items_contradict', subjects: ['S1', 'S2'] },
        reasons: ['two items contradict: S1 and S2'],
      });
      expect(warnings.find((line) => line.startsWith('test conflict:'))).toContain('S1 and S2 as contradicting each other');
    } finally {
      f.cleanup();
    }
  });

  it('reads one item named on the first line, and others only below it, as a test conflict', async () => {
    const f = fixture();
    try {
      const start = await red_first(f);
      const { outcome } = await build(f, start, (_n, root) => {
        write(root, TEST_CONFLICT_FILE, 'S2\n\nS2 tests a file S1 never needs.\n');
      });
      expect(outcome.value.test_conflict).toEqual({ item: 'S2', file: `iterations/001/${TEST_CONFLICT_FILE}` });
      expect(run_verdict_of(outcome.value, outcome.converged)?.needs_person).toEqual({ reason: 'test_conflict', subjects: ['S2'] });
    } finally {
      f.cleanup();
    }
  });

  it('still halts when the note names no item the run has a test for, with no item named', async () => {
    const f = fixture();
    try {
      const start = await red_first(f);
      const { outcome } = await build(f, start, (_n, root) => {
        write(root, TEST_CONFLICT_FILE, 'C9 is wrong, and so is S7\n');
      });
      expect(outcome.value.halt).toBe('test_conflict');
      expect(outcome.value.test_conflict).toEqual({ item: null, file: `iterations/001/${TEST_CONFLICT_FILE}` });
      expect(status_of(outcome.value, outcome.converged)).toBe('needs_person');
    } finally {
      f.cleanup();
    }
  });

  it('removes a link in the file\'s place unread, and still halts', async () => {
    const f = fixture();
    try {
      const start = await red_first(f);
      const secret = join(f.run_dir, 'secret.txt');
      writeFileSync(secret, 'S1 SECRET\n');
      const { outcome } = await build(f, start, (_n, root) => {
        symlinkSync(secret, join(root, TEST_CONFLICT_FILE));
      });
      expect(outcome.value.test_conflict?.item).toBeNull();
      expect(existsSync(join(f.workspace, TEST_CONFLICT_FILE))).toBe(false);
      expect(existsSync(secret)).toBe(true);
      const archived = readFileSync(join(f.run_dir, 'iterations', '001', TEST_CONFLICT_FILE), 'utf8');
      expect(archived).not.toContain('SECRET');
    } finally {
      f.cleanup();
    }
  });

  it('with the flag off, leaves the system prompt as it always was and the file as part of the work', async () => {
    const f = fixture({ check: 'test -f src/feature.mjs' }, false);
    try {
      const { outcome, systems } = await build(f, initial_state(), (_n, root) => {
        write(root, 'src/feature.mjs', 'export const feature = 1;\n');
        write(root, 'src/other.mjs', 'export const other = 1;\n');
        write(root, TEST_CONFLICT_FILE, NOTE);
      });
      expect(systems).toEqual([CLI_SYSTEM_TODAY]);
      expect(status_of(outcome.value, outcome.converged)).toBe('success');
      expect(outcome.value.test_conflict).toBeNull();
      expect(outcome.value.halt).toBeNull();
      expect(existsSync(join(f.workspace, TEST_CONFLICT_FILE))).toBe(true);
    } finally {
      f.cleanup();
    }
  });

  it('words both builder prompts the same with the flag off, and adds the section to each with it on', () => {
    expect(compose_builder_system()).toBe(CLI_SYSTEM_TODAY);
    expect(compose_builder_system(false)).toBe(CLI_SYSTEM_TODAY);
    expect(compose_builder_system_local()).toBe(local_system_today());
    expect(compose_builder_system_local('volley', 1, false)).toBe(local_system_today());
    expect(compose_builder_system(false)).not.toContain(TEST_CONFLICT_FILE);
    expect(compose_builder_system_local('acp', 4)).not.toContain(TEST_CONFLICT_FILE);

    const cli_on = compose_builder_system(true);
    expect(cli_on.startsWith(`${CLI_SYSTEM_TODAY}\n\n`)).toBe(true);
    expect(cli_on).toContain(TEST_CONFLICT_FILE);
    const local_on = compose_builder_system_local('volley', 1, true);
    expect(local_on.startsWith(`${local_system_today()}\n\n`)).toBe(true);
    expect(local_on).toContain(TEST_CONFLICT_FILE);
  });

  it('tells a local builder under --verify always, through the flow', async () => {
    const f = fixture({ builder_provider: 'lmstudio', builder_model: 'qwen' });
    try {
      const start = await red_first(f);
      const { systems } = await build(f, start, (_n, root) => {
        write(root, TEST_CONFLICT_FILE, 'S1\n');
      });
      expect(systems).toEqual([compose_builder_system_local('volley', f.config.builder_max_tool_calls, true)]);
    } finally {
      f.cleanup();
    }
  });
});
