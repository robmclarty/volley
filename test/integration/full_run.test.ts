/**
 * The full run, `volley run --verify always`, end to end on a scripted
 * engine: the contract seat over a copy of the seed, the red-first tests
 * from its items, then rounds of a fresh builder, the check, the hidden
 * tests and the verifier, with no critic (D39 (verify-seat-flags)). The
 * harness re-runs each command the verifier records and tallies the round,
 * so a confirmed `fail` sends the work back, with its command and what it
 * showed, and nothing a seat says ends the run (D8 (harness-tallies)). Each
 * new seat's spend is counted apart, and a resumed run keeps its contract,
 * its tests and its refuted commands. `--verify never` is today's run, and
 * `--verify auto` is refused (D23 (auto-unset)).
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aborted_error } from 'fascicle';
import { resolve_config } from '../../src/config.js';
import { contract_model } from '../../src/contract/run.js';
import { exit_code_for_status, EXIT_SUCCESS } from '../../src/exit_codes.js';
import { load_resume_state } from '../../src/iteration.js';
import { run_volley } from '../../src/orchestrator.js';
import { tester_model } from '../../src/tester/run.js';
import type { TestsOutput } from '../../src/tester/run.js';
import type { ReportOutput } from '../../src/verifier/run.js';
import { verifier_model } from '../../src/verifier/run.js';
import type { RedFirstRecord, ResolvedConfig, RunResult, VolleyConfig } from '../../src/types.js';
import { run_state_dir } from '../../src/workspace.js';
import { silent_renderer, temp_git_workspace, test_config } from '../helpers/harness.js';
import { mock_engine, prompt_text } from '../helpers/mock_engine.js';
import type { MockCall, MockReply } from '../helpers/mock_engine.js';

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

const NAMES = { S1: 'alpha', S2: 'beta', S3: 'gamma' } as const;
type ItemId = keyof typeof NAMES;
const IDS = Object.keys(NAMES) as ItemId[];

type Seat = 'contract' | 'tester' | 'builder' | 'review' | 'verifier' | 'critic';

/** Which seat a call is, by its system prompt: each new seat's opens on its
 * own name, and the builder's names none of them. */
function seat_of(call: MockCall): Seat {
  const system = typeof call.opts.system === 'string' ? call.opts.system : '';
  if (system.startsWith('You are the contract writer')) return 'contract';
  if (system.startsWith('You are the tester')) return 'tester';
  if (system.startsWith('You are the verifier')) return 'verifier';
  if (system.startsWith('You are the reviewer')) return 'review';
  return call.role === 'critic' ? 'critic' : 'builder';
}

type Fixture = {
  workspace: string;
  state_dir: string;
  /** A file outside the workspace each seat, the check and every test run
   * appends a line to, so the order things happened in can be read back. */
  log: string;
  config: ResolvedConfig;
  cleanup: () => void;
};

function fixture(overrides: Partial<ResolvedConfig> = {}): Fixture {
  const made = temp_git_workspace();
  write(made.workspace, 'README.md', 'the seed\n');
  git(made.workspace, ['add', '-A']);
  git(made.workspace, ['commit', '-q', '-m', 'seed']);
  const state_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-full-state-')));
  // Beside the state root, not in it: under the flag the check can't reach
  // the state root (D56 (check-holds-no-hidden)), and it logs here too.
  const log_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-full-log-')));
  const log = join(log_dir, 'order.log');
  writeFileSync(log, '');
  const config = test_config({
    workspace: made.workspace,
    state_dir,
    prompt: 'write the three files',
    criteria: '',
    verify: 'always',
    // The fixture's check is red until the build, by design (D67 (seed-gate-first)).
    seed_gate: 'red-ok',
    critic_preset: 'none',
    critic_provider: 'lmstudio',
    critic_model: 'qwen',
    allow_unsandboxed_builder: true,
    // The check runs every visible test, and says so first.
    check: `echo check >> ${log}; for f in test/*.test.sh; do sh "$f" || exit 1; done`,
    check_resolved: 'command',
    max_iterations: 3,
    ...overrides,
  });
  mkdirSync(run_state_dir(config), { recursive: true });
  return {
    workspace: made.workspace,
    state_dir,
    log,
    config,
    cleanup: () => {
      rmSync(state_dir, { recursive: true, force: true });
      rmSync(log_dir, { recursive: true, force: true });
      made.cleanup();
    },
  };
}

