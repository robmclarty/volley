import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import type { Tool } from 'fascicle';
import { run_volley } from '../../src/orchestrator.js';
import { create_renderer } from '../../src/render/renderer.js';
import { create_worktree, reset_worktree, teardown_worktree, worktree_branch, worktree_path } from '../../src/worktree.js';
import { git_checkpoint } from '../../src/workspace.js';
import { error_kind } from '../../src/types.js';
import { silent_renderer, temp_git_workspace, temp_workspace, test_config } from '../helpers/harness.js';
import { approve_reply, mock_engine, reject_reply } from '../helpers/mock_engine.js';

const ctx = {
  abort: new AbortController().signal,
  tool_call_id: 't',
  step_index: 0,
} as const;

function branch_exists(repo: string, branch: string): boolean {
  return spawnSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: repo })
    .status === 0;
}

function git_porcelain(repo: string): string {
  return spawnSync('git', ['-C', repo, 'status', '--porcelain'], { encoding: 'utf8' }).stdout ?? '';
}

function commit_count(repo: string): number {
  return Number((spawnSync('git', ['rev-list', '--count', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout ?? '0').trim());
}

function tracked_at_head(repo: string): string {
  return spawnSync('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout ?? '';
}

function head_subject(repo: string): string {
  return (spawnSync('git', ['log', '-1', '--format=%s'], { cwd: repo, encoding: 'utf8' }).stdout ?? '').trim();
}

function show(repo: string, ref: string): string {
  return spawnSync('git', ['show', ref], { cwd: repo, encoding: 'utf8' }).stdout ?? '';
}

function run_summary(workspace: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(join(workspace, '.volley', 'summary.json'), 'utf8'),
  ) as Record<string, unknown>;
}

/** A local-builder config whose write_file tool lands in the worktree. Overrides
 * pick the fate: `git_checkpoints` integrates, `discard_worktree` throws the
 * work away, neither salvages it onto the run branch. */
function worktree_config(workspace: string, overrides: Record<string, unknown> = {}) {
  return test_config({
    workspace,
    worktree: true,
    builder_provider: 'ollama',
    builder_model: 'qwen3-coder:30b',
    allow_unsandboxed_builder: true,
    check: 'none',
    check_resolved: 'none',
    ...overrides,
  });
}

/** The `--worktree --git` integrate path. */
function worktree_git_config(workspace: string, overrides: Record<string, unknown> = {}) {
  return worktree_config(workspace, { git_checkpoints: true, ...overrides });
}

/** A builder that writes `out.txt` into its containment root (the worktree). */
function writing_builder() {
  return mock_engine((call) =>
    call.role === 'builder'
      ? {
          content: 'built',
          cost_usd: 0,
          effect: async (opts) => {
            const write = opts.tools?.find((t: Tool) => t.name === 'write_file');
            await write?.execute({ path: 'out.txt', content: 'done' }, ctx);
          },
        }
      : approve_reply(),
  );
}

describe('orchestrator worktree lifecycle (config.worktree)', () => {
  it('wraps the builder loop in a per-run worktree and tears it down after', async () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      const config = test_config({ workspace, worktree: true, check: 'none', check_resolved: 'none' });
      let worktree_present_during_build = false;
      const engine = mock_engine((call) =>
        call.role === 'builder'
          ? {
              content: 'built',
              cost_usd: 0.1,
              // The worktree exists around the builder phase.
              effect: () => {
                worktree_present_during_build = existsSync(worktree_path(workspace));
              },
            }
          : approve_reply(),
      );

      const result = await run_volley(config, {
        renderer: silent_renderer(),
        engine,
        install_signal_handlers: false,
      });

      expect(result.status).toBe('success');
      expect(worktree_present_during_build).toBe(true);
      // Torn down when the run ended.
      expect(existsSync(worktree_path(workspace))).toBe(false);
      expect(branch_exists(workspace, worktree_branch(config.run_id))).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('re-points the builder containment root into the worktree so git -C <worktree> shows the diff', async () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      // A local builder brings volley's own tool surface; --worktree moves its
      // containment root to the worktree, so a write through the tool lands
      // there — not in the workspace.
      const config = test_config({
        workspace,
        worktree: true,
        builder_provider: 'ollama',
        builder_model: 'qwen3-coder:30b',
        allow_unsandboxed_builder: true,
        check: 'none',
        check_resolved: 'none',
      });
      let wrote_into_worktree = false;
      let absent_from_workspace = false;
      let worktree_diff = '';
      let workspace_diff = '';
      const engine = mock_engine((call) =>
        call.role === 'builder'
          ? {
              content: 'built',
              cost_usd: 0,
              // Stand in for the real tool loop by driving the supplied
              // write_file tool, which resolves through contain(build_root).
              effect: async (opts) => {
                const write = opts.tools?.find((t: Tool) => t.name === 'write_file');
                await write?.execute({ path: 'out.txt', content: 'done' }, ctx);
                const wt = worktree_path(workspace);
                wrote_into_worktree = existsSync(join(wt, 'out.txt'));
                absent_from_workspace = !existsSync(join(workspace, 'out.txt'));
                worktree_diff = git_porcelain(wt);
                workspace_diff = git_porcelain(workspace);
              },
            }
          : approve_reply(),
      );

      const result = await run_volley(config, {
        renderer: silent_renderer(),
        engine,
        install_signal_handlers: false,
      });

      expect(result.status).toBe('success');
      // The build landed in the worktree, not the workspace.
      expect(wrote_into_worktree).toBe(true);
      expect(absent_from_workspace).toBe(true);
      // `git -C <worktree>` sees the new file; the workspace tree stays clean.
      expect(worktree_diff).toContain('out.txt');
      expect(workspace_diff).not.toContain('out.txt');
    } finally {
      cleanup();
    }
  });

  it('leaves the default path untouched: no worktree, no branch', async () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      const config = test_config({ workspace, check: 'none', check_resolved: 'none' });
      const engine = mock_engine((call) =>
        call.role === 'builder'
          ? { content: 'built', cost_usd: 0.1, effect: () => writeFileSync(join(workspace, 'out.txt'), 'done') }
          : approve_reply(),
      );

      const result = await run_volley(config, {
        renderer: silent_renderer(),
        engine,
        install_signal_handlers: false,
      });

      expect(result.status).toBe('success');
      expect(existsSync(worktree_path(workspace))).toBe(false);
      expect(branch_exists(workspace, worktree_branch(config.run_id))).toBe(false);
    } finally {
      cleanup();
    }
  });
});

