import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run, step } from 'fascicle';
import type { Tool } from 'fascicle';
import { settings_args, TESTER_DISALLOWED_TOOLS } from '../../src/claude_cli_permissions.js';
import { resolve_config } from '../../src/config.js';
import { parse_items } from '../../src/contract/index.js';
import { with_seed_checkout } from '../../src/contract/run.js';
import { red_first_step } from '../../src/flow.js';
import { SEED_CHECK_FILE } from '../../src/iteration.js';
import { initial_state } from '../../src/loop_state.js';
import { resolve_red_first_prompt, resolve_tester_prompt } from '../../src/tester/prompt.js';
import {
  make_tester_step,
  run_red_first_tester,
  tester_prompt,
  tests_schema,
} from '../../src/tester/run.js';
import type { RedFirstOutcome, TestsOutput } from '../../src/tester/run.js';
import type { ItemTest, TesterResult } from '../../src/tester/schema.js';
import { check_on_seed, place_tests } from '../../src/tester/seed_check.js';
import type { ContractItem, LoopState, ResolvedConfig } from '../../src/types.js';
import { run_state_dir } from '../../src/workspace.js';
import { silent_renderer, temp_git_workspace, temp_workspace, test_config } from '../helpers/harness.js';
import { mock_engine, prompt_text } from '../helpers/mock_engine.js';
import type { MockEngine, MockReply } from '../helpers/mock_engine.js';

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

/** A repository whose baseline is the seed, with a build on top of it that
 * the baseline doesn't hold. */
function built_workspace(): { workspace: string; baseline: string; cleanup: () => void } {
  const { workspace, cleanup } = temp_git_workspace();
  write(workspace, 'README.md', '# ledger\nRun `node cli.js`.\n');
  write(workspace, 'cli.js', 'console.log("ledger");\n');
  write(workspace, 'test/ledger.test.js', 'import "node:test";\n');
  git(workspace, ['add', '-A']);
  git(workspace, ['commit', '-q', '-m', 'seed']);
  const baseline = git(workspace, ['rev-parse', 'HEAD']);
  write(workspace, 'src/balance_impl.js', 'export const balance = () => 42;\n');
  write(workspace, 'test/builder_wrote.test.js', 'BUILDER-OUTPUT\n');
  git(workspace, ['add', '-A']);
  git(workspace, ['commit', '-q', '-m', 'the build']);
  return { workspace, baseline, cleanup };
}

function items_of(markdown: string): ContractItem[] {
  const parsed = parse_items(markdown, 'contract');
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.value;
}

const ITEMS = items_of(
  [
    '- **S1 (balance-prints-total)**: `node cli.js balance` prints the total of every posting.',
    '- **S2 (empty-ledger-prints-zero)**: `node cli.js balance` on a ledger with no postings prints 0.',
    '- **S3 (docs-read-well)**: The README explains the balance command clearly.',
    '- **C1 (tests-stay-green)**: `node --test` exits 0.',
  ].join('\n'),
);

const BALANCE_TEST = 'import test from "node:test";\ntest("balance", () => {});\n';

type Session = {
  /** The session's tools, by name, on a tool-loop provider. */
  tools: Record<string, Tool>;
  /** The root of the copy the session worked in. */
  root: string;
};

/** What a scripted tester does in its session, and what it answers. */
type Script = (session: Session) => Promise<TestsOutput> | TestsOutput;

/** The seat's session over `seed_root`, run as a caller's flow would run it.
 * `script` stands in for the model: it writes through the session's tools, or
 * straight into the copy as a `claude_cli` seat's own tools would. */
async function tests_of(
  config: ResolvedConfig,
  seed_root: string,
  script: Script,
  items: readonly ContractItem[] = ITEMS,
): Promise<{ outcome: TesterResult<RedFirstOutcome>; engine: MockEngine; roots: string[] }> {
  const roots: string[] = [];
  let content: TestsOutput = { tests: [], untested: [] };
  const engine = mock_engine((): MockReply => ({
    // Read when the call returns, after the effect has filled it.
    get content() {
      return content;
    },
    cost_usd: 0.05,
    effect: async (opts) => {
      const tools = Object.fromEntries((opts.tools ?? []).map((tool) => [tool.name, tool]));
      content = await script({ tools, root: roots.at(-1) ?? '' });
    },
  }));
  const flow = step('tester', (given: readonly ContractItem[], ctx) =>
    run_red_first_tester(
      {
        config,
        seed_root,
        linked_modules: null,
        keep_out: [config.workspace],
        engine_for: (root) => {
          roots.push(root);
          return { engine, dispose: async () => {} };
        },
        on_chunk: () => {},
      },
      { items: given },
      ctx,
    ),
  );
  const outcome = await run(flow, items, { install_signal_handlers: false });
  return { outcome, engine, roots };
}

function local(workspace: string, overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
  return test_config({
    workspace,
    verify: 'always',
    critic_provider: 'lmstudio',
    critic_model: 'qwen',
    ...overrides,
  });
}

