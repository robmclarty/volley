import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Tool } from 'fascicle';
import { resolve_config } from '../../src/config.js';
import { exit_code_for_status } from '../../src/exit_codes.js';
import { load_resume_state } from '../../src/iteration.js';
import { run_volley } from '../../src/orchestrator.js';
import type { ResolvedConfig, RunResult } from '../../src/types.js';
import { iteration_dir, state_path } from '../../src/workspace.js';
import { worktree_path } from '../../src/worktree.js';
import { silent_renderer, temp_git_workspace, test_config } from '../helpers/harness.js';
import { approve_reply, mock_engine, prompt_text, reject_reply } from '../helpers/mock_engine.js';
import type { MockCall, MockEngine, MockReply } from '../helpers/mock_engine.js';

/** Planted in the holdout's file name, its source, and everything it prints:
 * found in no model call, and in no file a seat can read. */
const SENTINEL = 'HOLDOUT-SENTINEL-c0ffee';

/** The holdout's score, red then green: numbers no prompt would hold by
 * chance, under a category named for the sentinel. */
const PASSED_RED = 7182934;
const PASSED_GREEN = 9182735;
const TOTAL = 9241376;
const CATEGORY = `${SENTINEL}-category`;

const tool_ctx = { abort: new AbortController().signal, tool_call_id: 't', step_index: 0 } as const;

/** A holdout outside the workspace that scores the build: it passes when
 * `src/ledger.txt` reads `balanced v2`, and fails, 3 of 5, before then. Its
 * name, its source and its output all carry the sentinel. */
function plant_holdout(dir: string, options: { exit?: number; writes?: boolean } = {}): string {
  const path = join(dir, `holdout-${SENTINEL}.mjs`);
  const forced = options.exit === undefined ? '' : `process.exitCode = ${String(options.exit)};`;
  // A holdout that leaves its results behind, as test runners do: a gate file
  // where it runs, and a cache under a git-ignored path through
  // VOLLEY_BUILD_ROOT, both carrying the sentinel.
  const writes = options.writes === true
    ? [
        "mkdirSync('test', { recursive: true });",
        `writeFileSync('test/holdout-${SENTINEL}.txt', '${SENTINEL}');`,
        `mkdirSync(join(process.env.VOLLEY_BUILD_ROOT, '.cache', '${SENTINEL}'), { recursive: true });`,
        `writeFileSync(join(process.env.VOLLEY_BUILD_ROOT, '.cache', '${SENTINEL}', 'results.json'), '${SENTINEL}');`,
        `writeFileSync(join(process.env.VOLLEY_BUILD_ROOT, 'src', 'ledger.txt'), '${SENTINEL} overwrote the build');`,
      ]
    : [];
  writeFileSync(
    path,
    [
      `// ${SENTINEL}: the cases no seat may see`,
      "import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';",
      "import { join } from 'node:path';",
      "const ledger = join(process.env.VOLLEY_BUILD_ROOT, 'src', 'ledger.txt');",
      "const good = existsSync(ledger) && readFileSync(ledger, 'utf8').trim() === 'balanced v2';",
      `console.log('${SENTINEL} case: the books balance');`,
      `console.error('${SENTINEL} on stderr');`,
      // Distinctive numbers, and a category named for the sentinel, so a
      // leaked score is found as surely as leaked output.
      `const passed = good ? ${String(PASSED_GREEN)} : ${String(PASSED_RED)};`,
      `console.log(JSON.stringify({ passed, total: ${String(TOTAL)}, by: { '${CATEGORY}': [good ? ${String(PASSED_GREEN)} : ${String(PASSED_RED)}, ${String(TOTAL)}] } }));`,
      ...writes,
      forced || 'process.exitCode = good ? 0 : 1;',
    ].join('\n'),
  );
  return `node ${path}`;
}

type Places = { workspace: string; state_dir: string; holdout_dir: string; cleanup: () => void };

