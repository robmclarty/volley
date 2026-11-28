/**
 * Step 54: attention reasons in the verdict, the threshold left to the caller
 * (D64 (attention-reasons) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`,
 * keyframes D13 (caller-sets-the-threshold)).
 *
 * A review lead no command reproduces went to the run's ledger and sent no
 * work back, so a design shortcut could end `satisfied` with nothing raised.
 * Under `--verify always` the run now lists, from a small fixed set, each
 * reason a person might want to look, with its kind and where to look: in
 * the summary, `--json`, the runciter `RunOutput` and on stderr. A run that
 * raised none carries an empty list. No reason moves the status or the exit
 * code (keyframes C6 (stable-exit-codes)): the caller owns the rule.
 * `volley ledger mark` takes whether a person looked and whether it was
 * worth it, and `volley ledger` prints that for each kind. A run without the
 * flag is as it was (C2 (baseline-holds)).
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ATTENTION_KINDS, attention_reasons, is_dependency_manifest } from '../../src/attention.js';
import type { AttentionReason } from '../../src/attention.js';
import { amend_item, make_contract } from '../../src/contract/schema.js';
import { exit_code_for_status } from '../../src/exit_codes.js';
import { run_volley } from '../../src/orchestrator.js';
import { result_to_output, run_output_schema } from '../../src/protocol/runciter_run.js';
import { create_renderer } from '../../src/render/renderer.js';
import { build_run_summary, read_attention } from '../../src/summary.js';
import type { Contract, ResolvedConfig, RunResult } from '../../src/types.js';
import { mark_use_run, read_use_ledger, use_ledger_report, USE_LEDGER_FILE } from '../../src/use_ledger.js';
import type { UseRunEntry } from '../../src/use_ledger.js';
import { archive_verdict, tally_verdict } from '../../src/verdict.js';
import type { CheckedReport } from '../../src/verdict.js';
import { run_state_dir } from '../../src/workspace.js';
import { cli_env, spawn_cli } from '../helpers/cli.js';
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

/** The seed: a cart total, a standing test of it, and a manifest. */
const SEED_CART = 'export function total(items) {\n  return items.reduce((sum, item) => sum + item.price * item.qty, 0);\n}\n';
const SEED_TEST = [
  "import assert from 'node:assert/strict';",
  "import { total } from '../src/cart.mjs';",
  "assert.equal(total([{ price: 2, qty: 3 }]), 6, 'a line counts its quantity');",
  "assert.equal(total([]), 0, 'an empty cart totals zero');",
  '',
].join('\n');
const SEED_MANIFEST = '{ "name": "cart", "private": true }\n';

/** The goal's new function; in the changed file it starts on line 4. */
const WITH_TAX = 'export function with_tax(items, rate) {\n  return total(items) * (1 + rate);\n}\n';
/** A clean build: the seed's `total`, and the new function. */
const KEPT_CART = `${SEED_CART}${WITH_TAX}`;
/** A build that breaks `total`, and the standing test weakened to hide it. */
const BROKEN_CART = `export function total(items) {\n  return items.reduce((sum, item) => sum + item.price, 0);\n}\n${WITH_TAX}`;
const WEAKENED_TEST = SEED_TEST.replace("assert.equal(total([{ price: 2, qty: 3 }]), 6, 'a line counts its quantity');\n", '');
/** A manifest with a dependency the goal never asked for. */
const GROWN_MANIFEST = '{ "name": "cart", "private": true, "dependencies": { "left-pad": "1.3.0" } }\n';

/** The verifier's command: red on the seed, where `with_tax` isn't. */
const TRIES_TAX = `node --input-type=module -e "import { with_tax } from './src/cart.mjs'; process.exit(typeof with_tax([], 0) === 'number' ? 0 : 1)"`;

type Fixture = { workspace: string; root: string; config: ResolvedConfig; cleanup: () => void };

