/**
 * The real-use ledger (D54 (build-and-use)): every full run appends its run
 * id, its caller, its contract, its verdict and its evidence's paths to one
 * file under the state root; `volley ledger mark <run-id> right|wrong`
 * records Rob's label with the date, and refuses to mark a run twice without
 * `--force`; `volley ledger` prints the false-pass count over the marked
 * runs: those volley called satisfied that Rob marked wrong.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aborted_error } from 'fascicle';
import { run_volley } from '../../src/orchestrator.js';
import type { TestsOutput } from '../../src/tester/run.js';
import type { ResolvedConfig, RunResult, VerdictStatus } from '../../src/types.js';
import { read_use_ledger, record_use_run, USE_LEDGER_FILE } from '../../src/use_ledger.js';
import type { UseRunEntry } from '../../src/use_ledger.js';
import { run_state_dir } from '../../src/workspace.js';
import { cli_env, spawn_cli } from '../helpers/cli.js';
import { silent_renderer, temp_git_workspace, test_config } from '../helpers/harness.js';
import { mock_engine } from '../helpers/mock_engine.js';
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

type Fixture = { workspace: string; root: string; config: ResolvedConfig; cleanup: () => void };

function fixture(overrides: Partial<ResolvedConfig> = {}): Fixture {
  const made = temp_git_workspace();
  write(made.workspace, 'README.md', 'the seed\n');
  git(made.workspace, ['add', '-A']);
  git(made.workspace, ['commit', '-q', '-m', 'seed']);
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'volley-ledger-')));
  const config = test_config({
    workspace: made.workspace,
    state_dir: root,
    run_id: 'ledger-run',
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
    max_iterations: 2,
    ...overrides,
  });
  mkdirSync(run_state_dir(config), { recursive: true });
  return {
    workspace: made.workspace,
    root,
    config,
    cleanup: () => {
      rmSync(root, { recursive: true, force: true });
      made.cleanup();
    },
  };
}

function seat_of(call: MockCall): string {
  const system = typeof call.opts.system === 'string' ? call.opts.system : '';
  if (system.startsWith('You are the contract writer')) return 'contract';
  if (system.startsWith('You are the tester')) return 'tester';
  if (system.startsWith('You are the verifier')) return 'verifier';
  if (system.startsWith('You are the reviewer')) return 'review';
  return 'builder';
}

/** A one-item full run: the contract, a red-first test, a build that makes
 * it pass, and a verifier that finds the item holding. `builder` replaces the
 * build's reply. */
function full_run_engine(f: Fixture, builder?: () => MockReply): ReturnType<typeof mock_engine> {
  return mock_engine((call) => {
    const seat = seat_of(call);
    if (seat === 'contract') {
      return { content: { items: [{ kind: 'S', slug: 'hello', text: 'running it writes src/hello.txt.' }] }, cost_usd: 0.01 };
    }
    if (seat === 'tester') {
      let content: TestsOutput = { tests: [], untested: [] };
      return {
        get content() {
          return content;
        },
        effect: async (opts) => {
          const tools = Object.fromEntries((opts.tools ?? []).map((tool) => [tool.name, tool]));
          await tools['write_file']?.execute({ path: 'test/hello.test.sh', content: 'test -f src/hello.txt\n' }, tool_ctx);
          content = {
            tests: [{ item: 'S1', files: ['test/hello.test.sh'], command: 'sh test/hello.test.sh', checks: 'the file' }],
            untested: [],
          };
        },
      };
    }
    if (seat === 'review') return { content: { leads: [] }, cost_usd: 0.005 };
    if (seat === 'verifier') {
      return {
        content: { results: [{ item: 'S1', status: 'pass', command: 'test -f src/hello.txt', saw: 'there' }], findings: [] },
        cost_usd: 0.02,
      };
    }
    return builder?.() ?? { content: 'built', effect: () => write(f.workspace, 'src/hello.txt', 'hello\n') };
  });
}

function run(f: Fixture, engine: ReturnType<typeof mock_engine>, caller?: string): Promise<RunResult> {
  return run_volley(f.config, {
    renderer: silent_renderer(),
    engine,
    install_signal_handlers: false,
    ...(caller !== undefined ? { caller } : {}),
  });
}

/** A ledger entry for a run that ended with `verdict`, recorded as a run
 * would record it, for the commands to read. */
function seed_run(f: Fixture, run_id: string, verdict: VerdictStatus | null): void {
  const config = { ...f.config, run_id };
  record_use_run(
    config,
    {
      status: verdict === 'failed' || verdict === null ? 'not_converged' : verdict,
      ...(verdict !== null
        ? {
            verify: {
              status: verdict,
              contract_source: 'drafted' as const,
              items: [],
              counts: { pass: 0, fail: 0, cannot_verify: 0, no_result: 0, findings_confirmed: 0 },
              unverified: [],
              reasons: [],
              refuted: [],
              contract_cost_usd: 0,
              verifier_cost_usd: 0,
              files: { contract: 'contract.md', verdict: 'verdict.json', evidence: ['evidence/S1.json'] },
            },
          }
        : {}),
    },
    'cli',
  );
}

function cli(args: string[]): ReturnType<typeof spawn_cli> {
  return spawn_cli(args, cli_env());
}

