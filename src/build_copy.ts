/**
 * One throwaway copy of the build, and one command run in it under a timeout,
 * for every seat that runs the builder's code without changing it. The hidden
 * holdout (`./holdout.ts`) was the first: it scores a build in a copy so that
 * nothing it writes reaches a seat, a change list, the gate-edit guard or a
 * checkpoint. The v4 verifier, its reproduction check and a run's hidden tests
 * need the same thing (D6 (shared-build-copy) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`),
 * so it lives here, lifted from the holdout unchanged, and keyframes C1
 * (only-the-builder-changes-the-build) holds by construction: a seat given a
 * copy has no path to the build.
 *
 * The copy sits in a private temporary directory of its own (mode 0700),
 * away from the workspace, the build root and the run's state, since what
 * runs in it is the builder's code: nothing it does from the copy is one
 * `../` from the run's records. A link the builder planted comes along only
 * when it lands inside the build root, or inside the workspace's install the
 * build already links to under `--worktree`, so nothing read or written
 * through one reaches the rest of the real tree. The directory is removed when the body ends, however
 * it ends, and when the process exits mid-body.
 *
 * A build root that is a linked git worktree holds no git state of its own:
 * its `.git` is a file naming a directory in the main repository. Copied as
 * it is, git in the copy either fails, where a seat's sandbox can't read
 * outside the copy, or works on the real worktree's index and branch. On a
 * live run through runciter (2026-11-30, shinbun task
 * `27sL82db97yc2iySAwJI5`) `git diff` and `git status` failed in the
 * verifier's shell and three items read `cannot_verify` for that alone. So
 * the copy is made a repository of its own (`own_git_state`, D24
 * (copy-has-its-own-git) in
 * `.plumbbob/builds/2026-11-28-runciter-0-5-1-say-what-volley-knows-on-the-wire/`).
 * The `.git` file and what it leads to are the builder's to write, and the
 * harness copies with its own reach, so that state is taken only from a git
 * directory the harness has checked (`checked_git_dirs`, D26
 * (copy-git-dir-checked) there); otherwise the copy holds no `.git`. That
 * check reads the roots its caller hands it, and the run's denied roots,
 * the state root and each sealed root, once reached the seats' sandboxes
 * and never a copy: one caller passed none and another the run's own folder
 * alone. So every caller under a run builds its list with `run_keep_out`
 * (D27 (copies-keep-out-denied-roots) there).
 *
 * Neither function throws for what the builder's code did. A copy that can't
 * be made is a refusal the caller records; a command that can't start or runs
 * past its time is a result. Only a stop of the run itself propagates, as it
 * does from the check.
 */
import {
  chmodSync,
  constants,
  copyFileSync,
  cpSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawn_capture } from './check/checkride.js';
import type { CheckLaunch } from './check/checkride.js';
import { command_env } from './engine.js';
import { denied_roots } from './types.js';
import type { ResolvedConfig } from './types.js';
import { link_install_entries, path_inside } from './workspace.js';

/** The prefix of a copy's private directory, unless the caller names its own. */
const DEFAULT_PREFIX = 'volley-copy-';

/** The name of the build root's copy inside its private directory. */
const COPY_NAME = 'build';

/** A link in the build root left out of the copy: where it is, from the build
 * root, and what it points at, as written. */
export type LeftOut = { path: string; target: string };

/** A copy of the build: its root, the real path a command runs in, and the
 * links left out of it. */
export type BuildCopy = { root: string; left_out: LeftOut[] };

export type CopyOptions = {
  /** The build to copy, which is never written. */
  build_root: string;
  /** The real path of the workspace's `node_modules` when the build root's is
   * volley's link to it (under `--worktree`), else null. The copy's own is
   * then a directory of links to its entries, not one link. */
  linked_modules: string | null;
  /** Where the copy must not be: the workspace and the run's state directory,
   * as well as the build root. */
  keep_out: string[];
  /** Roots no git state is taken from, as none is from a `keep_out` root,
   * though the copy itself may sit in one. A hidden test's copy is made
   * under the state root, out of the builder's reach, so the run's denied
   * roots can't be in its `keep_out`, and they come here. */
  no_git_from?: string[];
  /** Where the private directory is made; the OS's temporary directory unless
   * a test says otherwise. */
  temp_root?: string;
  /** The private directory's name prefix, so a leftover says whose it was. */
  prefix?: string;
};