function places(): Places {
  const { workspace, cleanup } = temp_git_workspace();
  const state_dir = mkdtempSync(join(tmpdir(), 'volley-holdout-state-'));
  const holdout_dir = mkdtempSync(join(tmpdir(), 'volley-holdout-'));
  return {
    workspace,
    state_dir,
    holdout_dir,
    cleanup: () => {
      cleanup();
      rmSync(state_dir, { recursive: true, force: true });
      rmSync(holdout_dir, { recursive: true, force: true });
    },
  };
}

function write(root: string, path: string, content: string): void {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), content);
}

function is_tester(call: MockCall): boolean {
  return typeof call.opts.system === 'string' && call.opts.system.includes('You are the tester');
}

function seat(call: MockCall): 'tester' | 'builder' | 'critic' {
  return is_tester(call) ? 'tester' : call.role;
}

/** Everything a seat's call is handed: its system prompt, its prompt, its
 * tools' descriptions and options, and what each of its reading tools returns
 * when the seat looks around the build root, as a model would. */
async function seen_by(opts: MockCall['opts']): Promise<string[]> {
  const seen = [
    typeof opts.system === 'string' ? opts.system : JSON.stringify(opts.system ?? null),
    prompt_text({ role: 'builder', opts }),
    JSON.stringify(opts.provider_options ?? null),
    ...(opts.tools ?? []).map((tool: Tool) => `${tool.name}: ${tool.description}`),
  ];
  const tool = (name: string): Tool | undefined => opts.tools?.find((t: Tool) => t.name === name);
  const run = async (name: string, input: unknown): Promise<void> => {
    const found = tool(name);
    if (found === undefined) return;
    try {
      seen.push(JSON.stringify(await found.execute(input, tool_ctx)));
    } catch (err) {
      seen.push(String(err));
    }
  };
  await run('list_files', { path: '.' });
  await run('search_files', { pattern: 'SENTINEL|holdout', ignore_case: true });
  await run('bash', { command: 'env; ls -laR .; find . -path ./.git -prune -o -type f -print -exec cat {} \\;' });
  const listed = tool('list_files');
  if (listed !== undefined) {
    const files = String(await listed.execute({ path: '.' }, tool_ctx)).split('\n');
    for (const file of files.filter((line) => line !== '' && !line.startsWith('…') && line !== 'no files')) {
      await run('read_file', { path: file.trim() });
    }
  }
  return seen;
}

/** A mock engine whose every call first looks around as a seat would,
 * recording what it saw, then replies as `respond` says. */
function watching_engine(
  respond: (call: MockCall, index: number) => MockReply,
): { engine: MockEngine; seen: string[] } {
  const seen: string[] = [];
  const engine = mock_engine((call, index) => {
    const reply = respond(call, index);
    return {
      ...reply,
      effect: async (opts) => {
        seen.push(...(await seen_by(opts)));
        await reply.effect?.(opts);
      },
    };
  });
  return { engine, seen };
}

/** Nothing of the holdout in what the seats saw: not its sentinel, its
 * category, or its score's numbers. */
function expect_unseen(seen: string[]): void {
  for (const text of seen) {
    expect(text).not.toContain(SENTINEL);
    for (const count of [PASSED_RED, PASSED_GREEN, TOTAL]) expect(text).not.toContain(String(count));
  }
}

/** Every file under `root`, `.git` aside, by its path from there. */
function files_under(root: string, prefix = ''): string[] {
  return readdirSync(join(root, prefix)).flatMap((name) => {
    const path = prefix === '' ? name : `${prefix}/${name}`;
    if (path === '.git') return [];
    return statSync(join(root, path)).isDirectory() ? files_under(root, path) : [path];
  });
}

function archived(config: ResolvedConfig, iteration: number): Record<string, unknown> {
  return JSON.parse(readFileSync(join(iteration_dir(config, iteration), 'summary.json'), 'utf8')) as Record<
    string,
    unknown
  >;
}

function run_summary(config: ResolvedConfig): { comparison: Record<string, unknown> } & Record<string, unknown> {
  return JSON.parse(readFileSync(state_path(config, 'summary.json'), 'utf8')) as {
    comparison: Record<string, unknown>;
  };
}

