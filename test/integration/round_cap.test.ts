/**
 * The round cap and the one restart under `--verify always`, end to end on a
 * scripted engine (`research/specs/volley-spec-v4.md`, part 6): three rounds,
 * one restart with a fresh builder, then stop. Under `--worktree`, rounds
 * that end at the cap with the work not accepted, or the same failure in two
 * consecutive rounds (D41 (repeat-restarts) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`),
 * send the worktree back to the seed plus the locked tests, and a builder
 * told nothing of those rounds gets as many again, with the contract and the
 * recorded commands kept. With no worktree nothing is reset and the run stops
 * at the cap (D37 (no-caller-commits)). A resumed run lands in the half it
 * stopped in.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_FULL_RUN_ROUNDS, DEFAULT_MAX_ITERATIONS, resolve_config } from '../../src/config.js';
import { load_resume_state } from '../../src/iteration.js';
import { restart_due, rounds_remain, run_verdict_of } from '../../src/loop_state.js';
import { run_volley } from '../../src/orchestrator.js';
import type { TestsOutput } from '../../src/tester/run.js';
import type { ReportOutput } from '../../src/verifier/run.js';
import type { LoopState, ResolvedConfig } from '../../src/types.js';
import { run_state_dir } from '../../src/workspace.js';
import { worktree_path } from '../../src/worktree.js';
import { silent_renderer, temp_git_workspace, test_config } from '../helpers/harness.js';
import { mock_engine, prompt_text } from '../helpers/mock_engine.js';
import type { MockCall, MockReply } from '../helpers/mock_engine.js';

const tool_ctx = { abort: new AbortController().signal, tool_call_id: 't', step_index: 0 } as const;

function git(workspace: string, args: string[]): void {
  const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
}

function write(root: string, path: string, content: string): void {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** Every file under `root`, as sorted paths from it, git's own aside. */
function files_in(root: string, under = ''): string[] {
  return readdirSync(join(root, under), { withFileTypes: true })
    .filter((entry) => entry.name !== '.git')
    .flatMap((entry) => (entry.isDirectory() ? files_in(root, join(under, entry.name)) : [join(under, entry.name)]))
    .toSorted();
}

type Seat = 'contract' | 'tester' | 'builder' | 'review' | 'verifier';

function seat_of(call: MockCall): Seat {
  const system = typeof call.opts.system === 'string' ? call.opts.system : '';
  if (system.startsWith('You are the contract writer')) return 'contract';
  if (system.startsWith('You are the tester')) return 'tester';
  if (system.startsWith('You are the verifier')) return 'verifier';
  if (system.startsWith('You are the reviewer')) return 'review';
  return 'builder';
}

type Fixture = {
  workspace: string;
  /** Where the builder writes: the worktree under `--worktree`, else the
   * workspace. */
  root: string;
  state_dir: string;
  config: ResolvedConfig;
  cleanup: () => void;
};

function fixture(options: { worktree: boolean; run_id?: string }): Fixture {
  const made = temp_git_workspace();
  write(made.workspace, 'README.md', 'the seed\n');
  git(made.workspace, ['add', '-A']);
  git(made.workspace, ['commit', '-q', '-m', 'seed']);
  const state_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-cap-state-')));
  const config = test_config({
    workspace: made.workspace,
    state_dir,
    ...(options.run_id !== undefined ? { run_id: options.run_id } : {}),
    prompt: 'write src/alpha.txt and src/beta.txt',
    criteria: '',
    verify: 'always',
    // The fixture's check is red until the build, by design (D67 (seed-gate-first)).
    seed_gate: 'red-ok',
    critic_preset: 'none',
    critic_provider: 'lmstudio',
    critic_model: 'qwen',
    allow_unsandboxed_builder: true,
    check: 'for f in test/*.test.sh; do sh "$f" || exit 1; done',
    check_resolved: 'command',
    max_iterations: DEFAULT_FULL_RUN_ROUNDS,
    worktree: options.worktree,
  });
  mkdirSync(run_state_dir(config), { recursive: true });
  return {
    workspace: made.workspace,
    root: options.worktree ? worktree_path(made.workspace) : made.workspace,
    state_dir,
    config,
    cleanup: () => {
      rmSync(state_dir, { recursive: true, force: true });
      made.cleanup();
    },
  };
}

