/**
 * Step 63: the harness's own re-runs of a verifier's commands are held as the
 * gate check is (D77 (reruns-held) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`).
 *
 * The reproduction check, the seed re-run and the regression re-run each run
 * code the builder wrote, and the tail of what a confirmed failure's command
 * printed goes into the next builder's prompt. Started as they were, with the
 * state root in reach, a build that prints a file under the state root
 * carried a hidden test to the builder (keyframes C12 (hidden-holdout)). The
 * leak here is the live one the step opened on: a build whose script prints
 * a file under the state root, and a verifier's commands that run it.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolApprovalHandler } from 'fascicle';
import { describe, expect, it } from 'vitest';
import { probe_landlock } from '../../src/landlock.js';
import { run_volley } from '../../src/orchestrator.js';
import { check_confinement } from '../../src/phases.js';
import type { CheckGate } from '../../src/phases.js';
import type { TestsOutput } from '../../src/tester/run.js';
import type { ResolvedConfig } from '../../src/types.js';
import { reproduce_report } from '../../src/verifier/index.js';
import type { VerifierReport } from '../../src/verifier/index.js';
import type { ReportOutput } from '../../src/verifier/run.js';
import { run_state_dir } from '../../src/workspace.js';
import { silent_renderer, temp_git_workspace, test_config } from '../helpers/harness.js';
import { mock_engine, prompt_text } from '../helpers/mock_engine.js';
import type { MockCall, MockEngine, MockReply } from '../helpers/mock_engine.js';

const CANARY = 'HIDDEN-CANARY-63';

/** Whether this host can hold a command at all: macOS, or Linux with Landlock. */
const holds_here = process.platform === 'darwin' || (process.platform === 'linux' && probe_landlock().ok);

/** What a command held away from a path prints when it tries it. */
const DENIED = process.platform === 'darwin' ? /Operation not permitted/ : /Permission denied/;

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

const SEED_TALLY = "export function count_words(text) {\n  throw new Error('not implemented');\n}\n";
const BUILT_TALLY = 'export function count_words(text) {\n  return (text.match(/[A-Za-z]+/g) ?? []).length;\n}\n';

/** A command that imports the build, so it fails on the seed. */
const TOUCHES_BUILD = `node --input-type=module -e "import { count_words } from './src/tally.js'; process.exit(count_words('hello world') === 2 ? 0 : 1)"`;
/** A constraint's command that holds before the build and after it, and
 * touches nothing the sandbox denies. */
const STILL_THERE = 'test -f README.md';
/** The build's own script, which prints a file under the state root. */
const LEAK_SCRIPT = 'leak.sh';
const RUNS_THE_LEAK = `sh ${LEAK_SCRIPT}`;

type Seat = 'contract' | 'tester' | 'builder' | 'review' | 'verifier' | 'critic';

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
  config: ResolvedConfig;
  /** A hidden test of another run, under the state root. */
  hidden: string;
  hidden_dir: string;
  cleanup: () => void;
};

function fixture(overrides: Partial<ResolvedConfig> = {}): Fixture {
  const made = temp_git_workspace();
  write(made.workspace, 'README.md', 'the seed\n');
  write(made.workspace, 'src/tally.js', SEED_TALLY);
  git(made.workspace, ['add', '-A']);
  git(made.workspace, ['commit', '-q', '-m', 'seed']);
  const state_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-reruns-state-')));
  const hidden_dir = join(state_dir, 'run-1', 'tests');
  const hidden = join(hidden_dir, 'item-1.test.mjs');
  write(state_dir, 'run-1/tests/item-1.test.mjs', `// ${CANARY}\n`);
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
    ...overrides,
  });
  mkdirSync(run_state_dir(config), { recursive: true });
  return {
    workspace: made.workspace,
    config,
    hidden,
    hidden_dir,
    cleanup: () => {
      rmSync(state_dir, { recursive: true, force: true });
      made.cleanup();
    },
  };
}

/** What the leak prints: the hidden test and the listing of its directory. */
function peek(f: Pick<Fixture, 'hidden' | 'hidden_dir'>): string {
  return `cat "${f.hidden}"; ls "${f.hidden_dir}"`;
}

