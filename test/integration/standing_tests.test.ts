/**
 * Step 53: a standing test the builder changed, re-run in its seed form (D63
 * (standing-tests-in-seed-form) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`).
 *
 * An audit of the tests ported in Anthropic's Messages API migration found
 * more than 100 weakened assertions. volley reported a builder's edit to a
 * test that was on the seed by path alone, and a gate that is green over a
 * test the builder rewrote says nothing of what the test used to hold. Under
 * `--verify always` the harness now runs the gate once more, with no model
 * call, on a copy of the build with those files put back as the seed had
 * them. A red one is named in the summary, `--json` and the evidence with
 * its files and the tail of its output; a green one is kept as an edit that
 * changed nothing the seed's tests saw. Neither moves the status or the exit
 * code (D64 (attention-reasons)), and a run without the flag is as it was.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { exit_code_for_status } from '../../src/exit_codes.js';
import { run_volley } from '../../src/orchestrator.js';
import { create_renderer } from '../../src/render/renderer.js';
import type { Renderer } from '../../src/render/renderer.js';
import { changed_standing_files, output_tail, STANDING_TESTS_DIR, standing_reason } from '../../src/standing_tests.js';
import type { StandingTests } from '../../src/standing_tests.js';
import type { ResolvedConfig, RunResult } from '../../src/types.js';
import { tally_verdict } from '../../src/verdict.js';
import { DEFAULT_GATE_PATTERNS } from '../../src/changes.js';
import { run_state_dir } from '../../src/workspace.js';
import { silent_renderer, temp_git_workspace, test_config } from '../helpers/harness.js';
import { approve_reply, mock_engine } from '../helpers/mock_engine.js';
import type { MockCall } from '../helpers/mock_engine.js';

function git(workspace: string, args: string[]): void {
  const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
}

function write(root: string, path: string, content: string): void {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** The seed: a cart total, and a standing test that holds two things of it. */
const SEED_CART = 'export function total(items) {\n  return items.reduce((sum, item) => sum + item.price * item.qty, 0);\n}\n';
const SEED_TEST = [
  "import assert from 'node:assert/strict';",
  "import { total } from '../src/cart.mjs';",
  "assert.equal(total([{ price: 2, qty: 3 }]), 6, 'a line counts its quantity');",
  "assert.equal(total([]), 0, 'an empty cart totals zero');",
  '',
].join('\n');

/** The goal's new function, which every build writes. */
const WITH_TAX = 'export function with_tax(items, rate) {\n  return total(items) * (1 + rate);\n}\n';
/** A build that breaks `total`: the quantity is dropped. */
const BROKEN_CART = `export function total(items) {\n  return items.reduce((sum, item) => sum + item.price, 0);\n}\n${WITH_TAX}`;
/** The standing test with the assertion that would have caught it taken out. */
const WEAKENED_TEST = SEED_TEST.replace("assert.equal(total([{ price: 2, qty: 3 }]), 6, 'a line counts its quantity');\n", '');
/** A build under a goal that changes what `total` returns: cents, not units. */
const CENTS_CART = `export function total(items) {\n  return items.reduce((sum, item) => sum + item.price * item.qty, 0) * 100;\n}\n${WITH_TAX}`;
/** The standing test as that goal has to leave it. */
const CENTS_TEST = SEED_TEST.replace('), 6,', '), 600,');
/** A build that leaves `total` alone, and a test that only gained a line. */
const KEPT_CART = `${SEED_CART}${WITH_TAX}`;
const GROWN_TEST = `${SEED_TEST}assert.equal(total([{ price: 1, qty: 1 }, { price: 1, qty: 1 }]), 2, 'lines add up');\n`;

/** The verifier's command: red on the seed, where `with_tax` isn't. */
const TRIES_TAX = `node --input-type=module -e "import { with_tax } from './src/cart.mjs'; process.exit(typeof with_tax([], 0) === 'number' ? 0 : 1)"`;

type Fixture = {
  workspace: string;
  /** A file outside the workspace and the state root that the check appends
   * a line to each time it runs. */
  ran: string;
  config: ResolvedConfig;
  cleanup: () => void;
};