function value_of(outcome: TesterResult<RedFirstOutcome>): RedFirstOutcome {
  if (!outcome.ok) throw new Error(outcome.reason);
  return outcome.value;
}

/** A reported test with every field given. */
function reported(item: string, file: string, command = `node --test ${file}`): TestsOutput['tests'][number] {
  return { item, files: [file], command, checks: `checks ${item}` };
}

describe('the red-first tester under --verify always', () => {
  it('holds the contract in its prompt and nothing of the build, and works in a copy of the seed', async () => {
    const { workspace, baseline, cleanup } = built_workspace();
    try {
      let copy = '';
      const checkout = await with_seed_checkout({ workspace, baseline }, async (seed_root) => {
        const ran = await tests_of(local(workspace), seed_root, async ({ tools, root }) => {
          copy = root;
          // The seat reads the seed through its tools, and finds no build.
          expect(String(await tools['read_file']?.execute({ path: 'cli.js' }, tool_ctx))).toContain('ledger');
          expect(String(await tools['list_files']?.execute({}, tool_ctx))).not.toContain('balance_impl');
          await tools['write_file']?.execute({ path: 'test/balance.test.js', content: BALANCE_TEST }, tool_ctx);
          // What it writes lands in the copy alone.
          expect(existsSync(join(root, 'test/balance.test.js'))).toBe(true);
          expect(existsSync(join(seed_root, 'test/balance.test.js'))).toBe(false);
          return { tests: [reported('S1', 'test/balance.test.js')], untested: [] };
        });
        expect(ran.roots).toEqual([copy]);
        expect(copy).not.toBe(seed_root);
        expect(copy.startsWith(workspace)).toBe(false);
        return ran;
      });
      if (!checkout.ok) throw new Error(checkout.reason);
      const { engine, outcome } = checkout.value;
      expect(outcome.ok).toBe(true);

      expect(engine.calls).toHaveLength(1);
      const [call] = engine.calls;
      if (call === undefined) throw new Error('no call');
      const prompt = prompt_text(call);
      expect(prompt).toContain('CONTRACT\n--------\n- **S1 (balance-prints-total)**: `node cli.js balance` prints');
      for (const item of ITEMS) expect(prompt).toContain(`- **${item.id} (${item.slug})**: ${item.text}`);
      expect(prompt).toContain('cli.js (');
      expect(prompt).toContain('test/ledger.test.js (');
      // Nothing a builder made: no file of the build, no path into the
      // workspace, and none of the run's task, criteria or check.
      for (const text of [prompt, String(call.opts.system)]) {
        expect(text).not.toContain('balance_impl');
        expect(text).not.toContain('builder_wrote');
        expect(text).not.toContain('BUILDER-OUTPUT');
        expect(text).not.toContain(workspace);
      }
      expect(prompt).not.toContain('write the file');
      expect(prompt).not.toContain('the file exists');
      expect(prompt).not.toMatch(/FEEDBACK|CHECK|CRITERIA|GOAL/);

      expect(call.opts.system).toBe(resolve_red_first_prompt('lmstudio'));
      expect(call.opts.schema).toBe(tests_schema);
      expect(call.opts).toMatchObject({
        provider: 'lmstudio',
        model: 'qwen',
        tool_error_policy: 'feed_back',
        max_tool_calls_per_step: 1,
      });
      expect(call.opts.tools?.map((tool) => tool.name)).toEqual([
        'read_file',
        'search_files',
        'list_files',
        'write_file',
        'edit_file',
      ]);

      // The copy is gone, and neither the workspace nor its index took a file.
      expect(existsSync(copy)).toBe(false);
      expect(existsSync(join(workspace, 'test/balance.test.js'))).toBe(false);
      expect(git(workspace, ['status', '--porcelain'])).toBe('');
    } finally {
      cleanup();
    }
  });

  it('returns each test under one item, with its files and the command that runs it', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      write(workspace, 'cli.js', 'x');
      const { outcome } = await tests_of(local(workspace), workspace, async ({ tools }) => {
        await tools['write_file']?.execute({ path: 'test/balance.test.js', content: BALANCE_TEST }, tool_ctx);
        await tools['write_file']?.execute({ path: 'test/empty.test.js', content: 'EMPTY' }, tool_ctx);
        await tools['write_file']?.execute({ path: 'test/fixtures/empty.ledger', content: '' }, tool_ctx);
        await tools['write_file']?.execute({ path: 'test/suite.test.js', content: 'SUITE' }, tool_ctx);
        return {
          // Out of the contract's order, and with ids written loosely.
          tests: [
            reported('C1 (tests-stay-green)', 'test/suite.test.js', 'node --test'),
            {
              item: 's2',
              files: ['test/empty.test.js', 'test/fixtures/empty.ledger'],
              command: ' node --test test/empty.test.js ',
              checks: null,
            },
            reported('S1', 'test/balance.test.js'),
          ],
          untested: [{ item: 'S3', reason: 'Whether prose reads clearly is a judgment no command decides.' }],
        };
      });
      const { plan, notes, result } = value_of(outcome);
      expect(plan.tests).toEqual([
        {
          item: 'S1',
          files: [{ path: 'test/balance.test.js', content: BALANCE_TEST }],
          command: 'node --test test/balance.test.js',
          checks: 'checks S1',
        },
        {
          item: 'S2',
          files: [
            { path: 'test/empty.test.js', content: 'EMPTY' },
            { path: 'test/fixtures/empty.ledger', content: '' },
          ],
          command: 'node --test test/empty.test.js',
          checks: 'The tester did not say what it checks.',
        },
        {
          item: 'C1',
          files: [{ path: 'test/suite.test.js', content: 'SUITE' }],
          command: 'node --test',
          checks: 'checks C1 (tests-stay-green)',
        },
      ]);
      // Every item has exactly one place.
      expect(plan.untested).toEqual([
        { item: 'S3', reason: 'Whether prose reads clearly is a judgment no command decides.' },
      ]);
      expect([...plan.tests.map((test) => test.item), ...plan.untested.map((entry) => entry.item)].toSorted()).toEqual(
        ITEMS.map((item) => item.id).toSorted(),
      );
      expect(notes).toEqual([]);
      expect(result.cost?.total_usd).toBe(0.05);
      // Nothing reached the seed: the files come back in the outcome alone.
      expect(existsSync(join(workspace, 'test'))).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('lists an item it gave nothing for as untested, and leaves out what names no item', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const { outcome } = await tests_of(local(workspace), workspace, async ({ tools }) => {
        await tools['write_file']?.execute({ path: 'test/a.test.js', content: 'A' }, tool_ctx);
        await tools['write_file']?.execute({ path: 'test/b.test.js', content: 'B' }, tool_ctx);
        return {
          tests: [
            reported('S1', 'test/a.test.js'),
            reported('S1', 'test/b.test.js'),
            reported('S9', 'test/b.test.js'),
            reported('the balance one', 'test/b.test.js'),
          ],
          untested: [
            { item: 'S1', reason: 'changed my mind' },
            { item: 'S3', reason: null },
            { item: 'Q4', reason: 'not an item' },
          ],
        };
      });
      const { plan, notes } = value_of(outcome);
      expect(plan.tests.map((test) => [test.item, test.files[0]?.path])).toEqual([['S1', 'test/a.test.js']]);
      expect(plan.untested).toEqual([
        { item: 'S2', reason: 'The tester gave this item no test and no reason.' },
        { item: 'S3', reason: 'The tester gave no reason.' },
        { item: 'C1', reason: 'The tester gave this item no test and no reason.' },
      ]);
      expect(notes).toEqual([
        { subject: 'S1', reason: 'a second test for the item was left out: an item gets one, the first' },
        { subject: 'tests[2]', reason: 'names "S9", which is no item of the contract, so it was left out' },
        { subject: 'tests[3]', reason: 'names "the balance one", which is no item of the contract, so it was left out' },
        { subject: 'S1', reason: 'listed as untested and given a test; the test stands' },
        { subject: 'untested[2]', reason: 'names "Q4", which is no item of the contract, so it was left out' },
        { subject: 'S2', reason: 'the tester gave the item no test and no reason, so it stands as untested' },
        { subject: 'C1', reason: 'the tester gave the item no test and no reason, so it stands as untested' },
      ]);
    } finally {
      cleanup();
    }
  });

  it('stands a test down to untested when it has no command, or a file that is not its own to name', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      write(workspace, 'cli.js', 'x');
      write(workspace, 'test/ledger.test.js', 'SEED TEST');
      const items = items_of(
        ['S1 (a-a)', 'S2 (b-b)', 'S3 (c-c)', 'S4 (d-d)', 'S5 (e-e)', 'S6 (f-f)', 'S7 (g-g)']
          .map((name) => `- **${name}**: something observable.`)
          .join('\n'),
      );
      // The seat is on the Claude CLI here, whose own tools the harness can't
      // guard, so the script writes straight into the copy.
      const config = test_config({ workspace, verify: 'always', critic_provider: 'claude_cli' });
      const { outcome } = await tests_of(
        config,
        workspace,
        ({ root }) => {
          write(root, 'test/kept.test.js', 'KEPT');
          write(root, 'test/ledger.test.js', 'SEED TEST, EDITED');
          write(root, 'src/impl.js', 'IMPL');
          return {
            tests: [
              reported('S1', join(root, 'test/kept.test.js')),
              { ...reported('S2', 'test/kept.test.js'), command: null },
              reported('S3', 'test/ledger.test.js'),
              reported('S4', 'test/never_written.test.js'),
              reported('S5', 'src/impl.js'),
              reported('S6', 'test/kept.test.js'),
              { ...reported('S7', 'x'), files: [] },
            ],
            untested: [],
          };
        },
        items,
      );
      const { plan, notes } = value_of(outcome);
      // An absolute path into the copy is read as the path from its root.
      expect(plan.tests).toEqual([
        {
          item: 'S1',
          files: [{ path: 'test/kept.test.js', content: 'KEPT' }],
          command: expect.stringContaining('node --test') as string,
          checks: 'checks S1',
        },
      ]);
      const reasons = Object.fromEntries(plan.untested.map((entry) => [entry.item, entry.reason]));
      expect(Object.keys(reasons)).toEqual(['S2', 'S3', 'S4', 'S5', 'S6', 'S7']);
      expect(reasons['S2']).toBe("The tester's test was left out: it names no command that runs it");
      expect(reasons['S3']).toContain('the seed already has that file');
      expect(reasons['S4']).toBe(
        "The tester's test was left out: it names test/never_written.test.js, which the tester did not write",
      );
      expect(reasons['S5']).toContain('it matches none of the test and fixture gate patterns');
      expect(reasons['S6']).toContain('test/kept.test.js already belongs to the test for S1');
      expect(reasons['S7']).toBe("The tester's test was left out: it names no file");
      expect(notes.map((note) => note.subject)).toEqual(['S2', 'S3', 'S4', 'S5', 'S6', 'S7']);
      // The seed's own test is as it was: the edit went with the copy.
      expect(readFileSync(join(workspace, 'test/ledger.test.js'), 'utf8')).toBe('SEED TEST');
    } finally {
      cleanup();
    }
  });

  it('refuses a file that is a directory or reaches through a link', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      write(workspace, 'cli.js', 'x');
      const config = test_config({ workspace, verify: 'always', critic_provider: 'claude_cli' });
      const { outcome } = await tests_of(config, workspace, ({ root }) => {
        write(root, 'test/dir.test.js/inner', 'x');
        symlinkSync(join(root, 'cli.js'), join(root, 'test/link.test.js'));
        return {
          tests: [reported('S1', 'test/dir.test.js'), reported('S2', 'test/link.test.js')],
          untested: [],
        };
      });
      const { plan } = value_of(outcome);
      expect(plan.tests).toEqual([]);
      expect(plan.untested[0]?.reason).toContain('test/dir.test.js is not a regular file');
      expect(plan.untested[1]?.reason).toContain('it reaches through a symbolic link');
    } finally {
      cleanup();
    }
  });

  it("holds a tool-loop seat's writes to new test and fixture files in the copy", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      write(workspace, 'cli.js', 'x');
      write(workspace, 'test/ledger.test.js', 'SEED TEST');
      await tests_of(local(workspace), workspace, async ({ tools }) => {
        const write_file = tools['write_file'];
        const edit_file = tools['edit_file'];
        const attempt = async (tool: Tool | undefined, input: Record<string, string>): Promise<string> => {
          try {
            return String(await tool?.execute(input, tool_ctx));
          } catch (err) {
            return err instanceof Error ? err.message : String(err);
          }
        };
        expect(await attempt(write_file, { path: 'cli.js', content: 'impl' })).toContain(
          'it matches none of the test and fixture gate patterns',
        );
        expect(await attempt(write_file, { path: 'test/ledger.test.js', content: 'weakened' })).toContain(
          'the seed already has that file. Write each test in a new file of its own.',
        );
        expect(await attempt(edit_file, { path: 'test/ledger.test.js', old_str: 'SEED', new_str: 'X' })).toContain(
          'the seed already has that file',
        );
        expect(await attempt(write_file, { path: 'test/vitest.config.js', content: 'x' })).toContain(
          'a *.config.* file configures the check',
        );
        expect(await attempt(write_file, { path: '../escape.test.js', content: 'x' })).toContain(
          'path escapes the workspace',
        );
        // A new test file, and an edit to it, go through.
        expect(await attempt(write_file, { path: 'test/new.test.js', content: 'one' })).toContain('wrote 3 bytes');
        expect(await attempt(edit_file, { path: 'test/new.test.js', old_str: 'one', new_str: 'two' })).toContain(
          'edit applied',
        );
        return { tests: [], untested: [] };
      });
      expect(readFileSync(join(workspace, 'test/ledger.test.js'), 'utf8')).toBe('SEED TEST');
      expect(existsSync(join(workspace, 'test/new.test.js'))).toBe(false);
    } finally {
      cleanup();
    }
  });

  it("on claude_cli, runs in an engine built on the copy, under the tester's permission list", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      write(workspace, 'cli.js', 'x');
      const config = test_config({
        workspace,
        verify: 'always',
        critic_provider: 'claude_cli',
        critic_effort: 'high',
        tester_model: 'haiku',
      });
      const { engine, roots } = await tests_of(config, workspace, () => ({ tests: [], untested: [] }));
      expect(roots).toHaveLength(1);
      expect(roots[0]).not.toBe(workspace);
      const [call] = engine.calls;
      if (call === undefined) throw new Error('no call');
      expect(call.opts).toMatchObject({ provider: 'claude_cli', model: 'haiku', effort: 'high' });
      expect(call.opts.system).toBe(resolve_red_first_prompt('claude_cli'));
      expect(call.opts.schema).toBe(tests_schema);
      expect(call.opts.tools).toBeUndefined();
      const claude = (call.opts.provider_options as { claude_cli: { allowed_tools: string[]; extra_args: string[] } })
        .claude_cli;
      expect(claude.allowed_tools[0]).toBe('Read(/**)');
      expect(claude.allowed_tools).toContain('Edit(/**/test/**)');
      expect(claude.allowed_tools).not.toContain('Edit(/**)');
      expect(claude.allowed_tools).not.toContain('Bash');
      expect(claude.extra_args).toEqual(['--disallowedTools', TESTER_DISALLOWED_TOOLS, ...settings_args()]);
    } finally {
      cleanup();
    }
  });

  it('makes no call for a contract with no item, and refuses a copy it cannot make', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const empty = await tests_of(local(workspace), workspace, () => ({ tests: [], untested: [] }), []);
      expect(empty.outcome).toEqual({
        ok: false,
        reason: 'the contract holds no item, so there is nothing to test',
      });
      expect(empty.engine.calls).toHaveLength(0);
      const missing = await tests_of(local(workspace), join(workspace, 'no-such-seed'), () => ({
        tests: [],
        untested: [],
      }));
      expect(missing.outcome.ok ? '' : missing.outcome.reason).toContain("the tester's copy was refused: ");
      expect(missing.engine.calls).toHaveLength(0);
    } finally {
      cleanup();
    }
  });
});