const test_path = (id: ItemId): string => `test/${NAMES[id]}.test.sh`;
const feature = (id: ItemId): string => `src/${NAMES[id]}.txt`;

function contract_reply(f: Fixture): MockReply {
  return {
    content: {
      items: IDS.map((id) => ({ kind: 'S', slug: NAMES[id], text: `running the tool writes ${feature(id)}.` })),
    },
    cost_usd: 0.01,
    effect: () => appendFileSync(f.log, 'contract\n'),
  };
}

/** The red-first tester: one test per item, each red on the seed, each
 * logging its own run. */
function tester_reply(f: Fixture): MockReply {
  let content: TestsOutput = { tests: [], untested: [] };
  return {
    get content() {
      return content;
    },
    cost_usd: 0.02,
    effect: async (opts) => {
      appendFileSync(f.log, 'tester\n');
      const tools = Object.fromEntries((opts.tools ?? []).map((tool) => [tool.name, tool]));
      for (const id of IDS) {
        await tools['write_file']?.execute(
          { path: test_path(id), content: `echo "ran ${id}" >> ${f.log}\ntest -f ${feature(id)}\n` },
          tool_ctx,
        );
      }
      content = {
        tests: IDS.map((id) => ({
          item: id,
          files: [test_path(id)],
          command: `sh ${test_path(id)}`,
          checks: `the ${NAMES[id]} file`,
        })),
        untested: [],
      };
    },
  };
}

function builder_reply(f: Fixture, work: () => void): MockReply {
  return {
    content: 'built it',
    cost_usd: 0.1,
    effect: () => {
      appendFileSync(f.log, 'builder\n');
      work();
    },
  };
}

/** A review that raises no lead, as most should. */
function review_reply(f: Fixture): MockReply {
  return { content: { leads: [] }, cost_usd: 0.005, effect: () => appendFileSync(f.log, 'review\n') };
}

function verifier_reply(f: Fixture, report: ReportOutput): MockReply {
  return { content: report, cost_usd: 0.03, effect: () => appendFileSync(f.log, 'verifier\n') };
}

/** A verifier that finds every item holding, each by its own command. */
function all_pass(): ReportOutput {
  return {
    results: IDS.map((id) => ({ item: id, status: 'pass', command: `test -f ${feature(id)}`, saw: 'the file is there' })),
    findings: [],
  };
}

function write_features(f: Fixture): void {
  for (const id of IDS) write(f.workspace, feature(id), `${NAMES[id]}\n`);
}

function hidden_items(f: Fixture): string[] {
  const record = JSON.parse(
    readFileSync(join(run_state_dir(f.config), 'tests', 'red_first.json'), 'utf8'),
  ) as RedFirstRecord;
  return record.hidden.tests.map((test) => test.item);
}

function run(f: Fixture, engine: ReturnType<typeof mock_engine>, config = f.config, resume: Parameters<typeof run_volley>[2] = null) {
  return run_volley(config, { renderer: silent_renderer(), engine, install_signal_handlers: false }, resume);
}

