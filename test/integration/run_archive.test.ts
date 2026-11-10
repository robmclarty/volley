/**
 * What a run's archive keeps of what was written (`changes.patch`, the
 * tester's files), and what a `--worktree` run does about pnpm 11 and the
 * linked `node_modules`. Mock engine throughout; the builder's and the
 * tester's writes are real files in a real git repository.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Tool } from 'fascicle';
import { archive_tester_files, TESTER_CAP_BYTES, TESTER_TRUNCATED_FILE } from '../../src/iteration.js';
import { run_volley } from '../../src/orchestrator.js';
import type { ResolvedConfig } from '../../src/types.js';
import { worktree_branch } from '../../src/worktree.js';
import { silent_renderer, temp_git_workspace, temp_workspace, test_config } from '../helpers/harness.js';
import { approve_reply, mock_engine, reject_reply } from '../helpers/mock_engine.js';
import type { MockCall, MockReply } from '../helpers/mock_engine.js';

const VAR = 'pnpm_config_verify_deps_before_run';
const tool_ctx = { abort: new AbortController().signal, tool_call_id: 't', step_index: 0 } as const;

function is_tester(call: MockCall): boolean {
  return typeof call.opts.system === 'string' && call.opts.system.includes('You are the tester');
}

function write(root: string, path: string, content: string): void {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), content);
}

function iteration_file(workspace: string, iteration: number, ...parts: string[]): string {
  return join(workspace, '.volley', 'iterations', String(iteration).padStart(3, '0'), ...parts);
}

function archived(workspace: string, iteration: number): Record<string, unknown> {
  return JSON.parse(readFileSync(iteration_file(workspace, iteration, 'summary.json'), 'utf8')) as Record<
    string,
    unknown
  >;
}

async function run(config: ResolvedConfig, engine: ReturnType<typeof mock_engine>) {
  return run_volley(config, { renderer: silent_renderer(), engine, install_signal_handlers: false });
}

function git_out(repo: string, args: string[]): string {
  return spawnSync('git', args, { cwd: repo, encoding: 'utf8' }).stdout ?? '';
}

describe('the iteration archive keeps what was written', () => {
  it("writes each iteration's changes.patch against the run baseline", async () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      write(workspace, 'src/a.txt', 'one\n');
      git_out(workspace, ['add', '-A']);
      git_out(workspace, ['commit', '-q', '-m', 'seed']);
      let round = 0;
      const engine = mock_engine((call) => {
        if (call.role === 'builder') {
          round += 1;
          return {
            content: 'built',
            cost_usd: 0,
            effect: () => write(workspace, round === 1 ? 'src/a.txt' : 'src/b.txt', `round ${String(round)}\n`),
          };
        }
        return round === 1 ? reject_reply('more') : approve_reply();
      });

      const result = await run(test_config({ workspace, check: 'none', check_resolved: 'none' }), engine);

      expect(result.status).toBe('success');
      const first = readFileSync(iteration_file(workspace, 1, 'changes.patch'), 'utf8');
      expect(first).toContain('-one');
      expect(first).toContain('+round 1');
      // The second is measured against the baseline too, so it holds both rounds.
      const second = readFileSync(iteration_file(workspace, 2, 'changes.patch'), 'utf8');
      expect(second).toContain('+round 1');
      expect(second).toContain('+round 2');
      expect(archived(workspace, 1)['patch_truncated']).toBe(false);
      // Run state is never the builder's work.
      expect(second).not.toContain('.volley');
    } finally {
      cleanup();
    }
  });

  it("marks a cut patch in the iteration's summary", async () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      const engine = mock_engine((call) =>
        call.role === 'builder'
          ? {
              content: 'built',
              cost_usd: 0,
              effect: () => write(workspace, 'big.txt', `${'x'.repeat(79)}\n`.repeat(10_000)),
            }
          : approve_reply(),
      );

      await run(test_config({ workspace, check: 'none', check_resolved: 'none' }), engine);

      expect(archived(workspace, 1)['patch_truncated']).toBe(true);
      const patch = readFileSync(iteration_file(workspace, 1, 'changes.patch'), 'utf8');
      expect(patch.trimEnd().split('\n').at(-1)).toContain('patch truncated at 524288 bytes');
    } finally {
      cleanup();
    }
  });

  it('writes no patch outside a git repository, and the run does not fail', async () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      const engine = mock_engine((call) =>
        call.role === 'builder'
          ? { content: 'built', cost_usd: 0, effect: () => write(workspace, 'a.txt', 'x\n') }
          : approve_reply(),
      );

      const result = await run(test_config({ workspace, check: 'none', check_resolved: 'none' }), engine);

      expect(result.status).toBe('success');
      expect(existsSync(iteration_file(workspace, 1, 'changes.patch'))).toBe(false);
      expect(archived(workspace, 1)).not.toHaveProperty('patch_truncated');
    } finally {
      cleanup();
    }
  });

  it('changes no model call and writes nothing to the workspace but the state directory', async () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      const engine = mock_engine((call) =>
        call.role === 'builder'
          ? { content: 'built', cost_usd: 0, effect: () => write(workspace, 'a.txt', 'x\n') }
          : approve_reply(),
      );
      await run(test_config({ workspace, check: 'none', check_resolved: 'none' }), engine);

      expect(engine.calls.map((call) => call.role)).toEqual(['builder', 'critic']);
      // The only paths outside the state directory are the builder's own file.
      expect(git_out(workspace, ['status', '--porcelain', '--', ':!.volley'])).toBe('?? a.txt\n');
    } finally {
      cleanup();
    }
  });

  it('keeps a copy of each file the tester wrote in iteration 1, at its path in the build root', async () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      let round = 0;
      const engine = mock_engine((call) => {
        if (is_tester(call)) {
          return {
            content: 'wrote the test',
            cost_usd: 0,
            effect: () => {
              write(workspace, 'test/ledger.test.txt', 'the books balance\n');
              write(workspace, 'test/fixtures/ledger.csv', 'a,b\n');
            },
          } satisfies MockReply;
        }
        if (call.role === 'builder') {
          round += 1;
          return {
            content: 'built',
            cost_usd: 0,
            // The build changes the tester's file afterwards; the copy is as the tester wrote it.
            effect: () => {
              write(workspace, 'src/ledger.txt', 'balanced\n');
              write(workspace, 'test/ledger.test.txt', 'edited by the build\n');
            },
          };
        }
        return round === 1 ? reject_reply('again') : approve_reply();
      });
      const config = test_config({
        workspace,
        tester: true,
        check: 'test -f test/ledger.test.txt && test -f src/ledger.txt',
        check_resolved: 'command',
      });

      const result = await run(config, engine);

      expect(result.status).toBe('success');
      expect(readFileSync(iteration_file(workspace, 1, 'tester', 'test', 'ledger.test.txt.archived'), 'utf8')).toBe(
        'the books balance\n',
      );
      expect(readFileSync(iteration_file(workspace, 1, 'tester', 'test', 'fixtures', 'ledger.csv.archived'), 'utf8')).toBe(
        'a,b\n',
      );
      // Only iteration 1 has a tester.
      expect(existsSync(iteration_file(workspace, 2, 'tester'))).toBe(false);
      expect(existsSync(join(workspace, 'tester'))).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('keeps the copies where a test runner scanning the build root cannot find them', async () => {
    // The state directory is inside the workspace (the legacy `.volley/`): a
    // runner that scans the tree must find the builder's tests and none of the
    // archive's. Vitest's default discovery reads dot-directories.
    const { workspace, cleanup } = temp_git_workspace();
    try {
      write(workspace, 'package.json', '{"type":"module"}\n');
      git_out(workspace, ['add', '-A']);
      git_out(workspace, ['commit', '-q', '-m', 'seed']);
      const engine = mock_engine((call) => {
        if (is_tester(call)) {
          return {
            content: 'wrote the test',
            cost_usd: 0,
            effect: () =>
              write(
                workspace,
                'test/a.test.mjs',
                "import { test, expect } from 'vitest';\nimport { f } from '../src/a.mjs';\ntest('f', () => expect(f()).toBe(1));\n",
              ),
          } satisfies MockReply;
        }
        if (call.role === 'builder') {
          return { content: 'built', cost_usd: 0, effect: () => write(workspace, 'src/a.mjs', 'export const f = () => 1;\n') };
        }
        return approve_reply();
      });
      const vitest = join(process.cwd(), 'node_modules', '.bin', 'vitest');
      const config = test_config({
        workspace,
        tester: true,
        check: `${vitest} run --root . --reporter=dot`,
        check_resolved: 'command',
      });

      const result = await run(config, engine);

      expect(result.status).toBe('success');
      expect(result.iterations_completed).toBe(1);
      // The copy exists, and carries a name no test glob matches.
      expect(existsSync(iteration_file(workspace, 1, 'tester', 'test', 'a.test.mjs.archived'))).toBe(true);
      expect(existsSync(iteration_file(workspace, 1, 'tester', 'test', 'a.test.mjs'))).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('caps what tester/ keeps, and says what the cap left out', () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      const config = test_config({ workspace, tester: true, check: 'none', check_resolved: 'none' });
      write(workspace, 'test/small.test.txt', 'small\n');
      write(workspace, 'test/big.csv', 'x'.repeat(TESTER_CAP_BYTES + 1));
      write(workspace, 'test/after.test.txt', 'after\n');

      const kept = archive_tester_files(config, 1, workspace, ['test/small.test.txt', 'test/big.csv', 'test/after.test.txt']);

      expect(kept).toEqual(['test/small.test.txt', 'test/after.test.txt']);
      expect(existsSync(iteration_file(workspace, 1, 'tester', 'test', 'big.csv.archived'))).toBe(false);
      const marker = readFileSync(iteration_file(workspace, 1, 'tester', TESTER_TRUNCATED_FILE), 'utf8');
      expect(marker).toContain(`${String(TESTER_CAP_BYTES)}-byte cap`);
      expect(marker).toContain('test/big.csv');
    } finally {
      cleanup();
    }
  });

  it('leaves no tester directory when the tester is off', async () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      const engine = mock_engine(() => approve_reply());
      await run(test_config({ workspace, check: 'none', check_resolved: 'none' }), engine);
      expect(existsSync(iteration_file(workspace, 1, 'tester'))).toBe(false);
    } finally {
      cleanup();
    }
  });
});

/** A workspace install, with the state file pnpm 11 reads. */
function with_install(workspace: string): void {
  write(workspace, 'node_modules/.pnpm-workspace-state-v1.json', '{}');
}