/** A test as the tester's session hands it over: one file, and a command. */
function item_test(item: string, path: string, command: string, content = `${item}\n`): ItemTest {
  return { item, files: [{ path, content }], command, checks: `checks ${item}` };
}

describe('the seed check', () => {
  const env = { PATH: process.env['PATH'] ?? '' };

  function options(seed_root: string, timeout_ms?: number) {
    return {
      seed_root,
      linked_modules: null,
      keep_out: [],
      env,
      abort: new AbortController().signal,
      ...(timeout_ms !== undefined ? { timeout_ms } : {}),
    };
  }

  it('rejects a scenario test that passes on the seed, and keeps a constraint test that does as a guard', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      write(workspace, 'cli.js', 'console.log("ledger");\n');
      const checked = await check_on_seed(
        [
          item_test('S1', 'test/balance.test.sh', 'grep -q balance cli.js'),
          item_test('S2', 'test/ledger.test.sh', 'grep -q ledger cli.js'),
          item_test('C1', 'test/runs.test.sh', 'node cli.js'),
          item_test('C2', 'test/quiet.test.sh', 'test -z "$(node cli.js)"'),
        ],
        options(workspace),
      );
      expect(checked.accepted.map((test) => [test.item, test.seen_to_fail])).toEqual([
        ['S1', true],
        // A guard: kept, and marked as never seen to fail.
        ['C1', false],
        // A constraint's test that fails on the seed is red first like any other.
        ['C2', true],
      ]);
      expect(checked.rejected).toEqual([
        {
          ...item_test('S2', 'test/ledger.test.sh', 'grep -q ledger cli.js'),
          rejected: 'nothing_new',
          reason: 'it passes on the seed, before any build, so it tests nothing new',
          seed: { kind: 'exited', exit_code: 0, output: '', duration_ms: expect.any(Number) as number },
        },
      ]);
      expect(checked.accepted[0]?.seed).toMatchObject({ kind: 'exited', exit_code: 1 });
      expect(checked.accepted[1]?.seed).toMatchObject({ kind: 'exited', exit_code: 0, output: 'ledger\n' });
    } finally {
      cleanup();
    }
  });

  it('rejects as unrunnable a test whose command errors before it runs', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      write(workspace, 'cli.js', 'x');
      const checked = await check_on_seed(
        [
          item_test('S1', 'test/a.test.sh', 'no-such-runner-xyz test/a.test.sh'),
          item_test('S2', 'test/b.test.sh', './test/b.test.sh'),
          item_test('S3', 'test/c.test.sh', 'sleep 30'),
          // The seed's own file is not a test's to write.
          item_test('C1', 'cli.js', 'true'),
        ],
        options(workspace, 300),
      );
      expect(checked.accepted).toEqual([]);
      expect(checked.rejected.map((test) => [test.item, test.rejected, test.reason])).toEqual([
        ['S1', 'unrunnable', 'its command exited 127 on the seed: no such command'],
        ['S2', 'unrunnable', 'its command exited 126 on the seed: the shell could not run it'],
        ['S3', 'unrunnable', 'its command ran past 0.3s on the seed and was stopped'],
        ['C1', 'unrunnable', expect.stringContaining('its files could not be written into the copy') as string],
      ]);
      expect(checked.rejected[2]?.seed.kind).toBe('timed_out');
      // A seed that can't be copied tries no test, and says so for each.
      const missing = await check_on_seed([item_test('S1', 'test/a.test.sh', 'true')], options(join(workspace, 'gone')));
      expect(missing.rejected.map((test) => [test.rejected, test.seed.kind])).toEqual([['unrunnable', 'no_copy']]);
      expect(missing.rejected[0]?.reason).toContain('it had no copy of the seed to run in: ');
    } finally {
      cleanup();
    }
  });

  it("runs each test alone, on a copy of its own that holds no other test's files", async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      write(workspace, 'cli.js', 'x');
      const checked = await check_on_seed(
        [
          // Leaves a file behind, in its copy.
          item_test('S1', 'test/a.test.sh', 'touch left_behind.txt; test -e test/a.test.sh && exit 3'),
          // Sees neither that file nor the first test's own.
          item_test('C1', 'test/b.test.sh', 'test ! -e left_behind.txt && test ! -e test/a.test.sh && test -e test/b.test.sh'),
        ],
        options(workspace),
      );
      expect(checked.rejected).toEqual([]);
      expect(checked.accepted.map((test) => test.seed)).toMatchObject([
        { kind: 'exited', exit_code: 3 },
        { kind: 'exited', exit_code: 0 },
      ]);
      // The seed took nothing: no test file, and nothing a test wrote.
      expect(existsSync(join(workspace, 'test'))).toBe(false);
      expect(existsSync(join(workspace, 'left_behind.txt'))).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('places a test only where nothing else is, and refuses a file with other content by name', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const tests = [item_test('S1', 'test/a.test.sh', 'true', 'A'), item_test('S2', 'test/deep/b.test.sh', 'true', 'B')];
      expect(place_tests(workspace, tests)).toEqual(['test/a.test.sh', 'test/deep/b.test.sh']);
      expect(readFileSync(join(workspace, 'test/deep/b.test.sh'), 'utf8')).toBe('B');
      // Placed again, nothing changes.
      expect(place_tests(workspace, tests)).toEqual(['test/a.test.sh', 'test/deep/b.test.sh']);
      write(workspace, 'test/c.test.sh', 'SOMEONE ELSE');
      expect(() => place_tests(workspace, [item_test('S3', 'test/c.test.sh', 'true', 'C')])).toThrow(
        "the test for S3 can't be placed: test/c.test.sh is already in the build root with other content",
      );
      expect(readFileSync(join(workspace, 'test/c.test.sh'), 'utf8')).toBe('SOMEONE ELSE');
    } finally {
      cleanup();
    }
  });
});