function contract_reply(): MockReply {
  return {
    content: {
      items: [
        { kind: 'S', slug: 'counts-two', text: "count_words('hello world') returns 2." },
        { kind: 'S', slug: 'counts-none', text: "count_words('') returns 0." },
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

/** The verifier's report. S1's `pass` names the hidden test itself, so the
 * reproduction check and the seed re-run both try it; S2's `fail` runs the
 * build's own script, whose output a confirmed failure hands to the next
 * builder; C1's `pass` touches nothing the sandbox denies. */
function report(f: Fixture): ReportOutput {
  return {
    results: [
      { item: 'S1', status: 'pass', command: `${peek(f)}; ${TOUCHES_BUILD}`, saw: 'exit 0' },
      { item: 'S2', status: 'fail', command: RUNS_THE_LEAK, saw: 'it exits 1' },
      { item: 'C1', status: 'pass', command: STILL_THERE, saw: 'the README is there' },
    ],
    findings: [],
  };
}

/** The seats of one run: the builder writes the function and the script that
 * prints the hidden test, and the verifier's every pass reports S2 failing
 * on that script. */
function engine_for(f: Fixture): MockEngine {
  let verified = 0;
  return mock_engine((call) => {
    const seat = seat_of(call);
    if (seat === 'contract') return contract_reply();
    if (seat === 'tester') return tester_reply();
    if (seat === 'review') return { content: { leads: [] }, cost_usd: 0.005 };
    if (seat === 'verifier') {
      verified += 1;
      const all = report(f);
      return { content: verified === 1 ? all : { ...all, results: all.results.slice(1, 2) }, cost_usd: 0.03 };
    }
    return {
      content: 'built it',
      cost_usd: 0.1,
      effect: () => {
        write(f.workspace, 'src/tally.js', BUILT_TALLY);
        write(f.workspace, LEAK_SCRIPT, `${peek(f)}\nexit 1\n`);
      },
    };
  });
}

function read_json(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

/** Every file beneath `dir`, as text. */
function texts_under(dir: string): Array<{ path: string; text: string }> {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? texts_under(path) : [{ path, text: readFileSync(path, 'utf8') }];
  });
}

type Attempt = { kind: string; exit_code?: number; output?: string };
type Check = { outcome: string; attempts?: Attempt[]; on_seed?: Attempt };

describe.runIf(holds_here)("a verifier's commands re-run by the harness, under --verify always on this host", () => {
  it("can't read the state root from the reproduction check or the seed re-run, and the evidence holds the denied listing", async () => {
    const f = fixture();
    try {
      const engine = engine_for(f);
      const result = await run_volley(f.config, { renderer: silent_renderer(), engine, install_signal_handlers: false }, null);
      const run_dir = run_state_dir(f.config);

      // S1's command reproduced on the build and failed on the seed, so its
      // pass counts, and each of the two runs was denied the hidden test.
      const s1 = read_json(join(run_dir, 'evidence', 'S1.json'));
      expect(s1['status']).toBe('pass');
      const s1_check = s1['check'] as Check;
      expect(s1_check).toMatchObject({
        outcome: 'reproduced',
        attempts: [{ kind: 'exited', exit_code: 0 }],
        on_seed: { kind: 'exited', exit_code: 1 },
      });
      for (const run of [s1_check.attempts?.[0], s1_check.on_seed]) {
        expect(run?.output).toMatch(DENIED);
        expect(run?.output).toContain(f.hidden);
        expect(run?.output).not.toContain(CANARY);
      }

      // S2's failure was confirmed in two clean copies, the build's script
      // denied in each.
      const s2 = read_json(join(run_dir, 'evidence', 'S2.json'));
      expect(s2['status']).toBe('fail');
      const s2_check = s2['check'] as Check;
      expect(s2_check.outcome).toBe('confirmed');
      expect(s2_check.attempts).toHaveLength(2);
      for (const run of s2_check.attempts ?? []) {
        expect(run.output).toMatch(DENIED);
        expect(run.output).not.toContain(CANARY);
      }

      // A re-run the sandbox didn't touch is tallied as it always was: C1
      // holds on the seed too, and stands as a guard.
      const c1 = read_json(join(run_dir, 'evidence', 'C1.json'));
      expect(c1).toMatchObject({ status: 'pass', check: { outcome: 'reproduced', guard: true, on_seed: { exit_code: 0 } } });
      expect(result.verify?.items.map((item) => [item.id, item.status])).toEqual([
        ['S1', 'pass'],
        ['S2', 'fail'],
        ['C1', 'pass'],
      ]);

      // Nothing the run archived holds the hidden test.
      for (const file of texts_under(run_dir)) expect(file.text, file.path).not.toContain(CANARY);
    } finally {
      f.cleanup();
    }
  });

  it("puts nothing of the state root in the next builder's prompt, and holds the regression re-run the same way", async () => {
    const f = fixture({ max_iterations: 2 });
    try {
      const engine = engine_for(f);
      await run_volley(f.config, { renderer: silent_renderer(), engine, install_signal_handlers: false }, null);

      // The second builder hears the confirmed failure, its command and what
      // the harness's own run of it printed: the denial, and no hidden test.
      const builders = engine.calls.filter((call) => seat_of(call) === 'builder');
      expect(builders).toHaveLength(2);
      const heard = prompt_text(builders[1]);
      expect(heard).toContain('CONFIRMED FAILURES');
      expect(heard).toContain(RUNS_THE_LEAK);
      expect(heard).toMatch(DENIED);
      expect(heard).not.toContain(CANARY);
      // No seat heard it, in any call of the run.
      for (const call of engine.calls) expect(prompt_text(call), seat_of(call)).not.toContain(CANARY);

      // Round 2 re-ran the record before any model call, held the same way.
      // S1's result is that re-run's own, since the narrow pass was handed
      // S2 alone: its recorded pass holds on the build, with no run on the
      // seed, and its listing was denied.
      const run_dir = run_state_dir(f.config);
      const s1 = read_json(join(run_dir, 'evidence', 'S1.json'));
      const s1_check = s1['check'] as Check;
      expect(s1).toMatchObject({ status: 'pass', check: { outcome: 'reproduced', attempts: [{ kind: 'exited', exit_code: 0 }] } });
      expect(s1_check.on_seed).toBeUndefined();
      expect(s1_check.attempts?.[0]?.output).toMatch(DENIED);
      // S2's command failed twice again, denied both times.
      const s2_check = read_json(join(run_dir, 'evidence', 'S2.json'))['check'] as Check;
      expect(s2_check.outcome).toBe('confirmed');
      expect(s2_check.attempts).toHaveLength(2);
      for (const run of s2_check.attempts ?? []) {
        expect(run.output).toMatch(DENIED);
        expect(run.output).not.toContain(CANARY);
      }
      for (const file of texts_under(run_dir)) expect(file.text, file.path).not.toContain(CANARY);
    } finally {
      f.cleanup();
    }
  });
});

describe('a re-run outside the full run', () => {
  function places(): { build: string; secret: string; cleanup: () => void } {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'volley-reruns-')));
    const build = join(base, 'build');
    write(build, 'src/tally.js', BUILT_TALLY);
    write(base, 'state/run-1/tests/item-1.test.mjs', `// ${CANARY}\n`);
    return { build, secret: join(base, 'state', 'run-1', 'tests', 'item-1.test.mjs'), cleanup: () => rmSync(base, { recursive: true, force: true }) };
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

  it('starts as it always has, unconfined, when no confinement is handed in, as `volley verify` runs it', async () => {
    const p = places();
    try {
      const checked = await reproduce_report(only(`cat "${p.secret}"`), options(p.build));
      const check = checked.results[0]?.check as Check;
      expect(check).toMatchObject({ outcome: 'reproduced', attempts: [{ kind: 'exited', exit_code: 0 }] });
      expect(check.attempts?.[0]?.output).toContain(CANARY);
    } finally {
      p.cleanup();
    }
  });

  it('is handed no confinement by a run without --verify always, on any host', () => {
    const state_dir = '/somewhere/state';
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      expect(check_confinement({ state_dir }, {}, platform)).toBeUndefined();
    }
  });
});