const TEXT = {
  S1: 'ALPHA-0a1: running it writes src/alpha.txt.',
  S2: 'BETA-0b2: running it writes src/beta.txt.',
} as const;
const COMMAND = { S1: 'test -f src/alpha.txt', S2: 'test -f src/beta.txt' } as const;
const MARKER_TEST = 'test -f src/marker.txt\n';

/** What a build leaves beside the marker the visible test wants. */
type Build = { alpha: boolean; beta: boolean };

type Script = {
  builds: (build: number) => Build;
  /** The build whose session dies, standing in for an interrupted run. */
  dies_at?: number;
  /** The build this engine's first builder session is, on a resumed run. */
  first_build?: number;
};

/** What a builder session found in the build root before it wrote. */
type Found = { build: number; files: string[]; marker_test: string | null };

function engine_for(f: Fixture, script: Script): { engine: ReturnType<typeof mock_engine>; found: Found[] } {
  let build = (script.first_build ?? 1) - 1;
  let plan: Build = { alpha: false, beta: false };
  const found: Found[] = [];
  const engine = mock_engine((call) => {
    const seat = seat_of(call);
    if (seat === 'contract') {
      return {
        content: {
          items: [
            { kind: 'S', slug: 'alpha', text: TEXT.S1 },
            { kind: 'S', slug: 'beta', text: TEXT.S2 },
          ],
        },
        cost_usd: 0.01,
      };
    }
    if (seat === 'tester') {
      let content: TestsOutput = { tests: [], untested: [] };
      return {
        get content() {
          return content;
        },
        effect: async (opts) => {
          const tools = Object.fromEntries((opts.tools ?? []).map((tool) => [tool.name, tool]));
          await tools['write_file']?.execute({ path: 'test/marker.test.sh', content: MARKER_TEST }, tool_ctx);
          content = {
            tests: [{ item: 'S1', files: ['test/marker.test.sh'], command: 'sh test/marker.test.sh', checks: 'the marker' }],
            untested: [{ item: 'S2', reason: 'the verifier tries it' }],
          };
        },
      };
    }
    if (seat === 'review') return { content: { leads: [] }, cost_usd: 0.005 };
    if (seat === 'verifier') {
      // One result for each item the pass was handed, by the one command
      // that shows it, claimed as the build in front of it has it.
      const prompt = prompt_text(call);
      const results = (['S1', 'S2'] as const)
        .filter((id) => prompt.includes(TEXT[id]))
        .map((id) => {
          const there = id === 'S1' ? plan.alpha : plan.beta;
          return { item: id, status: there ? ('pass' as const) : ('fail' as const), command: COMMAND[id], saw: there ? 'there' : 'missing' };
        });
      return { content: { results, findings: [] } satisfies ReportOutput, cost_usd: 0.02 };
    }
    build += 1;
    const number = build;
    if (script.dies_at === number) return { content: '', error: new Error(`build ${String(number)} died`) };
    return {
      content: 'built it',
      cost_usd: 0.1,
      effect: () => {
        let marker_test: string | null = null;
        try {
          marker_test = readFileSync(join(f.root, 'test/marker.test.sh'), 'utf8');
        } catch {
          // Not there: a resumed run's fresh worktree, before the lock puts it back.
        }
        found.push({ build: number, files: files_in(f.root), marker_test });
        plan = script.builds(number);
        write(f.root, 'src/marker.txt', 'marker\n');
        write(f.root, 'src/round.txt', `${String(number)}\n`);
        if (plan.alpha) write(f.root, 'src/alpha.txt', 'alpha\n');
        else rmSync(join(f.root, 'src/alpha.txt'), { force: true });
        if (plan.beta) write(f.root, 'src/beta.txt', 'beta\n');
        else rmSync(join(f.root, 'src/beta.txt'), { force: true });
      },
    } satisfies MockReply;
  });
  return { engine, found };
}

