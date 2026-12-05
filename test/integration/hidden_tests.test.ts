/**
 * The hidden share of the red-first tests, end to end: a third of the
 * accepted tests (`--hidden-share`, rounded down as D44 (share-rounds-down)
 * says) never enter the workspace, run in a copy after a green gate, and of a
 * failed one the next builder hears only its item's id and text (keyframes
 * C12 (hidden-holdout)). The archive records each green gate's count (D46
 * (first-green-hidden)) and marks the failure as a hidden test's (D47
 * (failure-source)). A `claude_cli` builder under the full run is held in
 * Claude Code's sandbox with the state root denied (D42
 * (host-builder-sandboxed)), and the full run is refused where no shell is
 * held away from the state root yet (D55 (landlock-in-container)).
 *
 * The full run doesn't compose the red-first step yet, so, as
 * `test_lock.test.ts` does, this runs it as a caller's flow would and hands
 * its state to the build flow.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run_mark } from '../../src/strays.js';
import { run } from 'fascicle';
import { with_builder_sandbox } from '../../src/builder.js';
import { resolve_config } from '../../src/config.js';
import { parse_items } from '../../src/contract/index.js';
import { builder_claude_cli_config, create_seat_engines, dispose_seat_engines } from '../../src/engine.js';
import { exit_code_for_error } from '../../src/exit_codes.js';
import { build_flow, red_first_step } from '../../src/flow.js';
import type { LoopOutcome } from '../../src/flow.js';
import { HIDDEN_FILE, HIDDEN_RUNS_DIR, hidden_count, split_hidden } from '../../src/hidden_tests.js';
import { initial_state } from '../../src/loop_state.js';
import type { TestsOutput } from '../../src/tester/run.js';
import type { ContractItem, LoopState, ResolvedConfig } from '../../src/types.js';
import { iteration_dir, run_state_dir } from '../../src/workspace.js';
import { silent_renderer, temp_git_workspace, test_config, without_host } from '../helpers/harness.js';
import { mock_engine, prompt_text } from '../helpers/mock_engine.js';
import type { MockReply } from '../helpers/mock_engine.js';

// These tests hold seat calls' exact shapes, which are a run's with no host.
without_host();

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

function items_of(markdown: string): ContractItem[] {
  const parsed = parse_items(markdown, 'contract');
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.value;
}

const NAMES = { S1: 'alpha', S2: 'beta', S3: 'gamma' } as const;
type ItemId = keyof typeof NAMES;
const IDS = Object.keys(NAMES) as ItemId[];

const ITEMS = items_of(IDS.map((id) => `- **${id} (${NAMES[id]})**: the ${NAMES[id]} file is written.`).join('\n'));

/** Planted in each test's path, body and output, one per item, so the
 * hidden one is found in any call that holds it. */
const sentinel = (id: ItemId): string => `HIDDEN-${id}-c0ffee`;
const test_path = (id: ItemId): string => `test/${NAMES[id]}-${sentinel(id)}.test.sh`;
const test_body = (id: ItemId): string =>
  `# ${sentinel(id)} body\necho "OUT-${sentinel(id)}"\ntest -f src/${NAMES[id]}.txt\n`;
const feature = (id: ItemId): string => `src/${NAMES[id]}.txt`;

/** The check runs every test in the workspace, which holds only the visible
 * ones. */
const CHECK = 'for f in test/*.test.sh; do sh "$f" || exit 1; done';

type Fixture = { workspace: string; state_dir: string; config: ResolvedConfig; cleanup: () => void };

function fixture(overrides: Partial<ResolvedConfig> = {}): Fixture {
  const made = temp_git_workspace();
  write(made.workspace, 'README.md', 'the seed\n');
  git(made.workspace, ['add', '-A']);
  git(made.workspace, ['commit', '-q', '-m', 'seed']);
  const state_dir = realpathSync(mkdtempSync(join(tmpdir(), 'volley-hidden-state-')));
  const config = test_config({
    workspace: made.workspace,
    state_dir,
    verify: 'always',
    critic_preset: 'none',
    critic_provider: 'lmstudio',
    critic_model: 'qwen',
    check: CHECK,
    check_resolved: 'command',
    max_iterations: 3,
    max_cost_usd: 20,
    ...overrides,
  });
  mkdirSync(run_state_dir(config), { recursive: true });
  return {
    workspace: made.workspace,
    state_dir,
    config,
    cleanup: () => {
      rmSync(state_dir, { recursive: true, force: true });
      made.cleanup();
    },
  };
}

