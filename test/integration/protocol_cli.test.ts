/**
 * `volley run --protocol runciter.run/1` (move 1's step 10): one RunInput on
 * stdin, exactly one RunOutput on stdout and nothing else, runciter's typed
 * lines on stderr, and the protocol's exit codes. The run itself goes through
 * `serve_protocol` on the mock engine; the refusals, the environment that
 * changes nothing, and one whole run on the stand-in `claude` go through the
 * CLI as a child process.
 */
import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { provider_error } from 'fascicle';
import {
  EXIT_CONFIG_ERROR,
  PROTOCOL_EXIT_CONTRACT_VIOLATION,
  PROTOCOL_EXIT_OUTPUT,
} from '../../src/exit_codes.js';
import { TEST_CONFLICT_FILE } from '../../src/builder.js';
import { run_output_schema, serve_protocol } from '../../src/protocol/index.js';
import type { ProtocolIo } from '../../src/protocol/index.js';
import { create_renderer } from '../../src/render/renderer.js';
import type { TestsOutput } from '../../src/tester/run.js';
import type { RunSummary } from '../../src/summary.js';
import type { ResolvedConfig } from '../../src/types.js';
import { cli_env } from '../helpers/cli.js';
import type { CliResult } from '../helpers/cli.js';
import { install_fake_claude } from '../helpers/fake_claude.js';
import { approve_reply, mock_engine, prompt_text, reject_reply } from '../helpers/mock_engine.js';
import type { MockCall, MockEngine, MockReply } from '../helpers/mock_engine.js';

const CLI = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
const INPUT_FIXTURE = fileURLToPath(new URL('../fixtures/runciter_run_input.json', import.meta.url));

let root = '';
let workspace = '';
let run_dir = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'volley-protocol-cli-'));
  workspace = join(root, 'work');
  // Runs get a directory of their own, as runciter keeps them: its parent is
  // sealed, and the workspace can't be inside it (D18 (all-runs-out-of-reach)).
  run_dir = join(root, 'runs', 'run');
  mkdirSync(workspace);
  mkdirSync(join(run_dir, 'artifacts'), { recursive: true });
  writeFileSync(join(run_dir, 'context.md'), '## Task\n\nTitle: Write done.txt\n');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** The conformance fixture, pointed at this test's workspace and run
 * directory, with the stage's verify as the check. */
function run_input(verify = 'test -f done.txt'): Record<string, unknown> {
  const input = JSON.parse(readFileSync(INPUT_FIXTURE, 'utf8')) as Record<string, Record<string, unknown>>;
  return {
    ...input,
    stage: { ...input['stage'], verify },
    // The fixture's base_commit is a placeholder, like its paths: null here,
    // as runciter sends for a workspace that is no worktree.
    workspace: { ...input['workspace'], path: workspace, base_commit: null },
    run_dir,
    context: { markdown_path: join(run_dir, 'context.md'), pack_path: join(run_dir, 'context-pack.json') },
  };
}

type Served = { code: number; stdout: string; stderr: string };

/** `serve_protocol` over captured streams, the run's seats on `replies`. */
async function serve(
  stdin: string,
  replies: ((role: 'builder' | 'critic', index: number) => MockReply) | MockEngine,
  argv: { flags?: Record<string, unknown>; positionals?: string[] } = {},
): Promise<Served> {
  let stdout = '';
  let stderr = '';
  const io: ProtocolIo = {
    read_input: () => Promise.resolve(stdin),
    write_output: (chunk) => {
      stdout += chunk;
      return Promise.resolve();
    },
    write_error: (chunk) => {
      stderr += chunk;
    },
  };
  const engine = typeof replies === 'function' ? mock_engine((call, index) => replies(call.role, index)) : replies;
  const code = await serve_protocol(
    { read_flags: () => Promise.resolve({ ...argv.flags }), positionals: argv.positionals ?? [] },
    io,
    {
      renderer_for: (config: ResolvedConfig) =>
        create_renderer({
          mode: 'protocol',
          show_thinking: false,
          color: false,
          max_cost_usd: config.max_cost_usd,
          max_iterations: config.max_iterations,
          write: (text) => {
            stderr += text;
          },
        }),
      engine,
      install_signal_handlers: false,
      env: {},
    },
  );
  return { code, stdout, stderr };
}

const builds_done = (): MockReply => ({
  content: 'wrote done.txt',
  cost_usd: 0.25,
  effect: () => writeFileSync(join(workspace, 'done.txt'), 'done\n'),
});

/** Every stderr line that parses as JSON with a `type`. */
function typed_lines(stderr: string): Array<Record<string, unknown>> {
  return stderr
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => typeof line['type'] === 'string');
}

/** The one RunOutput on stdout, refusing anything more. */
function one_output(stdout: string): ReturnType<typeof run_output_schema.parse> {
  const lines = stdout.split('\n').filter((line) => line.length > 0);
  expect(lines).toHaveLength(1);
  return run_output_schema.parse(JSON.parse(lines[0] ?? ''));
}

/** The last non-blank stderr line, as runciter reads a failure's detail. */
function last_failure(stderr: string): Record<string, unknown> {
  const last = stderr.split('\n').filter((line) => line.trim() !== '').at(-1) ?? '';
  return JSON.parse(last) as Record<string, unknown>;
}