describe('check at the build root', () => {
  it('gates the check on the worktree tree, not the workspace', async () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      // The builder writes out.txt into its containment root (the worktree);
      // the command check only passes where that file exists, so a green run
      // proves the check executed at the build root — not the workspace,
      // which stays clean.
      const config = test_config({
        workspace,
        worktree: true,
        builder_provider: 'ollama',
        builder_model: 'qwen3-coder:30b',
        allow_unsandboxed_builder: true,
        check: 'test -f out.txt',
        check_resolved: 'command',
      });
      const result = await run_volley(config, {
        renderer: silent_renderer(),
        engine: writing_builder(),
        install_signal_handlers: false,
      });
      expect(result.status).toBe('success');
      expect(existsSync(join(workspace, 'out.txt'))).toBe(false);
    } finally {
      cleanup();
    }
  });
});

describe('worktree-branch checkpoints + integration', () => {
  it('checkpoints on the worktree branch and squash-integrates onto the workspace branch on success', async () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      const config = worktree_git_config(workspace);
      const engine = writing_builder();

      const before = commit_count(workspace); // 1 (root)
      const result = await run_volley(config, {
        renderer: silent_renderer(),
        engine,
        install_signal_handlers: false,
      });

      expect(result.status).toBe('success');
      // The raw per-phase checkpoints landed on the (now-discarded) phase branch,
      // not the workspace branch: the workspace branch gained exactly one commit
      // — the squash integration — carrying the builder's effect.
      expect(commit_count(workspace)).toBe(before + 1);
      expect(head_subject(workspace)).toContain('integrate worktree (squash)');
      expect(tracked_at_head(workspace)).toContain('out.txt');
      // Phase branch discarded wholesale; worktree gone; the squash left nothing
      // staged (untracked `.volley/` is expected — the test repo has no
      // .gitignore; the real workspace ignores it).
      expect(branch_exists(workspace, worktree_branch(config.run_id))).toBe(false);
      expect(existsSync(worktree_path(workspace))).toBe(false);
      const pending = git_porcelain(workspace)
        .split('\n')
        .filter((l) => l.trim().length > 0 && !l.startsWith('??'));
      expect(pending).toEqual([]);
    } finally {
      cleanup();
    }
  });

  it('abandons a non-success run: nothing integrated, the branch discarded wholesale', async () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      const config = worktree_git_config(workspace, { max_iterations: 1 });
      // A builder that writes, but a critic that never approves: the run
      // exhausts its budget without converging (an abandoned phase).
      const engine = mock_engine((call) =>
        call.role === 'builder'
          ? {
              content: 'built',
              cost_usd: 0,
              effect: async (opts) => {
                const write = opts.tools?.find((t: Tool) => t.name === 'write_file');
                await write?.execute({ path: 'out.txt', content: 'done' }, ctx);
              },
            }
          : reject_reply('needs work', ['unmet']),
      );

      const before = commit_count(workspace);
      const result = await run_volley(config, {
        renderer: silent_renderer(),
        engine,
        install_signal_handlers: false,
      });

      expect(result.status).toBe('budget_exhausted');
      // No integration: the workspace branch is untouched and the effect never
      // reached it; the phase branch (with its raw checkpoints) is gone.
      expect(commit_count(workspace)).toBe(before);
      expect(tracked_at_head(workspace)).not.toContain('out.txt');
      expect(branch_exists(workspace, worktree_branch(config.run_id))).toBe(false);
      expect(existsSync(worktree_path(workspace))).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('still guards: git_checkpoint refuses a build root that is not a git repository', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      let caught: unknown;
      try {
        git_checkpoint(workspace, 'no repo here');
      } catch (err) {
        caught = err;
      }
      expect(error_kind(caught)).toBe('config_error');
    } finally {
      cleanup();
    }
  });
});

