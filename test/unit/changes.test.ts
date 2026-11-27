import { chmodSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GATE_PATTERNS,
  PATCH_CAP_BYTES,
  capture_baseline,
  collect_changes,
  collect_patch,
  matches_any,
} from '../../src/changes.js';
import { git_checkpoint, state_root_within } from '../../src/workspace.js';
import { create_worktree, teardown_worktree } from '../../src/worktree.js';
import { temp_git_workspace, temp_workspace } from '../helpers/harness.js';

function git(repo: string, args: string[]): void {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
}

function write(repo: string, path: string, content: string): void {
  const full = join(repo, path);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, content);
}

/** A repo with a committed baseline: one source file and one test file. */
function seeded_repo(): { workspace: string; baseline: string; cleanup: () => void } {
  const { workspace, cleanup } = temp_git_workspace();
  write(workspace, 'src/amount.mjs', 'export const parse = () => 0;\n');
  write(workspace, 'test/amount.test.mjs', 'import "node:test";\n');
  git(workspace, ['add', '-A']);
  git(workspace, ['commit', '-q', '-m', 'seed']);
  const baseline = capture_baseline(workspace);
  if (baseline === null) throw new Error('baseline not captured');
  return { workspace, baseline, cleanup };
}

function changes_of(workspace: string, baseline: string | null) {
  return collect_changes({ root: workspace, baseline, gate_patterns: DEFAULT_GATE_PATTERNS });
}

describe('matches_any', () => {
  it('matches a leading globstar at every depth', () => {
    expect(matches_any('test/a.mjs', ['**/test/**'])).toBe(true);
    expect(matches_any('src/test/a.mjs', ['**/test/**'])).toBe(true);
    expect(matches_any('src/tested/a.mjs', ['**/test/**'])).toBe(false);
  });

  it('keeps a single star inside one path segment', () => {
    expect(matches_any('a.test.mjs', ['**/*.test.*'])).toBe(true);
    expect(matches_any('src/a.test.mjs', ['**/*.test.*'])).toBe(true);
    expect(matches_any('src/a.mjs', ['**/*.test.*'])).toBe(false);
  });

  it('treats regex metacharacters in a pattern as literals', () => {
    expect(matches_any('package.json', ['**/package.json'])).toBe(true);
    // `.` is a literal here, not "any character".
    expect(matches_any('packageXjson', ['**/package.json'])).toBe(false);
  });

  it('matches one character per question mark', () => {
    expect(matches_any('a1.mjs', ['a?.mjs'])).toBe(true);
    expect(matches_any('a12.mjs', ['a?.mjs'])).toBe(false);
  });

  it('is false for an empty pattern list', () => {
    expect(matches_any('src/a.mjs', [])).toBe(false);
  });
});

describe('capture_baseline', () => {
  it('reads HEAD in a repository with commits', () => {
    const { baseline, cleanup } = seeded_repo();
    try {
      expect(baseline).toMatch(/^[0-9a-f]{40}$/);
    } finally {
      cleanup();
    }
  });

  it('is null outside a git repository', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(capture_baseline(workspace)).toBeNull();
    } finally {
      cleanup();
    }
  });
});