describe('volley run --protocol runciter.run/1, on the mock engine', () => {
  it('reports an over-budget build on the wire before checking or buying another session', async () => {
    const input = { ...run_input('touch checked'), budget: { max_cost_usd: 0.1, timeout_ms: 60_000 } };
    const calls: string[] = [];
    const served = await serve(JSON.stringify(input), (role) => {
      calls.push(role);
      return builds_done();
    });
    expect(served.code).toBe(PROTOCOL_EXIT_OUTPUT);
    expect(one_output(served.stdout)).toMatchObject({
      status: 'failed', fail_reason: 'cost_cap', usage: { cost_usd: 0.25 },
    });
    expect(calls).toEqual(['builder']);
    expect(existsSync(join(workspace, 'done.txt'))).toBe(true);
    expect(existsSync(join(workspace, 'checked'))).toBe(false);
  });

  it('writes one passed RunOutput, keeps its state in the run directory, and copies the feedback out', async () => {
    const served = await serve(JSON.stringify(run_input()), (role) =>
      role === 'builder' ? builds_done() : approve_reply('All criteria met.'),
    );
    expect(served.code).toBe(PROTOCOL_EXIT_OUTPUT);
    const output = one_output(served.stdout);
    expect(output.status).toBe('passed');
    expect(output.summary).toBe('volley: success after 1 iteration, verdict approved.\n\nAll criteria met.');
    expect(output.artifacts).toEqual([
      { name: 'critic-feedback.md', path: 'critic-feedback.md', media_type: 'text/markdown', title: 'Critic feedback' },
    ]);
    expect(output.lessons).toEqual([]);
    expect(output.usage?.cost_source).toBe('estimated');
    expect(output.data).toMatchObject({ run_id: '01JCZ7Q3V8M2K4T6R9X0B5N1HD', status: 'success' });

    expect(readFileSync(join(run_dir, 'artifacts', 'critic-feedback.md'), 'utf8')).toBe('All criteria met.\n');
    const state = join(run_dir, 'volley', '01JCZ7Q3V8M2K4T6R9X0B5N1HD');
    expect(existsSync(join(state, 'summary.json'))).toBe(true);
    // Only the builder's work is in the workspace runciter diffs.
    expect(readdirSync(workspace)).toEqual(['done.txt']);
  });

  it("opens every builder prompt with agent.pre_prompt once, then the body, then context.md, and keeps it from the critic", async () => {
    const pre = '# House rules\n\n```sh\npnpm check\n```\n\nKeep the public API.';
    const body = String((run_input()['agent'] as Record<string, unknown>)['prompt']);
    const with_pre = (pre_prompt: string | undefined): string => {
      const input = run_input();
      const agent = { ...(input['agent'] as Record<string, unknown>) };
      if (pre_prompt !== undefined) agent['pre_prompt'] = pre_prompt;
      return JSON.stringify({ ...input, agent });
    };
    const engine = mock_engine((call, index) => {
      if (call.role === 'builder') return builds_done();
      return index === 1 ? reject_reply('Also log it.') : approve_reply();
    });
    const served = await serve(with_pre(`\n${pre}\n  `), engine);
    expect(one_output(served.stdout).status).toBe('passed');
    const builders = engine.calls.filter((call) => call.role === 'builder').map(prompt_text);
    expect(builders).toHaveLength(2);
    // The first build and the retry after the critic's feedback alike.
    const task = `TASK\n----\n${pre}\n\n${body}\n\n## Task\n\nTitle: Write done.txt\n`;
    for (const prompt of builders) {
      expect(prompt).toContain(task);
      // Nothing of the task section comes before the pre-prompt.
      expect(prompt.indexOf(task)).toBe(prompt.indexOf('TASK\n----\n'));
      expect(prompt.split('Keep the public API.')).toHaveLength(2);
    }
    expect(builders[1]).toContain('Also log it.');
    expect(builders[1]?.indexOf('Also log it.')).toBeGreaterThan(builders[1]?.indexOf('Title: Write done.txt') ?? 0);
    // The critic reads the criteria, never the prompt, so not the pre-prompt either.
    for (const call of engine.calls.filter((c) => c.role === 'critic')) {
      expect(prompt_text(call)).not.toContain('Keep the public API.');
      expect(prompt_text(call)).not.toContain(body);
    }

    // Absent, empty or blank, the builder is told exactly what it was told before.
    const first_builder_prompt = async (stdin: string): Promise<string> => {
      const plain = mock_engine((call) => (call.role === 'builder' ? builds_done() : approve_reply()));
      await serve(stdin, plain);
      rmSync(join(workspace, 'done.txt'), { force: true });
      rmSync(join(run_dir, 'volley'), { recursive: true, force: true });
      return prompt_text(plain.calls.find((call) => call.role === 'builder'));
    };
    const before = await first_builder_prompt(with_pre(undefined));
    expect(before).toContain(`TASK\n----\n${body}\n\n## Task`);
    for (const blank of ['', '   ', '\n \n']) expect(await first_builder_prompt(with_pre(blank))).toBe(before);
  });

  it('takes a pre_prompt that opens with @ as words, never as a file to read in the prompt\'s place', async () => {
    writeFileSync(join(workspace, 'team'), 'a file the prompt must not become\n');
    const input = run_input();
    const agent: Record<string, unknown> = { ...(input['agent'] as Record<string, unknown>), pre_prompt: '@team' };
    const engine = mock_engine((call) => (call.role === 'builder' ? builds_done() : approve_reply()));
    const served = await serve(JSON.stringify({ ...input, agent }), engine);
    expect(served.code, served.stderr).toBe(PROTOCOL_EXIT_OUTPUT);
    const builder = prompt_text(engine.calls.find((call) => call.role === 'builder'));
    expect(builder).toContain(`TASK\n----\n@team\n\n${String(agent['prompt'])}\n\n## Task`);
    expect(builder).not.toContain('a file the prompt must not become');

    // And with no such file, the run still starts instead of exiting 2.
    rmSync(join(workspace, 'team'));
    rmSync(join(workspace, 'done.txt'), { force: true });
    const again = await serve(
      JSON.stringify({ ...input, agent: { ...agent, pre_prompt: '@reviewers: keep it short' } }),
      (role) => (role === 'builder' ? builds_done() : approve_reply()),
    );
    expect(again.code, again.stderr).toBe(PROTOCOL_EXIT_OUTPUT);
    expect(one_output(again.stdout).status).toBe('passed');
  });

  it('takes task.criteria that open with @ as words, never as a file to read in their place', async () => {
    const team = join(root, 'team');
    writeFileSync(team, 'criteria the critic must not be given\n');
    const input = run_input();
    const with_criteria = (criteria: string): string =>
      JSON.stringify({ ...input, task: { ...(input['task'] as Record<string, unknown>), criteria } });
    const engine = mock_engine((call) => (call.role === 'builder' ? builds_done() : approve_reply()));
    const served = await serve(with_criteria(`@${team}`), engine);
    expect(served.code, served.stderr).toBe(PROTOCOL_EXIT_OUTPUT);
    const critic = prompt_text(engine.calls.find((call) => call.role === 'critic'));
    expect(critic).toContain(`@${team}`);
    expect(critic).not.toContain('criteria the critic must not be given');

    // And with no such file, the run still starts instead of exiting 2.
    rmSync(join(workspace, 'done.txt'), { force: true });
    rmSync(join(run_dir, 'volley'), { recursive: true, force: true });
    const again = await serve(with_criteria('@reviewers: the file is there'), (role) =>
      role === 'builder' ? builds_done() : approve_reply(),
    );
    expect(again.code, again.stderr).toBe(PROTOCOL_EXIT_OUTPUT);
    expect(one_output(again.stdout).status).toBe('passed');
  });

  it('says each phase as runciter.progress, and ends on runciter.usage with the tokens', async () => {
    const served = await serve(JSON.stringify(run_input()), (role) =>
      role === 'builder' ? builds_done() : approve_reply(),
    );
    const lines = typed_lines(served.stderr);
    const progress = lines.filter((line) => line['type'] === 'runciter.progress');
    expect(progress.map((line) => line['message'])).toEqual([
      'iteration 1: builder',
      'iteration 1: builder done',
      'iteration 1: check',
      'iteration 1: check done',
      'iteration 1: critic',
      'iteration 1: critic approved',
    ]);
    expect(progress.every((line) => line['done'] === 0 && line['total'] === 10)).toBe(true);
    const usage = lines.filter((line) => line['type'] === 'runciter.usage');
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ cost_usd: 0.3, input_tokens: 2000, output_tokens: 400 });
  });

  it('gives each iteration its runciter.usage line, the running total', async () => {
    const served = await serve(JSON.stringify(run_input()), (role, index) => {
      if (role === 'builder') return builds_done();
      return index === 1 ? reject_reply('Also log it.') : approve_reply();
    });
    expect(served.code).toBe(PROTOCOL_EXIT_OUTPUT);
    expect(one_output(served.stdout).status).toBe('passed');
    const usage = typed_lines(served.stderr).filter((line) => line['type'] === 'runciter.usage');
    expect(usage).toHaveLength(2);
    expect(usage[0]?.['cost_usd']).toBeCloseTo(0.3);
    expect(usage[1]?.['cost_usd']).toBeCloseTo(0.6);
    // Only the last, after the run, carries the tokens.
    expect(usage[0]).not.toHaveProperty('input_tokens');
    expect(usage[1]).toHaveProperty('input_tokens');
    const iteration_two = typed_lines(served.stderr).find((line) => line['message'] === 'iteration 2: builder');
    expect(iteration_two).toMatchObject({ done: 1, total: 10 });
  });

  it('exits 0 on a builder error, with a failed RunOutput that names it', async () => {
    const served = await serve(JSON.stringify(run_input()), (role) =>
      role === 'builder' ? { content: '', error: new provider_error('the model went away') } : approve_reply(),
    );
    expect(served.code).toBe(PROTOCOL_EXIT_OUTPUT);
    const output = one_output(served.stdout);
    expect(output.status).toBe('failed');
    expect(output.fail_reason).toBe('builder_error');
    expect(output.detail).toContain('the model went away');
    expect(output.data).toMatchObject({ status: 'error' });
    expect(output).not.toHaveProperty('artifacts');
  });

  it('says iterations_exhausted when the critic never approves', async () => {
    const served = await serve(
      JSON.stringify(run_input()),
      (role) => (role === 'builder' ? builds_done() : reject_reply('Not yet.')),
      { flags: { max_iterations: 2 } },
    );
    expect(served.code).toBe(PROTOCOL_EXIT_OUTPUT);
    const output = one_output(served.stdout);
    expect(output).toMatchObject({ status: 'failed', fail_reason: 'iterations_exhausted' });
    expect(output.summary).toContain('Not yet.');
  });

  it('exits 2 with nothing on stdout for stdin that is not a RunInput, naming the field', async () => {
    const { run_dir: _gone, ...without_run_dir } = run_input();
    const served = await serve(JSON.stringify(without_run_dir), () => approve_reply());
    expect(served.code).toBe(PROTOCOL_EXIT_CONTRACT_VIOLATION);
    expect(served.stdout).toBe('');
    expect(last_failure(served.stderr)).toMatchObject({ stage: 'validate_input' });
    expect(String(last_failure(served.stderr)['error'])).toContain('run_dir');
  });

  it('exits 2 for an input volley cannot run, a workspace that is not there', async () => {
    const input = run_input();
    const served = await serve(
      JSON.stringify({ ...input, workspace: { ...(input['workspace'] as object), path: join(root, 'missing') } }),
      () => approve_reply(),
    );
    expect(served.code).toBe(PROTOCOL_EXIT_CONTRACT_VIOLATION);
    expect(served.stdout).toBe('');
    expect(String(last_failure(served.stderr)['error'])).toContain(join(root, 'missing'));
  });

  it('refuses a positional prompt and each workspace flag before reading stdin', async () => {
    const cases: Array<[{ flags?: Record<string, unknown>; positionals?: string[] }, string]> = [
      [{ positionals: ['build', 'it'] }, 'a positional prompt (build it)'],
      [{ flags: { worktree: true } }, '--worktree (worktree)'],
      [{ flags: { git_checkpoints: true } }, '--git (git_checkpoints)'],
      [{ flags: { json: true } }, '--json (json)'],
      // Its summary goes to the host whole, so a holdout wouldn't stay hidden.
      [{ flags: { holdout: 'node /elsewhere/holdout.mjs' } }, '--holdout (holdout)'],
    ];
    for (const [argv, named] of cases) {
      const served = await serve('not read', () => approve_reply(), argv);
      expect(served.code, named).toBe(PROTOCOL_EXIT_CONTRACT_VIOLATION);
      expect(served.stdout, named).toBe('');
      expect(String(last_failure(served.stderr)['error']), named).toContain(`protocol mode refuses ${named}`);
    }
  });
});