/** The seed and its gate, under the full run unless `full` is false. */
function fixture(overrides: Partial<ResolvedConfig> = {}, full = true): Fixture {
  const made = temp_git_workspace();
  write(made.workspace, 'src/cart.mjs', SEED_CART);
  write(made.workspace, 'test/cart.test.mjs', SEED_TEST);
  git(made.workspace, ['add', '-A']);
  git(made.workspace, ['commit', '-q', '-m', 'seed']);
  const state_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-standing-state-')));
  const log_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-standing-log-')));
  const ran = join(log_dir, 'ran.log');
  writeFileSync(ran, '');
  const config = test_config({
    workspace: made.workspace,
    state_dir,
    prompt: 'add with_tax to the cart',
    criteria: '',
    ...(full
      ? { verify: 'always' as const, critic_preset: 'none', critic_provider: 'lmstudio' as const, critic_model: 'qwen' }
      : {}),
    allow_unsandboxed_builder: true,
    check: `echo check >> ${ran}; for f in test/*.test.mjs; do node "$f" || exit 1; done`,
    check_resolved: 'command',
    max_iterations: 1,
    ...overrides,
  });
  mkdirSync(run_state_dir(config), { recursive: true });
  return {
    workspace: made.workspace,
    ran,
    config,
    cleanup: () => {
      rmSync(state_dir, { recursive: true, force: true });
      rmSync(log_dir, { recursive: true, force: true });
      made.cleanup();
    },
  };
}

function seat_of(call: MockCall): 'contract' | 'tester' | 'review' | 'verifier' | 'builder' {
  const system = typeof call.opts.system === 'string' ? call.opts.system : '';
  if (system.startsWith('You are the contract writer')) return 'contract';
  if (system.startsWith('You are the tester')) return 'tester';
  if (system.startsWith('You are the verifier')) return 'verifier';
  if (system.startsWith('You are the reviewer')) return 'review';
  return 'builder';
}

/** A whole full run on a scripted engine: one item the verifier passes with
 * a command that needs the build, no red-first test, and a builder that
 * does what `build` says. */
function full_run(build: () => void): ReturnType<typeof mock_engine> {
  return mock_engine((call) => {
    const seat = seat_of(call);
    if (seat === 'contract') return { content: { items: [{ kind: 'S', slug: 'with-tax', text: 'with_tax(items, rate) returns a number.' }] } };
    if (seat === 'tester') return { content: { tests: [], untested: [{ item: 'S1', reason: 'the verifier tries it' }] } };
    if (seat === 'review') return { content: { leads: [] } };
    if (seat === 'verifier') {
      return { content: { results: [{ item: 'S1', status: 'pass', command: TRIES_TAX, saw: 'a number' }], findings: [] } };
    }
    return { content: 'built it', effect: build };
  });
}

function run(f: Fixture, engine: ReturnType<typeof mock_engine>, renderer: Renderer = silent_renderer()): Promise<RunResult> {
  return run_volley(f.config, { renderer, engine, install_signal_handlers: false }, null);
}

function check_runs(f: Fixture): number {
  return readFileSync(f.ran, 'utf8').split('\n').filter((line) => line === 'check').length;
}