/**
 * The `keep_out` of a copy made under a run: what its caller keeps out
 * (`also`: the workspace, the run's own folder), then the run's denied roots
 * (`denied_roots`: the state root and each sealed root), each once (D27
 * (copies-keep-out-denied-roots)). The one list every copy's caller builds
 * from, so a root denied to the seats is kept out of every copy too. A run
 * with no sealed root, its state outside the repository, keeps out what it
 * did.
 */
export function run_keep_out(
  config: Pick<ResolvedConfig, 'state_dir' | 'sealed_roots'>,
  also: readonly string[] = [],
): string[] {
  return [...new Set([...also, ...denied_roots(config)])];
}

/** The body's value, or why no copy could be made, in words that finish
 * "the copy was refused: ". */
export type CopyOutcome<T> = { ok: true; value: T } | { ok: false; reason: string };

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function link_text(path: string): string {
  try {
    return readlinkSync(path);
  } catch {
    return '?';
  }
}

/**
 * Make, in the copy at `dest`, the link at `source` in the build root, when
 * it may come along, and say so; or leave it out.
 *
 * - The top-level `node_modules` volley linked in under `--worktree`
 *   (`linked_modules`, its real path) becomes a directory of links to the
 *   workspace's install (`link_install_entries`), less its scratch
 *   entries, which the code may need.
 * - A link whose real target lies inside the build root comes along as a
 *   relative link to that target's copy, so what is read or written through
 *   it stays in the copy. A workspace package's link to another package
 *   (`examples/basic/node_modules/storium -> ../../..`) is one.
 * - A link whose real target lies inside the workspace's install
 *   (`linked_modules`) comes along as a link to that target: a package's
 *   mirrored `node_modules` under `--worktree` is made of them
 *   (`tsx -> <workspace>/node_modules/.pnpm/...`), and the install is what
 *   the top-level entries lead to already.
 * - A link that leads anywhere else outside, or nowhere, is left out.
 */
function carry_link(
  source: string,
  dest: string,
  roots: { from: string; to: string; linked_modules: string | null },
): LeftOut | null {
  const path = relative(roots.from, source);
  const left_out = { path: path.split(sep).join('/'), target: link_text(source) };
  let target: string;
  try {
    target = realpathSync.native(source);
  } catch {
    return left_out;
  }
  if (path === 'node_modules' && roots.linked_modules !== null && realpathSync(source) === roots.linked_modules) {
    link_install_entries(roots.linked_modules, dest);
    return null;
  }
  const within = relative(roots.from, target);
  const escapes = within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within);
  if (!escapes && path_inside(roots.from, target)) {
    // A link to its own directory has an empty relative path, which Linux refuses.
    symlinkSync(relative(dirname(dest), join(roots.to, within)) || '.', dest, statSync(source).isDirectory() ? 'dir' : 'file');
    return null;
  }
  if (roots.linked_modules !== null && path_inside(roots.linked_modules, target)) {
    symlinkSync(target, dest, statSync(source).isDirectory() ? 'dir' : 'file');
    return null;
  }
  return left_out;
}

/** Copy the build root, git state and ignored files included, cloning each
 * file where the filesystem can, and leaving out what a copy can't hold: a
 * socket, a pipe, a device. Links are made after, by `carry_link`; the ones it
 * leaves out are returned. A linked worktree's git state, which sits outside
 * it, is brought in last (`own_git_state`), when it is one the harness has
 * checked against `keep_out`, the caller's with its `no_git_from`.
 *
 * Under `--worktree` the build root's top-level `node_modules` is volley's
 * mirror of the workspace's install, a real directory of links (D76
 * (worktree-root-install-mirrored)), and `linked_modules` names that install.
 * The copy's is then made from the install as it is from a link, and not
 * from the mirror: what a tool wrote beside the mirror's links (vitest's
 * `.vite-temp`) stays behind. */