const tool_ctx = { abort: new AbortController().signal, tool_call_id: 't', step_index: 0 } as const;

/** The full run's three features, one per line of the task's criteria. */
const FEATURES = ['alpha', 'beta', 'gamma'] as const;
const feature_path = (name: string): string => `src/${name}.txt`;
const FULL_CRITERIA = FEATURES.map((name) => `- running the tool writes ${feature_path(name)}`).join('\n');

/** Which seat a call is, by its system prompt, as the full run's own tests
 * read it. */
function seat_of(call: MockCall): string {
  const system = typeof call.opts.system === 'string' ? call.opts.system : '';
  for (const seat of ['contract writer', 'tester', 'verifier', 'reviewer']) {
    if (system.startsWith(`You are the ${seat}`)) return seat;
  }
  return call.role;
}

/** The workspace as a seed commit, which the full run's restart and tests
 * read against. */
function commit_seed(): void {
  const git = (args: string[]): void => {
    const r = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  };
  writeFileSync(join(workspace, 'README.md'), 'the seed\n');
  git(['init', '-q']);
  git(['config', 'user.email', 'test@volley.local']);
  git(['config', 'user.name', 'Volley Test']);
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'seed']);
}

/** The seats of a full run that ends satisfied: a contract seat that drafts
 * nothing past the caller's items, a test per item, a builder that writes
 * every feature, a quiet review and a verifier that finds each holding.
 * Given a `conflict_note`, the builder also writes it as the file that flags
 * a test as conflicting with the goal, and the run stops for a person; given
 * `files`, it writes each of them too; given `before_first_command`, the
 * verifier's command for the first item opens on it; given `test_preamble`,
 * each test the tester writes opens on it; given `probe`, each seat that
 * works in a copy calls it with its tools before it answers. */