describe('the full run under --verify always', () => {
  it('runs contract, tests, build, check, hidden tests and verify in that order, a fresh session each, with no critic', async () => {
    const f = fixture();
    try {
      const engine = mock_engine((call) => {
        const seat = seat_of(call);
        if (seat === 'contract') return contract_reply(f);
        if (seat === 'tester') return tester_reply(f);
        if (seat === 'review') return review_reply(f);
        if (seat === 'verifier') return verifier_reply(f, all_pass());
        return builder_reply(f, () => write_features(f));
      });
      const result = await run(f, engine);

      expect(result.status).toBe('satisfied');
      // A satisfied full run exits as a converged run always has (D31 (status-exit-codes)).
      expect(exit_code_for_status(result.status)).toBe(EXIT_SUCCESS);
      expect(result.iterations_completed).toBe(1);
      const seats = engine.calls.map(seat_of);
      expect(seats).toEqual(['contract', 'tester', 'builder', 'review', 'verifier']);
      // Every call is a session of its own: none resumes another.
      for (const call of engine.calls) expect(JSON.stringify(call.opts.provider_options ?? {})).not.toContain('resume');

      const [hidden] = hidden_items(f);
      expect(hidden).toBeDefined();
      const order = readFileSync(f.log, 'utf8').trim().split('\n');
      const after_build = order.indexOf('builder');
      const check = order.indexOf('check', after_build);
      const hidden_run = order.indexOf(`ran ${String(hidden)}`, check);
      const verifier = order.indexOf('verifier');
      // The gate runs on the seed before any seat is called (D67 (seed-gate-first)).
      expect(order[0]).toBe('check');
      expect(order.indexOf('contract')).toBe(1);
      expect(order.indexOf('tester')).toBeGreaterThan(order.indexOf('contract'));
      expect(after_build).toBeGreaterThan(order.indexOf('tester'));
      expect(check).toBeGreaterThan(after_build);
      // The visible tests run inside the check; the hidden one only after it.
      expect(order.slice(check, hidden_run)).not.toContain(`ran ${String(hidden)}`);
      expect(hidden_run).toBeGreaterThan(check);
      expect(verifier).toBeGreaterThan(hidden_run);

      // The verifier is told which files are the tester's, by path, and of
      // no hidden one (keyframes C12 (hidden-holdout)).
      const verifier_prompt = prompt_text(engine.calls.find((call) => seat_of(call) === 'verifier'));
      expect(verifier_prompt).toContain("THE RUN'S OWN TESTS");
      for (const id of IDS) {
        const listed = verifier_prompt.includes(`\n  ${test_path(id)}\n`);
        expect(listed).toBe(id !== hidden);
      }

      // The run's record lists the kept tests by path, the hidden one left
      // out, and each is in the workspace when the run ends (D8
      // (kept-tests-on-the-record), keyframes C12 (hidden-holdout)).
      const kept = IDS.filter((id) => id !== hidden).map(test_path).toSorted();
      expect(kept).toHaveLength(IDS.length - 1);
      expect(result.tester_files).toEqual(kept);
      for (const path of kept) expect(existsSync(join(f.workspace, path))).toBe(true);
      const summary_json = readFileSync(join(run_state_dir(f.config), 'summary.json'), 'utf8');
      expect((JSON.parse(summary_json) as RunResult).tester_files).toEqual(kept);
      const hidden_path = IDS.filter((id) => id === hidden).map(test_path)[0] ?? 'none hidden';
      expect(summary_json).not.toContain(hidden_path);

      expect(result.verify?.status).toBe('satisfied');
      expect(result.verify?.items.map((item) => item.status)).toEqual(['pass', 'pass', 'pass']);
      // The verdict as --json carries it: each item's command, the refuted,
      // the ledger and the hidden tests at the first green gate.
      expect(result.verify?.items.every((item) => item.command !== null)).toBe(true);
      expect(result.verify?.refuted).toEqual([]);
      expect(result.ledger).toEqual([]);
      expect(result.hidden_first_green).toMatchObject({ iteration: 1 });
      expect(result.hidden_first_green?.passed).toBe(result.hidden_first_green?.total);
    } finally {
      f.cleanup();
    }
  });

  it("stops what its seats left running once it has ended, by the run's own mark, and says what it stopped", async () => {
    const f = fixture();
    try {
      const engine = mock_engine((call) => {
        const seat = seat_of(call);
        if (seat === 'contract') return contract_reply(f);
        if (seat === 'tester') return tester_reply(f);
        if (seat === 'review') return review_reply(f);
        if (seat === 'verifier') return verifier_reply(f, all_pass());
        return builder_reply(f, () => write_features(f));
      });
      const swept: { run_id: string; calls_before: number }[] = [];
      const warnings: string[] = [];
      const result = await run_volley(
        f.config,
        {
          renderer: { ...silent_renderer(), warn: (message) => warnings.push(message) },
          engine,
          install_signal_handlers: false,
          sweep: async (run_id) => {
            swept.push({ run_id, calls_before: engine.calls.length });
            return { stopped: [{ pid: 4242, name: 'chrome-headless-shell' }], killed: [] };
          },
        },
        null,
      );
      // One sweep, for this run, after every seat has been called. It changes nothing of the result.
      expect(swept).toEqual([{ run_id: f.config.run_id, calls_before: 5 }]);
      expect(result.status).toBe('satisfied');
      expect(warnings.filter((line) => line.startsWith('strays:'))).toEqual([
        "strays: stopped 1 process(es) a seat's commands left running: chrome-headless-shell 4242",
      ]);
    } finally {
      f.cleanup();
    }
  });

  it('counts each seat\'s spend apart', async () => {
    const f = fixture();
    try {
      const engine = mock_engine((call) => {
        const seat = seat_of(call);
        if (seat === 'contract') return contract_reply(f);
        if (seat === 'tester') return tester_reply(f);
        if (seat === 'review') return review_reply(f);
        if (seat === 'verifier') return verifier_reply(f, all_pass());
        return builder_reply(f, () => write_features(f));
      });
      const result = await run(f, engine);
      expect(result.contract_cost_usd).toBeCloseTo(0.01);
      expect(result.tester_cost_usd).toBeCloseTo(0.02);
      expect(result.builder_cost_usd).toBeCloseTo(0.1);
      expect(result.verifier_cost_usd).toBeCloseTo(0.03);
      expect(result.critic_cost_usd).toBe(0);
      // The review's spend joins the run's total.
      expect(result.total_cost_usd).toBeCloseTo(0.165);
      const summary = JSON.parse(readFileSync(join(run_state_dir(f.config), 'summary.json'), 'utf8')) as Record<string, unknown>;
      expect(summary['verifier_cost_usd']).toBeCloseTo(0.03);
    } finally {
      f.cleanup();
    }
  });

  it('sends a confirmed fail to the next builder with its command and what it showed', async () => {
    const f = fixture();
    try {
      let verifications = 0;
      let builds = 0;
      const engine = mock_engine((call) => {
        const seat = seat_of(call);
        if (seat === 'contract') return contract_reply(f);
        if (seat === 'tester') return tester_reply(f);
        if (seat === 'review') return review_reply(f);
        if (seat === 'verifier') {
          verifications += 1;
          if (verifications > 1) return verifier_reply(f, all_pass());
          return verifier_reply(f, {
            results: [
              { item: 'S1', status: 'fail', command: 'test -f src/alpha.done || { echo "alpha is not done"; exit 1; }', saw: 'no src/alpha.done' },
              { item: 'S2', status: 'pass', command: `test -f ${feature('S2')}`, saw: 'there' },
              { item: 'S3', status: 'pass', command: `test -f ${feature('S3')}`, saw: 'there' },
            ],
            findings: [],
          });
        }
        builds += 1;
        return builder_reply(f, () => {
          write_features(f);
          if (builds > 1) write(f.workspace, 'src/alpha.done', 'done\n');
        });
      });
      const result = await run(f, engine);

      expect(result.status).toBe('satisfied');
      expect(result.iterations_completed).toBe(2);
      const builder_prompts = engine.calls.filter((call) => seat_of(call) === 'builder').map(prompt_text);
      expect(builder_prompts[0]).not.toContain('CONFIRMED FAILURES');
      expect(builder_prompts[0]).toContain('CONTRACT');
      expect(builder_prompts[0]).toContain('S1 (alpha)');
      const second = builder_prompts[1] ?? '';
      expect(second).toContain('CONFIRMED FAILURES');
      expect(second).toContain('S1: running the tool writes src/alpha.txt.');
      expect(second).toContain('command: test -f src/alpha.done || { echo "alpha is not done"; exit 1; }');
      expect(second).toContain('saw: no src/alpha.done');
      // What the harness's own run of it printed.
      expect(second).toContain('alpha is not done');
      // A pass is no failure, and is not sent back.
      expect(second).not.toContain('S2: running');
      expect(engine.calls.map(seat_of).filter((seat) => seat === 'critic')).toEqual([]);
    } finally {
      f.cleanup();
    }
  });

  it('keeps its contract, tests and refuted list on resume', async () => {
    const f = fixture({ run_id: 'full-resume' });
    try {
      const refuted_command = `test -f ${feature('S2')}`;
      let builds = 0;
      const first = mock_engine((call) => {
        const seat = seat_of(call);
        if (seat === 'contract') return contract_reply(f);
        if (seat === 'tester') return tester_reply(f);
        if (seat === 'review') return review_reply(f);
        if (seat === 'verifier') {
          return verifier_reply(f, {
            results: [
              { item: 'S1', status: 'fail', command: 'test -f src/alpha.done', saw: 'no src/alpha.done' },
              // Built, so it exits 0 in a clean copy: refuted.
              { item: 'S2', status: 'fail', command: refuted_command, saw: 'claimed missing' },
              { item: 'S3', status: 'pass', command: `test -f ${feature('S3')}`, saw: 'there' },
            ],
            findings: [],
          });
        }
        builds += 1;
        if (builds > 1) return { content: '', error: new aborted_error('sigint') };
        return builder_reply(f, () => write_features(f));
      });
      await expect(run(f, first)).rejects.toThrow();

      const resume = load_resume_state(f.workspace, 'full-resume', f.state_dir, { trust_config: true });
      expect(resume.iterations_completed).toBe(1);
      expect(resume.state.contract?.items.map((item) => item.id)).toEqual(['S1', 'S2', 'S3']);
      expect(resume.state.red_first?.accepted.length).toBeGreaterThan(0);
      expect(resume.state.red_first?.hidden.tests.length).toBe(1);
      expect(resume.state.refuted.map((entry) => entry.command)).toEqual([refuted_command]);
      expect(resume.state.contract_cost_usd).toBeCloseTo(0.01);
      expect(resume.state.verifier_cost_usd).toBeCloseTo(0.03);

      const config = resolve_config(resume.raw_config, {
        run_id: resume.run_id,
        started_at: resume.started_at,
        state_dir: f.state_dir,
        // The opt-out is the operator's to give again, as it is for a builder.
        env: { VOLLEY_ALLOW_UNSANDBOXED_BUILDER: '1' },
      });
      expect(config.verify).toBe('always');
      const second = mock_engine((call) => {
        const seat = seat_of(call);
        if (seat === 'review') return review_reply(f);
        if (seat === 'verifier') {
          return verifier_reply(f, {
            results: [
              { item: 'S1', status: 'pass', command: 'test -f src/alpha.done', saw: 'there now' },
              // Offered again: dropped without a run.
              { item: 'S2', status: 'fail', command: refuted_command, saw: 'still claimed missing' },
              { item: 'S3', status: 'pass', command: `test -f ${feature('S3')}`, saw: 'there' },
            ],
            findings: [],
          });
        }
        return builder_reply(f, () => write(f.workspace, 'src/alpha.done', 'done\n'));
      });
      const result = await run(f, second, config, resume.state);

      // Neither the contract seat nor the tester runs again.
      expect(second.calls.map(seat_of)).toEqual(['builder', 'review', 'verifier']);
      // The resumed builder hears the confirmed failure of the round before.
      expect(prompt_text(second.calls[0])).toContain('command: test -f src/alpha.done');
      const evidence = JSON.parse(
        readFileSync(join(run_state_dir(config), 'evidence', 'S2.json'), 'utf8'),
      ) as { check: { outcome: string } };
      expect(evidence.check.outcome).toBe('dropped');
      expect(result.status).toBe('satisfied_unverified');
      expect(exit_code_for_status(result.status)).toBe(EXIT_SUCCESS);
      expect(result.verify?.status).toBe('satisfied_unverified');
    } finally {
      f.cleanup();
    }
  });
});