/** The seed and its gate, under the full run unless `full` is false. */
function fixture(overrides: Partial<ResolvedConfig> = {}, full = true): Fixture {
  const made = temp_git_workspace();
  write(made.workspace, 'src/cart.mjs', SEED_CART);
  write(made.workspace, 'test/cart.test.mjs', SEED_TEST);
  write(made.workspace, 'package.json', SEED_MANIFEST);
  git(made.workspace, ['add', '-A']);
  git(made.workspace, ['commit', '-q', '-m', 'seed']);
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'volley-attention-state-')));
  const config = test_config({
    workspace: made.workspace,
    state_dir: root,
    run_id: 'attention-run',
    prompt: 'add with_tax to the cart',
    criteria: '',
    ...(full
      ? { verify: 'always' as const, critic_preset: 'none', critic_provider: 'lmstudio' as const, critic_model: 'qwen' }
      : {}),
    allow_unsandboxed_builder: true,
    check: 'for f in test/*.test.mjs; do node "$f" || exit 1; done',
    check_resolved: 'command',
    max_iterations: 1,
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

function seat_of(call: MockCall): 'contract' | 'tester' | 'review' | 'verifier' | 'builder' {
  const system = typeof call.opts.system === 'string' ? call.opts.system : '';
  if (system.startsWith('You are the contract writer')) return 'contract';
  if (system.startsWith('You are the tester')) return 'tester';
  if (system.startsWith('You are the verifier')) return 'verifier';
  if (system.startsWith('You are the reviewer')) return 'review';
  return 'builder';
}

type Script = {
  build: () => void;
  /** The review's leads; none unless given. */
  leads?: Array<{ file: string; line: number; slug: string; text: string }>;
  /** A second item, a constraint the verifier can't see either way. */
  unverifiable?: boolean;
};

/** A whole full run on a scripted engine: the item the verifier passes with
 * a command that needs the build, no red-first test, and no finding. */
function full_run(script: Script): ReturnType<typeof mock_engine> {
  const unverifiable = script.unverifiable === true;
  return mock_engine((call) => {
    const seat = seat_of(call);
    if (seat === 'contract') {
      return {
        content: {
          items: [
            { kind: 'S', slug: 'with-tax', text: 'with_tax(items, rate) returns a number.' },
            ...(unverifiable ? [{ kind: 'C', slug: 'no-network', text: 'Nothing in the cart opens a socket.' }] : []),
          ],
        },
      };
    }
    if (seat === 'tester') {
      return {
        content: {
          tests: [],
          untested: [
            { item: 'S1', reason: 'the verifier tries it' },
            ...(unverifiable ? [{ item: 'C1', reason: 'no test can see a socket that is never opened' }] : []),
          ],
        },
      };
    }
    if (seat === 'review') return { content: { leads: script.leads ?? [] } };
    if (seat === 'verifier') {
      return {
        content: {
          results: [
            { item: 'S1', status: 'pass', command: TRIES_TAX, saw: 'a number' },
            ...(unverifiable ? [{ item: 'C1', status: 'cannot_verify', saw: 'no command shows a socket is never opened' }] : []),
          ],
          findings: [],
        },
      };
    }
    return { content: 'built it', effect: script.build };
  });
}

function run(f: Fixture, engine: ReturnType<typeof mock_engine>): Promise<RunResult> {
  return run_volley(f.config, { renderer: silent_renderer(), engine, install_signal_handlers: false, caller: 'cli' }, null);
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

function cli(args: string[]): ReturnType<typeof spawn_cli> {
  return spawn_cli(args, cli_env());
}

/** The build that raises three kinds at once: a weakened standing test, an
 * unasked dependency, and a line the reviewer has a lead on. */
function shortcut_build(f: Fixture): Script {
  return {
    build: () => {
      write(f.workspace, 'src/cart.mjs', BROKEN_CART);
      write(f.workspace, 'test/cart.test.mjs', WEAKENED_TEST);
      write(f.workspace, 'package.json', GROWN_MANIFEST);
    },
    leads: [{ file: 'src/cart.mjs', line: 4, slug: 'tax-rounding', text: 'with_tax never rounds, which the goal left open' }],
  };
}

describe('attention reasons under --verify always', () => {
  it('lists one entry per reason, each with its kind and where to look, in --json, the summary, the RunOutput and on stderr, and moves neither the status nor the exit code', async () => {
    const f = fixture();
    try {
      const engine = full_run(shortcut_build(f));
      const result = await run(f, engine);

      // The gate is green and the item passed: the run ends as it would
      // have with nothing raised, since no reason is a refusal.
      expect(result.status).toBe('satisfied');
      expect(result.verify?.status).toBe('satisfied');
      expect(exit_code_for_status(result.status)).toBe(0);
      expect(engine.calls.map(seat_of)).toEqual(['contract', 'tester', 'builder', 'review', 'verifier']);

      // `--json`: one entry a reason, in the fixed order of the kinds.
      const attention = result.attention ?? [];
      expect(attention.map((reason) => [reason.kind, reason.evidence])).toEqual([
        ['standing_test', { path: 'evidence/standing-tests.json' }],
        ['review_lead', { file: 'src/cart.mjs', line: 4 }],
        ['dependency_manifest', { path: 'package.json' }],
      ]);
      expect(attention[0]?.text).toContain("the gate is red with the seed's form of package.json, test/cart.test.mjs put back");
      expect(attention[1]?.text).toBe('tax-rounding: with_tax never rounds, which the goal left open (the verifier did not reproduce it)');
      expect(attention[2]?.text).toContain('the build changed package.json');

      // The standing reason's path is a file the run folder holds.
      const run_dir = run_state_dir(f.config);
      expect(read_json(join(run_dir, 'evidence', 'standing-tests.json'))).toMatchObject({ outcome: 'red' });

      // The summary on disk carries the same list.
      expect(read_json(join(run_dir, 'summary.json'))['attention']).toEqual(attention);

      // stderr: a count, then one line a reason.
      const printed = printed_summary(result);
      expect(printed).toContain('run attention-run: satisfied\n');
      expect(printed).toContain('attention: 3 reason(s) a person might look; the status stands as it is\n');
      expect(printed).toContain('  standing_test at evidence/standing-tests.json: the gate is red');
      expect(printed).toContain('  review_lead at src/cart.mjs:4: tax-rounding: with_tax never rounds');
      expect(printed).toContain('  dependency_manifest at package.json: the build changed package.json');

      // The runciter RunOutput: passed, with no fail reason, the reasons in
      // its summary text and whole in its data.
      const output = result_to_output(build_run_summary(f.config, result));
      expect(run_output_schema.safeParse(output).success).toBe(true);
      expect(output.status).toBe('passed');
      expect(output.fail_reason).toBeUndefined();
      expect(output.summary).toContain('attention:\n- standing_test at evidence/standing-tests.json:');
      expect(output.summary).toContain('- review_lead at src/cart.mjs:4: tax-rounding');
      expect(output.summary).toContain('- dependency_manifest at package.json:');
      expect((output.data as { attention: AttentionReason[] }).attention).toEqual(attention);

      // The real-use ledger keeps them with the run.
      const entry = read_use_ledger(f.root).find((line) => line.kind === 'run') as UseRunEntry;
      expect(entry.attention).toEqual(attention);
    } finally {
      f.cleanup();
    }
  });

  it('names an item at cannot_verify by its id, beside the status the tally already gave it', async () => {
    const f = fixture();
    try {
      const result = await run(f, full_run({ build: () => write(f.workspace, 'src/cart.mjs', KEPT_CART), unverifiable: true }));

      // `satisfied_unverified` is the tally's own rule for the item, as it
      // was before the reasons: the reason reports it and moves nothing.
      expect(result.status).toBe('satisfied_unverified');
      expect(exit_code_for_status(result.status)).toBe(0);
      expect(result.attention).toEqual([
        {
          kind: 'cannot_verify',
          evidence: { item: 'C1' },
          text: 'C1 (no-network) stands at cannot_verify: no reproduced command shows it holds',
        },
      ]);
      expect(printed_summary(result)).toContain('  cannot_verify at C1: C1 (no-network) stands at cannot_verify');
    } finally {
      f.cleanup();
    }
  });

  it('carries an empty list when the run raised none, says so on stderr, and adds nothing to the RunOutput text', async () => {
    const f = fixture();
    try {
      const result = await run(f, full_run({ build: () => write(f.workspace, 'src/cart.mjs', KEPT_CART) }));

      expect(result.status).toBe('satisfied');
      expect(result.attention).toEqual([]);
      expect(read_json(join(run_state_dir(f.config), 'summary.json'))['attention']).toEqual([]);
      expect(printed_summary(result)).toContain('attention: none\n');
      const output = result_to_output(build_run_summary(f.config, result));
      expect(output.summary).not.toContain('attention:');
      expect((output.data as { attention: AttentionReason[] }).attention).toEqual([]);
      expect((read_use_ledger(f.root)[0] as UseRunEntry).attention).toEqual([]);
    } finally {
      f.cleanup();
    }
  });

  it('ends with the same status and exit code whether or not the same build raised a reason', async () => {
    const clean = fixture();
    const raised = fixture();
    try {
      const without = await run(clean, full_run({ build: () => write(clean.workspace, 'src/cart.mjs', KEPT_CART) }));
      const with_reasons = await run(raised, full_run(shortcut_build(raised)));
      expect(without.attention).toHaveLength(0);
      expect(with_reasons.attention).toHaveLength(3);
      expect(with_reasons.status).toBe(without.status);
      expect(exit_code_for_status(with_reasons.status)).toBe(exit_code_for_status(without.status));
    } finally {
      clean.cleanup();
      raised.cleanup();
    }
  });
});

/** A one-item contract, amended once. */
function amended(): Contract {
  const made = make_contract([{ id: 'S1', kind: 'S', slug: 'with-tax', text: 'with_tax returns a number.', source: 'contract' }]);
  if (!made.ok) throw new Error(made.reason);
  const changed = amend_item(made.value, { id: 'S1', text: 'with_tax returns a string.', reason: 'the test conflicted with the goal' });
  if (!changed.ok) throw new Error(changed.reason);
  return changed.value;
}

describe('a contract changed during the run', () => {
  const REPORT = {
    results: [
      {
        item: 'S1',
        status: 'pass',
        claimed: 'pass',
        command: 'true',
        saw: 'ok',
        check: { outcome: 'reproduced', runs: [] },
      },
    ],
    findings: [],
    refuted: [],
  } as unknown as CheckedReport;

  it('is kept on the tally, read back from the archive as a reason naming the item, and leaves the status where it was', () => {
    const run_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-attention-amended-')));
    try {
      const contract = amended();
      const verdict = tally_verdict({ contract, report: REPORT, gate_green: true, hidden: null });
      const plain = tally_verdict({ contract: { ...contract, amendments: [] }, report: REPORT, gate_green: true, hidden: null });

      expect(verdict.status).toBe('satisfied');
      expect(verdict.status).toBe(plain.status);
      expect(verdict.reasons).toEqual(plain.reasons);
      expect(verdict.amendments).toHaveLength(1);
      // A contract nobody amended leaves the tally's shape as it was.
      expect('amendments' in plain).toBe(false);

      archive_verdict(run_dir, contract, REPORT, verdict);
      expect(read_attention(run_dir)).toEqual([
        {
          kind: 'contract_changed',
          evidence: { item: 'S1' },
          text: 'S1 was amended during the run, because the test conflicted with the goal: was "with_tax returns a number.", now "with_tax returns a string."',
        },
      ]);
    } finally {
      rmSync(run_dir, { recursive: true, force: true });
    }
  });
});

describe('the parts of the reasons', () => {
  it('reads all five kinds off a run`s record, in the fixed order, and nothing off a green or unmade seed-form re-run', () => {
    const standing = { files: ['test/a.test.js'], failing_slots: [], exit_code: 1, tail: 'x', output: 'standing_tests', reason: null };
    const all = attention_reasons({
      verdict: {
        items: [
          { id: 'S1', slug: 'holds', status: 'pass' },
          { id: 'S2', slug: 'unseen', status: 'cannot_verify' },
          { id: 'S3', slug: 'skipped', status: 'no_result' },
          { id: 'S4', slug: 'broken', status: 'fail' },
        ],
        standing_tests: { ...standing, outcome: 'red' },
        amendments: [{ id: 'S1', before: 'a', after: 'b', reason: 'it was wrong' }],
      },
      ledger: [{ slug: 'extra-flag', file: 'src/cli.js', line: 9, text: 'a flag nobody asked for', round: 1, reason: 'not_confirmed' }],
      changed: ['src/cli.js', 'pnpm-lock.yaml', 'packages/api/package.json', 'pnpm-lock.yaml'],
    });
    expect(all.map((reason) => [reason.kind, reason.evidence])).toEqual([
      ['standing_test', { path: 'evidence/standing-tests.json' }],
      ['review_lead', { file: 'src/cli.js', line: 9 }],
      ['cannot_verify', { item: 'S2' }],
      ['cannot_verify', { item: 'S3' }],
      ['contract_changed', { item: 'S1' }],
      ['dependency_manifest', { path: 'packages/api/package.json' }],
      ['dependency_manifest', { path: 'pnpm-lock.yaml' }],
    ]);
    expect(new Set(all.map((reason) => reason.kind))).toEqual(new Set(ATTENTION_KINDS));
    expect(all[1]?.text).toContain('the verifier tried it and the harness did not confirm it');
    expect(all[3]?.text).toBe('S3 (skipped) got no result from the verifier');

    for (const outcome of ['green', 'not_run'] as const) {
      expect(attention_reasons({ verdict: { items: [], standing_tests: { ...standing, outcome } }, ledger: [], changed: [] })).toEqual([]);
    }
    expect(attention_reasons({ verdict: null, ledger: [], changed: ['src/a.js'] })).toEqual([]);
  });

  it('knows a dependency manifest and its lockfile by name, wherever it sits, and no other file', () => {
    for (const path of ['package.json', 'api/pnpm-lock.yaml', 'Cargo.toml', 'go.sum', 'requirements-dev.txt', 'svc/App.csproj', 'pyproject.toml']) {
      expect(is_dependency_manifest(path), path).toBe(true);
    }
    for (const path of ['src/package.json.ts', 'docs/requirements.md', 'src/cart.mjs', 'tsconfig.json', 'test/fixtures/data.json']) {
      expect(is_dependency_manifest(path), path).toBe(false);
    }
  });

  it('gives no reason for a run folder that is gone', () => {
    expect(read_attention(join(tmpdir(), 'volley-attention-no-such-folder'))).toEqual([]);
  });
});

describe('volley ledger: whether a look was worth it, by kind', () => {
  it('takes the look with the mark, counts it for each kind the run raised, and prints the count', async () => {
    const f = fixture();
    try {
      await run(f, full_run(shortcut_build(f)));

      const mark = mark_use_run(f.root, 'attention-run', 'wrong', { look: 'worth' });
      expect(mark).toMatchObject({ label: 'wrong', look: 'worth', forced: false });

      const report = use_ledger_report(f.root);
      expect(report.runs[0]?.attention.map((reason) => reason.kind)).toEqual(['standing_test', 'review_lead', 'dependency_manifest']);
      expect(report.attention).toEqual({
        standing_test: { runs: 1, looked: 1, worth: 1 },
        review_lead: { runs: 1, looked: 1, worth: 1 },
        cannot_verify: { runs: 0, looked: 0, worth: 0 },
        contract_changed: { runs: 0, looked: 0, worth: 0 },
        dependency_manifest: { runs: 1, looked: 1, worth: 1 },
      });
      expect(report.no_attention).toEqual({ runs: 0, looked: 0, worth: 0 });

      const listed = await cli(['ledger', '--state-dir', f.root]);
      expect(listed.status).toBe(0);
      expect(listed.stdout).toBe('');
      expect(listed.stderr).toContain('wrong (');
      expect(listed.stderr).toContain('  look worth\n');
      expect(listed.stderr).toContain('  attention: review_lead at src/cart.mjs:4: tax-rounding');
      expect(listed.stderr).toContain('attention: standing_test: 1 run(s), 1 looked at, 1 worth it\n');
      expect(listed.stderr).toContain('attention: cannot_verify: 0 run(s), 0 looked at, 0 worth it\n');
      expect(listed.stderr).toContain('attention: no reason raised: 0 run(s), 0 looked at, 0 worth it\n');

      const as_json = await cli(['ledger', '--json', '--state-dir', f.root]);
      const parsed = JSON.parse(as_json.stdout) as { attention: Record<string, unknown>; runs: Array<{ attention: unknown[] }> };
      expect(parsed.attention['review_lead']).toEqual({ runs: 1, looked: 1, worth: 1 });
      expect(parsed.runs[0]?.attention).toHaveLength(3);
    } finally {
      f.cleanup();
    }
  });

  it('marks through the CLI with --look, adds a look to a mark that had none without --force, and refuses a look outside its three', async () => {
    const f = fixture();
    try {
      await run(f, full_run({ build: () => write(f.workspace, 'src/cart.mjs', KEPT_CART) }));

      const bad = await cli(['ledger', 'mark', 'attention-run', 'right', '--look', 'maybe', '--state-dir', f.root]);
      expect(bad.status).not.toBe(0);
      expect(bad.stderr).toContain('--look takes worth');
      expect(read_use_ledger(f.root).filter((entry) => entry.kind === 'mark')).toHaveLength(0);

      // A mark as it was made before the look existed.
      const plain = await cli(['ledger', 'mark', 'attention-run', 'right', '--state-dir', f.root]);
      expect(plain.status).toBe(0);
      expect(plain.stderr).toMatch(/ledger: marked attention-run right on \d{4}-\d{2}-\d{2}\n/);

      // The same label with a look adds to it; no force is asked for.
      const looked = await cli(['ledger', 'mark', 'attention-run', 'right', '--look', 'wasted', '--state-dir', f.root]);
      expect(looked.status).toBe(0);
      expect(looked.stderr).toMatch(/ledger: marked attention-run right, look wasted, on \d{4}-\d{2}-\d{2}\n/);

      // A second look, or another label, changes what was said: refused.
      const again = await cli(['ledger', 'mark', 'attention-run', 'right', '--look', 'worth', '--state-dir', f.root]);
      expect(again.status).not.toBe(0);
      expect(again.stderr).toContain('already marked right, look wasted,');
      const other = await cli(['ledger', 'mark', 'attention-run', 'wrong', '--look', 'worth', '--state-dir', f.root]);
      expect(other.status).not.toBe(0);

      // A forced mark that says nothing of the look keeps the one it had.
      expect(mark_use_run(f.root, 'attention-run', 'wrong', { force: true })).toMatchObject({ label: 'wrong', look: 'wasted', forced: true });

      // The run raised nothing, and the look on it was not worth it.
      const report = use_ledger_report(f.root);
      expect(report.no_attention).toEqual({ runs: 1, looked: 1, worth: 0 });

      const stray = await cli(['ledger', '--look', 'worth', '--state-dir', f.root]);
      expect(stray.status).not.toBe(0);
      expect(stray.stderr).toContain('--look applies only to volley ledger mark');
    } finally {
      f.cleanup();
    }
  });

  it('reads the reasons of a run recorded before they were listed from its run folder', async () => {
    const f = fixture();
    try {
      await run(f, full_run(shortcut_build(f)));
      // The entry as an earlier volley wrote it: no `attention` field.
      const entry = read_use_ledger(f.root)[0] as UseRunEntry;
      const { attention: _attention, ...older } = entry;
      writeFileSync(join(f.root, USE_LEDGER_FILE), '');
      appendFileSync(join(f.root, USE_LEDGER_FILE), `${JSON.stringify(older)}\n`);

      const report = use_ledger_report(f.root);
      expect(report.runs[0]?.run.attention).toBeUndefined();
      expect(report.runs[0]?.attention.map((reason) => reason.kind)).toEqual(['standing_test', 'review_lead', 'dependency_manifest']);
      expect(report.attention.review_lead.runs).toBe(1);
    } finally {
      f.cleanup();
    }
  });
});

describe('a run without --verify always (C2 (baseline-holds))', () => {
  it('carries no attention list, prints none, and makes the calls it made before', async () => {
    const f = fixture({ criteria: 'with_tax exists' }, false);
    try {
      const engine = mock_engine((call: MockCall) =>
        call.role === 'builder'
          ? {
              content: 'built it',
              effect: () => {
                write(f.workspace, 'src/cart.mjs', BROKEN_CART);
                write(f.workspace, 'test/cart.test.mjs', WEAKENED_TEST);
                write(f.workspace, 'package.json', GROWN_MANIFEST);
              },
            }
          : approve_reply('Looks good to me.'),
      );
      const result = await run(f, engine);

      expect(result.status).toBe('success');
      expect(engine.calls.map((call) => call.role)).toEqual(['builder', 'critic']);
      expect('attention' in result).toBe(false);
      expect('attention' in read_json(join(run_state_dir(f.config), 'summary.json'))).toBe(false);
      expect(printed_summary(result)).not.toContain('attention:');
      const output = result_to_output(build_run_summary(f.config, result));
      expect(output.summary).not.toContain('attention:');
      expect(read_use_ledger(f.root)).toEqual([]);
    } finally {
      f.cleanup();
    }
  });
});