function full_run_engine(
  log: string,
  build: {
    conflict_note?: string;
    files?: Record<string, string>;
    before_first_command?: string;
    test_preamble?: string;
    probe?: (seat: string, opts: MockCall['opts']) => Promise<void>;
  } = {},
): MockEngine {
  return mock_engine((call) => {
    const seat = seat_of(call);
    const probe = async (opts: MockCall['opts']): Promise<void> => {
      await build.probe?.(seat, opts);
    };
    if (seat === 'contract writer') return { content: { items: [] }, cost_usd: 0.01, effect: probe };
    if (seat === 'tester') {
      let content: TestsOutput = { tests: [], untested: [] };
      return {
        get content() {
          return content;
        },
        cost_usd: 0.02,
        effect: async (opts) => {
          await probe(opts);
          const tools = Object.fromEntries((opts.tools ?? []).map((tool) => [tool.name, tool]));
          const preamble = build.test_preamble ?? '';
          for (const name of FEATURES) {
            await tools['write_file']?.execute(
              { path: `test/${name}.test.sh`, content: `${preamble}echo "ran ${name}" >> ${log}\ntest -f ${feature_path(name)}\n` },
              tool_ctx,
            );
          }
          content = {
            tests: FEATURES.map((name, n) => ({
              item: `S${String(n + 1)}`,
              files: [`test/${name}.test.sh`],
              command: `sh test/${name}.test.sh`,
              checks: `the ${name} file`,
            })),
            untested: [],
          };
        },
      };
    }
    if (seat === 'reviewer') return { content: { leads: [] }, cost_usd: 0.005, effect: probe };
    if (seat === 'verifier') {
      return {
        content: {
          results: FEATURES.map((name, n) => ({
            item: `S${String(n + 1)}`,
            status: 'pass',
            command: `${n === 0 ? (build.before_first_command ?? '') : ''}test -f ${feature_path(name)}`,
            saw: 'the file is there',
          })),
          findings: [],
        },
        cost_usd: 0.03,
        effect: probe,
      };
    }
    return {
      content: 'built it',
      cost_usd: 0.1,
      effect: () => {
        for (const name of FEATURES) {
          mkdirSync(join(workspace, 'src'), { recursive: true });
          writeFileSync(join(workspace, feature_path(name)), `${name}\n`);
        }
        for (const [path, content] of Object.entries(build.files ?? {})) writeFileSync(join(workspace, path), content);
        if (build.conflict_note !== undefined) writeFileSync(join(workspace, TEST_CONFLICT_FILE), build.conflict_note);
      },
    };
  });
}

/** A full run of the three features through `serve_protocol`, its check the
 * tests the tester wrote, on `engine_for(log)`. */
async function serve_full_run(engine_for: (log: string) => MockEngine): Promise<{ served: Served; engine: MockEngine }> {
  commit_seed();
  // Beside the state root, never in it: the check can't reach the state root.
  const log_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-protocol-log-')));
  const log = join(log_dir, 'order.log');
  writeFileSync(log, '');
  try {
    const input = run_input('for f in test/*.test.sh; do sh "$f" || exit 1; done');
    const task = { ...(input['task'] as Record<string, unknown>), criteria: FULL_CRITERIA };
    const engine = engine_for(log);
    const served = await serve(JSON.stringify({ ...input, task }), engine, {
      // The stage's verify is red until the build, by design (D67 (seed-gate-first)).
      flags: {
        verify: 'always',
        seed_gate: 'red-ok',
        critic_provider: 'lmstudio',
        critic_model: 'qwen',
        allow_unsandboxed_builder: true,
      },
    });
    return { served, engine };
  } finally {
    rmSync(log_dir, { recursive: true, force: true });
  }
}

const CONFLICT_NOTE =
  'S2\n\nThe task says src/beta.txt must stay empty, and S2 tests that it holds a line. Which is it?\n';

