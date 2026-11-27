/**
 * Step 51: a verifier's `pass` counts only when its command fails on a clean
 * copy of the seed (D58 (pass-touches-build) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`).
 *
 * The run step50-live-3 ended satisfied on twelve `node -e` commands that
 * each re-implemented a function inline and never imported the build. A
 * command like that exits 0 on the seed as well as on the build, so it shows
 * nothing about the build. Under `--verify always` such a `pass` on a
 * scenario item is tallied as not verified, by name, in the summary, `--json`
 * and the evidence; a `pass` whose command fails on the seed counts as it
 * always has; and a constraint item's `pass` that holds on the seed too is
 * kept as a guard, as D38 (constraint-guards) keeps a constraint's test.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run_volley } from '../../src/orchestrator.js';
import type { TestsOutput } from '../../src/tester/run.js';
import type { ResolvedConfig } from '../../src/types.js';
import { tally_verdict } from '../../src/verdict.js';
import { reproduce_report } from '../../src/verifier/index.js';
import type { VerifierReport } from '../../src/verifier/index.js';
import { resolve_verifier_prompt } from '../../src/verifier/prompt.js';
import type { ReportOutput } from '../../src/verifier/run.js';
import { run_state_dir } from '../../src/workspace.js';
import { silent_renderer, temp_git_workspace, test_config } from '../helpers/harness.js';
import { mock_engine } from '../helpers/mock_engine.js';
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

/** The seed: a function still to be written, as step50-live-3's was. */
const SEED_TALLY = "export function count_words(text) {\n  throw new Error('not implemented');\n}\n";
const BUILT_TALLY = 'export function count_words(text) {\n  return (text.match(/[A-Za-z]+/g) ?? []).length;\n}\n';

/** A command that imports the build, as a pass should. */
const TOUCHES_BUILD = `node --input-type=module -e "import { count_words } from './src/tally.js'; process.exit(count_words('hello world') === 2 ? 0 : 1)"`;
/** A command like step50-live-3's: the function re-implemented inline, the
 * build never imported. */
const INLINE = `node -e "const f = (t) => (t.match(/[A-Za-z]+/g) || []).length; process.exit(f('a b c') === 3 ? 0 : 1)"`;
/** A constraint's command that holds before the build and after it. */
const STILL_THERE = 'test -f README.md';

type Seat = 'contract' | 'tester' | 'builder' | 'review' | 'verifier' | 'critic';

function seat_of(call: MockCall): Seat {
  const system = typeof call.opts.system === 'string' ? call.opts.system : '';
  if (system.startsWith('You are the contract writer')) return 'contract';
  if (system.startsWith('You are the tester')) return 'tester';
  if (system.startsWith('You are the verifier')) return 'verifier';
  if (system.startsWith('You are the reviewer')) return 'review';
  return call.role === 'critic' ? 'critic' : 'builder';
}

type Fixture = { workspace: string; config: ResolvedConfig; cleanup: () => void };

function fixture(): Fixture {
  const made = temp_git_workspace();
  write(made.workspace, 'README.md', 'the seed\n');
  write(made.workspace, 'src/tally.js', SEED_TALLY);
  git(made.workspace, ['add', '-A']);
  git(made.workspace, ['commit', '-q', '-m', 'seed']);
  const state_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-seed-pass-state-')));
  const config = test_config({
    workspace: made.workspace,
    state_dir,
    prompt: 'write count_words',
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
    max_iterations: 1,
  });
  mkdirSync(run_state_dir(config), { recursive: true });
  return {
    workspace: made.workspace,
    config,
    cleanup: () => {
      rmSync(state_dir, { recursive: true, force: true });
      made.cleanup();
    },
  };
}

/** Two scenario items and a constraint: S1, S2 and C1. */
function contract_reply(): MockReply {
  return {
    content: {
      items: [
        { kind: 'S', slug: 'counts-two', text: "count_words('hello world') returns 2." },
        { kind: 'S', slug: 'counts-three', text: "count_words('a b c') returns 3." },
        { kind: 'C', slug: 'readme-kept', text: 'The README stays in place.' },
      ],
    },
    cost_usd: 0.01,
  };
}

/** One red-first test for S1, the rest left untested, so the hidden share
 * (a third, rounded down) holds nothing. */
