/**
 * Narrow rounds under `--verify always`, end to end on a scripted engine
 * (`research/specs/volley-spec-v4.md`, part 6): from the second verified
 * round, the harness re-runs every command on the record in a clean copy of
 * the build before the round's review or verifier is called, with no model
 * call of its own. A recorded `pass` that now fails opens its item as a
 * confirmed failure, which no `pass` the verifier offers undoes. The
 * verifier's prompt then holds only the open items and findings, with what
 * the re-run showed of each, and the diff of what the fix changed.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run_volley } from '../../src/orchestrator.js';
import type { TestsOutput } from '../../src/tester/run.js';
import type { RecordedCommand } from '../../src/verifier/index.js';
import type { ReportOutput } from '../../src/verifier/run.js';
import type { FailureRecord, ResolvedConfig } from '../../src/types.js';
import { run_state_dir } from '../../src/workspace.js';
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

type Seat = 'contract' | 'tester' | 'builder' | 'review' | 'verifier';

function seat_of(call: MockCall): Seat {
  const system = typeof call.opts.system === 'string' ? call.opts.system : '';
  if (system.startsWith('You are the contract writer')) return 'contract';
  if (system.startsWith('You are the tester')) return 'tester';
  if (system.startsWith('You are the verifier')) return 'verifier';
  if (system.startsWith('You are the reviewer')) return 'review';
  return 'builder';
}

type Fixture = { workspace: string; config: ResolvedConfig; log: string; cleanup: () => void };

function fixture(): Fixture {
  const made = temp_git_workspace();
  write(made.workspace, 'README.md', 'the seed\n');
  git(made.workspace, ['add', '-A']);
  git(made.workspace, ['commit', '-q', '-m', 'seed']);
  const state_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-narrow-state-')));
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'volley-narrow-log-')));
  const config = test_config({
    workspace: made.workspace,
    state_dir,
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
    max_iterations: 3,
  });
  mkdirSync(run_state_dir(config), { recursive: true });
  return {
    workspace: made.workspace,
    config,
    log: join(scratch, 'runs.log'),
    cleanup: () => {
      rmSync(state_dir, { recursive: true, force: true });
      rmSync(scratch, { recursive: true, force: true });
      made.cleanup();
    },
  };
}

const ALPHA_TEXT = 'ALPHA-0a1: running it writes src/alpha.txt.';
const BETA_TEXT = 'BETA-0b2: running it writes src/beta.txt.';

/** A command that logs who ran it, in which build and from which directory,
 * then exits 0 only while `file` is there. */
function logged(f: Fixture, subject: string, file: string): string {
  return `printf '%s %s %s\\n' ${subject} "$(cat src/round.txt)" "$(pwd)" >> '${f.log}'; test -f ${file}`;
}

/** What each round's build leaves: the marker the visible test wants, the
 * build's number, and the files the script names. */
type Build = { alpha: boolean; beta: boolean };

type Script = {
  builds: (round: number) => Build;
  /** The verifier's report for its pass `pass`, counted from 1. */
  verify: (pass: number, f: Fixture) => ReportOutput;
};

type Seen = { seat: Seat; log: string };