/** Take away every git identity a commit in `workspace` could use, as in the
 * sandbox image: no repo or global config, no system config, and no guessing
 * one from the machine. Returns the undo. */
function without_git_identity(workspace: string): () => void {
  for (const key of ['user.name', 'user.email']) {
    spawnSync('git', ['config', '--unset', key], { cwd: workspace });
  }
  const global = join(workspace, '..', `${String(process.pid)}-no-identity.gitconfig`);
  writeFileSync(global, '[user]\n\tuseConfigOnly = true\n');
  vi.stubEnv('GIT_CONFIG_GLOBAL', global);
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  return () => {
    vi.unstubAllEnvs();
    rmSync(global, { force: true });
  };
}

/** The author of `ref`'s commit, as `name <email>`. */
function author(repo: string, ref: string): string {
  return spawnSync('git', ['log', '-1', '--format=%an <%ae>', ref], { cwd: repo, encoding: 'utf8' }).stdout.trim();
}

describe('commits with no git identity, as in the sandbox image', () => {
  it('salvages a converged run onto its branch under volley as the author', async () => {
    const { workspace, cleanup } = temp_git_workspace();
    const restore = without_git_identity(workspace);
    try {
      // The bare commit volley's salvage made before: git refuses it.
      const bare = spawnSync('git', ['commit', '--allow-empty', '-m', 'x'], { cwd: workspace, encoding: 'utf8' });
      expect(bare.status).not.toBe(0);

      const config = worktree_config(workspace);
      const branch = worktree_branch(config.run_id);
      const result = await run_volley(config, {
        renderer: silent_renderer(),
        engine: writing_builder(),
        install_signal_handlers: false,
      });
      expect(result.salvaged_branch).toBe(branch);
      expect(show(workspace, `${branch}:out.txt`)).toBe('done');
      expect(author(workspace, branch)).toBe('volley <volley@volley.invalid>');
      expect(existsSync(worktree_path(workspace))).toBe(false);
    } finally {
      restore();
      cleanup();
    }
  });

  it('checkpoints and integrates a --git run under volley as the author', async () => {
    const { workspace, cleanup } = temp_git_workspace();
    const restore = without_git_identity(workspace);
    try {
      const result = await run_volley(worktree_git_config(workspace), {
        renderer: silent_renderer(),
        engine: writing_builder(),
        install_signal_handlers: false,
      });
      expect(result.status).toBe('success');
      expect(readFileSync(join(workspace, 'out.txt'), 'utf8')).toBe('done');
      expect(author(workspace, 'HEAD')).toBe('volley <volley@volley.invalid>');
    } finally {
      restore();
      cleanup();
    }
  });

  it("keeps an identity the repo has, rather than putting volley's in its place", () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      writeFileSync(join(workspace, 'a.txt'), 'a');
      git_checkpoint(workspace, 'checkpoint');
      expect(author(workspace, 'HEAD')).toBe('Volley Test <test@volley.local>');
    } finally {
      cleanup();
    }
  });
});

