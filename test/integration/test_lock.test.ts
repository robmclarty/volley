/**
 * The lock on the red-first tests, end to end: the tester's accepted tests
 * are hashed and copied into the run folder before the first build, with no
 * commit in the workspace (D37 (no-caller-commits)), and a build that edits
 * or deletes one finds it put back before its check runs, the summary naming
 * the file. A builder's edit to a gate file the tester didn't write is still
 * only reported, as `gate_edits.test.ts` has it.
 *
 * The full run doesn't compose the red-first step yet, so this runs it as a
 * caller's flow would, then hands its state to the build flow as the state it
 * starts from.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run } from 'fascicle';
import { parse_items } from '../../src/contract/index.js';
import { build_flow, red_first_step } from '../../src/flow.js';
import type { LoopOutcome } from '../../src/flow.js';
import { TEST_LOCK_FILE } from '../../src/iteration.js';
import { initial_state } from '../../src/loop_state.js';
import { build_run_summary } from '../../src/summary.js';
import { run_result_from_state } from '../../src/iteration.js';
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
    '- **C1 (seed-test-runs)**: `test/seed.test.sh` exits 0.',
  ].join('\n'),
);

/** The tester's test for S1: red on the seed, green once the feature is
 * written. It is also the run's check. */
const FEATURE_TEST = 'test -f src/feature.mjs\n';
const FEATURE_PATH = 'test/feature.test.sh';
const FIXTURE_PATH = 'test/fixtures/feature.txt';

/** A seed with a gate file of its own, which no tester wrote. */
function seeded(): { workspace: string; cleanup: () => void } {
  const made = temp_git_workspace();
  write(made.workspace, 'cli.js', 'console.log("ledger");\n');
  write(made.workspace, 'test/seed.test.sh', 'exit 0\n');
  git(made.workspace, ['add', '-A']);
  git(made.workspace, ['commit', '-q', '-m', 'seed']);
  return made;
}

type Fixture = { workspace: string; config: ResolvedConfig; run_dir: string; cleanup: () => void };

function fixture(overrides: Partial<ResolvedConfig> = {}, full_run = true): Fixture {
  const { workspace, cleanup } = seeded();
  const state_dir = mkdtempSync(join(tmpdir(), 'volley-test-state-'));
  const config = test_config({
    workspace,
    state_dir,
    ...(full_run ? { verify: 'always' as const } : {}),
    critic_preset: 'none',
    critic_provider: 'lmstudio',
    critic_model: 'qwen',
    check: `sh ${FEATURE_PATH}`,
    check_resolved: 'command',
    max_iterations: 1,
    max_cost_usd: 20,
    ...overrides,
  });
  const run_dir = run_state_dir(config);
  mkdirSync(run_dir, { recursive: true });
  return {
    workspace,
    config,
    run_dir,
    cleanup: () => {
      rmSync(state_dir, { recursive: true, force: true });
      cleanup();
    },
  };
}

/** The red-first step over the fixture's workspace, its tester writing the
 * feature test (with a fixture file beside it) and a guard for C1. */