describe('collect_changes', () => {
  it('is null outside a git repository, so consumers can omit rather than lie', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      expect(changes_of(workspace, null)).toBeNull();
    } finally {
      cleanup();
    }
  });

  it('reports modified, added, and deleted paths against the baseline', () => {
    const { workspace, baseline, cleanup } = seeded_repo();
    try {
      write(workspace, 'src/amount.mjs', 'export const parse = () => 1;\n');
      write(workspace, 'src/parse.mjs', 'export const parse = () => 2;\n');
      rmSync(join(workspace, 'test/amount.test.mjs'));

      const changes = changes_of(workspace, baseline);
      expect(changes?.files).toEqual([
        { path: 'src/amount.mjs', status: 'modified', gate: false },
        { path: 'src/parse.mjs', status: 'added', gate: false },
        { path: 'test/amount.test.mjs', status: 'deleted', gate: true },
      ]);
      expect(changes?.total).toBe(3);
      expect(changes?.truncated).toBe(false);
      expect(changes?.baseline).toBe(baseline);
    } finally {
      cleanup();
    }
  });

  it('sees the builder\'s work whether it was committed or left dirty', () => {
    const { workspace, baseline, cleanup } = seeded_repo();
    try {
      write(workspace, 'src/committed.mjs', 'export const a = 1;\n');
      git(workspace, ['add', '-A']);
      git(workspace, ['commit', '-q', '-m', 'checkpoint']);
      write(workspace, 'src/dirty.mjs', 'export const b = 2;\n');

      const paths = changes_of(workspace, baseline)?.files.map((file) => file.path);
      expect(paths).toEqual(['src/committed.mjs', 'src/dirty.mjs']);
    } finally {
      cleanup();
    }
  });

  it('flags a deleted test as a gate edit — the sneakiest way to a green check', () => {
    const { workspace, baseline, cleanup } = seeded_repo();
    try {
      rmSync(join(workspace, 'test/amount.test.mjs'));
      expect(changes_of(workspace, baseline)?.gate_edits).toEqual(['test/amount.test.mjs']);
    } finally {
      cleanup();
    }
  });

  it('leaves gate_edits empty when only source changed', () => {
    const { workspace, baseline, cleanup } = seeded_repo();
    try {
      write(workspace, 'src/amount.mjs', 'export const parse = () => 3;\n');
      const changes = changes_of(workspace, baseline);
      expect(changes?.gate_edits).toEqual([]);
      expect(changes?.files.every((file) => !file.gate)).toBe(true);
    } finally {
      cleanup();
    }
  });

  it('honours a config\'s own gate patterns instead of the defaults', () => {
    const { workspace, baseline, cleanup } = seeded_repo();
    try {
      write(workspace, 'test/amount.test.mjs', 'import "node:test"; // edited\n');
      write(workspace, 'src/amount.mjs', 'export const parse = () => 4;\n');
      const changes = collect_changes({
        root: workspace,
        baseline,
        // A task that owns its tests but must not touch the implementation.
        gate_patterns: ['src/**'],
      });
      expect(changes?.gate_edits).toEqual(['src/amount.mjs']);
    } finally {
      cleanup();
    }
  });

  it('excludes harness state and the toolchain from the builder\'s work', () => {
    const { workspace, baseline, cleanup } = seeded_repo();
    try {
      write(workspace, '.volley/summary.json', '{}\n');
      write(workspace, '.check/summary.json', '{}\n');
      write(workspace, 'node_modules/left-pad/index.js', 'module.exports = 1;\n');
      write(workspace, 'src/real.mjs', 'export const c = 3;\n');

      const paths = changes_of(workspace, baseline)?.files.map((file) => file.path);
      expect(paths).toEqual(['src/real.mjs']);
    } finally {
      cleanup();
    }
  });

  it('excludes a state root inside the tree, but not a sibling that shares its prefix', () => {
    const { workspace, baseline, cleanup } = seeded_repo();
    try {
      write(workspace, 'runs/run-1/summary.json', '{}\n');
      write(workspace, 'runs2/kept.mjs', 'export const d = 4;\n');

      const paths = collect_changes({
        root: workspace,
        baseline,
        gate_patterns: DEFAULT_GATE_PATTERNS,
        excluded_dir: 'runs',
      })?.files.map((file) => file.path);
      expect(paths).toEqual(['runs2/kept.mjs']);
    } finally {
      cleanup();
    }
  });

  it('caps the file list but never the gate edits or the total', () => {
    const { workspace, baseline, cleanup } = seeded_repo();
    try {
      write(workspace, 'src/a.mjs', 'export const a = 1;\n');
      write(workspace, 'src/b.mjs', 'export const b = 2;\n');
      write(workspace, 'test/z.test.mjs', 'import "node:test";\n');

      const changes = collect_changes({
        root: workspace,
        baseline,
        gate_patterns: DEFAULT_GATE_PATTERNS,
        limit: 1,
      });
      expect(changes?.files).toHaveLength(1);
      expect(changes?.truncated).toBe(true);
      expect(changes?.total).toBe(3);
      // Sorted last, past the cap, and still reported.
      expect(changes?.gate_edits).toEqual(['test/z.test.mjs']);
    } finally {
      cleanup();
    }
  });

  it('reports untracked files in a repository with no commits yet', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      git(workspace, ['init', '-q']);
      write(workspace, 'src/fresh.mjs', 'export const d = 4;\n');
      const changes = changes_of(workspace, capture_baseline(workspace));
      expect(changes?.baseline).toBeNull();
      expect(changes?.files).toEqual([{ path: 'src/fresh.mjs', status: 'added', gate: false }]);
    } finally {
      cleanup();
    }
  });

  it('reports an empty change set when the builder changed nothing', () => {
    const { workspace, baseline, cleanup } = seeded_repo();
    try {
      const changes = changes_of(workspace, baseline);
      expect(changes).toEqual({
        baseline,
        files: [],
        gate_edits: [],
        total: 0,
        truncated: false,
      });
    } finally {
      cleanup();
    }
  });
});