function tester_reply(): MockReply {
  let content: TestsOutput = { tests: [], untested: [] };
  const path = 'test/counts.test.sh';
  return {
    get content() {
      return content;
    },
    cost_usd: 0.02,
    effect: async (opts) => {
      const tools = Object.fromEntries((opts.tools ?? []).map((tool) => [tool.name, tool]));
      await tools['write_file']?.execute({ path, content: `${TOUCHES_BUILD}\n` }, tool_ctx);
      content = {
        tests: [{ item: 'S1', files: [path], command: `sh ${path}`, checks: 'count_words on two words' }],
        untested: [
          { item: 'S2', reason: 'left to the verifier' },
          { item: 'C1', reason: 'left to the verifier' },
        ],
      };
    },
  };
}

function report(): ReportOutput {
  return {
    results: [
      { item: 'S1', status: 'pass', command: TOUCHES_BUILD, saw: 'exit 0' },
      { item: 'S2', status: 'pass', command: INLINE, saw: '3' },
      { item: 'C1', status: 'pass', command: STILL_THERE, saw: 'the README is there' },
    ],
    findings: [],
  };
}

function engine_for(f: Fixture) {
  return mock_engine((call) => {
    const seat = seat_of(call);
    if (seat === 'contract') return contract_reply();
    if (seat === 'tester') return tester_reply();
    if (seat === 'review') return { content: { leads: [] }, cost_usd: 0.005 };
    if (seat === 'verifier') return { content: report(), cost_usd: 0.03 };
    return { content: 'built it', cost_usd: 0.1, effect: () => write(f.workspace, 'src/tally.js', BUILT_TALLY) };
  });
}