describe('unintegrated success: salvage, not force-delete', () => {
  it('salvages a converged --worktree run that had no --git to integrate it', async () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      // The defect this covers: with `--worktree` and no `--git`, a fully green
      // run used to end in `branch -D` + `worktree remove --force` — the
      // builder's work deleted, the workspace untouched, nothing said.
      const config = worktree_config(workspace);
      const branch = worktree_branch(config.run_id);

      const before = commit_count(workspace);
      const result = await run_volley(config, {
        renderer: silent_renderer(),
        engine: writing_builder(),
        install_signal_handlers: false,
      });

      expect(result.status).toBe('success');
      // The work survives on the run branch, named in the result and on disk.
      expect(result.salvaged_branch).toBe(branch);
      expect(run_summary(workspace)['salvaged_branch']).toBe(branch);
      expect(branch_exists(workspace, branch)).toBe(true);
      expect(show(workspace, `${branch}:out.txt`)).toBe('done');
      // The workspace is exactly as it was: no commit, no file, no checkout.
      expect(commit_count(workspace)).toBe(before);
      expect(tracked_at_head(workspace)).not.toContain('out.txt');
      expect(existsSync(join(workspace, 'out.txt'))).toBe(false);
      expect(existsSync(worktree_path(workspace))).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('warns at run start too, then names the branch to recover when the run ends', async () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      const lines: string[] = [];
      const renderer = create_renderer({
        mode: 'quiet',
        show_thinking: false,
        color: false,
        max_cost_usd: null,
        write: (text) => lines.push(text),
      });
      const config = worktree_config(workspace);

      const result = await run_volley(config, {
        renderer,
        engine: writing_builder(),
        install_signal_handlers: false,
      });

      expect(result.status).toBe('success');
      const output = lines.join('');
      // Predicted before any spend, reported concretely after teardown — a run
      // started without `--dry-run` still hears both halves.
      expect(output).toContain('will NOT be integrated');
      expect(output).toContain(`git switch ${worktree_branch(config.run_id)}`);
      expect(output.indexOf('will NOT be integrated')).toBeLessThan(
        output.indexOf('git switch'),
      );
    } finally {
      cleanup();
    }
  });

  it('discards cleanly in the sweep’s throw-away mode (--discard-worktree)', async () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      // What `volley matrix` resolves per seat: isolate the effects, keep
      // the verdict. A sweep must leave neither a branch nor a commit per seat.
      const config = worktree_config(workspace, { discard_worktree: true });

      const before = commit_count(workspace);
      const result = await run_volley(config, {
        renderer: silent_renderer(),
        engine: writing_builder(),
        install_signal_handlers: false,
      });

      expect(result.status).toBe('success');
      expect(result.salvaged_branch).toBeNull();
      expect(run_summary(workspace)['salvaged_branch']).toBeNull();
      expect(branch_exists(workspace, worktree_branch(config.run_id))).toBe(false);
      expect(existsSync(worktree_path(workspace))).toBe(false);
      expect(commit_count(workspace)).toBe(before);
      expect(tracked_at_head(workspace)).not.toContain('out.txt');
    } finally {
      cleanup();
    }
  });

  it('still discards a non-converged --worktree run: only a green run is worth saving', async () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      const config = worktree_config(workspace, { max_iterations: 1 });
      // A builder that writes, a critic that never approves: an abandoned phase.
      const engine = mock_engine((call) =>
        call.role === 'builder'
          ? {
              content: 'built',
              cost_usd: 0,
              effect: async (opts) => {
                const write = opts.tools?.find((t: Tool) => t.name === 'write_file');
                await write?.execute({ path: 'out.txt', content: 'done' }, ctx);
              },
            }
          : reject_reply('needs work', ['unmet']),
      );

      const result = await run_volley(config, {
        renderer: silent_renderer(),
        engine,
        install_signal_handlers: false,
      });

      expect(result.status).toBe('budget_exhausted');
      expect(result.salvaged_branch).toBeNull();
      expect(branch_exists(workspace, worktree_branch(config.run_id))).toBe(false);
      expect(existsSync(worktree_path(workspace))).toBe(false);
    } finally {
      cleanup();
    }
  });
});

