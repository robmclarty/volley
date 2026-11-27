import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import type { Tool } from 'fascicle';
import { run_volley } from '../../src/orchestrator.js';
import { create_renderer } from '../../src/render/renderer.js';
import {
  create_worktree,
  linked_modules,
  linked_modules_env,
  reset_worktree,
  teardown_worktree,
  worktree_branch,
  worktree_path,
} from '../../src/worktree.js';
import { git_checkpoint } from '../../src/workspace.js';
import { collect_changes, collect_patch } from '../../src/changes.js';
import { with_seed_checkout } from '../../src/contract/run.js';
import { link_seed_modules } from '../../src/phases.js';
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
  /** A pnpm-shaped workspace: a root install with a store, packages with an
   * install of their own (a store link, a link to the root package, a scoped
   * link to another package, a `.bin` of shims, a real directory and a
   * scratch directory), and packages with none; all committed but the
   * installs, which `ignore` says how the repo ignores, if it does. */
  function monorepo(packages: { with: string[]; without: string[] }, ignore: string | null = 'node_modules\n') {
    const made = temp_git_workspace();
    const ws = made.workspace;
    const put = (path: string, text: string): void => {
      mkdirSync(dirname(join(ws, path)), { recursive: true });
      writeFileSync(join(ws, path), text);
    };
    const link = (target: string, path: string): void => {
      mkdirSync(dirname(join(ws, path)), { recursive: true });
      symlinkSync(target, join(ws, path));
    };
    if (ignore !== null) put('.gitignore', ignore);
    put('package.json', '{"name":"root"}\n');
    put('index.js', 'workspace\n');
    put('shared/package.json', '{"name":"@ws/shared"}\n');
    put('shared/index.js', 'shared\n');
    put('node_modules/root-dep/index.js', 'root\n');
    put('node_modules/.pnpm/dep@1.0.0/node_modules/dep/index.js', 'store\n');
    put('node_modules/.pnpm/types-dep@1.0.0/node_modules/@types/dep/index.d.ts', 'types\n');
    for (const pkg of [...packages.with, ...packages.without]) put(`${pkg}/package.json`, `{"name":"${pkg}"}\n`);
    for (const pkg of packages.with) {
      const up = pkg.split('/').map(() => '..').join('/');
      const modules = `${pkg}/node_modules`;
      link(`${up}/../node_modules/.pnpm/dep@1.0.0/node_modules/dep`, `${modules}/dep`);
      link(`${up}/..`, `${modules}/root`);
      link(`${up}/../../shared`, `${modules}/@ws/shared`);
      link(`${up}/../../node_modules/.pnpm/types-dep@1.0.0/node_modules/@types/dep`, `${modules}/@types/dep`);
      put(`${modules}/.bin/dep`, '#!/bin/sh\nbasedir=$(dirname "$0")\ncat "$basedir/../../../../node_modules/root-dep/index.js"\n');
      chmodSync(join(ws, modules, '.bin/dep'), 0o755);
      put(`${modules}/own/index.js`, `${pkg}\n`);
      put(`${modules}/.vite-temp/scratch.txt`, 'scratch\n');
    }
    spawnSync('git', ['add', '-A', '--', '.', ':(exclude,glob)**/node_modules/**'], { cwd: ws });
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

  function is_real_dir(path: string): boolean {
    return !is_link(path) && lstatSync(path).isDirectory();
  }

  function committed_on(repo: string, branch: string): string {
    return spawnSync('git', ['ls-tree', '-r', '--name-only', branch], { cwd: repo, encoding: 'utf8' }).stdout;
  }

  it("mirrors each package's own node_modules as a real directory, leaves a package with none alone, and teardown removes the mirrors and nothing they point at", () => {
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
      const workspace = realpathSync(made.workspace);
      const worktree = realpathSync(handle.path);
      for (const pkg of ['examples/a', 'packages/core']) {
        const mirror = join(handle.path, pkg, 'node_modules');
        expect(is_real_dir(mirror)).toBe(true);

        // A workspace package resolves inside the worktree, not the workspace.
        expect(is_link(join(mirror, 'root'))).toBe(true);
        expect(readlinkSync(join(mirror, 'root'))).toBe('../../..');
        expect(realpathSync(join(mirror, 'root'))).toBe(worktree);
        expect(is_real_dir(join(mirror, '@ws'))).toBe(true);
        expect(realpathSync(join(mirror, '@ws/shared'))).toBe(join(worktree, 'shared'));

        // A store entry resolves to the workspace's install, scoped or not.
        expect(readlinkSync(join(mirror, 'dep'))).toBe(join(workspace, 'node_modules/.pnpm/dep@1.0.0/node_modules/dep'));
        expect(readFileSync(join(mirror, 'dep/index.js'), 'utf8')).toBe('store\n');
        expect(realpathSync(join(mirror, '@types/dep'))).toBe(
          join(workspace, 'node_modules/.pnpm/types-dep@1.0.0/node_modules/@types/dep'),
        );

        // `.bin` is a real directory of copied shims, which run through the
        // worktree's root link.
        expect(is_real_dir(join(mirror, '.bin'))).toBe(true);
        expect(is_link(join(mirror, '.bin/dep'))).toBe(false);
        expect(spawnSync(join(mirror, '.bin/dep'), [], { encoding: 'utf8' }).stdout).toBe('root\n');

        // A real directory is linked to whole, and tool scratch is left out.
        expect(realpathSync(join(mirror, 'own'))).toBe(join(workspace, pkg, 'node_modules/own'));
        expect(readdirSync(mirror).toSorted()).toEqual(['.bin', '@types', '@ws', 'dep', 'own', 'root']);
      }
      // What the build writes is what a package sees through its link.
      writeFileSync(join(handle.path, 'index.js'), 'built\n');
      expect(readFileSync(join(handle.path, 'examples/a/node_modules/root/index.js'), 'utf8')).toBe('built\n');

      expect(existsSync(join(handle.path, 'examples/b/node_modules'))).toBe(false);
      // The root's is a mirror too, one link per entry.
      expect(is_real_dir(join(handle.path, 'node_modules'))).toBe(true);
      expect(is_link(join(handle.path, 'node_modules/root-dep'))).toBe(true);
      expect(said).toContain('worktree: mirrored node_modules for 2 workspace package(s): examples/a, packages/core');
      expect(warned).toEqual([]);

      // A salvage leaves the mirrors out of its commit.
      writeFileSync(join(handle.path, 'built.txt'), 'built\n');
      const outcome = teardown_worktree({ workspace: made.workspace, branch: handle.branch, salvage: true });
      expect(outcome.salvaged_branch).toBe(handle.branch);
      const committed = committed_on(made.workspace, handle.branch);
      expect(committed).toContain('built.txt');
      expect(committed).not.toContain('node_modules');

      // Teardown took the mirrors and the checkout, and left every install they pointed at.
      expect(existsSync(handle.path)).toBe(false);
      for (const pkg of ['examples/a', 'packages/core']) {
        const modules = join(made.workspace, pkg, 'node_modules');
        expect(readFileSync(join(modules, 'own/index.js'), 'utf8')).toBe(`${pkg}\n`);
        expect(readFileSync(join(modules, '.bin/dep'), 'utf8')).toContain('basedir');
        expect(readFileSync(join(modules, '.vite-temp/scratch.txt'), 'utf8')).toBe('scratch\n');
        expect(readFileSync(join(modules, 'dep/index.js'), 'utf8')).toBe('store\n');
        expect(realpathSync(join(modules, 'root'))).toBe(workspace);
      }
      expect(readFileSync(join(made.workspace, 'node_modules/root-dep/index.js'), 'utf8')).toBe('root\n');
      expect(readFileSync(join(made.workspace, 'index.js'), 'utf8')).toBe('workspace\n');
    } finally {
      made.cleanup();
    }
  });

  it('makes each mirror again on a reset to the seed, as it was, whatever the build did to it', () => {
    for (const ignore of ['node_modules/\n', null]) {
      const made = monorepo({ with: ['examples/a', 'packages/core'], without: [] }, ignore);
      try {
        const handle = create_worktree({ workspace: made.workspace, branch: 'volley/pkg-reset' });
        const seed = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: handle.path, encoding: 'utf8' }).stdout.trim();
        const mirror = join(handle.path, 'examples/a/node_modules');
        const before = readdirSync(mirror).toSorted();
        writeFileSync(join(handle.path, 'examples/a/left.txt'), 'left\n');
        // The build plants a module, swaps the link to the root package for a
        // stub, rewrites a shim, and deletes another package's mirror whole.
        mkdirSync(join(mirror, 'stub'));
        writeFileSync(join(mirror, 'stub/index.js'), 'planted\n');
        rmSync(join(mirror, 'root'));
        mkdirSync(join(mirror, 'root'));
        writeFileSync(join(mirror, 'root/index.js'), 'fake\n');
        writeFileSync(join(mirror, '.bin/dep'), '#!/bin/sh\nexit 0\n');
        rmSync(join(handle.path, 'packages/core/node_modules'), { recursive: true });
        rmSync(join(handle.path, 'node_modules'), { recursive: true });

        reset_worktree({ workspace: made.workspace, branch: handle.branch, seed });

        expect(existsSync(join(handle.path, 'examples/a/left.txt'))).toBe(false);
        for (const pkg of ['examples/a', 'packages/core']) {
          const again = join(handle.path, pkg, 'node_modules');
          expect(is_real_dir(again)).toBe(true);
          expect(readdirSync(again).toSorted()).toEqual(before);
          expect(readlinkSync(join(again, 'root'))).toBe('../../..');
          expect(readdirSync(join(again, '.bin'))).toEqual(['dep']);
          expect(spawnSync(join(again, '.bin/dep'), [], { encoding: 'utf8' }).stdout).toBe('root\n');
          expect(readdirSync(join(again, '@ws'))).toEqual(['shared']);
          expect(readFileSync(join(again, 'dep/index.js'), 'utf8')).toBe('store\n');
        }
        expect(is_real_dir(join(handle.path, 'node_modules'))).toBe(true);
        expect(readFileSync(join(handle.path, 'node_modules/root-dep/index.js'), 'utf8')).toBe('root\n');
        // The mirrors made again are the ones left out of a commit.
        writeFileSync(join(handle.path, 'built.txt'), 'built\n');
        git_checkpoint(handle.path, 'volley: checkpoint');
        expect(committed_on(made.workspace, handle.branch)).toContain('built.txt');
        expect(committed_on(made.workspace, handle.branch)).not.toContain('node_modules');
        teardown_worktree({ workspace: made.workspace, branch: handle.branch });
        expect(existsSync(join(made.workspace, 'examples/a/node_modules/own/index.js'))).toBe(true);
        expect(readFileSync(join(made.workspace, 'examples/a/node_modules/.bin/dep'), 'utf8')).toContain('basedir');
      } finally {
        made.cleanup();
      }
    }
  });

  it("keeps a mirror out of the change report and a --git checkpoint where the build moved its package, in a repo with no ignore rule", () => {
    const made = monorepo({ with: ['examples/a'], without: [] }, null);
    try {
      const handle = create_worktree({ workspace: made.workspace, branch: 'volley/pkg-moved' });
      const seed = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: handle.path, encoding: 'utf8' }).stdout.trim();
      renameSync(join(handle.path, 'examples/a'), join(handle.path, 'examples/z'));

      const options = { root: handle.path, baseline: seed, gate_patterns: [] };
      expect(collect_changes(options)?.files.map((file) => `${file.path}:${file.status}`)).toEqual([
        'examples/a/package.json:deleted',
        'examples/z/package.json:added',
      ]);
      expect(collect_patch(options)?.text.toString() ?? '').not.toContain('node_modules');

      git_checkpoint(handle.path, 'volley: checkpoint');
      const committed = committed_on(made.workspace, handle.branch);
      expect(committed).toContain('examples/z/package.json');
      expect(committed).not.toContain('node_modules');
      // Still left out once the moved package is tracked.
      expect(collect_changes(options)?.files.some((file) => file.path.includes('node_modules'))).toBe(false);

      // A directory the build made where the mirror was is the build's own.
      mkdirSync(join(handle.path, 'examples/a/node_modules/stub'), { recursive: true });
      writeFileSync(join(handle.path, 'examples/a/node_modules/stub/index.js'), 'planted\n');
      expect(collect_changes(options)?.files.map((file) => file.path)).toContain('examples/a/node_modules/stub/index.js');

      reset_worktree({ workspace: made.workspace, branch: handle.branch, seed });
      expect(existsSync(join(handle.path, 'examples/z'))).toBe(false);
      expect(readdirSync(join(handle.path, 'examples/a/node_modules')).toSorted()).toEqual(['.bin', '@types', '@ws', 'dep', 'own', 'root']);
      teardown_worktree({ workspace: made.workspace, branch: handle.branch });
    } finally {
      made.cleanup();
    }
  });

  it("names a link to a path the checkout doesn't hold in a warning, and never points it at the workspace's copy", () => {
    const made = monorepo({ with: ['examples/a'], without: [] });
    try {
      // Untracked in the workspace, so absent from the worktree's checkout.
      mkdirSync(join(made.workspace, 'vendor/gen'), { recursive: true });
      writeFileSync(join(made.workspace, 'vendor/gen/index.js'), 'vendored\n');
      symlinkSync('../../../vendor/gen', join(made.workspace, 'examples/a/node_modules/gen'));
      const warned: string[] = [];
      const handle = create_worktree({
        workspace: made.workspace,
        branch: 'volley/pkg-absent',
        warn: (message) => void warned.push(message),
      });
      const link = join(handle.path, 'examples/a/node_modules/gen');
      expect(readlinkSync(link)).toBe('../../../vendor/gen');
      expect(existsSync(link)).toBe(false);
      expect(warned).toHaveLength(1);
      expect(warned[0]).toContain('worktree: 1 link in examples/a/node_modules points at a path the checkout does not hold');
      expect(warned[0]).toContain('gen -> vendor/gen');
      // It resolves to the build's own, once the build makes it.
      mkdirSync(join(handle.path, 'vendor/gen'), { recursive: true });
      writeFileSync(join(handle.path, 'vendor/gen/index.js'), 'built\n');
      expect(readFileSync(join(link, 'index.js'), 'utf8')).toBe('built\n');
      teardown_worktree({ workspace: made.workspace, branch: handle.branch });
    } finally {
      made.cleanup();
    }
  });

  it("mirrors each package's node_modules into a checkout of the seed, beside the root's link", async () => {
    const made = monorepo({ with: ['examples/a'], without: ['examples/b'] });
    try {
      const handle = create_worktree({ workspace: made.workspace, branch: 'volley/pkg-seed' });
      const seed = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: handle.path, encoding: 'utf8' }).stdout.trim();
      writeFileSync(join(handle.path, 'index.js'), 'built\n');
      for (const root of [handle.path, made.workspace]) {
        const checked = await with_seed_checkout({ workspace: made.workspace, baseline: seed }, async (seed_root) => {
          const install = link_seed_modules(root, seed_root, linked_modules(made.workspace, root === handle.path));
          expect(install).toBe(realpathSync(join(made.workspace, 'node_modules')));
          // One link to the workspace's install, and never to the worktree's
          // mirror, which a build can write into.
          expect(realpathSync(join(seed_root, 'node_modules'))).toBe(install);
          const mirror = join(seed_root, 'examples/a/node_modules');
          expect(is_real_dir(mirror)).toBe(true);
          expect(readdirSync(mirror).toSorted()).toEqual(['.bin', '@types', '@ws', 'dep', 'own', 'root']);
          // The root package is the seed's, never the build's or the workspace's.
          expect(realpathSync(join(mirror, 'root'))).toBe(realpathSync(seed_root));
          expect(readFileSync(join(mirror, 'root/index.js'), 'utf8')).toBe('workspace\n');
          expect(realpathSync(join(mirror, '@ws/shared'))).toBe(join(realpathSync(seed_root), 'shared'));
          expect(readFileSync(join(mirror, 'dep/index.js'), 'utf8')).toBe('store\n');
          expect(spawnSync(join(mirror, '.bin/dep'), [], { encoding: 'utf8' }).stdout).toBe('root\n');
          expect(existsSync(join(seed_root, 'examples/b/node_modules'))).toBe(false);
        });
        expect(checked.ok).toBe(true);
      }
      teardown_worktree({ workspace: made.workspace, branch: handle.branch });
    } finally {
      made.cleanup();
    }
  });

  it('keeps a mirror out of a salvage and a --git checkpoint, whether the repo ignores node_modules or has no ignore rule', () => {
    for (const ignore of ['node_modules/\n', 'node_modules\n', null]) {
      const made = monorepo({ with: ['examples/a'], without: [] }, ignore);
      try {
        const handle = create_worktree({ workspace: made.workspace, branch: 'volley/pkg-commits' });
        writeFileSync(join(handle.path, 'examples/a/built.txt'), 'built\n');
        git_checkpoint(handle.path, 'volley: checkpoint');
        expect(committed_on(made.workspace, handle.branch)).toContain('examples/a/built.txt');
        expect(committed_on(made.workspace, handle.branch)).not.toContain('node_modules');

        writeFileSync(join(handle.path, 'examples/a/more.txt'), 'more\n');
        const outcome = teardown_worktree({ workspace: made.workspace, branch: handle.branch, salvage: true });
        expect(outcome).toEqual({ salvaged_branch: handle.branch, kept_path: null });
        expect(committed_on(made.workspace, handle.branch)).toContain('examples/a/more.txt');
        expect(committed_on(made.workspace, handle.branch)).not.toContain('node_modules');
        expect(existsSync(handle.path)).toBe(false);
      } finally {
        made.cleanup();
      }
    }
  });

  it("leaves a package's node_modules alone when its checkout already has one", () => {
    const made = monorepo({ with: ['examples/a'], without: [] }, null);
    try {
      // Vendored: a file tracked under the package's node_modules.
      spawnSync('git', ['add', '-f', 'examples/a/node_modules/own/index.js'], { cwd: made.workspace });
      spawnSync('git', ['commit', '-q', '-m', 'vendor'], { cwd: made.workspace });
      const said: string[] = [];
      const handle = create_worktree({ workspace: made.workspace, branch: 'volley/pkg-vendored', log: (m) => void said.push(m) });
      expect(readdirSync(join(handle.path, 'examples/a/node_modules'))).toEqual(['own']);
      expect(is_link(join(handle.path, 'examples/a/node_modules/own'))).toBe(false);
      expect(said.some((line) => line.includes('mirrored'))).toBe(false);

      // A tracked install is the repo's own, so the run's edit to it is committed.
      writeFileSync(join(handle.path, 'examples/a/node_modules/own/index.js'), 'edited\n');
      git_checkpoint(handle.path, 'volley: checkpoint');
      expect(show(made.workspace, `${handle.branch}:examples/a/node_modules/own/index.js`)).toBe('edited\n');
      teardown_worktree({ workspace: made.workspace, branch: handle.branch });
    } finally {
      made.cleanup();
    }
  });

  it("names a package whose node_modules can't be mirrored in a warning, and mirrors the rest", () => {
    const made = monorepo({ with: ['examples/a', 'examples/c'], without: [] });
    try {
      // examples/c is in the workspace but not in the commit the worktree is
      // made from, so there is no directory there to mirror into.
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
      expect(is_real_dir(join(handle.path, 'examples/a/node_modules'))).toBe(true);
      expect(warned).toHaveLength(1);
      expect(warned[0]).toContain('worktree: could not mirror examples/c/node_modules');
      teardown_worktree({ workspace: made.workspace, branch: handle.branch });
    } finally {
      made.cleanup();
    }
  });

  it("names an entry that can't be mirrored in a warning, and mirrors the rest of the package", () => {
    const made = monorepo({ with: ['examples/a'], without: [] });
    try {
      symlinkSync('../nowhere', join(made.workspace, 'examples/a/node_modules/gone'));
      const said: string[] = [];
      const warned: string[] = [];
      const handle = create_worktree({
        workspace: made.workspace,
        branch: 'volley/pkg-entry-warn',
        log: (message) => void said.push(message),
        warn: (message) => void warned.push(message),
      });
      const mirror = join(handle.path, 'examples/a/node_modules');
      expect(is_link(join(mirror, 'gone'))).toBe(false);
      expect(readFileSync(join(mirror, 'dep/index.js'), 'utf8')).toBe('store\n');
      expect(warned).toHaveLength(1);
      expect(warned[0]).toContain('worktree: could not mirror 1 entry of examples/a/node_modules');
      expect(warned[0]).toContain('gone (');
      expect(said).toContain('worktree: mirrored node_modules for 1 workspace package(s): examples/a');
      teardown_worktree({ workspace: made.workspace, branch: handle.branch });
    } finally {
      made.cleanup();
    }
  });

  it('links a workspace with only a root node_modules, and nothing else', () => {
    const made = monorepo({ with: [], without: ['examples/b'] });
    try {
      const said: string[] = [];
      const handle = create_worktree({ workspace: made.workspace, branch: 'volley/root-only', log: (m) => void said.push(m) });
      expect(is_real_dir(join(handle.path, 'node_modules'))).toBe(true);
      expect(existsSync(join(handle.path, 'examples/b/node_modules'))).toBe(false);
      expect(said.filter((line) => /^worktree: (linked|mirrored)/.test(line))).toEqual([
        expect.stringMatching(/^worktree: linked node_modules from /),
      ]);
      teardown_worktree({ workspace: made.workspace, branch: handle.branch });
    } finally {
      made.cleanup();
    }
  });
});