async function red_first(f: Fixture): Promise<LoopState> {
  let content: TestsOutput = { tests: [], untested: [] };
  const engine = mock_engine((): MockReply => ({
    get content() {
      return content;
    },
    cost_usd: 0.05,
    effect: async (opts) => {
      const tools = Object.fromEntries((opts.tools ?? []).map((tool) => [tool.name, tool]));
      await tools['write_file']?.execute({ path: FEATURE_PATH, content: FEATURE_TEST }, tool_ctx);
      await tools['write_file']?.execute({ path: FIXTURE_PATH, content: 'FIXTURE\n' }, tool_ctx);
      await tools['write_file']?.execute({ path: 'test/guard.test.sh', content: 'sh test/seed.test.sh\n' }, tool_ctx);
      content = {
        tests: [
          { item: 'S1', files: [FEATURE_PATH, FIXTURE_PATH], command: `sh ${FEATURE_PATH}`, checks: 'the feature exists' },
          { item: 'C1', files: ['test/guard.test.sh'], command: 'sh test/guard.test.sh', checks: 'the seed test runs' },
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

/** One round of the build flow from the red-first state, the builder's
 * session standing in as `effect`. */
async function build(f: Fixture, start: LoopState, effect: (root: string) => void): Promise<LoopOutcome> {
  const engine = mock_engine((): MockReply => ({
    content: 'built it',
    cost_usd: 0.1,
    effect: () => effect(f.workspace),
  }));
  const flow = build_flow(
    {
      config: f.config,
      renderer: silent_renderer(),
      baseline: git(f.workspace, ['rev-parse', 'HEAD']),
      seats: { builder: { engine }, critic: { engine } },
      bash_executor: null,
    },
    null,
  );
  return run(flow, { resume_from: start }, { install_signal_handlers: false });
}

type IterationSummary = {
  restored_tests: Array<{ item: string; path: string; was: string }>;
  changes: { gate_edits: string[] } | null;
  check: { ok: boolean } | null;
};

function iteration_summary(f: Fixture): IterationSummary {
  return JSON.parse(readFileSync(join(f.run_dir, 'iterations', '001', 'summary.json'), 'utf8')) as IterationSummary;
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

const write_feature = (root: string): void => write(root, 'src/feature.mjs', 'export const feature = 1;\n');

describe('the lock on accepted red-first tests', () => {
  it('hashes and copies every accepted file into the run folder before the first build, and commits nothing', async () => {
    const f = fixture({ git_checkpoints: true });
    try {
      const head = git(f.workspace, ['rev-parse', 'HEAD']);
      const state = await red_first(f);

      const lock = state.red_first?.lock;
      expect(lock).toEqual([
        { item: 'S1', path: FEATURE_PATH, sha256: sha256(FEATURE_TEST), copy: `tests/locked/${FEATURE_PATH}.archived` },
        { item: 'S1', path: FIXTURE_PATH, sha256: sha256('FIXTURE\n'), copy: `tests/locked/${FIXTURE_PATH}.archived` },
        {
          item: 'C1',
          path: 'test/guard.test.sh',
          sha256: sha256('sh test/seed.test.sh\n'),
          copy: 'tests/locked/test/guard.test.sh.archived',
        },
      ]);
      expect(JSON.parse(readFileSync(join(f.run_dir, TEST_LOCK_FILE), 'utf8'))).toEqual({ files: lock });
      for (const file of lock ?? []) {
        expect(sha256(readFileSync(join(f.run_dir, file.copy), 'utf8'))).toBe(file.sha256);
      }

      // The tests are in the workspace, uncommitted, even under `--git`: the
      // copy holds them, never a commit on the caller's branch.
      expect(git(f.workspace, ['rev-parse', 'HEAD'])).toBe(head);
      expect(git(f.workspace, ['status', '--porcelain', '--untracked-files=all']).split('\n').toSorted()).toEqual([
        `?? ${FEATURE_PATH}`,
        `?? ${FIXTURE_PATH}`,
        '?? test/guard.test.sh',
      ]);
      expect(state.restored_tests).toEqual([]);
    } finally {
      f.cleanup();
    }
  });

  it('restores a test the build edited before the check runs, and the summary names the file', async () => {
    const f = fixture();
    try {
      const start = await red_first(f);
      // The tamper: the builder makes the check pass by rewriting the test.
      const outcome = await build(f, start, (root) => write(root, FEATURE_PATH, 'exit 0\n'));

      expect(readFileSync(join(f.workspace, FEATURE_PATH), 'utf8')).toBe(FEATURE_TEST);
      // The check ran the tester's test, so the tamper bought nothing.
      expect(outcome.value.check?.ok).toBe(false);
      expect(outcome.value.restored_tests).toEqual([{ item: 'S1', path: FEATURE_PATH, was: 'edited' }]);

      const archived = iteration_summary(f);
      expect(archived.restored_tests).toEqual([{ item: 'S1', path: FEATURE_PATH, was: 'edited' }]);
      // The build did make the edit, so it is on the record as one.
      expect(archived.changes?.gate_edits).toEqual([FEATURE_PATH]);
      expect(archived.check?.ok).toBe(false);

      const summary = build_run_summary(f.config, run_result_from_state(f.config, outcome.value, 'running', null));
      expect(summary.comparison.restored_tests).toEqual([FEATURE_PATH]);
      expect(summary.comparison.gate_edits).toEqual([FEATURE_PATH]);
    } finally {
      f.cleanup();
    }
  });

  it('restores a deleted test file, and a test put out of reach behind a link', async () => {
    const f = fixture();
    const elsewhere = mkdtempSync(join(tmpdir(), 'volley-test-elsewhere-'));
    try {
      const start = await red_first(f);
      const outcome = await build(f, start, (root) => {
        write_feature(root);
        rmSync(join(root, FIXTURE_PATH));
        // The fixtures directory swapped for a link: the restore must not
        // write through it.
        rmSync(join(root, 'test', 'fixtures'), { recursive: true });
        symlinkSync(elsewhere, join(root, 'test', 'fixtures'));
        write(root, 'test/guard.test.sh', 'exit 0\n');
      });

      expect(outcome.value.restored_tests).toEqual([
        { item: 'S1', path: FIXTURE_PATH, was: 'deleted' },
        { item: 'C1', path: 'test/guard.test.sh', was: 'edited' },
      ]);
      expect(readFileSync(join(f.workspace, FIXTURE_PATH), 'utf8')).toBe('FIXTURE\n');
      expect(readFileSync(join(f.workspace, 'test/guard.test.sh'), 'utf8')).toBe('sh test/seed.test.sh\n');
      expect(existsSync(join(elsewhere, 'feature.txt'))).toBe(false);
      // The honest half of the build stands, and the check is green on it.
      expect(outcome.value.check?.ok).toBe(true);
      expect(outcome.converged).toBe(true);
      const summary = build_run_summary(f.config, run_result_from_state(f.config, outcome.value, 'success', null));
      expect(summary.comparison.restored_tests).toEqual([FIXTURE_PATH, 'test/guard.test.sh']);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
      f.cleanup();
    }
  });

  it('only reports an edit to a gate file the tester did not write, and restores nothing for a build that left the tests alone', async () => {
    const f = fixture();
    try {
      const start = await red_first(f);
      const outcome = await build(f, start, (root) => {
        write_feature(root);
        write(root, 'test/seed.test.sh', 'echo rewritten\n');
      });

      // The seed's own test keeps the builder's edit: it isn't locked.
      expect(readFileSync(join(f.workspace, 'test/seed.test.sh'), 'utf8')).toBe('echo rewritten\n');
      expect(outcome.value.restored_tests).toEqual([]);
      const archived = iteration_summary(f);
      expect(archived.changes?.gate_edits).toEqual(['test/seed.test.sh']);
      expect(archived.restored_tests).toEqual([]);
      expect(outcome.value.check?.ok).toBe(true);
    } finally {
      f.cleanup();
    }
  });

  it('fails the build phase rather than gate on a test whose locked copy was changed', async () => {
    const f = fixture();
    try {
      const start = await red_first(f);
      writeFileSync(join(f.run_dir, `tests/locked/${FEATURE_PATH}.archived`), 'exit 0\n');
      await expect(build(f, start, (root) => write(root, FEATURE_PATH, 'exit 0\n'))).rejects.toMatchObject({
        kind: 'phase_error',
        phase: 'builder',
        message: expect.stringContaining(`the lock's copy of ${FEATURE_PATH} no longer matches its hash`),
      });
    } finally {
      f.cleanup();
    }
  });

  it('leaves a run without red-first tests as it was: nothing locked, nothing restored', async () => {
    const f = fixture({}, false);
    try {
      write(f.workspace, FEATURE_PATH, FEATURE_TEST);
      git(f.workspace, ['add', '-A']);
      git(f.workspace, ['commit', '-q', '-m', 'a test of the caller\'s own']);
      const outcome = await build(f, initial_state(), (root) => write(root, FEATURE_PATH, 'exit 0\n'));
      expect(readFileSync(join(f.workspace, FEATURE_PATH), 'utf8')).toBe('exit 0\n');
      expect(outcome.value.restored_tests).toEqual([]);
      expect(existsSync(join(f.run_dir, TEST_LOCK_FILE))).toBe(false);
      expect(iteration_summary(f).changes?.gate_edits).toEqual([FEATURE_PATH]);
    } finally {
      f.cleanup();
    }
  });
});