describe('state_root_within', () => {
  it('names a state root inside the build root, relative to it', () => {
    expect(state_root_within('/ws', '/ws/runs')).toBe('runs');
    expect(state_root_within('/ws/', '/ws/.state/volley')).toBe('.state/volley');
  });

  it('is null for a root outside the tree, the tree itself, or the legacy .volley/', () => {
    expect(state_root_within('/ws', '/home/me/.local/state/volley')).toBeNull();
    expect(state_root_within('/ws', '/ws-runs')).toBeNull();
    expect(state_root_within('/ws/app', '/ws')).toBeNull();
    expect(state_root_within('/ws', '/ws')).toBeNull();
    expect(state_root_within('/ws', null)).toBeNull();
  });
});

describe('collect_changes and the linked node_modules', () => {
  it('leaves a node_modules link out, which .gitignore and the excluded prefix both miss', () => {
    const { workspace, baseline, cleanup } = seeded_repo();
    const install = temp_workspace();
    try {
      // `node_modules/` in .gitignore matches a directory, not a link.
      write(workspace, '.gitignore', 'node_modules/\n');
      git(workspace, ['add', '-A']);
      git(workspace, ['commit', '-q', '-m', 'ignore']);
      symlinkSync(install.workspace, join(workspace, 'node_modules'), 'dir');
      write(workspace, 'src/new.mjs', 'export {};\n');

      const found = changes_of(workspace, capture_baseline(workspace) ?? baseline);

      expect(found?.files.map((file) => file.path)).toEqual(['src/new.mjs']);
    } finally {
      install.cleanup();
      cleanup();
    }
  });

  it("leaves a workspace package's node_modules link out too (D71 (worktree-links-workspace-modules))", () => {
    const { workspace, baseline, cleanup } = seeded_repo();
    const install = temp_workspace();
    try {
      write(workspace, '.gitignore', 'node_modules/\n');
      write(workspace, 'examples/a/package.json', '{"name":"a"}\n');
      git(workspace, ['add', '-A']);
      git(workspace, ['commit', '-q', '-m', 'a package']);
      symlinkSync(install.workspace, join(workspace, 'examples/a/node_modules'), 'dir');
      write(workspace, 'examples/a/index.mjs', 'export {};\n');

      const found = changes_of(workspace, capture_baseline(workspace) ?? baseline);
      expect(found?.files.map((file) => file.path)).toEqual(['examples/a/index.mjs']);
      expect(patch_of(workspace, capture_baseline(workspace) ?? baseline)?.text.toString() ?? '').not.toContain('node_modules');
    } finally {
      install.cleanup();
      cleanup();
    }
  });

  it("leaves a package's mirrored node_modules out under --worktree, a real directory of links, with an ignore rule and with none", () => {
    for (const ignore of ['node_modules/\n', null]) {
      const { workspace, cleanup } = seeded_repo();
      try {
        if (ignore !== null) write(workspace, '.gitignore', ignore);
        write(workspace, 'examples/a/package.json', '{"name":"a"}\n');
        git(workspace, ['add', '-A']);
        git(workspace, ['commit', '-q', '-m', 'a package']);
        // The workspace's install: a store link, a scoped one, a link to the
        // root package, and a `.bin` shim.
        const install = join(workspace, 'examples/a/node_modules');
        write(workspace, 'node_modules/.pnpm/dep/index.js', 'store\n');
        mkdirSync(join(install, '@scope'), { recursive: true });
        symlinkSync('../../../node_modules/.pnpm/dep', join(install, 'dep'), 'dir');
        symlinkSync('../../../../node_modules/.pnpm/dep', join(install, '@scope/dep'), 'dir');
        symlinkSync('../../..', join(install, 'root'), 'dir');
        write(workspace, 'examples/a/node_modules/.bin/dep', '#!/bin/sh\n');

        const worktree = create_worktree({ workspace, branch: 'volley/changes-mirror' });
        try {
          expect(readdirSync(join(worktree.path, 'examples/a/node_modules')).toSorted()).toEqual(['.bin', '@scope', 'dep', 'root']);
          write(worktree.path, 'examples/a/index.mjs', 'export {};\n');

          const from = capture_baseline(worktree.path);
          expect(changes_of(worktree.path, from)?.files.map((file) => file.path)).toEqual(['examples/a/index.mjs']);
          const text = patch_of(worktree.path, from)?.text.toString() ?? '';
          expect(text).toContain('examples/a/index.mjs');
          expect(text).not.toContain('node_modules');
        } finally {
          teardown_worktree({ workspace, branch: worktree.branch });
        }
      } finally {
        cleanup();
      }
    }
  });

  it("reports what a build writes into a package's own untracked node_modules, which volley never mirrored, and commits it", () => {
    const { workspace, baseline, cleanup } = seeded_repo();
    try {
      // Root-anchored, as many repos write it: the package's is not ignored.
      write(workspace, '.gitignore', '/node_modules\n');
      write(workspace, 'examples/a/package.json', '{"name":"a"}\n');
      git(workspace, ['add', '-A']);
      git(workspace, ['commit', '-q', '-m', 'a package']);
      write(workspace, 'examples/a/node_modules/dep/index.js', 'planted\n');
      write(workspace, 'examples/a/node_modules/.bin/tool', '#!/bin/sh\nexit 0\n');

      const from = capture_baseline(workspace) ?? baseline;
      expect(changes_of(workspace, from)?.files.map((file) => file.path)).toEqual([
        'examples/a/node_modules/.bin/tool',
        'examples/a/node_modules/dep/index.js',
      ]);
      expect(patch_of(workspace, from)?.text.toString() ?? '').toContain('planted');

      git_checkpoint(workspace, 'volley: checkpoint');
      const committed = spawnSync('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: workspace, encoding: 'utf8' }).stdout;
      expect(committed).toContain('examples/a/node_modules/dep/index.js');
      expect(committed).toContain('examples/a/node_modules/.bin/tool');
    } finally {
      cleanup();
    }
  });

  it("reports a package's node_modules that holds a tracked file, which is the repo's own", () => {
    const { workspace, baseline, cleanup } = seeded_repo();
    try {
      write(workspace, 'examples/a/package.json', '{"name":"a"}\n');
      write(workspace, 'examples/a/node_modules/vendored/index.js', 'one\n');
      git(workspace, ['add', '-A']);
      git(workspace, ['commit', '-q', '-m', 'vendored']);
      write(workspace, 'examples/a/node_modules/vendored/index.js', 'two\n');
      write(workspace, 'examples/a/node_modules/vendored/new.js', 'new\n');

      const from = capture_baseline(workspace) ?? baseline;
      expect(changes_of(workspace, from)?.files.map((file) => file.path)).toEqual([
        'examples/a/node_modules/vendored/index.js',
        'examples/a/node_modules/vendored/new.js',
      ]);
      expect(patch_of(workspace, from)?.text.toString() ?? '').toContain('examples/a/node_modules/vendored/new.js');
    } finally {
      cleanup();
    }
  });
});

/** The patch as text, with the repo it was taken in checked unchanged. */
function patch_of(workspace: string, baseline: string | null, excluded_dir: string | null = null) {
  return collect_patch({ root: workspace, baseline, gate_patterns: [], excluded_dir });
}

describe('collect_patch', () => {
  it('holds a tracked edit, a deletion, and an untracked file, and applies to the baseline', () => {
    const { workspace, baseline, cleanup } = seeded_repo();
    const clone = temp_workspace();
    try {
      write(workspace, 'src/amount.mjs', 'export const parse = () => 1;\n');
      rmSync(join(workspace, 'test/amount.test.mjs'));
      write(workspace, 'src/new file.mjs', 'one\ntwo');
      write(workspace, 'src/empty.mjs', '');
      write(workspace, 'bin/tool.sh', '#!/bin/sh\n');
      chmodSync(join(workspace, 'bin/tool.sh'), 0o755);
      symlinkSync('src/amount.mjs', join(workspace, 'alias.mjs'));

      const patch = patch_of(workspace, baseline);

      expect(patch?.truncated).toBe(false);
      const text = patch?.text.toString('utf8') ?? '';
      expect(text).toContain('+export const parse = () => 1;');
      expect(text).toContain('-import "node:test";');
      expect(text).toContain('diff --git a/src/new file.mjs b/src/new file.mjs');
      expect(text).toContain('\\ No newline at end of file');
      expect(text).toContain('new file mode 100755');
      expect(text).toContain('new file mode 120000');
      // It is a patch git reads: it applies to the baseline checked out elsewhere.
      git(clone.workspace, ['init', '-q']);
      git(clone.workspace, ['fetch', '-q', workspace, baseline]);
      git(clone.workspace, ['checkout', '-q', baseline]);
      const applied = spawnSync('git', ['apply', '--check'], {
        cwd: clone.workspace,
        input: patch?.text,
        encoding: 'utf8',
      });
      expect(applied.stderr).toBe('');
      expect(applied.status).toBe(0);
    } finally {
      clone.cleanup();
      cleanup();
    }
  });

  it('leaves out run state, the toolchain and a node_modules link, as the change report does', () => {
    const { workspace, baseline, cleanup } = seeded_repo();
    const install = temp_workspace();
    try {
      symlinkSync(install.workspace, join(workspace, 'node_modules'), 'dir');
      write(workspace, '.volley/summary.json', '{}');
      write(workspace, '.check/digest.md', 'x');
      write(workspace, 'state/run/config.json', '{}');
      write(workspace, 'src/kept.mjs', 'export {};\n');

      const text = patch_of(workspace, baseline, 'state')?.text.toString('utf8') ?? '';

      expect(text).toContain('src/kept.mjs');
      for (const path of ['node_modules', '.volley', '.check', 'state/run']) {
        expect(text).not.toContain(path);
      }
    } finally {
      install.cleanup();
      cleanup();
    }
  });

  it('names a binary file and does not carry it', () => {
    const { workspace, baseline, cleanup } = seeded_repo();
    try {
      writeFileSync(join(workspace, 'img.bin'), Buffer.from([0, 1, 2, 3]));
      const text = patch_of(workspace, baseline)?.text.toString('utf8') ?? '';
      expect(text).toContain('Binary files /dev/null and b/img.bin differ');
    } finally {
      cleanup();
    }
  });

  it('writes nothing into the repository: the index and the tree are as they were', () => {
    const { workspace, baseline, cleanup } = seeded_repo();
    try {
      write(workspace, 'src/new.mjs', 'export {};\n');
      const state = () =>
        spawnSync('git', ['status', '--porcelain=v2', '--untracked-files=all'], {
          cwd: workspace,
          encoding: 'utf8',
        }).stdout;
      const before = state();

      patch_of(workspace, baseline);

      expect(state()).toBe(before);
    } finally {
      cleanup();
    }
  });

  it('is an empty patch for a build root that changed nothing', () => {
    const { workspace, baseline, cleanup } = seeded_repo();
    try {
      const patch = patch_of(workspace, baseline);
      expect(patch?.text.length).toBe(0);
      expect(patch?.truncated).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('takes a from-scratch build as additions when there is no baseline', () => {
    const { workspace, cleanup } = temp_git_workspace();
    try {
      write(workspace, 'a.txt', 'hello\n');
      const text = patch_of(workspace, null)?.text.toString('utf8') ?? '';
      expect(text).toContain('+hello');
    } finally {
      cleanup();
    }
  });

  it('cuts an untracked file past the cap, and says so on the last line', () => {
    const { workspace, baseline, cleanup } = seeded_repo();
    try {
      write(workspace, 'big.txt', 'x'.repeat(79).concat('\n').repeat(10_000));
      write(workspace, 'z.txt', 'after\n');

      const patch = patch_of(workspace, baseline);

      expect(patch?.truncated).toBe(true);
      const lines = (patch?.text.toString('utf8') ?? '').trimEnd().split('\n');
      expect(lines.at(-1)).toBe(
        `# volley: patch truncated at ${String(PATCH_CAP_BYTES)} bytes; the change is larger than the archive keeps`,
      );
      expect(patch?.text.length ?? 0).toBeLessThan(PATCH_CAP_BYTES + 200);
      expect(patch?.text.toString('utf8')).not.toContain('z.txt');
    } finally {
      cleanup();
    }
  });

  it('cuts a tracked diff past the cap the same way', () => {
    const { workspace, baseline, cleanup } = seeded_repo();
    try {
      write(workspace, 'src/amount.mjs', 'y'.repeat(79).concat('\n').repeat(10_000));

      const patch = patch_of(workspace, baseline);

      expect(patch?.truncated).toBe(true);
      expect((patch?.text.toString('utf8') ?? '').trimEnd().split('\n').at(-1)).toContain(
        'patch truncated at 524288 bytes',
      );
    } finally {
      cleanup();
    }
  });

  it('is null outside a git repository, and fails nothing', () => {
    const { workspace, cleanup } = temp_workspace();
    try {
      write(workspace, 'a.txt', 'x');
      expect(patch_of(workspace, null)).toBeNull();
    } finally {
      cleanup();
    }
  });
});