describe('a --worktree run', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** A local builder whose write_file lands in the worktree, then reads what its bash sees. */
  function builder_reporting(seen: string[]) {
    return mock_engine((call) =>
      call.role === 'builder'
        ? {
            content: 'built',
            cost_usd: 0,
            effect: async (opts) => {
              const tools = opts.tools ?? [];
              const by = (name: string): Tool | undefined => tools.find((t: Tool) => t.name === name);
              await by('write_file')?.execute({ path: 'out.txt', content: 'done\n' }, tool_ctx);
              const shown = await by('bash')?.execute({ command: `printf "[%s]" "$${VAR}"` }, tool_ctx);
              seen.push(JSON.stringify(shown));
            },
          }
        : approve_reply(),
    );
  }

  function worktree_config(workspace: string, overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
    return test_config({
      workspace,
      worktree: true,
      builder_provider: 'ollama',
      builder_model: 'qwen3-coder:30b',
      allow_unsandboxed_builder: true,
      ...overrides,
    });
  }

  it('keeps the patch after the worktree is torn down, the link left out of it, the report and the commit', async () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      with_install(workspace);
      write(workspace, '.gitignore', 'node_modules/\n');
      git_out(workspace, ['add', '-A']);
      git_out(workspace, ['commit', '-q', '-m', 'ignore']);
      const seen: string[] = [];
      const config = worktree_config(workspace, { check: 'none', check_resolved: 'none' });

      const result = await run(config, builder_reporting(seen));

      expect(result.status).toBe('success');
      const patch = readFileSync(iteration_file(workspace, 1, 'changes.patch'), 'utf8');
      expect(patch).toContain('+++ b/out.txt');
      expect(patch).not.toContain('node_modules');
      const changes = archived(workspace, 1)['changes'] as { files: Array<{ path: string }> };
      expect(changes.files.map((file) => file.path)).toEqual(['out.txt']);
      // The salvage commit holds the work and not the link.
      const tracked = git_out(workspace, ['ls-tree', '-r', '--name-only', worktree_branch(config.run_id)]);
      expect(tracked).toContain('out.txt');
      expect(tracked).not.toContain('node_modules');
      expect(result.salvaged_branch).toBe(worktree_branch(config.run_id));
    } finally {
      cleanup();
    }
  });

  it("turns pnpm's dependency verification off for the check and the builder's shell when the install is linked", async () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      with_install(workspace);
      vi.stubEnv(VAR, undefined);
      const seen: string[] = [];
      const config = worktree_config(workspace, {
        check: `test "$${VAR}" = false`,
        check_resolved: 'command',
      });

      const result = await run(config, builder_reporting(seen));

      expect(result.status).toBe('success');
      expect(seen.join('')).toContain('[false]');
    } finally {
      cleanup();
    }
  });

  it('sets nothing when the workspace has no install to link', async () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      vi.stubEnv(VAR, undefined);
      const seen: string[] = [];
      const config = worktree_config(workspace, { check: `test -z "$${VAR}"`, check_resolved: 'command' });

      const result = await run(config, builder_reporting(seen));

      expect(result.status).toBe('success');
      expect(seen.join('')).toContain('[]');
    } finally {
      cleanup();
    }
  });

  it('gives a claude_cli builder the variable only when the install is linked, the arm otherwise as it was', async () => {
    const claude_call = async (install: boolean) => {
      const { workspace, cleanup } = temp_git_workspace();
      try {
        if (install) with_install(workspace);
        const engine = mock_engine((call) =>
          call.role === 'builder' ? { content: 'built', cost_usd: 0 } : approve_reply(),
        );
        await run(test_config({ workspace, worktree: true, check: 'none', check_resolved: 'none' }), engine);
        return engine.calls.find((call) => call.role === 'builder')?.opts.provider_options as {
          claude_cli: Record<string, unknown>;
        };
      } finally {
        cleanup();
      }
    };

    const linked = await claude_call(true);
    const unlinked = await claude_call(false);

    expect(linked.claude_cli['env']).toEqual({ [VAR]: 'false' });
    expect(unlinked.claude_cli).not.toHaveProperty('env');
    // Everything else on the arm is identical.
    const { env: _env, ...rest } = linked.claude_cli;
    expect(rest).toEqual(unlinked.claude_cli);
  });
});