function copy_build(from: string, to: string, linked_modules: string | null, keep_out: string[]): LeftOut[] {
  const real_from = realpathSync.native(from);
  const links: Array<{ source: string; dest: string }> = [];
  const mirror = linked_modules === null ? null : join(real_from, 'node_modules');
  let mirrored: string | null = null;
  cpSync(real_from, to, {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
    preserveTimestamps: true,
    filter: (source, dest) => {
      const entry = lstatSync(source);
      if (entry.isSymbolicLink()) {
        links.push({ source, dest });
        return false;
      }
      if (source === mirror && entry.isDirectory()) {
        mirrored = dest;
        return false;
      }
      return entry.isFile() || entry.isDirectory();
    },
  });
  if (mirrored !== null && linked_modules !== null) link_install_entries(linked_modules, mirrored);
  const roots = { from: real_from, to, linked_modules };
  const left_out = links.flatMap(({ source, dest }) => carry_link(source, dest, roots) ?? []);
  const pointer = own_git_state(real_from, to, keep_out);
  return pointer === null ? left_out : [...left_out, pointer];
}

/** The directory a `.git` file names (`gitdir: <path>`), as a path from
 * `root` when it is written relative; null when the file isn't one. */
function gitdir_of(root: string): string | null {
  try {
    const named = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(join(root, '.git'), 'utf8'))?.[1];
    return named === undefined ? null : resolve(root, named);
  } catch {
    return null;
  }
}

/** Set or unset one key in a git config file, best-effort: a key that isn't
 * there, or no git at all, changes nothing. */
function git_config(args: string[]): void {
  try {
    spawnSync('git', ['config', ...args], { env: command_env(process.env), encoding: 'utf8' });
  } catch {
    // Left as copied.
  }
}

/** A linked worktree's own files in its git directory, which stand in the
 * copy's `.git` for the main repository's: where it is, what is staged, and
 * a merge or a pick left half done. */
