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
import { join_findings, verifier_model } from '../../src/verifier/run.js';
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

type Seat = 'contract' | 'tester' | 'builder' | 'review' | 'verifier' | 'prober' | 'ruling' | 'pinner' | 'fix_steps' | 'critic';

/** Which seat a call is, by its system prompt: each new seat's opens on its
 * own name, and the builder's names none of them. */
function seat_of(call: MockCall): Seat {
  const system = typeof call.opts.system === 'string' ? call.opts.system : '';
  if (system.startsWith('You are the contract writer')) return 'contract';
  if (system.startsWith('You are the tester')) return 'tester';
  if (system.startsWith('You are the verifier')) return 'verifier';
  if (system.startsWith('You are the prober')) return 'prober';
  if (system.startsWith('You are ruling on a dispute')) return 'ruling';
  if (system.startsWith('You are the pinner')) return 'pinner';
  if (system.startsWith('You are laying out a fix')) return 'fix_steps';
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

describe('the full run with --probe', () => {
  /** A prober that shows one defect the contract has no item for: the goal's
   * files are there and nothing says the tool ran. */
  function probe_reply(f: Fixture): MockReply {
    return {
      content: {
        results: [],
        findings: [
          {
            slug: 'no-run-marker',
            text: 'The goal says to write the three files, and nothing records that the tool ran.',
            command: 'test -f src/ran.marker || { echo "no run marker"; exit 1; }',
            saw: 'no src/ran.marker',
          },
        ],
      },
      cost_usd: 0.04,
      effect: () => appendFileSync(f.log, 'prober\n'),
    };
  }

  function probed(f: Fixture, probe: () => MockReply = () => probe_reply(f)) {
    let builds = 0;
    return mock_engine((call) => {
      const seat = seat_of(call);
      if (seat === 'contract') return contract_reply(f);
      if (seat === 'tester') return tester_reply(f);
      if (seat === 'review') return review_reply(f);
      if (seat === 'verifier') return verifier_reply(f, all_pass());
      if (seat === 'prober') return probe();
      builds += 1;
      return builder_reply(f, () => {
        write_features(f);
        if (builds > 1) write(f.workspace, 'src/ran.marker', 'ran\n');
      });
    });
  }

  it("sends a build back on a prober's finding the harness re-ran, though every contract item passed", async () => {
    const f = fixture({ probe: true });
    try {
      const engine = probed(f);
      const result = await run(f, engine);

      expect(result.status).toBe('satisfied');
      expect(result.iterations_completed).toBe(2);
      const second = engine.calls.filter((call) => seat_of(call) === 'builder').map(prompt_text)[1] ?? '';
      // The defect goes back in words, and its check stays the harness's:
      // not the command, and not what the command printed.
      expect(second).toContain('DEFECTS A PROBER SHOWED');
      expect(second).toContain('no-run-marker: The goal says to write the three files, and nothing records that the tool ran.');
      expect(second).toContain('seen: no src/ran.marker');
      expect(second).not.toContain('test -f src/ran.marker');
      expect(second).not.toContain('no run marker');
      expect(second).not.toContain('CONFIRMED FAILURES');
    } finally {
      f.cleanup();
    }
  });

  it('probes once, after the verifier on the wide round, from the goal and never the contract', async () => {
    const f = fixture({ probe: true });
    try {
      const engine = probed(f);
      await run(f, engine);

      const seats = engine.calls.map(seat_of);
      // Once: the round after the fix re-runs the bar the probe set and
      // probes nothing new.
      expect(seats.filter((seat) => seat === 'prober')).toHaveLength(1);
      expect(seats.indexOf('prober')).toBe(seats.indexOf('verifier') + 1);
      const probe = engine.calls.find((call) => seat_of(call) === 'prober');
      const prompt = prompt_text(probe);
      expect(prompt).toContain('GOAL\n----\nwrite the three files');
      expect(prompt).toContain('BUILD FILE INVENTORY');
      expect(prompt).not.toContain('CONTRACT');
      for (const id of IDS) expect(prompt).not.toContain(`(${NAMES[id]})`);
      // The tester's visible files are named as the run's own.
      expect(prompt).toContain("THE RUN'S OWN TESTS");
      expect(prompt).not.toContain(f.workspace);
    } finally {
      f.cleanup();
    }
  });

  it("counts the prober's spend with the verifier's and records its findings on the round", async () => {
    const f = fixture({ probe: true });
    try {
      const result = await run(f, probed(f));
      // Two verifier sessions (a wide pass, then a narrow one) and one probe.
      expect(result.verifier_cost_usd).toBeCloseTo(0.03 + 0.04 + 0.03);
      const first = JSON.parse(
        readFileSync(join(run_state_dir(f.config), 'iterations', '001', 'summary.json'), 'utf8'),
      ) as { verification: { probe?: { findings: string[]; record: { cost_usd: number | null } } } };
      expect(first.verification.probe?.findings).toEqual(['no-run-marker']);
      expect(first.verification.probe?.record.cost_usd).toBeCloseTo(0.04);
    } finally {
      f.cleanup();
    }
  });

  it("holds the build to the probe's bar until it passes: a fix that leaves the defect goes back again, with nothing new asked", async () => {
    const f = fixture({ probe: true });
    try {
      let builds = 0;
      const engine = mock_engine((call) => {
        const seat = seat_of(call);
        if (seat === 'contract') return contract_reply(f);
        if (seat === 'tester') return tester_reply(f);
        if (seat === 'review') return review_reply(f);
        if (seat === 'verifier') return verifier_reply(f, all_pass());
        if (seat === 'prober') return probe_reply(f);
        if (seat === 'ruling') {
          return {
            content: { rulings: [{ slug: 'no-run-marker', ruling: 'stands', reason: 'Nothing records that the tool ran.', command: null }] },
            cost_usd: 0.03,
          };
        }
        builds += 1;
        return builder_reply(f, () => {
          write_features(f);
          // The second build misses the defect; the third fixes it.
          if (builds === 3) write(f.workspace, 'src/ran.marker', 'ran\n');
        });
      });
      const result = await run(f, engine);

      expect(result.iterations_completed).toBe(3);
      expect(result.status).toBe('satisfied');
      expect(engine.calls.map(seat_of).filter((seat) => seat === 'prober')).toHaveLength(1);
      const third = engine.calls.filter((call) => seat_of(call) === 'builder').map(prompt_text)[2] ?? '';
      expect(third).toContain('no-run-marker: The goal says to write the three files, and nothing records that the tool ran.');
      // What the prober said of the fix that missed is what the builder reads.
      expect(third).toContain('seen: Nothing records that the tool ran.');
      expect(third).not.toContain('test -f src/ran.marker');
    } finally {
      f.cleanup();
    }
  });

  it('ends satisfied in one round when the prober shows nothing, and drops a finding with no command', async () => {
    const f = fixture({ probe: true });
    try {
      const engine = probed(f, () => ({
        content: {
          results: [],
          findings: [{ slug: 'looks-thin', text: 'The files hold one word each.', command: null, saw: 'Read them.' }],
        },
        cost_usd: 0.04,
      }));
      const result = await run(f, engine);
      expect(result.status).toBe('satisfied');
      expect(result.iterations_completed).toBe(1);
    } finally {
      f.cleanup();
    }
  });

  it('makes no prober call without the flag', async () => {
    const f = fixture();
    try {
      const engine = probed(f);
      const result = await run(f, engine);
      expect(result.iterations_completed).toBe(1);
      expect(engine.calls.map(seat_of)).not.toContain('prober');
    } finally {
      f.cleanup();
    }
  });

  it('is refused where no verifier is seated, before any spend', () => {
    const f = fixture();
    try {
      const base: VolleyConfig = { prompt: 'p', criteria: 'c', workspace: f.workspace, check: 'none' };
      expect(() => resolve_config({ ...base, probe: true }, { env: {} })).toThrow(/--probe \(probe\) adds a pass to the verifier/);
      expect(resolve_config(base, { env: {} }).probe).toBe(false);
    } finally {
      f.cleanup();
    }
  });
});

describe('the lean run (--lean)', () => {
  function lean_probe(f: Fixture): MockReply {
    return {
      content: {
        results: [],
        findings: [
          {
            slug: 'gamma-missing',
            text: 'The goal says to write the three files, and src/gamma.txt is not written.',
            command: 'test -f src/gamma.txt || { echo "no gamma"; exit 1; }',
            saw: 'no src/gamma.txt',
          },
        ],
      },
      cost_usd: 0.04,
      effect: () => appendFileSync(f.log, 'prober\n'),
    };
  }

  /** The lean fixture: no tester writes the visible tests, so the check is a
   * plain one the first build already passes. */
  function lean_fixture(overrides: Partial<ResolvedConfig> = {}): Fixture {
    const f = fixture({ lean: true, probe: true, ...overrides });
    return { ...f, config: { ...f.config, check: `echo check >> ${f.log}; test -f src/alpha.txt` } };
  }

  function lean_engine(f: Fixture, fixed_on: number) {
    let builds = 0;
    return mock_engine((call) => {
      const seat = seat_of(call);
      if (seat === 'prober') return lean_probe(f);
      if (seat === 'ruling') return rules('stands', 'There is still no src/gamma.txt.');
      if (seat !== 'builder') throw new Error(`the lean run called the ${seat} seat`);
      builds += 1;
      return builder_reply(f, () => {
        write(f.workspace, feature('S1'), 'alpha\n');
        write(f.workspace, feature('S2'), 'beta\n');
        if (builds >= fixed_on) write(f.workspace, feature('S3'), 'gamma\n');
      });
    });
  }

  it('is the builder, the gate and one probe: no contract, tester, review or verifier is called', async () => {
    const f = lean_fixture();
    try {
      const engine = lean_engine(f, 2);
      const result = await run(f, engine);

      expect(result.status).toBe('satisfied');
      expect(result.iterations_completed).toBe(2);
      expect(engine.calls.map(seat_of)).toEqual(['builder', 'prober', 'builder']);
      expect(result.contract_cost_usd).toBe(0);
      expect(result.tester_cost_usd).toBe(0);
      const first = prompt_text(engine.calls[0]);
      expect(first).not.toContain('CONTRACT');
      // No tester wrote a test, so the builder is told of no conflict file.
      expect(String(engine.calls[0]?.opts.system)).not.toContain('VOLLEY_TEST_CONFLICT.md');
      const second = prompt_text(engine.calls[2]);
      expect(second).toContain('DEFECTS A PROBER SHOWED');
      expect(second).toContain('gamma-missing: The goal says to write the three files, and src/gamma.txt is not written.');
      expect(second).not.toContain('test -f src/gamma.txt');
    } finally {
      f.cleanup();
    }
  });

  it("volleys against the probe's bar until it passes, with one ruling and no other call but the builder's after the probe", async () => {
    const f = lean_fixture();
    try {
      const engine = lean_engine(f, 3);
      const result = await run(f, engine);

      expect(result.status).toBe('satisfied');
      expect(result.iterations_completed).toBe(3);
      expect(engine.calls.map(seat_of)).toEqual(['builder', 'prober', 'builder', 'ruling', 'builder']);
      const third = prompt_text(engine.calls[4]);
      expect(third).toContain('gamma-missing');
    } finally {
      f.cleanup();
    }
  });

  it('ends not satisfied, naming the finding, when the rounds run out with the bar unmet', async () => {
    const f = lean_fixture();
    try {
      const result = await run(f, lean_engine(f, 99));
      expect(result.status).not.toBe('satisfied');
      expect(result.iterations_completed).toBe(3);
      expect(JSON.stringify(result.verify)).toContain('gamma-missing');
    } finally {
      f.cleanup();
    }
  });

  it('ends satisfied after one round when the probe shows nothing', async () => {
    const f = lean_fixture();
    try {
      const engine = mock_engine((call) => {
        if (seat_of(call) === 'prober') return { content: { results: [], findings: [] }, cost_usd: 0.04 };
        return builder_reply(f, () => write_features(f));
      });
      const result = await run(f, engine);
      expect(result.status).toBe('satisfied');
      expect(result.iterations_completed).toBe(1);
      expect(engine.calls.map(seat_of)).toEqual(['builder', 'prober']);
    } finally {
      f.cleanup();
    }
  });

  /** A lean run whose builder mends the defect another way than the probe's
   * command allows: the command wants src/gamma.txt, the fix writes
   * src/gamma.md, and `ruling` is what the prober says of that. */
  function disputed_engine(f: Fixture, ruling: () => MockReply, third_build: () => void = () => {}) {
    let builds = 0;
    return mock_engine((call) => {
      const seat = seat_of(call);
      if (seat === 'prober') return lean_probe(f);
      if (seat === 'ruling') return ruling();
      if (seat !== 'builder') throw new Error(`the lean run called the ${seat} seat`);
      builds += 1;
      return builder_reply(f, () => {
        write(f.workspace, feature('S1'), 'alpha\n');
        write(f.workspace, feature('S2'), 'beta\n');
        if (builds >= 2) write(f.workspace, 'src/gamma.md', 'gamma\n');
        if (builds >= 3) third_build();
      });
    });
  }

  function rules(ruling: 'stands' | 'rewrite' | 'withdraw', reason: string, command: string | null = null): MockReply {
    return { content: { rulings: [{ slug: 'gamma-missing', ruling, reason, command }] }, cost_usd: 0.03 };
  }

  it("closes a finding the builder mended another way, when the prober rewrites its command and the harness sees it pass", async () => {
    const f = lean_fixture();
    try {
      const engine = disputed_engine(f, () => rules('rewrite', 'The build writes gamma as src/gamma.md, which the goal allows.', 'test -f src/gamma.txt || test -f src/gamma.md'));
      const result = await run(f, engine);

      expect(result.status).toBe('satisfied');
      expect(result.iterations_completed).toBe(2);
      expect(engine.calls.map(seat_of)).toEqual(['builder', 'prober', 'builder', 'ruling']);
      const ruling = engine.calls[3];
      const prompt = prompt_text(ruling);
      expect(prompt).toContain('DISPUTED FINDINGS');
      expect(prompt).toContain('recorded command: test -f src/gamma.txt');
      expect(prompt).toContain('no gamma');
      const second = JSON.parse(
        readFileSync(join(run_state_dir(f.config), 'iterations', '002', 'summary.json'), 'utf8'),
      ) as { verification: { rulings?: { rulings: Array<{ slug: string; ruling: string; outcome: string }> } } };
      expect(second.verification.rulings?.rulings).toEqual([
        expect.objectContaining({ slug: 'gamma-missing', ruling: 'rewrite', outcome: 'closed' }),
      ]);
    } finally {
      f.cleanup();
    }
  });

  it('drops a finding the prober withdraws', async () => {
    const f = lean_fixture();
    try {
      const engine = disputed_engine(f, () => rules('withdraw', 'The goal names no file type for gamma.'));
      const result = await run(f, engine);
      expect(result.status).toBe('satisfied');
      expect(result.iterations_completed).toBe(2);
    } finally {
      f.cleanup();
    }
  });

  it("sends the prober's reason to the builder when the finding stands, and rules on it only once", async () => {
    const f = lean_fixture();
    try {
      const engine = disputed_engine(
        f,
        () => rules('stands', 'The build writes src/gamma.md, and the goal names src/gamma.txt.'),
        () => write(f.workspace, feature('S3'), 'gamma\n'),
      );
      const result = await run(f, engine);

      expect(result.status).toBe('satisfied');
      expect(result.iterations_completed).toBe(3);
      expect(engine.calls.map(seat_of)).toEqual(['builder', 'prober', 'builder', 'ruling', 'builder']);
      const third = prompt_text(engine.calls[4]);
      expect(third).toContain('seen: The build writes src/gamma.md, and the goal names src/gamma.txt.');
      expect(third).not.toContain('test -f src/gamma.txt');
    } finally {
      f.cleanup();
    }
  });

  it('keeps the recorded command when a rewritten one still fails, under the new command and reason', async () => {
    const f = lean_fixture({ max_iterations: 2 });
    try {
      const engine = disputed_engine(f, () => rules('rewrite', 'Neither form holds the word gamma twice.', 'grep -c gamma src/gamma.md | grep -qx 2'));
      const result = await run(f, engine);
      expect(result.status).not.toBe('satisfied');
      expect(engine.calls.map(seat_of).filter((seat) => seat === 'ruling')).toHaveLength(1);
      expect(JSON.stringify(result.verify)).toContain('gamma-missing');
    } finally {
      f.cleanup();
    }
  });

  it('counts its rounds from the probe, so rounds spent reaching a green gate leave the fix its budget', async () => {
    const f = lean_fixture({ max_iterations: 3 });
    try {
      let builds = 0;
      const engine = mock_engine((call) => {
        const seat = seat_of(call);
        if (seat === 'prober') return lean_probe(f);
        if (seat === 'ruling') return rules('stands', 'There is still no src/gamma.txt.');
        builds += 1;
        return builder_reply(f, () => {
          // Two builds before the gate is green, then a fix that misses, then one that lands.
          if (builds >= 2) write(f.workspace, feature('S1'), 'alpha\n');
          if (builds >= 4) write(f.workspace, feature('S3'), 'gamma\n');
        });
      });
      const result = await run(f, engine);
      // Three rounds from the seed would have ended on the fix that missed.
      expect(engine.calls.map(seat_of)).toEqual(['builder', 'builder', 'prober', 'builder', 'ruling', 'builder']);
      expect(result.status).toBe('satisfied');
      expect(result.iterations_completed).toBe(4);
    } finally {
      f.cleanup();
    }
  });

  const PINS: MockReply = {
    content: {
      guards: [
        { slug: 'readme-line', text: 'README.md still reads "the seed".', command: 'grep -qx "the seed" README.md', saw: 'It reads `the seed`.' },
        { slug: 'no-such-file', text: 'nothing.txt is there.', command: 'test -f nothing.txt', saw: 'It is there.' },
      ],
    },
    cost_usd: 0.05,
  };

  /** A lean run with a pinner, whose first build rewrites README.md and whose
   * second puts it back. The prober shows nothing. */
  function pinned_engine(f: Fixture) {
    let builds = 0;
    return mock_engine((call) => {
      const seat = seat_of(call);
      if (seat === 'pinner') return PINS;
      if (seat === 'prober') return { content: { results: [], findings: [] }, cost_usd: 0.04 };
      if (seat !== 'builder') throw new Error(`the lean run called the ${seat} seat`);
      builds += 1;
      return builder_reply(f, () => {
        write_features(f);
        write(f.workspace, 'README.md', builds === 1 ? 'rewritten\n' : 'the seed\n');
      });
    });
  }

  it('pins what holds before the build, keeps only the checks that pass on the seed, and sends back a build that breaks one', async () => {
    const f = lean_fixture({ pin: true });
    try {
      const engine = pinned_engine(f);
      const result = await run(f, engine);

      expect(result.status).toBe('satisfied');
      expect(result.iterations_completed).toBe(2);
      expect(engine.calls.map(seat_of)).toEqual(['pinner', 'builder', 'prober', 'builder']);
      // The pinner reads the goal over the code as it is, and no contract.
      const pin_prompt = prompt_text(engine.calls[0]);
      expect(pin_prompt).toContain('GOAL\n----\nwrite the three files');
      expect(pin_prompt).toContain('README.md');
      // The builder is told what must still hold, in words, from the start.
      const first = prompt_text(engine.calls[1]);
      expect(first).toContain('WHAT MUST STILL HOLD');
      expect(first).toContain('C1 (readme-line): README.md still reads "the seed".');
      expect(first).not.toContain('grep -qx');
      // The pin that fails on the seed describes nothing, and is not kept.
      expect(first).not.toContain('nothing.txt');
      // The broken guard goes back in words, with what held before.
      const second = prompt_text(engine.calls[3]);
      expect(second).toContain('BEHAVIOUR YOUR WORK CHANGED');
      expect(second).toContain('C1: README.md still reads "the seed".');
      expect(second).toContain('on the code as it was: It reads `the seed`.');
      expect(second).not.toContain('grep -qx');
    } finally {
      f.cleanup();
    }
  });

  it("keeps the guards' commands in the run's state and out of the workspace", async () => {
    const f = lean_fixture({ pin: true });
    try {
      await run(f, pinned_engine(f));
      const stored = JSON.parse(readFileSync(join(run_state_dir(f.config), 'guards.json'), 'utf8')) as {
        guards: Array<{ subject: string; command: string }>;
      };
      expect(stored.guards).toEqual([expect.objectContaining({ subject: 'C1', command: 'grep -qx "the seed" README.md' })]);
      expect(existsSync(join(f.workspace, 'guards.json'))).toBe(false);
      expect(readFileSync(join(f.workspace, 'README.md'), 'utf8')).toBe('the seed\n');
    } finally {
      f.cleanup();
    }
  });

  it("pins a caller's constraints without --pin, and only those", async () => {
    const f = lean_fixture({
      caller_items: [
        { id: 'C1', kind: 'C', slug: 'readme-stays', text: 'README.md is left as it is.', source: 'caller' },
        { id: 'S1', kind: 'S', slug: 'alpha', text: 'running the tool writes src/alpha.txt.', source: 'caller' },
      ],
    });
    try {
      const engine = pinned_engine(f);
      await run(f, engine);
      const pin_prompt = prompt_text(engine.calls[0]);
      expect(seat_of(engine.calls[0] as MockCall)).toBe('pinner');
      expect(pin_prompt).toContain("THE CALLER'S CONSTRAINTS");
      expect(pin_prompt).toContain('- README.md is left as it is.');
      expect(pin_prompt).not.toContain('writes src/alpha.txt');
      expect(pin_prompt).toContain('pin nothing else');
    } finally {
      f.cleanup();
    }
  });

  it('seats no pinner without --pin or a constraint, and refuses --pin outside a lean run', () => {
    const f = fixture();
    try {
      const full: VolleyConfig = { prompt: 'p', criteria: 'c', workspace: f.workspace, check: 'true', verify: 'always', critic: 'none' };
      expect(() => resolve_config({ ...full, pin: true }, { env: {} })).toThrow(/--pin \(pin\) pins what a lean run must not change/);
      expect(resolve_config({ ...full, lean: true, pin: true }, { env: {} }).pin).toBe(true);
      expect(resolve_config({ ...full, lean: true }, { env: {} }).pin).toBe(false);
    } finally {
      f.cleanup();
    }
  });

  it('is on only under the full run, and turns the prober on', () => {
    const f = fixture();
    try {
      const base: VolleyConfig = { prompt: 'p', criteria: 'c', workspace: f.workspace, check: 'true' };
      expect(() => resolve_config({ ...base, lean: true }, { env: {} })).toThrow(/--lean \(lean\) thins the full run/);
      const full: VolleyConfig = { ...base, verify: 'always', critic: 'none' };
      const resolved = resolve_config({ ...full, lean: true }, { env: {} });
      expect(resolved.lean).toBe(true);
      expect(resolved.probe).toBe(true);
      expect(resolve_config(full, { env: {} }).lean).toBe(false);
    } finally {
      f.cleanup();
    }
  });
});

describe('the lean run with a spec (--spec)', () => {
  const BRIEF = '## What to build\nThree files.\n\n## Steps\n1. Write src/alpha.txt.';

  function spec_engine(f: Fixture) {
    return mock_engine((call) => {
      const seat = seat_of(call);
      if (seat === 'contract') {
        const reply = contract_reply(f);
        return { ...reply, content: { ...(reply.content as object), brief: BRIEF } };
      }
      if (seat === 'tester') return tester_reply(f);
      if (seat === 'prober') return { content: { results: [], findings: [] }, cost_usd: 0.04 };
      if (seat !== 'builder') throw new Error(`the lean run with a spec called the ${seat} seat`);
      return builder_reply(f, () => write_features(f));
    });
  }

  it('seats the spec and the tester before the build, and no review or verifier after it', async () => {
    const f = fixture({ lean: true, probe: true, spec: true });
    try {
      const engine = spec_engine(f);
      const result = await run(f, engine);

      expect(result.status).toBe('satisfied');
      expect(result.iterations_completed).toBe(1);
      expect(engine.calls.map(seat_of)).toEqual(['contract', 'tester', 'builder', 'prober']);
      // The spec seat is asked for a brief, on top of its items.
      expect(String(engine.calls[0]?.opts.system)).toContain("THIS RUN: A SPEC AND A BUILDER'S BRIEF");
    } finally {
      f.cleanup();
    }
  });

  it("gives the builder the caller's goal whole, then the brief, then the items its tests were written from", async () => {
    const f = fixture({ lean: true, probe: true, spec: true });
    try {
      const engine = spec_engine(f);
      await run(f, engine);
      const builder = engine.calls.find((call) => seat_of(call) === 'builder');
      const prompt = prompt_text(builder);
      const task = prompt.indexOf('TASK\n----\nwrite the three files');
      const brief = prompt.indexOf("THE SPEC SEAT'S BRIEF");
      const contract = prompt.indexOf('CONTRACT');
      expect(task).toBeGreaterThanOrEqual(0);
      expect(brief).toBeGreaterThan(task);
      expect(contract).toBeGreaterThan(brief);
      expect(prompt).toContain('## Steps\n1. Write src/alpha.txt.');
      expect(prompt).toContain('where the\nbrief and the task differ, the task wins');
      expect(prompt).toContain('A test was written from');
      // Its tests can conflict with the task, so it is told how to say so.
      expect(String(builder?.opts.system)).toContain('VOLLEY_TEST_CONFLICT.md');
    } finally {
      f.cleanup();
    }
  });

  it("hands the prober the caller's goal and never the brief or the items", async () => {
    const f = fixture({ lean: true, probe: true, spec: true });
    try {
      const engine = spec_engine(f);
      await run(f, engine);
      const prompt = prompt_text(engine.calls.find((call) => seat_of(call) === 'prober'));
      expect(prompt).toContain('GOAL\n----\nwrite the three files');
      expect(prompt).not.toContain('## What to build');
      expect(prompt).not.toContain('CONTRACT');
    } finally {
      f.cleanup();
    }
  });

  it('asks for no brief outside --spec, and is refused without --lean or beside --pin', () => {
    const f = fixture();
    try {
      const full: VolleyConfig = { prompt: 'p', criteria: 'c', workspace: f.workspace, check: 'true', verify: 'always', critic: 'none' };
      expect(() => resolve_config({ ...full, spec: true }, { env: {} })).toThrow(/--spec \(spec\) adds a spec seat to a lean run/);
      expect(() => resolve_config({ ...full, lean: true, pin: true, spec: true }, { env: {} })).toThrow(/each write the run's contract/);
      expect(resolve_config({ ...full, lean: true, spec: true }, { env: {} }).spec).toBe(true);
      expect(resolve_config({ ...full, lean: true }, { env: {} }).spec).toBe(false);
    } finally {
      f.cleanup();
    }
  });
});

describe('the stepped build (--steps)', () => {
  const STEPS = ['Write src/alpha.txt.', 'Write src/beta.txt.', 'Write the last file, then run the whole check.'];

  /** A spec seat that returns three steps, and a builder that writes one
   * feature file a session. */
  function stepped_engine(f: Fixture, steps: unknown = STEPS) {
    let sessions = 0;
    return mock_engine((call) => {
      const seat = seat_of(call);
      if (seat === 'contract') {
        const reply = contract_reply(f);
        return { ...reply, content: { ...(reply.content as object), brief: '## Steps\n1. alpha 2. beta 3. the rest', steps } };
      }
      if (seat === 'tester') return tester_reply(f);
      if (seat === 'prober') return { content: { results: [], findings: [] }, cost_usd: 0.04 };
      if (seat !== 'builder') throw new Error(`the stepped build called the ${seat} seat`);
      const id = IDS[sessions];
      sessions += 1;
      return builder_reply(f, () => {
        if (id !== undefined) write(f.workspace, feature(id), `${NAMES[id]}\n`);
      });
    });
  }

  it('gives the builder a fresh session a step, each with the ledger of the steps before, and probes only after the last', async () => {
    const f = fixture({ lean: true, probe: true, spec: true, steps: true, max_iterations: 2 });
    try {
      const engine = stepped_engine(f);
      const result = await run(f, engine);

      // Three steps are three rounds, and the round budget of two is for the
      // rounds after them: none was needed.
      expect(result.status).toBe('satisfied');
      expect(result.iterations_completed).toBe(3);
      expect(engine.calls.map(seat_of)).toEqual(['contract', 'tester', 'builder', 'builder', 'builder', 'prober']);
      expect(String(engine.calls[0]?.opts.system)).toContain('THIS RUN: THE BUILD AS STEPS');

      const prompts = engine.calls.filter((call) => seat_of(call) === 'builder').map((call) => prompt_text(call));
      expect(prompts[0]).toContain("THIS SESSION'S STEP (1 of 3)");
      expect(prompts[0]).toContain('Write src/alpha.txt.');
      expect(prompts[0]).not.toContain('THE STEPS DONE SO FAR');
      expect(prompts[0]).toContain('tests of the finished work may still fail');

      expect(prompts[1]).toContain("THIS SESSION'S STEP (2 of 3)");
      expect(prompts[1]).toContain('THE STEPS DONE SO FAR');
      expect(prompts[1]).toContain('Step 1: Write src/alpha.txt.');
      expect(prompts[1]).toContain('the session said: built it');
      expect(prompts[1]).toContain(`files changed in the build by then: ${feature('S1')}`);
      // The check after step one was red, with two files to go: the ledger
      // says so in a word, and the failed check's output is not handed on.
      expect(prompts[1]).toContain('the check after it: red');
      expect(prompts[1]).not.toContain('PREVIOUS CHECK');

      expect(prompts[2]).toContain("THIS SESSION'S STEP (3 of 3)");
      expect(prompts[2]).toContain('Step 2: Write src/beta.txt.');
      expect(prompts[2]).toContain('This is the last step');
    } finally {
      f.cleanup();
    }
  });

  it("lays a confirmed defect's fix out as steps too, and re-runs the prober's command after the last", async () => {
    const f = fixture({ lean: true, probe: true, spec: true, steps: true, max_iterations: 2 });
    try {
      let sessions = 0;
      const engine = mock_engine((call) => {
        const seat = seat_of(call);
        if (seat === 'contract') {
          const reply = contract_reply(f);
          return { ...reply, content: { ...(reply.content as object), brief: '## Steps\n1. all three', steps: ['Write the three files.'] } };
        }
        if (seat === 'tester') return tester_reply(f);
        if (seat === 'prober') {
          return {
            content: {
              results: [],
              findings: [{ slug: 'alpha-not-done', text: 'Nothing marks alpha as done.', command: 'test -f src/alpha.done', saw: 'no src/alpha.done' }],
            },
            cost_usd: 0.04,
          };
        }
        if (seat === 'fix_steps') {
          return { content: { steps: ['Add src/alpha.done beside src/alpha.txt, then run the whole check.'], left_out: [] }, cost_usd: 0.03 };
        }
        if (seat !== 'builder') throw new Error(`the stepped fix called the ${seat} seat`);
        sessions += 1;
        const session = sessions;
        return builder_reply(f, () => {
          if (session === 1) write_features(f);
          else write(f.workspace, 'src/alpha.done', 'done\n');
        });
      });
      const result = await run(f, engine);

      expect(result.status).toBe('satisfied');
      expect(engine.calls.map(seat_of)).toEqual(['contract', 'tester', 'builder', 'prober', 'fix_steps', 'builder']);

      // The seat that lays the fix out is told what is wrong and what was
      // seen, and never the command that shows it.
      const asked = prompt_text(engine.calls[4]);
      expect(asked).toContain('alpha-not-done: Nothing marks alpha as done.');
      expect(asked).toContain('what was seen: no src/alpha.done');
      expect(asked).not.toContain('test -f src/alpha.done');
      expect(asked).toContain('1. Write the three files. (check after it: green)');

      // The fix is a stepped round like the build's: its step, the ledger,
      // and no command.
      const fix = prompt_text(engine.calls[5]);
      expect(fix).toContain("THIS SESSION'S STEP (2 of 2)");
      expect(fix).toContain('Add src/alpha.done beside src/alpha.txt');
      expect(fix).toContain('Step 1: Write the three files.');
      expect(fix).not.toContain('test -f src/alpha.done');
    } finally {
      f.cleanup();
    }
  });

  it('runs as the spec run does when the seat returns no steps', async () => {
    const f = fixture({ lean: true, probe: true, spec: true, steps: true });
    try {
      const engine = mock_engine((call) => {
        const seat = seat_of(call);
        if (seat === 'contract') return contract_reply(f);
        if (seat === 'tester') return tester_reply(f);
        if (seat === 'prober') return { content: { results: [], findings: [] }, cost_usd: 0.04 };
        return builder_reply(f, () => write_features(f));
      });
      const result = await run(f, engine);
      expect(result.status).toBe('satisfied');
      expect(engine.calls.map(seat_of)).toEqual(['contract', 'tester', 'builder', 'prober']);
      expect(prompt_text(engine.calls[2])).not.toContain("THIS SESSION'S STEP");
    } finally {
      f.cleanup();
    }
  });

  it('is refused without the spec seat that writes the steps', () => {
    const f = fixture();
    try {
      const lean: VolleyConfig = { prompt: 'p', criteria: 'c', workspace: f.workspace, check: 'true', verify: 'always', critic: 'none', lean: true };
      expect(() => resolve_config({ ...lean, steps: true }, { env: {} })).toThrow(/this run has no spec seat/);
      expect(resolve_config({ ...lean, spec: true, steps: true }, { env: {} }).steps).toBe(true);
      expect(resolve_config({ ...lean, spec: true }, { env: {} }).steps).toBe(false);
    } finally {
      f.cleanup();
    }
  });
});

describe('joining a prober\'s findings to the verifier\'s', () => {
  const finding = (slug: string, command: string) => ({ slug, command });

  it("keeps the verifier's first, leaves out a command already offered, and gives a taken slug a name of its own", () => {
    expect(
      join_findings(
        [finding('crash', 'a'), finding('leak', 'b')],
        [finding('leak', 'c'), finding('other', 'a'), finding('new', 'd')],
      ),
    ).toEqual([finding('crash', 'a'), finding('leak', 'b'), finding('leak-probe', 'c'), finding('new', 'd')]);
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