/** The red-first step, its tester writing one test per item, each red on the
 * seed. */
async function red_first(f: Fixture): Promise<LoopState> {
  let content: TestsOutput = { tests: [], untested: [] };
  const engine = mock_engine((): MockReply => ({
    get content() {
      return content;
    },
    cost_usd: 0.05,
    effect: async (opts) => {
      const tools = Object.fromEntries((opts.tools ?? []).map((tool) => [tool.name, tool]));
      for (const id of IDS) {
        await tools['write_file']?.execute({ path: test_path(id), content: test_body(id) }, tool_ctx);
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
  }));
  const flow = red_first_step({
    config: f.config,
    renderer: silent_renderer(),
    baseline: git(f.workspace, ['rev-parse', 'HEAD']),
    tester_engine: () => ({ engine, dispose: async () => {} }),
  });
  return run(flow, { round: initial_state(), items: ITEMS }, { install_signal_handlers: false });
}

/** Every file under `root`, `.git` aside, with its content. */
function files_under(root: string, prefix = ''): Array<{ path: string; content: string }> {
  return readdirSync(join(root, prefix)).flatMap((name) => {
    const path = prefix === '' ? name : `${prefix}/${name}`;
    if (path === '.git') return [];
    const full = join(root, path);
    return statSync(full).isDirectory() ? files_under(root, path) : [{ path, content: readFileSync(full, 'utf8') }];
  });
}

type Seen = { prompts: string[]; texts: string[]; extra_args: unknown[]; env: unknown[] };

/** The build flow from `start`, each build's work given by `build(n)`, and
 * everything each builder call held recorded: its system prompt, its prompt,
 * its provider options, and every file in the workspace as it ran. */
async function build(
  f: Fixture,
  start: LoopState,
  build_n: (n: number, root: string) => void,
): Promise<{ outcome: LoopOutcome; seen: Seen }> {
  const seen: Seen = { prompts: [], texts: [], extra_args: [], env: [] };
  let builds = 0;
  const engine = mock_engine((call): MockReply => ({
    content: 'built it',
    cost_usd: 0.1,
    effect: () => {
      builds += 1;
      const prompt = prompt_text(call);
      seen.prompts.push(prompt);
      seen.texts.push(
        prompt,
        JSON.stringify(call.opts.system ?? null),
        JSON.stringify(call.opts.provider_options ?? null),
        ...files_under(f.workspace).flatMap((file) => [file.path, file.content]),
      );
      const options = call.opts.provider_options as { claude_cli?: { extra_args?: unknown; env?: unknown } } | undefined;
      seen.extra_args.push(options?.claude_cli?.extra_args);
      seen.env.push(options?.claude_cli?.env);
      build_n(builds, f.workspace);
    },
  }));
  const flow = build_flow(
    {
      config: f.config,
      renderer: silent_renderer(),
      baseline: git(f.workspace, ['rev-parse', 'HEAD']),
      seats: { builder: { engine }, critic: { engine } },
      bash_executor: null,
    },
    null,
  );
  const outcome = await run(flow, { resume_from: start }, { install_signal_handlers: false });
  return { outcome, seen };
}

function iteration_summary(config: ResolvedConfig, n: number): Record<string, unknown> {
  return JSON.parse(readFileSync(join(iteration_dir(config, n), 'summary.json'), 'utf8')) as Record<string, unknown>;
}

/** The one hidden item of a three-test run. */
function hidden_item(state: LoopState): ItemId {
  const tests = state.red_first?.hidden.tests ?? [];
  expect(tests).toHaveLength(1);
  return tests[0]?.item as ItemId;
}

describe('the hidden share of the red-first tests', () => {
  it("reaches no seat across a run: the next builder hears only a failed item's id and text", async () => {
    const f = fixture();
    try {
      const start = await red_first(f);
      const hidden = hidden_item(start);
      const visible = IDS.filter((id) => id !== hidden);
      const text = ITEMS.find((item) => item.id === hidden)?.text ?? '';

      // Build 1 writes nothing (a red gate), build 2 the visible items'
      // work (green, the hidden test fails), build 3 the rest.
      const { outcome, seen } = await build(f, start, (n, root) => {
        if (n >= 2) for (const id of visible) write(root, feature(id), 'done\n');
        if (n >= 3) write(root, feature(hidden), 'done\n');
      });

      expect(outcome.converged).toBe(true);
      expect(outcome.value.iteration).toBe(3);
      expect(seen.prompts).toHaveLength(3);
      // Only the build after the failed hidden test hears of it, by id and
      // text, and nothing else of the test.
      expect(seen.prompts[0]).not.toContain('HIDDEN TESTS FAILED');
      expect(seen.prompts[1]).not.toContain('HIDDEN TESTS FAILED');
      expect(seen.prompts[2]).toContain('HIDDEN TESTS FAILED');
      expect(seen.prompts[2]).toContain(`  ${hidden}: ${text}`);
      for (const id of visible) expect(seen.prompts[2]).not.toContain(`  ${id}: `);
      // No builder call held the hidden test's path, body or output, in its
      // prompt, its system prompt, its options or the workspace it ran in.
      for (const held of seen.texts) {
        expect(held).not.toContain(sentinel(hidden));
        expect(held).not.toContain(test_path(hidden));
      }
      // The visible tests are there to be seen.
      expect(seen.texts.some((held) => held.includes(test_path(visible[0] as ItemId)))).toBe(true);
      expect(existsSync(join(f.workspace, test_path(hidden)))).toBe(false);
      for (const file of files_under(f.workspace)) expect(file.content).not.toContain(sentinel(hidden));
    } finally {
      f.cleanup();
    }
  });

  it('runs only after a green gate, in copies under the state root, and archives each count and failure by source', async () => {
    const f = fixture();
    try {
      const start = await red_first(f);
      const hidden = hidden_item(start);
      const visible = IDS.filter((id) => id !== hidden);
      const { outcome } = await build(f, start, (n, root) => {
        if (n >= 2) for (const id of visible) write(root, feature(id), 'done\n');
        if (n >= 3) write(root, feature(hidden), 'done\n');
      });
      expect(outcome.converged).toBe(true);

      // A red gate runs no hidden test.
      expect(iteration_summary(f.config, 1)['hidden']).toBeNull();
      expect(existsSync(join(iteration_dir(f.config, 1), 'hidden.json'))).toBe(false);
      // Each green gate records how many passed of how many ran (D46).
      expect(iteration_summary(f.config, 2)['hidden']).toMatchObject({
        passed: 0,
        total: 1,
        failed_items: [hidden],
        results: [{ item: hidden, passed: false, ended: 'exited', exit_code: 1 }],
      });
      expect(iteration_summary(f.config, 3)['hidden']).toMatchObject({ passed: 1, total: 1, failed_items: [] });
      // The failure is marked as a hidden test's, and gone at the end (D47).
      expect(iteration_summary(f.config, 2)['failures']).toEqual([
        { key: `hidden_test:${hidden}`, source: 'hidden_test', subject: hidden, command: null, first_round: 2, last_round: 2, gone_at_end: false },
      ]);
      expect(iteration_summary(f.config, 3)['failures']).toEqual([
        { key: `hidden_test:${hidden}`, source: 'hidden_test', subject: hidden, command: null, first_round: 2, last_round: 2, gone_at_end: true },
      ]);
      // Its output is in the archive, and only there.
      const log = readFileSync(join(iteration_dir(f.config, 2), 'hidden.json'), 'utf8');
      expect(log).toContain(`OUT-${sentinel(hidden)}`);
      // The copies sat under the state root, and are gone.
      expect(readdirSync(join(f.state_dir, HIDDEN_RUNS_DIR))).toEqual([]);
    } finally {
      f.cleanup();
    }
  });

  it("keeps the hidden files in the run's state directory, chosen by a seed the archive records", async () => {
    const f = fixture();
    try {
      const start = await red_first(f);
      const record = start.red_first;
      expect(record?.hidden.share).toBeCloseTo(1 / 3);
      expect(record?.accepted.map((test) => test.item)).toHaveLength(2);
      const hidden = hidden_item(start);
      const kept = JSON.parse(readFileSync(join(run_state_dir(f.config), HIDDEN_FILE), 'utf8')) as {
        seed: string;
        share: number;
        tests: Array<{ item: string; text: string; command: string; files: Array<{ path: string; copy: string }> }>;
      };
      expect(kept.seed).toBe(record?.hidden.seed);
      expect(kept.tests).toEqual([
        expect.objectContaining({ item: hidden, command: `sh ${test_path(hidden)}`, files: [expect.objectContaining({ path: test_path(hidden) })] }),
      ]);
      expect(readFileSync(join(run_state_dir(f.config), kept.tests[0]?.files[0]?.copy ?? ''), 'utf8')).toBe(test_body(hidden));
      // The same seed hides the same test again (D44).
      expect(split_hidden(IDS.map((item) => ({ item })), kept.share, kept.seed).hidden).toEqual([{ item: hidden }]);
      // Neither placed nor locked: the lock holds the visible tests alone.
      expect(existsSync(join(f.workspace, test_path(hidden)))).toBe(false);
      expect(record?.lock.map((file) => file.item).toSorted()).toEqual(IDS.filter((id) => id !== hidden));
      expect(Object.keys(start.tester_hashes)).not.toContain(test_path(hidden));
    } finally {
      f.cleanup();
    }
  });

  it("doesn't let a build's file at a hidden test's path stand in for it", async () => {
    const f = fixture({ max_iterations: 1 });
    try {
      const start = await red_first(f);
      const hidden = hidden_item(start);
      const { outcome } = await build(f, start, (_n, root) => {
        for (const id of IDS.filter((item) => item !== hidden)) write(root, feature(id), 'done\n');
        // A test that passes, where the hidden one would be.
        write(root, test_path(hidden), 'exit 0\n');
      });
      expect(outcome.value.check?.ok).toBe(true);
      expect(outcome.value.hidden).toMatchObject({ passed: 0, total: 1, failed_items: [hidden] });
      expect(outcome.converged).toBe(false);
    } finally {
      f.cleanup();
    }
  });

  it('rounds the share down, with one hidden once three are accepted, and hides none at a share of 0', async () => {
    expect([0, 1, 2, 3, 4, 5, 6, 9, 12].map((n) => hidden_count(n, 1 / 3))).toEqual([0, 0, 0, 1, 1, 1, 2, 3, 4]);
    expect([2, 3, 10].map((n) => hidden_count(n, 0.1))).toEqual([0, 1, 1]);
    expect(hidden_count(5, 0)).toBe(0);
    expect(hidden_count(5, 1)).toBe(5);

    const f = fixture({ hidden_share: 0 });
    try {
      const start = await red_first(f);
      expect(start.red_first?.hidden.tests).toEqual([]);
      for (const id of IDS) expect(existsSync(join(f.workspace, test_path(id)))).toBe(true);
    } finally {
      f.cleanup();
    }
  });
});

describe("the full run's builder, held away from the hidden tests", () => {
  it('puts a claude_cli builder in Claude Code\'s sandbox with the state root denied, and drops its own --settings', async () => {
    const f = fixture();
    try {
      const options = with_builder_sandbox(f.config).builder_sandbox;
      expect(options).toEqual({ build_root: f.workspace, state_root: f.state_dir, linked_modules: null });
      const entry = builder_claude_cli_config({
        ...(options ?? { build_root: '', state_root: '', linked_modules: null }),
        env: {},
        platform: 'darwin',
        home: '/Users/u',
      });
      expect(entry.default_cwd).toBe(f.workspace);
      // Beyond the build root its shell reads corepack's cache alone, so `pnpm` runs there.
      expect(entry.sandbox).toEqual({
        kind: 'claude_code',
        deny_read_paths: [f.state_dir],
        additional_read_paths: ['/Users/u/.cache/node/corepack'],
      });
      // A state root spelled through a link is denied both ways.
      const linked = builder_claude_cli_config({ build_root: f.workspace, state_root: tmpdir(), linked_modules: null, env: {} });
      expect(linked.sandbox?.kind === 'claude_code' ? linked.sandbox.deny_read_paths : []).toContain(
        realpathSync.native(tmpdir()),
      );
      // The builder's engine is its own, derived for the sandbox.
      const engines = await create_seat_engines({ workspace: f.workspace, env: {}, ...with_builder_sandbox(f.config) });
      expect(engines.builder).not.toBe(engines.critic);
      await dispose_seat_engines(engines);

      // The call passes no --settings of its own beside the sandbox's.
      const start = await red_first(f);
      const { seen } = await build(f, start, (_n, root) => {
        for (const id of IDS) write(root, feature(id), 'done\n');
      });
      expect(seen.extra_args[0]).toEqual(['--permission-mode', 'acceptEdits']);
      // pnpm's and npm's user configs, which the sandbox refuses, point at nothing, and the
      // session carries the run's mark, so the run can stop what its commands leave behind.
      expect(seen.env[0]).toEqual({
        XDG_CONFIG_HOME: '/var/empty/volley-verifier-config',
        NPM_CONFIG_USERCONFIG: '/var/empty/volley-verifier-npmrc',
        VOLLEY_RUN_ID: run_mark(f.config.run_id),
      });
    } finally {
      f.cleanup();
    }
  });

  it("leaves every other run's builder engine and call as they were", async () => {
    const f = fixture();
    try {
      const plain = { ...f.config };
      delete plain.verify;
      expect(with_builder_sandbox(plain)).toEqual({});
      const engines = await create_seat_engines({ workspace: f.workspace, env: {}, ...with_builder_sandbox(plain) });
      expect(engines.builder).toBe(engines.critic);
      await dispose_seat_engines(engines);
    } finally {
      f.cleanup();
    }
  });
});

describe('--verify always and --hidden-share in the config', () => {
  function base(workspace: string, state_dir: string) {
    return { prompt: 'do it', workspace, criteria: 'it is done', state_dir };
  }

  function places(): { workspace: string; state_dir: string; cleanup: () => void } {
    const made = temp_git_workspace();
    const state_dir = mkdtempSync(join(tmpdir(), 'volley-hidden-config-'));
    return {
      ...made,
      state_dir,
      cleanup: () => {
        rmSync(state_dir, { recursive: true, force: true });
        made.cleanup();
      },
    };
  }

  function refusal(run: () => unknown): { message: string; exit: number } {
    try {
      run();
    } catch (err) {
      return { message: err instanceof Error ? err.message : String(err), exit: exit_code_for_error(err) };
    }
    throw new Error('expected a refusal');
  }

  it('refuses the full run with a builder off claude_cli on the host unless the operator opts out, and takes it in the container (test/integration/landlock.test.ts)', () => {
    const p = places();
    try {
      const local = {
        ...base(p.workspace, p.state_dir),
        verify: 'always' as const,
        builder_provider: 'ollama' as const,
        builder_model: 'qwen3-coder:30b',
        critic_provider: 'ollama' as const,
        critic_model: 'qwen3:8b',
      };
      const landlock_probe = () => ({ ok: true as const, abi: 6 });
      expect(resolve_config(local, { env: { VOLLEY_CONTAINED: '1' }, landlock_probe }).verify).toBe('always');
      // On the host it is refused, by name with exit 5, until the operator opts out.
      expect(refusal(() => resolve_config(local, { env: {} })).exit).toBe(5);
      // --allow-unsandboxed-builder takes it there with the hidden tests on
      // trust, so a local builder can be measured beside claude_cli seats,
      // which run only on the host.
      const on_trust = { ...local, critic_provider: 'claude_cli' as const, critic_model: 'opus', allow_unsandboxed_builder: true };
      expect(resolve_config(on_trust, { env: {} }).verify).toBe('always');
      // Without the full run, the same builder is today's.
      const { verify: _verify, ...today } = local;
      expect(resolve_config({ ...today, allow_unsandboxed_builder: true }, { env: {} }).builder_provider).toBe('ollama');
      // A claude_cli builder on the host takes it.
      expect(resolve_config({ ...base(p.workspace, p.state_dir), verify: 'always' }, { env: {} }).verify).toBe('always');
    } finally {
      p.cleanup();
    }
  });

  it('refuses a state root inside the workspace, and a share without the full run or out of range', () => {
    const p = places();
    try {
      const inside = { ...base(p.workspace, join(p.workspace, 'state')), verify: 'always' as const };
      expect(refusal(() => resolve_config(inside, { env: {} })).message).toContain(
        '--verify always keeps its hidden tests in the state root, so it needs one outside the workspace',
      );
      expect(refusal(() => resolve_config({ ...base(p.workspace, p.state_dir), hidden_share: 0.5 }, { env: {} }))).toEqual({
        message: expect.stringContaining('--hidden-share (hidden_share) applies only with --verify always'),
        exit: 5,
      });
      for (const share of [-0.1, 1.5, Number.NaN]) {
        expect(
          refusal(() => resolve_config({ ...base(p.workspace, p.state_dir), verify: 'always', hidden_share: share }, { env: {} }))
            .message,
        ).toContain('--hidden-share (hidden_share) takes a number from 0 to 1');
      }
      const half = resolve_config({ ...base(p.workspace, p.state_dir), verify: 'always', hidden_share: 0.5 }, { env: {} });
      expect(half.hidden_share).toBe(0.5);
      expect(resolve_config({ ...base(p.workspace, p.state_dir), verify: 'always' }, { env: {} })).not.toHaveProperty(
        'hidden_share',
      );
      for (const mode of ['critique', 'verify'] as const) {
        expect(() => resolve_config({ ...base(p.workspace, p.state_dir), hidden_share: 0.5 }, { env: {}, mode })).toThrow(
          '--hidden-share',
        );
      }
    } finally {
      p.cleanup();
    }
  });
});