describe("the root install under --worktree (D76 (worktree-root-install-mirrored))", () => {
  /** A workspace with a root install: a package, a scope, a store, a `.bin`
   * and the three scratch directories a tool writes into; `ignore` says how
   * the repo ignores it, if it does. */
  function installed(ignore: string | null) {
    const made = temp_git_workspace();
    const ws = made.workspace;
    const put = (path: string, text: string): void => {
      mkdirSync(dirname(join(ws, path)), { recursive: true });
      writeFileSync(join(ws, path), text);
    };
    if (ignore !== null) put('.gitignore', ignore);
    put('index.js', 'workspace\n');
    put('node_modules/dep/index.js', 'module.exports = 42;\n');
    put('node_modules/@scope/pkg/index.js', 'scoped\n');
    put('node_modules/.pnpm/dep@1.0.0/node_modules/dep/index.js', 'store\n');
    put('node_modules/.bin/tool', '#!/bin/sh\necho tool\n');
    chmodSync(join(ws, 'node_modules/.bin/tool'), 0o755);
    put('node_modules/.modules.yaml', 'layoutVersion: 5\n');
    for (const scratch of ['.vite', '.vite-temp', '.cache']) put(`node_modules/${scratch}/old.mjs`, 'old\n');
    spawnSync('git', ['add', '-A', '--', '.', ':(exclude)node_modules'], { cwd: ws });
    spawnSync('git', ['commit', '-q', '-m', 'seed'], { cwd: ws });
    return made;
  }

  /** Every file under the workspace's install, with its text. */
  function install_files(workspace: string): Record<string, string> {
    const listed = readdirSync(join(workspace, 'node_modules'), { recursive: true, encoding: 'utf8' });
    const files: Record<string, string> = {};
    for (const path of listed.toSorted()) {
      const at = join(workspace, 'node_modules', path);
      if (lstatSync(at).isFile()) files[path] = readFileSync(at, 'utf8');
    }
    return files;
  }

  function committed_on(repo: string, branch: string): string {
    return spawnSync('git', ['ls-tree', '-r', '--name-only', branch], { cwd: repo, encoding: 'utf8' }).stdout;
  }

  const LINKS = ['.bin', '.modules.yaml', '.pnpm', '@scope', 'dep'];

  it("makes the root node_modules a real directory with one link per entry of the install, and none of its scratch", () => {
    const made = installed('node_modules/\n');
    try {
      const handle = create_worktree({ workspace: made.workspace, branch: 'volley/root-mirror' });
      const modules = join(handle.path, 'node_modules');
      const install = join(made.workspace, 'node_modules');
      expect(lstatSync(modules).isSymbolicLink()).toBe(false);
      expect(lstatSync(modules).isDirectory()).toBe(true);
      expect(readdirSync(modules).toSorted()).toEqual(LINKS);
      for (const name of LINKS) expect(readlinkSync(join(modules, name))).toBe(join(install, name));

      // The toolchain still runs at the build root, and the gate, the
      // builder's shell and the seats are still told the install is linked.
      const ran = spawnSync('sh', ['-c', `node -e "console.log(require('dep'))" && node_modules/.bin/tool`], {
        cwd: handle.path,
        encoding: 'utf8',
      });
      expect(ran.stdout).toBe('42\ntool\n');
      expect(linked_modules(made.workspace, true)).toBe(realpathSync(install));
      expect(linked_modules_env(made.workspace, true)).toEqual({ pnpm_config_verify_deps_before_run: 'false' });
      teardown_worktree({ workspace: made.workspace, branch: handle.branch });
    } finally {
      made.cleanup();
    }
  });

  it("lands a tool's scratch write in the worktree and never in the workspace's install, and teardown removes nothing there", () => {
    const made = installed('node_modules/\n');
    try {
      const before = install_files(made.workspace);
      const handle = create_worktree({ workspace: made.workspace, branch: 'volley/root-scratch' });
      const modules = join(handle.path, 'node_modules');
      // As vitest does to load its config.
      mkdirSync(join(modules, '.vite-temp'));
      writeFileSync(join(modules, '.vite-temp/vitest.config.ts.timestamp.mjs'), 'config\n');
      writeFileSync(join(modules, 'marker'), 'worktree\n');
      expect(install_files(made.workspace)).toEqual(before);
      expect(readFileSync(join(modules, '.vite-temp/vitest.config.ts.timestamp.mjs'), 'utf8')).toBe('config\n');

      teardown_worktree({ workspace: made.workspace, branch: handle.branch });
      expect(existsSync(handle.path)).toBe(false);
      expect(install_files(made.workspace)).toEqual(before);
    } finally {
      made.cleanup();
    }
  });

  it("tells a directory a build made in the mirror's place from the mirror", () => {
    const made = installed('node_modules/\n');
    try {
      const handle = create_worktree({ workspace: made.workspace, branch: 'volley/root-replaced' });
      rmSync(join(handle.path, 'node_modules'), { recursive: true });
      mkdirSync(join(handle.path, 'node_modules'));
      expect(linked_modules(made.workspace, true)).toBeNull();
      expect(linked_modules_env(made.workspace, true)).toEqual({});
      teardown_worktree({ workspace: made.workspace, branch: handle.branch });
    } finally {
      made.cleanup();
    }
  });

  it('makes the mirror again on a reset to the seed, without what the build wrote into it', () => {
    const made = installed('node_modules/\n');
    try {
      const before = install_files(made.workspace);
      const handle = create_worktree({ workspace: made.workspace, branch: 'volley/root-reset' });
      const seed = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: handle.path, encoding: 'utf8' }).stdout.trim();
      const modules = join(handle.path, 'node_modules');
      mkdirSync(join(modules, '.vite-temp'));
      writeFileSync(join(modules, '.vite-temp/left.mjs'), 'left\n');
      rmSync(join(modules, 'dep'));
      mkdirSync(join(modules, 'dep'));
      writeFileSync(join(modules, 'dep/index.js'), 'module.exports = 0;\n');

      reset_worktree({ workspace: made.workspace, branch: handle.branch, seed });

      expect(lstatSync(modules).isDirectory()).toBe(true);
      expect(readdirSync(modules).toSorted()).toEqual(LINKS);
      expect(readFileSync(join(modules, 'dep/index.js'), 'utf8')).toBe('module.exports = 42;\n');
      expect(linked_modules(made.workspace, true)).toBe(realpathSync(join(made.workspace, 'node_modules')));
      expect(install_files(made.workspace)).toEqual(before);
      teardown_worktree({ workspace: made.workspace, branch: handle.branch });
    } finally {
      made.cleanup();
    }
  });

  it('keeps the mirror out of the change report, the patch, a --git checkpoint and a salvage, with an ignore rule and with none', () => {
    for (const ignore of ['node_modules/\n', 'node_modules\n', null]) {
      const made = installed(ignore);
      try {
        const handle = create_worktree({ workspace: made.workspace, branch: 'volley/root-commits' });
        const seed = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: handle.path, encoding: 'utf8' }).stdout.trim();
        writeFileSync(join(handle.path, 'built.txt'), 'built\n');
        mkdirSync(join(handle.path, 'node_modules/.vite-temp'));
        writeFileSync(join(handle.path, 'node_modules/.vite-temp/scratch.mjs'), 'scratch\n');

        const options = { root: handle.path, baseline: seed, gate_patterns: [] };
        expect(collect_changes(options)?.files.map((file) => file.path)).toEqual(['built.txt']);
        const patch = collect_patch(options)?.text.toString() ?? '';
        expect(patch).toContain('built.txt');
        expect(patch).not.toContain('node_modules');

        git_checkpoint(handle.path, 'volley: checkpoint');
        expect(committed_on(made.workspace, handle.branch)).toContain('built.txt');
        expect(committed_on(made.workspace, handle.branch)).not.toContain('node_modules');

        writeFileSync(join(handle.path, 'more.txt'), 'more\n');
        const outcome = teardown_worktree({ workspace: made.workspace, branch: handle.branch, salvage: true });
        expect(outcome).toEqual({ salvaged_branch: handle.branch, kept_path: null });
        expect(committed_on(made.workspace, handle.branch)).toContain('more.txt');
        expect(committed_on(made.workspace, handle.branch)).not.toContain('node_modules');
        expect(existsSync(handle.path)).toBe(false);
        expect(existsSync(join(made.workspace, 'node_modules/dep/index.js'))).toBe(true);
      } finally {
        made.cleanup();
      }
    }
  });
});