function engine_for(f: Fixture, script: Script): { engine: ReturnType<typeof mock_engine>; seen: Seen[] } {
  let builds = 0;
  let passes = 0;
  const seen: Seen[] = [];
  const log = (): string => {
    try {
      return readFileSync(f.log, 'utf8');
    } catch {
      return '';
    }
  };
  const engine = mock_engine((call) => {
    const seat = seat_of(call);
    seen.push({ seat, log: log() });
    if (seat === 'contract') {
      return {
        content: {
          items: [
            { kind: 'S', slug: 'alpha', text: ALPHA_TEXT },
            { kind: 'S', slug: 'beta', text: BETA_TEXT },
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
          await tools['write_file']?.execute({ path: 'test/marker.test.sh', content: 'test -f src/marker.txt\n' }, tool_ctx);
          content = {
            tests: [{ item: 'S1', files: ['test/marker.test.sh'], command: 'sh test/marker.test.sh', checks: 'the marker' }],
            untested: [{ item: 'S2', reason: 'the verifier tries it' }],
          };
        },
      };
    }
    if (seat === 'review') return { content: { leads: [] }, cost_usd: 0.005 };
    if (seat === 'verifier') {
      passes += 1;
      return { content: script.verify(passes, f), cost_usd: 0.02 };
    }
    builds += 1;
    const round = builds;
    const plan = script.builds(round);
    return {
      content: 'built it',
      cost_usd: 0.1,
      effect: () => {
        write(f.workspace, 'src/marker.txt', 'marker\n');
        write(f.workspace, 'src/round.txt', `${String(round)}\n`);
        if (plan.alpha) write(f.workspace, 'src/alpha.txt', 'alpha\n');
        else rmSync(join(f.workspace, 'src/alpha.txt'), { force: true });
        if (plan.beta) write(f.workspace, 'src/beta.txt', 'beta\n');
      },
    } satisfies MockReply;
  });
  return { engine, seen };
}

function run(f: Fixture, engine: ReturnType<typeof mock_engine>) {
  return run_volley(f.config, { renderer: silent_renderer(), engine, install_signal_handlers: false }, null);
}

function read(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

/** The log's lines from build `round`, as `subject cwd` pairs. */
function runs_in(log: string, round: number): Array<{ subject: string; cwd: string }> {
  return log
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => line.split(' '))
    .filter((parts) => parts[1] === String(round))
    .map((parts) => ({ subject: parts[0] ?? '', cwd: parts.slice(2).join(' ') }));
}

/** Round 1 builds alpha and leaves beta out; round 2 adds beta. The
 * verifier's first pass gives S1 a pass and S2 a fail, each by a logged
 * command; its narrow pass in round 2 is handed S2 alone, and passes it. */
function fix_beta(): Script {
  return {
    builds: (round) => ({ alpha: true, beta: round > 1 }),
    verify: (pass, f) =>
      pass === 1
        ? {
            results: [
              { item: 'S1', status: 'pass', command: logged(f, 'S1', 'src/alpha.txt'), saw: 'alpha is there' },
              { item: 'S2', status: 'fail', command: logged(f, 'S2', 'src/beta.txt'), saw: 'no beta' },
            ],
            findings: [],
          }
        : {
            results: [{ item: 'S2', status: 'pass', command: 'test -s src/beta.txt', saw: 'beta has content' }],
            findings: [],
          },
  };
}

describe('narrow rounds under --verify always', () => {
  it("re-runs every recorded command in a clean copy after round 2's build and before its review or verifier", async () => {
    const f = fixture();
    try {
      const { engine, seen } = engine_for(f, fix_beta());
      const result = await run(f, engine);

      expect(result.status).toBe('satisfied');
      expect(result.iterations_completed).toBe(2);
      expect(seen.map((entry) => entry.seat)).toEqual([
        'contract',
        'tester',
        'builder',
        'review',
        'verifier',
        'builder',
        'review',
        'verifier',
      ]);
      // Round 2's builder runs before any re-run of build 2; its review and
      // its verifier each find both recorded commands already re-run.
      const second_build = seen.findLastIndex((entry) => entry.seat === 'builder');
      expect(runs_in(seen[second_build]?.log ?? '', 2)).toEqual([]);
      for (const entry of seen.slice(second_build + 1)) {
        const runs = runs_in(entry.log, 2);
        // One run each: S1's pass held, and S2's failure exited 0, which
        // needs no second run.
        expect(runs.map((run) => run.subject).toSorted()).toEqual(['S1', 'S2']);
        // In a copy of the build, never the build itself.
        for (const run of runs) expect(run.cwd).not.toBe(f.workspace);
      }

      // The record round 1 left, which round 2 re-ran, and what came of it.
      const run_dir = run_state_dir(f.config);
      const first = read(join(run_dir, 'iterations', '001', 'summary.json')) as { recorded: RecordedCommand[] };
      expect(first.recorded).toEqual([
        expect.objectContaining({ kind: 'item', subject: 'S1', status: 'pass', round: 1 }),
        expect.objectContaining({ kind: 'item', subject: 'S2', status: 'fail', round: 1 }),
      ]);
      const second = read(join(run_dir, 'iterations', '002', 'summary.json')) as {
        regression: { results: Array<{ item: string; status: string; claimed: string; check: { outcome: string } }> };
        verification: { verdict: { status: string } };
      };
      expect(second.regression.results).toEqual([
        expect.objectContaining({ item: 'S1', status: 'pass', claimed: 'pass', check: expect.objectContaining({ outcome: 'reproduced' }) }),
        expect.objectContaining({ item: 'S2', status: 'pass', claimed: 'fail', check: expect.objectContaining({ outcome: 'fixed' }) }),
      ]);
      expect(second.verification.verdict.status).toBe('satisfied');
    } finally {
      f.cleanup();
    }
  });

  it("hands the narrow verifier only the open items and the fix's diff", async () => {
    const f = fixture();
    try {
      const { engine } = engine_for(f, fix_beta());
      await run(f, engine);

      const verifiers = engine.calls.filter((call) => seat_of(call) === 'verifier').map(prompt_text);
      expect(verifiers).toHaveLength(2);
      const [wide = '', narrow = ''] = verifiers;
      // The first pass is wide: the whole contract and the copy's inventory.
      expect(wide).toContain('CONTRACT');
      expect(wide).toContain(ALPHA_TEXT);
      expect(wide).toContain('BUILD FILE INVENTORY');

      expect(narrow).toContain('ROUND 2: A NARROW PASS');
      expect(narrow).toContain(`- S2: ${BETA_TEXT}`);
      expect(narrow).toContain(`  recorded command: ${logged(f, 'S2', 'src/beta.txt')}`);
      expect(narrow).toContain('  this round: the recorded command now exits 0 in a clean copy');
      // S1's pass held in the re-run, so nothing of it is in the prompt.
      expect(narrow).not.toContain(ALPHA_TEXT);
      expect(narrow).not.toContain('S1');
      expect(narrow).not.toContain('BUILD FILE INVENTORY');
      expect(narrow).not.toContain('CONTRACT');
      // The fix: the files build 2 changed, never one only build 1 wrote.
      expect(narrow).toContain('THE FIX');
      expect(narrow).toContain('diff --git a/src/beta.txt b/src/beta.txt');
      expect(narrow).toContain('+beta');
      expect(narrow).toContain('diff --git a/src/round.txt b/src/round.txt');
      expect(narrow).not.toContain('diff --git a/src/alpha.txt');
      expect(narrow).not.toContain('src/marker.txt');
      expect(narrow).toContain('Try the 1 open item now, and report one result for each.');
    } finally {
      f.cleanup();
    }
  });

  it('opens a recorded pass that now fails as a confirmed failure, which a pass from the verifier does not undo', async () => {
    const f = fixture();
    try {
      const { engine } = engine_for(f, {
        // Build 2 adds beta and deletes alpha; build 3 puts alpha back.
        builds: (round) => ({ alpha: round !== 2, beta: round > 1 }),
        verify: (pass, f) => {
          if (pass === 1) return fix_beta().verify(1, f);
          if (pass === 2) {
            return {
              results: [
                // The verifier passes S1 by a command of its own; the re-run's
                // confirmed failure of the recorded one stands over it.
                { item: 'S1', status: 'pass', command: 'true', saw: 'looks fine' },
                { item: 'S2', status: 'pass', command: 'test -s src/beta.txt', saw: 'beta has content' },
              ],
              findings: [],
            };
          }
          return {
            results: [{ item: 'S1', status: 'pass', command: 'test -s src/alpha.txt', saw: 'alpha is back' }],
            findings: [],
          };
        },
      });
      const result = await run(f, engine);

      expect(result.status).toBe('satisfied');
      expect(result.iterations_completed).toBe(3);
      const run_dir = run_state_dir(f.config);
      const second = read(join(run_dir, 'iterations', '002', 'summary.json')) as {
        regression: { results: Array<{ item: string; status: string; claimed: string }> };
        verification: {
          report: { results: Array<{ item: string; status: string; regression?: { recorded_in: number } }> };
          verdict: { status: string; reasons: string[]; failures: FailureRecord[] };
        };
      };
      expect(second.regression.results[0]).toEqual(expect.objectContaining({ item: 'S1', status: 'fail', claimed: 'pass' }));
      expect(second.verification.report.results[0]).toEqual(
        expect.objectContaining({ item: 'S1', status: 'fail', regression: { recorded_in: 1 } }),
      );
      expect(second.verification.verdict.status).toBe('failed');
      expect(second.verification.verdict.reasons).toContain('S1 (alpha) failed, reproduced');
      expect(second.verification.verdict.failures).toContainEqual(
        expect.objectContaining({ source: 'contract_item', subject: 'S1', first_round: 2, gone_at_end: false }),
      );

      // Round 2's narrow pass was handed S1 as a regression, and S2 to check
      // its fix; round 3's builder hears S1 with the recorded command.
      const verifiers = engine.calls.filter((call) => seat_of(call) === 'verifier').map(prompt_text);
      expect(verifiers[1]).toContain('a recorded pass that now fails in a clean copy, twice: a regression');
      expect(verifiers[1]).toContain(`- S2: ${BETA_TEXT}`);
      const builders = engine.calls.filter((call) => seat_of(call) === 'builder').map(prompt_text);
      expect(builders[2]).toContain('CONFIRMED FAILURES');
      expect(builders[2]).toContain(`command: ${logged(f, 'S1', 'src/alpha.txt')}`);
      // Round 3: S1's recorded failure now exits 0, S2's pass holds, and the
      // narrow pass is handed S1 alone.
      expect(verifiers[2]).toContain(`- S1: ${ALPHA_TEXT}`);
      expect(verifiers[2]).not.toContain(BETA_TEXT);
      const last = read(join(run_dir, 'verdict.json')) as { status: string; failures: FailureRecord[] };
      expect(last.status).toBe('satisfied');
      expect(last.failures).toContainEqual(expect.objectContaining({ subject: 'S1', gone_at_end: true }));
    } finally {
      f.cleanup();
    }
  });
});