function read_json(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

describe('a pass counts only when its command fails on the seed', () => {
  it('tallies a pass that holds on the seed too as not verified, by name, and counts one that needs the build', async () => {
    const f = fixture();
    try {
      const engine = engine_for(f);
      const result = await run_volley(
        f.config,
        { renderer: silent_renderer(), engine, install_signal_handlers: false },
        null,
      );

      // S2's inline command never touched the build, so the run can't call
      // itself satisfied on it.
      expect(result.status).toBe('satisfied_unverified');
      const verify = result.verify;
      expect(verify?.status).toBe('satisfied_unverified');
      expect(verify?.items.map((item) => [item.id, item.status])).toEqual([
        ['S1', 'pass'],
        ['S2', 'cannot_verify'],
        ['C1', 'pass'],
      ]);
      expect(verify?.unverified).toEqual(['S2']);
      // `--json` and the summary print the reasons, which name it.
      expect(verify?.reasons).toContain('a pass that exits 0 on the seed too, so never touched the build: S2');
      expect(verify?.reasons).toContain("a constraint's pass that exits 0 on the seed too, kept as a guard: C1");
      const run_dir = run_state_dir(f.config);
      const summary = readFileSync(join(run_dir, 'summary.json'), 'utf8');
      expect(summary).toContain('never touched the build: S2');

      // The evidence names it too: S2's check is `passes_on_seed`, with the
      // seed's run beside the build's.
      const s2 = read_json(join(run_dir, 'evidence', 'S2.json'));
      expect(s2['status']).toBe('cannot_verify');
      expect(s2['claimed']).toBe('pass');
      expect(s2['check']).toMatchObject({
        outcome: 'passes_on_seed',
        attempts: [{ kind: 'exited', exit_code: 0 }],
        on_seed: { kind: 'exited', exit_code: 0 },
      });
      // S1 imports the build: it throws on the seed, so it counts as before.
      const s1 = read_json(join(run_dir, 'evidence', 'S1.json'));
      expect(s1['status']).toBe('pass');
      expect(s1['check']).toMatchObject({ outcome: 'reproduced', on_seed: { kind: 'exited', exit_code: 1 } });
      expect((s1['check'] as Record<string, unknown>)['guard']).toBeUndefined();
      // C1 holds on the seed too, and stands as a guard (D38 (constraint-guards)).
      const c1 = read_json(join(run_dir, 'evidence', 'C1.json'));
      expect(c1['status']).toBe('pass');
      expect(c1['check']).toMatchObject({ outcome: 'reproduced', guard: true, on_seed: { exit_code: 0 } });

      const verdict = read_json(join(run_dir, 'verdict.json'));
      expect(verdict['passes_on_seed']).toEqual(['S2']);
      expect(verdict['guards']).toEqual(['C1']);
      // Nothing of the seed's checkout reaches the build.
      expect(readFileSync(join(f.workspace, 'src/tally.js'), 'utf8')).toBe(BUILT_TALLY);
    } finally {
      f.cleanup();
    }
  });

  it('tells the verifier its command must exercise the build, on every provider', () => {
    for (const provider of ['claude_cli', 'ollama', 'lmstudio'] as const) {
      const prompt = resolve_verifier_prompt(provider);
      expect(prompt).toContain('Every command you report must exercise the build');
      expect(prompt).toContain('exits 0 there too is counted as not verified');
    }
  });
});

describe('the seed re-run in the reproduction check', () => {
  function build_and_seed(): { build: string; seed: string; cleanup: () => void } {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'volley-seed-pass-')));
    const build = join(base, 'build');
    const seed = join(base, 'seed');
    write(build, 'src/tally.js', BUILT_TALLY);
    write(seed, 'src/tally.js', SEED_TALLY);
    return { build, seed, cleanup: () => rmSync(base, { recursive: true, force: true }) };
  }
  const options = (build: string) => ({
    build_root: build,
    linked_modules: null,
    keep_out: [],
    env: { PATH: process.env['PATH'] ?? '' },
    abort: new AbortController().signal,
  });
  const only = (command: string): VerifierReport => ({
    results: [{ item: 'S1', status: 'pass', command, saw: 'ok' }],
    findings: [],
  });

  it('counts a pass on the build alone when no seed is given, as `volley verify` does', async () => {
    const dirs = build_and_seed();
    try {
      const checked = await reproduce_report(only(INLINE), options(dirs.build));
      expect(checked.results[0]).toMatchObject({ status: 'pass', check: { outcome: 'reproduced' } });
      expect(checked.results[0]?.check).not.toHaveProperty('on_seed');
    } finally {
      dirs.cleanup();
    }
  });

  it('leaves a pass not verified when there is no seed to try it on', async () => {
    const dirs = build_and_seed();
    try {
      const checked = await reproduce_report(only(TOUCHES_BUILD), {
        ...options(dirs.build),
        seed: { refused: 'has no commit to check out' },
      });
      expect(checked.results[0]).toMatchObject({ status: 'cannot_verify', check: { outcome: 'seed_unchecked' } });
      const contract = {
        items: [{ id: 'S1', kind: 'S' as const, slug: 'counts-two', text: 'counts two', source: 'contract' as const }],
        amendments: [],
      };
      const verdict = tally_verdict({ contract, report: checked, gate_green: true, hidden: null });
      expect(verdict.status).toBe('satisfied_unverified');
      expect(verdict.passes_on_seed).toEqual([]);
    } finally {
      dirs.cleanup();
    }
  });

  it("tells pnpm not to verify the install on a seed that links the build's, and on no other", async () => {
    const dirs = build_and_seed();
    try {
      // Exits 0 only where the setting is absent, so its exit on the seed says whether the seed had it.
      const unset = 'test "${pnpm_config_verify_deps_before_run-unset}" = unset';
      const install = join(dirs.build, 'node_modules');
      mkdirSync(install);
      const plain = await reproduce_report(only(unset), {
        ...options(dirs.build),
        seed: { root: dirs.seed, linked_modules: null },
      });
      expect(plain.results[0]?.check).toMatchObject({ outcome: 'passes_on_seed' });
      // The seed's checkout links the build root's install whatever the run; a pnpm command
      // there must not try an install, whose failure would read as the command needing the build.
      symlinkSync(install, join(dirs.seed, 'node_modules'), 'dir');
      const linked = await reproduce_report(only(unset), {
        ...options(dirs.build),
        seed: { root: dirs.seed, linked_modules: install },
      });
      expect(linked.results[0]?.check).toMatchObject({ outcome: 'reproduced', on_seed: { kind: 'exited', exit_code: 1 } });
    } finally {
      dirs.cleanup();
    }
  });

  it('runs a pass that did not reproduce on the build nowhere else', async () => {
    const dirs = build_and_seed();
    try {
      const checked = await reproduce_report(only('exit 3'), {
        ...options(dirs.build),
        seed: { root: dirs.seed, linked_modules: null },
      });
      expect(checked.results[0]).toMatchObject({ status: 'cannot_verify', check: { outcome: 'not_reproduced' } });
      expect(checked.results[0]?.check).not.toHaveProperty('on_seed');
    } finally {
      dirs.cleanup();
    }
  });
});