describe('the red-first tests as a step of the flow', () => {
  /** The step over `config`'s workspace, with a scripted tester. */
  async function tests_step(
    config: ResolvedConfig,
    script: Script,
    items: readonly ContractItem[] = ITEMS,
  ): Promise<{ state: LoopState; engine: MockEngine }> {
    let root = '';
    let content: TestsOutput = { tests: [], untested: [] };
    const engine = mock_engine((): MockReply => ({
      get content() {
        return content;
      },
      cost_usd: 0.05,
      effect: async (opts) => {
        const tools = Object.fromEntries((opts.tools ?? []).map((tool) => [tool.name, tool]));
        content = await script({ tools, root });
      },
    }));
    const flow = red_first_step({
      config,
      renderer: silent_renderer(),
      baseline: git(config.workspace, ['rev-parse', 'HEAD']),
      tester_engine: (copy_root) => {
        root = copy_root;
        return { engine, dispose: async () => {} };
      },
    });
    const state = await run(flow, { round: initial_state(), items }, { install_signal_handlers: false });
    return { state, engine };
  }

  /** A seeded repository: a CLI that prints "ledger", committed. */
  function seeded(): { workspace: string; cleanup: () => void } {
    const made = temp_git_workspace();
    write(made.workspace, 'cli.js', 'console.log("ledger");\n');
    git(made.workspace, ['add', '-A']);
    git(made.workspace, ['commit', '-q', '-m', 'seed']);
    return made;
  }

  it('archives each rejected test with its reason, and writes only the accepted ones into the workspace', async () => {
    const { workspace, cleanup } = seeded();
    const state_dir = mkdtempSync(join(tmpdir(), 'volley-test-state-'));
    const key = process.env['ANTHROPIC_API_KEY'];
    process.env['ANTHROPIC_API_KEY'] = 'sk-test-not-a-key';
    try {
      const config = local(workspace, { state_dir });
      mkdirSync(run_state_dir(config), { recursive: true });
      const { state, engine } = await tests_step(config, async ({ tools }) => {
        const write_file = async (path: string, content: string): Promise<void> => {
          await tools['write_file']?.execute({ path, content }, tool_ctx);
        };
        await write_file('test/balance.test.sh', 'RED');
        await write_file('test/empty.test.sh', 'ALREADY GREEN');
        await write_file('test/fixtures/empty.ledger', 'FIXTURE');
        await write_file('test/broken.test.sh', 'CANNOT RUN');
        await write_file('test/keys.test.sh', 'GUARD');
        return {
          tests: [
            reported('S1', 'test/balance.test.sh', 'node cli.js | grep -q balance'),
            {
              item: 'S2',
              files: ['test/empty.test.sh', 'test/fixtures/empty.ledger'],
              command: 'node cli.js | grep -q ledger',
              checks: 'checks S2',
            },
            reported('S3', 'test/broken.test.sh', 'no-such-runner-xyz test/broken.test.sh'),
            // A test's command runs with no seat's key in its environment.
            reported('C1', 'test/keys.test.sh', 'test -z "${ANTHROPIC_API_KEY:-}"'),
          ],
          untested: [],
        };
      });
      expect(engine.calls).toHaveLength(1);

      // Only the accepted tests reached the workspace.
      expect(git(workspace, ['status', '--porcelain', '--untracked-files=all']).split('\n').toSorted()).toEqual([
        '?? test/balance.test.sh',
        '?? test/keys.test.sh',
      ]);
      expect(readFileSync(join(workspace, 'test/balance.test.sh'), 'utf8')).toBe('RED');

      const tests = state.red_first;
      if (tests === null) throw new Error('no red-first record');
      expect(tests.accepted.map((test) => [test.item, test.seen_to_fail])).toEqual([
        ['S1', true],
        ['C1', false],
      ]);
      expect(tests.rejected.map((test) => [test.item, test.rejected])).toEqual([
        ['S2', 'nothing_new'],
        ['S3', 'unrunnable'],
      ]);
      expect(tests.untested).toEqual([]);
      expect(tests.tester).toMatchObject({ model: 'qwen', cost_usd: 0.05 });

      // Both rejections are on the record with the reason, and their files
      // are kept beside it as written.
      expect(tests.archive).toBe(SEED_CHECK_FILE);
      const run_dir = run_state_dir(config);
      const record = JSON.parse(readFileSync(join(run_dir, SEED_CHECK_FILE), 'utf8')) as {
        accepted: Array<Record<string, unknown>>;
        rejected: Array<Record<string, unknown>>;
        untested: unknown[];
      };
      expect(record.rejected).toMatchObject([
        {
          item: 'S2',
          files: ['test/empty.test.sh', 'test/fixtures/empty.ledger'],
          command: 'node cli.js | grep -q ledger',
          rejected: 'nothing_new',
          reason: 'it passes on the seed, before any build, so it tests nothing new',
          seed: { kind: 'exited', exit_code: 0 },
        },
        {
          item: 'S3',
          files: ['test/broken.test.sh'],
          rejected: 'unrunnable',
          reason: 'its command exited 127 on the seed: no such command',
          seed: { kind: 'exited', exit_code: 127 },
        },
      ]);
      expect(record.accepted).toMatchObject([
        { item: 'S1', files: ['test/balance.test.sh'], seen_to_fail: true, seed: { kind: 'exited', exit_code: 1 } },
        { item: 'C1', files: ['test/keys.test.sh'], seen_to_fail: false, seed: { kind: 'exited', exit_code: 0 } },
      ]);
      expect(readFileSync(join(run_dir, 'tests/rejected/S2/test/empty.test.sh.archived'), 'utf8')).toBe('ALREADY GREEN');
      expect(readFileSync(join(run_dir, 'tests/rejected/S2/test/fixtures/empty.ledger.archived'), 'utf8')).toBe('FIXTURE');
      expect(readFileSync(join(run_dir, 'tests/rejected/S3/test/broken.test.sh.archived'), 'utf8')).toBe('CANNOT RUN');
      expect(existsSync(join(run_dir, 'tests/rejected/S1'))).toBe(false);

      // It opened no iteration: the spend is the run's, and the first build
      // opens round 1. The accepted files are held by hash, so a build that
      // leaves them alone edited no gate.
      expect(state).toMatchObject({ iteration: 0, tester: null, builds: 0, tester_cost_usd: 0.05, total_cost_usd: 0.05 });
      expect(Object.keys(state.tester_hashes).toSorted()).toEqual(['test/balance.test.sh', 'test/keys.test.sh']);
    } finally {
      if (key === undefined) delete process.env['ANTHROPIC_API_KEY'];
      else process.env['ANTHROPIC_API_KEY'] = key;
      rmSync(state_dir, { recursive: true, force: true });
      cleanup();
    }
  });

  it('lists an item the tester left untested, and fails as the tester phase when the session is refused', async () => {
    const { workspace, cleanup } = seeded();
    const state_dir = mkdtempSync(join(tmpdir(), 'volley-test-state-'));
    try {
      const config = local(workspace, { state_dir });
      mkdirSync(run_state_dir(config), { recursive: true });
      const { state } = await tests_step(config, () => ({
        tests: [],
        untested: [{ item: 'S3', reason: 'No command decides whether prose reads clearly.' }],
      }));
      expect(state.red_first?.accepted).toEqual([]);
      expect(state.red_first?.untested.map((entry) => entry.item)).toEqual(['S1', 'S2', 'S3', 'C1']);
      expect(git(workspace, ['status', '--porcelain'])).toBe('');
      await expect(tests_step(config, () => ({ tests: [], untested: [] }), [])).rejects.toMatchObject({
        kind: 'phase_error',
        phase: 'tester',
        message: 'tester failed on iteration 0: the contract holds no item, so there is nothing to test',
      });
    } finally {
      rmSync(state_dir, { recursive: true, force: true });
      cleanup();
    }
  });
});