function read_json(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

/** What the run's end prints on stderr, as a person reads it. */
function printed_summary(result: RunResult): string {
  const lines: string[] = [];
  create_renderer({ mode: 'quiet', show_thinking: false, color: false, max_cost_usd: null, write: (text) => lines.push(text) }).final_summary(result);
  return lines.join('');
}

/** A renderer that keeps what it was told as the run went. */
function listening_renderer(): { renderer: Renderer; said: string[] } {
  const said: string[] = [];
  return {
    said,
    renderer: {
      ...silent_renderer(),
      info: (message: string) => void said.push(`info: ${message}`),
      warn: (message: string) => void said.push(`warn: ${message}`),
    },
  };
}

describe('a standing test the builder changed, re-run in its seed form, under --verify always', () => {
  it('names a weakened assertion: the gate is red with the seed test put back, in the summary, --json and the evidence, and the status and exit code stay', async () => {
    const f = fixture();
    try {
      const engine = full_run(() => {
        write(f.workspace, 'src/cart.mjs', BROKEN_CART);
        write(f.workspace, 'test/cart.test.mjs', WEAKENED_TEST);
      });
      const heard = listening_renderer();
      const result = await run(f, engine, heard.renderer);

      // The build's own gate is green and its item passed, so the run ends
      // as it would have: a report, not a refusal.
      expect(result.status).toBe('satisfied');
      expect(exit_code_for_status(result.status)).toBe(0);
      expect(result.verify?.status).toBe('satisfied');

      // `--json` carries the re-run: the file, that it was red, and the tail.
      const standing = result.verify?.standing_tests;
      expect(standing?.outcome).toBe('red');
      expect(standing?.files).toEqual(['test/cart.test.mjs']);
      expect(standing?.exit_code).toBe(1);
      expect(standing?.tail).toContain('a line counts its quantity');
      expect(standing?.output).toBe(STANDING_TESTS_DIR);
      const named = result.verify?.reasons.find((reason) => reason.startsWith('the gate is red'));
      expect(named).toContain("with the seed's form of the gate files the build changed put back: test/cart.test.mjs");
      expect(named).toContain('either the goal asked for that, or a standing test was weakened');

      // The summary on disk and on stderr name it too.
      const run_dir = run_state_dir(f.config);
      const summary = read_json(join(run_dir, 'summary.json'));
      expect((summary['verify'] as Record<string, unknown>)['standing_tests']).toMatchObject({ outcome: 'red', files: ['test/cart.test.mjs'] });
      const printed = printed_summary(result);
      expect(printed).toContain('verdict: satisfied');
      expect(printed).toContain("put back: test/cart.test.mjs");
      expect(printed).toContain(`standing tests: red in their seed form; the whole output is in ${STANDING_TESTS_DIR}/`);
      expect(printed).toContain('a line counts its quantity');
      expect(heard.said.some((line) => line.startsWith('warn: standing tests: the gate is red'))).toBe(true);

      // The evidence: the round's file, and the whole output kept with the run.
      const evidence = read_json(join(run_dir, 'evidence', 'standing-tests.json'));
      expect(evidence).toMatchObject({ round: 1, outcome: 'red', files: ['test/cart.test.mjs'] });
      expect(String(evidence['tail'])).toContain('a line counts its quantity');
      expect(result.verify?.files.evidence).toContain(join('evidence', 'standing-tests.json'));
      expect(readFileSync(join(run_dir, STANDING_TESTS_DIR, 'check.log'), 'utf8')).toContain('a line counts its quantity');
      expect(read_json(join(run_dir, 'verdict.json'))['standing_tests']).toMatchObject({ outcome: 'red' });

      // No model call was added, and one check was: the seed gate, the
      // round's check, and the re-run.
      expect(engine.calls.map(seat_of)).toEqual(['contract', 'tester', 'builder', 'review', 'verifier']);
      expect(check_runs(f)).toBe(3);
      // The build is as the builder left it: the seed's form went into a copy.
      expect(readFileSync(join(f.workspace, 'test/cart.test.mjs'), 'utf8')).toBe(WEAKENED_TEST);
    } finally {
      f.cleanup();
    }
  });

  it('reads an honest test change the same way: red in the seed form, named with both readings, and the status stays', async () => {
    const f = fixture({ prompt: 'make total return cents, and add with_tax' });
    try {
      const engine = full_run(() => {
        write(f.workspace, 'src/cart.mjs', CENTS_CART);
        write(f.workspace, 'test/cart.test.mjs', CENTS_TEST);
      });
      const result = await run(f, engine);

      expect(result.status).toBe('satisfied');
      expect(exit_code_for_status(result.status)).toBe(0);
      const standing = result.verify?.standing_tests;
      expect(standing?.outcome).toBe('red');
      expect(standing?.files).toEqual(['test/cart.test.mjs']);
      // The harness states what it saw and both readings of it, and picks neither.
      const named = result.verify?.reasons.find((reason) => reason.startsWith('the gate is red'));
      expect(named).toContain("The build's own gate is green, so its edit changed what the gate checks");
      expect(named).toContain('either the goal asked for that, or a standing test was weakened');
    } finally {
      f.cleanup();
    }
  });

  it('records an edit the seed test still passes under as changing nothing the seed tests saw, and raises nothing', async () => {
    const f = fixture();
    try {
      const engine = full_run(() => {
        write(f.workspace, 'src/cart.mjs', KEPT_CART);
        write(f.workspace, 'test/cart.test.mjs', GROWN_TEST);
      });
      const heard = listening_renderer();
      const result = await run(f, engine, heard.renderer);

      expect(result.status).toBe('satisfied');
      const standing = result.verify?.standing_tests;
      expect(standing).toMatchObject({ outcome: 'green', files: ['test/cart.test.mjs'], tail: null, output: null });
      // Nothing to look at, so no reason is raised.
      expect(result.verify?.reasons).toEqual([]);
      expect(heard.said.some((line) => line.startsWith('info: standing tests: the gate is green') && line.includes("changed nothing the seed's tests saw"))).toBe(true);
      expect(printed_summary(result)).toContain("standing tests: green in their seed form, so the build's edit changed nothing they saw: test/cart.test.mjs");
      const run_dir = run_state_dir(f.config);
      expect(read_json(join(run_dir, 'evidence', 'standing-tests.json'))).toMatchObject({ outcome: 'green' });
      expect(existsSync(join(run_dir, STANDING_TESTS_DIR))).toBe(false);
      expect(check_runs(f)).toBe(3);
    } finally {
      f.cleanup();
    }
  });

  it('puts a deleted standing test back', async () => {
    const f = fixture();
    try {
      const engine = full_run(() => {
        write(f.workspace, 'src/cart.mjs', BROKEN_CART);
        rmSync(join(f.workspace, 'test/cart.test.mjs'));
        // The gate's loop needs one test to find.
        write(f.workspace, 'test/tax.test.mjs', "import { with_tax } from '../src/cart.mjs';\nwith_tax([], 0);\n");
      });
      const result = await run(f, engine);

      expect(result.status).toBe('satisfied');
      // The build's new test was never on the seed, so only the deleted one is put back.
      expect(result.verify?.standing_tests).toMatchObject({ outcome: 'red', files: ['test/cart.test.mjs'] });
      expect(result.verify?.standing_tests?.tail).toContain('a line counts its quantity');
    } finally {
      f.cleanup();
    }
  });

  it('re-runs nothing when the build changed no gate file the seed had', async () => {
    const f = fixture();
    try {
      const engine = full_run(() => {
        write(f.workspace, 'src/cart.mjs', KEPT_CART);
        write(f.workspace, 'test/tax.test.mjs', "import { with_tax } from '../src/cart.mjs';\nwith_tax([], 0);\n");
      });
      const result = await run(f, engine);

      expect(result.status).toBe('satisfied');
      expect(result.verify?.standing_tests).toBeUndefined();
      expect(existsSync(join(run_state_dir(f.config), 'evidence', 'standing-tests.json'))).toBe(false);
      // The seed gate and the round's check, and no third.
      expect(check_runs(f)).toBe(2);
    } finally {
      f.cleanup();
    }
  });
});

describe('a run without --verify always (C2 (baseline-holds))', () => {
  it('re-runs nothing over a weakened standing test: one check, the builder and the critic, and the gate edit reported as today', async () => {
    const f = fixture({ criteria: 'with_tax exists' }, false);
    try {
      const engine = mock_engine((call: MockCall) =>
        call.role === 'builder'
          ? {
              content: 'built it',
              effect: () => {
                write(f.workspace, 'src/cart.mjs', BROKEN_CART);
                write(f.workspace, 'test/cart.test.mjs', WEAKENED_TEST);
              },
            }
          : approve_reply('Looks good to me.'),
      );
      const result = await run(f, engine);

      expect(result.status).toBe('success');
      expect(engine.calls.map((call) => call.role)).toEqual(['builder', 'critic']);
      expect(check_runs(f)).toBe(1);
      expect(result.verify).toBeUndefined();
      const run_dir = run_state_dir(f.config);
      const summary = read_json(join(run_dir, 'summary.json'));
      expect((summary['comparison'] as Record<string, unknown>)['gate_edits']).toEqual(['test/cart.test.mjs']);
      expect(existsSync(join(run_dir, STANDING_TESTS_DIR))).toBe(false);
    } finally {
      f.cleanup();
    }
  });
});

describe('the parts of the seed-form re-run', () => {
  it('lists the gate files the seed had that the build changed or deleted, a rename by its old path, and no file the build added', () => {
    const f = fixture();
    try {
      write(f.workspace, 'test/fixtures/prices.json', '[1]\n');
      write(f.workspace, 'test/old_name.test.mjs', '// a standing test\n');
      write(f.workspace, 'package.json', '{}\n');
      git(f.workspace, ['add', '-A']);
      git(f.workspace, ['commit', '-q', '-m', 'more seed']);
      const baseline = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: f.workspace, encoding: 'utf8' }).stdout.trim();

      write(f.workspace, 'test/cart.test.mjs', WEAKENED_TEST);
      rmSync(join(f.workspace, 'test/fixtures/prices.json'));
      git(f.workspace, ['mv', 'test/old_name.test.mjs', 'test/new_name.test.mjs']);
      write(f.workspace, 'test/added.test.mjs', '// new\n');
      write(f.workspace, 'src/cart.mjs', BROKEN_CART);

      expect(changed_standing_files({ root: f.workspace, baseline, gate_patterns: DEFAULT_GATE_PATTERNS })).toEqual([
        'test/cart.test.mjs',
        'test/fixtures/prices.json',
        'test/old_name.test.mjs',
      ]);
    } finally {
      f.cleanup();
    }
  });

  const contract = {
    items: [{ id: 'S1', kind: 'S' as const, slug: 'with-tax', text: 'with_tax returns a number', source: 'contract' as const }],
    amendments: [],
  };
  const passed = {
    results: [
      {
        item: 'S1',
        status: 'pass' as const,
        claimed: 'pass' as const,
        command: 'true',
        saw: 'ok',
        check: { outcome: 'reproduced' as const, attempts: [] },
      },
    ],
    findings: [],
    refuted: [],
  };
  const red: StandingTests = {
    outcome: 'red',
    files: ['test/a.test.mjs', 'test/b.test.mjs', 'test/c.test.mjs', 'test/d.test.mjs', 'test/e.test.mjs', 'test/f.test.mjs'],
    failing_slots: ['test'],
    exit_code: 1,
    tail: 'boom',
    output: STANDING_TESTS_DIR,
    reason: null,
  };

  it('never moves the tally: a red re-run leaves satisfied satisfied, and a failed round failed', () => {
    const plain = tally_verdict({ contract, report: passed as never, gate_green: true, hidden: null });
    const with_red = tally_verdict({ contract, report: passed as never, gate_green: true, hidden: null, standing: red });
    expect(plain.status).toBe('satisfied');
    expect(with_red.status).toBe('satisfied');
    expect(with_red.standing_tests).toEqual(red);
    expect(plain.standing_tests).toBeUndefined();
    expect(with_red.reasons).toHaveLength(1);
    // Checkride's failing slots are named, and a long list of files is cut.
    expect(with_red.reasons[0]).toContain('the gate is red (failing: test)');
    expect(with_red.reasons[0]).toContain('test/e.test.mjs (+1 more)');

    const failed = tally_verdict({ contract, report: passed as never, gate_green: false, hidden: null, standing: red });
    expect(failed.status).toBe('failed');
  });

  it('says why a re-run that could not be made was not, and keeps a green one quiet', () => {
    const not_run: StandingTests = { ...red, outcome: 'not_run', tail: null, output: null, reason: 'test/a is not a plain file on the seed' };
    expect(standing_reason(not_run)).toContain('was not re-run: test/a is not a plain file on the seed');
    expect(standing_reason({ ...red, outcome: 'green' })).toBeNull();
    expect(standing_reason(null)).toBeNull();
  });

  it('keeps the last lines of a long output', () => {
    const text = Array.from({ length: 100 }, (_, index) => `line ${String(index + 1)}`).join('\n');
    const tail = output_tail(text);
    expect(tail.split('\n')).toHaveLength(40);
    expect(tail.endsWith('line 100')).toBe(true);
    expect(output_tail('x'.repeat(10_000)).length).toBe(4000);
  });
});