function run(f: Fixture, engine: ReturnType<typeof mock_engine>, resume: LoopState | null = null) {
  return run_volley(f.config, { renderer: silent_renderer(), engine, install_signal_handlers: false }, resume);
}

function resumed(f: Fixture) {
  return load_resume_state(f.workspace, f.config.run_id, f.state_dir, { trust_config: true });
}

type Archived = {
  restart: { after_round: number; reason: string } | null;
  repeats: string[];
  regression: { results: Array<{ item: string; status: string; regression: { recorded_in: number } }> } | null;
};

function archived(f: Fixture, round: number): Archived {
  const path = join(run_state_dir(f.config), 'iterations', String(round).padStart(3, '0'), 'summary.json');
  return JSON.parse(readFileSync(path, 'utf8')) as Archived;
}

function prompts_of(engine: ReturnType<typeof mock_engine>, seat: Seat): string[] {
  return engine.calls.filter((call) => seat_of(call) === seat).map(prompt_text);
}

/** A builder's prompt with its iteration number taken out, to set two
 * rounds' prompts side by side. */
function unnumbered(prompt: string): string {
  return prompt.replace(/^ITERATION: \d+$/m, 'ITERATION: n');
}

const SEED_PLUS_LOCKED_TESTS = ['README.md', 'test/marker.test.sh'];

/** Each failure is fixed by the next build, which breaks the other item: a
 * failure is open after every round, and never the same one twice running. */
const ALTERNATING: Script = { builds: (build) => ({ alpha: build % 2 === 1, beta: build % 2 === 0 }) };

/** Beta is missing until build `fixed_at`: S2 fails the same way each round
 * before it. */
function beta_missing_until(fixed_at: number): Script {
  return { builds: (build) => ({ alpha: true, beta: build >= fixed_at }) };
}