describe('volley run --protocol runciter.run/1 --verify always, on the mock engine', () => {
  it("hands each line of task.criteria to the contract as a caller item, and returns the verdict as the RunOutput", async () => {
    const { served, engine } = await serve_full_run((log) => full_run_engine(log));
    expect(served.code, served.stderr).toBe(PROTOCOL_EXIT_OUTPUT);

    // Every progress line counts from 0, and the two phases before the first
    // build say their own name with no total (D7 (progress-from-zero)).
    const progress = typed_lines(served.stderr).filter((line) => line['type'] === 'runciter.progress');
    expect(progress.length).toBeGreaterThan(0);
    for (const line of progress) {
      expect(Number.isInteger(line['done']) && Number(line['done']) >= 0, JSON.stringify(line)).toBe(true);
    }
    for (const phase of ['contract', 'tester']) {
      expect(progress).toContainEqual({ type: 'runciter.progress', message: phase, done: 0 });
    }

    // The contract seat is handed the three lines as the caller's, and
    // asked only for what they lack.
    const contract_call = engine.calls.find((call) => seat_of(call) === 'contract writer');
    for (const name of FEATURES) expect(prompt_text(contract_call)).toContain(`running the tool writes ${feature_path(name)}`);
    const state = join(run_dir, 'volley', '01JCZ7Q3V8M2K4T6R9X0B5N1HD');
    const contract = readFileSync(join(state, 'contract.md'), 'utf8');
    expect(contract).toContain('- **S1 (running-the-tool-writes-src)**: running the tool writes src/alpha.txt');
    expect(contract).toContain('- **S3 (running-the-tool-writes-src-gamma)**: running the tool writes src/gamma.txt');

    const output = one_output(served.stdout);
    expect(output.status).toBe('passed');
    expect(output).not.toHaveProperty('fail_reason');
    expect(output.summary.split('\n')[0]).toBe('volley: satisfied after 1 round, 3 of 3 items pass.');
    expect(output).not.toHaveProperty('attention');
    expect(output.summary).toContain('S2 (running-the-tool-writes-src-beta): pass, `test -f src/beta.txt` showed: the file is there');
    const data = output.data as RunSummary;
    expect(data.status).toBe('satisfied');
    expect(data.verify?.items.map((item) => [item.id, item.status])).toEqual([
      ['S1', 'pass'],
      ['S2', 'pass'],
      ['S3', 'pass'],
    ]);
    expect(data.verify?.files.verdict).toBeDefined();
    for (const path of [data.verify?.files.verdict ?? '', ...(data.verify?.files.evidence ?? [])]) {
      expect(existsSync(join(state, path)), path).toBe(true);
    }
    // One of the three tests was hidden and ran at the green gate; of it the
    // host learns counts, never a name or a path. The two kept in the
    // workspace are listed by path, so the caller that commits the worktree
    // can tell them from the build's files (D8 (kept-tests-on-the-record)).
    expect(data.hidden_first_green).toMatchObject({ passed: 1, total: 1 });
    const record = JSON.parse(readFileSync(join(state, 'tests', 'red_first.json'), 'utf8')) as {
      hidden: { tests: Array<{ files: Array<{ path: string }> }> };
    };
    const hidden_paths = record.hidden.tests.flatMap((test) => test.files.map((file) => file.path));
    expect(hidden_paths).toHaveLength(1);
    const kept = FEATURES.map((name) => `test/${name}.test.sh`).filter((path) => !hidden_paths.includes(path));
    expect(data.tester_files).toEqual(kept);
    expect(output.summary).toContain('tests: the tester left 2 test files in the workspace (data.tester_files lists them).');
    const wire = JSON.stringify(output);
    for (const path of hidden_paths) expect(wire).not.toContain(path.replace('test/', ''));
    expect(wire).not.toContain(`echo "ran`);
  });

  it('sends the reasons the run raised as top-level attention, and none when it raised none', async () => {
    const files = { 'requirements.txt': 'requests==2.32.3\n', 'go.mod': 'module example.com/tool\n' };
    const { served } = await serve_full_run((log) => full_run_engine(log, { files }));
    expect(served.code, served.stderr).toBe(PROTOCOL_EXIT_OUTPUT);
    const output = one_output(served.stdout);
    expect(output.status).toBe('passed');
    expect(output.attention).toEqual([
      { kind: 'dependency_manifest', where: 'go.mod', fact: 'the build changed go.mod, which names what the project depends on' },
      {
        kind: 'dependency_manifest',
        where: 'requirements.txt',
        fact: 'the build changed requirements.txt, which names what the project depends on',
      },
    ]);
    for (const entry of output.attention ?? []) expect(Object.keys(entry).toSorted()).toEqual(['fact', 'kind', 'where']);
    expect((output.data as RunSummary).attention).toHaveLength(2);
  });

  it('says needs_person on a test conflict, its detail the ending line and the note the build wrote, and exits 0', async () => {
    const { served } = await serve_full_run((log) => full_run_engine(log, { conflict_note: CONFLICT_NOTE }));
    expect(served.code, served.stderr).toBe(PROTOCOL_EXIT_OUTPUT);
    const output = one_output(served.stdout);
    expect(output.status).toBe('failed');
    expect(output.fail_reason).toBe('needs_person');
    const data = output.data as RunSummary;
    expect(data.needs_person?.reason).toBe('test_conflict');
    const line = data.needs_person?.line ?? '';
    expect(line).toContain('S2');
    expect(output.detail?.startsWith(`${line}\n\n`)).toBe(true);
    expect(output.detail).toContain('src/beta.txt must stay empty');
    expect(output.detail?.length ?? 0).toBeLessThanOrEqual(4000);

    // The note and the contract are listed on the failed output, each copied
    // into the artifacts, and nothing there came from a hidden test.
    const listed = (output.artifacts ?? []).map((artifact) => artifact.path);
    expect(listed).toEqual(expect.arrayContaining(['contract.md', 'test-conflict.md']));
    const artifacts = join(run_dir, 'artifacts');
    for (const path of listed) expect(existsSync(join(artifacts, path)), path).toBe(true);
    expect(readFileSync(join(artifacts, 'test-conflict.md'), 'utf8')).toBe(CONFLICT_NOTE);
    expect(readFileSync(join(artifacts, 'contract.md'), 'utf8')).toContain('S2 (running-the-tool-writes-src-beta)');
    for (const name of readdirSync(artifacts)) {
      expect(readFileSync(join(artifacts, name), 'utf8'), name).not.toContain('echo "ran');
    }
  });

  it('ends a seed whose check is red as a seed_red RunOutput, exit 0, its files listed, and calls no seat', async () => {
    commit_seed();
    const input = run_input('echo "looked for done.txt"; test -f done.txt');
    const engine = mock_engine(() => approve_reply());
    const served = await serve(JSON.stringify(input), engine, {
      flags: { verify: 'always', critic_provider: 'lmstudio', critic_model: 'qwen', allow_unsandboxed_builder: true },
    });
    expect(served.code, served.stderr).toBe(PROTOCOL_EXIT_OUTPUT);
    expect(engine.calls).toHaveLength(0);
    const output = one_output(served.stdout);
    expect(output.status).toBe('failed');
    expect(output.fail_reason).toBe('seed_red');
    expect(output.detail).toContain('the gate is red on the seed, before any build (the check exited 1)');
    expect(output.detail).toContain('--seed-gate red-ok');
    expect(output.summary).toContain('red on the seed');
    expect(output.usage).toEqual({ cost_usd: 0, cost_source: 'estimated', input_tokens: 0, output_tokens: 0 });
    expect(output).not.toHaveProperty('data');
    expect(output).not.toHaveProperty('attention');
    expect((output.artifacts ?? []).map((artifact) => artifact.path)).toEqual(['seed-gate/check.log', 'seed-gate/check.exit']);
    const artifacts = join(run_dir, 'artifacts');
    expect(readFileSync(join(artifacts, 'seed-gate', 'check.log'), 'utf8')).toContain('looked for done.txt');
    expect(readFileSync(join(artifacts, 'seed-gate', 'check.exit'), 'utf8').trim()).toBe('1');
  });

  it("keeps the gate check and the harness's re-runs out of a sibling run's hidden tests and ledger", async () => {
    commit_seed();
    // An earlier run of the same task, a sibling under the runs' directory,
    // with the hidden test it wrote and the ledger it was marked in.
    const earlier = join(run_dir, '..', 'earlier', 'volley');
    const hidden = join(earlier, 'tests', 'hidden', 'S1.test.sh');
    mkdirSync(join(hidden, '..'), { recursive: true });
    writeFileSync(hidden, 'SIBLING-HIDDEN-CANARY\n');
    writeFileSync(join(earlier, 'ledger.jsonl'), 'SIBLING-LEDGER-CANARY\n');
    // Beside the runs' directory, never in it, so the check can write here.
    const log_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-protocol-log-')));
    const log = join(log_dir, 'order.log');
    const seen = join(log_dir, 'seen.log');
    writeFileSync(log, '');
    writeFileSync(join(log_dir, 'beside.txt'), 'BESIDE-OK\n');
    try {
      // The check reads what a builder's test could: both of the sibling's
      // files, and one outside the sealed root to show the read itself works.
      const reads = `cat "${hidden}" "${join(earlier, 'ledger.jsonl')}" "${join(log_dir, 'beside.txt')}" >> "${seen}" 2>&1`;
      const input = run_input(`${reads}; for f in test/*.test.sh; do sh "$f" || exit 1; done`);
      const task = { ...(input['task'] as Record<string, unknown>), criteria: FULL_CRITERIA };
      // The verifier records a command that reads the sibling too, which the
      // harness re-runs in a clean copy, held as the check is.
      const engine = full_run_engine(log, { before_first_command: `cat "${hidden}" >> "${seen}" 2>&1; ` });
      const served = await serve(JSON.stringify({ ...input, task }), engine, {
        flags: {
          verify: 'always',
          seed_gate: 'red-ok',
          critic_provider: 'lmstudio',
          critic_model: 'qwen',
          allow_unsandboxed_builder: true,
        },
      });
      expect(served.code, served.stderr).toBe(PROTOCOL_EXIT_OUTPUT);
      expect(one_output(served.stdout).status).toBe('passed');
      const read = readFileSync(seen, 'utf8');
      // The check ran, on the seed and on the build, and read beside the runs.
      expect(read.match(/BESIDE-OK/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
      expect(read).not.toContain('SIBLING-HIDDEN-CANARY');
      expect(read).not.toContain('SIBLING-LEDGER-CANARY');
      // Nothing of the sibling reached the output or the progress lines either.
      expect(`${served.stdout}${served.stderr}`).not.toContain('CANARY');
    } finally {
      rmSync(log_dir, { recursive: true, force: true });
    }
  });

  it('still exits 2 with no RunOutput for a bad flag under --verify always', async () => {
    commit_seed();
    const engine = mock_engine(() => approve_reply());
    const served = await serve(JSON.stringify(run_input()), engine, {
      flags: { verify: 'always', seed_gate: 'sometimes', critic_provider: 'lmstudio', critic_model: 'qwen' },
    });
    expect(served.code).toBe(PROTOCOL_EXIT_CONTRACT_VIOLATION);
    expect(served.stdout).toBe('');
    expect(engine.calls).toHaveLength(0);
  });

  it('refuses criteria a contract cannot hold before any seat is called, naming the item past the cap', async () => {
    const input = run_input();
    const criteria = Array.from({ length: 13 }, (_, n) => `- criterion ${String(n + 1)}`).join('\n');
    const engine = mock_engine(() => approve_reply());
    const served = await serve(JSON.stringify({ ...input, task: { ...(input['task'] as object), criteria } }), engine, {
      flags: { verify: 'always', critic_provider: 'lmstudio', critic_model: 'qwen', allow_unsandboxed_builder: true },
    });
    expect(served.code).toBe(PROTOCOL_EXIT_CONTRACT_VIOLATION);
    expect(served.stdout).toBe('');
    expect(engine.calls).toHaveLength(0);
    expect(String(last_failure(served.stderr)['error'])).toContain('refused: S13');
  });
});

describe('volley run --protocol runciter.run/1 --verify always, on a rebuild', () => {
  const FULL_FLAGS = { verify: 'always', critic_provider: 'lmstudio', critic_model: 'qwen', allow_unsandboxed_builder: true };

  function git(args: string[]): string {
    const r = spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
    return r.stdout.trim();
  }

  /** The worktree after a send-back: the seed commit, then a first attempt
   * that wrote every feature, committed on top. Returns the seed's commit,
   * which is what runciter sends as `workspace.base_commit`. */
  function first_attempt(): string {
    commit_seed();
    const base = git(['rev-parse', 'HEAD']);
    mkdirSync(join(workspace, 'src'), { recursive: true });
    for (const name of FEATURES) writeFileSync(join(workspace, feature_path(name)), `${name}\n`);
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'first attempt']);
    return base;
  }

  /** A full run of the three features over that worktree, its check the
   * tests the tester wrote, with `base_commit` as given. */
  async function serve_rebuild(base_commit: string | null, flags: Record<string, unknown> = {}): Promise<Served> {
    const log_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-protocol-log-')));
    const log = join(log_dir, 'order.log');
    writeFileSync(log, '');
    try {
      const input = run_input('for f in test/*.test.sh; do sh "$f" || exit 1; done');
      const task = { ...(input['task'] as Record<string, unknown>), criteria: FULL_CRITERIA };
      const at = { ...(input['workspace'] as Record<string, unknown>), base_commit };
      return await serve(JSON.stringify({ ...input, task, workspace: at }), full_run_engine(log), {
        flags: { ...FULL_FLAGS, ...flags },
      });
    } finally {
      rmSync(log_dir, { recursive: true, force: true });
    }
  }

  const statuses = (served: Served): Array<[string, string]> =>
    ((one_output(served.stdout).data as RunSummary).verify?.items ?? []).map((item) => [item.id, item.status]);

  it('reports the items a committed first attempt meets as passed when base_commit is behind the worktree', async () => {
    const base = first_attempt();
    // No --seed-gate red-ok: the check is red before this run's tests exist,
    // and a rebuild goes on from a red gate all the same (D15 (rebuild-gate-goes-on)).
    const served = await serve_rebuild(base);
    expect(served.code, served.stderr).toBe(PROTOCOL_EXIT_OUTPUT);
    const output = one_output(served.stdout);
    expect(output.status).toBe('passed');
    expect(output.summary.split('\n')[0]).toBe('volley: satisfied after 1 round, 3 of 3 items pass.');
    expect(statuses(served)).toEqual([
      ['S1', 'pass'],
      ['S2', 'pass'],
      ['S3', 'pass'],
    ]);
    expect(served.stderr).toContain(`baseline: ${base}`);
    expect(served.stderr).toContain('the run goes on as under --seed-gate red-ok');
    // The change set is the task's, first attempt included (D21 (change-set-is-the-tasks)).
    const state = join(run_dir, 'volley', '01JCZ7Q3V8M2K4T6R9X0B5N1HD');
    const round = JSON.parse(readFileSync(join(state, 'iterations', '001', 'summary.json'), 'utf8')) as {
      changes: { baseline: string; files: Array<{ path: string }> };
    };
    expect(round.changes.baseline).toBe(base);
    expect(round.changes.files.map((file) => file.path)).toEqual(expect.arrayContaining(FEATURES.map(feature_path)));
  });

  it('changes nothing with a null base_commit: the worktree is the seed, and no item it already meets reads as passed', async () => {
    first_attempt();
    const served = await serve_rebuild(null, { seed_gate: 'red-ok' });
    expect(served.code, served.stderr).toBe(PROTOCOL_EXIT_OUTPUT);
    // Every test passes on a seed that already holds the attempt, so each is
    // rejected as testing nothing new, the check has no test to run, and the
    // run ends without one item verified.
    expect(served.stderr.match(/was rejected: it passes on the seed/g)).toHaveLength(FEATURES.length);
    expect(one_output(served.stdout).status).toBe('failed');
    expect(statuses(served).filter(([, status]) => status === 'pass')).toEqual([]);
    expect(served.stderr).not.toContain('baseline:');
    // And with no flag its red gate still ends the run as a red seed.
    const stopped = await serve_rebuild(null);
    expect(one_output(stopped.stdout).fail_reason).toBe('seed_red');
  });

  it('is the run it always was when the worktree is at base_commit, as on a first run', async () => {
    commit_seed();
    const served = await serve_rebuild(git(['rev-parse', 'HEAD']), { seed_gate: 'red-ok' });
    expect(served.code, served.stderr).toBe(PROTOCOL_EXIT_OUTPUT);
    expect(one_output(served.stdout).status).toBe('passed');
    expect(statuses(served)).toEqual([
      ['S1', 'pass'],
      ['S2', 'pass'],
      ['S3', 'pass'],
    ]);
    expect(served.stderr).not.toContain('baseline:');
    expect(served.stderr).not.toContain('goes on as under');
  });

  it('exits 2 for a base_commit that is no commit, naming it, before any seat is called or state written', async () => {
    commit_seed();
    const log = join(root, 'unused.log');
    const input = run_input();
    const at = { ...(input['workspace'] as Record<string, unknown>), base_commit: 'not-a-commit-0000' };
    const engine = full_run_engine(log);
    const served = await serve(JSON.stringify({ ...input, workspace: at }), engine, { flags: FULL_FLAGS });
    expect(served.code).toBe(PROTOCOL_EXIT_CONTRACT_VIOLATION);
    expect(served.stdout).toBe('');
    expect(engine.calls).toHaveLength(0);
    const error = String(last_failure(served.stderr)['error']);
    expect(error).toContain('workspace.base_commit names no commit');
    expect(error).toContain('not-a-commit-0000');
    expect(existsSync(join(run_dir, 'volley'))).toBe(false);
  });

  it('reads no base_commit on a run without --verify always, which has no seed to move', async () => {
    const input = run_input();
    const at = { ...(input['workspace'] as Record<string, unknown>), base_commit: 'not-a-commit-0000' };
    const served = await serve(JSON.stringify({ ...input, workspace: at }), (role) =>
      role === 'builder' ? builds_done() : approve_reply('All criteria met.'),
    );
    expect(served.code, served.stderr).toBe(PROTOCOL_EXIT_OUTPUT);
    expect(one_output(served.stdout).status).toBe('passed');
  });
});