describe('the full run in config', () => {
  function full(overrides: Partial<VolleyConfig> = {}, workspace?: string): { config: ResolvedConfig; cleanup: () => void } {
    const made = temp_git_workspace();
    const state_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-full-config-')));
    try {
      const config = resolve_config(
        {
          prompt: 'do it',
          workspace: workspace ?? made.workspace,
          check: 'true',
          verify: 'always',
          // The fixture's check is red until the build, by design (D67 (seed-gate-first)).
          seed_gate: 'red-ok',
          ...overrides,
        } as VolleyConfig,
        { env: {}, state_dir },
      );
      return {
        config,
        cleanup: () => {
          rmSync(state_dir, { recursive: true, force: true });
          made.cleanup();
        },
      };
    } catch (err) {
      rmSync(state_dir, { recursive: true, force: true });
      made.cleanup();
      throw err;
    }
  }

  it('runs no critic, and refuses a critic preset beside it', () => {
    const { config, cleanup } = full();
    try {
      expect(config.critic_preset).toBe('none');
      expect(config.criteria).toBe('');
    } finally {
      cleanup();
    }
    expect(() => full({ critic: 'reviewer' })).toThrow(/--critic reviewer can't be set with --verify always/);
    expect(() => full({ critic_prefilter: 'haiku' })).toThrow(/--critic-prefilter \(critic_prefilter\) is retired/);
  });

  it("seats the contract, tester and verifier on --verify-* flags, each defaulting to the critic's, with --<seat>-model on top", () => {
    const by_critic = full({ critic_model: 'sonnet' });
    try {
      expect(by_critic.config.critic_provider).toBe('claude_cli');
      expect(contract_model(by_critic.config)).toBe('sonnet');
      expect(tester_model(by_critic.config)).toBe('sonnet');
      expect(verifier_model(by_critic.config)).toBe('sonnet');
    } finally {
      by_critic.cleanup();
    }
    const by_verify = full({
      critic_model: 'sonnet',
      critic_provider: 'claude_cli',
      verify_provider: 'ollama',
      verify_url: 'http://192.168.1.20:11434',
      verify_model: 'gemma',
      verifier_model: 'qwen',
      allow_unsandboxed_builder: true,
    });
    try {
      expect(by_verify.config.critic_provider).toBe('ollama');
      expect(by_verify.config.critic_url).toBe('http://192.168.1.20:11434');
      expect(contract_model(by_verify.config)).toBe('gemma');
      expect(tester_model(by_verify.config)).toBe('gemma');
      expect(verifier_model(by_verify.config)).toBe('qwen');
    } finally {
      by_verify.cleanup();
    }
  });

  it('refuses the --verify-* flags and the seat models without the full run', () => {
    const made = temp_git_workspace();
    try {
      const base = { prompt: 'p', workspace: made.workspace, criteria: 'c' };
      expect(() => resolve_config({ ...base, verify_model: 'gemma' }, { env: {} })).toThrow(
        /--verify-model \(verify_model\) applies only with --verify always/,
      );
      expect(() => resolve_config({ ...base, verify_provider: 'ollama' }, { env: {} })).toThrow(
        /--verify-provider \(verify_provider\) applies only with --verify always/,
      );
      expect(() => resolve_config({ ...base, verifier_model: 'qwen' }, { env: {} })).toThrow(/--verifier-model/);
    } finally {
      made.cleanup();
    }
  });

  it('keeps --verify never as the default, today\'s run, and refuses auto', () => {
    const made = temp_git_workspace();
    try {
      const base = { prompt: 'p', workspace: made.workspace, criteria: 'c' };
      const options = { env: {}, run_id: 'same', started_at: '2026-11-24T00:00:00.000Z' };
      const unset = resolve_config(base, options);
      const never = resolve_config({ ...base, verify: 'never' }, options);
      expect(never).toEqual(unset);
      expect('verify' in unset).toBe(false);
      expect(unset.critic_preset).toBe('reviewer');
      expect(() => resolve_config({ ...base, verify: 'auto' } as unknown as VolleyConfig, options)).toThrow(
        /--verify auto \(verify\) is not available yet/,
      );
    } finally {
      made.cleanup();
    }
  });
});