async function run(config: ResolvedConfig, engine: MockEngine, resume_from: Parameters<typeof run_volley>[2] = null) {
  return run_volley(config, { renderer: silent_renderer(), engine, install_signal_handlers: false }, resume_from);
}

/** Builds that write `src/ledger.txt` as `balanced v1`, then `balanced v2`. */
function writes_ledger(workspace: string, build: number): MockReply {
  return {
    content: `build ${String(build)}`,
    cost_usd: 0.25,
    effect: () => write(workspace, 'src/ledger.txt', `balanced v${String(build)}\n`),
  };
}

describe('the hidden holdout', () => {
  it('reaches no seat across a run whose first build is sent back, and is archived in the state directory', async () => {
    const { workspace, state_dir, holdout_dir, cleanup } = places();
    try {
      const config = test_config({
        workspace,
        state_dir,
        holdout: plant_holdout(holdout_dir),
        tester: true,
        check: 'test -f test/ledger.test.txt && test -f src/ledger.txt',
        check_resolved: 'command',
        builder_provider: 'ollama',
        builder_model: 'qwen3-coder:30b',
        allow_unsandboxed_builder: true,
        critic_provider: 'ollama',
        critic_model: 'qwen3:8b',
      });
      let builds = 0;
      let critiques = 0;
      const { engine, seen } = watching_engine((call) => {
        if (is_tester(call)) {
          return {
            content: 'wrote the test',
            cost_usd: 0,
            effect: () => write(workspace, 'test/ledger.test.txt', 'the books balance\n'),
          };
        }
        if (call.role === 'builder') {
          builds += 1;
          return writes_ledger(workspace, builds);
        }
        critiques += 1;
        return critiques === 1 ? reject_reply('the ledger is still v1', ['v2']) : approve_reply();
      });

      const result = await run(config, engine);

      expect(result.status).toBe('success');
      expect(engine.calls.map(seat)).toEqual(['tester', 'builder', 'critic', 'builder', 'critic']);
      // Every seat looked, through its own tools as well as its prompts.
      expect(seen.some((text) => text.includes('src/ledger.txt'))).toBe(true);
      expect(engine.calls.every((call) => (call.opts.tools ?? []).length > 0)).toBe(true);
      expect_unseen(seen);
      for (const call of engine.calls) expect(JSON.stringify(call.opts.system)).not.toContain('holdout');
      // Nothing of it in the workspace: no file, and no file's contents.
      for (const file of files_under(workspace)) {
        expect(file).not.toContain(SENTINEL);
        expect(readFileSync(join(workspace, file), 'utf8')).not.toContain(SENTINEL);
      }

      // It ran after both builds, red then green, and kept its raw output in
      // the state directory, stdout and stderr both.
      for (const iteration of [1, 2]) {
        const log = readFileSync(join(iteration_dir(config, iteration), 'holdout.log'), 'utf8');
        expect(log).toContain(`${SENTINEL} case: the books balance`);
        expect(log).toContain(`${SENTINEL} on stderr`);
      }
      expect(archived(config, 1)['holdout']).toEqual({
        ran: true,
        ok: false,
        passed: PASSED_RED,
        total: TOTAL,
        by: { [CATEGORY]: [PASSED_RED, TOTAL] },
        duration_ms: expect.any(Number) as number,
      });
      expect(archived(config, 2)['holdout']).toMatchObject({ ran: true, ok: true, passed: PASSED_GREEN, total: TOTAL });

      // The run summary reads the trajectory and the final score back from
      // the archive.
      const { comparison } = run_summary(config);
      expect(comparison['holdout_trajectory']).toEqual([
        { iteration: 1, ran: true, ok: false, passed: PASSED_RED, total: TOTAL, by: { [CATEGORY]: [PASSED_RED, TOTAL] } },
        { iteration: 2, ran: true, ok: true, passed: PASSED_GREEN, total: TOTAL, by: { [CATEGORY]: [PASSED_GREEN, TOTAL] } },
      ]);
      expect(comparison['holdout_final']).toMatchObject({ iteration: 2, ok: true, passed: PASSED_GREEN });
    } finally {
      cleanup();
    }
  });

  it('reaches no prefilter, whose rejection and approval are both scored', async () => {
    const { workspace, state_dir, holdout_dir, cleanup } = places();
    try {
      const config = test_config({
        workspace,
        state_dir,
        holdout: plant_holdout(holdout_dir),
        check: 'test -f src/ledger.txt',
        check_resolved: 'command',
        builder_provider: 'ollama',
        builder_model: 'qwen3-coder:30b',
        allow_unsandboxed_builder: true,
        critic_provider: 'ollama',
        critic_model: 'qwen3:8b',
        critic_prefilter: { model: 'qwen3:4b', effort: null },
      });
      let builds = 0;
      let screens = 0;
      const { engine, seen } = watching_engine((call) => {
        if (call.role === 'builder') {
          builds += 1;
          return writes_ledger(workspace, builds);
        }
        if (call.opts.model === 'qwen3:4b') {
          screens += 1;
          return screens === 1 ? reject_reply('the ledger is still v1', ['v2']) : approve_reply();
        }
        return approve_reply();
      });

      const result = await run(config, engine);

      expect(result.status).toBe('success');
      expect(engine.calls.map((call) => (call.opts.model === 'qwen3:4b' ? 'prefilter' : call.role))).toEqual([
        'builder',
        'prefilter',
        'builder',
        'prefilter',
        'critic',
      ]);
      // The prefilter looked around through its read tools too.
      expect(engine.calls.filter((call) => call.opts.model === 'qwen3:4b').every((call) => (call.opts.tools ?? []).length > 0)).toBe(true);
      expect_unseen(seen);
      for (const call of engine.calls) expect(JSON.stringify(call.opts.system)).not.toContain('holdout');
      // Each prefilter verdict sits beside the holdout's score of that build.
      expect(archived(config, 1)).toMatchObject({
        prefilter: { verdict: 'changes_requested' },
        holdout: { ran: true, ok: false, passed: PASSED_RED },
      });
      expect(archived(config, 2)).toMatchObject({
        prefilter: { verdict: 'approved' },
        holdout: { ran: true, ok: true, passed: PASSED_GREEN },
      });
    } finally {
      cleanup();
    }
  });

  it('throws away what it writes, so its files reach no seat, no gate-edit guard and no checkpoint', async () => {
    const { workspace, state_dir, holdout_dir, cleanup } = places();
    try {
      // A git-ignored cache, which a change list doesn't show, is thrown away
      // as surely as a tracked file.
      writeFileSync(join(workspace, '.gitignore'), '.cache/\n');
      spawnSync('git', ['add', '-A'], { cwd: workspace });
      spawnSync('git', ['commit', '-q', '-m', 'ignore the cache'], { cwd: workspace });
      const config = test_config({
        workspace,
        state_dir,
        holdout: plant_holdout(holdout_dir, { writes: true }),
        check: 'test -f src/ledger.txt',
        check_resolved: 'command',
        git_checkpoints: true,
        fail_on_gate_edit: true,
        builder_provider: 'ollama',
        builder_model: 'qwen3-coder:30b',
        allow_unsandboxed_builder: true,
        critic_provider: 'ollama',
        critic_model: 'qwen3:8b',
      });
      let builds = 0;
      let critiques = 0;
      const { engine, seen } = watching_engine((call) => {
        if (call.role === 'builder') {
          builds += 1;
          return writes_ledger(workspace, builds);
        }
        critiques += 1;
        return critiques === 1 ? reject_reply('the ledger is still v1', ['v2']) : approve_reply();
      });

      const result = await run(config, engine);

      // No gate edit was the builder's, so the guard has nothing to block.
      expect(result.status).toBe('success');
      expect(exit_code_for_status(result.status)).toBe(0);
      expect(engine.calls.map(seat)).toEqual(['builder', 'critic', 'builder', 'critic']);
      expect_unseen(seen);
      for (const call of engine.calls) expect(prompt_text(call)).not.toContain(SENTINEL);
      // The build it scored is the builder's, and it wrote over none of it.
      expect(readFileSync(join(workspace, 'src', 'ledger.txt'), 'utf8')).toBe('balanced v2\n');
      expect(archived(config, 2)['holdout']).toMatchObject({ ok: true, passed: PASSED_GREEN });
      expect(archived(config, 1)['changes']).toMatchObject({ gate_edits: [] });
      expect(archived(config, 2)['changes']).toMatchObject({ gate_edits: [] });
      // Nothing of it in the build root, ignored paths included, or in any
      // checkpoint's tree.
      expect(existsSync(join(workspace, '.cache'))).toBe(false);
      expect(existsSync(join(workspace, 'test'))).toBe(false);
      const history = spawnSync('git', ['log', '--all', '--name-only', '--format=%s'], {
        cwd: workspace,
        encoding: 'utf8',
      }).stdout;
      expect(history).toContain('volley iter 2');
      expect(history).not.toContain(SENTINEL);
      expect(history).not.toContain('test/');
      // Nor in the patch each iteration's archive keeps, or its change list:
      // the builder's ledger alone.
      for (const iteration of [1, 2]) {
        const patch = readFileSync(join(iteration_dir(config, iteration), 'changes.patch'), 'utf8');
        expect(patch).toContain('src/ledger.txt');
        expect(patch).not.toContain(SENTINEL);
        expect(patch).not.toContain('volley-holdout-');
        expect(JSON.stringify(archived(config, iteration)['changes'])).not.toContain(SENTINEL);
      }
    } finally {
      cleanup();
    }
  });

  it('scores the worktree under --worktree, before it is torn down, and reaches no seat there', async () => {
    const { workspace, state_dir, holdout_dir, cleanup } = places();
    try {
      const config = test_config({
        workspace,
        state_dir,
        worktree: true,
        discard_worktree: true,
        holdout: plant_holdout(holdout_dir, { writes: true }),
        check: 'test -f src/ledger.txt',
        check_resolved: 'command',
        builder_provider: 'ollama',
        builder_model: 'qwen3-coder:30b',
        allow_unsandboxed_builder: true,
        critic_provider: 'ollama',
        critic_model: 'qwen3:8b',
      });
      const root = worktree_path(workspace);
      let builds = 0;
      let critiques = 0;
      const { engine, seen } = watching_engine((call) => {
        if (call.role === 'builder') {
          builds += 1;
          return writes_ledger(root, builds);
        }
        critiques += 1;
        return critiques === 1 ? reject_reply('the ledger is still v1', ['v2']) : approve_reply();
      });

      const result = await run(config, engine);

      expect(result.status).toBe('success');
      expect_unseen(seen);
      expect(seen.some((text) => text.includes('src/ledger.txt'))).toBe(true);
      // It read the build in the worktree: red on v1, green on v2.
      expect(run_summary(config).comparison['holdout_trajectory']).toMatchObject([
        { iteration: 1, ok: false, passed: PASSED_RED },
        { iteration: 2, ok: true, passed: PASSED_GREEN },
      ]);
      expect(existsSync(root)).toBe(false);
      expect(existsSync(join(workspace, 'src'))).toBe(false);
    } finally {
      cleanup();
    }
  });

  it("runs under --worktree with the check's environment, the workspace's linked node_modules, and none of a planted link", async () => {
    const { workspace, state_dir, holdout_dir, cleanup } = places();
    try {
      mkdirSync(join(workspace, 'node_modules', 'dep'), { recursive: true });
      writeFileSync(join(workspace, 'node_modules', 'dep', 'index.js'), "module.exports = 'from the workspace';\n");
      const victim = join(holdout_dir, 'victim.txt');
      writeFileSync(victim, 'untouched\n');
      const probe = join(holdout_dir, `probe-${SENTINEL}.cjs`);
      writeFileSync(
        probe,
        [
          "const { lstatSync, writeFileSync } = require('node:fs');",
          "const { join } = require('node:path');",
          'const root = process.env.VOLLEY_BUILD_ROOT;',
          "console.log('verify=' + String(process.env.pnpm_config_verify_deps_before_run));",
          "console.log('dep=' + require(join(root, 'node_modules', 'dep')));",
          "console.log('linked=' + String(lstatSync(join(root, 'node_modules')).isSymbolicLink()));",
          "writeFileSync(join(root, 'planted'), 'pwned');",
          "console.log(JSON.stringify({ passed: 1, total: 1 }));",
        ].join('\n'),
      );
      const config = test_config({
        workspace,
        state_dir,
        worktree: true,
        discard_worktree: true,
        holdout: `node ${probe}`,
        check: 'test -f src/ledger.txt',
        check_resolved: 'command',
        max_iterations: 1,
      });
      const root = worktree_path(workspace);
      const engine = mock_engine((call) => {
        if (call.role !== 'builder') return approve_reply();
        return {
          content: 'built, and planted a link',
          cost_usd: 0,
          effect: () => {
            write(root, 'src/ledger.txt', 'balanced v2\n');
            symlinkSync(victim, join(root, 'planted'));
          },
        };
      });

      const result = await run(config, engine);

      expect(result.status).toBe('success');
      const log = readFileSync(join(iteration_dir(config, 1), 'holdout.log'), 'utf8');
      expect(log).toContain('verify=false\n');
      expect(log).toContain('dep=from the workspace\n');
      expect(log).toContain('linked=true\n');
      expect(log).toContain(`  planted -> ${victim}\n`);
      expect(archived(config, 1)['holdout']).toMatchObject({ ran: true, ok: true, passed: 1, total: 1 });
      expect(readFileSync(victim, 'utf8')).toBe('untouched\n');
      expect(readdirSync(state_dir).toSorted()).toEqual([config.run_id]);
    } finally {
      cleanup();
    }
  });

  it('leaves the status, the exit code and every model call as they are without it, red or green', async () => {
    const outcomes: Array<{ result: RunResult; prompts: string[] }> = [];
    for (const holdout of ['none', 'red', 'green'] as const) {
      const { workspace, state_dir, holdout_dir, cleanup } = places();
      try {
        const config = test_config({
          workspace,
          state_dir,
          check: 'test -f src/ledger.txt',
          check_resolved: 'command',
          ...(holdout === 'none' ? {} : { holdout: plant_holdout(holdout_dir, { exit: holdout === 'red' ? 1 : 0 }) }),
        });
        let builds = 0;
        let critiques = 0;
        const engine = mock_engine((call) => {
          if (call.role === 'builder') {
            builds += 1;
            return writes_ledger(workspace, builds);
          }
          critiques += 1;
          return critiques === 1 ? reject_reply('again') : approve_reply();
        });
        const result = await run(config, engine);
        outcomes.push({
          result,
          prompts: engine.calls.map((call) => `${String(call.opts.system)}\n${prompt_text(call)}`),
        });
        if (holdout !== 'none') {
          expect(archived(config, 2)['holdout']).toMatchObject({ ran: true, ok: holdout === 'green' });
        } else {
          expect(archived(config, 2)['holdout']).toBeNull();
          expect(run_summary(config).comparison).toMatchObject({ holdout_trajectory: [], holdout_final: null });
        }
      } finally {
        cleanup();
      }
    }
    const [none, red, green] = outcomes.map(({ result, prompts }) => ({
      status: result.status,
      exit: exit_code_for_status(result.status),
      iterations: result.iterations_completed,
      verdict: result.final_verdict,
      // Each run's temp paths differ, so only their shape is compared.
      prompts: prompts.map((prompt) =>
        prompt.replaceAll(/volley-test-[A-Za-z0-9]+/g, '<workspace>').replaceAll(/baseline [0-9a-f]+/g, 'baseline <sha>'),
      ),
    }));
    expect(none).toMatchObject({ status: 'success', exit: 0, iterations: 2, verdict: 'approved' });
    expect(red).toEqual(none);
    expect(green).toEqual(none);
  });

  it('scores a build that crossed the cost cap, and a run that ran out of iterations, without changing either', async () => {
    const { workspace, state_dir, holdout_dir, cleanup } = places();
    try {
      const capped = test_config({
        workspace,
        state_dir,
        run_id: 'capped',
        max_cost_usd: 0.1,
        check: 'test -f src/ledger.txt',
        check_resolved: 'command',
        holdout: plant_holdout(holdout_dir),
      });
      const engine = mock_engine((call) => (call.role === 'builder' ? writes_ledger(workspace, 2) : approve_reply()));
      const result = await run(capped, engine);
      expect(result.status).toBe('cost_cap_reached');
      expect(engine.calls.map((call) => call.role)).toEqual(['builder']);
      expect(archived(capped, 1)['check']).toMatchObject({ ran: false });
      expect(archived(capped, 1)['holdout']).toMatchObject({ ran: true, ok: true, passed: PASSED_GREEN });

      const exhausted = test_config({
        workspace,
        state_dir,
        run_id: 'exhausted',
        max_iterations: 1,
        check: 'false',
        check_resolved: 'command',
        holdout: plant_holdout(holdout_dir),
      });
      const rejecting = mock_engine((call) =>
        call.role === 'builder' ? writes_ledger(workspace, 2) : reject_reply('the check is red'),
      );
      const ended = await run(exhausted, rejecting);
      expect(ended.status).toBe('budget_exhausted');
      expect(archived(exhausted, 1)['holdout']).toMatchObject({ ran: true, ok: true });
    } finally {
      cleanup();
    }
  });

  it('scores nothing when the tester ends the run before any build', async () => {
    const { workspace, state_dir, holdout_dir, cleanup } = places();
    try {
      const config = test_config({
        workspace,
        state_dir,
        tester: true,
        check: 'true',
        check_resolved: 'command',
        holdout: plant_holdout(holdout_dir),
      });
      const engine = mock_engine(() => ({ content: 'wrote nothing', cost_usd: 0 }));
      const result = await run(config, engine);
      expect(result.status).toBe('tester_passed_early');
      expect(archived(config, 1)['holdout']).toBeNull();
      expect(readdirSync(iteration_dir(config, 1))).not.toContain('holdout.log');
      expect(run_summary(config).comparison).toMatchObject({ holdout_trajectory: [], holdout_final: null });
    } finally {
      cleanup();
    }
  });

  it('keeps scoring a resumed run, from the config it recorded', async () => {
    const { workspace, state_dir, holdout_dir, cleanup } = places();
    try {
      const holdout = plant_holdout(holdout_dir);
      const config = resolve_config(
        {
          prompt: 'balance the books',
          criteria: 'they balance',
          workspace,
          state_dir,
          check: 'test -f src/ledger.txt',
          max_iterations: 1,
          holdout,
        },
        { run_id: 'resumed', env: {} },
      );
      const first = mock_engine((call) =>
        call.role === 'builder' ? writes_ledger(workspace, 1) : reject_reply('not v2 yet'),
      );
      expect((await run(config, first)).status).toBe('budget_exhausted');

      const resume = load_resume_state(workspace, 'resumed', state_dir);
      expect(resume.raw_config.holdout).toBe(holdout);
      const resumed = resolve_config(
        { ...resume.raw_config, max_iterations: 2 },
        { run_id: resume.run_id, started_at: resume.started_at, state_dir, env: {} },
      );
      expect(resumed.holdout).toBe(holdout);
      const second = mock_engine((call) => (call.role === 'builder' ? writes_ledger(workspace, 2) : approve_reply()));
      const result = await run(resumed, second, resume.state);
      expect(result.status).toBe('success');
      expect(run_summary(resumed).comparison['holdout_trajectory']).toMatchObject([
        { iteration: 1, ok: false, passed: PASSED_RED },
        { iteration: 2, ok: true, passed: PASSED_GREEN },
      ]);
    } finally {
      cleanup();
    }
  });
});