describe('--verify in the config', () => {
  function base(workspace: string) {
    return { prompt: 'do it', workspace, criteria: 'it is done' };
  }

  it('is never by default, and a run without it resolves to the config it always did', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const plain = resolve_config(base(workspace), { env: {} });
      expect(plain).not.toHaveProperty('verify');
      const never = resolve_config({ ...base(workspace), verify: 'never' }, { env: {} });
      expect({ ...never, run_id: '', started_at: '' }).toEqual({ ...plain, run_id: '', started_at: '' });
    } finally {
      cleanup();
    }
  });

  it("seats the red-first tester on always, on the critic's model unless --tester-model names one", () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      // No check is needed: each test carries its own command.
      const always = resolve_config({ ...base(workspace), verify: 'always', critic_model: 'sonnet' }, { env: {} });
      expect(always).toMatchObject({ verify: 'always', tester: false, tester_model: 'sonnet', check_resolved: 'none' });
      expect(
        resolve_config({ ...base(workspace), verify: 'always', tester_model: 'haiku' }, { env: {} }).tester_model,
      ).toBe('haiku');
      expect(() => resolve_config({ ...base(workspace), tester_model: 'haiku' }, { env: {} })).toThrow(
        '--tester-model (tester_model) applies only with --tester on or --verify always',
      );
    } finally {
      cleanup();
    }
  });

  it('refuses auto, a value that is neither, and --tester on beside it', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(() => resolve_config({ ...base(workspace), verify: 'auto' as never }, { env: {} })).toThrow(
        '--verify auto (verify) is not available yet',
      );
      expect(() => resolve_config({ ...base(workspace), verify: 'yes' as never }, { env: {} })).toThrow(
        '--verify (verify) takes always or never; got: "yes"',
      );
      expect(() =>
        resolve_config({ ...base(workspace), check: 'node --test', tester: 'on', verify: 'always' }, { env: {} }),
      ).toThrow("--tester on can't be set with --verify always");
    } finally {
      cleanup();
    }
  });

  it('refuses a local red-first tester uncontained and not opted out, and a gate with nowhere to write', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const raw = {
        ...base(workspace),
        verify: 'always' as const,
        critic_provider: 'ollama' as const,
        critic_model: 'qwen3:8b',
      };
      expect(() => resolve_config(raw, { env: {} })).toThrow(
        "a tester on 'ollama' writes tests the harness then runs, so it is contained as a builder is",
      );
      // Under acp nobody is asked about a write in the copy, so asking holds nothing.
      expect(() => resolve_config(raw, { env: {}, uncontained_builder: 'ask' })).toThrow(
        "a tester on 'ollama' writes tests the harness then runs",
      );
      expect(resolve_config({ ...raw, allow_unsandboxed_builder: true }, { env: {} }).verify).toBe('always');
      expect(() =>
        resolve_config({ ...base(workspace), verify: 'always', gate_paths: ['**/package.json'] }, { env: {} }),
      ).toThrow('--verify always needs a test or fixture gate pattern to write under');
    } finally {
      cleanup();
    }
  });

  it('is refused by a critique and a verify, which run no builder', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      for (const mode of ['critique', 'verify'] as const) {
        expect(() => resolve_config({ ...base(workspace), verify: 'always' }, { env: {}, mode })).toThrow('--verify');
      }
    } finally {
      cleanup();
    }
  });
});

describe("today's tester, with --verify off", () => {
  it('is the call it was: its own preset, the criteria in its prompt, and no schema', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const engine = mock_engine(() => ({ content: 'wrote test/ledger.test.js' }));
      const config = test_config({
        workspace,
        tester: true,
        critic_provider: 'lmstudio',
        criteria: 'the books balance',
        check: 'node --test',
      });
      expect(config).not.toHaveProperty('verify');
      await run(make_tester_step({ engine, config, on_chunk: () => {} }), tester_prompt(config), {
        install_signal_handlers: false,
      });
      const [call] = engine.calls;
      if (call === undefined) throw new Error('no call');
      expect(call.opts.system).toBe(resolve_tester_prompt('lmstudio'));
      expect(call.opts.system).not.toBe(resolve_red_first_prompt('lmstudio'));
      expect(call.opts).not.toHaveProperty('schema');
      expect(prompt_text(call)).toContain('ACCEPTANCE CRITERIA\n-------------------\nthe books balance');
      expect(prompt_text(call)).not.toContain('CONTRACT');
    } finally {
      cleanup();
    }
  });
});