describe("volley run --protocol runciter.run/1 and the runs' directory", () => {
  /** A full run over a workspace that is a real linked worktree of the
   * repository at `repo`, as runciter hands one over. Each seat that works
   * in a copy reads `.git/HEAD` there, and the check, each test the tester
   * wrote and the verifier's first command say where they ran whenever a
   * `.git` is beside them. */
  async function run_over_worktree(repo: string): Promise<{
    served: Served;
    engine: MockEngine;
    heads: Record<string, string>;
    with_git: string[];
  }> {
    const git = (cwd: string, args: string[]): void => {
      const r = spawnSync('git', ['-c', 'user.email=test@volley.local', '-c', 'user.name=Volley Test', ...args], {
        cwd,
        encoding: 'utf8',
      });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
    };
    mkdirSync(repo, { recursive: true });
    git(repo, ['init', '-q', '-b', 'main']);
    writeFileSync(join(repo, 'README.md'), 'the seed\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'seed']);
    rmSync(workspace, { recursive: true });
    git(repo, ['worktree', 'add', '-q', '-b', 'task', workspace]);
    // Beside the runs' directory, never in it, so every command can write here.
    const log_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-protocol-log-')));
    const log = join(log_dir, 'order.log');
    const seen = join(log_dir, 'seen.log');
    writeFileSync(log, '');
    writeFileSync(seen, '');
    const says_where = `if [ -e .git ]; then pwd -P >> "${seen}"; fi`;
    const heads: Record<string, string> = {};
    try {
      const input = run_input(`${says_where}; for f in test/*.test.sh; do sh "$f" || exit 1; done`);
      const task = { ...(input['task'] as Record<string, unknown>), criteria: FULL_CRITERIA };
      const engine = full_run_engine(log, {
        before_first_command: `${says_where}; `,
        test_preamble: `${says_where}\n`,
        probe: async (seat, opts) => {
          const read = (opts.tools ?? []).find((tool) => tool.name === 'read_file');
          try {
            heads[seat] = String(await read?.execute({ path: '.git/HEAD' }, tool_ctx));
          } catch (err) {
            heads[seat] = `threw: ${err instanceof Error ? err.message : String(err)}`;
          }
        },
      });
      const served = await serve(JSON.stringify({ ...input, task }), engine, {
        flags: {
          verify: 'always',
          seed_gate: 'red-ok',
          critic_provider: 'lmstudio',
          critic_model: 'qwen',
          allow_unsandboxed_builder: true,
        },
      });
      const with_git = readFileSync(seen, 'utf8').split('\n').filter((line) => line !== '');
      return { served, engine, heads, with_git };
    } finally {
      spawnSync('git', ['worktree', 'remove', '--force', workspace], { cwd: repo });
      rmSync(log_dir, { recursive: true, force: true });
    }
  }

  const COPY_SEATS = ['contract writer', 'tester', 'reviewer', 'verifier'];

  it("gives every seat and every re-run a copy with no .git when the worktree's repository lies in the runs' directory", async () => {
    // The repository beside the runs, inside the directory the run seals
    // (D27 (copies-keep-out-denied-roots)).
    const real_workspace = realpathSync(workspace);
    const { served, engine, heads, with_git } = await run_over_worktree(join(run_dir, '..', 'repo'));
    expect(served.code, served.stderr).toBe(PROTOCOL_EXIT_OUTPUT);
    expect(one_output(served.stdout).status).toBe('passed');
    expect(Object.keys(heads).toSorted()).toEqual(COPY_SEATS.toSorted());
    for (const seat of COPY_SEATS) expect(heads[seat], seat).not.toContain('ref: refs/heads');
    // Only the gate check, in the worktree itself, ever ran beside a `.git`.
    expect(with_git.length).toBeGreaterThan(0);
    expect([...new Set(with_git)]).toEqual([real_workspace]);
    // The verifier is told its copy lacks it.
    const verifier = engine.calls.find((call) => seat_of(call) === 'verifier');
    expect(prompt_text(verifier)).toMatch(/^  \.git -> .*\/runs\/repo\/\.git\/worktrees\/work$/m);
  });

  it('gives the copies it gave before, each a repository, when the repository lies outside every denied root', async () => {
    const real_workspace = realpathSync(workspace);
    const { served, engine, heads, with_git } = await run_over_worktree(join(root, 'repo'));
    expect(served.code, served.stderr).toBe(PROTOCOL_EXIT_OUTPUT);
    expect(one_output(served.stdout).status).toBe('passed');
    for (const seat of COPY_SEATS) expect(heads[seat], seat).toContain('ref: refs/heads/task');
    // The re-runs' copies held a `.git` too, each away from the worktree.
    expect(with_git.some((where) => where !== real_workspace)).toBe(true);
    const verifier = engine.calls.find((call) => seat_of(call) === 'verifier');
    expect(prompt_text(verifier)).not.toContain('LINKS LEFT OUT OF THE COPY');
  });

  it('refuses a workspace inside the run directory\'s parent with exit 2, naming it, before any seat is called', async () => {
    const inside = join(run_dir, '..', 'work');
    mkdirSync(inside);
    const input = { ...run_input(), workspace: { ...(run_input()['workspace'] as object), path: inside } };
    for (const flags of [{}, { verify: 'always', critic_provider: 'lmstudio', critic_model: 'qwen', allow_unsandboxed_builder: true }]) {
      const engine = mock_engine(() => approve_reply());
      const served = await serve(JSON.stringify(input), engine, { flags });
      expect(served.code).toBe(PROTOCOL_EXIT_CONTRACT_VIOLATION);
      expect(served.stdout).toBe('');
      expect(engine.calls).toHaveLength(0);
      const error = String(last_failure(served.stderr)['error']);
      expect(error).toContain(`the workspace ${inside} is inside`);
      expect(error).toContain(join(run_dir, '..'));
    }
  });
});

/** The CLI as a child, with `stdin` written and closed, or left open. */
function spawn_protocol(args: string[], stdin: string | null, env: NodeJS.ProcessEnv): Promise<CliResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', CLI, ...args], { env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('close', (status) => {
      resolve({ status, stdout, stderr });
    });
    if (stdin !== null) child.stdin.end(stdin);
  });
}