describe('the real-use ledger', () => {
  it('records each full run with its id, caller, contract, verdict and evidence paths, under the state root', async () => {
    const f = fixture();
    try {
      const result = await run(f, full_run_engine(f), 'cli');
      expect(result.status).toBe('satisfied');
      const entries = read_use_ledger(f.root);
      expect(entries).toHaveLength(1);
      const entry = entries[0] as UseRunEntry;
      const run_dir = run_state_dir(f.config);
      expect(entry).toMatchObject({
        kind: 'run',
        run_id: 'ledger-run',
        caller: 'cli',
        status: 'satisfied',
        verdict: 'satisfied',
        run_state_dir: run_dir,
        contract: join(run_dir, 'contract.md'),
        verdict_file: join(run_dir, 'verdict.json'),
        evidence: [join(run_dir, 'evidence', 'S1.json')],
      });
      expect(existsSync(entry.contract ?? '')).toBe(true);
      expect(existsSync(entry.verdict_file ?? '')).toBe(true);
      for (const path of entry.evidence) expect(existsSync(path)).toBe(true);
      expect(existsSync(join(f.root, USE_LEDGER_FILE))).toBe(true);
    } finally {
      f.cleanup();
    }
  });

  it('records a full run that stopped short, and names an embedder that gave no caller as api', async () => {
    const f = fixture();
    try {
      const engine = full_run_engine(f, () => ({ content: '', error: new aborted_error('sigint') }));
      await expect(run(f, engine)).rejects.toThrow();
      const [entry] = read_use_ledger(f.root) as UseRunEntry[];
      expect(entry).toMatchObject({ run_id: 'ledger-run', caller: 'api', status: 'interrupted', verdict: null });
    } finally {
      f.cleanup();
    }
  });

  it('records nothing for a run without --verify always', async () => {
    const f = fixture();
    try {
      const plain = { ...f.config, critic_preset: 'none' as const, check: 'true' };
      delete (plain as { verify?: string }).verify;
      const engine = mock_engine(() => ({ content: 'built' }));
      await run_volley(plain, { renderer: silent_renderer(), engine, install_signal_handlers: false, caller: 'cli' });
      expect(read_use_ledger(f.root)).toEqual([]);
    } finally {
      f.cleanup();
    }
  });

  it("marks a run right or wrong with the date, and won't mark it again without --force", async () => {
    const f = fixture();
    try {
      seed_run(f, 'run-a', 'satisfied');
      const marked = await cli(['ledger', 'mark', 'run-a', 'right', '--state-dir', f.root, '--json']);
      expect(marked.status).toBe(0);
      const mark = JSON.parse(marked.stdout) as { label: string; marked_on: string; forced: boolean };
      expect(mark.label).toBe('right');
      expect(mark.marked_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(mark.forced).toBe(false);

      const again = await cli(['ledger', 'mark', 'run-a', 'wrong', '--state-dir', f.root]);
      expect(again.status).toBe(5);
      expect(again.stderr).toContain('already marked right');
      expect(again.stderr).toContain('--force');

      const forced = await cli(['ledger', 'mark', 'run-a', 'wrong', '--state-dir', f.root, '--force']);
      expect(forced.status).toBe(0);
      expect(forced.stdout).toBe('');
      expect(forced.stderr).toContain('marked run-a wrong');
      const marks = read_use_ledger(f.root).filter((entry) => entry.kind === 'mark');
      expect(marks.map((entry) => [entry.label, entry.forced])).toEqual([
        ['right', false],
        ['wrong', true],
      ]);

      const unknown = await cli(['ledger', 'mark', 'run-z', 'right', '--state-dir', f.root]);
      expect(unknown.status).toBe(5);
      expect(unknown.stderr).toContain('run run-z is not in the ledger');
      const bad = await cli(['ledger', 'mark', 'run-a', 'maybe', '--state-dir', f.root]);
      expect(bad.status).toBe(5);
      expect(bad.stderr).toContain('takes right or wrong');
    } finally {
      f.cleanup();
    }
  });

  it('prints the false-pass count over marked runs', async () => {
    const f = fixture();
    try {
      seed_run(f, 'good', 'satisfied');
      seed_run(f, 'false-pass', 'satisfied_unverified');
      seed_run(f, 'caught', 'failed');
      seed_run(f, 'unmarked', 'satisfied');
      for (const [id, label] of [
        ['good', 'right'],
        ['false-pass', 'wrong'],
        ['caught', 'wrong'],
      ] as const) {
        const marked = await cli(['ledger', 'mark', id, label, '--state-dir', f.root]);
        expect(marked.status).toBe(0);
      }
      const listed = await cli(['ledger', '--state-dir', f.root]);
      expect(listed.status).toBe(0);
      expect(listed.stdout).toBe('');
      expect(listed.stderr).toContain('4 run(s), 3 marked; false passes: 1 of 2 marked run(s) volley called satisfied');
      expect(listed.stderr).toMatch(/unmarked .* satisfied {2}unmarked/);

      const json = await cli(['ledger', '--state-dir', f.root, '--json']);
      const report = JSON.parse(json.stdout) as { marked: number; marked_satisfied: number; false_passes: number };
      expect(report).toMatchObject({ marked: 3, marked_satisfied: 2, false_passes: 1 });
    } finally {
      f.cleanup();
    }
  });
});