const WORKTREE_FILES = ['HEAD', 'index', 'ORIG_HEAD', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'];

/** Whether `path` is a directory, and no link to one. */
function is_real_dir(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Whether `path` is a plain file, and no link to one. */
function is_real_file(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

/** A path as the filesystem holds it, or null when it leads nowhere. */
function real_path(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

/**
 * The git directory of the linked worktree at `from` and the repository's
 * common directory, each by real path, when the harness may copy git state
 * from them; null when it may not (D26 (copy-git-dir-checked)).
 *
 * The build root's `.git` file, the directory it names and the `commondir`
 * in it are the builder's to write, and the harness reads with its own
 * reach, not a seat's. A crafted pair could name a run's state or a sibling
 * run as "the repository", and its hidden tests would land in a copy that
 * builder-written code runs in (keyframes C12 (hidden-holdout)). So every
 * one of these must hold, of the paths as the filesystem resolves them, or
 * the copy gets no `.git`:
 *
 * - the git directory is `<common>/worktrees/<name>`, the one place git
 *   keeps a linked worktree's, so it can't be a directory the builder made
 *   in the build root that merely points away;
 * - its `gitdir` file names this build root's `.git` back, as `git worktree
 *   add` writes it, so it isn't some other checkout's, or another
 *   repository's on the machine;
 * - the common directory is a repository's git directory: it holds `HEAD`,
 *   `objects/` and `refs/`, none of them a link;
 * - the common directory holds neither the build root nor a kept-out root
 *   (the whole of it is copied), and lies inside neither. One place inside
 *   a kept-out root is allowed: that root's own `.git`. Under `--worktree`
 *   the workspace is kept out and the build root is a worktree of it, and a
 *   plain copy of that root would carry the same directory.
 */
function checked_git_dirs(from: string, keep_out: string[]): { gitdir: string; common: string } | null {
  const named = gitdir_of(from);
  const gitdir = named === null ? null : real_path(named);
  if (gitdir === null || !is_real_dir(gitdir)) return null;
  let common: string | null;
  try {
    common = real_path(resolve(gitdir, readFileSync(join(gitdir, 'commondir'), 'utf8').trim()));
  } catch {
    return null;
  }
  if (common === null || !is_real_dir(common)) return null;
  if (dirname(gitdir) !== join(common, 'worktrees') || basename(gitdir) === '') return null;
  let back: string;
  try {
    back = resolve(gitdir, readFileSync(join(gitdir, 'gitdir'), 'utf8').trim());
  } catch {
    return null;
  }
  if (basename(back) !== '.git' || real_path(dirname(back)) !== from) return null;
  if (!is_real_file(join(common, 'HEAD'))) return null;
  if (!is_real_dir(join(common, 'objects')) || !is_real_dir(join(common, 'refs'))) return null;
  for (const root of [from, ...keep_out]) {
    if (path_inside(common, root)) return null;
    if (path_inside(root, common) && (root === from || real_path(join(root, '.git')) !== common)) return null;
  }
  return { gitdir, common };
}

/**
 * Give the copy at `to` git state of its own when the build root at `from`
 * is a linked git worktree (D24 (copy-has-its-own-git)). The copy's `.git`,
 * a file naming the worktree's git directory outside the copy, is replaced
 * by a directory: the main repository's git directory (objects, refs,
 * config and hooks, as a plain repository's copy holds them), less its
 * `worktrees/`, which is other checkouts' state, with the worktree's own
 * HEAD and index put in. So `git status` and `git diff` in the copy show
 * what the worktree shows, read nothing outside the copy, and a commit made
 * there moves no branch of the real repository.
 *
 * A build root whose `.git` is a directory, or that has none, is left as it
 * was copied. A `.git` file whose git directory isn't one the harness may
 * copy from (`checked_git_dirs`), or can't be read or copied, is taken out
 * of the copy and returned as left out, as a link leading outside is: the
 * copy is then no repository, and nothing in it reaches the real one.
 * Nothing is read through a link on the way: not in the common directory,
 * and not the worktree's own files, which the builder can write.
 */
function own_git_state(from: string, to: string, keep_out: string[]): LeftOut | null {
  const pointer = join(from, '.git');
  let is_file: boolean;
  try {
    is_file = lstatSync(pointer).isFile();
  } catch {
    return null;
  }
  if (!is_file) return null;
  const own = join(to, '.git');
  rmSync(own, { recursive: true, force: true });
  const left_out = { path: '.git', target: gitdir_of(from) ?? '?' };
  const checked = checked_git_dirs(from, keep_out);
  if (checked === null) return left_out;
  const { gitdir, common } = checked;
  try {
    const others = join(common, 'worktrees');
    cpSync(common, own, {
      recursive: true,
      mode: constants.COPYFILE_FICLONE,
      preserveTimestamps: true,
      filter: (source) => {
        if (source === others) return false;
        const entry = lstatSync(source);
        return entry.isFile() || entry.isDirectory();
      },
    });
    for (const name of WORKTREE_FILES) {
      const file = join(gitdir, name);
      if (is_real_file(file)) copyFileSync(file, join(own, name));
      else rmSync(join(own, name), { force: true });
    }
    // The main repository may be bare, or name a work tree of its own, and
    // the copy is neither: its work tree is the directory its `.git` is in.
    const config = join(own, 'config');
    git_config(['--file', config, 'core.bare', 'false']);
    git_config(['--file', config, '--unset-all', 'core.worktree']);
    return null;
  } catch {
    rmSync(own, { recursive: true, force: true });
    return left_out;
  }
}

export type PrivateDirOptions = {
  /** Where the directory must not be. */
  keep_out: string[];
  /** Where it is made; the OS's temporary directory unless a test says
   * otherwise. */
  temp_root?: string;
  /** Its name prefix, so a leftover says whose it was. */
  prefix: string;
};

/** Run `body` over a private temporary directory (mode 0700), removed when
 * the body ends, however it ends, and when the process exits mid-body. A
 * directory that can't be made, or would sit inside a `keep_out` root, is a
 * refusal, and the body never runs. The body may refuse too. What it throws
 * propagates, after the directory is gone. */
export async function with_private_dir<T>(
  options: PrivateDirOptions,
  body: (scratch: string) => Promise<CopyOutcome<T>>,
): Promise<CopyOutcome<T>> {
  let scratch: string;
  try {
    // Spelled as its real path, so a command's working directory and any path
    // given it agree (macOS's temporary directory is a link).
    scratch = realpathSync.native(mkdtempSync(join(options.temp_root ?? tmpdir(), options.prefix)));
    chmodSync(scratch, 0o700);
  } catch (err) {
    return { ok: false, reason: `its private directory could not be made: ${message(err)}` };
  }
  const remove = (): void => {
    rmSync(scratch, { recursive: true, force: true });
  };
  // A run that exits while the body runs still takes its directory with it.
  process.once('exit', remove);
  try {
    const fenced = options.keep_out.find((root) => path_inside(root, scratch));
    if (fenced !== undefined) {
      return { ok: false, reason: `its private directory ${scratch} would be inside ${fenced}` };
    }
    return await body(scratch);
  } finally {
    process.removeListener('exit', remove);
    remove();
  }
}

/** Run `body` over a throwaway copy of the build root, made in a private
 * temporary directory and removed when the body ends, however it ends. A
 * directory that can't be made, would sit inside the build root or a
 * `keep_out` root, or a copy that can't be made, is a refusal, and the body
 * never runs. What the body throws propagates, after the copy is gone. */
export async function with_build_copy<T>(
  options: CopyOptions,
  body: (copy: BuildCopy) => Promise<T>,
): Promise<CopyOutcome<T>> {
  return with_private_dir(
    {
      keep_out: [options.build_root, ...options.keep_out],
      prefix: options.prefix ?? DEFAULT_PREFIX,
      ...(options.temp_root !== undefined ? { temp_root: options.temp_root } : {}),
    },
    async (scratch) => {
      const root = join(scratch, COPY_NAME);
      let left_out: LeftOut[];
      try {
        left_out = copy_build(options.build_root, root, options.linked_modules, [
          ...options.keep_out,
          ...(options.no_git_from ?? []),
        ]);
      } catch (err) {
        return { ok: false, reason: `its copy of the build root could not be made: ${message(err)}` };
      }
      return { ok: true, value: await body({ root, left_out }) };
    },
  );
}

export type CopyCommand = {
  command: string;
  /** Where it runs: a copy's root, never the build. */
  cwd: string;
  /** The whole environment it runs with; nothing is merged in. */
  env: Readonly<Record<string, string>>;
  /** The run's own signal: a stop while the command runs stops the run. */
  abort: AbortSignal;
  timeout_ms: number;
  /** Rewrites the shell's argv to start it confined, as the gate check's is
   * (`check_confinement`); absent, it starts as it always has. */
  confine?: CommandLaunch;
};

/** An argv rewrite that starts a copy's command inside a confinement: the
 * gate check's own (`check_confinement`), for a seat whose commands must be
 * held as the check's are. */
export type CommandLaunch = CheckLaunch;

/** How one command ended: it exited, with its output; it ran past its time
 * and was stopped; or it couldn't start. */
export type CopyRun =
  | { kind: 'exited'; exit_code: number | null; stdout: string; stderr: string; duration_ms: number }
  | { kind: 'timed_out'; duration_ms: number }
  | { kind: 'not_started'; error: string; duration_ms: number };

/** Run one shell command to its end, or until `timeout_ms`, in its own
 * process group, which a timeout kills whole. A stop of the run itself
 * propagates; nothing the command does throws. */
export async function run_in_copy(options: CopyCommand): Promise<CopyRun> {
  const stop = new AbortController();
  const on_abort = (): void => {
    stop.abort();
  };
  options.abort.addEventListener('abort', on_abort, { once: true });
  const timer = setTimeout(on_abort, options.timeout_ms);
  const started = Date.now();
  try {
    const proc = await spawn_capture('sh', ['-c', options.command], {
      cwd: options.cwd,
      env: options.env,
      abort: stop.signal,
      ...(options.confine !== undefined ? { confine: options.confine } : {}),
    });
    return { kind: 'exited', ...proc, duration_ms: Date.now() - started };
  } catch (err) {
    if (options.abort.aborted) throw err;
    const duration_ms = Date.now() - started;
    return stop.signal.aborted
      ? { kind: 'timed_out', duration_ms }
      : { kind: 'not_started', error: message(err), duration_ms };
  } finally {
    clearTimeout(timer);
    options.abort.removeEventListener('abort', on_abort);
  }
}