describe("a workspace package's node_modules under --worktree (D71 (worktree-links-workspace-modules))", () => {
  /** A pnpm-shaped workspace: a root install, two packages with an install
   * of their own, one package with none, all committed but the installs. */
  function monorepo(packages: { with: string[]; without: string[] }) {
    const made = temp_git_workspace();
    const ws = made.workspace;
    const put = (path: string, text: string): void => {
      mkdirSync(dirname(join(ws, path)), { recursive: true });
      writeFileSync(join(ws, path), text);
    };
    put('.gitignore', 'node_modules\n');
    put('package.json', '{"name":"root"}\n');
    put('node_modules/root-dep/index.js', 'root\n');
    for (const pkg of [...packages.with, ...packages.without]) put(`${pkg}/package.json`, `{"name":"${pkg}"}\n`);
    for (const pkg of packages.with) put(`${pkg}/node_modules/dep/index.js`, `${pkg}\n`);
    spawnSync('git', ['add', '-A'], { cwd: ws });
    spawnSync('git', ['commit', '-q', '-m', 'seed'], { cwd: ws });
    return made;
  }

  function is_link(path: string): boolean {
    try {
      return lstatSync(path).isSymbolicLink();
    } catch {
      return false;
    }
  }

  it("links each package's own node_modules at the same path, leaves a package with none alone, and teardown removes the links and nothing they point at", () => {
    const made = monorepo({ with: ['examples/a', 'packages/core'], without: ['examples/b'] });
    try {
      const said: string[] = [];
      const warned: string[] = [];
      const handle = create_worktree({
        workspace: made.workspace,
        branch: 'volley/pkg-links',
        log: (message) => void said.push(message),
        warn: (message) => void warned.push(message),
      });
      for (const pkg of ['examples/a', 'packages/core']) {
        const link = join(handle.path, pkg, 'node_modules');
        expect(is_link(link)).toBe(true);
        expect(realpathSync(link)).toBe(realpathSync(join(made.workspace, pkg, 'node_modules')));
        expect(readFileSync(join(link, 'dep/index.js'), 'utf8')).toBe(`${pkg}\n`);
      }
      expect(existsSync(join(handle.path, 'examples/b/node_modules'))).toBe(false);
      // The root is linked as it always was.
      expect(is_link(join(handle.path, 'node_modules'))).toBe(true);
      expect(said).toContain('worktree: linked node_modules for 2 workspace package(s): examples/a, packages/core');
      expect(warned).toEqual([]);

      // A reset keeps the links, and a salvage leaves them out of its commit.
      writeFileSync(join(handle.path, 'built.txt'), 'built\n');
      const outcome = teardown_worktree({ workspace: made.workspace, branch: handle.branch, salvage: true });
      expect(outcome.salvaged_branch).toBe(handle.branch);
      const committed = spawnSync('git', ['ls-tree', '-r', '--name-only', handle.branch], {
        cwd: made.workspace,
        encoding: 'utf8',
      }).stdout;
      expect(committed).toContain('built.txt');
      expect(committed).not.toContain('node_modules');

      // Teardown took the links and the checkout, and left every install they pointed at.
      expect(existsSync(handle.path)).toBe(false);
      for (const pkg of ['examples/a', 'packages/core']) {
        expect(readFileSync(join(made.workspace, pkg, 'node_modules/dep/index.js'), 'utf8')).toBe(`${pkg}\n`);
      }
      expect(readFileSync(join(made.workspace, 'node_modules/root-dep/index.js'), 'utf8')).toBe('root\n');
    } finally {
      made.cleanup();
    }
  });

  it("keeps the package links through a reset to the seed", () => {
    const made = monorepo({ with: ['examples/a'], without: [] });
    try {
      const handle = create_worktree({ workspace: made.workspace, branch: 'volley/pkg-reset' });
      const seed = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: handle.path, encoding: 'utf8' }).stdout.trim();
      writeFileSync(join(handle.path, 'examples/a/left.txt'), 'left\n');
      reset_worktree({ workspace: made.workspace, branch: handle.branch, seed });
      expect(existsSync(join(handle.path, 'examples/a/left.txt'))).toBe(false);
      expect(is_link(join(handle.path, 'examples/a/node_modules'))).toBe(true);
      teardown_worktree({ workspace: made.workspace, branch: handle.branch });
      expect(existsSync(join(made.workspace, 'examples/a/node_modules/dep/index.js'))).toBe(true);
    } finally {
      made.cleanup();
    }
  });

  it("names a package whose node_modules can't be linked in a warning, and links the rest", () => {
    const made = monorepo({ with: ['examples/a', 'examples/c'], without: [] });
    try {
      // examples/c is in the workspace but not in the commit the worktree is
      // made from, so there is no directory there to link into.
      spawnSync('git', ['rm', '-q', '--cached', 'examples/c/package.json'], { cwd: made.workspace });
      spawnSync('git', ['commit', '-q', '-m', 'drop c'], { cwd: made.workspace });
      const base = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: made.workspace, encoding: 'utf8' }).stdout.trim();
      spawnSync('git', ['add', 'examples/c/package.json'], { cwd: made.workspace });
      spawnSync('git', ['commit', '-q', '-m', 'c again'], { cwd: made.workspace });
      const warned: string[] = [];
      const handle = create_worktree({
        workspace: made.workspace,
        branch: 'volley/pkg-warn',
        base,
        warn: (message) => void warned.push(message),
      });
      expect(is_link(join(handle.path, 'examples/a/node_modules'))).toBe(true);
      expect(warned).toHaveLength(1);
      expect(warned[0]).toContain('worktree: could not link examples/c/node_modules');
      teardown_worktree({ workspace: made.workspace, branch: handle.branch });
    } finally {
      made.cleanup();
    }
  });

  it('links a workspace with only a root node_modules as today, and nothing else', () => {
    const made = monorepo({ with: [], without: ['examples/b'] });
    try {
      const said: string[] = [];
      const handle = create_worktree({ workspace: made.workspace, branch: 'volley/root-only', log: (m) => void said.push(m) });
      expect(is_link(join(handle.path, 'node_modules'))).toBe(true);
      expect(existsSync(join(handle.path, 'examples/b/node_modules'))).toBe(false);
      expect(said.filter((line) => line.startsWith('worktree: linked'))).toEqual([
        expect.stringMatching(/^worktree: linked node_modules from /),
      ]);
      teardown_worktree({ workspace: made.workspace, branch: handle.branch });
    } finally {
      made.cleanup();
    }
  });
});