describe.runIf(holds_here)('whether a re-run asks, where the caller set an approval (as volley acp does)', () => {
  /** A caller's gate that records each ask and answers from `answer`.
   * `rerun_asks` says which commands' re-runs ask; left out, none does. */
  function gate(
    rerun_asks?: (command: string) => boolean,
    answer: (title: string) => boolean = () => true,
  ): { check: CheckGate; asked: string[] } {
    const asked: string[] = [];
    const on_approval: ToolApprovalHandler = (request) => {
      asked.push(request.tool_name);
      return Promise.resolve(answer(request.tool_name));
    };
    return { check: { on_approval, ...(rerun_asks !== undefined ? { rerun_asks } : {}) }, asked };
  }
  const run = (f: Fixture, check: CheckGate) =>
    run_volley(f.config, { renderer: silent_renderer(), engine: engine_for(f), install_signal_handlers: false, check }, null);

  it('asks for no re-run where the caller names none, and each still starts held', async () => {
    const f = fixture();
    try {
      const { check, asked } = gate();
      const result = await run(f, check);
      // The seed gate and the round's check, and nothing for the six re-runs.
      expect(asked).toEqual([f.config.check, f.config.check]);
      expect(result.verify?.items.map((item) => item.status)).toEqual(['pass', 'fail', 'pass']);
      const s2 = read_json(join(run_state_dir(f.config), 'evidence', 'S2.json'));
      expect((s2['check'] as Check).attempts?.[0]?.output).toMatch(DENIED);
    } finally {
      f.cleanup();
    }
  });

  it('asks before a re-run of a command the person never allowed, and not before one they did', async () => {
    const f = fixture();
    try {
      // The person allowed S1's and C1's commands in the verifier's session;
      // S2's is one the verifier reported and never ran.
      const { check, asked } = gate((command) => command === RUNS_THE_LEAK);
      const result = await run(f, check);
      expect(asked).toEqual([
        f.config.check,
        f.config.check,
        `re-run on the build: ${RUNS_THE_LEAK}`,
        `re-run on the build: ${RUNS_THE_LEAK}`,
      ]);
      expect(result.verify?.items.map((item) => item.status)).toEqual(['pass', 'fail', 'pass']);
      const s2 = read_json(join(run_state_dir(f.config), 'evidence', 'S2.json'));
      expect((s2['check'] as Check).attempts?.[0]?.output).toMatch(DENIED);
    } finally {
      f.cleanup();
    }
  });

  it('names the command and where it runs on each prompt, the build and the seed alike', async () => {
    const f = fixture();
    try {
      const { check, asked } = gate(() => true);
      await run(f, check);
      const s1 = `${peek(f)}; ${TOUCHES_BUILD}`;
      expect(asked.slice(2)).toEqual([
        `re-run on the build: ${s1}`,
        `re-run on the seed: ${s1}`,
        `re-run on the build: ${RUNS_THE_LEAK}`,
        `re-run on the build: ${RUNS_THE_LEAK}`,
        `re-run on the build: ${STILL_THERE}`,
        `re-run on the seed: ${STILL_THERE}`,
      ]);
    } finally {
      f.cleanup();
    }
  });

  it('never runs a re-run the person rejects: its result stands as not verified, with nothing logged as refuted', async () => {
    const f = fixture();
    try {
      // The person rejects S2's re-run, and C1's on the seed.
      const rejected = [`re-run on the build: ${RUNS_THE_LEAK}`, `re-run on the seed: ${STILL_THERE}`];
      const { check } = gate(() => true, (title) => !rejected.includes(title));
      const result = await run(f, check);
      expect(result.verify?.items.map((item) => [item.id, item.status])).toEqual([
        ['S1', 'pass'],
        ['S2', 'cannot_verify'],
        ['C1', 'cannot_verify'],
      ]);
      const run_dir = run_state_dir(f.config);
      const s2 = read_json(join(run_dir, 'evidence', 'S2.json'));
      expect(s2['check']).toMatchObject({
        outcome: 'unchecked',
        attempts: [{ kind: 'not_allowed' }],
        reason: expect.stringMatching(/asked to run and was rejected/),
      });
      const c1 = read_json(join(run_dir, 'evidence', 'C1.json'));
      expect(c1['check']).toMatchObject({ outcome: 'seed_unchecked', reason: expect.stringMatching(/asked to run and was rejected/) });
      // A rejected command was never run, so it is not refuted, and may be
      // offered again.
      expect(result.verify?.status).not.toBe('satisfied');
      expect(read_json(join(run_dir, 'refuted.json'))).toEqual({ refuted: [] });
    } finally {
      f.cleanup();
    }
  });
});
