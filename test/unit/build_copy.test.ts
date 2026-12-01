import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run_in_copy, with_build_copy } from '../../src/build_copy.js';
import { command_env } from '../../src/engine.js';

/** A build root holding one file, a place outside it, and the temporary root
 * copies are made under, each its own real directory. */
function places(): { root: string; outside: string; temp: string; cleanup: () => void } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'volley-build-copy-')));
  const root = join(base, 'root');
  const outside = join(base, 'outside');
  const temp = join(base, 'temp');
  for (const dir of [root, outside, temp]) mkdirSync(dir);
  writeFileSync(join(root, 'a.txt'), 'original\n');
  return { root, outside, temp, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

const abort = new AbortController().signal;

describe('with_build_copy', () => {
  it('gives a copy whose writes never reach the build, and is gone afterwards', async () => {
    const at = places();
    try {
      let seen = '';
      const outcome = await with_build_copy(
        { build_root: at.root, linked_modules: null, keep_out: [at.outside], temp_root: at.temp },
        async (copy) => {
          expect(copy.root).not.toBe(at.root);
          seen = copy.root;
          expect(readFileSync(join(copy.root, 'a.txt'), 'utf8')).toBe('original\n');
          writeFileSync(join(copy.root, 'a.txt'), 'changed\n');
          writeFileSync(join(copy.root, 'new.txt'), 'new\n');
          return 'done';
        },
      );
      expect(outcome).toEqual({ ok: true, value: 'done' });
      expect(readFileSync(join(at.root, 'a.txt'), 'utf8')).toBe('original\n');
      expect(existsSync(join(at.root, 'new.txt'))).toBe(false);
      expect(existsSync(seen)).toBe(false);
      expect(readdirSync(at.temp)).toEqual([]);
    } finally {
      at.cleanup();
    }
  });

  it('names its private directory by the prefix it is given', async () => {
    const at = places();
    try {
      await with_build_copy(
        { build_root: at.root, linked_modules: null, keep_out: [], temp_root: at.temp, prefix: 'volley-seat-' },
        async () => {
          expect(readdirSync(at.temp)).toEqual([expect.stringMatching(/^volley-seat-/) as string]);
        },
      );
    } finally {
      at.cleanup();
    }
  });

  it('leaves out a link that leads outside the build, and keeps one that stays in', async () => {
    const at = places();
    try {
      writeFileSync(join(at.outside, 'secret.txt'), 'secret\n');
      symlinkSync(join(at.outside, 'secret.txt'), join(at.root, 'out_link'));
      symlinkSync(join(at.root, 'a.txt'), join(at.root, 'in_link'));
      const outcome = await with_build_copy(
        { build_root: at.root, linked_modules: null, keep_out: [], temp_root: at.temp },
        async (copy) => {
          expect(existsSync(join(copy.root, 'out_link'))).toBe(false);
          writeFileSync(join(copy.root, 'in_link'), 'through the link\n');
          return copy.left_out;
        },
      );
      expect(outcome).toEqual({
        ok: true,
        value: [{ path: 'out_link', target: join(at.outside, 'secret.txt') }],
      });
      expect(readFileSync(join(at.root, 'a.txt'), 'utf8')).toBe('original\n');
    } finally {
      at.cleanup();
    }
  });

  /** A workspace's install outside the build, as pnpm lays one out, and the
   * build's top-level link to it, as `--worktree` makes one. */
  function linked_install(at: { root: string; outside: string }): string {
    const install = join(at.outside, 'node_modules');
    for (const dir of ['.pnpm/dep@1.0.0/node_modules/dep', '@scope/pkg', '.bin', '.vite', '.vite-temp', '.cache']) {
      mkdirSync(join(install, dir), { recursive: true });
    }
    writeFileSync(join(install, '.pnpm/dep@1.0.0/node_modules/dep/index.js'), 'module.exports = 42;\n');
    symlinkSync('.pnpm/dep@1.0.0/node_modules/dep', join(install, 'dep'), 'dir');
    writeFileSync(join(install, '@scope/pkg/index.js'), 'scoped\n');
    writeFileSync(join(install, '.modules.yaml'), 'layoutVersion: 5\n');
    writeFileSync(join(install, '.vite-temp/old.mjs'), 'old\n');
    symlinkSync(install, join(at.root, 'node_modules'), 'dir');
    return install;
  }

  const is_link = (path: string): boolean => lstatSync(path).isSymbolicLink();

  it("makes the top-level node_modules a directory of links to the install's entries, without its scratch", async () => {
    const at = places();
    try {
      const install = linked_install(at);
      const outcome = await with_build_copy(
        { build_root: at.root, linked_modules: install, keep_out: [], temp_root: at.temp },
        async (copy) => {
          const modules = join(copy.root, 'node_modules');
          expect(is_link(modules)).toBe(false);
          expect(readdirSync(modules).toSorted()).toEqual(['.bin', '.modules.yaml', '.pnpm', '@scope', 'dep']);
          for (const name of readdirSync(modules)) {
            expect(readlinkSync(join(modules, name))).toBe(join(install, name));
          }
          const loaded = await run_in_copy({
            command: `node -e "console.log(require('dep'))" && cat node_modules/@scope/pkg/index.js`,
            cwd: copy.root,
            env: command_env(process.env),
            abort,
            timeout_ms: 10_000,
          });
          expect(loaded).toMatchObject({ kind: 'exited', exit_code: 0, stdout: '42\nscoped\n' });
          // A tool's scratch is made in the copy, and written there.
          mkdirSync(join(modules, '.vite-temp'));
          writeFileSync(join(modules, '.vite-temp', 'new.mjs'), 'new\n');
          writeFileSync(join(modules, 'marker'), 'copy\n');
          return copy.left_out;
        },
      );
      expect(outcome).toEqual({ ok: true, value: [] });
      expect(readdirSync(join(install, '.vite-temp'))).toEqual(['old.mjs']);
      expect(existsSync(join(install, 'marker'))).toBe(false);
      expect(is_link(join(at.root, 'node_modules'))).toBe(true);
    } finally {
      at.cleanup();
    }
  });

  it("makes it from the install too when the build root's is volley's mirror, a real directory of links, and leaves the mirror's scratch behind", async () => {
    const at = places();
    try {
      const install = linked_install(at);
      // As `create_worktree` makes it (D76 (worktree-root-install-mirrored)),
      // with what a builder's tool then wrote beside the links.
      rmSync(join(at.root, 'node_modules'));
      mkdirSync(join(at.root, 'node_modules'));
      for (const name of ['.bin', '.modules.yaml', '.pnpm', '@scope', 'dep']) {
        symlinkSync(join(install, name), join(at.root, 'node_modules', name));
      }
      mkdirSync(join(at.root, 'node_modules', '.vite-temp'));
      writeFileSync(join(at.root, 'node_modules', '.vite-temp', 'built.mjs'), 'built\n');
      const outcome = await with_build_copy(
        { build_root: at.root, linked_modules: install, keep_out: [], temp_root: at.temp },
        async (copy) => {
          const modules = join(copy.root, 'node_modules');
          expect(is_link(modules)).toBe(false);
          expect(readdirSync(modules).toSorted()).toEqual(['.bin', '.modules.yaml', '.pnpm', '@scope', 'dep']);
          for (const name of readdirSync(modules)) {
            expect(readlinkSync(join(modules, name))).toBe(join(install, name));
          }
          mkdirSync(join(modules, '.vite-temp'));
          writeFileSync(join(modules, '.vite-temp', 'new.mjs'), 'new\n');
          return copy.left_out;
        },
      );
      expect(outcome).toEqual({ ok: true, value: [] });
      expect(readdirSync(join(install, '.vite-temp'))).toEqual(['old.mjs']);
      expect(readdirSync(join(at.root, 'node_modules', '.vite-temp'))).toEqual(['built.mjs']);
    } finally {
      at.cleanup();
    }
  });

  it("copies a real top-level node_modules as the build's own when no install is linked", async () => {
    const at = places();
    try {
      mkdirSync(join(at.root, 'node_modules', 'own'), { recursive: true });
      writeFileSync(join(at.root, 'node_modules', 'own', 'index.js'), 'own\n');
      const outcome = await with_build_copy(
        { build_root: at.root, linked_modules: null, keep_out: [], temp_root: at.temp },
        async (copy) => readFileSync(join(copy.root, 'node_modules', 'own', 'index.js'), 'utf8'),
      );
      expect(outcome).toEqual({ ok: true, value: 'own\n' });
    } finally {
      at.cleanup();
    }
  });

  it("keeps a top-level node_modules link out when it isn't volley's link to the install", async () => {
    const at = places();
    try {
      const install = linked_install(at);
      const outcome = await with_build_copy(
        { build_root: at.root, linked_modules: null, keep_out: [], temp_root: at.temp },
        async (copy) => {
          expect(existsSync(join(copy.root, 'node_modules'))).toBe(false);
          return copy.left_out;
        },
      );
      expect(outcome).toEqual({ ok: true, value: [{ path: 'node_modules', target: install }] });
    } finally {
      at.cleanup();
    }
  });

  it("carries a package's mirrored node_modules: links into the install, a link to the build's own package, and .bin as plain files", async () => {
    const at = places();
    try {
      const install = linked_install(at);
      // As `--worktree` mirrors a package's node_modules into the build.
      const mirror = join(at.root, 'examples', 'basic', 'node_modules');
      mkdirSync(join(mirror, '.bin'), { recursive: true });
      mkdirSync(join(mirror, '@scope'));
      const store = join(install, '.pnpm/dep@1.0.0/node_modules/dep');
      symlinkSync(store, join(mirror, 'dep'), 'dir');
      symlinkSync(join(install, '@scope/pkg'), join(mirror, '@scope/pkg'), 'dir');
      symlinkSync('../../..', join(mirror, 'root'), 'dir');
      symlinkSync(join(at.outside, 'elsewhere'), join(mirror, 'stray'), 'dir');
      mkdirSync(join(at.outside, 'elsewhere'));
      const shim = '#!/bin/sh\nbasedir=$(dirname "$0")\nexec node "$basedir/../../../../node_modules/dep/index.js"\n';
      writeFileSync(join(mirror, '.bin', 'dep'), shim);
      chmodSync(join(mirror, '.bin', 'dep'), 0o755);

      const outcome = await with_build_copy(
        { build_root: at.root, linked_modules: install, keep_out: [], temp_root: at.temp },
        async (copy) => {
          const copied = join(copy.root, 'examples', 'basic', 'node_modules');
          expect(is_link(copied)).toBe(false);
          // Into the install, as a link to the same target.
          expect(readlinkSync(join(copied, 'dep'))).toBe(store);
          expect(readFileSync(join(copied, 'dep', 'index.js'), 'utf8')).toBe('module.exports = 42;\n');
          expect(readlinkSync(join(copied, '@scope', 'pkg'))).toBe(join(install, '@scope/pkg'));
          // To the build's own package: the copy's, not the build's.
          expect(readlinkSync(join(copied, 'root'))).toBe('../../..');
          expect(realpathSync(join(copied, 'root'))).toBe(copy.root);
          // `.bin` and its shim are plain, and the shim runs through the copy's node_modules.
          expect(is_link(join(copied, '.bin'))).toBe(false);
          expect(is_link(join(copied, '.bin', 'dep'))).toBe(false);
          expect(readFileSync(join(copied, '.bin', 'dep'), 'utf8')).toBe(shim);
          const ran = await run_in_copy({
            command: 'examples/basic/node_modules/.bin/dep; echo $?',
            cwd: copy.root,
            env: command_env(process.env),
            abort,
            timeout_ms: 10_000,
          });
          expect(ran).toMatchObject({ kind: 'exited', stdout: '0\n' });
          expect(existsSync(join(copied, 'stray'))).toBe(false);
          return copy.left_out;
        },
      );
      // A link that leads anywhere else outside is still left out, and named.
      expect(outcome).toEqual({
        ok: true,
        value: [{ path: 'examples/basic/node_modules/stray', target: join(at.outside, 'elsewhere') }],
      });
    } finally {
      at.cleanup();
    }
  });

  it('leaves out a link into an install the build is not linked to', async () => {
    const at = places();
    try {
      const install = join(at.outside, 'node_modules');
      mkdirSync(join(install, 'dep'), { recursive: true });
      mkdirSync(join(at.root, 'pkg'));
      symlinkSync(join(install, 'dep'), join(at.root, 'pkg', 'dep'), 'dir');
      const outcome = await with_build_copy(
        { build_root: at.root, linked_modules: null, keep_out: [], temp_root: at.temp },
        async (copy) => copy.left_out,
      );
      expect(outcome).toEqual({ ok: true, value: [{ path: 'pkg/dep', target: join(install, 'dep') }] });
    } finally {
      at.cleanup();
    }
  });

  it('removes the copy when the body throws, and propagates what it threw', async () => {
    const at = places();
    try {
      await expect(
        with_build_copy({ build_root: at.root, linked_modules: null, keep_out: [], temp_root: at.temp }, () =>
          Promise.reject(new Error('body failed')),
        ),
      ).rejects.toThrow('body failed');
      expect(readdirSync(at.temp)).toEqual([]);
    } finally {
      at.cleanup();
    }
  });

  it('refuses a copy where it must not be, or of a build that is not there, and runs no body', async () => {
    const at = places();
    try {
      let ran = false;
      const body = async (): Promise<void> => {
        ran = true;
      };
      const fenced = await with_build_copy(
        { build_root: at.root, linked_modules: null, keep_out: [at.outside], temp_root: at.outside },
        body,
      );
      expect(fenced).toMatchObject({ ok: false, reason: expect.stringContaining(`would be inside ${at.outside}`) as string });
      expect(readdirSync(at.outside)).toEqual([]);

      const missing = await with_build_copy(
        { build_root: join(at.root, 'missing'), linked_modules: null, keep_out: [], temp_root: at.temp },
        body,
      );
      expect(missing).toMatchObject({ ok: false, reason: expect.stringContaining('could not be made') as string });
      expect(readdirSync(at.temp)).toEqual([]);
      expect(ran).toBe(false);
    } finally {
      at.cleanup();
    }
  });
});

/** git in `cwd`, with an identity of its own and no user config. */
function git(cwd: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync('git', ['-c', 'user.email=test@volley.local', '-c', 'user.name=Volley Test', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...command_env(process.env), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

function must(cwd: string, args: string[]): string {
  const res = git(cwd, args);
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
  return res.stdout.trim();
}

/** A repository at `main` with one commit, and a linked worktree of it at
 * `at.root` on a branch `work`, holding an unstaged edit, a staged new file
 * and an untracked one. `bare` makes the repository a bare one. */
function linked_worktree(at: ReturnType<typeof places>, bare = false): { main: string } {
  rmSync(at.root, { recursive: true });
  const first = join(at.outside, 'first');
  mkdirSync(first);
  must(first, ['init', '-q', '-b', 'main']);
  writeFileSync(join(first, 'a.txt'), 'original\n');
  must(first, ['add', '-A']);
  must(first, ['commit', '-q', '-m', 'seed']);
  let main = first;
  if (bare) {
    main = join(at.outside, 'bare.git');
    must(at.outside, ['clone', '-q', '--bare', first, main]);
  }
  must(main, ['worktree', 'add', '-q', '-b', 'work', at.root]);
  writeFileSync(join(at.root, 'a.txt'), 'edited in the worktree\n');
  writeFileSync(join(at.root, 'staged.txt'), 'staged\n');
  must(at.root, ['add', 'staged.txt']);
  writeFileSync(join(at.root, 'untracked.txt'), 'untracked\n');
  return { main };
}

describe("a copy of a build root that is a linked git worktree", () => {
  it('holds git state of its own: status and diff show the worktree\'s changes and read nothing outside the copy', async () => {
    const at = places();
    try {
      const { main } = linked_worktree(at);
      expect(lstatSync(join(at.root, '.git')).isFile()).toBe(true);
      const outcome = await with_build_copy(
        { build_root: at.root, linked_modules: null, keep_out: [at.outside], temp_root: at.temp },
        async (copy) => {
          expect(copy.left_out).toEqual([]);
          expect(lstatSync(join(copy.root, '.git')).isDirectory()).toBe(true);
          const status = git(copy.root, ['status', '--porcelain']);
          expect(status.status, status.stderr).toBe(0);
          expect(status.stdout.split('\n').filter((line) => line !== '').toSorted()).toEqual(
            [' M a.txt', 'A  staged.txt', '?? untracked.txt'].toSorted(),
          );
          const diff = git(copy.root, ['diff']);
          expect(diff.status, diff.stderr).toBe(0);
          expect(diff.stdout).toContain('-original');
          expect(diff.stdout).toContain('+edited in the worktree');
          expect(must(copy.root, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('work');
          // Every directory git works from lies inside the copy.
          const own = realpathSync(join(copy.root, '.git'));
          expect(realpathSync(must(copy.root, ['rev-parse', '--absolute-git-dir']))).toBe(own);
          expect(realpathSync(join(copy.root, must(copy.root, ['rev-parse', '--git-common-dir'])))).toBe(own);
          expect(realpathSync(must(copy.root, ['rev-parse', '--show-toplevel']))).toBe(realpathSync(copy.root));
          expect(existsSync(join(own, 'worktrees'))).toBe(false);
          // No file of it names the real repository or the real worktree.
          for (const name of ['HEAD', 'config']) {
            const text = readFileSync(join(own, name), 'utf8');
            expect(text).not.toContain(main);
            expect(text).not.toContain(at.root);
          }
          // With the real repository out of sight, git in the copy still works.
          const hidden = `${main}.hidden`;
          renameSync(main, hidden);
          try {
            expect(git(copy.root, ['status', '--porcelain']).status).toBe(0);
            expect(git(copy.root, ['diff', 'HEAD', '--stat']).status).toBe(0);
          } finally {
            renameSync(hidden, main);
          }
          return 'done';
        },
      );
      expect(outcome).toEqual({ ok: true, value: 'done' });
    } finally {
      at.cleanup();
    }
  });

  it("leaves the worktree's branch and index as they were when the copy commits", async () => {
    const at = places();
    try {
      const { main } = linked_worktree(at);
      const before = {
        branch: must(main, ['rev-parse', 'work']),
        status: must(at.root, ['status', '--porcelain']),
        index: readFileSync(join(main, '.git', 'worktrees', 'root', 'index')),
        refs: must(main, ['for-each-ref']),
      };
      await with_build_copy(
        { build_root: at.root, linked_modules: null, keep_out: [at.outside], temp_root: at.temp },
        async (copy) => {
          must(copy.root, ['add', '-A']);
          must(copy.root, ['commit', '-q', '-m', 'made in the copy']);
          must(copy.root, ['branch', 'only-in-the-copy']);
          expect(must(copy.root, ['rev-parse', 'work'])).not.toBe(before.branch);
        },
      );
      expect(must(main, ['rev-parse', 'work'])).toBe(before.branch);
      expect(must(main, ['for-each-ref'])).toBe(before.refs);
      expect(must(at.root, ['status', '--porcelain'])).toBe(before.status);
      expect(readFileSync(join(main, '.git', 'worktrees', 'root', 'index')).equals(before.index)).toBe(true);
      expect(readFileSync(join(at.root, 'a.txt'), 'utf8')).toBe('edited in the worktree\n');
    } finally {
      at.cleanup();
    }
  });

  it('works as a repository when the worktree hangs off a bare one', async () => {
    const at = places();
    try {
      linked_worktree(at, true);
      await with_build_copy(
        { build_root: at.root, linked_modules: null, keep_out: [at.outside], temp_root: at.temp },
        async (copy) => {
          const status = git(copy.root, ['status', '--porcelain']);
          expect(status.status, status.stderr).toBe(0);
          expect(status.stdout).toContain(' M a.txt');
          expect(must(copy.root, ['rev-parse', '--is-bare-repository'])).toBe('false');
        },
      );
    } finally {
      at.cleanup();
    }
  });

  it('takes a .git file whose git directory is gone out of the copy, and says so', async () => {
    const at = places();
    try {
      const gone = join(at.outside, 'gone', '.git', 'worktrees', 'root');
      writeFileSync(join(at.root, '.git'), `gitdir: ${gone}\n`);
      await with_build_copy(
        { build_root: at.root, linked_modules: null, keep_out: [at.outside], temp_root: at.temp },
        async (copy) => {
          expect(copy.left_out).toEqual([{ path: '.git', target: gone }]);
          expect(existsSync(join(copy.root, '.git'))).toBe(false);
          expect(readFileSync(join(copy.root, 'a.txt'), 'utf8')).toBe('original\n');
        },
      );
      // The build root's own pointer is never touched.
      expect(readFileSync(join(at.root, '.git'), 'utf8')).toBe(`gitdir: ${gone}\n`);
    } finally {
      at.cleanup();
    }
  });

  it('copies a plain repository as it always has, its .git a directory of its own already', async () => {
    const at = places();
    try {
      must(at.root, ['init', '-q', '-b', 'main']);
      must(at.root, ['add', '-A']);
      must(at.root, ['commit', '-q', '-m', 'seed']);
      // A repository with a linked worktree elsewhere keeps its record of it.
      must(at.root, ['worktree', 'add', '-q', '-b', 'side', join(at.outside, 'side')]);
      writeFileSync(join(at.root, 'a.txt'), 'edited\n');
      const names = (dir: string): string[] => readdirSync(dir).toSorted();
      await with_build_copy(
        { build_root: at.root, linked_modules: null, keep_out: [at.outside], temp_root: at.temp },
        async (copy) => {
          expect(copy.left_out).toEqual([]);
          expect(names(join(copy.root, '.git'))).toEqual(names(join(at.root, '.git')));
          for (const name of ['HEAD', 'config', 'index']) {
            expect(readFileSync(join(copy.root, '.git', name)).equals(readFileSync(join(at.root, '.git', name)))).toBe(true);
          }
          expect(git(copy.root, ['status', '--porcelain']).stdout).toBe(' M a.txt\n');
        },
      );
    } finally {
      at.cleanup();
    }
  });
});

describe('run_in_copy', () => {
  it('runs one command in the given directory with the given environment, and keeps its output', async () => {
    const at = places();
    try {
      const run = await run_in_copy({
        command: 'test "$(pwd -P)" = "$WHERE" && echo out && echo err >&2 && exit 3',
        cwd: at.root,
        env: { ...command_env(process.env), WHERE: at.root },
        abort,
        timeout_ms: 10_000,
      });
      expect(run).toMatchObject({ kind: 'exited', exit_code: 3, stdout: 'out\n', stderr: 'err\n' });
    } finally {
      at.cleanup();
    }
  });

  it('stops a command at its timeout, and reports one that cannot start', async () => {
    const at = places();
    try {
      const slow = await run_in_copy({
        command: 'sleep 5',
        cwd: at.root,
        env: command_env(process.env),
        abort,
        timeout_ms: 100,
      });
      expect(slow.kind).toBe('timed_out');
      expect(slow.duration_ms).toBeLessThan(4000);

      const nowhere = await run_in_copy({
        command: 'true',
        cwd: join(at.root, 'missing'),
        env: command_env(process.env),
        abort,
        timeout_ms: 10_000,
      });
      expect(nowhere).toMatchObject({ kind: 'not_started', error: expect.any(String) as string });
    } finally {
      at.cleanup();
    }
  });

  it("propagates a stop of the run's own signal", async () => {
    const at = places();
    try {
      const stop = new AbortController();
      const running = run_in_copy({
        command: 'sleep 5',
        cwd: at.root,
        env: command_env(process.env),
        abort: stop.signal,
        timeout_ms: 10_000,
      });
      setTimeout(() => stop.abort(), 50);
      await expect(running).rejects.toThrow('aborted');
    } finally {
      at.cleanup();
    }
  });
});