describe('the round cap and the restart under --verify always', () => {
  it('goes back to the seed plus the locked tests after round 3, gives a fresh builder 3 more rounds, then stops', async () => {
    const f = fixture({ worktree: true });
    try {
      const { engine, found } = engine_for(f, ALTERNATING);
      const result = await run(f, engine);

      expect(result.status).toBe('not_converged');
      expect(result.iterations_completed).toBe(6);
      const builders = prompts_of(engine, 'builder');
      expect(builders).toHaveLength(6);
      // The contract and the tests are written once, and kept over the restart.
      expect(prompts_of(engine, 'contract')).toHaveLength(1);
      expect(prompts_of(engine, 'tester')).toHaveLength(1);

      // Builds 2 and 3 work on what the build before left; build 4 finds the
      // seed and the tester's locked test, as build 1 did.
      expect(found.map((entry) => entry.build)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(found[0]?.files).toEqual(SEED_PLUS_LOCKED_TESTS);
      expect(found[2]?.files).toContain('src/round.txt');
      expect(found[3]?.files).toEqual(SEED_PLUS_LOCKED_TESTS);
      expect(found[3]?.marker_test).toBe(MARKER_TEST);
      expect(found[4]?.files).toContain('src/round.txt');

      // The fresh builder hears nothing of rounds 1 to 3: its prompt is round
      // 1's but for the iteration's number. Round 5's hears round 4's failure.
      expect(builders[2]).toContain('CONFIRMED FAILURES');
      expect(builders[3]).not.toContain('CONFIRMED FAILURES');
      expect(unnumbered(builders[3] ?? '')).toBe(unnumbered(builders[0] ?? ''));
      expect(builders[3]).toContain(TEXT.S2);
      expect(builders[4]).toContain('CONFIRMED FAILURES');
      expect(builders[4]).toContain(`command: ${COMMAND.S1}`);

      // The recorded commands are kept: round 4 re-runs the record round 3
      // left before any model call (build 4 has beta and no alpha, so S1's
      // pass now fails and S2's failure is fixed), and its verifier's pass
      // is a narrow one.
      expect(archived(f, 3).restart).toBeNull();
      const fourth = archived(f, 4);
      expect(fourth.restart).toEqual({ after_round: 3, reason: 'round_cap' });
      expect(fourth.regression?.results.map((entry) => [entry.item, entry.status])).toEqual([
        ['S1', 'fail'],
        ['S2', 'pass'],
      ]);
      for (const entry of fourth.regression?.results ?? []) expect(entry.regression.recorded_in).toBeLessThanOrEqual(3);
      expect(prompts_of(engine, 'verifier')[3]).toContain('ROUND 4: A NARROW PASS');
      expect(archived(f, 6).restart).toEqual({ after_round: 3, reason: 'round_cap' });

      // Nothing is left to resume: both halves are spent.
      const state = resumed(f).state;
      expect(restart_due(f.config, state)).toBe(false);
      expect(rounds_remain(f.config, state)).toBe(false);
    } finally {
      f.cleanup();
    }
  });

  it('restarts early when the same failure shows in two consecutive rounds', async () => {
    const f = fixture({ worktree: true });
    try {
      // Build 4, the fresh builder's second, is the first to write beta.
      const { engine, found } = engine_for(f, beta_missing_until(4));
      const result = await run(f, engine);

      expect(result.status).toBe('satisfied');
      expect(result.iterations_completed).toBe(4);
      expect(archived(f, 1).repeats).toEqual([]);
      expect(archived(f, 2).repeats).toEqual(['contract_item:S2']);
      expect(archived(f, 2).restart).toBeNull();
      expect(archived(f, 3).restart).toEqual({ after_round: 2, reason: 'repeat_failure' });

      // Round 3's builder starts from the seed and hears nothing of S2's
      // two failures; round 4's hears of round 3's.
      expect(found[2]?.files).toEqual(SEED_PLUS_LOCKED_TESTS);
      const builders = prompts_of(engine, 'builder');
      expect(builders).toHaveLength(4);
      expect(builders[1]).toContain('CONFIRMED FAILURES');
      expect(unnumbered(builders[2] ?? '')).toBe(unnumbered(builders[0] ?? ''));
      expect(builders[3]).toContain('CONFIRMED FAILURES');
    } finally {
      f.cleanup();
    }
  });

  it('stops at round 3 with no restart and no reset when there is no worktree', async () => {
    const f = fixture({ worktree: false });
    try {
      const { engine, found } = engine_for(f, beta_missing_until(99));
      const result = await run(f, engine);

      expect(result.status).toBe('needs_person');
      expect(result.iterations_completed).toBe(3);
      expect(prompts_of(engine, 'builder')).toHaveLength(3);
      // The same failure twice running restarts nothing here: the run goes
      // on to its cap, each build on the last one's work.
      expect(archived(f, 2).repeats).toEqual(['contract_item:S2']);
      expect(archived(f, 3).restart).toBeNull();
      expect(found[2]?.files).toContain('src/round.txt');
      // The caller's workspace is as the last build left it.
      expect(readFileSync(join(f.workspace, 'src/round.txt'), 'utf8')).toBe('3\n');
      expect(readFileSync(join(f.workspace, 'src/alpha.txt'), 'utf8')).toBe('alpha\n');

      const state = resumed(f).state;
      expect(restart_due(f.config, state)).toBe(false);
      expect(rounds_remain(f.config, state)).toBe(false);
      // With no restart to take, the same failure twice running is a
      // person's to rule on, and the run says which.
      expect(run_verdict_of(state, false)).toEqual({
        status: 'needs_person',
        needs_person: { reason: 'same_failure_again', subjects: ['S2'] },
        reasons: ['the same failure again in two rounds running: S2'],
      });
    } finally {
      f.cleanup();
    }
  });

  it('needs a person when the same failure comes back after the restart, and says which', async () => {
    const f = fixture({ worktree: true });
    try {
      const { engine } = engine_for(f, beta_missing_until(99));
      const result = await run(f, engine);

      // Rounds 1 and 2 fail the same way, which restarts the run early; the
      // fresh builder's rounds fail on it again, and the cap ends the half.
      expect(result.status).toBe('needs_person');
      expect(result.iterations_completed).toBe(5);
      expect(archived(f, 3).restart).toEqual({ after_round: 2, reason: 'repeat_failure' });
      const state = resumed(f).state;
      expect(run_verdict_of(state, false)).toEqual({
        status: 'needs_person',
        needs_person: { reason: 'same_failure_again', subjects: ['S2'] },
        reasons: ['the same failure again after the restart: S2'],
      });
    } finally {
      f.cleanup();
    }
  });

  it('resumes after the restart into the second half, with no second restart', async () => {
    const f = fixture({ worktree: true, run_id: 'cap-resume-second' });
    try {
      const first = engine_for(f, { ...ALTERNATING, dies_at: 5 });
      await expect(run(f, first.engine)).rejects.toThrow('build 5 died');

      const resume = resumed(f);
      expect(resume.iterations_completed).toBe(4);
      expect(resume.state.restart).toEqual({ after_round: 3, reason: 'round_cap' });
      expect(restart_due(f.config, resume.state)).toBe(false);
      expect(rounds_remain(f.config, resume.state)).toBe(true);

      const second = engine_for(f, { ...ALTERNATING, first_build: 5 });
      const result = await run(f, second.engine, resume.state);

      // Rounds 5 and 6 are all the second half has left.
      expect(result.status).toBe('not_converged');
      expect(result.iterations_completed).toBe(6);
      const builders = prompts_of(second.engine, 'builder');
      expect(builders).toHaveLength(2);
      expect(prompts_of(second.engine, 'contract')).toHaveLength(0);
      expect(prompts_of(second.engine, 'tester')).toHaveLength(0);
      // Round 5's builder is no fresh one: it hears round 4's failure.
      expect(builders[0]).toContain('CONFIRMED FAILURES');
      expect(archived(f, 6).restart).toEqual({ after_round: 3, reason: 'round_cap' });
    } finally {
      f.cleanup();
    }
  });

  it('resumes a run stopped at the restart by taking it, then the whole second half', async () => {
    const f = fixture({ worktree: true, run_id: 'cap-resume-restart' });
    try {
      const first = engine_for(f, { ...ALTERNATING, dies_at: 4 });
      await expect(run(f, first.engine)).rejects.toThrow('build 4 died');

      const resume = resumed(f);
      expect(resume.iterations_completed).toBe(3);
      expect(resume.state.restart).toBeNull();
      expect(restart_due(f.config, resume.state)).toBe(true);
      expect(rounds_remain(f.config, resume.state)).toBe(true);

      const second = engine_for(f, { ...ALTERNATING, first_build: 4 });
      const result = await run(f, second.engine, resume.state);

      expect(result.status).toBe('not_converged');
      expect(result.iterations_completed).toBe(6);
      const builders = prompts_of(second.engine, 'builder');
      expect(builders).toHaveLength(3);
      // Round 4's builder is the fresh one, on the seed plus the locked tests.
      expect(builders[0]).not.toContain('CONFIRMED FAILURES');
      expect(second.found[0]?.files).toEqual(SEED_PLUS_LOCKED_TESTS);
      expect(builders[1]).toContain('CONFIRMED FAILURES');
      expect(archived(f, 4).restart).toEqual({ after_round: 3, reason: 'round_cap' });
    } finally {
      f.cleanup();
    }
  });

  it('caps a full run at 3 rounds unless the caller says, and every other run at 10', () => {
    const f = fixture({ worktree: false });
    try {
      const raw = { prompt: 'do it', workspace: f.workspace, criteria: 'done' };
      const options = { state_dir: f.state_dir, env: {} };
      expect(resolve_config({ ...raw, verify: 'always' }, options).max_iterations).toBe(DEFAULT_FULL_RUN_ROUNDS);
      expect(DEFAULT_FULL_RUN_ROUNDS).toBe(3);
      expect(resolve_config({ ...raw, verify: 'always', max_iterations: 5 }, options).max_iterations).toBe(5);
      expect(resolve_config(raw, options).max_iterations).toBe(DEFAULT_MAX_ITERATIONS);
    } finally {
      f.cleanup();
    }
  });
});