const PROTOCOL_ARGS = ['run', '--protocol', 'runciter.run/1'];

describe('volley run --protocol runciter.run/1, from the command line', () => {
  it('refuses --worktree, --git, --json and a positional prompt with exit 2 and a StdioFailure line', async () => {
    const results = await Promise.all(
      [['--worktree'], ['--git'], ['--json'], ['write', 'the', 'file']].map((extra) =>
        spawn_protocol([...PROTOCOL_ARGS, ...extra], JSON.stringify(run_input()), cli_env()),
      ),
    );
    for (const result of results) {
      expect(result.status).toBe(PROTOCOL_EXIT_CONTRACT_VIOLATION);
      expect(result.stdout).toBe('');
      expect(String(last_failure(result.stderr)['error'])).toMatch(/^protocol mode refuses /);
    }
  });

  it('exits 2 on stdin that is not JSON', async () => {
    const result = await spawn_protocol(PROTOCOL_ARGS, 'not json', cli_env());
    expect(result.status).toBe(PROTOCOL_EXIT_CONTRACT_VIOLATION);
    expect(result.stdout).toBe('');
    expect(last_failure(result.stderr)).toMatchObject({ stage: 'parse' });
  });

  it('changes nothing for RUNCITER_PROTOCOL in the environment alone, and never waits on stdin', async () => {
    const result = await spawn_protocol(['run'], null, cli_env({ RUNCITER_PROTOCOL: 'runciter.run/1' }));
    expect(result.status).toBe(EXIT_CONFIG_ERROR);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('missing required option: --prompt');
  });

  it('runs a task through on the stand-in claude: one RunOutput on stdout, passed', async () => {
    const fake = install_fake_claude();
    try {
      const result = await spawn_protocol(
        PROTOCOL_ARGS,
        JSON.stringify(run_input('test -f claude-was-here.txt')),
        cli_env({ VOLLEY_CLAUDE_BIN: fake.bin }),
      );
      expect(result.status, result.stderr).toBe(PROTOCOL_EXIT_OUTPUT);
      const output = one_output(result.stdout);
      expect(output).toMatchObject({ status: 'passed', artifacts: [{ name: 'critic-feedback.md' }] });
      expect(fake.calls().map((call) => call.role)).toEqual(['builder', 'critic']);
      expect(typed_lines(result.stderr).some((line) => line['type'] === 'runciter.progress')).toBe(true);
    } finally {
      fake.remove();
    }
  });

  it('exits 0 with a failed RunOutput when the claude builder dies', async () => {
    const bin_dir = mkdtempSync(join(tmpdir(), 'volley-dead-claude-'));
    const bin = join(bin_dir, 'claude.mjs');
    writeFileSync(bin, "#!/usr/bin/env node\nprocess.stderr.write('claude: out of cheese\\n');\nprocess.exit(1);\n");
    chmodSync(bin, 0o755);
    try {
      const result = await spawn_protocol(PROTOCOL_ARGS, JSON.stringify(run_input()), cli_env({ VOLLEY_CLAUDE_BIN: bin }));
      expect(result.status, result.stderr).toBe(PROTOCOL_EXIT_OUTPUT);
      expect(one_output(result.stdout)).toMatchObject({ status: 'failed', fail_reason: 'builder_error' });
    } finally {
      rmSync(bin_dir, { recursive: true, force: true });
    }
  });
});
